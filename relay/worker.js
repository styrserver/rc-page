// SuperMods Remote relay: introduces a phone to its PC, then WebRTC connects them directly.
// wss://<host>/v1/<room>, room = 32 hex characters. Everything one socket sends goes to the others in the same
// room. Nothing is stored or logged. The relay is not trusted: both ends sign or encrypt every message.
// POST /v1/push { endpoint, auth, body, ttl? } passes one notification, encrypted by the PC, to the phone browser's push
// service (those accept no sends from a web page) and answers { status }.
const ROOM_PATH = /^\/v1\/([0-9a-f]{32})$/;
const MAX_CHARS = 16000;
const MAX_SOCKETS = 6;
const MAX_MESSAGES = 40; // per socket per minute
const ORIGINS = new Set(['https://bestiaryarena.com', 'https://www.bestiaryarena.com', 'https://styrserver.github.io']);
// Push services of Chrome, Safari and Firefox. Nothing else may be reached through the relay.
const PUSH_HOST = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)?push\.apple\.com|updates\.push\.services\.mozilla\.com)$/;
const PUSH_AUTH = /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/;
const PUSH_TTL = 3600; // most seconds a push service keeps it for a phone that is offline

// One IPv6 customer has a whole /64.
function networkOf(request) {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}
function originAllowed(request, env) {
  const origin = request.headers.get('Origin') || '';
  return ORIGINS.has(origin) || (!!origin && (env.EXTRA_ORIGINS || '').split(',').includes(origin));
}

async function push(request, env) {
  if (request.method !== 'POST') return new Response('POST only', { status: 405 });
  if (!originAllowed(request, env)) return new Response('Forbidden', { status: 403 });
  const answer = (status, data) => new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json', 'Access-Control-Allow-Origin': request.headers.get('Origin'), Vary: 'Origin' } });
  if (!(await env.PUSHES.limit({ key: networkOf(request) })).success) return answer(429, { error: 'too many' });
  if (Number(request.headers.get('Content-Length')) > MAX_CHARS) return answer(413, { error: 'too large' });
  let url, auth, body, ttl;
  try {
    const text = await request.text();
    if (text.length > MAX_CHARS) return answer(413, { error: 'too large' });
    const data = JSON.parse(text);
    url = new URL(data.endpoint);
    auth = data.auth;
    ttl = Number.isInteger(data.ttl) && data.ttl > 0 ? Math.min(data.ttl, PUSH_TTL) : PUSH_TTL;
    body = Uint8Array.from(atob(data.body), (c) => c.charCodeAt(0));
  } catch (_) { return answer(400, { error: 'bad request' }); }
  const test = env.TEST_PUSH_HOST && url.host === env.TEST_PUSH_HOST; // wrangler dev only, see e2e.mjs
  if (!test && (url.protocol !== 'https:' || url.port || url.username || !PUSH_HOST.test(url.hostname))) return answer(400, { error: 'unknown push service' });
  if (typeof auth !== 'string' || !PUSH_AUTH.test(auth) || body.length > 4096) return answer(400, { error: 'bad request' });
  try {
    const res = await fetch(url, { method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(10000),
      headers: { Authorization: auth, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' } });
    return answer(200, { status: res.status });
  } catch (_) { return answer(502, { error: 'push service not reachable' }); }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/push') return push(request, env);
    const match = ROOM_PATH.exec(pathname);
    if (!match) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
    if (!originAllowed(request, env)) return new Response('Forbidden', { status: 403 });
    // New connections per minute and network, see wrangler.toml.
    if (!(await env.CONNECTS.limit({ key: networkOf(request) })).success) return new Response('Too many connections', { status: 429 });
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  }
};

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    // Answered without waking the room, so an idle PC costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response('Room is full', { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_CHARS) return ws.close(1009, 'too large');
    const minute = Math.floor(Date.now() / 60000);
    const seen = ws.deserializeAttachment();
    const count = seen && seen.minute === minute ? seen.count + 1 : 1;
    if (count > MAX_MESSAGES) return ws.close(1008, 'too many messages');
    ws.serializeAttachment({ minute, count });
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      try { other.send(message); } catch (_) { /* closing */ }
    }
  }

  webSocketClose(ws) {
    try { ws.close(); } catch (_) { /* already closed */ }
  }
}
