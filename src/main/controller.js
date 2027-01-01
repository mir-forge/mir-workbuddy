/**
 * 插件主进程控制器：把上游（vendored）+ 宿主垫片 + 凭据存储 + 本地网关 + 版本管理
 * 拼成一块，并给 IPC 层提供「面板状态 / 登录 / 额度 / 签到 / 上游升级」这些动作。
 *
 * 安全纪律：
 *   - `auth.json` 权限 0600，token 绝不出现在日志、面板状态或 IPC 返回值里；
 *   - 网关只绑 127.0.0.1，POST 必须带本地 apiKey；
 *   - 上游切换失败时保持旧版本（下载 / 校验 / 实例化任一步失败都会回退）。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkBuddyHost } from './shim.js';
import { accountFingerprint, authLogLine, createAuthStore, describeAuth, redactLogText } from './authStore.js';
import { createGateway, generateGatewayKey, isValidGatewayKey } from './gateway.js';
import { createUsageCache } from './usageCache.js';
import { createUsageStats, readMirLedgerSummary } from './usageStats.js';
import { createUpstreamManager } from './upstreamManager.js';
import { modelsFromProviderConfig } from '../shared/models.js';
import { SITE_ID } from '../shared/paths.js';

const GATEWAY_FILE = 'gateway.json';
const OPTION_KEYS = ['free_only', 'hide_dsh', 'cn_flash_estimate', 'ai_flash_estimate'];
const DEFAULT_OPTIONS = { free_only: false, hide_dsh: true, cn_flash_estimate: false };
const MODEL_CACHE_TTL_MS = 60 * 1000;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 从上游 authorize() 的 success 结果构造要落盘的 auth（过滤掉空字段）。 */
export function authFromSignIn(result) {
  const res = result && typeof result === 'object' ? result : {};
  const out = {
    type: 'oauth',
    access: typeof res.access === 'string' ? res.access : '',
    refresh: typeof res.refresh === 'string' ? res.refresh : '',
    expires: Number.isFinite(Number(res.expires)) ? Number(res.expires) : 0
  };
  if (res.refreshExpiresAt) out.refreshExpiresAt = res.refreshExpiresAt;
  if (res.tokenType) out.tokenType = res.tokenType;
  if (res.domain) out.domain = res.domain;
  if (res.accountId) out.accountId = String(res.accountId);
  if (res.uid) out.uid = String(res.uid);
  if (res.enterpriseId) out.enterpriseId = String(res.enterpriseId);
  if (res.source) out.source = String(res.source);
  if (res.plan) out.plan = String(res.plan);
  return out;
}

export function createController({ ctx, dataDir, pluginDir, fetchImpl, logger } = {}) {
  if (!dataDir || !pluginDir) throw new Error('controller requires dataDir and pluginDir');
  // 上游把「被拒绝 / 已失效」的登录记在 OPENCODE_WORKBUDDY_STATE 指向的 state 文件里。
  // 不设就会和 magpie / OpenCode 共用默认的 state.json（MIR 写的 invalid 标记会被覆盖），
  // 必须在 import 上游模块之前设置，host 加载与 verifyUpstreamModule 自检两条路径都靠它生效。
  process.env.OPENCODE_WORKBUDDY_STATE = join(dataDir, 'upstream-state.json');
  const log = {
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {}),
    error: logger?.error?.bind(logger) ?? (() => {})
  };
  const kv = {
    get: (key) => ctx?.store?.get?.(key),
    set: (key, value) => ctx?.store?.set?.(key, value)
  };

  const authStore = createAuthStore({ dir: dataDir, logger: log });
  const usageStats = createUsageStats({ dir: dataDir, logger: log });
  const usageCache = createUsageCache({ dir: dataDir, logger: log });
  let options = normalizeOptions(kv.get('options'));
  let login = { pending: false, url: '', instructions: '', error: '', cancelled: false, methodIndex: null };
  let loginAbort = null;
  // 每次登录尝试 +1；取消 / 新登录后旧 callback 的结果一律丢弃（否则 abort 的 callback 会把
  // 错误写成「This operation was aborted」并把面板刷成失败的假象）
  let loginSeq = 0;
  let latestInfo = null;
  let modelCache = null;
  // 失效的账号集合（按 accountKey）：每个账号各自记录，互不影响
  const expiredAccounts = new Set();
  let current = null; // { host, provider, staticModels, staticUnsupported, info }
  let gateway = null;
  let gatewayInfo = { port: 0, apiKey: '' };
  let disposed = false;

  const upstream = createUpstreamManager({
    pluginDir,
    dataDir,
    fetchImpl,
    verifyModule: (indexFile, version) => verifyUpstreamModule(indexFile, version),
    logger: log
  });

  function normalizeOptions(raw) {
    const base = { ...DEFAULT_OPTIONS };
    if (raw && typeof raw === 'object') {
      for (const key of OPTION_KEYS) {
        if (typeof raw[key] === 'boolean') base[key] = raw[key];
      }
    }
    return base;
  }

  function setOption(key, value) {
    if (!OPTION_KEYS.includes(key)) throw new Error(`unknown option: ${key}`);
    options = { ...options, [key]: Boolean(value) };
    kv.set('options', options);
    modelCache = null;
    return options;
  }

  // ---- 登录失效态 ----------------------------------------------------------------

  const AUTH_EXPIRED_TEXTRE = /held signed out|refused this account's sign-in/i;

  function looksAuthExpired(value) {
    if (!value) return false;
    if (typeof value === 'string') return AUTH_EXPIRED_TEXTRE.test(value);
    if (typeof value === 'object') {
      if (value.signIn === 'expired') return true;
      if (typeof value.error === 'string' && AUTH_EXPIRED_TEXTRE.test(value.error)) return true;
      if (typeof value.message === 'string' && AUTH_EXPIRED_TEXTRE.test(value.message)) return true;
    }
    return false;
  }

  function setAuthExpired(next, accountId) {
    const id = accountId || authStore.currentAccountId();
    if (!id) return;
    const value = Boolean(next);
    const had = expiredAccounts.has(id);
    if (had === value) return;
    if (value) {
      expiredAccounts.add(id);
      log.warn(`[mir-workbuddy] account ${id} sign-in is expired / held signed out; a new sign-in is required`);
    } else {
      expiredAccounts.delete(id);
    }
    void pushChanged();
  }

  function clearAuthExpired(accountId) {
    const id = accountId || authStore.currentAccountId();
    if (id) expiredAccounts.delete(id);
  }

  function isAuthExpired(accountId) {
    const id = accountId || authStore.currentAccountId();
    return Boolean(id && expiredAccounts.has(id));
  }

  // ---- 上游模块加载 --------------------------------------------------------------

  async function buildHost(mod, store) {
    const host = await createWorkBuddyHost({
      mod,
      siteId: SITE_ID,
      authStore: store,
      getOptions: () => options,
      logger: log
    });
    const provider = await host.readProviderConfig();
    const { models, unsupported } = modelsFromProviderConfig(provider);
    if (!models.length) throw new Error('upstream config() produced no OpenAI-compatible models');
    return { host, provider, models, unsupported };
  }

  /** 只读 auth 视图：实例化自检期间绝不允许写 auth.json。 */
  const readOnlyAuth = {
    getAuth: () => authStore.getAuth(),
    setAuth: () => {
      throw new Error('auth store is read-only during upstream verification');
    }
  };

  /** 给上游管理器用的实例化自检（不碰当前激活状态）。 */
  async function verifyUpstreamModule(indexFile, version) {
    const mod = await upstream.importUpstream(indexFile, version);
    const built = await buildHost(mod, readOnlyAuth);
    return { models: built.models.length, unsupported: built.unsupported.length };
  }

  async function loadFromInfo(info) {
    if (!existsSync(info.indexFile)) throw new Error(`upstream index.mjs not found: ${info.indexFile}`);
    const mod = await upstream.importUpstream(info.indexFile, info.version);
    const built = await buildHost(mod, authStore);
    current = {
      info,
      host: built.host,
      provider: built.provider,
      staticModels: built.models,
      staticUnsupported: built.unsupported
    };
    modelCache = null;
    log.info(
      `[mir-workbuddy] upstream ${info.version} loaded (${info.source}), ${built.models.length} compatible model(s), ${built.unsupported.length} unsupported`
    );
    return current;
  }

  /**
   * 加载当前激活的上游。
   *
   * `fallback` 的语义（P3-N1）：
   *   - `true`（默认，**只用于启动路径 `init()`**）：激活的快照加载失败时自动落回 vendor
   *     内置版并把激活指针复位——否则一个坏指针会让插件每次启动都直接失败（P3-7）。
   *   - `false`（**`upstreamActivate` / `upstreamInstall` / `recoverUpstream` 必须传**）：异常
   *     原样冒泡，由上层 `recoverUpstream` 决定回退到 `previous`（previous 是快照就回到那个
   *     快照），并把失败如实报给调用方（IPC 返回 ok:false，面板显示失败）。
   *     如果不传 false，切换失败会被这里「静默降级 vendor + 返回成功」，导致面板报成功、
   *     原本可用的上一个快照也被一起降级（复验方报告的 P3-N1）。
   */
  async function reloadHost({ fallback = true } = {}) {
    const info = upstream.resolveActive();
    try {
      return await loadFromInfo(info);
    } catch (err) {
      if (!fallback || info.source !== 'snapshot') throw err;
      log.warn(
        `[mir-workbuddy] active snapshot ${info.version} failed to load (${redactLogText(err?.message || err)}); falling back to the bundled upstream`
      );
      upstream.resetToVendor();
      return await loadFromInfo(upstream.resolveActive());
    }
  }

  function requireCurrent() {
    if (!current) throw new Error('WorkBuddy upstream is not loaded yet');
    return current;
  }

  // ---- 模型表 -------------------------------------------------------------------

  /**
   * 列出模型：config 钩子的静态表 + （已登录时）provider.models 的实时表。
   * @returns {Promise<{models:object[], unsupported:object[], live:boolean, liveError:string|null}>}
   */
  async function listModels({ live = false, force = false } = {}) {
    const cur = requireCurrent();
    const accountKey = authStore.currentAccountId();
    const auth = authStore.getAuth();
    const cacheKey = `${cur.info.version}|${accountKey || 'no-account'}|${auth ? authLogLine(auth) : 'signed-out'}|${JSON.stringify(options)}`;
    if (!force && modelCache && modelCache.key === cacheKey && Date.now() - modelCache.at < MODEL_CACHE_TTL_MS) {
      return { ...modelCache.value, cached: true };
    }

    let models = cur.staticModels;
    let unsupported = cur.staticUnsupported;
    let liveError = null;
    let usedLive = false;

    if (live && auth) {
      try {
        const table = await cur.host.runAsAccount(accountKey, () => cur.host.hooks.provider.models(cur.provider, { auth }));
        if (table && typeof table === 'object' && !Array.isArray(table)) {
          const normalized = modelsFromProviderConfig({
            ...cur.provider,
            models: table
          });
          // 实时表可能是空表（账号无可用模型）→ 保留静态表兜底
          if (normalized.models.length + normalized.unsupported.length > 0) {
            models = normalized.models;
            unsupported = normalized.unsupported;
            usedLive = true;
          }
        }
      } catch (err) {
        liveError = redactLogText(err?.message || String(err));
        log.warn(`[mir-workbuddy] live model list failed: ${liveError}`);
        if (looksAuthExpired(liveError)) setAuthExpired(true, accountKey);
      }
    }

    const value = { models, unsupported, live: usedLive, liveError };
    modelCache = { key: cacheKey, at: Date.now(), value };
    return value;
  }

  function selectedModelIds(models = current?.staticModels ?? []) {
    const stored = kv.get('selectedModels');
    const known = new Set(models.map((m) => m.id).concat((current?.staticModels ?? []).map((m) => m.id)));
    if (Array.isArray(stored)) {
      const picked = stored.filter((id) => typeof id === 'string' && known.has(id));
      return picked;
    }
    // 缺省全选（语音类已被 models.js 排除）
    return (current?.staticModels ?? []).map((m) => m.id);
  }

  function setSelectedModelIds(ids) {
    const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.trim()) : [];
    kv.set('selectedModels', [...new Set(list)]);
    return list;
  }

  // ---- 登录 ---------------------------------------------------------------------

  function emit(event, payload) {
    if (disposed) return;
    try {
      ctx?.ipc?.send?.(event, payload);
    } catch {
      // renderer may be gone
    }
  }

  function pushLogin() {
    emit('workbuddy:login', { ...login });
  }

  async function pushChanged() {
    try {
      emit('workbuddy:changed', await getState());
    } catch (err) {
      log.warn(`[mir-workbuddy] state push failed: ${redactLogText(err?.message || err)}`);
    }
  }

  function listMethods() {
    const methods = requireCurrent().host.hooks.auth?.methods;
    if (!Array.isArray(methods)) return [];
    return methods.map((m, index) => ({
      index,
      type: m.type === 'api' ? 'api' : 'oauth',
      label: String(m.label || `method ${index}`),
      placeholder: m.placeholder ? String(m.placeholder) : '',
      prompts: Array.isArray(m.prompts)
        ? m.prompts.map((p) => ({
            key: String(p.key || ''),
            type: String(p.type || 'text'),
            message: String(p.message || p.key || ''),
            placeholder: p.placeholder ? String(p.placeholder) : ''
          }))
        : []
    }));
  }

  async function openExternal(url) {
    if (!url) return;
    try {
      if (ctx?.shell?.openExternal) {
        await ctx.shell.openExternal(url);
        return;
      }
    } catch (err) {
      log.warn(`[mir-workbuddy] openExternal failed: ${redactLogText(err?.message || err)}`);
    }
    try {
      await ctx?.authWindow?.open?.({ url, title: 'WorkBuddy 登录' });
    } catch (err) {
      log.warn(`[mir-workbuddy] authWindow fallback failed: ${redactLogText(err?.message || err)}`);
    }
  }

  /**
   * 在已有账号里找与 `next` 相同的那个：优先用上游 `same()`（uid + enterpriseId），
   * 其次比 accountKey 指纹。找不到 = 新账号。
   */
  function resolveExistingAccount(next) {
    const cur = current;
    const accounts = authStore.listAccounts();
    for (const account of accounts) {
      let same = false;
      try {
        same = cur?.host?.hooks?.auth?.same?.(account.auth, next) === true;
      } catch {
        same = false;
      }
      if (same) return account.id;
    }
    const fp = accountFingerprint(next);
    if (accounts.some((a) => a.id === fp)) return fp;
    return null;
  }

  /**
   * 浏览器 OAuth / 桌面端签入（上游 `authorize()` 驱动）。
   * 立刻返回（url / instructions），`callback()` 在后台等待并落盘 auth。
   */
  async function startLogin({ index, inputs, accountKey } = {}) {
    const cur = requireCurrent();
    if (login.pending) throw new Error('a WorkBuddy sign-in is already in progress');
    const methods = cur.host.hooks.auth.methods;
    const method = methods?.[index];
    if (!method) throw new Error(`unknown login method index: ${index}`);
    if (method.type === 'api') throw new Error('this is an API-key method; use workbuddy:login:api');

    let handle;
    try {
      handle = await method.authorize(inputs && typeof inputs === 'object' ? inputs : undefined);
    } catch (err) {
      throw new Error(redactLogText(err?.message || String(err)));
    }
    if (!handle || typeof handle.callback !== 'function') {
      throw new Error('upstream authorize() returned no callback');
    }

    const targetAccount = typeof accountKey === 'string' && accountKey ? accountKey : null;
    const seq = ++loginSeq;
    login = {
      pending: true,
      url: handle.url || '',
      instructions: handle.instructions || '',
      error: '',
      cancelled: false,
      methodIndex: index,
      targetAccount
    };
    pushLogin();
    if (handle.url) void openExternal(handle.url);

    const ac = new AbortController();
    loginAbort = ac;
    const run = async () => {
      try {
        const res = await handle.callback(undefined, { signal: ac.signal });
        if (seq !== loginSeq) return; // 已被取消 / 被新的登录取代：丢弃结果
        if (res && res.type === 'success') {
          const next = authFromSignIn(res);
          // 与已有账号判重：同账号（上游 same() 语义，或指纹相同）→ 覆盖该账号；否则新建
          const existingId = targetAccount || resolveExistingAccount(next);
          const sameAccount = Boolean(existingId);
          authStore.setAuth(next, existingId || undefined);
          if (existingId) authStore.select(existingId);
          clearAuthExpired(existingId || undefined);
          login = {
            pending: false,
            url: '',
            instructions: '',
            error: '',
            cancelled: false,
            methodIndex: null,
            sameAccount,
            accountId: existingId || accountFingerprint(next)
          };
          modelCache = null;
          log.info(`[mir-workbuddy] signed in: ${authLogLine(next)}${existingId ? ' (updated existing account)' : ' (new account)'}`);
        } else {
          login = {
            pending: false,
            url: '',
            instructions: '',
            error: redactLogText(res?.error || 'sign-in failed'),
            cancelled: false,
            methodIndex: null
          };
        }
      } catch (err) {
        if (seq !== loginSeq) return; // 取消导致的 abort 不算登录失败
        login = {
          pending: false,
          url: '',
          instructions: '',
          error: redactLogText(err?.message || String(err)),
          cancelled: false,
          methodIndex: null
        };
      } finally {
        if (loginAbort === ac) loginAbort = null;
        if (seq === loginSeq) {
          pushLogin();
          await pushChanged();
        }
      }
    };
    void run();

    return { started: true, url: login.url, instructions: login.instructions, pending: true };
  }

  /** 用户主动取消：作废当前登录尝试（abort 后旧 callback 的一切结果都会被丢弃）。 */
  function cancelLogin() {
    loginSeq++;
    const ac = loginAbort;
    loginAbort = null;
    try {
      ac?.abort();
    } catch {
      // ignore
    }
    login = { pending: false, url: '', instructions: '', error: '', cancelled: true, methodIndex: null };
    pushLogin();
    return { cancelled: true };
  }

  /** 重新打开当前挂起的登录页（浏览器被误关时用）。 */
  async function reopenLogin() {
    if (!login.pending || !login.url) return { opened: false };
    await openExternal(login.url);
    return { opened: true };
  }

  function loginApiKey(key, accountKey) {
    const value = String(key ?? '').trim();
    if (!value) throw new Error('API key is empty');
    loginSeq++;
    try {
      loginAbort?.abort();
    } catch {
      // ignore
    }
    loginAbort = null;
    const auth = { type: 'api', key: value };
    const existingId = (typeof accountKey === 'string' && accountKey) || resolveExistingAccount(auth);
    authStore.setAuth(auth, existingId || undefined);
    if (existingId) authStore.select(existingId);
    clearAuthExpired(existingId || undefined);
    login = {
      pending: false,
      url: '',
      instructions: '',
      error: '',
      cancelled: false,
      methodIndex: null,
      sameAccount: Boolean(existingId),
      accountId: existingId || accountFingerprint(auth)
    };
    modelCache = null;
    log.info(`[mir-workbuddy] signed in with API key: ${authLogLine(auth)}${existingId ? ' (updated existing account)' : ' (new account)'}`);
    return { ok: true, signedIn: true, accountId: existingId || accountFingerprint(auth), sameAccount: Boolean(existingId) };
  }

  // ---- 多账号管理 ----------------------------------------------------------------

  /** 面板可安全展示的账号列表（describeAuth 已去掉所有 token；绝不含 access / refresh / key）。 */
  function listAccountsState() {
    const currentId = authStore.currentAccountId();
    return authStore.listAccounts().map((account) => {
      const desc = describeAuth(account.auth) || {};
      const snapshot = usageCache.get(account.id);
      return {
        id: account.id,
        label: account.label || '',
        type: desc.type || '',
        source: desc.source || '',
        accountId: desc.accountId || '',
        domain: desc.domain || '',
        enterprise: Boolean(desc.enterprise),
        uidTail: desc.uidTail || '',
        expiresAt: desc.expiresAt || null,
        expired: expiredAccounts.has(account.id),
        current: account.id === currentId,
        hasRefresh: Boolean(account.auth?.refresh) || account.auth?.source === 'desktop',
        createdAt: account.createdAt || null,
        updatedAt: account.updatedAt || null,
        lastUsedAt: account.lastUsedAt || null,
        usage: snapshot
          ? { at: snapshot.at, plan: snapshot.plan || '', windows: snapshot.windows || [], signIn: snapshot.signIn || 'kept' }
          : null
      };
    });
  }

  /** 已不在账号列表里、但还留着额度快照的账号（退出 / 移除后仍要能看上次的额度）。 */
  function orphanUsageSnapshots(accountIds) {
    const known = new Set(accountIds);
    return usageCache
      .list()
      .filter((item) => !known.has(item.accountId))
      .map((item) => ({
        accountId: item.accountId,
        label: item.label || '',
        at: item.at,
        plan: item.plan || '',
        windows: item.windows || [],
        signIn: item.signIn || 'kept'
      }));
  }

  /** 切到另一个账号（不删任何凭据；该账号自己的失效标记保持原样）。 */
  function selectAccount(accountId) {
    const id = String(accountId || '');
    authStore.select(id);
    modelCache = null;
    log.info(`[mir-workbuddy] switched account: ${id}`);
    return { ok: true, currentAccountId: id };
  }

  /** 移除某个账号的凭据（不传 = 当前账号）。额度快照保留。 */
  function removeAccount(accountId) {
    const id = accountId ? String(accountId) : authStore.currentAccountId();
    if (!id) throw new Error('no WorkBuddy account selected');
    loginSeq++;
    try {
      loginAbort?.abort();
    } catch {
      // ignore
    }
    loginAbort = null;
    login = { pending: false, url: '', instructions: '', error: '', cancelled: false, methodIndex: null };
    authStore.clear(id);
    // 只清掉被移除账号自己的失效标记：authStore.clear(id) 已把 currentId 切到别的账号，
    // 这里若无参调 clearAuthExpired() 会误删「新当前账号」的标记
    expiredAccounts.delete(id);
    modelCache = null;
    log.info(`[mir-workbuddy] removed account ${id}; remaining=${authStore.listAccounts().length}`);
    return { ok: true, removed: id, signedIn: Boolean(authStore.getAuth()), currentAccountId: authStore.currentAccountId() };
  }

  function renameAccount(accountId, label) {
    const clean = authStore.rename(String(accountId || ''), label);
    // 同步快照上的展示名（快照与凭据分开存，改名不影响额度数据）
    const snap = usageCache.get(String(accountId || ''));
    if (snap) {
      usageCache.set(String(accountId || ''), { plan: snap.plan, windows: snap.windows, signIn: snap.signIn, label: clean }, snap.at);
    }
    return { ok: true, accountId: String(accountId || ''), label: clean };
  }

  /** 退出登录 = 移除当前账号的凭据（其他账号保留，自动切到最近使用的那个）。 */
  function logout(accountKey) {
    const id = (typeof accountKey === 'string' && accountKey) || authStore.currentAccountId();
    if (!id) {
      loginSeq++;
      try {
        loginAbort?.abort();
      } catch {
        // ignore
      }
      loginAbort = null;
      login = { pending: false, url: '', instructions: '', error: '', cancelled: false, methodIndex: null };
      clearAuthExpired();
      modelCache = null;
      return { ok: true, signedIn: Boolean(authStore.getAuth()), removed: null, currentAccountId: authStore.currentAccountId() };
    }
    return removeAccount(id);
  }

  // ---- 额度 / 签到 --------------------------------------------------------------

  /**
   * 读某个账号（缺省 = 当前账号）的额度。
   * 成功读取会写一份展示用快照到 usage-cache.json（删凭据不连带删快照）。
   */
  async function getUsage(accountKey) {
    const cur = requireCurrent();
    const hooks = cur.host.hooks;
    const key = (typeof accountKey === 'string' && accountKey) || authStore.currentAccountId();
    if (typeof hooks.auth.usage !== 'function') return { error: 'upstream has no usage hook', signIn: 'kept', accountId: key || null };
    const auth = key ? authStore.getAuth(key) : authStore.getAuth();
    if (!auth) return { error: 'not signed in', signIn: 'kept', accountId: key || null };
    let result;
    try {
      result = await cur.host.runAsAccount(key, () =>
        hooks.auth.usage(() => authStore.getAuth(key), cur.provider, { timed: false })
      );
    } catch (err) {
      result = { error: redactLogText(err?.message || String(err)), signIn: 'kept' };
    }
    if (looksAuthExpired(result)) setAuthExpired(true, key);
    else if (result && !result.error && result.signIn !== 'expired') setAuthExpired(false, key);
    if (key && result && !result.error) {
      const label = authStore.listAccounts().find((a) => a.id === key)?.label || '';
      usageCache.set(key, { plan: result.plan, windows: result.windows, signIn: result.signIn, label }, Date.now());
    }
    return { ...result, accountId: key || null };
  }

  async function checkin(accountKey) {
    const cur = requireCurrent();
    const hooks = cur.host.hooks;
    const key = (typeof accountKey === 'string' && accountKey) || authStore.currentAccountId();
    if (typeof hooks.auth.checkin !== 'function') return { outcome: 'failed', message: 'upstream has no checkin hook' };
    let result;
    try {
      result = key
        ? await cur.host.runAsAccount(key, () => hooks.auth.checkin(() => authStore.getAuth(key)))
        : await hooks.auth.checkin(cur.host.getAuth);
    } catch (err) {
      result = { outcome: 'failed', message: redactLogText(err?.message || String(err)) };
    }
    if (looksAuthExpired(result)) setAuthExpired(true, key);
    else if (result && (result.outcome === 'claimed' || result.outcome === 'done')) setAuthExpired(false, key);
    return result;
  }

  // ---- 上游升级 -----------------------------------------------------------------

  async function upstreamCheck() {
    const res = await upstream.checkLatest();
    latestInfo = res;
    return res;
  }

  /**
   * 重载失败后的恢复链：先切回 `previous`；若连切回也失败（例如旧快照本身坏了），
   * 把激活指针强制复位到 vendor 内置版再加载——绝不让 upstream-active.json 停在坏快照上。
   */
  async function recoverUpstream(previous, failure) {
    const revertTo = previous?.source === 'snapshot' ? previous.version : 'vendor';
    try {
      await upstream.activate(revertTo);
      // fallback:false —— 回退目标本身加载失败也要冒泡，才能走到下面的 forced-vendor 分支
      await reloadHost({ fallback: false });
      return { recoveredTo: revertTo };
    } catch (revertErr) {
      log.warn(
        `[mir-workbuddy] revert to ${revertTo} after failed reload also failed (${redactLogText(revertErr?.message || revertErr)}); forcing bundled upstream`
      );
    }
    upstream.resetToVendor();
    try {
      await reloadHost({ fallback: false });
      return { recoveredTo: 'vendor', forced: true };
    } catch (vendorErr) {
      log.error(`[mir-workbuddy] bundled upstream failed to load after ${redactLogText(failure)}: ${redactLogText(vendorErr?.message || vendorErr)}`);
      return { recoveredTo: null };
    }
  }

  async function upstreamInstall(version) {
    const res = await upstream.install(version);
    try {
      await reloadHost({ fallback: false });
    } catch (err) {
      const recovery = await recoverUpstream(res.previous, err?.message || String(err));
      const where = recovery.recoveredTo || 'previous';
      throw new Error(`installed ${res.version} but activating it failed (kept ${where}): ${err?.message || err}`);
    }
    latestInfo = null;
    await pushChanged();
    return res;
  }

  async function upstreamActivate(version) {
    const res = await upstream.activate(version);
    try {
      await reloadHost({ fallback: false });
    } catch (err) {
      const recovery = await recoverUpstream(res.previous, err?.message || String(err));
      const where = recovery.recoveredTo || 'previous';
      throw new Error(`activating ${res.version} failed (kept ${where}): ${err?.message || err}`);
    }
    latestInfo = null;
    await pushChanged();
    return res;
  }

  function upstreamRemove(version) {
    return upstream.removeSnapshot(version);
  }

  // ---- 网关 ---------------------------------------------------------------------

  function readGatewayFile() {
    const raw = readJson(join(dataDir, GATEWAY_FILE));
    const port = Number.isInteger(raw?.port) && raw.port > 0 && raw.port < 65536 ? raw.port : 0;
    const apiKey = isValidGatewayKey(raw?.apiKey) ? raw.apiKey : '';
    return { port, apiKey };
  }

  function writeGatewayFile(info) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = join(dataDir, GATEWAY_FILE);
    const tmp = `${file}.tmp-${process.pid}`;
    // 文件里是本地访问令牌：和其他凭据一样收紧到 0600（不靠 dataDir 0700 兜底）
    writeFileSync(tmp, `${JSON.stringify({ ...info, updatedAt: new Date().toISOString() }, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    });
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {
      // 某些文件系统不允许 chmod，忽略
    }
  }

  async function startGateway() {
    const saved = readGatewayFile();
    const apiKey = saved.apiKey || generateGatewayKey();
    gateway = createGateway({
      // 网关语义：永远用「当前账号」（多账号时由用户在面板里切换）
      getHost: () => (current ? { hooks: current.host.hooks, getAuth: current.host.getAuth, siteId: current.host.siteId } : null),
      listModels: (opts) => listModels(opts),
      logger: log,
      apiKey,
      onUsage: (entry) => {
        try {
          usageStats.record({
            model: entry.model,
            accountKey: authStore.currentAccountId() || '',
            usage: entry.usage,
            at: Date.now()
          });
        } catch (err) {
          log.warn(`[mir-workbuddy] failed to record token usage: ${redactLogText(err?.message || err)}`);
        }
      }
    });
    const started = await gateway.start(saved.port);
    gatewayInfo = { port: started.port, apiKey };
    if (started.port !== saved.port || saved.apiKey !== apiKey) {
      writeGatewayFile({ port: started.port, apiKey });
      log.info(`[mir-workbuddy] gateway port ${started.port}${saved.port && !started.reused ? ` (previous ${saved.port} was busy)` : ''}`);
    }
    return gatewayInfo;
  }

  async function stopGateway() {
    try {
      await gateway?.stop();
    } catch {
      // ignore
    }
    gateway = null;
  }

  function getGatewayInfo() {
    const info = gateway?.getInfo?.() || { running: false, port: gatewayInfo.port, apiBase: '', apiKey: gatewayInfo.apiKey };
    return {
      running: Boolean(info.running),
      port: info.port || 0,
      apiBase: info.apiBase || (gatewayInfo.port ? `http://127.0.0.1:${gatewayInfo.port}/v1` : ''),
      apiKey: gatewayInfo.apiKey
    };
  }

  // ---- token 统计 ---------------------------------------------------------------

  /**
   * token 统计（两块来源，**绝不相加**）：
   *   - gateway：本插件网关自记（含按账号归因，`<dataDir>/usage-stats.json`）
   *   - ledger ：MIR 用量账本只读对照（`<userData>/acp-usage-ledger.json`，已排除 error 记录）
   */
  function getTokenStats() {
    let gatewayStats;
    try {
      gatewayStats = usageStats.summary();
    } catch (err) {
      log.warn(`[mir-workbuddy] token stats summary failed: ${redactLogText(err?.message || err)}`);
      gatewayStats = { updatedAt: null, days: [], totals: { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, byModel: [], byAccount: [] };
    }
    let ledger;
    try {
      ledger = readMirLedgerSummary(ctx?.paths?.userData || '');
    } catch (err) {
      log.warn(`[mir-workbuddy] MIR usage ledger read failed: ${redactLogText(err?.message || err)}`);
      ledger = { available: false, file: 'acp-usage-ledger.json', matched: 0, excludedErrors: 0, totals: { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, byModel: [], bySource: [], days: [] };
    }
    return { gateway: gatewayStats, ledger };
  }

  // ---- 面板状态 -----------------------------------------------------------------

  async function getState() {
    const cur = current;
    const auth = authStore.getAuth();
    const currentAccountId = authStore.currentAccountId();
    const accounts = listAccountsState();
    let listed = { models: [], unsupported: [], live: false, liveError: null };
    if (cur) {
      try {
        listed = await listModels({ live: true });
      } catch (err) {
        listed = { models: cur.staticModels, unsupported: cur.staticUnsupported, live: false, liveError: String(err?.message || err) };
      }
    }
    const selected = selectedModelIds(listed.models);
    const injectedRaw = kv.get('injected');
    const injected =
      injectedRaw && typeof injectedRaw === 'object' && Array.isArray(injectedRaw.modelIds)
        ? { apiBase: String(injectedRaw.apiBase || ''), modelIds: injectedRaw.modelIds, updatedAt: injectedRaw.updatedAt || null }
        : null;

    return {
      site: SITE_ID,
      signedIn: Boolean(auth),
      authExpired: isAuthExpired(currentAccountId),
      auth: describeAuth(auth),
      accounts,
      currentAccountId,
      orphanUsage: orphanUsageSnapshots(accounts.map((a) => a.id)),
      tokenStats: getTokenStats(),
      login: { ...login },
      methods: cur ? listMethods() : [],
      options,
      optionDefs: cur
        ? (cur.host.hooks.auth.options || []).map((o) => ({
            key: String(o.key),
            label: String(o.label || o.key),
            description: String(o.description || ''),
            // 上游自带的 zh 文案（o.labels.zh / o.descriptions.zh）：上游对象字段值不动，
            // 这里只多带两个中文字段给渲染层按语言取用
            labelZh: String(o.labels?.zh || o.label || o.key),
            descriptionZh: String(o.descriptions?.zh || o.description || ''),
            default: o.default === true
          }))
        : [],
      models: listed.models,
      unsupportedModels: listed.unsupported,
      live: Boolean(listed.live),
      liveError: listed.liveError || null,
      selected,
      gateway: getGatewayInfo(),
      injected,
      upstream: upstream.summary(),
      latest: latestInfo,
      error: cur ? null : 'upstream not loaded'
    };
  }

  function recordInjected(payload) {
    const apiBase = String(payload?.apiBase || '');
    const modelIds = Array.isArray(payload?.modelIds) ? payload.modelIds.filter((v) => typeof v === 'string') : [];
    kv.set('injected', { apiBase, modelIds, updatedAt: new Date().toISOString() });
    return { apiBase, modelIds };
  }

  // ---- 生命周期 -----------------------------------------------------------------

  async function init() {
    mkdirSync(dataDir, { recursive: true });
    authStore.load();
    log.info(
      `[mir-workbuddy] auth: ${authLogLine(authStore.getAuth())} accounts=${authStore.listAccounts().length}`
    );
    await reloadHost();
    await startGateway();
    // 预先读一次实时模型表（失败不影响启动）
    listModels({ live: true })
      .then((info) => {
        if (info.liveError) log.warn(`[mir-workbuddy] initial model list (live) failed: ${info.liveError}`);
      })
      .catch(() => {});
    return { dataDir, port: gatewayInfo.port };
  }

  async function dispose() {
    disposed = true;
    try {
      loginAbort?.abort();
    } catch {
      // ignore
    }
    await stopGateway();
  }

  return {
    init,
    dispose,
    authStore,
    upstream,
    getState,
    listModels,
    selectedModelIds,
    setSelectedModelIds,
    listMethods,
    startLogin,
    cancelLogin,
    reopenLogin,
    loginApiKey,
    logout,
    listAccountsState,
    selectAccount,
    removeAccount,
    renameAccount,
    getUsage,
    getTokenStats,
    checkin,
    setOption,
    upstreamCheck,
    upstreamInstall,
    upstreamActivate,
    upstreamRemove,
    recordInjected,
    getGatewayInfo,
    pushChanged,
    pushLogin,
    reloadHost,
    getCurrent: () => current
  };
}
