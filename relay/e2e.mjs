// End-to-end test of the direct link: real relay (wrangler dev), real extension engine, real page, real WebRTC in Chrome.
//   node relay/e2e.mjs <extension folder> <wrangler.js> <chrome> [screenshot folder]
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const [EXT, WRANGLER, CHROME, SHOTS] = process.argv.slice(2);
const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 8931, RELAY = 8932, CDP = 8933;
const PAGE = `http://localhost:${PORT}`, PC = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (s, a, b) => { if (s.split(a).length !== 2) throw new Error('not found once: ' + a); return s.replace(a, () => b); };
let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' :: ' + extra)); };

const client = readFileSync(join(EXT, 'content/client.js'), 'utf8').replace(/\r\n/g, '\n');
const from = client.indexOf('window.SuperModRemote = '), linkAt = client.indexOf('window.SuperModLink = ');
let engine = client.slice(from, client.indexOf('\n})();', linkAt) + 6);
engine = engine.replace(/const LK_RELAY_URL = '[^']*';/, `const LK_RELAY_URL = 'ws://127.0.0.1:${RELAY}';`);
engine = put(engine, `const LK_PAGE_ORIGIN = 'https://styrserver.github.io';`, `const LK_PAGE_ORIGIN = '${PAGE}';`);
const ms = readFileSync(join(EXT, 'mods/Super_Mods/Mod_Settings.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (a, b) => ms.slice(ms.indexOf(a), ms.indexOf(b, ms.indexOf(a)));
const uiHtml = cut('<div id="remote-link-section"', '`;\n        rightColumn.appendChild(remoteContent)');
const uiJs = cut('// SuperMods Remote for everyone: pair', '// Admin sign-in for chat moderation (window');
const locale = JSON.parse(readFileSync(join(EXT, 'assets/locales/en-US.json'), 'utf8')), words = { ...locale.common, ...locale.mods.betterUI };
const pcHtml = `<!DOCTYPE html><meta charset="utf-8"><body style="background:#222;width:420px;font-family:sans-serif"><div id="c"></div><script>
window.applied = 0; window.logs = [];
['log', 'warn', 'error'].forEach((k) => { const real = console[k]; console[k] = (...a) => { logs.push(a.map((x) => x && x.message || String(x)).join(' ')); real(...a); }; });
window.BARemoteMods = { demo: { title: 'Demo', signature: () => String(applied), getSchema: () => [], getConfig: () => ({ n: applied, big: '\\u00e9'.repeat(200000) }), apply: () => { applied++; return { ok: true, msg: 'applied' }; } } };
${engine}
const W = ${JSON.stringify(words)}, t = (k) => { const v = W[k.split('.').pop()]; if (!v) throw new Error('missing ' + k); return v; };
const tReplace = (k, r) => Object.entries(r).reduce((s, [a, b]) => s.replace('{' + a + '}', b), t(k));
const settingsCheckboxRowHtml = (id, l) => '<div><label><input type="checkbox" id="' + id + '">' + l + '</label></div>';
const applyAdvancedActionButtonStyle = () => {}, modSettingsModalWatchCleanups = [], content = document.getElementById('c');
content.innerHTML = \`${uiHtml}\`;
${uiJs}
</script>`;
let page = readFileSync(join(HERE, '../index.html'), 'utf8');
page = page.replace(/const RELAY_URL = '[^']*';/, `const RELAY_URL = 'ws://127.0.0.1:${RELAY}';`).replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:${RELAY}`);
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (path === '/pc') res.end(pcHtml);
  else if (path.startsWith('/rc-page/')) res.end(page);
  else { res.statusCode = 404; res.end(); }
}).listen(PORT);

const relay = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(RELAY), '--ip', '127.0.0.1', '--var', `EXTRA_ORIGINS:${PAGE},${PC}`],
  { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
let relayLog = '';
relay.stdout.on('data', (d) => { relayLog += d; }); relay.stderr.on('data', (d) => { relayLog += d; });
const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', `--remote-debugging-port=${CDP}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'rc-e2e-'))}`, 'about:blank'], { stdio: 'ignore' });
const until = async (what, fn, limit = 15000) => { const end = Date.now() + limit; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(100); } console.log('  timeout: ' + what + ' (' + last + ')'); return false; };

let socket, seq = 0; const waiting = new Map();
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
async function tab(url, context) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId: context });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p) => cdp(m, p, sessionId);
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  const self = {
    call, close: () => cdp('Target.closeTarget', { targetId }),
    js: async (expression) => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; },
    go: async (u) => { await call('Page.navigate', { url: u }); await until('load ' + u, () => self.js('document.readyState === "complete"')); },
    shot: async (name) => { if (SHOTS) writeFileSync(join(SHOTS, name + '.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
  };
  await self.go(url);
  return self;
}
const phoneTab = async () => {
  const { browserContextId } = await cdp('Target.createBrowserContext');
  const p = await tab(PAGE + '/rc-page/', browserContextId);
  await p.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
  await p.call('WebAuthn.enable');
  p.auth = (await p.call('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
  return p;
};
const pair = (p, code) => p.js(`$('pairCode').value = ${JSON.stringify(code)}; $('pairBtn').click()`);
const newCode = async (pc) => { await pc.js(`document.querySelector('#remote-link-pair').click()`); return until('code', () => pc.js('(() => { const p = SuperModLink.getInfo().pairing; return p && p.code; })()')); };
const online = (p) => until('phone connected', () => p.js('connected && synced'));
// What a person can see of the controls: only the app screen may show any.
const controls = (p) => p.js(`['app', 'dock', 'stick', 'autoBtn', 'tabBar'].filter((id) => $(id).offsetHeight > 0).join()`);
const unlock = (p) => until('unlock box', () => p.js(`!$('unlockBox').classList.contains('hidden')`));
const info = (pc) => pc.js('SuperModLink.getInfo()');

try {
  await until('relay', async () => (await fetch(`http://127.0.0.1:${RELAY}/`)).status === 404, 40000);
  const { webSocketDebuggerUrl } = await until('chrome', async () => (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json());
  socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r) => { socket.onopen = r; });
  socket.onmessage = (e) => { const m = JSON.parse(e.data); const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); };
  const upgrade = (origin) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: RELAY, path: '/v1/' + 'a'.repeat(32), headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(origin ? { Origin: origin } : {}) } });
    req.on('upgrade', (res, s) => { s.destroy(); resolve(res.statusCode); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  const codes = await Promise.all([upgrade(PAGE), upgrade('https://evil.example'), upgrade('')]);
  check('relay: own origin in, foreign or missing origin out', codes.join() === '101,403,403', codes.join());

  const pc = await tab(PC + '/pc'), a = await phoneTab(), b = await phoneTab();
  check('page: pairing shown', await a.js(`!$('pairBox').classList.contains('hidden') && $('app').classList.contains('hidden')`));
  check('pair screen: no controls visible', await controls(a) === '', await controls(a));
  let code = await newCode(pc);
  check('code has 16 characters', /^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/.test(code), code);
  check('code is on screen in Mod Settings', await until('shown', () => pc.js(`document.querySelector('#remote-link-code').textContent === '${code}' && document.querySelector('#remote-link-code').offsetHeight > 0`), 3000));
  await pc.shot('pc-code'); await a.shot('phone-pair');

  await pair(b, 'AAAA-BBBB-CCCC-DDDD');
  await sleep(1500);
  check('wrong code: the PC sees nothing', !(await info(pc)).pairing.request);
  await b.go(PAGE + '/rc-page/');

  await pair(a, code.toLowerCase());
  await until('request', async () => (await info(pc)).pairing?.request);
  check('nothing stored before Allow', (await info(pc)).phones.length === 0);
  await pc.shot('pc-allow');
  await pc.js(`document.querySelector('#remote-link-no').click()`);
  check('Deny: phone is told, nothing stored', await until('denied', () => a.js(`/refused/.test($('pairMsg').textContent)`)) && (await info(pc)).phones.length === 0);

  code = await newCode(pc);
  await a.go(`${PAGE}/rc-page/?x=1#pair=${code}`);
  check('private link fills the code and leaves the address bar', await a.js(`$('pairCode').value === '${code}' && !location.hash`));
  await a.js(`$('pairBtn').click()`);
  await until('request', async () => (await info(pc)).pairing?.request);
  await pair(b, code);
  await sleep(1000);
  await pc.js(`document.querySelector('#remote-link-yes').click()`);
  await until('paired', () => a.js('!!linkOf()'));
  check('one code pairs one phone', (await info(pc)).phones.length === 1 && !await b.js('!!linkOf()'));
  await b.go(PAGE + '/rc-page/');

  check('one phone only: no second pairing', await pc.js(`document.querySelector('#remote-link-pair').offsetHeight === 0 && SuperModLink.startPairing().then(() => false, (e) => e.message === 'max-phones')`));
  check('2-step setup asked', await unlock(a), await a.js(`$('conn').textContent`));
  await a.shot('phone-2step');
  check('2-step setup screen: no controls visible', await controls(a) === '', await controls(a));
  await a.js(`linkSend({ t: 'cmd', command: { cmd: 'setConfig', nonce: 'early', ts: Date.now(), args: '{"mod":"demo","config":{}}' } })`);
  await sleep(500);
  check('no command and no data before 2-step', await pc.js('applied') === 0 && await a.js('currentState === null'));
  await a.js(`$('unlockBtn').click()`);
  check('connects after 2-step setup', await online(a), await a.js(`$('conn').textContent + ' / ' + $('unlockMsg').textContent`));
  check('controls appear once let in', /app.*dock/.test(await controls(a)) && await a.js(`$('gate').offsetHeight === 0`), await controls(a));
  check('large state arrives whole', await a.js(`JSON.parse(currentState.configsJson).demo.config.big.length === 200000`));
  await a.js(`sendCommand('setConfig', { mod: 'demo', config: {} })`);
  check('command runs once and is confirmed', await until('confirm', () => a.js(`!pending && /applied/.test($('cmdMsg').textContent)`)) && await pc.js('applied') === 1);
  await pc.shot('pc-connected'); await a.shot('phone-connected');
  const raids = await a.js(`(() => {
    const names = Array.from({ length: 30 }, (_, i) => 'Raid ' + i);
    renderState({ ...currentState, coreActive: true, settingsJson: '{}', catalogJson: JSON.stringify(names.map((n) => ({ n, r: 'Region' }))), liveJson: JSON.stringify([{ n: 'Raid 20', x: null }]) });
    $('liveList').querySelector('button').click();
    const box = document.querySelector('.raid.found').getBoundingClientRect();
    return JSON.stringify([document.querySelectorAll('#raidList .raid:not(.hidden)').length, $('search').value, activeTab, box.top > 0 && box.bottom < innerHeight]);
  })()`);
  check('opening a live raid keeps the whole raid list', raids === '[30,"","raid",true]', raids);

  await a.go(PAGE + '/rc-page/');
  check('reload within 15 minutes: no new prompt', await online(a) && await a.js(`$('unlockBox').classList.contains('hidden')`));

  await pc.js('SuperModLink.setTwoStep(false); SuperModLink.setTwoStep(true)');
  check('2-step switched on drops the phone and asks again', await unlock(a));
  check('locked again: controls hidden', await controls(a) === '', await controls(a));
  await a.shot('phone-locked');
  await a.js(`linkSend({ t: 'passkey', clientData: btoa(JSON.stringify({ type: 'webauthn.get', challenge: 'x', origin: '${PAGE}' })), authData: btoa('x'.repeat(37)), sig: btoa('0') })`);
  await sleep(700);
  check('forged passkey answer refused', !(await info(pc)).phones[0].connected);
  await unlock(a);
  await a.call('WebAuthn.setUserVerified', { authenticatorId: a.auth, isUserVerified: false });
  await a.js(`$('unlockBtn').click()`);
  await sleep(1000);
  check('failed fingerprint: still locked', !(await info(pc)).phones[0].connected);
  await a.call('WebAuthn.setUserVerified', { authenticatorId: a.auth, isUserVerified: true });
  await until('unlocks', async () => { await a.js(`!$('unlockBox').classList.contains('hidden') && !$('unlockBtn').disabled && $('unlockBtn').click()`); return a.js('connected'); });
  check('unlock with the passkey connects', await online(a), await a.js(`$('unlockMsg').textContent`));

  // Someone who knows the room and the phone id, but not the phone's key.
  const link = await a.js('linkOf()');
  const answers = await b.js(`(async () => { const got = []; const ws = await openRelay(${JSON.stringify(link.room)}, (m) => got.push(m.k)); ws.send(JSON.stringify({ k: 'offer', from: ${JSON.stringify(link.id)}, body: JSON.stringify({ sid: 's', sdp: 'v=0' }), sig: btoa('x'.repeat(64)) })); await new Promise((r) => setTimeout(r, 1000)); ws.close(); return got; })()`);
  check('offer with a wrong signature ignored', answers.length === 0 && await a.js('connected'), JSON.stringify(answers));

  const pcLog = (await pc.js('logs')).join('\n'), phoneLog = await a.js(`logLines.join('\\n')`);
  check('PC log tells the story', ['pairing started', 'waiting for Allow', 'relay: online', 'waiting for 2-step setup', '2-step passed', 'passed recently', 'refused', 'wrong signature', 'Command ok'].every((s) => pcLog.includes(s)), pcLog);
  check('phone log tells the story', ['own routes', 'offer sent', 'PC answered', 'route ', '2-step', 'ready'].every((s) => phoneLog.includes(s)), phoneLog);
  const secret = [code, code.replace(/-/g, ''), link.room, link.id, link.pub].find((s) => (pcLog + phoneLog).includes(s));
  check('no secrets or addresses in either log', !secret && !/a=candidate|\b\d+\.\d+\.\d+\.\d+\b/.test(pcLog + phoneLog), pcLog + phoneLog);
  if (SHOTS) writeFileSync(join(SHOTS, 'logs.txt'), pcLog + '\n\n--- phone\n' + phoneLog);
  const pc2 = await tab(PC + '/pc');
  check('second game tab waits', (await info(pc2)).status === 'waiting');
  await pc.close();
  check('second tab takes over when the first closes', await until('takeover', async () => (await info(pc2)).status === 'online'));
  check('phone reconnects to it (asks 2-step)', await until('asked', () => a.js(`!$('unlockBox').classList.contains('hidden')`), 30000), await a.js(`$('conn').textContent`));
  await a.js(`$('unlockBtn').click()`);
  await online(a);
  // A reloaded game tab has forgotten who was verified, so opening the page needs the passkey again.
  const reopen = async () => { await pc2.go(PC + '/pc'); await until('pc online', async () => (await info(pc2)).status === 'online'); await a.go(PAGE + '/rc-page/'); };
  await reopen();
  check('opening the page asks for the passkey without a tap', await online(a) && await a.js(`logLines.join().includes('asks for 2-step passkey')`), await a.js(`logLines.join('\\n')`));
  await a.call('WebAuthn.setUserVerified', { authenticatorId: a.auth, isUserVerified: false });
  await reopen();
  check('refused automatic prompt: button stays, no error', await until('refused', () => a.js(`logLines.join().includes('(automatic)')`)) && await a.js(`!connected && $('unlockBtn').offsetHeight > 0 && !$('unlockBtn').disabled && $('unlockMsg').classList.contains('hidden')`));
  await a.call('WebAuthn.setUserVerified', { authenticatorId: a.auth, isUserVerified: true });
  await a.js(`$('unlockBtn').click()`);
  check('the button unlocks after that', await online(a));
  const roomOf = () => pc2.js("JSON.parse(localStorage.superModLink).room");
  const oldRoom = await roomOf();
  await pc2.js(`document.querySelector('#remote-link-phones button').click()`);
  check('Remove on the PC sends the phone back to pairing', await until('removed', () => a.js(`!linkOf() && /removed on the PC/.test($('pairMsg').textContent)`), 5000), await a.js(`$('conn').textContent`));
  check('PC is off with no phones left', await until('off', async () => { const i = await info(pc2); return !i.phones.length && i.status === 'off'; }));

  code = await newCode(pc2);
  await b.go(PAGE + '/rc-page/');
  await pair(b, code);
  await until('request', async () => (await info(pc2)).pairing?.request);
  await pc2.js(`document.querySelector('#remote-link-yes').click()`);
  await unlock(b); await b.js(`$('unlockBtn').click()`); await online(b);
  check('a new phone gets a new relay room', /^[0-9a-f]{32}$/.test(oldRoom) && /^[0-9a-f]{32}$/.test(await roomOf()) && await roomOf() !== oldRoom);
  const framed = await b.js(`new Promise((r) => { const f = document.createElement('iframe'); f.src = location.pathname + '?framed'; f.onload = () => r(f.contentDocument.body.children.length); document.body.append(f); setTimeout(() => r('no load'), 4000); })`);
  check('the page shows nothing inside a frame', framed === 0 || framed === 'no load', String(framed));
  await b.js(`window.confirm = () => true; $('logoutBtn').click()`);
  check('after unpairing: pair screen, no controls', await controls(b) === '' && await b.js(`$('pairBox').offsetHeight > 0 && currentState === null`));
  check('Unpair on the phone removes it from the PC', await until('gone', async () => (await info(pc2)).phones.length === 0));
} catch (e) {
  check('test ran to the end', false, e.stack);
} finally {
  if (failures) console.log(relayLog.slice(-1500));
  try { await cdp('Browser.close'); } catch (_) { chrome.kill(); }
  relay.kill(); server.close();
  console.log(failures ? failures + ' FAILED' : 'All link cases pass');
  process.exit(failures ? 1 : 0);
}
