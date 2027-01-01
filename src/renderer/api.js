/**
 * 渲染层与主进程的桥：插件自己的 IPC（`ctx.ipc.invoke` → `pluginInvoke`）与
 * MIR 的 Harness 配置 IPC（`window.electronAPI.acpGetHarnessConfig / acpSetHarnessConfig`）。
 */

let _ctx = null;

export function setPluginContext(ctx) {
  _ctx = ctx;
}

export function getPluginContext() {
  return _ctx;
}

export async function invoke(channel, ...args) {
  if (!_ctx) throw new Error('mir-workbuddy plugin context not initialized');
  const res = await _ctx.ipc.invoke(channel, ...args);
  if (res && typeof res === 'object' && 'ok' in res) {
    if (!res.ok) throw new Error(res.error || 'operation failed');
    return res.data;
  }
  return res;
}

export function notify(text, type = 'info') {
  try {
    _ctx?.notify?.(text, type);
  } catch {
    // ignore
  }
}

/** 订阅主进程推送；返回取消订阅函数。 */
export function onEvent(channel, handler) {
  try {
    const off = _ctx?.ipc?.on?.(channel, handler);
    return typeof off === 'function' ? off : () => {};
  } catch {
    return () => {};
  }
}

export function onChanged(handler) {
  return onEvent('workbuddy:changed', handler);
}

export function onLogin(handler) {
  return onEvent('workbuddy:login', handler);
}

// ---- 多账号 / 额度 / token 统计的薄封装（都走插件自己的 IPC） ---------------------

export function listAccounts() {
  return invoke('workbuddy:accounts');
}

export function selectAccount(accountId) {
  return invoke('workbuddy:account:select', { accountId });
}

export function removeAccount(accountId) {
  return invoke('workbuddy:account:remove', accountId ? { accountId } : {});
}

export function renameAccount(accountId, label) {
  return invoke('workbuddy:account:rename', { accountId, label });
}

export function fetchUsage(accountId) {
  return invoke('workbuddy:usage', accountId ? { accountId } : {});
}

export function fetchTokenStats() {
  return invoke('workbuddy:stats');
}
