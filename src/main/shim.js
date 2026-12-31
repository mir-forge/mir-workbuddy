/**
 * 宿主垫片：把上游 `@magpie-community/opencode-workbuddy-auth`（vendored 的 index.mjs）
 * 当成一个普通插件实例化，提供它需要的最小 magpie / OpenCode 宿主面。
 *
 * 上游只解构 `{ client, magpie }`，用到的宿主触点（调研报告 §2.7 实测，v0.2.103/0.2.104）：
 *   client.auth.set({ path:{id}, body })   → 刷新后写回 auth
 *   client.auth.lock({ path:{id} }, fn)    → 按 provider 串行（我们按站点串行）
 *   client.app.log({ body:{...} })         → 可选日志（脱敏后写 logger）
 *   magpie.option(siteId, key)             → 读 4 个开关（free_only / hide_dsh / *_flash_estimate）
 *   magpie.proxy                           → 仅 AI 站 ASR WebSocket 用，忽略
 *   getAuth()                              → 宿主注入给 loader/usage/checkin/refresh 的取 auth 函数
 *   hooks.auth.methods[].authorize()       → 宿主驱动登录（见 controller.js）
 */

import { redactLogText } from './authStore.js';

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
export async function createWorkBuddyHost({ mod, siteId = 'workbuddy', authStore, getOptions, logger } = {}) {
  if (!authStore) throw new Error('createWorkBuddyHost requires an authStore');
  const factory = pickPluginFactory(mod, siteId);
  const log = {
    debug: logger?.debug?.bind(logger) ?? (() => {}),
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {})
  };

  // 按站点串行化续期（上游期待一个跨进程锁；单进程内用 promise 链足够）
  const chains = new Map();
  function withLock(id, fn) {
    const prev = chains.get(id) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    chains.set(
      id,
      prev.then(() => gate)
    );
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  const client = {
    auth: {
      async set(payload) {
        const body = payload?.body;
        if (!body || typeof body !== 'object') throw new Error('client.auth.set: missing body');
        authStore.setAuth(body);
        return true;
      },
      lock(args, fn) {
        const id = args?.path?.id || siteId;
        return withLock(id, () => fn(authStore.getAuth() ?? undefined));
      }
    },
    app: {
      async log(arg) {
        const body = arg?.body ?? {};
        const level = String(body.level || 'info');
        const message = redactLogText(body.message || '');
        if (!message) return;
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

  async function getAuth() {
    return authStore.getAuth() ?? undefined;
  }

  /** 跑一次 `config(config)` 钩子，拿到该站点的 provider 声明（含内置模型表）。 */
  async function readProviderConfig() {
    const cfg = { provider: {} };
    await hooks.config(cfg);
    const provider = cfg.provider?.[resolvedSiteId];
    if (!provider) throw new Error(`upstream config() produced no provider for "${resolvedSiteId}"`);
    return provider;
  }

  return { siteId: resolvedSiteId, hooks, getAuth, client, readProviderConfig };
}
