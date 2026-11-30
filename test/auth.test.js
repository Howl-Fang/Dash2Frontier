import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { io as createClient } from 'socket.io-client';

import { CONFIG } from '../shared/config.js';
import { createGameServer } from '../server/index.js';
import { JsonSessionStore } from '../server/session-store.js';
import { createUserStore } from '../server/users.js';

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

const connectClient = async (port, cookie) => {
  const client = createClient(`http://127.0.0.1:${port}`, {
    autoConnect: false,
    reconnection: false,
    forceNew: true,
    transports: ['websocket'],
    ...(cookie ? { extraHeaders: { Cookie: cookie } } : {}),
  });
  const ready = waitFor(client, 'connect');
  client.connect();
  await ready;
  return client;
};

const VALID_ACCOUNT = Object.freeze({
  username: 'nina',
  avatar: 'Panda',
  name: 'Nina',
  password: 'secret1',
});

/* ── HTTP endpoints ─────────────────────────────────────────────────── */

test('registration validates every field and stores an argon2 hash', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  try {
    const empty = await post(port, '/register', {
      username: 'nina',
      avatar: '',
      name: '',
      password: '',
    });
    assert.match((await empty.json()).error, /cannot be empty/i);

    const spacedUser = await post(port, '/register', {
      ...VALID_ACCOUNT,
      username: 'bad name',
    });
    assert.match((await spacedUser.json()).error, /word chars/i);

    const shortUser = await post(port, '/register', { ...VALID_ACCOUNT, username: 'ab' });
    assert.match((await shortUser.json()).error, /3–16/);

    const longName = await post(port, '/register', {
      ...VALID_ACCOUNT,
      name: 'x'.repeat(17),
    });
    assert.match((await longName.json()).error, /at most 16/i);

    const shortPass = await post(port, '/register', { ...VALID_ACCOUNT, password: '123' });
    assert.match((await shortPass.json()).error, /at least 6/i);

    const longPass = await post(port, '/register', {
      ...VALID_ACCOUNT,
      password: 'x'.repeat(65),
    });
    assert.match((await longPass.json()).error, /at most 64/i);

    const registered = await post(port, '/register', VALID_ACCOUNT);
    assert.deepEqual(await registered.json(), { success: true });
    const cookie = readCookie(registered);
    assert.ok(cookie, 'registration signs the player in');

    const raw = server.store.readUsers().nina;
    assert.match(raw.password, /^\$argon2/);
    assert.notEqual(raw.password, VALID_ACCOUNT.password);
    assert.equal(raw.avatar, 'Panda');
    assert.equal(raw.name, 'Nina');

    const validated = await get(port, '/validate', cookie);
    const body = await validated.json();
    assert.equal(body.user.username, 'nina');
    assert.equal(body.user.name, 'Nina');
    assert.equal(body.user.avatar, 'Panda');
    assert.equal(body.user.stats.matches, 0);
    assert.equal('password' in body.user, false, 'the hash never leaves the server');

    const duplicate = await post(port, '/register', { ...VALID_ACCOUNT, name: 'Nina 2' });
    assert.match((await duplicate.json()).error, /already taken/i);

    const anonymous = await get(port, '/validate');
    assert.match((await anonymous.json()).error, /Not Logged In!/);
  } finally {
    await server.close();
    cleanupDir(dir);
  }
});

test('sign in rotates the session, and sign out only clears the user', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  try {
    const registered = await post(port, '/register', VALID_ACCOUNT);
    const firstCookie = readCookie(registered);
    assert.ok(firstCookie);

    const signedOut = await post(port, '/signout', {}, firstCookie);
    assert.deepEqual(await signedOut.json(), { success: true });
    assert.match(
      (await (await get(port, '/validate', firstCookie)).json()).error,
      /Not Logged In!/,
    );

    const wrong = await post(port, '/signin', { username: 'nina', password: 'wrong-pass' });
    assert.match((await wrong.json()).error, /Incorrect username\/password/i);

    const unknown = await post(port, '/signin', { username: 'nobody', password: 'secret1' });
    assert.match((await unknown.json()).error, /Incorrect username\/password/i);

    const signedIn = await post(port, '/signin', {
      username: 'nina',
      password: 'secret1',
    });
    const body = await signedIn.json();
    assert.equal(body.user.username, 'nina');
    assert.equal(body.user.avatar, 'Panda');
    const secondCookie = readCookie(signedIn);
    assert.ok(secondCookie);
    assert.notEqual(secondCookie, firstCookie, 'signing in issues a fresh session id');

    const validated = await get(port, '/validate', secondCookie);
    assert.equal((await validated.json()).user.username, 'nina');

    const me = await get(port, '/api/me', secondCookie);
    assert.equal((await me.json()).user.name, 'Nina');

    const ranking = await get(port, '/api/ranking');
    const rows = (await ranking.json()).ranking;
    assert.equal(rows[0].username, 'nina');
    assert.equal(rows[0].avatar, 'Panda');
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
      const registered = await post(port, '/register', VALID_ACCOUNT);
      assert.deepEqual(await registered.json(), { success: true });
      cookie = readCookie(registered);
      assert.ok(cookie);
    } finally {
      await server.close();
    }

    server = createGameServer({ config: fastConfig(), dataDir: dir });
    port = await server.listen(0);
    try {
      const validated = await get(port, '/validate', cookie);
      const body = await validated.json();
      assert.equal(body.user.username, 'nina');
      assert.equal(body.user.avatar, 'Panda');
    } finally {
      await server.close();
    }
  } finally {
    cleanupDir(dir);
  }
});

/* ── User and session stores ────────────────────────────────────────── */

test('the user store records results and ranks accounts by the documented keys', () => {
  const dir = makeDataDir();
  try {
    const file = path.join(dir, 'users.json');
    writeFileSync(
      file,
      JSON.stringify({
        ada: { avatar: 'Panda', name: 'Ada', password: 'hash-a' },
        bob: { avatar: 'Frog', name: 'Bob', password: 'hash-b' },
      }),
    );
    const store = createUserStore({ file });

    const ada = store.get('ada');
    assert.equal(ada.name, 'Ada');
    assert.equal(ada.avatar, 'Panda');
    assert.equal('password' in ada, false);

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
    assert.equal(ranking[0].username, 'bob');
    assert.equal(ranking[0].avatar, 'Frog');
    assert.equal(ranking[0].wins, 1);
    assert.equal(ranking[0].bestBreachMs, 150_000);
    const adaRow = ranking.find((row) => row.username === 'ada');
    assert.equal(adaRow.matches, 2);
    assert.equal(adaRow.wins, 1);
    assert.equal(adaRow.losses, 1);
    assert.equal(adaRow.blocksMined, 40);
    assert.ok(Math.abs(adaRow.winRate - 0.5) < 1e-9);

    // A new store reads the same file back.
    assert.equal(createUserStore({ file }).count(), 2);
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

/* ── Socket + session integration ───────────────────────────────────── */

test('a signed-in player has their seat and stats recorded after a match', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  const sockets = [];
  try {
    const registered = await post(port, '/register', {
      username: 'ivy',
      avatar: 'Panda',
      name: 'Ivy',
      password: 'secret1',
    });
    const cookie = readCookie(registered);
    assert.ok(cookie);

    const authed = await connectClient(port, cookie);
    sockets.push(authed);
    const guest = await connectClient(port);
    sockets.push(guest);

    const created = await ackFor(authed, 'room:create', { name: 'ignored' });
    assert.equal(created.ok, true);
    assert.equal(created.name, 'Ivy', 'the account display name wins over the typed name');

    const joined = await ackFor(guest, 'room:join', { code: created.code, name: 'Guest' });
    assert.equal(joined.ok, true);

    const over = await waitFor(authed, 'game:over', undefined, 8000);
    assert.ok(['breach', 'timeout'].includes(over.reason));

    const ranking = await get(port, '/api/ranking', cookie);
    const rows = (await ranking.json()).ranking;
    const row = rows.find((entry) => entry.username === 'ivy');
    assert.ok(row, 'the signed-in player appears in the ranking');
    assert.equal(row.matches, 1);
    assert.equal(row.wins + row.losses + row.draws, 1);
    assert.equal(row.avatar, 'Panda');
    assert.equal(rows.length, 1, 'the guest seat is not recorded');
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.close();
    cleanupDir(dir);
  }
});

test('one account cannot occupy both seats; explicit guest mode can', async () => {
  const dir = makeDataDir();
  const server = createGameServer({ config: fastConfig(), dataDir: dir });
  const port = await server.listen(0);
  const sockets = [];
  try {
    const registered = await post(port, '/register', {
      username: 'solo',
      avatar: 'Owl',
      name: 'Solo',
      password: 'secret1',
    });
    const cookie = readCookie(registered);
    assert.ok(cookie);

    const first = await connectClient(port, cookie);
    const second = await connectClient(port, cookie);
    sockets.push(first, second);

    const created = await ackFor(first, 'room:create', {});
    assert.equal(created.ok, true);
    assert.equal(created.name, 'Solo');

    const blocked = await ackFor(second, 'room:join', { code: created.code });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, 'account');

    // Choosing guest mode explicitly opts out of the cookie identity.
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
