/**
 * MIR Harness 配置（~/.mir-harness/config.json）的「一键接入」合并逻辑（纯函数）。
 *
 * 渲染层调 `window.electronAPI.acpGetHarnessConfig()` 拿到当前配置，用这里的 merge
 * 函数**合并**（不覆盖用户其他 provider / 模型），再 `acpSetHarnessConfig()` 写回；
 * MIR 会走自己的 normalize + 会话热刷（无需重启）。
 *
 * 注入的模型条目用两重标记识别：
 *   1. **主判据**：`apiKey` 以网关固定标记 `mir-workbuddy-gateway` 开头
 *      （我们自己写进去的每一条都带它；端口漂移 / 取消接入都据此找回，绝不会误伤用户自建模型）；
 *   2. **辅判据**：id 以 `workbuddy/` 开头 **且** 没有自己的 apiKey 且 apiBase 指向本机回环网关
 *      （覆盖「用户手工删掉 apiKey」「旧版本遗留」这类只剩 id 前缀的情形）。
 *      仅凭 `workbuddy/` 前缀**不**认领 —— 用户完全可以自建一个 `workbuddy/my-model`。
 *
 * 模型 id 加 `workbuddy/` 前缀是为了避免与用户已有的 `deepseek-v4.1-flash` 等同名 id 撞车
 * （MIR 的 normalizeModels 按 id 去重且保留先出现的那个）；网关侧会把前缀归一化回来
 * （见 gateway.js `normalizeRequestedModelId`）。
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

/** apiBase 是否指向本机回环上的网关（`http://127.0.0.1:<port>/v1`）。 */
export function isLocalGatewayBase(apiBase) {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/?$/.test(String(apiBase ?? '').trim());
}

/**
 * 是不是本插件注入的模型条目。
 * 主判据 = apiKey 带网关标记；辅判据 = `workbuddy/` 前缀 + 无自有 apiKey + apiBase 指向本机网关。
 * 用户自建的 `workbuddy/xxx`（无网关 apiKey、不带本机网关 apiBase）**不会**被认领。
 */
export function isWorkbuddyHarnessModel(model) {
  if (!model || typeof model !== 'object') return false;
  if (isGatewayKey(model.apiKey)) return true;
  const id = String(model.id ?? '');
  if (!id.startsWith(HARNESS_MODEL_PREFIX)) return false;
  const hasOwnKey = typeof model.apiKey === 'string' && model.apiKey.trim() !== '';
  if (hasOwnKey) return false;
  return isLocalGatewayBase(model.apiBase);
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
  // 只有「被我们替换掉的条目」才算我们的默认模型；用户自建的 `workbuddy/xxx` 不能因前缀被改写
  const hadOurs = removed.includes(model);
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
