// A small Socket.IO-shaped hub over raw WebSockets. The room/game code only
// needs `socket.id`, `socket.data`, `socket.on/emit/join/leave/disconnect` and
// `io.to(target).emit()` / `io.sockets.sockets.get(id)`, so this shim keeps the
// authoritative game logic unchanged while running on Cloudflare Workers.
//
// Wire protocol (JSON text frames):
//   client -> server : { "event": "room:create", "data": {...}, "ack": 7 }
//   server -> client : { "event": "game:init", "data": {...} }
//   server -> client : { "ack": 7, "data": { "ok": true } }

export class SocketHub {
  constructor({ createId = () => crypto.randomUUID() } = {}) {
    this.sockets = { sockets: new Map() };
    this.rooms = new Map();
    this.connectionListeners = [];
    this.createId = createId;
  }

  on(event, listener) {
    if (event === 'connection') this.connectionListeners.push(listener);
  }

  /** Wrap an accepted WebSocket (Durable Object or test double). */
  accept(webSocket) {
    const socket = new HubSocket(this, webSocket, this.createId());
    this.sockets.sockets.set(socket.id, socket);

    webSocket.addEventListener('message', (event) => {
      this.#receive(socket, event.data);
    });
    webSocket.addEventListener('close', () => {
      this._disconnect(socket);
    });
    webSocket.addEventListener('error', () => {
      this._disconnect(socket);
    });

    for (const listener of this.connectionListeners) {
      try {
        listener(socket);
      } catch (error) {
        console.error('connection handler failed', error);
      }
    }
    return socket;
  }

  /** Same shape as Socket.IO's broadcast helper. */
  to(target) {
    return { emit: (event, payload) => this.#emitTo(target, event, payload) };
  }

  join(socket, room) {
    if (socket.closed) return;
    let members = this.rooms.get(room);
    if (!members) {
      members = new Set();
      this.rooms.set(room, members);
    }
    members.add(socket);
  }

  leave(socket, room) {
    const members = this.rooms.get(room);
    if (!members) return;
    members.delete(socket);
    if (members.size === 0) this.rooms.delete(room);
  }

  closeAll() {
    for (const socket of [...this.sockets.sockets.values()]) socket.disconnect();
  }

  /** Idempotent teardown; room code relies on the `disconnect` listener. */
  _disconnect(socket) {
    if (socket.closed) return;
    socket.closed = true;

    const handlers = [...(socket.handlers.get('disconnect') ?? [])];
    for (const handler of handlers) {
      try {
        handler();
      } catch (error) {
        console.error('disconnect handler failed', error);
      }
    }
    socket.handlers.clear();

    this.sockets.sockets.delete(socket.id);
    for (const [code, members] of this.rooms) {
      members.delete(socket);
      if (members.size === 0) this.rooms.delete(code);
    }
  }

  #receive(socket, data) {
    if (typeof data !== 'string') return;
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!message || typeof message.event !== 'string') return;

    const ack = Number.isInteger(message.ack)
      ? (payload) => socket._send({ ack: message.ack, data: payload })
      : null;
    socket._dispatch(message.event, message.data, ack);
  }

  #emitTo(target, event, payload) {
    const members = this.rooms.get(target);
    if (members) {
      for (const socket of members) socket._send({ event, data: payload });
      return;
    }
    const socket = this.sockets.sockets.get(target);
    if (socket) socket._send({ event, data: payload });
  }
}

export class HubSocket {
  constructor(hub, webSocket, id) {
    this.hub = hub;
    this.websocket = webSocket;
    this.id = id;
    this.data = {};
    this.closed = false;
    this.handlers = new Map();
  }

  on(event, handler) {
    let handlers = this.handlers.get(event);
    if (!handlers) {
      handlers = new Set();
      this.handlers.set(event, handlers);
    }
    handlers.add(handler);
  }

  off(event, handler) {
    this.handlers.get(event)?.delete(handler);
  }

  emit(event, payload) {
    this._send({ event, data: payload });
  }

  join(room) {
    this.hub.join(this, room);
  }

  leave(room) {
    this.hub.leave(this, room);
  }

  /**
   * `replaced` is passed as `disconnect(true)` by the room code when a seat is
   * resumed from a newer connection. Code 4000 tells that stale tab not to
   * auto-reconnect and steal the seat back.
   */
  disconnect(replaced = false) {
    // Clean up immediately, then close the transport. The transport's close
    // event may arrive later; `_disconnect` is idempotent.
    this.hub._disconnect(this);
    try {
      this.websocket.close(
        replaced ? 4000 : 1001,
        replaced ? 'session replaced' : 'server closed',
      );
    } catch {
      // The socket is already gone.
    }
  }

  _send(message) {
    if (this.closed) return;
    try {
      this.websocket.send(JSON.stringify(message));
    } catch {
      // The transport closed between our check and this send.
    }
  }

  _dispatch(event, payload, ack) {
    const handlers = this.handlers.get(event);
    if (!handlers || handlers.size === 0) return;
    for (const handler of [...handlers]) {
      try {
        handler(payload, ack);
      } catch (error) {
        console.error(`${event} handler failed`, error);
      }
    }
  }
}
