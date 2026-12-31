/**
 * MIR Harness 配置（~/.mir-harness/config.json）的「一键接入」合并逻辑（纯函数）。
 *
 * 渲染层调 `window.electronAPI.acpGetHarnessConfig()` 拿到当前配置，用这里的 merge
 * 函数**合并**（不覆盖用户其他 provider / 模型），再 `acpSetHarnessConfig()` 写回；
 * MIR 会走自己的 normalize + 会话热刷（无需重启）。
 *
 * 注入的模型条目用两重标记识别：
 *   1. 模型 id 统一加 `workbuddy/` 前缀（避免与用户已有的 `deepseek-v4.1-flash` 等同名 id 撞车，
 *      MIR 的 normalizeModels 按 id 去重且保留先出现的那个）；
 *   2. `apiKey` 以网关固定标记 `mir-workbuddy-gateway` 开头（端口漂移后据此找回并改写）。
 */

/** 网关 apiKey 的固定标记前缀（后面跟一段随机串，见 gateway.js）。 */
export const GATEWAY_KEY_PREFIX = 'mir-workbuddy-gateway';

/** 注入进 Harness 配置的模型 id 前缀。 */
export const HARNESS_MODEL_PREFIX = 'workbuddy/';

export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 32_000;

export function harnessModelId(modelId) {
  const id = String(modelId ?? '').trim();
  if (!id) return '';
  return id.startsWith(HARNESS_MODEL_PREFIX) ? id : `${HARNESS_MODEL_PREFIX}${id}`;
}

/** 把 `workbuddy/xxx` 还原成上游模型 id；不是我们注入的返回 null。 */
export function stripHarnessModelId(id) {
  const raw = String(id ?? '').trim();
  if (!raw.startsWith(HARNESS_MODEL_PREFIX)) return null;
  const rest = raw.slice(HARNESS_MODEL_PREFIX.length).trim();
  return rest || null;
}

export function isGatewayKey(key) {
  return typeof key === 'string' && key.startsWith(GATEWAY_KEY_PREFIX);
}

/** 是不是本插件注入的模型条目（按 id 前缀或 apiKey 标记判定）。 */
export function isWorkbuddyHarnessModel(model) {
  if (!model || typeof model !== 'object') return false;
  const id = String(model.id ?? '');
  if (id.startsWith(HARNESS_MODEL_PREFIX)) return true;
  return isGatewayKey(model.apiKey);
}

/**
 * 把上游模型列表转成 MIR Harness 的 `HarnessModelConfig[]`。
 * @param {Array<{id:string,name?:string,contextWindow?:number,maxTokens?:number}>} models
 */
export function buildHarnessModels(models, { apiBase, apiKey } = {}) {
  const out = [];
  const seen = new Set();
  for (const model of Array.isArray(models) ? models : []) {
    const rawId = String(model?.id ?? '').trim();
    if (!rawId) continue;
    const id = harnessModelId(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: `WorkBuddy · ${model?.name || rawId}`,
      apiBase,
      apiKey,
      reasoningEffort: 'high',
      supportsImages: model?.supportsImages === false ? false : true,
      contextWindow: Number(model?.contextWindow) > 0 ? Math.round(Number(model.contextWindow)) : DEFAULT_CONTEXT_WINDOW,
      maxTokens: Number(model?.maxTokens) > 0 ? Math.round(Number(model.maxTokens)) : DEFAULT_MAX_TOKENS
    });
  }
  return out;
}

/**
 * 合并：保留用户其他模型，替换掉本插件上一次注入的条目。
 *
 * @param {object} config  当前 Harness 配置（HarnessConfig）
 * @param {{ apiBase:string, apiKey:string, models:Array, defaultModelId?:string|null }} options
 * @returns {{ config:object, added:string[], removed:string[], model:string }}
 */
export function mergeHarnessConfig(config, { apiBase, apiKey, models, defaultModelId = null } = {}) {
  const base = config && typeof config === 'object' ? config : {};
  const existing = Array.isArray(base.models) ? base.models : [];
  const removed = [];
  const kept = [];
  for (const model of existing) {
    if (isWorkbuddyHarnessModel(model)) {
      removed.push(String(model?.id ?? ''));
    } else if (model && typeof model === 'object') {
      kept.push(model);
    }
  }
  const injected = buildHarnessModels(models, { apiBase, apiKey });
  // 极端情况：用户自己就有一个 `workbuddy/xxx` 的模型（不是我们注入的），别把它的 id 抢掉
  const keptIds = new Set(kept.map((m) => String(m.id ?? '')));
  const ours = injected.filter((m) => !keptIds.has(m.id));
  const nextModels = [...kept, ...ours];

  let model = typeof base.model === 'string' ? base.model : '';
  const injectedIds = new Set(ours.map((m) => m.id));
  const hadOurs = removed.includes(model) || model.startsWith(HARNESS_MODEL_PREFIX);
  if (defaultModelId && injectedIds.has(harnessModelId(defaultModelId))) {
    model = harnessModelId(defaultModelId);
  } else if (!model || (hadOurs && !injectedIds.has(model))) {
    // 原默认模型就是我们注入的，但这次没选它 → 回落到第一个可用模型
    model = ours[0]?.id || kept[0]?.id || model;
  }
  if (model && !nextModels.some((m) => String(m?.id ?? '') === model) && nextModels.length > 0) {
    // MIR 的 normalize 会把不在列表里的 model 插回去；这里主动对齐，避免 UI 显示一个不存在的模型
    model = typeof nextModels[0]?.id === 'string' ? nextModels[0].id : model;
  }

  return {
    config: { ...base, model, models: nextModels },
    added: ours.map((m) => m.id),
    removed,
    model
  };
}

/** 卸载/禁用插件时，把我们注入的模型条目摘掉（其他模型原样保留）。 */
export function removeHarnessModels(config) {
  return mergeHarnessConfig(config, { apiBase: '', apiKey: '', models: [] });
}
