// Chrome Bridge server: one Chrome connection, shared over HTTP on 127.0.0.1.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Chrome, BridgeError } from './chrome.mjs';
import { Tabs } from './tabs.mjs';
import { describe } from './describe.mjs';
import { linkSkill } from './skill-links.mjs';

const PORT = Number(process.env.CHROMEBRIDGE_PORT || 9333);
const HOME = process.env.CHROMEBRIDGE_HOME || path.join(os.homedir(), '.chromebridge');
const PORT_FILE = process.env.CHROMEBRIDGE_PORT_FILE || path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
const UI = new URL('./ui.html', import.meta.url);
const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version;
fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });

// ---- settings
const SETTINGS = {
  connectOnStart: { type: 'boolean', default: true, help: 'Connect to Chrome when the app starts' },
  autoReconnect: { type: 'boolean', default: true, help: 'Reconnect when Chrome drops the connection or restarts' },
  // Only the app window may change this one: an agent must not be able to approve its own way into Chrome.
  autoAllow: { type: 'boolean', default: false, uiOnly: true, help: 'Click Allow in Chrome for the bridge (needs Accessibility access for Chrome Bridge)' },
  logDetail: { type: 'boolean', default: true, help: 'Show what each request does in the log (typed text and tokens stay hidden)' },
  activeMinutes: { type: 'number', default: 5, min: 1, max: 120, help: 'Minutes after its last request that an agent counts as connected' },
  timeoutSeconds: { type: 'number', default: 60, min: 5, max: 600, help: 'How long to wait for Chrome to answer one request' },
};
const CONFIG_FILE = path.join(HOME, 'config.json');
let config = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default]));
// Projects using the older tab-based protocol: { "<token>": { name, defaultTab } }
let projects = {};
if (fs.existsSync(CONFIG_FILE)) {
  const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  projects = saved.projects || {};
  for (const k in SETTINGS) if (k in saved) config[k] = saved[k];
}
function saveConfig() {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...config, projects }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
}
function changeConfig(changes, isUI) {
  const next = { ...config };
  for (const [k, v] of Object.entries(changes)) {
    const s = SETTINGS[k];
    if (s?.uiOnly && !isUI) throw new BridgeError('UI_ONLY', `${k} can only be changed by the user, in the app's Settings`);
    if (!s) throw new BridgeError('BAD_REQUEST', `Unknown setting "${k}". Settings: ${Object.keys(SETTINGS).join(', ')}`);
    if (typeof v !== s.type || (s.type === 'number' && !(v >= s.min && v <= s.max))) throw new BridgeError('BAD_REQUEST', `${k} must be a ${s.type}${s.type === 'number' ? ` from ${s.min} to ${s.max}` : ''}`);
    next[k] = v;
  }
  config = next; saveConfig();
}

// ---- log, clients, live updates
const LOG_FILE = path.join(HOME, 'bridge.log');
const log = []; let logId = 0;
const streams = new Set();
const push = (event, data) => { const s = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const r of streams) r.write(s); };

function addLog(entry) {
  const e = { id: ++logId, at: Date.now(), ...entry };
  log.push(e); if (log.length > 2000) log.shift();
  push('log', e);
  // The file keeps who/what/when only, never request contents.
  const { detail, ...onDisk } = e;
  try {
    if (e.kind === 'bridge') onDisk.detail = detail;
    if ((fs.statSync(LOG_FILE, { throwIfNoEntry: false })?.size || 0) > 5e6) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, JSON.stringify({ ...onDisk, at: new Date(e.at).toISOString() }) + '\n', { mode: 0o600 });
  } catch {}
  pushStatusSoon();
  return e;
}
const note = (text, who) => addLog({ kind: 'bridge', client: who, method: '', detail: text, ok: true });

const clients = new Map();
const clean = (v, max = 80) => { try { v = decodeURIComponent(v || ''); } catch {} return String(v || '').replace(/[\x00-\x1f]/g, ' ').slice(0, max); };
function identify(req, project) {
  const h = req.headers, session = clean(h['x-cb-session']), account = clean(h['x-cb-account']);
  const folder = clean(h['x-cb-project']) || project?.name || '';
  const program = clean(h['user-agent'], 40).split(/[/ ]/)[0] || 'unknown';
  const name = clean(h['x-cb-name']) || folder || `Unnamed script (${program})`;
  const key = session || `${account}|${name}`;
  const c = clients.get(key) || { key: crypto.createHash('sha1').update(key).digest('hex').slice(0, 8), first: Date.now(), requests: 0, errors: 0 };
  Object.assign(c, { name, account, project: folder, session: session.slice(0, 8), last: Date.now() });
  clients.set(key, c);
  return c;
}
const active = () => [...clients.values()].filter(c => Date.now() - c.last < config.activeMinutes * 60000);

const chrome = new Chrome({ portFile: PORT_FILE, autoReconnect: () => config.autoReconnect });
const tabs = new Tabs(chrome);
const startedAt = Date.now();
let requests = 0, errors = 0, inFlight = 0;
// What the Mac app last reported about clicking Chrome's Allow prompt for us: '' | pressed | no-access | not-found
let allow = '';
const ALLOW_NOTES = { pressed: 'Clicked Allow in Chrome', 'no-access': 'Can\'t click Allow: Chrome Bridge needs Accessibility access (System Settings > Privacy & Security > Accessibility)', 'not-found': 'Can\'t find Chrome\'s Allow prompt to click it' };

function status() {
  for (const [k, c] of clients) if (Date.now() - c.last > 12 * 3600e3) clients.delete(k);
  const act = new Set(active());
  return {
    app: 'chromebridge', version: VERSION, port: PORT, pid: process.pid, startedAt,
    chrome: { state: chrome.state, reason: chrome.reason, since: chrome.since, version: chrome.version, stoppedBy: chrome.stoppedBy },
    allow, connectedAgents: act.size, requests, errors, inFlight,
    lastMinute: log.filter(e => e.kind === 'request' && Date.now() - e.at < 60000).length,
    clients: [...clients.values()].sort((a, b) => b.last - a.last).map(c => ({ ...c, active: act.has(c) })),
    config, settings: SETTINGS,
  };
}
let statusTimer;
function pushStatusSoon() { statusTimer ||= setTimeout(() => { statusTimer = null; if (streams.size) push('status', status()); }, 150); }
chrome.on('state', (s, reason) => { if (s !== 'awaiting-approval') allow = ''; note(`${s}${reason ? ': ' + reason : ''}`); });
setInterval(() => { if (streams.size) push('status', status()); }, 10000).unref();

// ---- requests
const readBody = async req => {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 200e6) throw new BridgeError('BAD_REQUEST', 'Request too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');   // decode once: a character can straddle two chunks
};
const json = (res, code, body) => { const s = JSON.stringify(body); if (!res.destroyed) res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(s); return s.length; };

// Any web page can send requests to 127.0.0.1, and this port controls a signed-in browser. Browsers label
// cross-site requests with Origin / Sec-Fetch-Site, and DNS rebinding shows in Host. Scripts send neither.
function fromOutside(req) {
  const hosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`], { host, origin } = req.headers, site = req.headers['sec-fetch-site'];
  return !hosts.includes(host) || (origin !== undefined && !hosts.includes(origin.replace(/^http:\/\//, ''))) || (site && !['same-origin', 'none'].includes(site));
}

async function relay(client, method, target, params, work) {
  const t0 = Date.now(); inFlight++;
  const entry = { kind: 'request', client: client.name, account: client.account, clientKey: client.key, method, target: target || '', detail: config.logDetail ? describe(method, params) : '' };
  const finish = (ok, extra) => { inFlight--; requests++; client.requests++; client.last = Date.now(); if (!ok) { errors++; client.errors++; } addLog({ ...entry, ok, ms: Date.now() - t0, ...extra }); };
  try { const out = await work(); finish(!out.failed, { bytes: JSON.stringify(out.result ?? null).length, ...(out.failed && { error: describe('', out.failed) }), ...(out.tab && { target: out.tab.url.slice(0, 200) }) }); return out; }
  catch (e) { finish(false, { error: describe('', e.message) }); throw e; }
}

const failure = r => r?.exceptionDetails && (r.exceptionDetails.exception?.description || r.exceptionDetails.text);

// Tab protocol: { tab, expression } or { tab, method, params } -> { value } or { result }
async function tabRequest(client, body, project) {
  const { expression, tab = project?.defaultTab } = body;
  const evaluating = expression !== undefined;
  const method = evaluating ? 'Runtime.evaluate' : body.method;
  const params = evaluating ? { expression, returnByValue: true, awaitPromise: true, ...(body.userGesture && { userGesture: true }) } : body.params || {};
  if (typeof tab !== 'string') throw new BridgeError('BAD_REQUEST', 'Say which tab: part of its URL, or its id');
  if (typeof method !== 'string') throw new BridgeError('BAD_REQUEST', 'Needs "expression" or "method"');
  const timeout = Math.min(Math.max(Number(body.timeoutSeconds) || config.timeoutSeconds, 1), 600) * 1000;
  const out = await relay(client, method, tab, params, async () => {
    const r = await tabs.call(client.key, client.name, tab, method, params, timeout);
    return { ...r, failed: evaluating && failure(r.result) };
  });
  if (out.failed) throw new BridgeError('EXCEPTION', out.failed);
  return { ...(evaluating ? { value: out.result.result.value } : { result: out.result }), tab: out.tab, ...(out.shared && { shared: out.shared }) };
}

// Raw protocol (the old ~/cdp-bridge): { method, params, sessionId } -> Chrome's own reply
const rawSessions = new Map();
chrome.on('state', s => { if (s !== 'connected') rawSessions.clear(); });
async function rawRequest(client, { method, params = {}, sessionId }) {
  if (typeof method !== 'string') return { error: 'Needs "method"' };
  try {
    const { result } = await relay(client, method, rawSessions.get(sessionId) || '', params, async () => ({ result: await chrome.send(method, params, sessionId, 60000, 10000) }));
    if (method === 'Target.attachToTarget' && result.sessionId) {
      const t = (await tabs.list()).find(t => t.targetId === params.targetId);
      rawSessions.set(result.sessionId, (t?.url || '').slice(0, 200));
    }
    return { result, ...(sessionId && { sessionId }) };
  } catch (e) { return { error: e.cdp || e.message }; }
}

const api = {
  'GET /api/status': () => status(),
  'GET /api/log': (_, url) => {
    const n = Math.min(Number(url.searchParams.get('limit')) || 200, 2000), who = url.searchParams.get('client');
    return log.filter(e => !who || e.clientKey === who).slice(-n);
  },
  'GET /api/tabs': async (_, url) => {
    const q = (url.searchParams.get('q') || '').toLowerCase(), all = url.searchParams.get('all') === '1';
    return (await tabs.list()).filter(t => (all || t.type === 'page') && (t.url + ' ' + t.title).toLowerCase().includes(q))
      .map(t => ({ id: t.targetId, type: t.type, title: t.title, url: t.url, profile: (t.browserContextId || '').slice(0, 8) }));
  },
  'POST /api/connect': (body, _, who, isUI) => {
    // A person's Disconnect holds until a person (or an agent told to) lifts it.
    if (!isUI && chrome.stoppedBy === 'the app window' && !body.force) throw new BridgeError('PAUSED', 'Disconnected from the app window on purpose. Ask the user before reconnecting, then use --force.');
    note('Connect requested', who); chrome.connect(); return status();
  },
  'POST /api/disconnect': (_, __, who, isUI) => { chrome.disconnect(isUI ? 'the app window' : who); return status(); },
  'POST /api/config': (body, _, who, isUI) => { changeConfig(body, isUI); note('Settings changed: ' + Object.entries(body).map(([k, v]) => `${k} = ${v}`).join(', '), who); return config; },
  // The Mac app reports each try at clicking Allow. Repeats of the same trouble are logged once.
  'POST /api/allow': (body, _, __, isUI) => {
    if (!isUI || !ALLOW_NOTES[body.result]) throw new BridgeError('BAD_REQUEST', 'Not accepted');
    if (body.result !== allow || body.result === 'pressed') note(ALLOW_NOTES[body.result], 'the app');
    allow = body.result; return { allow };
  },
  // Registers a project that uses the x-token scripts; the token is what those scripts keep in bridge.json.
  'POST /api/project': (body, _, who) => {
    if (typeof body.name !== 'string' || !body.name) throw new BridgeError('BAD_REQUEST', 'Needs "name"');
    let token = Object.keys(projects).find(t => projects[t].name === body.name);
    token ||= crypto.randomBytes(16).toString('hex');
    projects[token] = { name: body.name, defaultTab: body.defaultTab ?? projects[token]?.defaultTab ?? '' };
    saveConfig(); note(`Project "${body.name}" registered`, who);
    return { port: PORT, token };
  },
};
const CODES = { BAD_REQUEST: 400, UI_ONLY: 403, NO_TAB: 404, PAUSED: 409, NOT_CONNECTED: 503, TIMEOUT: 504 };

const server = http.createServer(async (req, res) => {
  if (fromOutside(req)) { req.resume(); return json(res, 403, { error: 'Requests from web pages are not accepted' }); }
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'GET' && url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }).end(fs.readFileSync(UI));
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
      res.write(`event: history\ndata: ${JSON.stringify(log.slice(-500))}\n\n`);
      streams.add(res); req.on('close', () => streams.delete(res)); return;
    }
    const text = req.method === 'POST' ? await readBody(req) : '';
    let body;
    try { body = JSON.parse(text || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const isUI = req.headers['x-cb-ui'] === '1' && req.headers.origin !== undefined;
    const handler = api[`${req.method} ${url.pathname}`];
    if (handler) return json(res, 200, await handler(body, url, isUI ? 'the app window' : clean(req.headers['x-cb-name'] || req.headers['x-cb-project']) || 'a script', isUI));
    if (req.method !== 'POST' || !['/', '/tab'].includes(url.pathname)) return json(res, 404, { error: 'Not found' });

    const token = req.headers['x-token'], project = projects[token];
    if (token && !project) return json(res, 403, { error: 'Unknown project token. Start this project\'s bridge.mjs again to register it.' });
    const client = identify(req, project);
    if (project || url.pathname === '/tab') return json(res, 200, await tabRequest(client, body, project));
    json(res, 200, await rawRequest(client, body));
  } catch (e) { json(res, CODES[e.code] || 500, { error: e.message, code: e.code }); }
});

server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use by another program` : e); process.exit(e.code === 'EADDRINUSE' ? 98 : 1); });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Chrome Bridge on http://127.0.0.1:${PORT}`);
  note(`Chrome Bridge ${VERSION} started on port ${PORT}`);
  if (config.connectOnStart) chrome.connect();
  if (!process.env.CHROMEBRIDGE_NO_LINKS) {
    const link = () => { for (const r of linkSkill()) if (r.status !== 'ok') note(`Skill ${r.status} in ${r.dir}`); };
    link(); setInterval(link, 3600e3).unref();   // picks up accounts added later
  }
});
const stop = () => { chrome.disconnect('shutdown'); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
// Started by the Mac app: stop with it, even if it crashes.
if (process.argv.includes('--with-app')) { process.stdin.resume(); process.stdin.on('end', stop); process.stdin.on('error', stop); }
