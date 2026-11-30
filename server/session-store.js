// A tiny file-backed express-session store.
//
// express-session's default MemoryStore keeps every session in the server
// process, so `node --watch` (and any real restart) silently signs every player
// out. The course project already persists accounts to a JSON file, so sessions
// get the same treatment: plain JSON, written atomically, pruned on load.
//
// Writes triggered by sign-in / sign-out are synchronous so a restart right
// after signing in cannot lose the session. Rolling-session "touch" calls are
// frequent, so those are debounced into one write.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import session from 'express-session';

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_FLUSH_DELAY_MS = 250;

export class JsonSessionStore extends session.Store {
  constructor({ file, ttlMs = DEFAULT_TTL_MS, clock = () => Date.now() } = {}) {
    super();
    if (!file) throw new Error('JsonSessionStore: a file path is required');
    this.file = path.resolve(file);
    this.ttlMs = ttlMs;
    this.clock = clock;
    this.sessions = new Map();
    this.flushTimer = null;
    this.#load();
  }

  /** When this session expires. express-session keeps cookie.expires in sync. */
  #expiryFor(sess) {
    const expires = sess?.cookie?.expires;
    const time = expires instanceof Date ? expires.getTime() : new Date(expires).getTime();
    return Number.isFinite(time) ? time : this.clock() + this.ttlMs;
  }

  #load() {
    if (!existsSync(this.file)) return;
    try {
      // Editors on Windows like to add a BOM; JSON.parse rejects it.
      const text = readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      const now = this.clock();
      for (const [sid, entry] of Object.entries(raw?.sessions ?? {})) {
        if (!entry || typeof entry !== 'object' || !entry.data?.cookie) continue;
        const expiresAt = Number(entry.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;
        this.sessions.set(sid, { expiresAt, data: entry.data });
      }
    } catch (error) {
      // Same policy as users.json: keep the broken file and boot with no
      // sessions rather than failing to start the game server.
      const backup = `${this.file}.corrupt-${this.clock()}`;
      try {
        renameSync(this.file, backup);
        console.error(`sessions.json was unreadable; moved it to ${backup}`, error);
      } catch {
        console.error('sessions.json was unreadable and could not be backed up', error);
      }
    }
  }

  #prune() {
    const now = this.clock();
    for (const [sid, entry] of this.sessions) {
      if (entry.expiresAt <= now) this.sessions.delete(sid);
    }
  }

  #flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.#prune();
    // Do not create an empty sessions.json just because the server booted.
    if (this.sessions.size === 0 && !existsSync(this.file)) return;
    const payload = JSON.stringify(
      {
        version: 1,
        sessions: Object.fromEntries(
          [...this.sessions].map(([sid, entry]) => [
            sid,
            { expiresAt: entry.expiresAt, data: entry.data },
          ]),
        ),
      },
      null,
      2,
    );
    const dir = path.dirname(this.file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    // Session ids are credentials: keep the file owner-only.
    writeFileSync(tmp, payload, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  #scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      try {
        this.#flush();
      } catch (error) {
        console.error('could not persist sessions', error);
      }
    }, TOUCH_FLUSH_DELAY_MS);
    this.flushTimer.unref?.();
  }

  get(sid, callback) {
    const entry = this.sessions.get(sid);
    if (!entry) return callback(null, null);
    if (entry.expiresAt <= this.clock()) {
      this.sessions.delete(sid);
      this.#scheduleFlush();
      return callback(null, null);
    }
    return callback(null, entry.data);
  }

  set(sid, sess, callback) {
    this.sessions.set(sid, { expiresAt: this.#expiryFor(sess), data: sess });
    try {
      // Sign-in and registration must hit the disk before the response.
      this.#flush();
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sess, callback) {
    const entry = this.sessions.get(sid);
    if (entry) {
      entry.expiresAt = this.#expiryFor(sess);
      this.#scheduleFlush();
    }
    callback(null);
  }

  destroy(sid, callback) {
    this.sessions.delete(sid);
    try {
      this.#flush();
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  length(callback) {
    this.#prune();
    callback(null, this.sessions.size);
  }

  clear(callback) {
    this.sessions.clear();
    try {
      this.#flush();
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  all(callback) {
    this.#prune();
    callback(
      null,
      Object.fromEntries([...this.sessions].map(([sid, entry]) => [sid, entry.data])),
    );
  }

  /** Flush any pending touch write; used when the game server shuts down. */
  close() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      this.#flush();
    } catch (error) {
      console.error('could not persist sessions on close', error);
    }
  }
}
