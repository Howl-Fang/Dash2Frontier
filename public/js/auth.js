// Account UI: register / sign in / sign out on the home screen, plus the
// Frontier ranking table shown on the home screen and on the result screen.
//
// The server keeps the session in an HTTP-only cookie, so this module never
// stores credentials or tokens in JavaScript state. On a successful sign-in or
// sign-out the page reloads: the Socket.IO handshake then carries the new
// session, which is how a seat gets attributed to an account.

const FLASH_KEY = 'd2f:auth-flash';
const GUEST_KEY = 'd2f:guest-mode';
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;
const PASSWORD_MIN = 6;
const NAME_MAX = 20;

let currentUser = null;
let changeHandler = null;
let guestHandler = null;
let guestMode = false;
let authMode = 'signin';
const rankingTargets = new Set();

const $ = (id) => document.getElementById(id);

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = { ok: false, error: 'The server sent an unreadable reply.' };
  }
  return { ...data, status: response.status };
}

export function getAuthUser() {
  return currentUser;
}

export function isSignedIn() {
  return Boolean(currentUser);
}

function setMessage(el, text, tone = 'error') {
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('is-success', tone === 'success');
  el.classList.toggle('is-info', tone === 'info');
}

function setBusy(button, busy, idleLabel) {
  if (!button) return;
  button.disabled = busy;
  if (busy) {
    button.dataset.idle = button.textContent;
    button.textContent = 'Working…';
  } else {
    button.textContent = idleLabel || button.dataset.idle || button.textContent;
  }
}

function flash(message) {
  try {
    sessionStorage.setItem(FLASH_KEY, message);
  } catch {
    /* private mode: no flash, no problem */
  }
}

function takeFlash() {
  try {
    const value = sessionStorage.getItem(FLASH_KEY);
    if (value) sessionStorage.removeItem(FLASH_KEY);
    return value;
  } catch {
    return null;
  }
}

function showAuthMode(mode, { focus = false } = {}) {
  authMode = mode === 'register' ? 'register' : 'signin';
  applyAuthVisibility();
  setMessage($('signin-message'), '');
  setMessage($('register-message'), '');
  if (focus) {
    (authMode === 'signin' ? $('signin-username') : $('register-username'))?.focus({
      preventScroll: true,
    });
  }
}

/**
 * Toggle between "sign in / register" and "continue as guest".
 * Guest mode collapses the forms so the call sign and Create Room are the first
 * thing a player sees, which is how the room-code pairing flows best.
 */
export function setGuestMode(on, { focus = false } = {}) {
  guestMode = Boolean(on);
  try {
    sessionStorage.setItem(GUEST_KEY, guestMode ? '1' : '0');
  } catch {
    /* private mode: the choice just does not survive a refresh */
  }
  applyAuthVisibility();
  if (guestMode) {
    setMessage($('signin-message'), '');
    setMessage($('register-message'), '');
    if (focus) $('name-input')?.focus({ preventScroll: true });
  } else if (focus) {
    $('signin-username')?.focus({ preventScroll: true });
  }
  if (typeof guestHandler === 'function') guestHandler(guestMode);
}

function applyAuthVisibility() {
  const guest = guestMode;
  $('auth-tabs')?.classList.toggle('hidden', guest);
  $('signin-form')?.classList.toggle('hidden', guest || authMode !== 'signin');
  $('register-form')?.classList.toggle('hidden', guest || authMode !== 'register');
  $('guest-switch')?.classList.toggle('hidden', guest);
  $('guest-back-button')?.classList.toggle('hidden', !guest);
  $('account-guest-note')?.classList.toggle('hidden', !guest);
  $('account-signed-out')?.classList.toggle('is-guest', guest);

  for (const [tab, active] of [
    [$('auth-tab-signin'), !guest && authMode === 'signin'],
    [$('auth-tab-register'), !guest && authMode === 'register'],
  ]) {
    if (!tab) continue;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  }
}

function renderAccount(user) {
  currentUser = user;
  const signedOut = $('account-signed-out');
  const signedIn = $('account-signed-in');
  const nameEl = $('account-name');
  const userEl = $('account-username');
  const avatarEl = $('account-avatar');

  if (user) {
    // A signed-in player never needs the guest view.
    guestMode = false;
    try {
      sessionStorage.removeItem(GUEST_KEY);
    } catch {
      /* ignore */
    }
  }
  applyAuthVisibility();

  signedOut?.classList.toggle('hidden', Boolean(user));
  signedIn?.classList.toggle('hidden', !user);

  if (user) {
    if (nameEl) nameEl.textContent = user.name;
    if (userEl) userEl.textContent = `@${user.username}`;
    if (avatarEl) avatarEl.textContent = user.name.slice(0, 2).toUpperCase();
    const stats = user.stats ?? {};
    const detail = $('account-stats');
    if (detail) {
      const matches = Number(stats.matches) || 0;
      const wins = Number(stats.wins) || 0;
      detail.textContent = matches
        ? `${matches} match${matches === 1 ? '' : 'es'} · ${wins} win${wins === 1 ? '' : 's'}`
        : 'No matches played yet';
    }
    // The account owns the call sign; keep the field in sync and read-only.
    const nameInput = $('name-input');
    if (nameInput) {
      nameInput.value = user.name;
      nameInput.readOnly = true;
      nameInput.classList.add('is-locked');
    }
  } else {
    const nameInput = $('name-input');
    if (nameInput) {
      nameInput.readOnly = false;
      nameInput.classList.remove('is-locked');
    }
  }

  if (typeof changeHandler === 'function') changeHandler(user);
}

function wireForm({ formId, buttonId, messageId, submit, validate }) {
  const form = $(formId);
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $(buttonId);
    const message = $(messageId);
    const problem = validate();
    if (problem) {
      setMessage(message, problem);
      return;
    }
    setMessage(message, '');
    setBusy(button, true);
    try {
      const result = await submit();
      if (!result.ok) {
        setMessage(message, result.error || 'That did not work. Try again.');
        setBusy(button, false);
        return;
      }
      flash(
        formId === 'register-form'
          ? `Account created — welcome, ${result.user?.name ?? 'miner'}.`
          : `Signed in as ${result.user?.name ?? 'miner'}.`,
      );
      window.location.reload();
    } catch (error) {
      setMessage(message, String(error?.message || error));
      setBusy(button, false);
    }
  });
}

/** Wire the account panel and resolve the current session. */
export async function initAuth({ onUserChange, onGuestMode } = {}) {
  changeHandler = onUserChange ?? null;
  guestHandler = onGuestMode ?? null;

  authMode = 'signin';
  try {
    guestMode = sessionStorage.getItem(GUEST_KEY) === '1';
  } catch {
    guestMode = false;
  }

  $('auth-tab-signin')?.addEventListener('click', () => showAuthMode('signin', { focus: true }));
  $('auth-tab-register')?.addEventListener('click', () =>
    showAuthMode('register', { focus: true }),
  );
  $('guest-start-button')?.addEventListener('click', () => setGuestMode(true, { focus: true }));
  $('guest-back-button')?.addEventListener('click', () => setGuestMode(false, { focus: true }));

  wireForm({
    formId: 'signin-form',
    buttonId: 'signin-button',
    messageId: 'signin-message',
    validate: () => {
      const username = $('signin-username')?.value.trim() ?? '';
      const password = $('signin-password')?.value ?? '';
      if (!username) return 'Enter your username.';
      if (!password) return 'Enter your password.';
      return null;
    },
    submit: () =>
      postJson('/signin', {
        username: $('signin-username')?.value.trim() ?? '',
        password: $('signin-password')?.value ?? '',
      }),
  });

  wireForm({
    formId: 'register-form',
    buttonId: 'register-button',
    messageId: 'register-message',
    validate: () => {
      const username = $('register-username')?.value.trim() ?? '';
      const name = $('register-name')?.value.trim() ?? '';
      const password = $('register-password')?.value ?? '';
      const confirm = $('register-confirm')?.value ?? '';
      if (!USERNAME_PATTERN.test(username)) {
        return 'Username must be 3–16 letters, numbers or underscores.';
      }
      if (!name) return 'Enter the call sign shown in the mine.';
      if (name.length > NAME_MAX) return `Call sign must be at most ${NAME_MAX} characters.`;
      if (password.length < PASSWORD_MIN) {
        return `Password must be at least ${PASSWORD_MIN} characters.`;
      }
      if (password !== confirm) return 'Passwords do not match.';
      return null;
    },
    submit: () =>
      postJson('/register', {
        username: $('register-username')?.value.trim() ?? '',
        name: $('register-name')?.value.trim() ?? '',
        password: $('register-password')?.value ?? '',
      }),
  });

  $('signout-button')?.addEventListener('click', async () => {
    const button = $('signout-button');
    setBusy(button, true);
    try {
      await fetch('/signout');
    } catch {
      /* reloading anyway keeps the UI honest */
    }
    flash('Signed out.');
    window.location.reload();
  });

  showAuthMode('signin');

  let user = null;
  try {
    const response = await fetch('/validate');
    if (response.ok) {
      const data = await response.json();
      user = data.user ?? null;
    }
  } catch {
    /* offline: behave as a guest */
  }

  renderAccount(user);

  const message = takeFlash();
  if (message) {
    const target = user ? $('account-flash') : $('auth-flash');
    if (target) {
      target.textContent = message;
      target.classList.add('is-success');
      window.setTimeout(() => {
        target.textContent = '';
      }, 6000);
    }
  }

  return user;
}

/* ── Ranking ────────────────────────────────────────────────────────── */

const formatDuration = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

function buildRankingTable(container, rows, { highlight, limit }) {
  container.replaceChildren();
  if (!Array.isArray(rows) || rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ranking-empty';
    empty.textContent = 'No matches recorded yet — the first breach lands on this board.';
    container.append(empty);
    return;
  }

  const header = document.createElement('div');
  header.className = 'ranking-row ranking-head';
  for (const label of ['#', 'Miner', 'W / M', 'Win %', 'Best breach']) {
    const cell = document.createElement('span');
    cell.textContent = label;
    header.append(cell);
  }
  container.append(header);

  for (const row of rows.slice(0, limit)) {
    const line = document.createElement('div');
    line.className = 'ranking-row';
    if (row.username === highlight) line.classList.add('is-you');

    const rank = document.createElement('span');
    rank.className = 'ranking-rank';
    rank.textContent = String(row.rank);
    if (row.rank === 1) rank.classList.add('is-first');

    const miner = document.createElement('span');
    miner.className = 'ranking-miner';
    const name = document.createElement('strong');
    name.textContent = row.name;
    const handle = document.createElement('span');
    handle.className = 'ranking-handle';
    handle.textContent = `@${row.username}`;
    miner.append(name, handle);
    if (row.username === highlight) {
      const you = document.createElement('span');
      you.className = 'ranking-you';
      you.textContent = 'YOU';
      miner.append(you);
    }

    const record = document.createElement('span');
    record.textContent = `${row.wins} / ${row.matches}`;

    const rate = document.createElement('span');
    rate.textContent = row.matches > 0 ? `${Math.round(row.winRate * 100)}%` : '—';

    const best = document.createElement('span');
    best.textContent = formatDuration(row.bestBreachMs);

    line.append(rank, miner, record, rate, best);
    container.append(line);
  }
}

/**
 * Fetch the ranking and render it into `container`.
 * Targets are remembered so refreshRanking() can update every visible table.
 */
export async function renderRanking(container, { highlight, limit = 10 } = {}) {
  if (!container) return;
  const options = {
    highlight: highlight ?? currentUser?.username ?? null,
    limit,
  };
  rankingTargets.add({ container, options });
  container.classList.add('is-loading');
  try {
    const response = await fetch(`/api/ranking?limit=${options.limit}`);
    const data = response.ok ? await response.json() : { ranking: [] };
    buildRankingTable(container, data.ranking ?? [], options);
  } catch {
    container.replaceChildren();
    const failed = document.createElement('p');
    failed.className = 'ranking-empty';
    failed.textContent = 'Ranking unavailable — the mine is offline.';
    container.append(failed);
  } finally {
    container.classList.remove('is-loading');
  }
}

/** Re-render every ranking table already on screen. */
export async function refreshRanking(highlight) {
  const targets = [...rankingTargets];
  rankingTargets.clear();
  await Promise.all(
    targets.map(({ container, options }) =>
      renderRanking(container, {
        ...options,
        highlight: highlight ?? currentUser?.username ?? options.highlight,
      }),
    ),
  );
}
