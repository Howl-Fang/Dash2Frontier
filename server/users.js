// Player account storage and match stats
// File layout match lab5: username map to avatar, name, password hash

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Stats start at zero for new account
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
  // Lab5 assume users.json exist; create on first boot
  if (!existsSync(filePath)) writeFileSync(filePath, '{}\n', { mode: 0o600 });

  // From lab5
  // BOM, corrupt backup, null prototype handling are project additions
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

  // From lab5
  // Temp file plus rename keep account list intact on crash
  function writeUsers(users) {
    const jsonString = JSON.stringify(users, null, 2);
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, jsonString, { mode: 0o600 });
    renameSync(tmp, filePath);
  }

  // Public account shape; password hash never included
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

  // Called only with server side match result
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

  // Sort order: wins, win rate, fastest breach, blocks mined, username
  function ranking(limit = 10) {
    const users = readUsers();
    // Lab5 key file by username, so take name from key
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
