// 账户接口与会话管理。
//
// ── 沿用 Lab5 的代码 ────────────────────────────────────────────────
// 账户系统参考并沿用了 COMP4021 Lab 5《The Game Room》的 game_server.js：
//   * 端点和顺序：POST /register → POST /signin → GET /validate → GET /signout
//   * 注册字段：username / avatar / name / password（lab5 的前端也是这个顺序）
//   * 用户数据存在 data/users.json（见 server/users.js）
//   * 密码用 argon2 哈希与校验（lab5 第 4、72、123 行）
//   * 用户名只允许 \w（lab5 的 containWordCharsOnly()）
//   * express-session 的会话里只保存 { username, avatar, name }（lab5 第 129-133 行）
//   * 失败时返回 { error }，成功时返回 { user } / { success: true }（lab5 的响应格式）
// 每一段沿用的代码都标注了「沿用 Lab5」。
//
// ── 本项目保留/补充的部分 ──────────────────────────────────────────
//   * 游客模式：lab5 没有；游客就是不建立 user 会话（不写排行榜）。
//   * 排行榜与战绩：lab5 没有；/validate 额外返回统计字段。
//   * 会话持久化：lab5 用 express-session 默认的 MemoryStore（重启即掉线）；
//     本项目继续用 data/sessions.json，刷新和重启都还能保住座位。
//   * 登录限流、注册后自动登录、会话固定攻击防护（req.session.regenerate）。
// ────────────────────────────────────────────────────────────────────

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
  // lab5 的会话配置是 { secret: "game", resave: false, saveUninitialized: false,
  // rolling: true, cookie: { maxAge: 300000 } }。这里保留同样的开关，但把
  // secret 换成本项目持久化的密钥、把 store 换成本项目的 JSON store，
  // 这样刷新页面/重启服务器都不会把玩家踢回登录页。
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

// 沿用 Lab5：用户名只能由字母、数字、下划线组成（lab5 game_server.js:28-30）。
function containWordCharsOnly(text) {
  return /^\w+$/.test(text);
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

/**
 * Build the account router.
 * `store` is the object returned by createUserStore().
 */
export function createAuthRouter({ store, throttleLimit = 20 } = {}) {
  if (!store) throw new Error('createAuthRouter: a user store is required');
  const router = express.Router();
  const allowAttempt = createThrottle({ limit: throttleLimit });

  // 失败响应沿用 lab5 的 { error } 形状；限流额外用 429 状态码。
  const tooMany = (res) =>
    res.status(429).json({ error: 'Too many attempts. Wait a minute and retry.' });

  /**
   * 登录成功后写入会话。
   * 沿用 Lab5：会话里只有 { username, avatar, name } 三个字段（game_server.js:129-133）。
   * 本项目补充：先 regenerate 再保存，避免 session fixation；响应体由调用方决定。
   */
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

  // ── 沿用 Lab5：注册端点（game_server.js:32-95）────────────────────
  router.post('/register', async (req, res) => {
    if (!allowAttempt(`register:${req.ip}`)) return tooMany(res);

    // 沿用 Lab5：从 JSON body 读四个字段（game_server.js:39）。
    // lab5 直接比较 undefined == ''，这里先归一化成字符串，缺字段时会稳定报错。
    const username = String(req.body?.username ?? '').trim();
    const avatar = String(req.body?.avatar ?? '').trim();
    const name = String(req.body?.name ?? '').trim();
    const password = String(req.body?.password ?? '');

    // 沿用 Lab5：读 users.json（game_server.js:46）。
    const users = store.readUsers();

    // 沿用 Lab5：字段不能为空（game_server.js:53-56）。
    if (username === '' || avatar === '' || name === '' || password === '') {
      return res.json({ error: 'Username/avatar/name/password cannot be empty.' });
    }

    // 沿用 Lab5：用户名只能包含 word chars（game_server.js:57-60）。
    if (!containWordCharsOnly(username)) {
      return res.json({ error: 'Username can only contain word chars only.' });
    }

    // 本项目原有的长度规则（shared/auth-rules.js），保留给前端提示使用。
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

    // 沿用 Lab5：用户名不能重复（game_server.js:61-64）。
    // lab5 用 `username in users`；这里改用 hasOwn，避免 "constructor" 之类
    // 的用户名被原型链误判成已存在。
    if (Object.hasOwn(users, username)) {
      return res.json({ error: 'Username already taken.' });
    }

    try {
      // 沿用 Lab5：argon2 哈希密码（game_server.js:72）。
      const hash = await argon2.hash(password);

      // 本项目补充：哈希期间可能有并发注册，写回前再读一次并复查重名。
      const latest = store.readUsers();
      if (Object.hasOwn(latest, username)) {
        return res.json({ error: 'Username already taken.' });
      }

      // 沿用 Lab5：写入账户（game_server.js:75-79），并追加本项目需要的字段。
      latest[username] = {
        avatar,
        name,
        password: hash,
        createdAt: new Date().toISOString(),
        stats: emptyStats(),
      };

      // 沿用 Lab5：写回 users.json（game_server.js:87-88）。
      store.writeUsers(latest);

      // 本项目原有：注册成功直接登录（lab5 需要再登录一次），响应仍沿用
      // lab5 的 { success: true }，前端随后用 /validate 取账户信息。
      return startSession(req, res, { username, avatar, name }, { success: true });
    } catch (error) {
      console.error('register failed', error);
      return res.status(500).json({ error: 'Could not create the account.' });
    }
  });

  // ── 沿用 Lab5：登录端点（game_server.js:97-141）──────────────────
  router.post('/signin', async (req, res) => {
    if (!allowAttempt(`signin:${req.ip}`)) return tooMany(res);

    // 沿用 Lab5：读 username/password（game_server.js:100）。
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');

    // 本项目原有的空值提示；服务端仍按 lab5 的 "Incorrect username/password." 处理
    // 未知用户名，避免泄露账户是否存在。
    if (!username || !password) {
      return res.json({ error: 'Enter your username and password.' });
    }

    // 沿用 Lab5：读 users.json，再检查用户名是否存在（game_server.js:107-119）。
    const users = store.readUsers();
    if (!Object.hasOwn(users, username)) {
      return res.json({ error: 'Incorrect username/password.' });
    }
    const user = users[username];

    try {
      // 沿用 Lab5：argon2 校验密码（game_server.js:123-127）。
      const verified = await argon2.verify(user.password, password);
      if (!verified) {
        return res.json({ error: 'Incorrect username/password.' });
      }

      // 沿用 Lab5：会话里保存 username/avatar/name（game_server.js:129-133）。
      // 响应体沿用 lab5 的 { user }，但附带本项目需要的战绩字段。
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

  // ── 沿用 Lab5：校验端点（game_server.js:143-163）──────────────────
  router.get('/validate', (req, res) => {
    // 沿用 Lab5：会话里有 user 即视为已登录。
    if (req.session.user != undefined) {
      // 本项目补充：账户可能已被删除，此时按未登录处理；返回完整账户（含战绩）。
      const account = store.get(req.session.user.username);
      if (!account) {
        delete req.session.user;
        return res.json({ error: 'Not Logged In!' });
      }
      return res.json({ user: account });
    }
    return res.json({ error: 'Not Logged In!' });
  });

  // ── 沿用 Lab5：登出端点（game_server.js:165-182）──────────────────
  const signOut = (req, res) => {
    // 沿用 Lab5：只删除会话中的 user，不销毁整个会话。
    if (req.session.user) delete req.session.user;
    return res.json({ success: true });
  };

  // POST 是正确语义；GET 保留为 lab5 原始版本的兼容别名。
  router.post('/signout', signOut);
  router.get('/signout', signOut);

  // ── 本项目补充：账户/排行榜读取（lab5 没有）────────────────────────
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
