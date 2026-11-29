// Cloudflare Worker entrypoint.
//
// Static files in `public/` are served by Workers Static Assets. Realtime
// traffic goes to one authoritative Durable Object (`MINE`), which owns every
// room, the 30 Hz simulation loop, and all connected WebSockets for the mine.

import { CONFIG } from '../public/shared/config.js';
import { RoomManager } from '../server/room.js';
import { attachGameHandlers } from './handlers.js';
import { SocketHub } from './socket-hub.js';

const MINE_NAME = 'mine';

function mineStub(env) {
  return env.MINE.get(env.MINE.idFromName(MINE_NAME));
}

export class MineDurableObject {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.startedAt = Date.now();
    this.hub = new SocketHub();
    this.manager = new RoomManager(this.hub, CONFIG);
    this.hub.on('connection', (socket) => attachGameHandlers(this.manager, socket));
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        rooms: this.manager.getRoomCount(),
        uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      });
    }

    if (url.pathname !== '/ws') {
      return new Response('Not found', { status: 404 });
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade.', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Deliberately non-hibernating: room simulations run on in-memory
    // setInterval timers, so the object must stay awake while players play.
    server.accept();
    this.hub.accept(server);

    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health' || url.pathname === '/ws') {
      return mineStub(env).fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
