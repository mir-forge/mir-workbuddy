/**
 * WorkBuddy 登录凭据存储：`<dataDir>/auth.json`，文件权限 **0600**。
 *
 * 形状（即上游 auth 对象原样）：
 *   oauth   : { type:'oauth', access, refresh, expires, refreshExpiresAt?, domain?, tokenType?,
 *               accountId?, uid?, enterpriseId?, name?, plan?, source? }
 *   desktop : 同上但 source:'desktop' 且 access/refresh 为空 —— 真正 token 由上游每次去读
 *             WorkBuddy 桌面端的签入文件
 *   api     : { type:'api', key }
 *
 * 安全纪律：
 *   - `refresh` 是 rotating（一次性）凭据，绝不写进日志、导出、备份或面板；
 *   - 日志只用 `redactAuth()` / `describeAuth()`（accountId 只留头尾、uid 只留尾号）；
 *   - 写盘走「临时文件 + rename」原子写，并在 rename 后 chmod 0600。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const AUTH_FILE = 'auth.json';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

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

/** 账号的稳定匿名指纹（用于日志里区分账号，不可反推）。 */
export function accountFingerprint(auth) {
  const seed = String(auth?.uid || auth?.accountId || auth?.enterpriseId || '');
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

export function createAuthStore({ dir, logger } = {}) {
  if (!dir) throw new Error('authStore requires a data directory');
  const file = join(dir, AUTH_FILE);
  const log = {
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {}),
    error: logger?.error?.bind(logger) ?? (() => {})
  };
  let state = null; // { version, auth, updatedAt }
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

  function readFileSafe() {
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      const auth = sanitizeAuth(raw?.auth);
      if (!auth) return null;
      return { version: 1, auth, updatedAt: raw?.updatedAt || null };
    } catch (err) {
      log.warn(`[mir-workbuddy] auth.json unreadable (${redactLogText(err?.message || err)})`);
      return null;
    }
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
    state = readFileSafe();
    loaded = true;
    diskSig = sig;
    tightenMode();
    return state;
  }

  function load() {
    ensureDir();
    loaded = false;
    diskSig = undefined;
    refreshFromDisk({ force: true });
    return state?.auth ?? null;
  }

  function persist() {
    ensureDir();
    const payload = `${JSON.stringify(state, null, 2)}\n`;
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

  function syncFromDisk() {
    if (!loaded) {
      load();
      return;
    }
    refreshFromDisk();
  }

  function getAuth() {
    syncFromDisk();
    return state?.auth ?? null;
  }

  function getRaw() {
    syncFromDisk();
    return state;
  }

  /** 写入（整体替换）。空 / 非法 auth 会被拒绝。 */
  function setAuth(auth) {
    if (!loaded) load();
    const clean = sanitizeAuth(auth);
    if (!clean) throw new Error('refusing to store an empty or malformed WorkBuddy auth');
    state = { version: 1, auth: clean, updatedAt: new Date().toISOString() };
    persist();
    return clean;
  }

  /** 合并更新（上游续期时给的是完整对象，这里仍按字段覆盖，保留 source 等宿主侧标记）。 */
  function patchAuth(patch) {
    syncFromDisk();
    const prev = state?.auth ?? {};
    return setAuth({ ...prev, ...(patch && typeof patch === 'object' ? patch : {}) });
  }

  function clear() {
    loaded = true;
    state = null;
    diskSig = null;
    try {
      if (existsSync(file)) rmSync(file, { force: true });
    } catch (err) {
      log.warn(`[mir-workbuddy] failed to remove auth.json: ${redactLogText(err?.message || err)}`);
    }
  }

  function filePath() {
    return file;
  }

  return { load, getAuth, getRaw, setAuth, patchAuth, clear, filePath, describe: () => describeAuth(getAuth()) };
}
