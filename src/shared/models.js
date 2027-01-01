/**
 * 模型表归一化与过滤（纯函数，离线可测）。
 *
 * 上游 `config()` 钩子写出的 provider 形如：
 *   { name, npm: '@ai-sdk/openai-compatible', api: 'https://copilot.tencent.com/v2',
 *     models: { [id]: { name, limit:{context,output}, reasoning?, variants?, provider?:{npm,api} } } }
 * 其中 Claude 系模型带 `provider: { npm: '@ai-sdk/anthropic', api: '<endpoint>/v1' }`
 * —— 它们只在 WorkBuddy 的 `/v1/messages`（Anthropic Messages 协议）上服务，而 MIR
 * Harness 只会发 OpenAI 兼容的 `/chat/completions`，因此这类模型必须被排除并打上
 * 「暂不支持」标记。
 *
 * `provider.models(provider, { auth })` 返回的实时模型表则是
 *   { [id]: { id, name, api: { url, npm }, limit, capabilities, free, rate, ... } }
 * 两种形状都归一化成同一种 `WorkBuddyModel`。
 */

export const OPENAI_NPM = '@ai-sdk/openai-compatible';
export const ANTHROPIC_NPM = '@ai-sdk/anthropic';

/** 语音类模型（TTS / 转写）不是 chat 模型，不能进 MIR Harness 的模型表。 */
const SPEECH_MODEL_IDS = new Set(['workbuddy-tts', 'workbuddy-transcribe', 'workbuddy-asr']);

export const UNSUPPORTED_REASON = {
  claude: 'claude',
  speech: 'speech',
  other: 'other'
};

export function isSpeechModel(id, entry) {
  const key = String(id ?? '').toLowerCase();
  if (SPEECH_MODEL_IDS.has(key)) return true;
  const name = String(entry?.name ?? '').toLowerCase();
  return /\btts\b|speech recognition|语音合成|语音识别/.test(name);
}

/** 该模型是不是走 Anthropic Messages（非 OpenAI 兼容）。 */
export function isAnthropicModel(id, apiUrl, npm) {
  if (npm === ANTHROPIC_NPM) return true;
  if (/\/v1\/?$/.test(String(apiUrl ?? ''))) return true;
  return /^claude-/i.test(String(id ?? ''));
}

/** api.url 以 /v2 结尾 = WorkBuddy 的 OpenAI 兼容 chat 端点。 */
export function isOpenAiCompatibleUrl(apiUrl) {
  return /\/v2\/?$/.test(String(apiUrl ?? ''));
}

function asString(v) {
  return typeof v === 'string' ? v : '';
}

function asPositiveInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * 归一化单个模型条目（兼容 config 钩子的模型形状与 provider.models 的实时形状）。
 * @returns {{ id:string, name:string, apiUrl:string, npm:string, contextWindow:number,
 *             maxTokens:number, reasoning:boolean, supportsImages:boolean,
 *             free:boolean|null, rate:number|null, compatible:boolean, reason:string|null }}
 */
export function normalizeModel(id, entry, fallback = {}) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const api = e.api && typeof e.api === 'object' ? e.api : null;
  const prov = e.provider && typeof e.provider === 'object' ? e.provider : null;
  const apiUrl = asString(api?.url) || asString(prov?.api) || asString(fallback.apiUrl);
  const npm = asString(api?.npm) || asString(prov?.npm) || asString(fallback.npm);

  const speech = isSpeechModel(id, e);
  const anthropic = isAnthropicModel(id, apiUrl, npm);
  let compatible = false;
  let reason = null;
  if (speech) {
    reason = UNSUPPORTED_REASON.speech;
  } else if (anthropic) {
    reason = UNSUPPORTED_REASON.claude;
  } else if (!isOpenAiCompatibleUrl(apiUrl)) {
    reason = UNSUPPORTED_REASON.other;
  } else {
    compatible = true;
  }

  const cap = e.capabilities && typeof e.capabilities === 'object' ? e.capabilities : null;
  const limit = e.limit && typeof e.limit === 'object' ? e.limit : null;
  const free = typeof e.free === 'boolean' ? e.free : null;
  const rate = typeof e.rate === 'number' && Number.isFinite(e.rate) ? e.rate : null;

  return {
    id: String(id),
    name: asString(e.name) || String(id),
    apiUrl,
    npm,
    contextWindow: asPositiveInt(limit?.context) || asPositiveInt(fallback.contextWindow) || 0,
    maxTokens: asPositiveInt(limit?.output) || asPositiveInt(fallback.maxTokens) || 0,
    reasoning: Boolean(e.reasoning) || Boolean(cap?.reasoning) || Boolean(e.variants && Object.keys(e.variants).length),
    supportsImages:
      typeof cap?.attachment === 'boolean'
        ? cap.attachment
        : e.attachment === false
          ? false
          : typeof cap?.input?.image === 'boolean'
            ? cap.input.image
            : e.attachment !== false,
    free,
    rate,
    compatible,
    reason
  };
}

/**
 * 归一化整张模型表（id → entry），拆成「可用」与「暂不支持」两组。
 * @returns {{ models: object[], unsupported: object[] }}
 */
export function normalizeModelTable(table, fallback = {}) {
  const models = [];
  const unsupported = [];
  const entries = table && typeof table === 'object' ? Object.entries(table) : [];
  for (const [id, entry] of entries) {
    const item = normalizeModel(id, entry, fallback);
    if (item.compatible) models.push(item);
    else unsupported.push(item);
  }
  const byName = (a, b) => a.id.localeCompare(b.id);
  models.sort(byName);
  unsupported.sort(byName);
  return { models, unsupported };
}

/** 从 config 钩子写出的 provider 对象里读出两种表。 */
export function modelsFromProviderConfig(provider) {
  return normalizeModelTable(provider?.models, {
    apiUrl: asString(provider?.api),
    npm: asString(provider?.npm) || OPENAI_NPM
  });
}

export function isUnsupportedReason(item, reason) {
  return Boolean(item) && item.compatible !== true && item.reason === reason;
}

/**
 * 把可用模型拆成「免费」「收费」两组（纯函数，稳定顺序）。
 *
 * - 只要列表里至少有一个条目的 `free` 是布尔值（实时表），就分组：
 *   `free === true` → 免费组，其余（含 `free === false` / `null`）→ 收费组；
 * - `free` 全是 `null`（未登录 / 实时表读取失败，只能走内置静态表）时不分组：
 *   `grouped: false`，调用方改渲染单个「模型」列表 + 提示，不误导用户。
 *
 * @returns {{ grouped:boolean, free:object[], paid:object[], models:object[] }}
 */
export function groupModelsByFree(models) {
  const list = Array.isArray(models) ? models : [];
  const hasFreeInfo = list.some((m) => m && typeof m.free === 'boolean');
  if (!hasFreeInfo) return { grouped: false, free: [], paid: [], models: list };
  const free = [];
  const paid = [];
  for (const m of list) {
    if (m?.free === true) free.push(m);
    else paid.push(m);
  }
  return { grouped: true, free, paid, models: list };
}
