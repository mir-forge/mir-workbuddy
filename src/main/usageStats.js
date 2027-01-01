/**
 * Token 统计（**两套来源，绝不混算**）：
 *
 * 1. **网关自记（主）**：`<dataDir>/usage-stats.json`（0600）。网关每转发一次 chat 请求就把
 *    usage 归一化成 `{in, out, cacheRead, cacheWrite, total}` 记一条，按天聚合，并带上
 *    `model` 与 `accountKey`（网关只服务「当前账号」，所以按账号归因只有这里能做到）。
 *    只记数字：**绝不记录 prompt / 回答内容、sessionId、cwd**。
 *
 * 2. **MIR 账本只读对照（次）**：`<userData>/acp-usage-ledger.json`，只读、绝不写。
 *    过滤 `modelId` 以 `workbuddy/` 或 `workbuddy-ai/` 开头的记录，并**排除 `error === true`**
 *    的异常记录（实测存在 inputTokens:0 / outputTokens:4452277 这类脏数据）；按 `usageSource`
 *    区分来源（response / usage_update / legacy / none）。
 *
 * 两套数据**不能相加**（同一笔请求两边都会出现）：面板分两块展示并各自标注来源。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactLogText } from './authStore.js';

const STATS_FILE = 'usage-stats.json';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
/** 保留最近多少天（按日期字符串裁剪）。 */
export const MAX_DAYS = 90;
/** 单日单模型 / 单账号条目上限（防止异常数据把文件撑大）。 */
const MAX_KEYS_PER_DAY = 64;
const LEDGER_FILE = 'acp-usage-ledger.json';
const LEDGER_MAX_BYTES = 32 * 1024 * 1024;
const LEDGER_PREFIXES = ['workbuddy/', 'workbuddy-ai/'];

/** 本地日期 YYYY-MM-DD。 */
export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function emptyBucket() {
  return { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function addBucket(target, usage) {
  target.calls += 1;
  target.in += usage.in || 0;
  target.out += usage.out || 0;
  target.cacheRead += usage.cacheRead || 0;
  target.cacheWrite += usage.cacheWrite || 0;
  target.total += usage.total || (usage.in || 0) + (usage.out || 0);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function createUsageStats({ dir, logger } = {}) {
  if (!dir) throw new Error('usageStats requires a data directory');
  const file = join(dir, STATS_FILE);
  const log = {
    warn: logger?.warn?.bind(logger) ?? (() => {})
  };
  let cache = null; // { sig, data }

  function sig() {
    try {
      const st = statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  function normalizeData(raw) {
    const out = { version: 1, updatedAt: raw?.updatedAt || null, days: {} };
    if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') return out;
    for (const [date, day] of Object.entries(raw.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !day || typeof day !== 'object') continue;
      const bucket = emptyBucket();
      bucket.calls = Number(day.calls) || 0;
      bucket.in = Number(day.in) || 0;
      bucket.out = Number(day.out) || 0;
      bucket.cacheRead = Number(day.cacheRead) || 0;
      bucket.cacheWrite = Number(day.cacheWrite) || 0;
      bucket.total = Number(day.total) || bucket.in + bucket.out;
      const entry = { ...bucket, byModel: {}, byAccount: {} };
      for (const field of ['byModel', 'byAccount']) {
        const src = day[field];
        if (!src || typeof src !== 'object') continue;
        for (const [key, value] of Object.entries(src)) {
          if (!value || typeof value !== 'object') continue;
          const b = emptyBucket();
          b.calls = Number(value.calls) || 0;
          b.in = Number(value.in) || 0;
          b.out = Number(value.out) || 0;
          b.cacheRead = Number(value.cacheRead) || 0;
          b.cacheWrite = Number(value.cacheWrite) || 0;
          b.total = Number(value.total) || b.in + b.out;
          entry[field][String(key)] = b;
        }
      }
      out.days[date] = entry;
    }
    return out;
  }

  function load() {
    const current = sig();
    if (cache && cache.sig === current) return cache.data;
    const data = normalizeData(current ? readJsonSafe(file) : null);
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
      log.warn(`[mir-workbuddy] failed to write usage-stats.json: ${redactLogText(err?.message || err)}`);
    }
  }

  function prune(data) {
    const dates = Object.keys(data.days).sort();
    while (dates.length > MAX_DAYS) {
      const drop = dates.shift();
      delete data.days[drop];
    }
  }

  /**
   * 记一条用量。`usage` 必须是归一化后的数字（见 gateway.normalizeUsage）。
   * 不记任何 prompt 内容。
   */
  function record({ model, accountKey, usage, at = Date.now() } = {}) {
    if (!usage || typeof usage !== 'object') return null;
    const date = dayKey(at);
    const data = load();
    const day = data.days[date] || { ...emptyBucket(), byModel: {}, byAccount: {} };
    addBucket(day, usage);
    const modelKey = String(model || 'unknown').slice(0, 96);
    const account = String(accountKey || 'unknown').slice(0, 64);
    if (Object.keys(day.byModel).length < MAX_KEYS_PER_DAY || day.byModel[modelKey]) {
      const m = day.byModel[modelKey] || emptyBucket();
      addBucket(m, usage);
      day.byModel[modelKey] = m;
    }
    if (Object.keys(day.byAccount).length < MAX_KEYS_PER_DAY || day.byAccount[account]) {
      const a = day.byAccount[account] || emptyBucket();
      addBucket(a, usage);
      day.byAccount[account] = a;
    }
    data.days[date] = day;
    data.updatedAt = new Date(at).toISOString();
    prune(data);
    persist(data);
    return { date, model: modelKey, accountKey: account };
  }

  /** 聚合摘要：按天（最近在前）+ 按模型 + 按账号 + 总计。 */
  function summary() {
    const data = load();
    const dates = Object.keys(data.days).sort().reverse();
    const totals = emptyBucket();
    const byModel = {};
    const byAccount = {};
    const days = [];
    for (const date of dates) {
      const day = data.days[date];
      const bucket = emptyBucket();
      Object.assign(bucket, {
        calls: day.calls,
        in: day.in,
        out: day.out,
        cacheRead: day.cacheRead,
        cacheWrite: day.cacheWrite,
        total: day.total
      });
      days.push({ date, ...bucket });
      totals.calls += day.calls;
      totals.in += day.in;
      totals.out += day.out;
      totals.cacheRead += day.cacheRead;
      totals.cacheWrite += day.cacheWrite;
      totals.total += day.total;
      for (const [key, value] of Object.entries(day.byModel || {})) {
        const target = byModel[key] || emptyBucket();
        target.calls += value.calls;
        target.in += value.in;
        target.out += value.out;
        target.cacheRead += value.cacheRead;
        target.cacheWrite += value.cacheWrite;
        target.total += value.total;
        byModel[key] = target;
      }
      for (const [key, value] of Object.entries(day.byAccount || {})) {
        const target = byAccount[key] || emptyBucket();
        target.calls += value.calls;
        target.in += value.in;
        target.out += value.out;
        target.cacheRead += value.cacheRead;
        target.cacheWrite += value.cacheWrite;
        target.total += value.total;
        byAccount[key] = target;
      }
    }
    const sorted = (obj) =>
      Object.entries(obj)
        .map(([key, value]) => ({ key, ...value }))
        .sort((a, b) => b.total - a.total);
    return {
      updatedAt: data.updatedAt || null,
      days,
      totals,
      byModel: sorted(byModel).map(({ key, ...rest }) => ({ model: key, ...rest })),
      byAccount: sorted(byAccount).map(({ key, ...rest }) => ({ accountKey: key, ...rest }))
    };
  }

  return { record, summary, filePath: () => file, reload: () => { cache = null; } };
}

// ---- MIR 账本（只读对照） ---------------------------------------------------------

let ledgerCache = null; // { file, sig, value }

function bucketFromRecord(record) {
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const inputTokens = num(record.inputTokens);
  const outputTokens = num(record.outputTokens);
  const totalTokens = num(record.totalTokens) || inputTokens + outputTokens;
  return {
    calls: num(record.turns) || 1,
    in: inputTokens,
    out: outputTokens,
    cacheRead: num(record.cacheReadTokens),
    cacheWrite: num(record.cacheWriteTokens),
    total: totalTokens
  };
}

function addTo(target, b) {
  target.calls += b.calls;
  target.in += b.in;
  target.out += b.out;
  target.cacheRead += b.cacheRead;
  target.cacheWrite += b.cacheWrite;
  target.total += b.total;
}

/** 账本里的 modelId 带站点前缀（workbuddy/... 或 workbuddy-ai/...），展示时剥掉。 */
export function stripSitePrefix(modelId) {
  const raw = String(modelId || '');
  for (const prefix of LEDGER_PREFIXES) {
    if (raw.startsWith(prefix)) return raw.slice(prefix.length);
  }
  return raw;
}

/**
 * 纯函数：从账本记录数组里挑出 WorkBuddy 的、非 error 的记录并聚合。
 * 便于测试。
 */
export function summarizeLedgerRecords(records) {
  const list = Array.isArray(records) ? records : [];
  const totals = emptyBucket();
  const byModel = {};
  const bySource = {};
  const days = {};
  let matched = 0;
  let excludedErrors = 0;
  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    const modelId = String(record.modelId || '');
    if (!LEDGER_PREFIXES.some((p) => modelId.startsWith(p))) continue;
    if (record.error === true) {
      excludedErrors += 1;
      continue;
    }
    matched += 1;
    const bucket = bucketFromRecord(record);
    addTo(totals, bucket);
    const model = stripSitePrefix(modelId);
    const m = byModel[model] || emptyBucket();
    addTo(m, bucket);
    byModel[model] = m;
    const source = String(record.usageSource || 'unknown');
    const s = bySource[source] || emptyBucket();
    addTo(s, bucket);
    bySource[source] = s;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(record.date || '')) ? record.date : dayKey(record.at || Date.now());
    const d = days[date] || emptyBucket();
    addTo(d, bucket);
    days[date] = d;
  }
  const sorted = (obj) => Object.entries(obj).map(([key, value]) => ({ key, ...value }));
  return {
    matched,
    excludedErrors,
    totals,
    byModel: sorted(byModel)
      .map(({ key, ...rest }) => ({ model: key, ...rest }))
      .sort((a, b) => b.total - a.total),
    bySource: sorted(bySource)
      .map(({ key, ...rest }) => ({ usageSource: key, ...rest }))
      .sort((a, b) => b.total - a.total),
    days: sorted(days)
      .map(({ key, ...rest }) => ({ date: key, ...rest }))
      .sort((a, b) => b.date.localeCompare(a.date))
  };
}

/**
 * 只读读取 MIR 的用量账本并聚合。容错：userData 为空 / 文件不存在 / 格式异常 → available:false。
 * **绝不写这个文件**。
 */
export function readMirLedgerSummary(userData) {
  const base = { available: false, file: LEDGER_FILE, matched: 0, excludedErrors: 0, totals: emptyBucket(), byModel: [], bySource: [], days: [] };
  const dir = String(userData || '').trim();
  if (!dir) return base;
  const file = join(dir, LEDGER_FILE);
  let st;
  try {
    st = statSync(file);
  } catch {
    return base;
  }
  if (!st.isFile() || st.size > LEDGER_MAX_BYTES) return base;
  const sig = `${st.mtimeMs}:${st.size}`;
  if (ledgerCache && ledgerCache.file === file && ledgerCache.sig === sig) return ledgerCache.value;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return base;
  }
  const records = Array.isArray(parsed?.records) ? parsed.records : Array.isArray(parsed) ? parsed : [];
  const value = { available: true, file: LEDGER_FILE, ...summarizeLedgerRecords(records) };
  ledgerCache = { file, sig, value };
  return value;
}

export function clearLedgerCache() {
  ledgerCache = null;
}
