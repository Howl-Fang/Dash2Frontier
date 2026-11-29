// Account endpoints and the browser session that keeps a player signed in.
//
// The endpoints keep the names used in the course game-room lab so the flow is
// familiar: POST /register, POST /signin, GET /validate, GET /signout. Two read
// -only endpoints are added for the leaderboard: GET /api/ranking and
// GET /api/me.
//
// The session secret is generated once and cached in data/session-secret.txt,
// and the session data itself lives in a small JSON store (session-store.js),
// so restarting the server does not silently sign everybody out.

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import express from 'express';
import session from 'express-session';

const COOKIE_NAME = 'd2f.sid';
const SESSION_DAYS = 7;

export function loadSessionSecret(file) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!file) return randomBytes(32).toString('hex');
  try {
    if (existsSync(file)) {
      const existing = readFileSync(file, 'utf8').trim();
      if (existing.length >= 32) {
        // Older copies were created with the default umask; the secret is a
        // credential, so tighten it whenever it is loaded.
        try {
          chmodSync(file, 0o600);
        } catch {
          /* best effort on filesystems without POSIX modes */
        }
        return existing;
      }
    }
    const dir = path.dirname(path.resolve(file));
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const fresh = randomBytes(32).toString('hex');
    writeFileSync(file, `${fresh}\n`, { mode: 0o600 });
    return fresh;
  } catch (error) {
    console.error('Could not persist the session secret; sessions reset on restart.', error);
    return randomBytes(32).toString('hex');
  }
}

export function createSessionMiddleware({
  secret,
  store,
  maxAgeMs = SESSION_DAYS * 24 * 60 * 60 * 1000,
}) {
  return session({
    name: COOKIE_NAME,
    secret: secret || randomBytes(32).toString('hex'),
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      maxAge: maxAgeMs,
    },
  });
}

/** Small in-memory throttle so the sign-in form cannot be brute forced. */
function createThrottle({ limit = 20, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return (key) => {
    const stamp = now();
    // A long-lived server sees many client addresses; drop stale ones so the
    // map cannot grow without bound.
    if (hits.size > 512) {
      for (const [entryKey, entry] of hits) {
        if (stamp - entry.start > windowMs) hits.delete(entryKey);
      }
    }
    const entry = hits.get(key);
    if (!entry || stamp - entry.start > windowMs) {
      hits.set(key, { start: stamp, count: 1 });
      return true;
    }
    entry.count += 1;
    if (entry.count > limit) return false;
    return true;
  };
}

const accountSession = (user) => ({ username: user.username, name: user.name });

/**
 * Build the account router.
 * `store` is the object returned by createUserStore().
 */
export function createAuthRouter({ store, throttleLimit = 20 } = {}) {
  if (!store) throw new Error('createAuthRouter: a user store is required');
  const router = express.Router();
  const allowAttempt = createThrottle({ limit: throttleLimit });

  const tooMany = (res) =>
    res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute and retry.' });

  /**
   * Issue a fresh session id and store the account in it.
   * Regenerating prevents session fixation; using one helper for register and
   * sign-in keeps the two paths from drifting apart.
   */
  const startSession = (req, res, user, failureMessage) => {
    req.session.regenerate((error) => {
      if (error) {
        console.error('session regenerate failed', error);
        return res.status(500).json({ ok: false, error: failureMessage });
      }
      req.session.user = accountSession(user);
      req.session.save((saveError) => {
        if (saveError) {
          console.error('session save failed', saveError);
          return res.status(500).json({ ok: false, error: failureMessage });
        }
        return res.json({ ok: true, user });
      });
    });
  };

  router.post('/register', async (req, res) => {
    if (!allowAttempt(`register:${req.ip}`)) return tooMany(res);
    try {
      const result = await store.register(req.body ?? {});
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error, field: result.field });
      }
      // Registering also signs the player in: one less step during a demo.
      return startSession(req, res, result.user, 'Could not start a session.');
    } catch (error) {
      console.error('register failed', error);
      return res.status(500).json({ ok: false, error: 'Could not create the account.' });
    }
  });

  router.post('/signin', async (req, res) => {
    if (!allowAttempt(`signin:${req.ip}`)) return tooMany(res);
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: 'Enter your username and password.' });
    }
    try {
      const user = await store.verify({ username, password });
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Incorrect username or password.' });
      }
      return startSession(req, res, user, 'Could not start a session.');
    } catch (error) {
      console.error('signin failed', error);
      return res.status(500).json({ ok: false, error: 'Could not sign in.' });
    }
  });

  router.get('/validate', (req, res) => {
    const current = req.session?.user;
    if (!current) return res.status(401).json({ ok: false, error: 'No user is signed in.' });
    const fresh = store.get(current.username);
    if (!fresh) {
      delete req.session.user;
      return res.status(401).json({ ok: false, error: 'No user is signed in.' });
    }
    return res.json({ ok: true, user: fresh });
  });

  const signOut = (req, res) => {
    if (!req.session) return res.json({ ok: true });
    return req.session.destroy((error) => {
      if (error) console.error('signout failed', error);
      res.clearCookie(COOKIE_NAME);
      return res.json({ ok: !error, error: error ? 'Could not sign out.' : undefined });
    });
  };

  // POST is the correct verb; GET stays as a compatibility alias for the
  // course-lab flow that originally used it.
  router.post('/signout', signOut);
  router.get('/signout', signOut);

  router.get('/api/me', (req, res) => {
    const current = req.session?.user;
    if (!current) return res.status(401).json({ ok: false, error: 'No user is signed in.' });
    const fresh = store.get(current.username);
    if (!fresh) return res.status(401).json({ ok: false, error: 'No user is signed in.' });
    return res.json({ ok: true, user: fresh });
  });

  router.get('/api/ranking', (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    res.json({ ok: true, ranking: store.ranking(limit) });
  });

  return router;
}

export { COOKIE_NAME };
