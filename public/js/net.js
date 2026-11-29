// Minimal Socket.IO-compatible client over a native WebSocket. It keeps the
// existing `socket.on / emit / timeout / connected` call sites working without
// pulling a large client library into the Workers deployment.
//
// Wire protocol (JSON text frames):
//   client -> server : { "event": "room:create", "data": {...}, "ack": 7 }
//   server -> client : { "event": "game:init", "data": {...} }
//   server -> client : { "ack": 7, "data": { "ok": true } }

function defaultUrl() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function connect(options = {}) {
  const {
    url = defaultUrl(),
    reconnection = true,
    reconnectionDelay = 600,
    reconnectionDelayMax = 3500,
    timeout = 8000,
  } = options;

  const listeners = new Map();
  const pending = new Map();
  let nextAckId = 1;
  let ws = null;
  let connectTimer = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let closedByUser = false;

  const socket = {
    id: null,
    connected: false,
    on,
    off,
    emit,
    timeout: timeoutEmitter,
    connect,
    disconnect,
  };

  function on(event, handler) {
    let handlers = listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      listeners.set(event, handlers);
    }
    handlers.add(handler);
    return socket;
  }

  function off(event, handler) {
    if (handler) listeners.get(event)?.delete(handler);
    else listeners.delete(event);
    return socket;
  }

  function emitLocal(event, payload) {
    const handlers = listeners.get(event);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`${event} handler failed`, error);
      }
    }
  }

  function emit(event, payload, ack) {
    if (typeof payload === 'function') {
      ack = payload;
      payload = undefined;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (typeof ack === 'function') queueMicrotask(() => ack(new Error('offline')));
      return;
    }
    const message = { event };
    if (payload !== undefined) message.data = payload;
    if (typeof ack === 'function') {
      const id = nextAckId++;
      message.ack = id;
      pending.set(id, ack);
    }
    try {
      ws.send(JSON.stringify(message));
    } catch (error) {
      if (message.ack !== undefined) pending.delete(message.ack);
      if (typeof ack === 'function') ack(error);
    }
  }

  function timeoutEmitter(ms) {
    return {
      emit(event, payload, callback) {
        if (typeof payload === 'function') {
          callback = payload;
          payload = undefined;
        }
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          if (callback) callback(new Error('timeout'));
        }, ms);
        emit(event, payload, (error, response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (callback) callback(error, response);
        });
      },
    };
  }

  function handleMessage(raw) {
    if (typeof raw !== 'string') return;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message) return;
    if (Number.isInteger(message.ack)) {
      const callback = pending.get(message.ack);
      if (!callback) return;
      pending.delete(message.ack);
      callback(null, message.data);
      return;
    }
    if (typeof message.event === 'string') emitLocal(message.event, message.data);
  }

  function scheduleReconnect() {
    if (closedByUser || reconnectTimer) return;
    const delay = Math.min(reconnectionDelayMax, reconnectionDelay * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      open();
    }, delay);
  }

  function open() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearTimeout(reconnectTimer);
    reconnectTimer = null;

    let current;
    try {
      current = new WebSocket(url);
    } catch (error) {
      emitLocal('connect_error', error);
      scheduleReconnect();
      return;
    }
    ws = current;

    connectTimer = setTimeout(() => {
      if (socket.connected) return;
      try {
        current.close();
      } catch {
        // Already closed.
      }
    }, timeout);

    current.addEventListener('open', () => {
      if (ws !== current) return;
      clearTimeout(connectTimer);
      connectTimer = null;
      socket.connected = true;
      reconnectAttempt = 0;
      emitLocal('connect');
    });

    current.addEventListener('message', (event) => handleMessage(event.data));

    current.addEventListener('close', (event) => {
      if (ws !== current) return;
      clearTimeout(connectTimer);
      connectTimer = null;
      const wasConnected = socket.connected;
      socket.connected = false;
      socket.id = null;
      ws = null;
      for (const callback of pending.values()) callback(new Error('disconnect'));
      pending.clear();
      if (wasConnected) {
        emitLocal('disconnect', { reason: event.reason || 'transport close' });
      } else {
        emitLocal('connect_error', new Error(event.reason || 'connection failed'));
      }
      // 4000 = this seat was resumed elsewhere. Reconnecting here would take
      // the seat back and start a reconnect fight between the two tabs.
      if (reconnection && !closedByUser && event.code !== 4000) scheduleReconnect();
    });

    // Browsers fire `error` immediately before `close`; the close handler owns
    // the state transition and reconnection scheduling.
    current.addEventListener('error', () => {});
  }

  function connect() {
    closedByUser = false;
    open();
    return socket;
  }

  function disconnect() {
    closedByUser = true;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearTimeout(connectTimer);
    connectTimer = null;
    for (const callback of pending.values()) callback(new Error('disconnect'));
    pending.clear();
    if (socket.connected) {
      socket.connected = false;
      emitLocal('disconnect', { reason: 'client disconnect' });
    }
    socket.id = null;
    if (ws) {
      const current = ws;
      ws = null;
      try {
        current.close(1000, 'client disconnect');
      } catch {
        // Already closed.
      }
    }
  }

  return socket;
}
