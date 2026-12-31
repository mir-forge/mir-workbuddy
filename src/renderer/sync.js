/**
 * 启动 / 端口漂移时自动对齐 Harness 配置：
 *   - 之前接入过（`state.injected.modelIds` 非空）、但 Harness 配置里已经没有 `workbuddy/*` 条目
 *     → 重新写回（插件被重新启用 / MIR 重装插件时自动恢复）；
 *   - 网关端口变了（旧 apiBase ≠ 新 `state.gateway.apiBase`）→ 自动改写指向我们网关的条目。
 * 失败只 warn，不打断插件激活。
 */

import { invoke } from './api.js';
import { applyHarnessModels, isWorkbuddyHarnessModel, readHarnessConfig, unwireHarnessModels } from './harness.js';

export async function ensureHarnessWiring(state) {
  const st = state || (await invoke('workbuddy:state'));
  const injected = st?.injected;
  const gw = st?.gateway;
  if (!injected || !Array.isArray(injected.modelIds) || injected.modelIds.length === 0) return null;
  if (!gw?.apiBase || !gw?.apiKey) return null;

  let cfg;
  try {
    cfg = await readHarnessConfig();
  } catch {
    return null; // 老版本 MIR 没有暴露这个 IPC → 静默跳过
  }
  if (!cfg) return null;

  const hasOurs = (cfg.models || []).some(isWorkbuddyHarnessModel);
  const portDrifted = Boolean(injected.apiBase) && injected.apiBase !== gw.apiBase;
  if (hasOurs && !portDrifted) return null;

  const wanted = new Set(injected.modelIds);
  let models = (st.models || []).filter((m) => wanted.has(m.id));
  if (!models.length) models = injected.modelIds.map((id) => ({ id }));
  const res = await applyHarnessModels({ apiBase: gw.apiBase, apiKey: gw.apiKey, models });
  await invoke('workbuddy:injected:record', { apiBase: gw.apiBase, modelIds: models.map((m) => m.id) });
  return res;
}

/**
 * 插件停用 / 卸载时的尽力清理：把我们注入的模型条目摘掉。
 * 注意不清 `injected` 记录 —— 那样插件重新启用时就不会自动恢复了（用户显式点「取消接入」才清）。
 */
export async function removeHarnessWiring() {
  try {
    const cfg = await readHarnessConfig();
    if (!cfg) return null;
    if (!(cfg.models || []).some(isWorkbuddyHarnessModel)) return null;
    return await unwireHarnessModels();
  } catch {
    return null;
  }
}
