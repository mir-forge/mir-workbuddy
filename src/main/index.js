/**
 * mir-workbuddy main-process plugin entry.
 *
 * 在 Electron 主进程里：
 *   - 加载 vendored 的上游 `@magpie-community/opencode-workbuddy-auth`（或激活的快照版本）；
 *   - 用宿主垫片（shim.js）把上游实例化成 hooks；
 *   - 在 127.0.0.1 起 OpenAI 兼容网关（gateway.js），把 WorkBuddy 模型喂给 MIR Harness；
 *   - 通过 IPC 给侧栏面板提供登录 / 多账号 / 模型 / 额度 / token 统计 / 签到 / 上游升级这些能力。
 *
 * 渲染层「一键接入 MIR」直接调 `window.electronAPI.acpGetHarnessConfig()` /
 * `acpSetHarnessConfig()` 把模型合并进 Harness 配置（见 src/shared/harnessMerge.js）。
 */

import { resolveWorkbuddyDataDir } from '../shared/paths.js';
import { createController } from './controller.js';

let active = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

/**
 * 注册表 / 上游下载走的 fetch：优先用 Electron 的 session fetch（会跟随 MIR 的代理设置），
 * 拿不到时退回 Node 的全局 fetch。
 */
function createPluginFetch(ctx) {
  try {
    const electron = ctx.require('electron');
    const ses = electron?.session?.defaultSession || electron?.session?.fromPartition?.('persist:browser', { cache: true });
    if (ses && typeof ses.fetch === 'function') {
      return (url, init) => ses.fetch(url, init);
    }
  } catch (err) {
    ctx.logger?.warn?.(`[mir-workbuddy] session fetch unavailable: ${err?.message || err}`);
  }
  if (typeof globalThis.fetch === 'function') return (url, init) => globalThis.fetch(url, init);
  return null;
}

export async function activate(ctx) {
  const dataDir = resolveWorkbuddyDataDir({
    env: process.env,
    userData: ctx?.paths?.userData || '',
    home: ctx?.paths?.home
  });
  const pluginDir = ctx?.paths?.pluginDir || '';
  if (!pluginDir) throw new Error('mir-workbuddy: ctx.paths.pluginDir is missing (cannot locate vendor/upstream)');

  const controller = createController({
    ctx,
    dataDir,
    pluginDir,
    fetchImpl: createPluginFetch(ctx),
    logger: ctx.logger
  });
  active = { controller, ctx, dataDir };

  // ---- IPC ---------------------------------------------------------------------
  const exposeState = async () => {
    const state = await controller.getState();
    return state;
  };

  ctx.ipc.registerHandler(
    'workbuddy:state',
    wrap(async () => exposeState())
  );

  ctx.ipc.registerHandler(
    'workbuddy:login:start',
    wrap(async (params = {}) => {
      const index = Number.isInteger(params?.index) ? params.index : Number(params?.index);
      if (!Number.isInteger(index) || index < 0) throw new Error('login method index is required');
      const inputs = params?.inputs && typeof params.inputs === 'object' ? params.inputs : undefined;
      const accountKey = typeof params?.accountKey === 'string' && params.accountKey ? params.accountKey : undefined;
      return controller.startLogin({ index, inputs, accountKey });
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:login:cancel',
    wrap(async () => controller.cancelLogin())
  );

  ctx.ipc.registerHandler(
    'workbuddy:login:reopen',
    wrap(async () => controller.reopenLogin())
  );

  ctx.ipc.registerHandler(
    'workbuddy:login:api',
    wrap(async (params = {}) => {
      const res = controller.loginApiKey(params?.key, typeof params?.accountKey === 'string' && params.accountKey ? params.accountKey : undefined);
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:logout',
    wrap(async (params = {}) => {
      const res = controller.logout(typeof params?.accountKey === 'string' && params.accountKey ? params.accountKey : undefined);
      await controller.pushChanged();
      return res;
    })
  );

  // ---- 多账号 ------------------------------------------------------------------

  ctx.ipc.registerHandler(
    'workbuddy:accounts',
    wrap(async () => controller.listAccountsState())
  );

  ctx.ipc.registerHandler(
    'workbuddy:account:select',
    wrap(async (params = {}) => {
      const res = controller.selectAccount(String(params?.accountId || ''));
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:account:remove',
    wrap(async (params = {}) => {
      const res = controller.removeAccount(params?.accountId ? String(params.accountId) : undefined);
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:account:rename',
    wrap(async (params = {}) => {
      const res = controller.renameAccount(String(params?.accountId || ''), params?.label);
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:option:set',
    wrap(async (params = {}) => {
      controller.setOption(String(params?.key || ''), params?.value === true);
      await controller.pushChanged();
      return exposeState();
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:models:refresh',
    wrap(async () => {
      await controller.listModels({ live: true, force: true });
      return exposeState();
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:select:set',
    wrap(async (params = {}) => {
      controller.setSelectedModelIds(params?.ids);
      await controller.pushChanged();
      return exposeState();
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:usage',
    wrap(async (params = {}) => {
      const res = await controller.getUsage(params?.accountId ? String(params.accountId) : undefined);
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:checkin',
    wrap(async (params = {}) => controller.checkin(params?.accountId ? String(params.accountId) : undefined))
  );

  ctx.ipc.registerHandler(
    'workbuddy:stats',
    wrap(async () => controller.getTokenStats())
  );

  ctx.ipc.registerHandler(
    'workbuddy:upstream:check',
    wrap(async () => {
      const res = await controller.upstreamCheck();
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:upstream:install',
    wrap(async (params = {}) => {
      const res = await controller.upstreamInstall(params?.version ? String(params.version) : undefined);
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:upstream:activate',
    wrap(async (params = {}) => {
      const version = params?.vendor ? 'vendor' : String(params?.version || '');
      if (!version) throw new Error('version is required');
      const res = await controller.upstreamActivate(version);
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:upstream:remove',
    wrap(async (params = {}) => {
      const version = String(params?.version || '');
      if (!version) throw new Error('version is required');
      const res = controller.upstreamRemove(version);
      await controller.pushChanged();
      return res;
    })
  );

  ctx.ipc.registerHandler(
    'workbuddy:injected:record',
    wrap(async (params = {}) => {
      const res = controller.recordInjected(params);
      await controller.pushChanged();
      return res;
    })
  );

  // ---- 启动 --------------------------------------------------------------------
  const info = await controller.init();

  ctx.onDispose?.(async () => {
    try {
      await controller.dispose();
    } catch (err) {
      ctx.logger?.warn?.(`[mir-workbuddy] dispose failed: ${err?.message || err}`);
    }
    active = null;
  });

  ctx.logger?.info?.(`[mir-workbuddy] activated (dataDir=${dataDir}, gateway=127.0.0.1:${info.port})`);
  return { dataDir, port: info.port };
}

export async function deactivate() {
  try {
    await active?.controller?.dispose();
  } catch {
    // ignore
  }
  active = null;
}

export function getActiveController() {
  return active?.controller || null;
}
