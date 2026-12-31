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
