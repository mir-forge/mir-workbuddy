/**
 * 额度快照缓存：`<dataDir>/usage-cache.json`（0600）。
 *
 *   { version: 1, updatedAt, accounts: { '<accountKey>': { at, plan, windows, signIn, label? } } }
 *
 * 为什么单独一个文件：
 *   - 退出登录 / 移除账号后仍要能展示「上次读取的额度」（标注时间 + 已失效）；
 *   - 删凭据（auth.json）**不连带删快照**；
 *   - 只存展示字段（窗口名 / 显示值 / 数值 / 重置时间），**绝不存 token / key / refresh**。
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactLogText } from './authStore.js';

const CACHE_FILE = 'usage-cache.json';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
/** 最多保留多少个账号的快照（按时间裁剪最旧的）。 */
export const MAX_SNAPSHOTS = 30;

/** 只保留这些窗口字段（白名单），防止上游顺手带进来别的东西被持久化。 */
const WINDOW_FIELDS = ['name', 'display', 'balance', 'used', 'amount', 'limit', 'unit', 'resetsAt', 'span', 'runsOutAt', 'runsOut', 'outlasts'];

export function sanitizeWindows(windows) {
  if (!Array.isArray(windows)) return [];
  const out = [];
  for (const w of windows) {
    if (!w || typeof w !== 'object') continue;
    const item = {};
    for (const field of WINDOW_FIELDS) {
      const value = w[field];
      if (typeof value === 'string' && value) item[field] = value.slice(0, 200);
      else if (typeof value === 'number' && Number.isFinite(value)) item[field] = value;
      else if (typeof value === 'boolean') item[field] = value;
    }
    if (Object.keys(item).length) out.push(item);
  }
  return out;
}

export function createUsageCache({ dir, logger } = {}) {
  if (!dir) throw new Error('usageCache requires a data directory');
  const file = join(dir, CACHE_FILE);
  const log = {
    warn: logger?.warn?.bind(logger) ?? (() => {})
  };
  let cache = null;

  function sig() {
    try {
      const st = statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  function normalize(raw) {
    const out = { version: 1, updatedAt: raw?.updatedAt || null, accounts: {} };
    if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object') return out;
    for (const [key, value] of Object.entries(raw.accounts)) {
      if (!value || typeof value !== 'object') continue;
      const at = Number(value.at);
      if (!Number.isFinite(at) || at <= 0) continue;
      out.accounts[String(key)] = {
        at,
        plan: typeof value.plan === 'string' ? value.plan.slice(0, 80) : '',
        signIn: typeof value.signIn === 'string' ? value.signIn.slice(0, 24) : 'kept',
        windows: sanitizeWindows(value.windows),
        ...(typeof value.label === 'string' && value.label ? { label: value.label.slice(0, 64) } : {})
      };
    }
    return out;
  }

  function load() {
    const current = sig();
    if (cache && cache.sig === current) return cache.data;
    let raw = null;
    if (current) {
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        raw = null;
      }
    }
    const data = normalize(raw);
    cache = { sig: current, data };
    return data;
  }

  function persist(data) {
    try {
      mkdirSync(dir, { recursive: true, mode: DIR_MODE });
      const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: FILE_MODE });
      renameSync(tmp, file);
      try {
        chmodSync(file, FILE_MODE);
      } catch {
        // ignore
      }
      cache = { sig: sig(), data };
    } catch (err) {
      log.warn(`[mir-workbuddy] failed to write usage-cache.json: ${redactLogText(err?.message || err)}`);
    }
  }

  /** 记录某个账号的额度快照（只存展示字段）。 */
  function set(accountKey, { plan, windows, signIn, label } = {}, at = Date.now()) {
    const key = String(accountKey || '').trim();
    if (!key) return null;
    const data = load();
    const next = {
      ...data,
      version: 1,
      updatedAt: new Date(at).toISOString(),
      accounts: {
        ...data.accounts,
        [key]: {
          at,
          plan: typeof plan === 'string' ? plan.slice(0, 80) : '',
          signIn: typeof signIn === 'string' ? signIn.slice(0, 24) : 'kept',
          windows: sanitizeWindows(windows),
          ...(typeof label === 'string' && label ? { label: label.slice(0, 64) } : {})
        }
      }
    };
    const keys = Object.keys(next.accounts);
    if (keys.length > MAX_SNAPSHOTS) {
      keys
        .sort((a, b) => next.accounts[a].at - next.accounts[b].at)
        .slice(0, keys.length - MAX_SNAPSHOTS)
        .forEach((k) => delete next.accounts[k]);
    }
    persist(next);
    return next.accounts[key];
  }

  function get(accountKey) {
    const key = String(accountKey || '').trim();
    if (!key) return null;
    return load().accounts[key] || null;
  }

  /** 全部快照：[{ accountId, at, plan, windows, signIn, label }]（按时间倒序）。 */
  function list() {
    return Object.entries(load().accounts)
      .map(([accountId, value]) => ({ accountId, ...value }))
      .sort((a, b) => b.at - a.at);
  }

  return { get, set, list, filePath: () => file, reload: () => { cache = null; } };
}
