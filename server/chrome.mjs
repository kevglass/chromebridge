// The one DevTools connection to Chrome.
//
// Chrome shows an "Allow remote debugging?" prompt for every new connection, so the rules here are:
//   - never have more than one attempt open;
//   - never drop an attempt while its prompt may still be up;
//   - if the prompt is refused, stop, and wait to be told to connect again.
import fs from 'node:fs';
import net from 'node:net';
import { EventEmitter } from 'node:events';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class BridgeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function portOpen(port) {
  return new Promise(resolve => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = ok => { s.destroy(); resolve(ok); };
    s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(2000, () => done(false));
  });
}

// States: disconnected | waiting-chrome (Chrome closed, or debugging off) | awaiting-approval | connected
export class Chrome extends EventEmitter {
  constructor({ portFile, autoReconnect = () => true }) {
    super();
    Object.assign(this, { portFile, autoReconnect, state: 'disconnected', reason: 'Not connected yet', since: Date.now(), stoppedBy: null, version: null });
    this.ws = null; this.nextId = 0; this.pending = new Map(); this.run = 0;
  }

  setState(state, reason = '') {
    if (state === this.state && reason === this.reason) return;
    if (state !== this.state) this.since = Date.now();
    this.state = state; this.reason = reason;
    this.emit('state', state, reason);
  }

  readPortFile() { try { return fs.readFileSync(this.portFile, 'utf8').trim() || null; } catch { return null; } }

  connect() {
    this.stoppedBy = null;
    if (this.state !== 'disconnected') return;
    const run = ++this.run;
    this.setState('waiting-chrome', 'Looking for Chrome');
    this.#loop(run).catch(e => { if (run === this.run) this.setState('disconnected', 'Internal error: ' + e.message); });
  }

  disconnect(by) {
    this.run++;                       // ends the loop
    this.stoppedBy = by;
    const ws = this.ws; this.ws = null;
    try { ws?.close(); } catch {}
    this.#failPending('Disconnected');
    this.setState('disconnected', 'Disconnected by ' + by);
  }

  async #loop(run) {
    const live = () => run === this.run;
    while (live()) {
      const file = this.readPortFile();
      const [port, path] = (file || '').split('\n');
      // A plain TCP check raises no prompt, so it is safe to repeat while Chrome is closed.
      if (!file || !await portOpen(Number(port))) {
        if (!live()) return;
        this.setState('waiting-chrome', 'Chrome is closed, or remote debugging is off (chrome://inspect/#remote-debugging)');
        await sleep(3000); continue;
      }
      if (!live()) return;
      this.setState('awaiting-approval', 'Click Allow in Chrome');
      const outcome = await this.#open(port, path, file, live);
      if (!live()) return;
      if (outcome === 'moved') continue;
      if (outcome === 'refused') {
        // Chrome quitting mid-handshake looks the same as a refusal, so check it is still there.
        await sleep(2000);
        if (!live()) return;
        if (this.readPortFile() !== file || !await portOpen(Number(port))) continue;
        if (live()) this.setState('disconnected', 'Chrome refused the connection (was the prompt dismissed?)');
        return;
      }
      // outcome === 'closed': it was connected, then dropped
      if (!this.autoReconnect()) { this.setState('disconnected', 'Chrome closed the connection'); return; }
      this.setState('waiting-chrome', 'Connection lost, reconnecting');
      await sleep(3000);
    }
  }

  #open(port, path, file, live) {
    return new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      this.ws = ws;
      let opened = false, settled = false, heartbeat;
      const finish = outcome => {
        if (settled) return;
        settled = true; clearInterval(watch); clearInterval(heartbeat);
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        try { ws.close(); } catch {}
        if (this.ws === ws) this.ws = null;
        if (live()) this.#failPending('Chrome connection closed');
        resolve(outcome);
      };
      // No timeout here: closing the attempt would take the prompt away and raise it again.
      const watch = setInterval(() => {
        if (!live()) finish('moved');
        else if (!opened && this.readPortFile() !== file) finish('moved');
      }, 1000);
      ws.onmessage = e => this.#message(e.data);
      ws.onclose = () => finish(opened ? 'closed' : 'refused');
      ws.onerror = () => { if (!opened) finish('refused'); };
      ws.onopen = async () => {
        // Chrome can accept the socket before the prompt is answered; a reply is the real proof.
        try {
          const v = await this.#sendNow('Browser.getVersion', {}, undefined, 0);
          if (settled || !live()) return;
          opened = true; this.version = v.product;
          this.setState('connected', v.product);
        } catch { return; }
        // A connection can die without a close event (seen after sleep). Three missed replies = dead.
        let missed = 0;
        heartbeat = setInterval(() => {
          this.#sendNow('Browser.getVersion', {}, undefined, 15000).then(() => { missed = 0; }, () => { if (++missed >= 3) finish('closed'); });
        }, 30000);
      };
    });
  }

  #message(data) {
    const m = JSON.parse(data);
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(Object.assign(new BridgeError('CDP', m.error.message), { cdp: m.error })) : p.resolve(m.result); }
    } else this.emit('event', m);
  }

  #failPending(why) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new BridgeError('CLOSED', why)); }
    this.pending.clear();
  }

  #sendNow(method, params, sessionId, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = timeoutMs ? setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError('TIMEOUT', `${method} got no answer in ${timeoutMs / 1000}s (a background or sleeping tab? bring it to the front). It may still have run.`));
      }, timeoutMs) : undefined;
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) })); }
      catch (e) { this.pending.delete(id); clearTimeout(timer); reject(new BridgeError('CLOSED', e.message)); }
    });
  }

  // Wait a little for a connection in progress; say plainly what is wrong otherwise.
  async ready(waitMs) {
    const end = Date.now() + waitMs;
    while (this.state !== 'connected') {
      if (this.state === 'disconnected' || Date.now() >= end) throw new BridgeError('NOT_CONNECTED', `Chrome bridge is ${this.state}: ${this.reason}`);
      await sleep(150);
    }
  }

  async send(method, params = {}, sessionId, timeoutMs = 60000, waitMs = 45000) {
    await this.ready(waitMs);
    return this.#sendNow(method, params, sessionId, timeoutMs);
  }
}
