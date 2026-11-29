// Account UI: the sign-in gate, the account card, and the Frontier ranking.
//
// The server keeps the session in an HTTP-only cookie, so this module never
// stores credentials or tokens in JavaScript state. Identity changes are
// reported to main.js through callbacks: it owns screen switching and the
// Socket.IO connection (which must reconnect so the handshake carries the new
// session).

import { PASSWORD_MIN, USERNAME_PATTERN } from '/shared/auth-rules.js';

let currentUser = null;
let handlers = {};
let authMode = 'signin';
// Set when the player acts before the initial /validate request settles, so a
// slow reply cannot overwrite the choice they just made.
let actionTaken = false;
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

function setMessage(element, text, tone = 'error') {
  if (!element) return;
  element.textContent = text || '';
  element.classList.toggle('is-success', tone === 'success');
  element.classList.toggle('is-info', tone === 'info');
}

function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  if (busy) {
    button.dataset.idleHtml = button.innerHTML;
    button.textContent = 'Working…';
  } else if (button.dataset.idleHtml) {
    button.innerHTML = button.dataset.idleHtml;
    delete button.dataset.idleHtml;
  }
}

function clearPasswords() {
  for (const id of ['signin-password', 'register-password', 'register-confirm']) {
    const input = $(id);
    if (input) input.value = '';
  }
}

function showAuthMode(mode, { focus = false } = {}) {
  authMode = mode === 'register' ? 'register' : 'signin';
  const register = authMode === 'register';
  $('signin-form')?.classList.toggle('hidden', register);
  $('register-form')?.classList.toggle('hidden', !register);
  $('auth-link-register')?.classList.toggle('hidden', register);
  $('auth-link-signin')?.classList.toggle('hidden', !register);
  setMessage($('signin-message'), '');
  setMessage($('register-message'), '');
  if (focus) {
    (register ? $('register-username') : $('signin-username'))?.focus({
      preventScroll: true,
    });
  }
}

/** Fill the signed-in account card. The caller controls which card is shown. */
function renderAccount(user) {
  currentUser = user;
  if (!user) return;

  const nameEl = $('account-name');
  const userEl = $('account-username');
  const avatarEl = $('account-avatar');
  const detail = $('account-stats');

  if (nameEl) nameEl.textContent = user.name;
  if (userEl) userEl.textContent = `@${user.username}`;
  if (avatarEl) avatarEl.textContent = user.name.slice(0, 2).toUpperCase();
  if (detail) {
    const stats = user.stats ?? {};
    const matches = Number(stats.matches) || 0;
    const wins = Number(stats.wins) || 0;
    detail.textContent = matches
      ? `${matches} match${matches === 1 ? '' : 'es'} · ${wins} win${wins === 1 ? '' : 's'}`
      : 'No matches played yet';
  }
}

/** Reset the sign-in gate and optionally show a status line. */
export function showAuthScreen({ message = '', focus = true, resetMode = true } = {}) {
  renderAccount(null);
  // A slow /validate response must not knock the player out of the register
  // form they already opened.
  if (resetMode) showAuthMode('signin');
  // The submit buttons may still be disabled from a completed attempt.
  setBusy($('signin-button'), false);
  setBusy($('register-button'), false);
  clearPasswords();
  setMessage($('auth-flash'), message, message ? 'info' : 'error');
  if (focus) {
    const target = authMode === 'register' ? $('register-username') : $('signin-username');
    target?.focus({ preventScroll: true });
  }
}

function completeSignIn(user) {
  actionTaken = true;
  renderAccount(user);
  clearPasswords();
  setMessage($('signin-message'), '');
  setMessage($('register-message'), '');
  if (typeof handlers.onUser === 'function') handlers.onUser(user, { restored: false });
}

function wireForm({ formId, buttonId, messageId, submit, validate }) {
  const form = $(formId);
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $(buttonId);
    const message = $(messageId);
    if (button?.disabled) return;
    const problem = validate();
    if (problem) {
      setMessage(message, problem);
      return;
    }
    actionTaken = true;
    setMessage(message, '');
    setBusy(button, true);
    try {
      const result = await submit();
      if (!result.ok || !result.user) {
        setMessage(message, result.error || 'That did not work. Try again.');
        setBusy(button, false);
        return;
      }
      setBusy(button, false);
      completeSignIn(result.user);
    } catch (error) {
      setMessage(message, String(error?.message || error));
      setBusy(button, false);
    }
  });
}

async function continueAsGuest() {
  actionTaken = true;
  // Choosing guest must also drop any stale signed-in session, otherwise the
  // next socket handshake would still attribute the seat to that account.
  try {
    await fetch('/signout', { method: 'POST' });
  } catch {
    /* offline: the reconnect below is still the best we can do */
  }
  renderAccount(null);
  if (typeof handlers.onGuest === 'function') handlers.onGuest();
}

async function signOut() {
  actionTaken = true;
  try {
    await fetch('/signout', { method: 'POST' });
  } catch {
    /* The UI still returns to the gate; the reconnect decides the rest. */
  }
  renderAccount(null);
  if (typeof handlers.onSignedOut === 'function') {
    handlers.onSignedOut({ initial: false, message: 'Signed out.' });
  }
}

/** Wire the gate and resolve the current session. */
export async function initAuth({ onUser, onGuest, onSignedOut } = {}) {
  handlers = { onUser, onGuest, onSignedOut };
  actionTaken = false;

  $('auth-link-register')?.addEventListener('click', (event) => {
    event.preventDefault();
    showAuthMode('register', { focus: true });
  });
  $('auth-link-signin')?.addEventListener('click', (event) => {
    event.preventDefault();
    showAuthMode('signin', { focus: true });
  });
  $('auth-link-guest')?.addEventListener('click', (event) => {
    event.preventDefault();
    continueAsGuest();
  });
  $('signout-button')?.addEventListener('click', () => signOut());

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
      const password = $('register-password')?.value ?? '';
      const confirm = $('register-confirm')?.value ?? '';
      if (!USERNAME_PATTERN.test(username)) {
        return 'Username must be 3–16 letters, numbers or underscores.';
      }
      if (password.length < PASSWORD_MIN) {
        return `Password must be at least ${PASSWORD_MIN} characters.`;
      }
      if (password !== confirm) return 'Passwords do not match.';
      return null;
    },
    submit: () =>
      postJson('/register', {
        username: $('register-username')?.value.trim() ?? '',
        password: $('register-password')?.value ?? '',
      }),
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
    /* offline: behave as a guest until the player picks an option */
  }

  // The player may have signed in, registered, or chosen guest while the
  // request was in flight; their action wins.
  if (actionTaken) return user;

  if (user) {
    renderAccount(user);
    if (typeof handlers.onUser === 'function') handlers.onUser(user, { restored: true });
  } else {
    renderAccount(null);
    if (typeof handlers.onSignedOut === 'function') {
      handlers.onSignedOut({ initial: true, message: '' });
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
    miner.append(name);
    // New accounts use the username as the call sign; do not print it twice.
    if (row.name !== row.username) {
      const handle = document.createElement('span');
      handle.className = 'ranking-handle';
      handle.textContent = `@${row.username}`;
      miner.append(handle);
    }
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
  // Re-rendering the same table must not grow the target set forever.
  for (const target of rankingTargets) {
    if (target.container === container) rankingTargets.delete(target);
  }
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

/** Pull the latest stats into the account card (called when returning to menu). */
export async function refreshAccount() {
  if (!currentUser) return null;
  try {
    const response = await fetch('/validate');
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.user) return null;
    renderAccount(data.user);
    return data.user;
  } catch {
    return null;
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
