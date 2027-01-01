// Shows the notifications a paired PC sends while the page is closed. It caches nothing.
// Event kinds come from pushTo() in the extension's content/client.js. Each is [news, detail or '']: every notification has the
// app's name as its title, the news on the first line below and the detail on the next. {n} is names or a count, {k} how many, {t} when the raid ends, {c} Beast Coins.
const TEXTS = {
  en: {
    test: ['Notifications work', ''],
    shiny: ['Shiny {n}', ''],
    'shiny-unnamed': ['Shiny drop', ''],
    raid: ['Raid: {n}', ''],
    'raid-until': ['Raid: {n}', 'Until {t}'],
    'raid-many': ['{k} raids', '{n}'],
    stamina: ['Stamina full', ''],
    potions: ['Out of potions', ''],
    bought: ['Potion bought', '{c} coins, {n} used'],
    'buy-price': ['Auto-buy off', 'New price: {c} coins'],
    'buy-failed': ['Auto-buy off', 'Purchase failed. Reload game'],
    'bag-creature': ['Creature bag full', ''],
    'bag-equipment': ['Equipment bag full', ''],
    'bag-both': ['Both bags full', ''],
    other: ['Something happened in your game', '']
  },
  pt: {
    test: ['Notificações funcionando', ''],
    shiny: ['Shiny: {n}', ''],
    'shiny-unnamed': ['Drop shiny', ''],
    raid: ['Raid: {n}', ''],
    'raid-until': ['Raid: {n}', 'Até {t}'],
    'raid-many': ['{k} raids', '{n}'],
    stamina: ['Stamina cheia', ''],
    potions: ['Sem poções', ''],
    bought: ['Poção comprada', '{c} Beast Coins, {n} compras'],
    'buy-price': ['Compra automática desligada', 'Novo preço: {c} Beast Coins'],
    'buy-failed': ['Compra automática desligada', 'Falha na compra. Recarregue o jogo'],
    'bag-creature': ['Bolsa de criaturas cheia', ''],
    'bag-equipment': ['Bolsa de equipamentos cheia', ''],
    'bag-both': ['Bolsas cheias', ''],
    other: ['Algo aconteceu no seu jogo', '']
  }
};
// One notification per group: the newest replaces the one before it. Other kinds are a group of their own.
const GROUPS = { bought: 'buy', 'buy-price': 'buy', 'buy-failed': 'buy', 'bag-creature': 'bag', 'bag-equipment': 'bag' };
// The icon picked in the page's settings; the same database as idb() in index.html.
const pickedIcon = () => new Promise((resolve, reject) => {
  const open = indexedDB.open('supermod-remote', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('keys');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const base = open.result, req = base.transaction('keys').objectStore('keys').get('icon');
    req.onsuccess = () => { base.close(); resolve(req.result || 'hat'); };
    req.onerror = () => { base.close(); reject(req.error); };
  };
}).catch(() => 'hat');
// The phone's own 12 or 24 hour clock, with the weekday when it is not today.
function clock(time, lang) {
  const at = new Date(time), hour = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? hour : at.toLocaleDateString(lang, { weekday: 'short' }) + ' ' + hour;
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// What the group's notification still on screen holds: shiny names, [raid, end] pairs or the kind of news.
const shownData = (tag) => self.registration.getNotifications({ tag }).then((list) => (list[0] && list[0].data) || {}).catch(() => ({}));
const isRaid = (r) => Array.isArray(r) && typeof r[0] === 'string';
async function notify(data) {
  const pt = data.lang === 'pt', texts = pt ? TEXTS.pt : TEXTS.en, lang = pt ? 'pt-BR' : 'en';
  const tag = Object.prototype.hasOwnProperty.call(GROUPS, data.e) ? GROUPS[data.e] : String(data.e);
  const old = await shownData(tag), keep = { e: data.e };
  let kind = data.e, n = String(data.n || ''), k = 1, until = data.x;
  if (kind === 'shiny') {
    keep.names = [...n.split(', '), ...(Array.isArray(old.names) ? old.names : [])]; // '': a drop without a name
    n = keep.names.filter(Boolean).join(', '); // newest first
    if (!n) kind = 'shiny-unnamed';
  } else if (kind === 'raid') {
    // r: [[name, end or null], ...]; an older PC build sends the names in n and a shared end in x.
    const fresh = Array.isArray(data.r) && data.r.some(isRaid) ? data.r.filter(isRaid) : n.split(', ').map((name) => [name, data.x]);
    const live = (Array.isArray(old.raids) ? old.raids : []).filter(([name, end]) => end > Date.now() && !fresh.some((r) => r[0] === name));
    keep.raids = [...fresh, ...live].sort((a, b) => (a[1] || Infinity) - (b[1] || Infinity) || 0); // soonest end first
    k = keep.raids.length;
    until = keep.raids[0][1];
    n = keep.raids.map(([name, end]) => name + (k > 1 && Number.isFinite(end) ? ' ' + clock(end, lang) : '')).join(', ');
    kind = k > 1 ? 'raid-many' : Number.isFinite(until) ? 'raid-until' : 'raid';
  } else if (tag === 'bag' && old.e && old.e !== kind) kind = keep.e = 'bag-both';
  const known = typeof kind === 'string' && Object.prototype.hasOwnProperty.call(texts, kind);
  const values = { n: () => n.slice(0, 300), k: () => String(k), t: () => clock(until, lang), c: () => String(Number(data.c) || 0) };
  const lines = texts[known ? kind : 'other'].map((text) => text.replace(/\{([nktc])\}/g, (_, key) => values[key]()));
  // badge: Android's status bar; renotify: it still makes a sound when it replaces an old one.
  await self.registration.showNotification('SuperMods Remote', { body: lines.filter(Boolean).join('\n'), tag, renotify: true, data: keep, badge: 'icons/badge-96.png', icon: 'icons/' + await pickedIcon() + '-192.png' });
}
// Browsers require a visible notification for every push, so an unreadable one still shows something.
let last = Promise.resolve(); // one after the other: each looks at what the one before it shows
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json() || {}; } catch (_) { /* shows "other" */ }
  last = last.catch(() => {}).then(() => notify(data));
  e.waitUntil(last);
});
// A raid opens the Raid tab (openFromNotification() in index.html), anything else the page as it was.
self.addEventListener('notificationclick', (e) => {
  const raid = !!e.notification.data && e.notification.data.e === 'raid';
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    if (!open.length) return self.clients.openWindow(raid ? './#raid' : './');
    if (raid) open[0].postMessage({ open: 'raid' });
    return open[0].focus();
  }));
});
