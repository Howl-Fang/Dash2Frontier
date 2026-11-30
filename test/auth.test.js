import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { io as createClient } from 'socket.io-client';

import { CONFIG } from '../shared/config.js';
import { createGameServer } from '../server/index.js';
import { JsonSessionStore } from '../server/session-store.js';
import { createUserStore, hashPassword, verifyPassword, validateRegistration } from '../server/users.js';

const fastConfig = (overrides = {}) => ({
  ...CONFIG,
  tickMs: 20,
  countdownSeconds: 0.05,
  matchSeconds: 0.5,
  ...overrides,
});

const makeDataDir = () => mkdtempSync(path.join(tmpdir(), 'd2f-auth-'));
const cleanupDir = (dir) => rmSync(dir, { recursive: true, force: true });

const readCookie = (response) => {
  const raw = response.headers.getSetCookie?.() ?? [];
  const cookie = raw.find((entry) => entry.startsWith('d2f.sid='));
  return cookie ? cookie.split(';')[0] : null;
};

const post = (port, route, body, cookie) =>
  fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });

const get = (port, route, cookie) =>
  fetch(`http://127.0.0.1:${port}${route}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });

const waitFor = (socket, event, predicate = () => true, timeout = 6000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeout);
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });

const ackFor = (socket, event, payload, timeout = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event} ack`)), timeout);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });

/* ── Hashing and validation ─────────────────────────────────────────── */

test('passwords hash to a verifiable scrypt string and never match another password', async () => {
  const hash = await hashPassword('correct horse');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.equal(await verifyPassword('correct horse', hash), true);
  assert.equal(await verifyPassword('correct horsE', hash), false);
  assert.equal(await verifyPassword('', hash), false);
  assert.equal(await verifyPassword('correct horse', 'not-a-hash'), false);
  assert.equal(await verifyPassword('correct horse', 'scrypt$1$2$3$bad$bad'), false);

  const again = await hashPassword('correct horse');
  assert.notEqual(again, hash, 'every hash uses a fresh salt');
});

test('registration validation rejects bad input with a usable message', () => {
  assert.equal(validateRegistration({ username: 'ab', name: 'A', password: 'longenough' }).ok, false);
  assert.equal(
    validateRegistration({ username: 'has space', name: 'A', password: 'longenough' }).ok,
    false,
  );
  const noCallSign = validateRegistration({
    username: 'tony',
    name: '',
    password: 'longenough',
  });
  assert.equal(noCallSign.ok, true, 'the call sign defaults to the username');
  assert.equal(noCallSign.name, 'tony');
  assert.equal(validateRegistration({ username: 'tony', name: 'T', password: 'short' }).ok, false);
  assert.equal(
    validateRegistration({ username: 'tony', name: 'T', password: 'x'.repeat(65) }).ok,
    false,
  );

  const ok = validateRegistration({ username: 'tony_1', name: '  Tony   Lee  ', password: 'secret1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.name, 'Tony Lee', 'call sign is trimmed and whitespace-collapsed');
});

test('the user store rejects duplicates, verifies sign-ins and ranks players', async () => {
  const dir = makeDataDir();
  try {
    const store = createUserStore({ file: path.join(dir, 'users.json') });
    const first = await store.register({ username: 'ada', name: 'Ada', password: 'secret1' });
    assert.equal(first.ok, true);
    assert.equal(first.user.username, 'ada');
    assert.equal(first.user.stats.matches, 0);
    assert.equal('password' in first.user, false, 'the public user never carries the hash');

    const duplicate = await store.register({ username: 'ada', name: 'Ada 2', password: 'secret2' });
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.error, /already taken/i);

    assert.equal(await store.verify({ username: 'ada', password: 'wrong' }), null);
    assert.equal(await store.verify({ username: 'nobody', password: 'secret1' }), null);
    const signedIn = await store.verify({ username: 'ada', password: 'secret1' });
    assert.equal(signedIn.name, 'Ada');

    await store.register({ username: 'bob', name: 'Bob', password: 'secret2' });
    store.recordMatch('ada', {
      won: true,
      reason: 'breach',
      elapsedMs: 123_000,
      stats: { blocksMined: 40, skillsUsed: 3, cellsMoved: 88 },
      progress: 1,
    });
    store.recordMatch('ada', { won: false, reason: 'timeout', elapsedMs: 240_000, progress: 0.7 });
    store.recordMatch('bob', {
      won: true,
      reason: 'breach',
      elapsedMs: 150_000,
      stats: { blocksMined: 30, skillsUsed: 1, cellsMoved: 60 },
      progress: 1,
    });

    const ranking = store.ranking(10);
    assert.equal(ranking.length, 2);
    // Both have one win; the higher win rate breaks the tie.
    assert.equal(ranking[0].username, 'bob');
    assert.equal(ranking[0].rank, 1);
    assert.equal(ranking[0].wins, 1);
    assert.equal(ranking[0].matches, 1);
    assert.equal(ranking[0].winRate, 1);
    assert.equal(ranking[0].bestBreachMs, 150_000);

    const adaRow = ranking.find((entry) => entry.username === 'ada');
    assert.equal(adaRow.rank, 2);
    assert.equal(adaRow.wins, 1);
    assert.equal(adaRow.losses, 1);
    assert.equal(adaRow.matches, 2);
    assert.equal(adaRow.bestBreachMs, 123_000);
    assert.equal(adaRow.blocksMined, 40);
    assert.equal(adaRow.skillsUsed, 3);
    assert.ok(Math.abs(adaRow.winRate - 0.5) < 1e-9);
    assert.equal(ranking[1].username, 'ada');

    // A new store instance reads the same file back.
    const reopened = createUserStore({ file: path.join(dir, 'users.json') });
    assert.equal(reopened.count(), 2);
    assert.equal(reopened.ranking(1)[0].username, 'bob');
  } finally {
    cleanupDir(dir);
  }
});

test('a corrupt users file is backed up instead of crashing the server', () => {
  const dir = makeDataDir();
  try {
    const file = path.join(dir, 'users.json');
    writeFileSync(file, '{ this is not valid json');
    const store = createUserStore({ file, clock: () => 1234 });
    assert.equal(store.count(), 0);
    assert.ok(existsSync(`${file}.corrupt-1234`), 'the broken file is kept for inspection');
    assert.equal(createUserStore({ file }).count(), 0, 'the store starts clean after backup');
  } finally {
    cleanupDir(dir);
  }
});

test('a corrupt sessions file is backed up instead of failing to start', () => {
  const dir = makeDataDir();
  try {
    const file = path.join(dir, 'sessions.json');
    writeFileSync(file, '{ not valid json');
    const store = new JsonSessionStore({ file, clock: () => 1234 });
    let count;
    store.length((error, value) => {
      assert.ifError(error);
      count = value;
    });
    assert.equal(count, 0);
    assert.ok(existsSync(`${file}.corrupt-1234`));
  } finally {
    cleanupDir(dir);
  }
});

/* ── HTTP endpoints ─────────────────────────────────────────────────── */

test('register, validate, sign out and sign in over HTTP with a real session cookie', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  try {
    const badRegister = await post(port, '/register', { username: 'x', name: '', password: '1' });
    assert.equal(badRegister.status, 400);
    const badBody = await badRegister.json();
    assert.equal(badBody.ok, false);
    assert.ok(badBody.error);

    const registered = await post(port, '/register', {
      username: 'nina',
      name: 'Nina',
      password: 'secret1',
    });
    assert.equal(registered.status, 200);
    const registerBody = await registered.json();
    assert.equal(registerBody.ok, true);
    assert.equal(registerBody.user.name, 'Nina');
    const cookie = readCookie(registered);
    assert.ok(cookie, 'registration signs the player in');

    const validated = await get(port, '/validate', cookie);
    assert.equal(validated.status, 200);
    assert.equal((await validated.json()).user.username, 'nina');

    assert.equal((await get(port, '/validate')).status, 401, 'no cookie, no session');

    const signedOut = await post(port, '/signout', {}, cookie);
    assert.equal((await signedOut.json()).ok, true);
    assert.equal((await get(port, '/validate', cookie)).status, 401);

    const wrong = await post(port, '/signin', { username: 'nina', password: 'nope' });
    assert.equal(wrong.status, 401);
    assert.match((await wrong.json()).error, /incorrect/i);

    const signedIn = await post(port, '/signin', { username: 'nina', password: 'secret1' });
    assert.equal(signedIn.status, 200);
    const freshCookie = readCookie(signedIn);
    assert.ok(freshCookie);
    assert.notEqual(freshCookie, cookie, 'signing in issues a new session id');

    const me = await get(port, '/api/me', freshCookie);
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.username, 'nina');

    const ranking = await get(port, '/api/ranking', freshCookie);
    const rankingBody = await ranking.json();
    assert.equal(rankingBody.ok, true);
    assert.equal(rankingBody.ranking[0].username, 'nina');
    assert.equal(rankingBody.ranking[0].matches, 0);
  } finally {
    await server.close();
    cleanupDir(dir);
  }
});

test('a signed-in session survives a server restart', async () => {
  const dir = makeDataDir();
  try {
    let server = createGameServer({ config: fastConfig(), dataDir: dir });
    let port = await server.listen(0);
    let cookie;
    try {
      const registered = await post(port, '/register', {
        username: 'restart',
        password: 'secret1',
      });
      assert.equal(registered.status, 200);
      cookie = readCookie(registered);
      assert.ok(cookie, 'registration signs the player in');
    } finally {
      await server.close();
    }

    server = createGameServer({ config: fastConfig(), dataDir: dir });
    port = await server.listen(0);
    try {
      const validated = await get(port, '/validate', cookie);
      assert.equal(validated.status, 200, 'the file-backed session survives a restart');
      assert.equal((await validated.json()).user.username, 'restart');
    } finally {
      await server.close();
    }
  } finally {
    cleanupDir(dir);
  }
});

/* ── Socket + session integration ───────────────────────────────────── */

test('a signed-in player has their seat and stats recorded after a match', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  const sockets = [];
  try {
    const registered = await post(port, '/register', {
      username: 'ivy',
      name: 'Ivy',
      password: 'secret1',
    });
    const cookie = readCookie(registered);
    assert.ok(cookie);

    const authed = createClient(`http://127.0.0.1:${port}`, {
      autoConnect: false,
      reconnection: false,
      forceNew: true,
      transports: ['websocket'],
      extraHeaders: { Cookie: cookie },
    });
    sockets.push(authed);
    const connected = waitFor(authed, 'connect');
    authed.connect();
    await connected;

    const guest = createClient(`http://127.0.0.1:${port}`, {
      autoConnect: false,
      reconnection: false,
      forceNew: true,
      transports: ['websocket'],
    });
    sockets.push(guest);
    const guestConnected = waitFor(guest, 'connect');
    guest.connect();
    await guestConnected;

    const created = await ackFor(authed, 'room:create', { name: 'ignored' });
    assert.equal(created.ok, true);
    assert.equal(created.name, 'Ivy', 'the account call sign wins over the typed name');

    const joined = await ackFor(guest, 'room:join', { code: created.code, name: 'Guest' });
    assert.equal(joined.ok, true);

    const over = await waitFor(authed, 'game:over', undefined, 8000);
    assert.ok(['breach', 'timeout'].includes(over.reason));

    const ranking = await get(port, '/api/ranking', cookie);
    const body = await ranking.json();
    const row = body.ranking.find((entry) => entry.username === 'ivy');
    assert.ok(row, 'the signed-in player appears in the ranking');
    assert.equal(row.matches, 1);
    assert.equal(row.wins + row.losses + row.draws, 1);
    assert.equal(body.ranking.length, 1, 'the guest seat is not recorded');
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.close();
    cleanupDir(dir);
  }
});

test('one account cannot occupy both seats in the same room', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  const sockets = [];
  try {
    const registered = await post(port, '/register', {
      username: 'solo',
      password: 'secret1',
    });
    const cookie = readCookie(registered);
    assert.ok(cookie);

    const connect = async (signedIn) => {
      const client = createClient(`http://127.0.0.1:${port}`, {
        autoConnect: false,
        reconnection: false,
        forceNew: true,
        transports: ['websocket'],
        ...(signedIn ? { extraHeaders: { Cookie: cookie } } : {}),
      });
      sockets.push(client);
      const ready = waitFor(client, 'connect');
      client.connect();
      await ready;
      return client;
    };

    const first = await connect(true);
    const second = await connect(true);
    const created = await ackFor(first, 'room:create', {});
    assert.equal(created.ok, true);
    assert.equal(created.name, 'solo', 'the username doubles as the call sign');

    const blocked = await ackFor(second, 'room:join', { code: created.code });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, 'account');

    // Choosing guest mode is an explicit opt-out of the cookie identity, so
    // the same browser can take the other seat without double-counting stats.
    const guestJoined = await ackFor(second, 'room:join', {
      code: created.code,
      guest: true,
    });
    assert.equal(guestJoined.ok, true, 'guest mode ignores the signed-in cookie');
    assert.equal(guestJoined.name, 'Guest');
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.close();
    cleanupDir(dir);
  }
});
