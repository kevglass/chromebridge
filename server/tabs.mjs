// Finds a tab by part of its URL (or its target id) and keeps one attached session per client and tab.
import { BridgeError } from './chrome.mjs';

const WORKERS = ['shared_worker', 'worker', 'service_worker'];

export class Tabs {
  constructor(chrome) {
    this.chrome = chrome;
    this.sessions = new Map();   // "<client> <match>" -> { sessionId, targetId, url, matches }
    this.lastUse = new Map();    // targetId -> { client, name, at }
    chrome.on('state', s => { if (s !== 'connected') { this.sessions.clear(); this.lastUse.clear(); } });
    chrome.on('event', m => {
      if (m.method === 'Target.detachedFromTarget') this.forget(m.params.sessionId);
    });
  }

  forget(sessionId) { for (const [k, s] of this.sessions) if (s.sessionId === sessionId) this.sessions.delete(k); }

  async list() { return (await this.chrome.send('Target.getTargets')).targetInfos; }

  // Once attached, a client stays on that tab for that match even if the page navigates.
  async session(client, match) {
    const key = client + ' ' + match;
    if (this.sessions.has(key)) return this.sessions.get(key);
    const worker = match.startsWith('worker:'), text = match.replace(/^worker:/, '');
    const targets = (await this.list()).filter(t => (worker ? WORKERS : ['page']).includes(t.type));
    const exact = targets.filter(t => t.targetId === text);
    const hits = exact.length ? exact : targets.filter(t => t.url.includes(text));
    if (!hits.length) throw new BridgeError('NO_TAB', 'target tab not open: ' + match);
    const { sessionId } = await this.chrome.send('Target.attachToTarget', { targetId: hits[0].targetId, flatten: true });
    const s = { sessionId, targetId: hits[0].targetId, url: hits[0].url, matches: hits.length };
    this.sessions.set(key, s);
    return s;
  }

  // Returns a note when another client used the same tab in the last two minutes.
  touch(targetId, client, name) {
    const prev = this.lastUse.get(targetId), now = Date.now();
    this.lastUse.set(targetId, { client, name, at: now });
    return prev && prev.client !== client && now - prev.at < 120000 ? `${prev.name} used this tab ${Math.round((now - prev.at) / 1000)}s ago` : undefined;
  }

  async call(client, name, match, method, params, timeoutMs) {
    for (let attempt = 0; ; attempt++) {
      const s = await this.session(client, match);
      const shared = this.touch(s.targetId, client, name);
      try {
        return { result: await this.chrome.send(method, params, s.sessionId, timeoutMs), tab: { targetId: s.targetId, url: s.url, matches: s.matches }, shared };
      } catch (e) {
        // The session was gone before the command reached the tab, so running it again can't repeat it.
        if (attempt || !/session with given id not found/i.test(e.message)) throw e;
        this.forget(s.sessionId);
      }
    }
  }
}
