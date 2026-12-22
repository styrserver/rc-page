// SuperMods Remote relay: introduces a phone to its PC, then WebRTC connects them directly.
// wss://<host>/v1/<room>, room = 32 hex characters. Everything one socket sends goes to the others in the same
// room. Nothing is stored or logged. The relay is not trusted: both ends sign or encrypt every message.
const ROOM_PATH = /^\/v1\/([0-9a-f]{32})$/;
const MAX_CHARS = 16000;
const MAX_SOCKETS = 6;
const MAX_MESSAGES = 40; // per socket per minute
const ORIGINS = new Set(['https://bestiaryarena.com', 'https://www.bestiaryarena.com', 'https://styrserver.github.io']);

export default {
  async fetch(request, env) {
    const match = ROOM_PATH.exec(new URL(request.url).pathname);
    if (!match) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
    const extra = (env.EXTRA_ORIGINS || '').split(',');
    const origin = request.headers.get('Origin') || '';
    if (!ORIGINS.has(origin) && !(origin && extra.includes(origin))) return new Response('Forbidden', { status: 403 });
    // New connections per minute and network, see wrangler.toml. One IPv6 customer has a whole /64.
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const network = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
    if (!(await env.CONNECTS.limit({ key: network })).success) return new Response('Too many connections', { status: 429 });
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
