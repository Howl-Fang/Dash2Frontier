// Account endpoints plus express session
// Endpoint set follow lab5: register, signin, validate, signout

import argon2 from 'argon2';
import express from 'express';
import session from 'express-session';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, USERNAME_PATTERN } from '../shared/auth-rules.js';
import { emptyStats } from './users.js';

const COOKIE_NAME = 'd2f.sid';
const SESSION_DAYS = 7;

// Secret persisted so sessions survive restart
export function loadSessionSecret(file) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!file) return randomBytes(32).toString('hex');
  try {
    if (existsSync(file)) {
      const existing = readFileSync(file, 'utf8').trim();
      if (existing.length >= 32) {
        // Older copies used default umask; file holds credential
        try {
          chmodSync(file, 0o600);
        } catch {
          // No POSIX modes on filesystem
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
  // Lab5 switches kept as is; store and secret project specific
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

// From lab5
function containWordCharsOnly(text) {
  return /^\w+$/.test(text);
}

// Cap sign in attempts per client address
function createThrottle({ limit = 20, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return (key) => {
    const stamp = now();
    // Drop stale entries so map cannot grow without bound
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

// Build account router from createUserStore() instance
export function createAuthRouter({ store, throttleLimit = 20 } = {}) {
  if (!store) throw new Error('createAuthRouter: a user store is required');
  const router = express.Router();
  const allowAttempt = createThrottle({ limit: throttleLimit });

  const tooMany = (res) =>
    res.status(429).json({ error: 'Too many attempts. Wait a minute and retry.' });

  // From lab5
  // Session holds username, avatar, name; regenerate block fixation
  const startSession = (req, res, account, body) => {
    req.session.regenerate((error) => {
      if (error) {
        console.error('session regenerate failed', error);
        return res.status(500).json({ error: 'Could not start a session.' });
      }
      req.session.user = {
        username: account.username,
        avatar: account.avatar,
        name: account.name,
      };
      req.session.save((saveError) => {
        if (saveError) {
          console.error('session save failed', saveError);
          return res.status(500).json({ error: 'Could not start a session.' });
        }
        return res.json(body);
      });
    });
  };

  // From lab5
  router.post('/register', async (req, res) => {
    if (!allowAttempt(`register:${req.ip}`)) return tooMany(res);

    // Missing fields become empty strings so checks below reject them
    const username = String(req.body?.username ?? '').trim();
    const avatar = String(req.body?.avatar ?? '').trim();
    const name = String(req.body?.name ?? '').trim();
    const password = String(req.body?.password ?? '');

    const users = store.readUsers();

    if (username === '' || avatar === '' || name === '' || password === '') {
      return res.json({ error: 'Username/avatar/name/password cannot be empty.' });
    }
    if (!containWordCharsOnly(username)) {
      return res.json({ error: 'Username can only contain word chars only.' });
    }
    if (!USERNAME_PATTERN.test(username)) {
      return res.json({ error: 'Username must be 3–16 letters, numbers or underscores.' });
    }
    if (name.length > NAME_MAX) {
      return res.json({ error: `Display name must be at most ${NAME_MAX} characters.` });
    }
    if (password.length < PASSWORD_MIN) {
      return res.json({ error: `Password must be at least ${PASSWORD_MIN} characters.` });
    }
    if (password.length > PASSWORD_MAX) {
      return res.json({ error: `Password must be at most ${PASSWORD_MAX} characters.` });
    }

    // Lab5 used username in users; hasOwn ignore prototype keys
    if (Object.hasOwn(users, username)) {
      return res.json({ error: 'Username already taken.' });
    }

    try {
      const hash = await argon2.hash(password);

      // Read again after hashing so concurrent register not lost
      const latest = store.readUsers();
      if (Object.hasOwn(latest, username)) {
        return res.json({ error: 'Username already taken.' });
      }

      latest[username] = {
        avatar,
        name,
        password: hash,
        createdAt: new Date().toISOString(),
        stats: emptyStats(),
      };

      store.writeUsers(latest);

      // Lab5 return success only; client then call validate
      return startSession(req, res, { username, avatar, name }, { success: true });
    } catch (error) {
      console.error('register failed', error);
      return res.status(500).json({ error: 'Could not create the account.' });
    }
  });

  // From lab5
  router.post('/signin', async (req, res) => {
    if (!allowAttempt(`signin:${req.ip}`)) return tooMany(res);

    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');

    if (!username || !password) {
      return res.json({ error: 'Enter your username and password.' });
    }

    // Unknown user and wrong password share one message
    const users = store.readUsers();
    if (!Object.hasOwn(users, username)) {
      return res.json({ error: 'Incorrect username/password.' });
    }
    const user = users[username];

    try {
      const verified = await argon2.verify(user.password, password);
      if (!verified) {
        return res.json({ error: 'Incorrect username/password.' });
      }

      // Session keep lab5 shape; body also carry stats
      return startSession(
        req,
        res,
        { username, avatar: user.avatar, name: user.name },
        { user: store.get(username) },
      );
    } catch (error) {
      console.error('signin failed', error);
      return res.json({ error: 'Incorrect username/password.' });
    }
  });

  // From lab5
  router.get('/validate', (req, res) => {
    if (req.session.user != undefined) {
      // Deleted account must not keep session alive
      const account = store.get(req.session.user.username);
      if (!account) {
        delete req.session.user;
        return res.json({ error: 'Not Logged In!' });
      }
      return res.json({ user: account });
    }
    return res.json({ error: 'Not Logged In!' });
  });

  // From lab5
  const signOut = (req, res) => {
    if (req.session.user) delete req.session.user;
    return res.json({ success: true });
  };

  // POST correct verb; GET stay as lab5 alias
  router.post('/signout', signOut);
  router.get('/signout', signOut);

  router.get('/api/me', (req, res) => {
    const current = req.session?.user;
    if (!current) return res.json({ error: 'Not Logged In!' });
    const account = store.get(current.username);
    if (!account) return res.json({ error: 'Not Logged In!' });
    return res.json({ user: account });
  });

  router.get('/api/ranking', (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    res.json({ ranking: store.ranking(limit) });
  });

  return router;
}

export { COOKIE_NAME };
