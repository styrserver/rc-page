// End-to-end test of the direct link: real relay (wrangler dev), real extension engine, real page, real WebRTC in Chrome.
//   node relay/e2e.mjs <extension folder> <wrangler.js> <chrome> [screenshot folder, or ''] [part]
// part: "alerts" (notifications) or "link" (everything else). Both together cover all and can run at the same time.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { webcrypto as wc } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const [EXT, WRANGLER, CHROME, SHOTS, PART = 'all'] = process.argv.slice(2);
if (!['all', 'alerts', 'link'].includes(PART)) throw new Error('unknown part: ' + PART);
const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = PART === 'alerts' ? 8941 : 8931, RELAY = PORT + 1, CDP = PORT + 2, PUSH = PORT + 3;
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
// The test's push service has no https, and nobody waits a minute.
engine = put(engine, `new URL(endpoint).protocol !== 'https:' || `, '');
engine = put(engine, 'const LK_ALERT_MS = 20 * 1000;', 'const LK_ALERT_MS = 200;');
engine = put(engine, 'const LK_ALERT_SETTLE_MS = 60 * 1000;', 'const LK_ALERT_SETTLE_MS = 1500;');
engine = put(engine, 'const LK_POTIONS_MS = 30 * 60 * 1000;', 'const LK_POTIONS_MS = 3000;');
engine = put(engine, 'const LK_TEST_MS = 5 * 1000;', 'const LK_TEST_MS = 1000;');
engine = put(engine, 'const LK_RETRY_MS = 30 * 1000;', 'const LK_RETRY_MS = 1000;');
const ms = readFileSync(join(EXT, 'mods/Super_Mods/Mod_Settings.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (a, b) => ms.slice(ms.indexOf(a), ms.indexOf(b, ms.indexOf(a)));
const uiHtml = cut('<div id="remote-link-section"', '`;\n        rightColumn.appendChild(remoteContent)');
const uiJs = cut('// SuperMods Remote for everyone: pair', '// Admin sign-in for chat moderation (window');
const locale = JSON.parse(readFileSync(join(EXT, 'assets/locales/en-US.json'), 'utf8')), words = { ...locale.common, ...locale.mods.betterUI };
const pcHtml = `<!DOCTYPE html><meta charset="utf-8"><body style="background:#222;width:420px;font-family:sans-serif"><div id="c"></div><script>
window.applied = 0; window.logs = [];
['log', 'warn', 'error'].forEach((k) => { const real = console[k]; console[k] = (...a) => { logs.push(a.map((x) => x && x.message || String(x)).join(' ')); real(...a); }; });
window.BARemoteMods = { demo: { title: 'Demo', signature: () => String(applied), getSchema: () => [], getConfig: () => ({ n: applied, big: '\\u00e9'.repeat(200000) }), apply: () => { applied++; return { ok: true, msg: 'applied' }; } } };
let onBoard; window.player = {}; window.raids = { live: [{ n: 'Old Raid', x: Date.now() + 9e6 }], selected: ['Picked Raid'] };
window.state = { player: { getSnapshot: () => ({ context: player }) }, board: { subscribe: (f) => { onBoard = f; } }, utils: { getMonster: () => ({ metadata: { name: 'Rat' } }) } };
window.BAWait = { gameState: (f) => f() };
window.battle = (seed, rewardScreen) => { onBoard({ context: { serverResults: { seed, rewardScreen } } }); onBoard({ context: { serverResults: { seed, rewardScreen } } }); };
${engine}
SuperModRemote.setCore({ raids: () => raids, commands: { setSettings: (a) => { window.raidArgs = a; return { ok: true, msg: 'settings applied' }; } }, getState: () => ({ acceptsEdits: true, catalogJson: JSON.stringify([{ n: 'Own Raid', r: 'R' }, { n: 'Picked Raid', r: 'R' }]) }) });
const W = ${JSON.stringify(words)}, t = (k) => { const v = W[k.split('.').pop()]; if (!v) throw new Error('missing ' + k); return v; };
const tReplace = (k, r) => Object.entries(r).reduce((s, [a, b]) => s.replace('{' + a + '}', b), t(k));
const settingsCheckboxRowHtml = (id, l) => '<div><label><input type="checkbox" id="' + id + '">' + l + '</label></div>';
window.asked = []; const askInSettingsModal = async (_, o) => { asked.push(o.text); return { choice: o.buttons[0].value }; };
const applyAdvancedActionButtonStyle = () => {}, modSettingsModalWatchCleanups = [], content = document.getElementById('c');
content.innerHTML = \`${uiHtml}\`;
${uiJs}
</script>`;
let page = readFileSync(join(HERE, '../index.html'), 'utf8');
page = page.replace(/const RELAY_URL = '[^']*';/, `const RELAY_URL = 'ws://127.0.0.1:${RELAY}';`).replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:${RELAY}`);
const sw = readFileSync(join(HERE, '../sw.js'), 'utf8');
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (path === '/pc') res.end(pcHtml);
  else if (path === '/rc-page/sw.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(sw); }
  else if (path.startsWith('/rc-page/')) res.end(page);
  else { res.statusCode = 404; res.end(); }
}).listen(PORT);

// Stands in for Google, Apple or Mozilla: opens each notification the way the phone's browser would (RFC 8291).
const b64u = (b) => Buffer.from(b).toString('base64url');
const phoneKeys = await wc.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const phonePub = Buffer.from(await wc.subtle.exportKey('raw', phoneKeys.publicKey)), phoneAuth = Buffer.from(wc.getRandomValues(new Uint8Array(16)));
const subscription = { endpoint: `http://127.0.0.1:${PUSH}/send/1`, p256dh: b64u(phonePub), auth: b64u(phoneAuth) };
const hkdf = async (salt, ikm, info, n) => Buffer.from(await wc.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await wc.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
async function openPush(body) {
  const salt = body.subarray(0, 16), sender = body.subarray(21, 21 + body[20]), sealed = body.subarray(21 + body[20]);
  const shared = Buffer.from(await wc.subtle.deriveBits({ name: 'ECDH', public: await wc.subtle.importKey('raw', sender, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, phoneKeys.privateKey, 256));
  const secret = await hkdf(phoneAuth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), phonePub, sender]), 32);
  const key = await wc.subtle.importKey('raw', await hkdf(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
  const plain = Buffer.from(await wc.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12) }, key, sealed));
  if (plain.at(-1) !== 2) throw new Error('no end mark');
  return JSON.parse(plain.subarray(0, -1));
}
async function vapidOk(header) {
  const [, head, claims, sig, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  const key = await wc.subtle.importKey('raw', Buffer.from(k, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const c = JSON.parse(Buffer.from(claims, 'base64url'));
  return c.aud === `http://127.0.0.1:${PUSH}` && c.exp * 1000 > Date.now() && c.exp * 1000 < Date.now() + 864e5 && /^https:/.test(c.sub)
    && wc.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(sig, 'base64url'), Buffer.from(head + '.' + claims));
}
const pushed = []; let pushAnswer = 201;
const pushServer = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part);
  try { pushed.push({ ...await openPush(Buffer.concat(parts)), signed: await vapidOk(req.headers.authorization), coding: req.headers['content-encoding'], ttl: req.headers.ttl }); } catch (e) { pushed.push({ broken: e.message }); }
  res.statusCode = pushAnswer; res.end();
}).listen(PUSH);

const relay = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(RELAY), '--ip', '127.0.0.1', '--inspector-port', String(PORT + 4), '--persist-to', mkdtempSync(join(tmpdir(), 'rc-relay-')), '--var', `EXTRA_ORIGINS:${PAGE},${PC}`, '--var', `TEST_PUSH_HOST:127.0.0.1:${PUSH}`],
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
    call, context, close: () => cdp('Target.closeTarget', { targetId }),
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

  const relayPush = async (data, origin = PAGE) => (await fetch(`http://127.0.0.1:${RELAY}/v1/push`, { method: 'POST', headers: origin ? { Origin: origin } : {}, body: JSON.stringify(data) })).status;
  const sample = { auth: 'vapid t=a.b.c, k=d', body: 'AAAA' };
  const refused = [await relayPush({ ...sample, endpoint: subscription.endpoint }, 'https://evil.example'), await relayPush({ ...sample, endpoint: subscription.endpoint }, '')];
  for (const endpoint of ['https://example.com/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'http://169.254.169.254/', 'nonsense']) refused.push(await relayPush({ ...sample, endpoint }));
  refused.push(await relayPush({ ...sample, auth: 'Bearer x', endpoint: subscription.endpoint }));
  check('relay: notifications only from our pages and only to push services', refused.join() === '403,403,' + Array(8).fill(400).join() && !pushed.length, refused.join());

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
  check('wrong code: the phone does not claim the PC was reached', !await b.js(`/Press Allow/.test($('pairMsg').textContent)`), await b.js(`$('pairMsg').textContent`));
  check('wrong code: hint, and Pair works again without a reload', await until('hint', () => b.js(`/check the code/.test($('pairMsg').textContent) && !$('pairBtn').disabled`)));
  check('pairing: how long it searches and when it stops', await b.js(`/^Searching for \\d+ s\\. Stops in 4 min \\d+ s\\.$/.test($('pairInfo').textContent)`), await b.js(`$('pairInfo').textContent`));

  await pair(b, code.toLowerCase());
  await until('request', async () => (await info(pc)).pairing?.request);
  check('right code after a wrong one: the PC confirms it', await until('seen', () => b.js(`/^Press Allow/.test($('pairMsg').textContent) && $('pairBtn').disabled`)));
  await pc.js(`document.querySelector('#remote-link-no').click()`);
  await until('denied', () => b.js(`/refused/.test($('pairMsg').textContent)`));
  code = await newCode(pc);
  await pair(a, code.toLowerCase());
  await until('request', async () => (await info(pc)).pairing?.request);
  check('nothing stored before Allow', (await info(pc)).phones.length === 0);
  await pc.shot('pc-allow');
  await pc.js(`document.querySelector('#remote-link-no').click()`);
  check('Deny: phone is told, nothing stored', await until('denied', () => a.js(`/refused/.test($('pairMsg').textContent)`)) && (await info(pc)).phones.length === 0 && await a.js(`$('pairInfo').textContent === ''`));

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
  const shown = () => a.js(`$('walletBox').classList.contains('hidden') ? '' : [...document.querySelectorAll('#wallet .stat-row')].map((r) => r.textContent).join()`);
  check('no balances from the PC: no account box', await shown() === '');
  await pc.js(`Object.assign(player, { gold: 1234567, coin: 4, dust: 3, monsters: [{}, {}], equips: new Array(40).fill({}), inventory: {} }); 0`);
  check('balances appear', await until('wallet', async () => (await shown()).startsWith('Gold1,234,567,Beast Coins4,Dust3,')), await shown());
  check('a full bag is red, one with room is not', await a.js(`[...document.querySelectorAll('#wallet b.bad')].map((b) => b.textContent).join()`) === '40/40', await shown());
  await a.js(`window.stateBefore = currentState`); await pc.js(`player.gold = 9`);
  check('a changed balance arrives without the whole state', await until('gold', async () => (await shown()).startsWith('Gold9,')) && await a.js(`currentState === stateBefore`));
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

  if (PART !== 'link') {
  // Notifications. The headless browser has no push service, so its address is replaced by the test's.
  await cdp('Browser.grantPermissions', { origin: PAGE, permissions: ['notifications'], browserContextId: a.context });
  await a.js(`makePush = async () => (${JSON.stringify(subscription)}); toggleSettings(true)`);
  const got = async (e, limit = 4000) => { const hit = await until(e, () => pushed.find((p) => p.e === e || p.broken), limit); pushed.length = 0; return hit; };
  await a.js(`(() => { renderState({ ...currentState, catalogJson: JSON.stringify([{ n: 'Own Raid', r: 'R' }, { n: 'Picked Raid', r: 'R' }]) }); selectTab('raid'); const row = [...document.querySelectorAll('#raidList .raid')].find((r) => r.dataset.raid === 'Own Raid'); row.querySelector('.js-on').click(); row.querySelector('.js-floor').value = 'auto-10'; $('applyBtn').click(); })()`);
  check('raid settings: only the edits are sent, then nothing is left to apply', await until('raid saved', () => pc.js('!!window.raidArgs')) && await until('clean', () => a.js('!pending && !formDirty'))
    && await pc.js('JSON.stringify(raidArgs)') === '{"edits":{"raids":{"Own Raid":{"on":true,"floor":"auto-10"}}}}', await pc.js('JSON.stringify(window.raidArgs)'));
  await a.js(`selectTab('home')`);
  check('notifications: off at first', await a.js(`!!pcAlerts && $('alertOn').textContent === 'All notifications: Off' && $('alertEvents').offsetHeight === 0`), await a.js(`$('alertMsg').textContent`));
  await pc.js(`battle('s0', { monsterDrop: { gameId: 1, shiny: true } })`);
  await a.js(`$('alertOn').click()`);
  check('notifications: switched on', await until('on', () => a.js(`pcAlerts.on && $('alertOn').textContent === 'All notifications: On' && $('alertMsg').offsetHeight === 0 && $('alertEvents').offsetHeight > 0 && !$('alertOn').disabled`)), await a.js(`$('alertMsg').textContent`));
  await a.js(`$('alertTest').click()`);
  const test = await got('test');
  check('test notification arrives, encrypted and signed', test && test.signed === true && test.coding === 'aes128gcm' && Number(test.ttl) > 0 && test.lang === 'en', JSON.stringify(test));
  check('phone hears that the test was sent', await until('sent', () => a.js(`/Test sent/.test($('alertMsg').textContent)`)));
  await pc.js(`battle('s1', { monsterDrop: { gameId: 1, shiny: true }, monsterContainerIsFull: true }); player.staminaWillBeFullAt = Date.now() + 500; raids.live.push({ n: 'Quiet Raid', x: Date.now() + 9e6 })`);
  // 120 stamina at most, none back yet: the map's cost decides whether one more battle is possible.
  await pc.js(`window.cost = 5; window.BAAutomation = { getSelectedFloorStaminaCost: () => cost }; player.monsters = []; player.inventory = { stamina1: 1 }`); await sleep(500); await pc.js(`player.inventory = {}; cost = 500`);
  await sleep(1500);
  check('nothing is sent for events that are off', !pushed.length, JSON.stringify(pushed));
  await a.js(`['alertShiny', 'alertStamina', 'alertPotions', 'alertBought', 'alertBag'].forEach((id) => $(id).click()); $('alertRaid').value = 'selected'; $('alertRaid').dispatchEvent(new Event('change', { bubbles: true }))`);
  await until('saved', () => pc.js(`(() => { const p = JSON.parse(localStorage.superModLink).phones[0].alerts; return p && p.shiny && p.bag && p.stamina && p.potions && p.bought && p.raid === 'selected'; })()`));
  await pc.js(`battle('s2', { monsterDrop: { gameId: 1, shiny: false } }); battle('s3', { monsterDrop: { gameId: 1, shiny: true } })`);
  await sleep(800);
  check('shiny drop: one notification with the name', pushed.length === 1 && pushed[0].e === 'shiny' && pushed[0].n === 'Rat', JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`raids.live.push({ n: 'Other Raid', x: Date.now() + 9e6 }, { n: 'Picked Raid', x: Date.now() + 6e5 })`);
  await sleep(1000);
  check('raid: only the selected one, once', pushed.length === 1 && pushed[0].e === 'raid' && pushed[0].n === 'Picked Raid' && pushed[0].x > Date.now() && pushed[0].ttl > 500 && pushed[0].ttl <= 600, JSON.stringify(pushed)); pushed.length = 0;
  await a.js(`$('alertRaid').value = 'list'; $('alertRaid').dispatchEvent(new Event('change', { bubbles: true }))`);
  await until('list', () => a.js(`!!document.querySelector('#alertRaids [data-id="Own Raid"]')`));
  await a.js(`document.querySelector('#alertRaids [data-id="Own Raid"]').click()`);
  await until('list saved', () => pc.js(`JSON.parse(localStorage.superModLink).phones[0].alerts.raids.join() === 'Own Raid'`));
  await a.shot('phone-notifications');
  await pc.js(`raids.live = raids.live.filter((r) => r.n !== 'Picked Raid')`);
  await sleep(500);
  await pc.js(`raids.live.push({ n: 'Picked Raid', x: Date.now() + 9e6 }, { n: 'Own Raid', x: Date.now() + 9e6 })`);
  await sleep(1000);
  check('raid: own list', pushed.length === 1 && pushed[0].n === 'Own Raid', JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`raids.live = []`); await sleep(500);
  await a.js(`document.querySelector('#alertRaids [data-id="Picked Raid"]').click()`);
  await until('both saved', () => pc.js(`JSON.parse(localStorage.superModLink).phones[0].alerts.raids.length === 2`));
  await pc.js(`raids.live = [{ n: 'Picked Raid', x: Date.now() + 9e5 }, { n: 'Own Raid', x: Date.now() + 6e5 }]`); await sleep(1000);
  check('raids with different ends: each with its own', pushed.length === 1 && pushed[0].r?.length === 2 && pushed[0].r.every((r) => r[1] > Date.now()) && pushed[0].r[0][1] - pushed[0].r[1][1] > 2e5 && pushed[0].ttl > 800 && pushed[0].ttl <= 900, JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`player.staminaWillBeFullAt = Date.now() + 60000`); await sleep(500);
  await pc.js(`player.staminaWillBeFullAt = Date.now() - 1000`); await sleep(700);
  check('stamina filled by a potion: no notification', !pushed.length, JSON.stringify(pushed));
  await pc.js(`player.staminaWillBeFullAt = Date.now() + 600`);
  check('stamina full: notification', (await got('stamina'))?.e === 'stamina');
  await pc.js(`cost = 500; player.inventory = { stamina3: 1 }`); await sleep(3500);
  check('a potion left, no stamina: no notification', !pushed.length, JSON.stringify(pushed));
  await pc.js(`cost = 5; player.inventory = {}`); await sleep(700);
  check('no potions, stamina for a battle: no notification', !pushed.length, JSON.stringify(pushed));
  await pc.js(`cost = 500`); await sleep(700);
  await pc.js(`cost = 5`); await sleep(3500);
  await pc.js(`cost = 500`); await sleep(700);
  check('no potions and no stamina: one notification', pushed.length === 1 && pushed[0].e === 'potions', JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`window.supply = 'buying'; window.bestiaryAutomator = { getPotionSupply: () => supply }`); await sleep(700);
  check('a potion that will be bought: not "out of potions"', !pushed.length, JSON.stringify(pushed));
  await pc.js(`supply = 'ended'`); await sleep(700);
  check('nothing more can be bought: "out of potions" once', pushed.length === 1 && pushed[0].e === 'potions', JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`[{ ok: true, spent: 15 }, { ok: true, spent: 20, priceChanged: true }, { ok: false, reason: 'failed' }, { ok: false, reason: 'limit' }].forEach((r) => SuperModLink.reportPurchase(r, 1, 5))`); await sleep(1000);
  check('purchases: bought, new price, failed', pushed.length === 3 && pushed.some((p) => p.e === 'bought' && p.c === 15 && p.n === '1/5') && pushed.some((p) => p.e === 'buy-price' && p.c === 20) && pushed.some((p) => p.e === 'buy-failed'), JSON.stringify(pushed)); pushed.length = 0;
  await pc.js(`for (let i = 0; i < 4; i++) battle('b' + i, { equipContainerIsFull: i % 2 === 0 })`);
  await sleep(800);
  check('bag full: once, even when it keeps filling up', pushed.length === 1 && pushed[0].e === 'bag-equipment', JSON.stringify(pushed)); pushed.length = 0;
  await a.js(`$('alertOn').click()`);
  check('switch off: no push address left on the PC', await until('off', () => a.js(`!pcAlerts.on && $('alertOn').textContent === 'All notifications: Off' && $('alertEvents').offsetHeight === 0`))
    && await pc.js(`JSON.parse(localStorage.superModLink).phones[0].push === null`));
  await a.js(`$('alertOn').click()`);
  check('switch on again: the choices are kept', await until('on again', () => a.js(`pcAlerts.on && $('alertOn').textContent === 'All notifications: On' && $('alertShiny').checked`)));
  await a.js(`linkSend({ t: 'alerts', push: { endpoint: 'x', p256dh: 'AA', auth: 'AA' } })`);
  check('a damaged push address is refused', await until('dropped', () => a.js('!connected'))
    && await pc.js(`JSON.parse(localStorage.superModLink).phones[0].push.endpoint`) === subscription.endpoint);
  check('locked: raid list gone from the settings', await a.js(`$('alertRaids').children.length === 0 && $('alertForm').offsetHeight === 0`));
  await online(a);
  pushAnswer = 503;
  await pc.js(`battle('s3a', { monsterDrop: { gameId: 1, shiny: true } })`);
  await until('first try', () => pushed.length === 1); pushAnswer = 201;
  await sleep(2500);
  check('a busy push service: tried once more', pushed.length === 2 && pushed.every((p) => p.e === 'shiny'), JSON.stringify(pushed)); pushed.length = 0;
  pushAnswer = 410;
  await pc.js(`battle('s4', { monsterDrop: { gameId: 1, shiny: true } })`);
  check('an address the browser gave up is forgotten', await until('forgotten', () => pc.js(`JSON.parse(localStorage.superModLink).phones[0].push === null`)));
  pushAnswer = 201; pushed.length = 0;
  check('no push address or key in the PC log', !(await pc.js('logs')).join().includes('/send/1'));

  check('service worker registers under the page rules', await a.js(`navigator.serviceWorker.register('sw.js', { scope: './' }).then(() => navigator.serviceWorker.ready).then((r) => !!r.active)`));
  // Headless Chrome delivers no push events, so the worker's own handlers are called here.
  const handlers = {}, opened = [], posted = []; let cards = [], windows = [];
  new Function('self', sw)({ addEventListener: (k, f) => { handlers[k] = f; }, registration: {
    getNotifications: async ({ tag }) => cards.filter((c) => c.tag === tag),
    showNotification: async (title, o) => { cards = [...cards.filter((c) => c.tag !== o.tag), { title, ...o }]; }
  }, clients: { matchAll: async () => windows, openWindow: async (u) => opened.push(u) } });
  const show = async (...texts) => { // each text is one push; returns what is then on screen
    const waits = [];
    for (const text of texts) handlers.push({ data: { json: () => JSON.parse(typeof text === 'string' ? text : JSON.stringify(text)) }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const out = cards.map((c) => (c.title === 'SuperMods Remote' ? '' : 'TITLE ' + c.title + ' ') + c.body.replace('\n', '|') + (c.renotify ? '' : ' SILENT')).join(' / '); return out;
  };
  const shows = async (name, pushes, want) => { cards = []; const out = await show(...pushes); check('sw: ' + name, want instanceof RegExp ? want.test(out) : out === want, out); };
  const soon = Date.now() + 6e5, later = Date.now() + 9e5;
  await shows('one shiny', [{ e: 'shiny', n: 'Rat $&' }], 'Shiny Rat $&');
  await shows('shinies share one notification', [{ e: 'shiny', n: 'Rat' }, { e: 'shiny', n: '' }, { e: 'shiny', n: 'Wasp, Dragon' }], 'Shiny Wasp, Dragon, Rat');
  await shows('shiny without a name', [{ e: 'shiny', n: '' }], 'Shiny drop');
  await shows('one raid with its end', [{ e: 'raid', n: 'Rats', x: soon, r: [['Rats', soon]] }], /^Raid: Rats\|Until (\w+ )?\d+:\d\d( [AP]M)?$/);
  await shows('raid without an end', [{ e: 'raid', n: 'Rats', r: [['Rats', null]] }], 'Raid: Rats');
  await shows('raids: merged, soonest end first', [{ e: 'raid', n: 'Rats', r: [['Rats', later]] }, { e: 'raid', n: 'Orcs', r: [['Orcs', soon]] }], /^2 raids\|Orcs [^,]*\d+:\d\d[^,]*, Rats [^,]*\d+:\d\d[^,]*$/);
  await shows('raids: an ended one drops out', [{ e: 'raid', n: 'Rats', r: [['Rats', Date.now() - 1]] }, { e: 'raid', n: 'Orcs', r: [['Orcs', soon]] }], /^Raid: Orcs\|Until /);
  await shows('raids from an older PC build', [{ e: 'raid', n: 'Rats, Orcs' }], '2 raids|Rats, Orcs');
  await shows('both bags', [{ e: 'bag-creature' }, { e: 'bag-equipment' }, { e: 'bag-creature' }], 'Both bags full');
  await shows('same bag twice', [{ e: 'bag-creature' }, { e: 'bag-creature' }], 'Creature bag full');
  await shows('buying shares one notification', [{ e: 'bought', c: 15, n: '1/5' }, { e: 'buy-failed' }, { e: 'buy-price', c: 20 }], 'Auto-buy off|New price: 20 coins');
  await shows('bought', [{ e: 'bought', c: 15, n: '1/5' }], 'Potion bought|15 coins, 1/5 used');
  await shows('Portuguese', [{ e: 'stamina', lang: 'pt' }], 'Stamina cheia');
  for (const bad of ['{"e":"constructor"}', 'not json', 'null', '{"e":"raid-many-x"}']) await shows('unknown push ' + bad, [bad], 'Something happened in your game');
  const tap = async (data) => { let wait; handlers.notificationclick({ notification: { close() {}, data }, waitUntil: (p) => { wait = p; } }); await wait; };
  await tap({ e: 'raid' }); await tap({ e: 'stamina' }); await tap(null);
  windows = [{ focus: async () => posted.push('focus'), postMessage: (m) => posted.push(m.open) }];
  await tap({ e: 'raid' }); await tap({ e: 'shiny' });
  check('sw: a raid opens the Raid tab, the rest the page', opened.join() === './#raid,./,./' && posted.join() === 'raid,focus,focus', opened + ' ' + posted);
  await a.js(`document.querySelector('#setIcon [data-icon=codex]').click()`);
  check('picked icon is used everywhere and kept for notifications', await until('icon', () => a.js(`idb('readonly', (s) => s.get('icon')).then((v) => v === 'codex' && JSON.parse(localStorage.rcPagePrefs).icon === 'codex' && document.querySelector('link[rel=manifest]').href.endsWith('/icons/codex.webmanifest') && [...document.querySelectorAll('.app-icon, .tab[data-tab=home] img')].every((i) => i.src.endsWith('/icons/codex-32.png')))`)));
  await a.js('toggleSettings(false)');
  await a.js(`selectTab('home'); navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: 'raid' } }))`);
  check('tapped raid, page open: Raid tab', await a.js(`activeTab === 'raid'`));
  await a.go('about:blank'); await a.go(PAGE + '/rc-page/#raid');
  check('tapped raid, page closed: opens on the Raid tab, clean address', await online(a) && await a.js(`activeTab === 'raid' && $('tab-raid').offsetHeight > 0 && !location.hash`), await a.js(`activeTab + location.hash`));
  }

  if (PART !== 'alerts') {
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
  const searching = (re) => a.js(`${re}.test($('connInfo').textContent) && $('connInfo').offsetHeight > 0`);
  check('connected: no search text', await a.js(`$('connInfo').textContent === ''`));
  await pc2.go('about:blank');
  check('the step is shown', await until('step', () => a.js(`/Waiting for your PC/.test($('lockStatus').textContent)`), 45000));
  check('a failed try says why', await until('why', () => a.js(`/PC not reachable/.test($('lockStatus').textContent)`), 25000));
  check('game closed: search time and next try', await until('waiting', () => searching('/^Searching for \\d+ s, try \\d+\\nNext try in \\d+ s\\. Keeps/')), await a.js(`$('connInfo').textContent`));
  await a.shot('phone-searching');
  check('the next try keeps the last reason', await until('reason', () => searching('/try [2-9]\\nLast try: PC not reachable/'), 10000), await a.js(`$('connInfo').textContent`));
  check('search texts in Portuguese', await a.js(`(() => { const was = ptOn; ptOn = true; trCache.clear(); const t = tr('Searching for 1 min 5 s, try 3\\nLast try: PC not reachable. Is the game open and the remote on?') + tr('Searching for 9 s, try 1\\nNext try in 8 s. Keeps trying while this page is open.') + tr('Searching for 9 s. Stops in 4 min 51 s.') + tr('Waiting for Allow. Stops in 9 s.') + tr(NO_RELAY); ptOn = was; trCache.clear(); return !/Searching|Last|Next|Stops|Waiting|reachable|internet\\. /.test(t) && t.includes('1 min 5 s'); })()`));
  await pc2.go(PC + '/pc');
  await until('asked again', () => a.js(`!$('unlockBox').classList.contains('hidden')`), 45000);
  check('PC found: search text gone', await until('gone', () => a.js(`$('connInfo').textContent === ''`), 3000));
  await a.js(`$('unlockBtn').click()`);
  await online(a);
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
  await b.js(`$('logoutBtn').click(); document.querySelector('.ask .danger').click()`);
  check('after unpairing: pair screen, no controls', await until('pair screen', () => b.js(`$('pairBox').offsetHeight > 0 && currentState === null`)) && await controls(b) === '');
  check('Unpair on the phone removes it from the PC', await until('gone', async () => (await info(pc2)).phones.length === 0));

  // Paired with 2-step off, switched on after the setup window has passed.
  const twoStep = `document.querySelector('#remote-link-two-step')`;
  const late = `(() => { const d = JSON.parse(localStorage.superModLink); d.phones[0].enrollUntil = 1; localStorage.superModLink = JSON.stringify(d); })()`;
  const freed = () => until('freed', async () => !(await info(pc2)).phones.length && await pc2.js(`document.querySelector('#remote-link-pair').offsetHeight > 0`));
  const pairPlain = async () => {
    await pc2.js('SuperModLink.setTwoStep(false)');
    code = await newCode(pc2);
    await pair(b, code);
    await until('request', async () => (await info(pc2)).pairing?.request);
    await pc2.js(`document.querySelector('#remote-link-yes').click()`);
    await online(b);
    await pc2.js(late);
  };
  await pairPlain();
  await pc2.js(`${twoStep}.click()`);
  check('2-step on, too late to set up: warned, phone removed, pairing offered', await freed() && await pc2.js('asked.length') === 1 && await pc2.js(`${twoStep}.checked`), JSON.stringify(await info(pc2)));
  check('the phone goes back to pairing', await until('unpaired', () => b.js('!linkOf()')));
  await pairPlain();
  await pc2.js(`(() => { const d = JSON.parse(localStorage.superModLink); d.twoStep = true; localStorage.superModLink = JSON.stringify(d); })()`);
  await b.go(PAGE + '/rc-page/');
  check('missed 2-step setup: the phone says why and its place is free', await until('told', () => b.js(`!linkOf() && /not set up in time/.test($('pairMsg').textContent)`)) && await freed(), await b.js(`$('pairMsg').textContent`));
  }
} catch (e) {
  check('test ran to the end', false, e.stack);
} finally {
  if (failures) console.log(relayLog.slice(-1500));
  try { await cdp('Browser.close'); } catch (_) { chrome.kill(); }
  relay.kill(); server.close(); pushServer.close();
  console.log(failures ? failures + ' FAILED' : 'All link cases pass');
  process.exit(failures ? 1 : 0);
}
