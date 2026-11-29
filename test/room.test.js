import test from 'node:test';
import assert from 'node:assert/strict';

import { CONFIG } from '../public/shared/config.js';
import { RoomManager, normalizeCode } from '../server/room.js';
import { attachGameHandlers } from '../worker/handlers.js';
import { SocketHub } from '../worker/socket-hub.js';

const fastConfig = (overrides = {}) => ({
  ...CONFIG,
  tickMs: 20,
  countdownSeconds: 0.05,
  matchSeconds: 0.4,
  ...overrides,
});

/** Test double for the WebSocket accepted by SocketHub. */
class LoopbackWebSocket extends EventTarget {
  constructor() {
    super();
    this.closed = false;
  }

  send(raw) {
    if (this.closed) return;
    this.dispatchEvent(new CustomEvent('outbound', { detail: JSON.parse(raw) }));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }

  receive(message) {
    if (this.closed) return;
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

/** Speaks the Worker wire protocol from the client side. */
class TestClient {
  constructor(hub) {
    this.ws = new LoopbackWebSocket();
    this.listeners = new Map();
    this.pendingAcks = new Map();
    this.nextAck = 1;
    this.ws.addEventListener('outbound', (event) => this.#receive(event.detail));
    this.socket = hub.accept(this.ws);
  }

  on(event, handler) {
    let handlers = this.listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    handlers.add(handler);
    return this;
  }

  off(event, handler) {
    this.listeners.get(event)?.delete(handler);
    return this;
  }

  emit(event, payload) {
    this.ws.receive({ event, data: payload });
  }

  emitAck(event, payload, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${event} ack`)),
        timeout,
      );
      const id = this.nextAck++;
      this.pendingAcks.set(id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      this.ws.receive({ event, data: payload, ack: id });
    });
  }

  waitFor(event, predicate = () => true, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off(event, handler);
        reject(new Error(`Timed out waiting for ${event}`));
      }, timeout);
      const handler = (payload) => {
        if (!predicate(payload)) return;
        clearTimeout(timer);
        this.off(event, handler);
        resolve(payload);
      };
      this.on(event, handler);
    });
  }

  disconnect() {
    this.socket.disconnect();
  }

  #receive(message) {
    if (Number.isInteger(message.ack)) {
      const callback = this.pendingAcks.get(message.ack);
      if (!callback) return;
      this.pendingAcks.delete(message.ack);
      callback(message.data);
      return;
    }
    const handlers = this.listeners.get(message.event);
    if (!handlers) return;
    for (const handler of [...handlers]) handler(message.data);
  }
}

const createTestServer = (overrides = {}) => {
  const hub = new SocketHub();
  const manager = new RoomManager(hub, { ...CONFIG, ...overrides });
  hub.on('connection', (socket) => attachGameHandlers(manager, socket));
  return {
    hub,
    manager,
    connect: () => new TestClient(hub),
    close: () => {
      manager.closeAll();
      hub.closeAll();
    },
  };
};

const connectClient = async (server) => server.connect();

const closeServer = async (server, clients) => {
  for (const client of clients) client.disconnect();
  server.close();
};

test('room code normalization keeps digits and leading zeros', () => {
  assert.equal(normalizeCode(' 01a23-4 ', 5), '01234');
  assert.equal(normalizeCode('00000', 5), '00000');
  assert.equal(normalizeCode('12 34 56', 5), '12345');
  assert.equal(normalizeCode('ABCDE', 5), '');
});

test('two clients can create and join a room and receive the match', async () => {
  const server = createTestServer(fastConfig());
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    assert.equal(created.ok, true);
    assert.equal(created.you, 0);
    assert.equal(created.code.length, CONFIG.roomCodeLength);
    assert.match(created.code, /^\d{5}$/);
    assert.ok(created.token);

    const hostInitPromise = host.waitFor('game:init');
    const guestInitPromise = guest.waitFor('game:init');
    const joined = await guest.emitAck('room:join', {
      code: created.code,
      name: 'Bo',
    });
    assert.equal(joined.ok, true);
    assert.equal(joined.you, 1);

    const [hostInit, guestInit] = await Promise.all([hostInitPromise, guestInitPromise]);
    assert.equal(hostInit.you, 0);
    assert.equal(guestInit.you, 1);
    assert.equal(hostInit.map.cells.length, CONFIG.cols * CONFIG.rows);
    assert.deepEqual(hostInit.map.cells, guestInit.map.cells);
    assert.equal(hostInit.players[0].name, 'Ada');
    assert.equal(hostInit.players[1].name, 'Bo');

    const snapshot = await host.waitFor('game:snapshot', (state) => state.players.length === 2);
    assert.ok(['countdown', 'playing'].includes(snapshot.phase));
    assert.equal(snapshot.players[0].name, 'Ada');
    assert.equal(snapshot.players[1].name, 'Bo');
  } finally {
    await closeServer(server, clients);
  }
});

test('mouse-targeted skill payloads reach the authoritative game', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 5 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostPlaying = host.waitFor(
      'game:snapshot',
      (snapshot) => snapshot.phase === 'playing',
      4000,
    );
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    await hostPlaying;

    const errorPromise = host.waitFor('game:error');
    host.emit('skill:cast', { skill: 'build', cells: [{ col: 0, row: 0 }] });
    const error = await errorPromise;
    assert.equal(error.skill, 'build');
    assert.equal(error.error, 'target');
  } finally {
    await closeServer(server, clients);
  }
});

test('a third client cannot join a full room and a disconnected player can resume', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 5 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    const extra = await connectClient(server);
    clients.push(host, guest, extra);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostInitPromise = host.waitFor('game:init');
    const guestInitPromise = guest.waitFor('game:init');
    const joined = await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    const [hostInit] = await Promise.all([hostInitPromise, guestInitPromise]);

    const full = await extra.emitAck('room:join', { code: created.code, name: 'Cy' });
    assert.equal(full.ok, false);
    assert.equal(full.error, 'full');

    guest.disconnect();
    const resumed = await connectClient(server);
    clients.push(resumed);
    const resumedInitPromise = resumed.waitFor('game:init');
    const resume = await resumed.emitAck('room:resume', {
      code: created.code,
      token: joined.token,
    });
    assert.equal(resume.ok, true);
    assert.equal(resume.you, 1);
    const init = await resumedInitPromise;
    assert.equal(init.you, 1);
    assert.deepEqual(init.map.cells, hostInit.map.cells);
  } finally {
    await closeServer(server, clients);
  }
});

test('both players can rematch after a timeout and receive a fresh game', async () => {
  const server = createTestServer(
    fastConfig({ countdownSeconds: 0.05, matchSeconds: 0.25 }),
  );
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostInit = host.waitFor('game:init');
    const guestInit = guest.waitFor('game:init');
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    const [firstHostInit] = await Promise.all([hostInit, guestInit]);

    const [hostOver, guestOver] = await Promise.all([
      host.waitFor('game:over', () => true, 4000),
      guest.waitFor('game:over', () => true, 4000),
    ]);
    assert.equal(hostOver.reason, 'timeout');
    assert.equal(guestOver.winner, 'draw');

    const nextHostInit = host.waitFor('game:init');
    const nextGuestInit = guest.waitFor('game:init');
    const firstRematch = await host.emitAck('game:rematch', {});
    assert.equal(firstRematch.ok, true);
    const secondRematch = await guest.emitAck('game:rematch', {});
    assert.equal(secondRematch.ok, true);
    const [newHostInit, newGuestInit] = await Promise.all([nextHostInit, nextGuestInit]);
    assert.equal(newHostInit.map.cells.length, firstHostInit.map.cells.length);
    assert.equal(newGuestInit.you, 1);
    assert.notEqual(newHostInit.map.seed, firstHostInit.map.seed);
  } finally {
    await closeServer(server, clients);
  }
});

test('leaving a room closes it for the other player', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 5 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostInit = host.waitFor('game:init');
    const guestInit = guest.waitFor('game:init');
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    await Promise.all([hostInit, guestInit]);

    const closed = guest.waitFor('room:closed');
    await host.emitAck('room:leave', {});
    const event = await closed;
    assert.equal(event.reason, 'left');
  } finally {
    await closeServer(server, clients);
  }
});

test('a client can toggle cheat mode and freeze the rival', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 8 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostPlaying = host.waitFor(
      'game:snapshot',
      (snapshot) => snapshot.phase === 'playing',
      4000,
    );
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    await hostPlaying;

    const enabled = await host.emitAck('game:cheat', { enabled: true });
    assert.equal(enabled.ok, true);
    const frozen = await host.waitFor(
      'game:snapshot',
      (snapshot) => (snapshot.players?.[1]?.buffs?.freeze ?? 0) > 0,
      3000,
    );
    assert.ok(frozen.players[1].buffs.freeze > 0);

    const disabled = await host.emitAck('game:cheat', { enabled: false });
    assert.equal(disabled.ok, true);
  } finally {
    await closeServer(server, clients);
  }
});

test('developer effects reach the selected target over the socket', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 15 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostPlaying = host.waitFor(
      'game:snapshot',
      (snapshot) => snapshot.phase === 'playing',
      4000,
    );
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    await hostPlaying;

    const fogged = await host.emitAck('dev:effect', { effect: 'fog', target: 'rival' });
    assert.equal(fogged.ok, true);
    const fogSnapshot = await host.waitFor(
      'game:snapshot',
      (snapshot) => (snapshot.players?.[1]?.buffs?.fog ?? 0) > 0,
      3000,
    );
    assert.ok(fogSnapshot.players[1].buffs.fog > 0);

    const examStartFx = host.waitFor(
      'game:fx',
      (payload) =>
        Boolean(
          payload.events?.some(
            (event) => event.type === 'examStart' && event.exam?.questions?.length,
          ),
        ),
      3000,
    );
    const exam = await host.emitAck('dev:effect', { effect: 'exam', target: 'self' });
    assert.equal(exam.ok, true);
    const startEvent = (await examStartFx).events.find((event) => event.type === 'examStart');
    assert.equal(startEvent.exam.questions.length, 3);
    assert.equal(startEvent.exam.questions[0].options.length, 4);

    const examSnapshot = await host.waitFor(
      'game:snapshot',
      (snapshot) => Boolean(snapshot.players?.[0]?.exam?.id),
      3000,
    );
    assert.equal(examSnapshot.players[0].exam.questions, undefined);
  } finally {
    await closeServer(server, clients);
  }
});

test('a frozen player can mash direction keys to thaw', async () => {
  const server = createTestServer(fastConfig({ matchSeconds: 15 }));
  const clients = [];
  try {
    const host = await connectClient(server);
    const guest = await connectClient(server);
    clients.push(host, guest);

    const created = await host.emitAck('room:create', { name: 'Ada' });
    const hostPlaying = host.waitFor(
      'game:snapshot',
      (snapshot) => snapshot.phase === 'playing',
      4000,
    );
    await guest.emitAck('room:join', { code: created.code, name: 'Bo' });
    await hostPlaying;

    const frozen = await host.emitAck('dev:effect', { effect: 'freeze', target: 'rival' });
    assert.equal(frozen.ok, true);
    await host.waitFor(
      'game:snapshot',
      (snapshot) => Boolean(snapshot.players?.[1]?.thaw),
      3000,
    );

    let thawed = null;
    for (let i = 0; i < 9; i += 1) {
      const result = await guest.emitAck('game:thaw', {});
      if (result.thawed) {
        thawed = result;
        break;
      }
    }
    assert.equal(thawed?.thawed, true);
  } finally {
    await closeServer(server, clients);
  }
});
