// 玩家账户的数据层：读取/写回 data/users.json，并维护战绩统计。
//
// ── 沿用 Lab5 的代码 ────────────────────────────────────────────────
// 文件结构与 COMP4021 Lab 5《The Game Room》的 data/users.json 一致：
//   { "<username>": { "avatar": "...", "name": "...", "password": "<argon2 hash>" } }
// 账户的读取（JSON.parse + readFileSync）和写回（JSON.stringify + writeFileSync）
// 也沿用 lab5 game_server.js 的写法，标注见下方「沿用 Lab5」。
//
// 本项目在 lab5 的账户结构上追加了两个字段（不破坏 lab5 的字段）：
//   * createdAt —— 注册时间
//   * stats     —— 排行榜/战绩统计（lab5 没有排行榜功能）
//
// 密码哈希在 server/auth.js 用 argon2 完成（与 lab5 相同），本文件只负责存取，
// 不接触明文密码。
// ────────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const emptyStats = () => ({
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

export function createUserStore({ file, clock = () => Date.now() } = {}) {
  if (!file) throw new Error('createUserStore: a file path is required');
  const filePath = path.resolve(file);
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // lab5 假定 data/users.json 一定存在并直接读取它；这里补一次创建，
  // 让全新克隆下来的项目也能启动。
  if (!existsSync(filePath)) writeFileSync(filePath, '{}\n', { mode: 0o600 });

  /**
   * 沿用 Lab5：
   *   const users = JSON.parse(fs.readFileSync('./data/users.json', 'utf8'));
   *
   * 额外做三件事（本项目原有健壮性 + 安全）：
   *   1. 去掉 Windows 编辑器可能写入的 BOM；
   *   2. 文件损坏时备份并当作空账户表，服务器仍能启动；
   *   3. 用无原型对象承载账户，避免 "__proto__" 这类用户名改写原型链。
   */
  function readUsers() {
    try {
      const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return Object.create(null);
      }
      const users = Object.create(null);
      for (const [username, account] of Object.entries(parsed)) {
        if (account && typeof account === 'object') users[username] = account;
      }
      return users;
    } catch (error) {
      const backup = `${filePath}.corrupt-${clock()}`;
      try {
        renameSync(filePath, backup);
        console.error(`users.json was unreadable; moved it to ${backup}`, error);
      } catch {
        console.error('users.json was unreadable and could not be backed up', error);
      }
      return Object.create(null);
    }
  }

  /**
   * 沿用 Lab5：
   *   const jsonString = JSON.stringify(users, null, 2);
   *   fs.writeFileSync('./data/users.json', jsonString);
   *
   * 唯一的差别是先写临时文件再改名，避免写到一半崩溃把账户表写坏；
   * 文件里存的是密码哈希，所以限定为仅所有者可读写。
   */
  function writeUsers(users) {
    const jsonString = JSON.stringify(users, null, 2);
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, jsonString, { mode: 0o600 });
    renameSync(tmp, filePath);
  }

  /** 对外公开的账户形状：包含 lab5 的 avatar/name，外加战绩，但永不含密码哈希。 */
  function publicUser(username) {
    const users = readUsers();
    const account = users[username];
    if (!account) return null;
    return {
      username,
      name: account.name ?? username,
      avatar: account.avatar ?? null,
      createdAt: account.createdAt ?? null,
      stats: { ...emptyStats(), ...(account.stats ?? {}) },
    };
  }

  function get(username) {
    const key = String(username ?? '');
    if (!key) return null;
    return publicUser(key);
  }

  /**
   * 记录一场已结束的比赛。entry 来自服务端权威结算，客户端无法伪造。
   */
  function recordMatch(username, entry = {}) {
    const users = readUsers();
    const account = users[username];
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
    writeUsers(users);
    return publicUser(username);
  }

  /** 总排行：胜场 → 胜率 → 最快破门 → 挖掘量 → 用户名。 */
  function ranking(limit = 10) {
    const users = readUsers();
    // lab5 的 users.json 以用户名为键，账户里不重复存 username，这里从键取。
    const rows = Object.entries(users).map(([username, account]) => {
      const stats = { ...emptyStats(), ...(account.stats ?? {}) };
      const winRate = stats.matches > 0 ? stats.wins / stats.matches : 0;
      return {
        username,
        name: account.name ?? username,
        avatar: account.avatar ?? null,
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
    return Object.keys(readUsers()).length;
  }

  return { file: filePath, readUsers, writeUsers, get, publicUser, recordMatch, ranking, count };
}
