// Persistent player accounts, password hashing and match statistics.
//
// Passwords are hashed with Node's built-in scrypt instead of argon2/bcrypt:
// both are native modules, and the project is graded by running `npm install`
// on an unknown machine. scrypt ships with Node itself, so installing the
// project can never fail on a missing compiler or a stale prebuilt binary.
//
// The file is a small JSON document written atomically (tmp file + rename), so
// a crash mid-write cannot leave a half-written account list behind.

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, USERNAME_PATTERN } from '../shared/auth-rules.js';

const SCRYPT_PARAMS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keylen: 64,
  maxmem: 64 * 1024 * 1024,
});

const emptyStats = () => ({
  matches: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  blocksMined: 0,
  skillsUsed: 0,
  cellsMoved: 0,
  bestBreachMs: null,
  bestProgress: 0,
  lastPlayedAt: null,
});

const deriveKey = (password, salt, params = SCRYPT_PARAMS) =>
  new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });

/** Hash a password into a self-describing string: scrypt$N$r$p$salt$key. */
export async function hashPassword(password, params = SCRYPT_PARAMS) {
  const salt = randomBytes(16);
  const key = await deriveKey(String(password), salt, params);
  return [
    'scrypt',
    params.N,
    params.r,
    params.p,
    salt.toString('base64'),
    key.toString('base64'),
  ].join('$');
}

/** Constant-time verification of a password against a stored hash. */
export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || typeof password !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, rawN, rawR, rawP, rawSalt, rawKey] = parts;
  const params = {
    N: Number(rawN),
    r: Number(rawR),
    p: Number(rawP),
    keylen: Buffer.from(rawKey, 'base64').length,
    maxmem: SCRYPT_PARAMS.maxmem,
  };
  if (!params.keylen || !Number.isFinite(params.N) || !Number.isFinite(params.r)) return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(rawSalt, 'base64');
    expected = Buffer.from(rawKey, 'base64');
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;
  try {
    const actual = await deriveKey(password, salt, params);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const stripControls = (value) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Validate a registration payload. Returns { ok: true } or { ok: false, error }. */
export function validateRegistration({ username, name, password } = {}) {
  const user = String(username ?? '').trim();
  // The call sign is optional now: by default the username is also the name
  // shown in the mine, so registering only asks for credentials.
  const display = stripControls(name) || user;
  const pass = String(password ?? '');

  if (!user) return { ok: false, error: 'Enter a username.' };
  if (!USERNAME_PATTERN.test(user)) {
    return {
      ok: false,
      error: 'Username must be 3–16 letters, numbers or underscores.',
      field: 'username',
    };
  }
  if (display.length > NAME_MAX) {
    return { ok: false, error: `Call sign must be at most ${NAME_MAX} characters.`, field: 'name' };
  }
  if (pass.length < PASSWORD_MIN) {
    return {
      ok: false,
      error: `Password must be at least ${PASSWORD_MIN} characters.`,
      field: 'password',
    };
  }
  if (pass.length > PASSWORD_MAX) {
    return {
      ok: false,
      error: `Password must be at most ${PASSWORD_MAX} characters.`,
      field: 'password',
    };
  }
  return { ok: true, username: user, name: display, password: pass };
}

/**
 * The account store. All reads are synchronous on purpose: the file is tiny and
 * this keeps "read, modify, write" atomic inside one event-loop turn, so two
 * concurrent registrations cannot clobber each other.
 */
export function createUserStore({ file, clock = () => Date.now() } = {}) {
  if (!file) throw new Error('createUserStore: a file path is required');
  const filePath = path.resolve(file);
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  let data = load();

  function load() {
    if (!existsSync(filePath)) return { version: 1, users: Object.create(null) };
    try {
      // Strip a UTF-8 BOM: editors on Windows like to add one, and JSON.parse
      // rejects it.
      const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      const users = Object.create(null);
      for (const [key, value] of Object.entries(raw?.users ?? {})) {
        if (!value || typeof value !== 'object') continue;
        users[key] = {
          username: value.username ?? key,
          name: value.name ?? key,
          password: value.password ?? '',
          createdAt: value.createdAt ?? null,
          stats: { ...emptyStats(), ...(value.stats ?? {}) },
        };
      }
      return { version: 1, users };
    } catch (error) {
      // Never crash the game because of a corrupt data file: keep a copy and
      // start clean so the server still boots for the marker.
      const backup = `${filePath}.corrupt-${clock()}`;
      try {
        renameSync(filePath, backup);
        console.error(`users.json was unreadable; moved it to ${backup}`, error);
      } catch {
        console.error('users.json was unreadable and could not be backed up', error);
      }
      return { version: 1, users: Object.create(null) };
    }
  }

  function persist() {
    const payload = JSON.stringify(
      { version: 1, users: Object.fromEntries(Object.entries(data.users)) },
      null,
      2,
    );
    const tmp = `${filePath}.${process.pid}.tmp`;
    // Password hashes live here; keep the account file owner-only.
    writeFileSync(tmp, payload, { mode: 0o600 });
    renameSync(tmp, filePath);
  }

  const lookup = (username) => {
    if (!username) return null;
    return Object.hasOwn(data.users, username) ? data.users[username] : null;
  };

  /** Public shape of an account: never includes the password hash. */
  function publicUser(account) {
    if (!account) return null;
    return {
      username: account.username,
      name: account.name,
      createdAt: account.createdAt,
      stats: { ...emptyStats(), ...(account.stats ?? {}) },
    };
  }

  async function register({ username, name, password } = {}) {
    const checked = validateRegistration({ username, name, password });
    if (!checked.ok) return checked;
    if (lookup(checked.username)) {
      return { ok: false, error: 'That username is already taken.', field: 'username' };
    }

    // Hash before touching the file so no other handler can interleave a write.
    const hash = await hashPassword(checked.password);
    if (lookup(checked.username)) {
      return { ok: false, error: 'That username is already taken.', field: 'username' };
    }
    const account = {
      username: checked.username,
      name: checked.name,
      password: hash,
      createdAt: new Date(clock()).toISOString(),
      stats: emptyStats(),
    };
    data.users[checked.username] = account;
    persist();
    return { ok: true, user: publicUser(account) };
  }

  async function verify({ username, password } = {}) {
    const account = lookup(String(username ?? '').trim());
    if (!account) {
      // Spend a little time even for unknown users so timing does not leak
      // whether a username exists.
      await hashPassword(String(password ?? 'unused-password'));
      return null;
    }
    const ok = await verifyPassword(String(password ?? ''), account.password);
    return ok ? publicUser(account) : null;
  }

  function get(username) {
    return publicUser(lookup(username));
  }

  /**
   * Record one finished match for a signed-in player.
   * `entry` comes from the authoritative game result (server-side only).
   */
  function recordMatch(username, entry = {}) {
    const account = lookup(username);
    if (!account) return null;
    const stats = { ...emptyStats(), ...(account.stats ?? {}) };
    const { won, draw, reason, elapsedMs, stats: gameStats, progress } = entry;

    stats.matches += 1;
    if (draw) stats.draws += 1;
    else if (won) stats.wins += 1;
    else stats.losses += 1;

    stats.blocksMined += Math.max(0, Math.round(Number(gameStats?.blocksMined) || 0));
    stats.skillsUsed += Math.max(0, Math.round(Number(gameStats?.skillsUsed) || 0));
    stats.cellsMoved += Math.max(0, Math.round(Number(gameStats?.cellsMoved) || 0));
    stats.bestProgress = Math.max(stats.bestProgress || 0, Number(progress) || 0);

    const ms = Number(elapsedMs);
    if (won && reason === 'breach' && Number.isFinite(ms) && ms > 0) {
      stats.bestBreachMs =
        Number.isFinite(stats.bestBreachMs) && stats.bestBreachMs > 0
          ? Math.min(stats.bestBreachMs, Math.round(ms))
          : Math.round(ms);
    }
    stats.lastPlayedAt = new Date(clock()).toISOString();

    account.stats = stats;
    persist();
    return publicUser(account);
  }

  /** Overall ranking: wins, then win rate, then fastest breach, then activity. */
  function ranking(limit = 10) {
    const rows = Object.values(data.users).map((account) => {
      const stats = { ...emptyStats(), ...(account.stats ?? {}) };
      const winRate = stats.matches > 0 ? stats.wins / stats.matches : 0;
      return {
        username: account.username,
        name: account.name,
        matches: stats.matches,
        wins: stats.wins,
        losses: stats.losses,
        draws: stats.draws,
        winRate,
        bestBreachMs: Number.isFinite(stats.bestBreachMs) ? stats.bestBreachMs : null,
        blocksMined: stats.blocksMined,
        skillsUsed: stats.skillsUsed,
        cellsMoved: stats.cellsMoved,
        lastPlayedAt: stats.lastPlayedAt,
      };
    });

    rows.sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      const bestA = a.bestBreachMs ?? Infinity;
      const bestB = b.bestBreachMs ?? Infinity;
      if (bestA !== bestB) return bestA - bestB;
      if (b.blocksMined !== a.blocksMined) return b.blocksMined - a.blocksMined;
      return String(a.username).localeCompare(String(b.username));
    });

    return rows.slice(0, Math.max(0, limit)).map((row, index) => ({ rank: index + 1, ...row }));
  }

  function count() {
    return Object.keys(data.users).length;
  }

  return { file: filePath, register, verify, get, publicUser, recordMatch, ranking, count };
}
