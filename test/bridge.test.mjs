// Runs the real server against a throwaway headless Chrome; the user's Chrome and port 9333 are not touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkSkill } from '../server/skill-links.mjs';
import { describe as logText } from '../server/describe.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), PORT = 9433, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chromebridge-')), prof = path.join(tmp, 'prof'), portFile = path.join(prof, 'DevToolsActivePort');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v; } catch {} if (Date.now() > end) throw new Error('timed out: ' + f); await sleep(100); } };
const PAGE = 'data:text/html,<title>Fixture</title><button onclick="document.title=`clicked`">Press me</button><input id=q>';
const env = { ...process.env, CHROMEBRIDGE_PORT: PORT, CHROMEBRIDGE_HOME: path.join(tmp, 'home'), CHROMEBRIDGE_PORT_FILE: portFile, CHROMEBRIDGE_NO_LINKS: '1' };
let chrome, server;
const startChrome = () => { fs.rmSync(portFile, { force: true }); chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--user-data-dir=' + prof, '--remote-debugging-port=0', '--no-first-run', PAGE], { stdio: 'ignore' }); };
const stopChrome = () => new Promise(r => { chrome.once('exit', r); chrome.kill(); });
const cli = (args, more = {}) => new Promise(r => execFile(path.join(ROOT, 'bin/chromebridge'), args, { env: { ...env, ...more } }, (e, out, err) => r({ code: e?.code || 0, out: out.trim(), err: err.trim() })));
const call = async (p, body, headers = {}) => { const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const rawHttp = headers => new Promise((r, j) => { const q = http.request({ port: PORT, host: '127.0.0.1', method: 'POST', path: '/', headers }, x => { x.resume(); r(x.statusCode); }); q.on('error', j); q.end('{"method":"Browser.getVersion"}'); });
const state = async () => (await call('/api/status')).chrome.state;

before(async () => {
  startChrome();
  server = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs'), '--with-app'], { env, stdio: ['pipe', 'inherit', 'inherit'] });
  await until(async () => await state() === 'connected', 25000);
  await until(async () => (await cli(['tabs', 'Fixture'])).code === 0);
});
after(async () => { chrome.kill(); server.kill(); await sleep(800); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); });

test('command line: evaluate, type, real click, wait, screenshot, open, close', async () => {
  assert.equal((await cli(['eval', 'data:text', '1+1'])).out, '2');
  await cli(['eval', 'data:text', 'document.querySelector("#q").focus()']);
  await cli(['type', 'data:text', 'héllo — "q"']);
  assert.equal((await cli(['eval', 'data:text', 'document.querySelector("#q").value'])).out, 'héllo — "q"');
  assert.match((await cli(['click', 'data:text', '--text', 'Press me'])).out, /clicked/);
  assert.equal((await cli(['wait', 'data:text', 'document.title === "clicked"', '5'])).out, 'ok');
  assert.equal((await cli(['click', 'data:text', '--text', 'Nope'])).code, 3);
  const png = path.join(tmp, 's.png'); await cli(['shot', 'data:text', png]);
  assert.equal(fs.readFileSync(png).subarray(1, 4).toString(), 'PNG');
  const { out: id } = await cli(['open', 'data:text', 'about:blank#mine']);
  assert.match(id, /^[0-9A-F]{32}$/);
  assert.equal((await cli(['close', id])).code, 0);
  assert.equal((await cli(['eval', 'data:text', 'throw new Error("boom")'])).code, 1);
  assert.match((await cli(['eval', 'no-such-tab', '1'])).err, /not open/);
});

test('old ~/cdp-bridge protocol: replies are Chrome\'s own', async () => {
  const { result } = await call('/', { method: 'Target.getTargets', params: {} });
  const t = result.targetInfos.find(t => t.url.startsWith('data:'));
  const { result: { sessionId } } = await call('/', { method: 'Target.attachToTarget', params: { targetId: t.targetId, flatten: true } });
  assert.equal((await call('/', { method: 'Runtime.evaluate', params: { expression: '6*7' }, sessionId })).result.result.value, 42);
  assert.ok((await call('/', { method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'GONE' })).error);
});

test('token protocol: token, default tab, large non-ASCII bodies', async () => {
  const { port, token } = await call('/api/project', { name: 'pe', defaultTab: 'data:text' });
  assert.equal(port, PORT);
  assert.equal((await call('/api/project', { name: 'pe' })).token, token, 'registering again keeps the token');
  assert.equal((await call('/', { expression: '2+3' }, { 'x-token': token })).value, 5);
  assert.ok((await call('/', { method: 'Page.getLayoutMetrics' }, { 'x-token': token })).result.cssLayoutViewport);
  const big = 'x—é'.repeat(2.5e6);
  assert.equal((await call('/', { expression: `${JSON.stringify(big)}.length` }, { 'x-token': token })).value, big.length);
  assert.equal((await call('/', { expression: '1' }, { 'x-token': 'wrong' })).status, 403);
});

test('web pages cannot use the bridge', async () => {
  assert.equal(await rawHttp({ origin: 'https://evil.example' }), 403);
  assert.equal(await rawHttp({ origin: 'null' }), 403);
  assert.equal(await rawHttp({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await rawHttp({ host: 'evil.example:' + PORT }), 403);
  assert.equal(await rawHttp({}), 200);
});

test('agents are counted by session and named by account and project', async () => {
  for (const [id, dir] of [['aaaaaaaa-1', '/x/.claude'], ['bbbbbbbb-2', '/x/.claude-work'], ['bbbbbbbb-2', '/x/.claude-work']]) await cli(['eval', 'data:text', '1'], { CLAUDE_CODE_SESSION_ID: id, CLAUDE_CONFIG_DIR: dir });
  const { clients } = await call('/api/status');
  assert.deepEqual(['aaaaaaaa', 'bbbbbbbb'].map(s => clients.filter(c => c.session === s).map(c => [c.account, c.requests])), [[['default', 1]], [['work', 2]]]);
  assert.match((await cli(['eval', 'data:text', '1'], { CLAUDE_CODE_SESSION_ID: 'cccccccc-3' })).err, /used this tab/);
});

test('the log hides typed text and tokens, and the file has no request contents', async () => {
  await cli(['type', 'data:text', 'hunter2secret']);
  await cli(['eval', 'data:text', '"findable-in-ui"']);
  const mem = JSON.stringify(await (await fetch(BASE + '/api/log')).json()), disk = fs.readFileSync(path.join(tmp, 'home/bridge.log'), 'utf8');
  assert.ok(!mem.includes('hunter2secret') && mem.includes('13 characters (hidden)') && mem.includes('findable-in-ui'));
  assert.ok(!disk.includes('hunter2secret') && !disk.includes('findable-in-ui') && disk.includes('Runtime.evaluate'));
  assert.ok(!logText('Runtime.evaluate', { expression: 'fetch(u,{headers:{authorization:"Bearer abcdef123456789"}}); password = "opensesame"' }).match(/abcdef123|opensesame/));
});

test('settings are checked and kept', async () => {
  assert.equal((await call('/api/config', { activeMinutes: 0 })).status, 400);
  assert.equal((await call('/api/config', { nope: 1 })).status, 400);
  // Clicking Allow for the user: only the app window may turn it on, or report on it.
  assert.equal((await call('/api/config', { autoAllow: true })).status, 403);
  assert.equal((await cli(['config', 'autoAllow', 'true'])).code !== 0, true);
  assert.equal((await call('/api/allow', { result: 'pressed' })).status, 400);
  const ui = { 'x-cb-ui': '1', origin: BASE };
  assert.equal((await call('/api/config', { autoAllow: true }, ui)).autoAllow, true);
  assert.equal((await call('/api/allow', { result: 'no-access' }, ui)).allow, 'no-access');
  assert.equal((await call('/api/allow', { result: 'nonsense' }, ui)).status, 400);
  assert.equal((await call('/api/config', { autoAllow: false }, ui)).autoAllow, false);
  assert.match((await cli(['config', 'activeMinutes', '7'])).out, /= 7/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'home/config.json'))).activeMinutes, 7);
});

test('a Disconnect in the app holds until forced; an agent\'s does not', async () => {
  const ui = { origin: BASE, 'x-cb-ui': '1' };
  await call('/api/disconnect', {}, ui);
  const r = await cli(['eval', 'data:text', '1']); assert.equal(r.code, 2); assert.match(r.err, /on purpose/);
  assert.equal((await cli(['connect'])).code, 2);
  assert.equal((await cli(['connect', '--force'])).code, 0);
  await cli(['disconnect']);
  assert.equal(await state(), 'disconnected');
  assert.equal((await cli(['eval', 'data:text', '1+1'])).out, '2', 'a command connects by itself');
});

test('it reconnects by itself after Chrome restarts', async () => {
  await stopChrome();
  await until(async () => await state() === 'waiting-chrome');
  startChrome();
  await until(async () => await state() === 'connected', 25000);
  await until(async () => (await cli(['eval', 'data:text', '1+1'])).out === '2');
});

test('the skill is linked into every account in use, without replacing real folders', () => {
  const home = path.join(tmp, 'users'), mk = (d, f) => { fs.mkdirSync(path.join(home, d), { recursive: true }); if (f) fs.writeFileSync(path.join(home, d, f), '{}'); };
  mk('.claude', 'settings.json'); mk('.claude-work', '.claude.json'); mk('.claude-accounts/one', 'settings.json'); mk('.claude-old');
  mk('.claude-accounts/two', 'settings.json'); mk('.claude-accounts/two/skills/chromebridge', 'SKILL.md');
  const r = Object.fromEntries(linkSkill(home).map(x => [path.relative(home, x.dir), x.status]));
  assert.equal(r['.claude'], 'linked'); assert.equal(r['.claude-work'], 'linked'); assert.equal(r['.claude-accounts/one'], 'linked');
  assert.match(r['.claude-accounts/two'], /skipped/); assert.ok(!('.claude-old' in r));
  assert.ok(linkSkill(home).filter(x => x.status === 'ok').length === 3);
});

test('the server stops when the app goes away', async () => {
  const exited = new Promise(r => server.once('exit', r));
  server.stdin.end();
  assert.equal(await Promise.race([exited, sleep(4000).then(() => 'still running')]), 0);
});
