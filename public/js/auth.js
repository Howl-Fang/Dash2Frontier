// 账户界面：登录门、账户卡片与 Frontier 排行榜。
//
// ── 沿用 Lab5 的代码 ────────────────────────────────────────────────
// 登录 / 注册 / 校验 / 登出的请求流程沿用 COMP4021 Lab 5《The Game Room》的
// public/scripts/game_room.js：
//   * 注册前先比较两次密码是否一致（lab5 的 "Passwords do not match."）
//   * POST /register、POST /signin、GET /validate、GET /signout 四个 fetch 调用
//   * 服务端返回 { error } 就显示错误，返回 { user } 就记录当前用户
//   * 头像下拉框由 Avatar.populate() 填充，账户卡片用 Avatar.getCode() 取 emoji
// 本项目没有 jQuery，lab5 里的 $() 调用都改成了原生 DOM 查询。
//
// ── 本项目保留的部分 ──────────────────────────────────────────────
//   * 游客模式：lab5 没有；游客会先调用 /signout 清掉账户会话，再进入菜单。
//   * 排行榜（Frontier ranking）与账户战绩卡片。
//   * 登录状态恢复（打开页面时先 /validate）、屏幕切换回调、按钮忙碌态。
// ────────────────────────────────────────────────────────────────────

import { PASSWORD_MIN, USERNAME_PATTERN } from '/shared/auth-rules.js';
import { Avatar } from './avatar.js';

let currentUser = null;
let handlers = {};
let authMode = 'signin';
// Set when the player acts before the initial /validate request settles, so a
// slow reply cannot overwrite the choice they just made.
let actionTaken = false;
const rankingTargets = new Set();

const $ = (id) => document.getElementById(id);

/**
 * 沿用 Lab5 的请求方式（fetch + JSON），统一把服务端的 { error } / { user }
 * 原样交回调用方；解析失败时伪造一个 error，避免界面卡住。
 */
async function requestJson(url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return { status: response.status };
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = { error: 'The server sent an unreadable reply.' };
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

/**
 * Fill the signed-in account card. The caller controls which card is shown.
 * 头像优先用 lab5 的 emoji（Avatar.getCode），没有头像的老账户回退到首字母。
 */
function renderAccount(user) {
  currentUser = user;
  if (!user) return;

  const nameEl = $('account-name');
  const userEl = $('account-username');
  const avatarEl = $('account-avatar');
  const detail = $('account-stats');

  if (nameEl) nameEl.textContent = user.name;
  if (userEl) userEl.textContent = `@${user.username}`;
  if (avatarEl) {
    const emoji = user.avatar ? Avatar.getCode(user.avatar) : '';
    avatarEl.textContent = emoji || String(user.name ?? '').slice(0, 2).toUpperCase();
    avatarEl.classList.toggle('is-emoji', Boolean(emoji));
  }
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
  currentUser = null;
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

/** 沿用 Lab5：GET /validate，返回 { user } 或 { error }。 */
async function loadUser() {
  try {
    const data = await requestJson('/validate');
    if (data.error) return null;
    return data.user ?? null;
  } catch {
    return null;
  }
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
      // 沿用 Lab5：只要服务端返回 error 就显示它。
      if (result.error || !result.user) {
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
  // 本项目原有：游客必须没有账户会话，否则下一次 Socket.IO 握手仍会带上账户身份。
  try {
    await requestJson('/signout', { method: 'POST' });
  } catch {
    /* offline: the reconnect below is still the best we can do */
  }
  renderAccount(null);
  if (typeof handlers.onGuest === 'function') handlers.onGuest();
}

async function signOut() {
  actionTaken = true;
  // 沿用 Lab5：GET/POST /signout 只清掉会话里的 user。
  try {
    await requestJson('/signout', { method: 'POST' });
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

  // 沿用 Lab5：把头像列表塞进注册表单的下拉框（game_room.js:7）。
  Avatar.populate($('register-avatar'));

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

  // 沿用 Lab5：登录表单只发 username/password（game_room.js:94-113）。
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
    submit: () => {
      const username = $('signin-username')?.value.trim() ?? '';
      const password = $('signin-password')?.value ?? '';
      return requestJson('/signin', { method: 'POST', body: { username, password } });
    },
  });

  // 沿用 Lab5：注册表单先比较两次密码（game_room.js:44-51），再发四个字段。
  wireForm({
    formId: 'register-form',
    buttonId: 'register-button',
    messageId: 'register-message',
    validate: () => {
      const username = $('register-username')?.value.trim() ?? '';
      const avatar = $('register-avatar')?.value ?? '';
      const name = $('register-name')?.value.trim() ?? '';
      const password = $('register-password')?.value ?? '';
      const confirm = $('register-confirm')?.value ?? '';
      if (!USERNAME_PATTERN.test(username)) {
        return 'Username must be 3–16 letters, numbers or underscores.';
      }
      if (!avatar) return 'Select your avatar.';
      if (!name) return 'Enter your display name.';
      if (password.length < PASSWORD_MIN) {
        return `Password must be at least ${PASSWORD_MIN} characters.`;
      }
      // 沿用 Lab5 的提示文案。
      if (password !== confirm) return 'Passwords do not match.';
      return null;
    },
    submit: async () => {
      const payload = {
        username: $('register-username')?.value.trim() ?? '',
        avatar: $('register-avatar')?.value ?? '',
        name: $('register-name')?.value.trim() ?? '',
        password: $('register-password')?.value ?? '',
      };
      const created = await requestJson('/register', { method: 'POST', body: payload });
      if (created.error) return created;
      // 本项目原有：注册成功后直接进入游戏（服务端已建好会话），
      // 这里按 lab5 的 validate 流程取一次账户信息。
      const user = await loadUser();
      return user ? { user } : { error: 'Account created, but signing in failed. Try again.' };
    },
  });

  showAuthMode('signin');

  const user = await loadUser();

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
    // 有 lab5 头像的账户顺手显示 emoji，没有的保持原样。
    if (row.avatar) {
      const avatar = document.createElement('span');
      avatar.className = 'ranking-avatar';
      avatar.textContent = Avatar.getCode(row.avatar);
      avatar.setAttribute('aria-hidden', 'true');
      miner.append(avatar);
    }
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
    const data = await requestJson(`/api/ranking?limit=${options.limit}`);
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
  const user = await loadUser();
  if (!user) return null;
  renderAccount(user);
  return user;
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
