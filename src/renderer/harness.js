/**
 * 「一键接入 MIR Harness」：读写 `~/.mir-harness/config.json`。
 *
 * 走 MIR 自己暴露给渲染层的 IPC（preload 的 `window.electronAPI.acpGetHarnessConfig` /
 * `acpSetHarnessConfig`），因此保存时会走 MIR 的 `normalizeHarnessConfig` 并触发热刷
 * （`refreshHarnessSessionConfig`），已开的会话不需要重启。
 *
 * 合并逻辑在 `src/shared/harnessMerge.js`（纯函数，有测试）：
 *   - 只替换本插件注入的条目（id 前缀 `workbuddy/` 或 apiKey 带固定标记），用户其他模型原样保留；
 *   - 每个注入模型带 per-model `apiBase`（指向本地网关）与 `apiKey`（本地网关令牌）。
 */

import {
  GATEWAY_KEY_PREFIX,
  HARNESS_MODEL_PREFIX,
  harnessModelId,
  isGatewayKey,
  isWorkbuddyHarnessModel,
  mergeHarnessConfig,
  removeHarnessModels,
  stripHarnessModelId
} from '../shared/harnessMerge.js';

export { GATEWAY_KEY_PREFIX, HARNESS_MODEL_PREFIX, harnessModelId, isGatewayKey, isWorkbuddyHarnessModel, stripHarnessModelId };

function electronApi() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null;
  if (!api || typeof api.acpGetHarnessConfig !== 'function' || typeof api.acpSetHarnessConfig !== 'function') {
    throw new Error('this MIR build does not expose acpGetHarnessConfig / acpSetHarnessConfig');
  }
  return api;
}

export async function readHarnessConfig() {
  const api = electronApi();
  const snapshot = await api.acpGetHarnessConfig();
  return snapshot?.config || null;
}

/**
 * 把选中的模型写进 Harness 配置。
 * @param {{ apiBase:string, apiKey:string, models:Array, defaultModelId?:string|null }} options
 */
export async function applyHarnessModels({ apiBase, apiKey, models, defaultModelId = null }) {
  if (!apiBase || !apiKey) throw new Error('gateway apiBase / apiKey is required');
  const current = await readHarnessConfig();
  const merged = mergeHarnessConfig(current, { apiBase, apiKey, models, defaultModelId });
  const saved = await electronApi().acpSetHarnessConfig(merged.config);
  return {
    config: saved?.config || merged.config,
    added: merged.added,
    removed: merged.removed,
    model: merged.model
  };
}

/** 移除本插件注入的模型（其他模型原样保留）。 */
export async function unwireHarnessModels() {
  const current = await readHarnessConfig();
  const merged = removeHarnessModels(current);
  const saved = await electronApi().acpSetHarnessConfig(merged.config);
  return { config: saved?.config || merged.config, removed: merged.removed, model: merged.model };
}

/** 当前 Harness 配置里已接入的 workbuddy 模型 id（去掉前缀）。 */
export function wiredModelIds(config) {
  const ids = [];
  for (const model of Array.isArray(config?.models) ? config.models : []) {
    if (!isWorkbuddyHarnessModel(model)) continue;
    const raw = stripHarnessModelId(model.id) || String(model.id || '');
    if (raw) ids.push(raw);
  }
  return ids;
}
