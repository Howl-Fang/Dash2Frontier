// File backed express session store
// Sessions survive restart and expire with cookie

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

  // Expiry time for one session
  #expiryFor(sess) {
    const expires = sess?.cookie?.expires;
    const time = expires instanceof Date ? expires.getTime() : new Date(expires).getTime();
    return Number.isFinite(time) ? time : this.clock() + this.ttlMs;
  }

  #load() {
    if (!existsSync(this.file)) return;
    try {
      // Windows editors may add BOM, JSON.parse reject it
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
      // Keep broken file and boot with no sessions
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
    // Do not create empty sessions.json just because server booted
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
    // Session ids are credentials, so file owner only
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
      // Sign in and register must reach disk before response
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

  // Flush pending touch writes on shutdown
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
