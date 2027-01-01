/**
 * WorkBuddy 登录凭据存储：`<dataDir>/auth.json`，文件权限 **0600**。
 *
 * 磁盘形状（v2，多账号）：
 *   {
 *     version: 2,
 *     currentId: '<accountKey>',
 *     accounts: {
 *       '<accountKey>': { id, auth, label?, createdAt, updatedAt, lastUsedAt }
 *     },
 *     updatedAt
 *   }
 *
 * `accountKey` = `accountFingerprint(auth)`（sha256 前 8 位），**绝不用 accountId 明文**
 * 做 key / 锁名 / 文件名。
 *
 * 单账号 auth 形状（即上游 auth 对象原样）：
 *   oauth   : { type:'oauth', access, refresh, expires, refreshExpiresAt?, domain?, tokenType?,
 *               accountId?, uid?, enterpriseId?, name?, plan?, source? }
 *   desktop : 同上但 source:'desktop' 且 access/refresh 为空 —— 真正 token 由上游每次去读
 *             WorkBuddy 桌面端的签入文件（**单例**：同一份来源文件，无法并存多个桌面账号）
 *   api     : { type:'api', key }
 *
 * 兼容 v1：旧文件只有 `{ version:1, auth, updatedAt }`，读取时自动在内存里迁移成 v2
 * （accountKey = accountFingerprint(auth)，currentId = 该账号）。
 * **只有显式 `load()` 或任何写入动作才会把 v2 落盘**：只读路径（getAuth / getRaw /
 * listAccounts / currentAccountId）绝不写盘（连 v1 → v2 的迁移也不写）。
 *
 * 安全纪律：
 *   - `refresh` 是 rotating（一次性）凭据，绝不写进日志、导出、备份或面板；
 *   - 日志只用 `authLogLine()` / `describeAuth()`（accountId 只留头尾、uid 只留尾号）；
 *   - 写盘走「临时文件 + rename」原子写，并在 rename 后 chmod 0600。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const AUTH_FILE = 'auth.json';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const AUTH_VERSION = 2;
const LABEL_MAX = 64;

/** 允许落盘的字段白名单（防止上游顺手塞进来别的东西被持久化）。 */
const AUTH_FIELDS = [
  'type',
  'access',
  'refresh',
  'expires',
  'refreshExpiresAt',
  'domain',
  'tokenType',
  'accountId',
  'uid',
  'enterpriseId',
  'name',
  'plan',
  'source',
  'key'
];

export function sanitizeAuth(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type === 'api' || raw.type === 'oauth' ? raw.type : null;
  if (!type) return null;
  const out = { type };
  for (const field of AUTH_FIELDS) {
    if (field === 'type') continue;
    const value = raw[field];
    if (typeof value === 'string' && value) out[field] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[field] = value;
  }
  if (type === 'api' && !out.key) return null;
  if (type === 'oauth' && !out.access && !out.refresh && out.source !== 'desktop') return null;
  return out;
}

/** 面板可安全展示的账号摘要（不含任何 token 片段）。 */
export function describeAuth(auth) {
  if (!auth) return null;
  const type = auth.type || '';
  const source = type === 'api' ? 'key' : auth.source === 'desktop' ? 'desktop' : 'browser';
  return {
    type,
    source,
    // API 密钥不是账号名，不做掩码展示（避免出现 AP***y 这类怪串）
    accountId: type === 'api' ? '' : maskAccount(auth.accountId || auth.name || ''),
    domain: auth.domain || '',
    enterprise: Boolean(auth.enterpriseId),
    uidTail: tail(auth.uid, 4),
    expiresAt: typeof auth.expires === 'number' && auth.expires > 0 ? auth.expires : null,
    signedIn: true
  };
}

function head(text, n) {
  const s = String(text ?? '');
  if (!s) return '';
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}

function tail(text, n) {
  const s = String(text ?? '');
  if (!s) return '';
  return s.length <= n ? s : `…${s.slice(-n)}`;
}

/** accountId 可能是昵称/手机号/uid：只留极少量字符，避免日志泄漏账号明文。 */
export function maskAccount(accountId) {
  const s = String(accountId ?? '');
  if (!s) return '';
  if (s.length <= 2) return `${s[0] ?? ''}*`;
  return `${s.slice(0, 2)}***${s.slice(-1)}`;
}

/**
 * 账号的稳定匿名指纹（用作 accountKey，不可反推）。
 *   - API 密钥账号：对 key 取摘要（同一把 key → 同一账号，换 key → 新账号）；
 *   - OAuth / 桌面端账号：uid + enterpriseId（同一 uid 的个人版 / 团队版算两个账号，
 *     与上游 `sameAccount()` 的判据一致）；没有 uid 时退回 accountId / name。
 */
export function accountFingerprint(auth) {
  if (!auth || typeof auth !== 'object') return 'anon';
  let seed = '';
  if (auth.type === 'api') {
    seed = auth.key ? `api:${auth.key}` : '';
  } else {
    const parts = [auth.uid, auth.enterpriseId].filter((v) => typeof v === 'string' && v.trim());
    seed = parts.length ? parts.join('|') : String(auth.accountId || auth.name || '');
  }
  if (!seed) return 'anon';
  return createHash('sha256').update(seed).digest('hex').slice(0, 8);
}

/**
 * 打日志前的脱敏：任何看起来像 token 的长串都换成 `***`。
 * 上游的错误信息偶尔会带 account / domain，但不会带 access token；这里再兜一层。
 */
export function redactLogText(text) {
  return String(text ?? '')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '***')
    .replace(/\b(?:sk|pk|wb|token)[-_][A-Za-z0-9_-]{16,}\b/gi, '***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, '$1***');
}

/** 日志用的一行摘要（无 token）。 */
export function authLogLine(auth) {
  if (!auth) return 'signed-out';
  return `type=${auth.type} source=${auth.source || 'browser'} acct=${maskAccount(auth.accountId || auth.name)} fp=${accountFingerprint(auth)}`;
}

function sanitizeLabel(label) {
  return String(label ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, LABEL_MAX);
}

export function createAuthStore({ dir, logger } = {}) {
  if (!dir) throw new Error('authStore requires a data directory');
  const file = join(dir, AUTH_FILE);
  const log = {
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {}),
    error: logger?.error?.bind(logger) ?? (() => {})
  };
  let state = null; // { version:2, currentId, accounts, updatedAt }
  let loaded = false;
  let diskSig = null; // 上次读盘时的签名（mtimeMs + size），用于发现外部写入 / 删除

  function ensureDir() {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    try {
      chmodSync(dir, DIR_MODE);
    } catch {
      // 目录权限在部分文件系统上不允许改，忽略
    }
  }

  function statSignature() {
    try {
      const st = statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  function tightenMode() {
    try {
      if (existsSync(file)) {
        const mode = statSync(file).mode & 0o777;
        if (mode !== FILE_MODE) chmodSync(file, FILE_MODE);
      }
    } catch {
      // ignore
    }
  }

  /** 解析 v2 账号条目（丢弃非法 / 无 auth 的条目）。 */
  function normalizeEntry(key, raw) {
    if (!raw || typeof raw !== 'object') return null;
    const auth = sanitizeAuth(raw.auth);
    if (!auth) return null;
    const id = String(key || raw.id || '').trim();
    if (!id) return null;
    const now = new Date().toISOString();
    const entry = {
      id,
      auth,
      createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : now,
      lastUsedAt: typeof raw.lastUsedAt === 'string' && raw.lastUsedAt ? raw.lastUsedAt : now
    };
    const label = sanitizeLabel(raw.label);
    if (label) entry.label = label;
    return entry;
  }

  /** 读盘解析：返回 { state, migrated }；v1 文件在内存里迁移成 v2。 */
  function parseFile() {
    if (!existsSync(file)) return { state: null, migrated: false };
    let raw;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      log.warn(`[mir-workbuddy] auth.json unreadable (${redactLogText(err?.message || err)})`);
      return { state: null, migrated: false };
    }
    if (raw && typeof raw === 'object' && raw.accounts && typeof raw.accounts === 'object') {
      const accounts = {};
      for (const [key, entry] of Object.entries(raw.accounts)) {
        const clean = normalizeEntry(key, entry);
        if (clean) accounts[clean.id] = clean;
      }
      const ids = Object.keys(accounts);
      if (!ids.length) return { state: null, migrated: false };
      let currentId = typeof raw.currentId === 'string' && accounts[raw.currentId] ? raw.currentId : ids[0];
      return {
        state: {
          version: AUTH_VERSION,
          currentId,
          accounts,
          updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString()
        },
        migrated: false
      };
    }
    // v1：只有单个 auth
    const auth = sanitizeAuth(raw?.auth);
    if (!auth) return { state: null, migrated: false };
    const id = accountFingerprint(auth);
    const at = typeof raw?.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString();
    return {
      state: {
        version: AUTH_VERSION,
        currentId: id,
        accounts: { [id]: { id, auth, createdAt: at, updatedAt: at, lastUsedAt: at } },
        updatedAt: at
      },
      migrated: true
    };
  }

  /**
   * 每次读取都按 stat 签名判断磁盘是否被别的进程 / 上游自己改过。
   * 只读内存会让上游为跨进程安全准备的「锁内重读 / 拒绝后重读 / savedElsewhere」
   * 全部失效，所以这里必须在 mtimeMs 或 size 变化时重新读盘。
   */
  function refreshFromDisk({ force = false } = {}) {
    const sig = statSignature();
    if (!force && loaded && sig === diskSig) return state;
    if (sig === null) {
      // 文件不存在 = 已登出
      state = null;
      loaded = true;
      diskSig = null;
      return null;
    }
    const parsed = parseFile();
    state = parsed.state;
    loaded = true;
    diskSig = sig;
    tightenMode();
    return state;
  }

  /**
   * 显式加载：**唯一**会把 v1 → v2 迁移落盘的地方（controller.init() 调它）。
   * 只读路径走 syncFromDisk()，不会走到这里。
   */
  function load() {
    ensureDir();
    const before = parseFile();
    state = before.state;
    loaded = true;
    diskSig = statSignature();
    tightenMode();
    if (before.migrated && state) persist();
    return currentAuth();
  }

  function persist() {
    ensureDir();
    const payload = `${JSON.stringify({ ...state, version: AUTH_VERSION }, null, 2)}\n`;
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    writeFileSync(tmp, payload, { encoding: 'utf8', mode: FILE_MODE });
    renameSync(tmp, file);
    try {
      chmodSync(file, FILE_MODE);
    } catch {
      // ignore
    }
    diskSig = statSignature();
  }

  /** 只读同步：发现磁盘变化就重读（v1 迁移只在内存里，不写盘）。 */
  function syncFromDisk() {
    refreshFromDisk({ force: !loaded });
  }

  function currentAuth() {
    const id = state?.currentId;
    if (!id) return null;
    return state?.accounts?.[id]?.auth ?? null;
  }

  function entryOf(accountId) {
    if (!accountId) return null;
    return state?.accounts?.[accountId] ?? null;
  }

  /** 取 auth：不传 accountId = 当前账号；传了 = 该账号（不存在则 null）。 */
  function getAuth(accountId) {
    syncFromDisk();
    if (accountId) return entryOf(String(accountId))?.auth ?? null;
    return currentAuth();
  }

  function getRaw() {
    syncFromDisk();
    return state;
  }

  function currentAccountId() {
    syncFromDisk();
    return state?.currentId ?? null;
  }

  /**
   * 账号列表（含 auth 本体：**仅供主进程内部使用**，给面板前必须走 describeAuth）。
   */
  function listAccounts() {
    syncFromDisk();
    if (!state?.accounts) return [];
    return Object.values(state.accounts).map((a) => ({
      id: a.id,
      label: a.label || '',
      createdAt: a.createdAt || null,
      updatedAt: a.updatedAt || null,
      lastUsedAt: a.lastUsedAt || null,
      current: a.id === state.currentId,
      auth: a.auth
    }));
  }

  /**
   * 写入（整体替换某个账号的 auth）。
   *   - 不传 accountId：按 `accountFingerprint(auth)` 归并，并把它设为当前账号（登录 / 新增）；
   *   - 传 accountId：更新该账号（例如上游续期写回），**不切换**当前账号（除非当前为空）。
   */
  function setAuth(auth, accountId) {
    syncFromDisk();
    const clean = sanitizeAuth(auth);
    if (!clean) throw new Error('refusing to store an empty or malformed WorkBuddy auth');
    const now = new Date().toISOString();
    const base =
      state && typeof state === 'object' && state.accounts
        ? state
        : { version: AUTH_VERSION, currentId: null, accounts: {}, updatedAt: now };
    const explicit = typeof accountId === 'string' && accountId ? accountId : null;
    const id = explicit || accountFingerprint(clean);
    const prev = base.accounts[id];
    const entry = {
      id,
      auth: clean,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      lastUsedAt: now
    };
    if (prev?.label) entry.label = prev.label;
    const accounts = { ...base.accounts, [id]: entry };
    const keepCurrent = explicit && base.currentId && accounts[base.currentId] ? base.currentId : id;
    state = { version: AUTH_VERSION, currentId: keepCurrent, accounts, updatedAt: now };
    persist();
    return clean;
  }

  /** 合并更新（上游续期时给的是完整对象，这里仍按字段覆盖，保留 source 等宿主侧标记）。 */
  function patchAuth(patch, accountId) {
    syncFromDisk();
    const id = accountId ? String(accountId) : state?.currentId || null;
    const prev = id ? state?.accounts?.[id]?.auth ?? {} : {};
    return setAuth({ ...prev, ...(patch && typeof patch === 'object' ? patch : {}) }, accountId || undefined);
  }

  /** 切换当前账号。 */
  function select(accountId) {
    syncFromDisk();
    const id = String(accountId || '');
    if (!state?.accounts?.[id]) throw new Error(`unknown WorkBuddy account: ${id}`);
    const now = new Date().toISOString();
    const accounts = { ...state.accounts, [id]: { ...state.accounts[id], lastUsedAt: now } };
    state = { version: AUTH_VERSION, currentId: id, accounts, updatedAt: now };
    persist();
    return accounts[id].auth;
  }

  /** 重命名账号（空字符串 = 清除自定义名称）。 */
  function rename(accountId, label) {
    syncFromDisk();
    const id = String(accountId || '');
    if (!state?.accounts?.[id]) throw new Error(`unknown WorkBuddy account: ${id}`);
    const clean = sanitizeLabel(label);
    const entry = { ...state.accounts[id] };
    if (clean) entry.label = clean;
    else delete entry.label;
    const now = new Date().toISOString();
    entry.updatedAt = now;
    state = { version: AUTH_VERSION, currentId: state.currentId, accounts: { ...state.accounts, [id]: entry }, updatedAt: now };
    persist();
    return clean;
  }

  function removeFile() {
    try {
      if (existsSync(file)) rmSync(file, { force: true });
    } catch (err) {
      log.warn(`[mir-workbuddy] failed to remove auth.json: ${redactLogText(err?.message || err)}`);
    }
  }

  /**
   * 移除某个账号的凭据（不传 = 当前账号）。
   * 还有其他账号时自动切到最近使用过的那个；一个都不剩就删掉 auth.json。
   * 注意：**额度快照（usage-cache.json）不在这里删**——退出后仍要看上次的额度。
   */
  function clear(accountId) {
    syncFromDisk();
    const id = accountId ? String(accountId) : state?.currentId || null;
    const accounts = { ...(state?.accounts || {}) };
    if (id) delete accounts[id];
    const remaining = Object.keys(accounts);
    if (!remaining.length) {
      loaded = true;
      state = null;
      diskSig = null;
      removeFile();
      return null;
    }
    let currentId = state?.currentId || null;
    if (!currentId || !accounts[currentId]) {
      const stamp = (a) => String(a?.lastUsedAt || a?.updatedAt || '');
      currentId = remaining.sort((a, b) => stamp(accounts[b]).localeCompare(stamp(accounts[a])))[0];
    }
    state = { version: AUTH_VERSION, currentId, accounts, updatedAt: new Date().toISOString() };
    persist();
    return state;
  }

  function filePath() {
    return file;
  }

  return {
    load,
    getAuth,
    getRaw,
    setAuth,
    patchAuth,
    select,
    rename,
    clear,
    listAccounts,
    currentAccountId,
    filePath,
    describe: (accountId) => describeAuth(getAuth(accountId)),
    accountKey: accountFingerprint
  };
}
