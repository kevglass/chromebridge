// chromebridge: the command line for agents. Run with no arguments for help.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELP = `chromebridge: use the shared connection to the user's Chrome

  status [--json]                       connection, and who is using it
  start                                 open the app and connect to Chrome (every command below does this when needed)
  connect [--force] | disconnect        --force overrides a Disconnect the user made in the app
  tabs [text] [--all]                   list tabs (id, profile, title, URL); --all adds workers and frames
  eval <tab> <js> | eval <tab> -f file  run JavaScript in a tab and print the result ("-f -" reads stdin)
  wait <tab> <js> [seconds]             wait until an expression is true (default 30)
  click <tab> <x> <y>                   real mouse click at a point
  click <tab> --text "Save"             real click on the visible element with exactly that text
  click <tab> --selector "#save"        real click on the first visible match
  type <tab> <text> | type <tab> -f f   insert text into the focused field
  key <tab> Enter|Tab|Escape|...        press a key
  shot <tab> <file.png>                 screenshot
  front <tab>                           bring the tab to the front
  open <from-tab> <url>                 open a new tab in the same Chrome profile as <from-tab>
  close <tab-id>                        close a tab you opened (full id only)
  cdp <tab> <Method> [params-json]      any DevTools command on a tab
  raw <Method> [params-json] [session]  any DevTools command on the browser
  log [count] [--mine]                  recent requests
  config [name value]                   show or change settings

<tab> is a tab id from "tabs", part of its URL, or worker:<part of URL>. Ids are safest: a URL part takes the first match.
Set CHROMEBRIDGE_NAME to label your requests in the app.`;

const PORT = process.env.CHROMEBRIDGE_PORT || 9333, BASE = `http://127.0.0.1:${PORT}`;
const ROOT = fileURLToPath(new URL('..', import.meta.url)), APP = path.join(ROOT, 'Chrome Bridge.app');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const die = (m, code = 1) => { console.error(m); process.exit(code); };

function project() {
  for (let d = process.cwd(); d !== path.dirname(d); d = path.dirname(d)) if (fs.existsSync(path.join(d, '.git'))) return path.basename(d);
  return path.basename(process.cwd());
}
const dir = process.env.CLAUDE_CONFIG_DIR;
const headers = Object.fromEntries(Object.entries({
  'x-cb-name': process.env.CHROMEBRIDGE_NAME, 'x-cb-project': project(), 'x-cb-session': process.env.CLAUDE_CODE_SESSION_ID,
  'x-cb-account': dir ? path.basename(dir).replace(/^\.claude-?/, '') || 'default' : process.env.CLAUDECODE ? 'default' : '',
}).filter(([, v]) => v).map(([k, v]) => [k, encodeURIComponent(v)]));

async function http(p, body) {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error), { code: j.code });
  return j;
}
const alive = async () => { try { return (await http('/api/status')).app === 'chromebridge'; } catch (e) { return false; } };
async function start() {
  if (await alive()) return;
  if (!fs.existsSync(APP)) die(`${APP} is missing. Build it with: ${ROOT}mac/build.sh`);
  execFileSync('/usr/bin/open', ['-g', APP]);
  for (let i = 0; i < 50; i++) { await sleep(200); if (await alive()) return; }
  die(`Chrome Bridge didn't start. Another program may be using port ${PORT}: lsof -nP -iTCP:${PORT} -sTCP:LISTEN`);
}
// Connects if the bridge isn't connected, and waits for the user's Allow click. Two cases are left to the user:
// they disconnected in the app on purpose, or they have just dismissed Chrome's prompt.
async function connected({ force = false, asked = false } = {}) {
  let { chrome: c } = await http('/api/status');
  if (c.state === 'disconnected') {
    if (!force && c.stoppedBy === 'the app window') die('Chrome bridge was disconnected in the app window on purpose. Ask the user, then run: chromebridge connect --force', 2);
    if (!asked && /refused/.test(c.reason) && Date.now() - c.since < 120000) die('Chrome refused the connection a moment ago (was the prompt dismissed?). Ask the user, then run: chromebridge connect', 2);
    ({ chrome: c } = await http('/api/connect', { force }));
  }
  let told = false;
  for (let i = 0; i < 120 && c.state !== 'connected' && c.state !== 'disconnected'; i++) {
    if (!told && i === 4) { told = true; console.error(c.state === 'awaiting-approval' ? 'Waiting for the user to click Allow in Chrome…' : `Waiting: ${c.reason}`); }
    await sleep(500); ({ chrome: c } = await http('/api/status'));
  }
  if (c.state !== 'connected') die(`Chrome bridge is ${c.state}: ${c.reason}`, 2);
}
const OFFLINE = ['status', 'disconnect', 'log', 'config', 'project', 'start', 'connect'];
let warned = false;
async function tab(t, body) {
  if (!t) die('Which tab? Try: chromebridge tabs');
  const r = await http('/tab', { tab: t, ...body });
  if (!warned && r.tab.matches > 1) console.error(`note: ${r.tab.matches} tabs match "${t}"; using ${r.tab.targetId} ${r.tab.url.slice(0, 100)}`);
  if (!warned && r.shared) console.error('note: ' + r.shared);
  warned = true; return r;
}
const evaluate = async (t, expression, extra) => (await tab(t, { expression, ...extra })).value;
const cdp = async (t, method, params) => (await tab(t, { method, params })).result;
const print = v => { if (v !== undefined) console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1)); };
const parse = s => { try { return JSON.parse(s || '{}'); } catch (e) { die('Params must be JSON: ' + e.message); } };
const textArg = a => a[0] === '-f' ? fs.readFileSync(a[1] === '-' ? 0 : a[1], 'utf8') : a.join(' ');
const flag = (a, f) => { const i = a.indexOf(f); if (i < 0) return false; a.splice(i, 1); return true; };

async function clickAt(t, x, y) {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp(t, 'Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
}
// Finds one visible element, scrolls to it, and checks nothing covers the point before it is clicked.
const locate = (how, want) => `(async () => {
  const want = ${JSON.stringify(want)}, seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const txt = e => (e.innerText || e.value || '').trim();
  const all = q => [...document.querySelectorAll(q)].filter(seen);
  const hits = ${how === 'text' ? `(h => h.length ? h : all('*').filter(e => txt(e) === want && ![...e.children].some(c => txt(c) === want)))(all('button,a,[role=button],[role=tab],[role=menuitem],[role=option],[role=radio],label,input[type=submit]').filter(e => txt(e) === want))` : 'all(want)'};
  if (!hits.length) return { error: 'not found' };
  const el = hits[0]; el.scrollIntoView({ block: 'center', behavior: 'instant' }); await new Promise(r => setTimeout(r, 100));
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
  if (!top || !(el.contains(top) || top.contains(el))) return { error: 'covered by ' + (top ? top.outerHTML.slice(0, 120) : 'nothing (off screen)') };
  return { x, y, count: hits.length, hidden: document.visibilityState === 'hidden' };
})()`;
const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34], Space: [32, ' '] };

const COMMANDS = {
  async status(a) {
    const s = await http('/api/status');
    if (flag(a, '--json')) return print(s);
    console.log(`Chrome: ${s.chrome.state}${s.chrome.reason ? ` (${s.chrome.reason})` : ''}`);
    console.log(`Agents connected: ${s.connectedAgents}   Requests: ${s.requests}   Errors: ${s.errors}   App: ${BASE}`);
    for (const c of s.clients) console.log(`  ${c.active ? '●' : '○'} ${c.name}${c.account ? ` [${c.account}]` : ''}  ${c.requests} requests, last ${Math.round((Date.now() - c.last) / 1000)}s ago`);
  },
  async start() { await connected(); await COMMANDS.status([]); },
  async connect(a) { await connected({ force: flag(a, '--force'), asked: true }); console.log('Chrome: connected'); },
  async disconnect() { await http('/api/disconnect', {}); console.log('Disconnected'); },
  async tabs(a) {
    const all = flag(a, '--all'), list = await http(`/api/tabs?all=${all ? 1 : 0}&q=${encodeURIComponent(a.join(' '))}`);
    for (const t of list) console.log([t.id, t.profile, all && t.type, t.title.slice(0, 60), t.url.slice(0, 200)].filter(v => v !== false).join('\t'));
    if (!list.length) die('No tabs match', 3);
  },
  async eval([t, ...a]) { if (!a.length) die('eval <tab> <js>'); print(await evaluate(t, textArg(a))); },
  async wait([t, expr, secs = '30']) {
    if (!expr) die('wait <tab> <js> [seconds]');
    const end = Date.now() + Number(secs) * 1000;
    do { if (await evaluate(t, `(async () => { try { return !!(await (${expr}\n)); } catch { return false; } })()`)) return console.log('ok'); await sleep(500); } while (Date.now() < end);
    die('TIMEOUT', 4);
  },
  async click([t, ...a]) {
    if (a[0] === '--text' || a[0] === '--selector') {
      const p = await evaluate(t, locate(a[0].slice(2), a[1]));
      if (p.error) die(`Not clicked: ${a[1]} ${p.error}`, 3);
      if (p.hidden) die('Not clicked: the tab is in the background, where clicks are ignored. Run "front" first.', 3);
      await clickAt(t, p.x, p.y);
      console.log(`clicked ${a[1]} at ${Math.round(p.x)},${Math.round(p.y)}${p.count > 1 ? ` (first of ${p.count} matches)` : ''}`);
    } else {
      const [x, y] = a.map(Number); if (a.length < 2 || isNaN(x) || isNaN(y)) die('click <tab> <x> <y>, --text or --selector');
      await clickAt(t, x, y); console.log(`clicked ${x},${y}`);
    }
  },
  async type([t, ...a]) { await cdp(t, 'Input.insertText', { text: textArg(a) }); },
  async key([t, k]) {
    if (!KEYS[k]) die('Keys: ' + Object.keys(KEYS).join(', '));
    const [code, text] = KEYS[k], p = { key: k === 'Space' ? ' ' : k, code: k, windowsVirtualKeyCode: code };
    await cdp(t, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...p, ...(text && { text }) }); await cdp(t, 'Input.dispatchKeyEvent', { type: 'keyUp', ...p });
  },
  async shot([t, file]) { if (!file) die('shot <tab> <file.png>'); fs.writeFileSync(file, Buffer.from((await cdp(t, 'Page.captureScreenshot', { format: 'png' })).data, 'base64')); console.log(path.resolve(file)); },
  async front([t]) { await cdp(t, 'Page.bringToFront'); },
  // window.open from an existing tab keeps the new one in that tab's profile; Target.createTarget may not.
  async open([t, url]) {
    if (!url) die('open <from-tab> <url>');
    const before = new Set((await http('/api/tabs')).map(x => x.id));
    if (!await evaluate(t, `!!window.open(${JSON.stringify(url)}, '_blank')`, { userGesture: true })) die('Chrome blocked the new tab');
    for (let i = 0; i < 20; i++) { const n = (await http('/api/tabs')).find(x => !before.has(x.id)); if (n) return console.log(n.id); await sleep(200); }
    die('Opened, but the new tab was not found. Try: chromebridge tabs');
  },
  async close([id]) { if (!/^[0-9A-F]{32}$/.test(id || '')) die('close needs the full tab id'); await raw('Target.closeTarget', { targetId: id }); },
  async cdp([t, method, params]) { if (!method) die('cdp <tab> <Method> [params-json]'); print(await cdp(t, method, parse(params))); },
  async raw([method, params, sessionId]) { print(await raw(method, parse(params), sessionId)); },
  async log(a) {
    const mine = flag(a, '--mine'), s = headers['x-cb-session']?.slice(0, 8);
    const key = mine && (await http('/api/status')).clients.find(c => s && c.session === s)?.key;
    if (mine && !key) die('No requests from this session yet');
    for (const e of await http(`/api/log?limit=${Number(a[0]) || 40}${key ? '&client=' + key : ''}`)) console.log([new Date(e.at).toLocaleTimeString([], { hour12: false }), e.ok ? 'ok ' : 'ERR', e.client, e.method, e.error || e.detail, e.ms !== undefined ? e.ms + 'ms' : ''].filter(Boolean).join('  '));
  },
  async config([name, value]) {
    const { config, settings } = await http('/api/status');
    if (!name) { for (const k in settings) console.log(`${k.padEnd(16)} ${String(config[k]).padEnd(7)} ${settings[k].help}`); return; }
    if (value === undefined) die('config <name> <value>');
    const v = value === 'true' ? true : value === 'false' ? false : Number(value);
    console.log(`${name} = ${(await http('/api/config', { [name]: v }))[name]}`);
  },
  // For a project's own x-token scripts: prints {port, token} for its bridge.json.
  async project([name, defaultTab]) { print(JSON.stringify(await http('/api/project', { name, defaultTab }))); },
};
async function raw(method, params, sessionId) {
  const r = await http('/', { method, params, sessionId });
  if (r.error) die('ERROR ' + (r.error.message || r.error));
  return r.result;
}

const [cmd, ...args] = process.argv.slice(2);
if (!cmd || cmd === 'help' || cmd === '--help') console.log(HELP);
else if (!Object.hasOwn(COMMANDS, cmd)) die(`Unknown command "${cmd}"\n\n${HELP}`);
else try { await start(); if (!OFFLINE.includes(cmd)) await connected(); await COMMANDS[cmd](args); } catch (e) { die('ERROR ' + e.message, e.code === 'NOT_CONNECTED' || e.code === 'PAUSED' ? 2 : 1); }
