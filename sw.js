// Shows the notifications a paired PC sends while the page is closed. It caches nothing.
// Event kinds come from pushTo() in the extension's content/client.js; {n} is a creature or raid name or a count, {t} when the raid ends, {c} Beast Coins.
const TEXTS = {
  en: {
    test: ['Test received', 'Notifications work on this phone.'],
    shiny: ['Shiny drop!', 'You got a shiny {n}.'],
    'shiny-unnamed': ['Shiny drop!', 'Check your creatures.'],
    raid: ['Raid started', '{n}'],
    'raid-until': ['Raid started', '{n}, ends {t}'],
    stamina: ['Stamina full', 'Time to play: new stamina is being wasted.'],
    potions: ['Out of stamina potions', 'None left that you allow to be used.'],
    bought: ['Stamina potion bought', '{c} Beast Coins spent. Bought in 24 hours: {n}.'],
    'buy-price': ['Automatic buying is off', 'A stamina potion cost {c} Beast Coins, another price than you allowed.'],
    'buy-failed': ['Automatic buying is off', 'Buying a stamina potion failed. Reload the game before you turn it on again.'],
    'bag-creature': ['Creature bag full', 'Make room to keep new drops.'],
    'bag-equipment': ['Equipment bag full', 'Make room to keep new drops.'],
    other: ['SuperMods Remote', 'Something happened in your game.']
  },
  pt: {
    test: ['Teste recebido', 'As notificações funcionam neste celular.'],
    shiny: ['Drop shiny!', 'Você ganhou shiny: {n}.'],
    'shiny-unnamed': ['Drop shiny!', 'Veja suas criaturas.'],
    raid: ['Raid começou', '{n}'],
    'raid-until': ['Raid começou', '{n}, até {t}'],
    stamina: ['Stamina cheia', 'Hora de jogar: a stamina nova está sendo perdida.'],
    potions: ['Sem poções de stamina', 'Não resta nenhuma que você permita usar.'],
    bought: ['Poção de stamina comprada', '{c} Beast Coins gastas. Compradas em 24 horas: {n}.'],
    'buy-price': ['A compra automática está desligada', 'Uma poção de stamina custou {c} Beast Coins, um preço diferente do que você permitiu.'],
    'buy-failed': ['A compra automática está desligada', 'A compra de uma poção de stamina falhou. Recarregue o jogo antes de ligar de novo.'],
    'bag-creature': ['Bolsa de criaturas cheia', 'Libere espaço para novos drops.'],
    'bag-equipment': ['Bolsa de equipamentos cheia', 'Libere espaço para novos drops.'],
    other: ['SuperMods Remote', 'Algo aconteceu no seu jogo.']
  }
};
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
// Browsers require a visible notification for every push, so an unreadable one still shows something.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json() || {}; } catch (_) { /* shows "other" */ }
  const pt = data.lang === 'pt', texts = pt ? TEXTS.pt : TEXTS.en;
  const kind = data.e === 'shiny' && !data.n ? 'shiny-unnamed' : data.e === 'raid' && Number.isFinite(data.x) ? 'raid-until' : data.e;
  const known = typeof kind === 'string' && Object.prototype.hasOwnProperty.call(texts, kind);
  const [title, body] = texts[known ? kind : 'other'];
  const values = { n: () => String(data.n || '').slice(0, 300), t: () => clock(data.x, pt ? 'pt-BR' : 'en'), c: () => String(Number(data.c) || 0) };
  const options = { body: body.replace(/\{([ntc])\}/g, (_, key) => values[key]()), badge: 'icons/badge-96.png' }; // badge: Android's status bar
  // Only the newest of the others is worth keeping; renotify: it still makes a sound when it replaces an old one.
  if (data.e !== 'shiny' && data.e !== 'raid') Object.assign(options, { tag: String(data.e), renotify: true });
  e.waitUntil(pickedIcon().then((icon) => self.registration.showNotification(title, { ...options, icon: 'icons/' + icon + '-192.png' })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => (open.length ? open[0].focus() : self.clients.openWindow('./'))));
});
