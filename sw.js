// Shows the notifications a paired PC sends while the page is closed. It caches nothing.
// Event kinds come from pushTo() in the extension's content/client.js; {n} is a creature or raid name.
const TEXTS = {
  en: {
    test: ['Notifications work', 'Your PC can reach this phone.'],
    shiny: ['Shiny drop!', '{n}'],
    raid: ['Raid started', '{n}'],
    stamina: ['Stamina full', 'Your stamina is full.'],
    'bag-creature': ['Creature bag full', 'New creatures no longer fit.'],
    'bag-equipment': ['Equipment bag full', 'New equipment no longer fits.'],
    other: ['SuperMods Remote', 'Something happened in your game.']
  },
  pt: {
    test: ['As notificações funcionam', 'Seu PC consegue avisar este celular.'],
    shiny: ['Drop shiny!', '{n}'],
    raid: ['Raid começou', '{n}'],
    stamina: ['Stamina cheia', 'Sua stamina está cheia.'],
    'bag-creature': ['Bolsa de criaturas cheia', 'Novas criaturas não cabem mais.'],
    'bag-equipment': ['Bolsa de equipamentos cheia', 'Novos equipamentos não cabem mais.'],
    other: ['SuperMods Remote', 'Algo aconteceu no seu jogo.']
  }
};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// Browsers require a visible notification for every push, so an unreadable one still shows something.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json() || {}; } catch (_) { /* shows "other" */ }
  const texts = data.lang === 'pt' ? TEXTS.pt : TEXTS.en;
  const known = typeof data.e === 'string' && Object.prototype.hasOwnProperty.call(texts, data.e);
  const [title, body] = texts[known ? data.e : 'other'];
  const options = { body: body.replace('{n}', () => String(data.n || '').slice(0, 300)), icon: 'icon-128.png' };
  if (data.e !== 'shiny' && data.e !== 'raid') options.tag = String(data.e); // only the newest of these is worth keeping
  e.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => (open.length ? open[0].focus() : self.clients.openWindow('./'))));
});
