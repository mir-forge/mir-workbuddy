/**
 * 宿主垫片：把上游 `@magpie-community/opencode-workbuddy-auth`（vendored 的 index.mjs）
 * 当成一个普通插件实例化，提供它需要的最小 magpie / OpenCode 宿主面。
 *
 * 上游只解构 `{ client, magpie }`，用到的宿主触点（调研报告 §2.7 实测，v0.2.103/0.2.104）：
 *   client.auth.set({ path:{id}, body })   → 刷新后写回 auth
 *   client.auth.lock({ path:{id} }, fn)    → 按 provider 串行（我们按 dataDir + 账号：进程内链 +
 *                                             <dataDir>/auth.<accountKey>.lock 跨进程文件锁）
 *
 * 多账号：上游所有 hook 都收 `getAuth`，但 `client.auth.set / lock` 不带账号信息（上游恒传
 * `path.id = 'workbuddy'`）。所以这里用 `node:async_hooks` 的 AsyncLocalStorage 做**账号 scope**：
 * 宿主在调用某个账号的上游 hook 前 `runAsAccount(key, fn)`，scope 内的 set / lock / getAuth
 * 都作用在该账号上；没有 scope 时退回「当前账号」。锁文件与进程内链也按账号分键，绝不串号。
 *   client.app.log({ body:{...} })         → 可选日志（脱敏后写 logger，并追加到 <dataDir>/upstream.log）
 *   magpie.option(siteId, key)             → 读 4 个开关（free_only / hide_dsh / *_flash_estimate）
 *   magpie.proxy                           → 仅 AI 站 ASR WebSocket 用，忽略
 *   getAuth()                              → 宿主注入给 loader/usage/checkin/refresh 的取 auth 函数
 *   hooks.auth.methods[].authorize()       → 宿主驱动登录（见 controller.js）
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { accountFingerprint, redactLogText } from './authStore.js';

/** 无账号（未登录 / 未知）时使用的锁文件名（与旧单账号版本同名）。 */
const AUTH_LOCK_FILE = 'auth.lock';
const UPSTREAM_LOG_FILE = 'upstream.log';
const UPSTREAM_LOG_MAX_BYTES = 200 * 1024;
const UPSTREAM_LOG_KEEP_BYTES = 100 * 1024;
const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
const DEFAULT_LOCK_RETRY_MS = 50;
const DEFAULT_LOCK_STALE_MS = 30_000;

/**
 * 进程级串行队列：**模块级**，按 dataDir + 锁 id 共享。
 * 之前 `chains` 建在 createWorkBuddyHost 内部，同一进程里多个 host 实例各拿一把锁，
 * 等于没有互斥。
 */
const processChains = new Map();

/**
 * 账号 scope：**模块级**，同一进程里多个 host 实例（workbuddy / workbuddy-ai）共享。
 * 值是 accountKey（`accountFingerprint(auth)`）。
 */
const accountScope = new AsyncLocalStorage();

/** 当前 scope 里的账号 key（无 scope 时 null）。 */
export function scopedAccountKey() {
  const store = accountScope.getStore();
  return typeof store === 'string' && store ? store : null;
}

function chainKey(dataDir, id) {
  return `${dataDir || ''}\u0000${id}`;
}

/** 按账号的锁文件名：有账号 = `auth.<accountKey>.lock`，无账号 = `auth.lock`。 */
export function authLockFileName(accountKey) {
  const key = String(accountKey || '').trim();
  return key ? `auth.${key}.lock` : AUTH_LOCK_FILE;
}

function withProcessLock(key, fn) {
  const prev = processChains.get(key) ?? Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  processChains.set(key, tail);
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      release();
      if (processChains.get(key) === tail) processChains.delete(key);
    }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function releaseFileLock(lockPath, token) {
  try {
    const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (raw?.token && raw.token !== token) return; // 已不是自己的锁（过期被接管）
  } catch {
    // 锁文件读不到：尽量清理
  }
  try {
    unlinkSync(lockPath);
  } catch {
    // ignore
  }
}

/**
 * 跨进程文件锁：`<dataDir>/auth.lock`（`wx` 独占创建）。
 * 过期锁（mtime 超过 staleMs）会被接管；等待超过 timeoutMs 后**优雅降级**：
 * 记录告警并继续执行（进程内链仍保证本进程串行），绝不阻塞登录。
 */
async function acquireFileLock(lockPath, { timeoutMs, retryMs, staleMs, log }) {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token, at: Date.now() }), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600
      });
      return { ok: true, release: () => releaseFileLock(lockPath, token) };
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        log.warn(`[mir-workbuddy] cannot create auth.lock (${redactLogText(err?.message || err)}); continuing without the file lock`);
        return { ok: false, release: () => {} };
      }
      let stale = false;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) stale = true;
      } catch (statErr) {
        if (statErr?.code === 'ENOENT') continue;
      }
      if (stale) {
        try {
          unlinkSync(lockPath);
        } catch {
          // 别人先清理了
        }
        continue;
      }
      if (Date.now() >= deadline) {
        log.warn(
          `[mir-workbuddy] auth.lock is held by another process for ${timeoutMs}ms; continuing without the file lock (in-process lock still serializes)`
        );
        return { ok: false, release: () => {} };
      }
      await sleep(retryMs);
    }
  }
}

/** 追加写 `<dataDir>/upstream.log`：带时间戳、过脱敏、超过上限裁掉旧内容。 */
function appendUpstreamLog(logFile, level, message) {
  if (!logFile) return;
  try {
    const clean = redactLogText(String(message ?? '').replace(/\r?\n/g, ' ')).trim();
    if (!clean) return;
    const line = `${new Date().toISOString()} [${level}] ${clean}\n`;
    mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
    let size = 0;
    try {
      size = statSync(logFile).size;
    } catch {
      // 新文件
    }
    if (size + Buffer.byteLength(line) > UPSTREAM_LOG_MAX_BYTES) {
      let kept = '';
      try {
        const buf = readFileSync(logFile);
        const tailBuf = buf.subarray(Math.max(0, buf.length - UPSTREAM_LOG_KEEP_BYTES));
        kept = tailBuf.toString('utf8');
        const nl = kept.indexOf('\n');
        if (nl >= 0) kept = kept.slice(nl + 1);
      } catch {
        kept = '';
      }
      writeFileSync(logFile, kept, { encoding: 'utf8', mode: 0o600 });
    }
    appendFileSync(logFile, line, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // 日志落盘失败绝不能影响上游
  }
}

/** 上游 hook 契约里我们真正依赖的几个（缺任何一个都视为上游不兼容）。 */
export function validateHooks(hooks) {
  if (!hooks || typeof hooks !== 'object') throw new Error('upstream plugin returned no hooks object');
  const missing = [];
  if (typeof hooks.config !== 'function') missing.push('config');
  if (typeof hooks['chat.headers'] !== 'function') missing.push('chat.headers');
  if (!hooks.provider || typeof hooks.provider.models !== 'function') missing.push('provider.models');
  if (!hooks.auth || typeof hooks.auth.loader !== 'function') missing.push('auth.loader');
  if (!Array.isArray(hooks.auth?.methods)) missing.push('auth.methods');
  if (missing.length) {
    throw new Error(`upstream hooks incomplete (upstream contract changed?): missing ${missing.join(', ')}`);
  }
  return true;
}

export function pickPluginFactory(mod, siteId = 'workbuddy') {
  const name = siteId === 'workbuddy-ai' ? 'WorkBuddyAIAuthPlugin' : 'WorkBuddyAuthPlugin';
  const factory = mod?.[name];
  if (typeof factory !== 'function') {
    throw new Error(`upstream module does not export ${name}()`);
  }
  return factory;
}

/**
 * 实例化上游插件。
 *
 * @param {object} options
 * @param {object} options.mod      上游模块命名空间（dynamic import 的结果）
 * @param {string} [options.siteId] 'workbuddy' | 'workbuddy-ai'
 * @param {object} options.authStore createAuthStore() 的返回值
 * @param {() => Record<string, boolean>} [options.getOptions] 读用户开关
 * @param {object} [options.logger]
 */
export async function createWorkBuddyHost({
  mod,
  siteId = 'workbuddy',
  authStore,
  getOptions,
  logger,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  lockRetryMs = DEFAULT_LOCK_RETRY_MS,
  lockStaleMs = DEFAULT_LOCK_STALE_MS
} = {}) {
  if (!authStore) throw new Error('createWorkBuddyHost requires an authStore');
  const factory = pickPluginFactory(mod, siteId);
  const log = {
    debug: logger?.debug?.bind(logger) ?? (() => {}),
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {})
  };
  const storeFile = typeof authStore.filePath === 'function' ? authStore.filePath() : '';
  const dataDir = storeFile ? dirname(storeFile) : '';
  const logFile = dataDir ? join(dataDir, UPSTREAM_LOG_FILE) : '';

  /** scope 里的账号；没有 scope 时退回 authStore 的当前账号（可能为 null）。 */
  function activeAccountKey() {
    return scopedAccountKey() || (typeof authStore.currentAccountId === 'function' ? authStore.currentAccountId() : null) || null;
  }

  // 按 dataDir + 账号 + 站点串行化续期：模块级链（同进程多个 host 实例共享）
  // + 跨进程文件锁 auth.<accountKey>.lock（不同账号互不阻塞，也不会共用一把锁串号）。
  function withLock(id, fn) {
    const accountKey = activeAccountKey();
    const key = chainKey(dataDir, `${accountKey || '-'}\u0000${id}`);
    const lockPath = dataDir ? join(dataDir, authLockFileName(accountKey)) : '';
    return withProcessLock(key, async () => {
      let fileLock = null;
      if (lockPath) {
        fileLock = await acquireFileLock(lockPath, {
          timeoutMs: lockTimeoutMs,
          retryMs: lockRetryMs,
          staleMs: lockStaleMs,
          log
        });
      }
      try {
        // 拿到锁之后再读盘（authStore.getAuth 会按 mtime/size 回读最新凭据），且只读该账号
        const stored = accountKey ? authStore.getAuth(accountKey) : authStore.getAuth();
        return await fn(stored ?? undefined);
      } finally {
        fileLock?.release?.();
      }
    });
  }

  const client = {
    auth: {
      async set(payload) {
        const body = payload?.body;
        if (!body || typeof body !== 'object') throw new Error('client.auth.set: missing body');
        // 目标槽位：scope 账号 > 当前账号（无 scope 时，例如网关转发时的续期）
        const scoped = scopedAccountKey();
        const current = typeof authStore.currentAccountId === 'function' ? authStore.currentAccountId() : null;
        const preferred = scoped || current || null;
        // body 自带账号身份（uid/enterpriseId/key）且与目标槽位不一致 → 说明中途切过号：
        // 落到 body 自己指纹的槽位，绝不把 A 的续期写进 B 的槽位；body 不带身份时才认目标槽位
        const bodyFp = accountFingerprint(body);
        const target = bodyFp !== 'anon' && preferred && bodyFp !== preferred ? bodyFp : preferred;
        authStore.setAuth(body, target || undefined);
        return true;
      },
      lock(args, fn) {
        const id = args?.path?.id || siteId;
        return withLock(id, (stored) => fn(stored));
      }
    },
    app: {
      async log(arg) {
        const body = arg?.body ?? {};
        const level = String(body.level || 'info');
        const message = redactLogText(body.message || '');
        if (!message) return;
        appendUpstreamLog(logFile, level, message);
        if (level === 'error') log.warn(`[workbuddy-upstream] ${message}`);
        else log.debug(`[workbuddy-upstream] ${message}`);
      }
    }
  };

  const magpie = {
    option(site, key) {
      const opts = typeof getOptions === 'function' ? getOptions() : null;
      if (!opts || typeof opts !== 'object') return undefined;
      const value = opts[key];
      return typeof value === 'boolean' ? value : undefined;
    },
    proxy: undefined
  };

  const hooks = await factory({ client, magpie });
  validateHooks(hooks);

  const resolvedSiteId = typeof hooks.auth?.provider === 'string' && hooks.auth.provider ? hooks.auth.provider : siteId;

  /** scope 内取该账号的 auth；无 scope 取当前账号。 */
  async function getAuth() {
    const scoped = scopedAccountKey();
    return (scoped ? authStore.getAuth(scoped) : authStore.getAuth()) ?? undefined;
  }

  /** 在某个账号的 scope 里跑 fn（上游的 set / lock / getAuth 都落在这个账号上）。 */
  function runAsAccount(accountKey, fn) {
    if (!accountKey) return fn();
    return accountScope.run(String(accountKey), fn);
  }

  /** 跑一次 `config(config)` 钩子，拿到该站点的 provider 声明（含内置模型表）。 */
  async function readProviderConfig() {
    const cfg = { provider: {} };
    await hooks.config(cfg);
    const provider = cfg.provider?.[resolvedSiteId];
    if (!provider) throw new Error(`upstream config() produced no provider for "${resolvedSiteId}"`);
    return provider;
  }

  return { siteId: resolvedSiteId, hooks, getAuth, runAsAccount, client, readProviderConfig };
}
