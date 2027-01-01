/**
 * 本地 OpenAI 兼容网关（只绑 127.0.0.1）。
 *
 *   GET  /v1/models             → 当前可用的 OpenAI 兼容模型（/v2 端点），Claude 系不在其中
 *   POST /v1/chat/completions   → 交给上游 `auth.loader(getAuth).fetch` 转发
 *                                 （签名 / 伪装 header / gzip / 401 续签 / 重试都在上游里做），
 *                                 `stream:true` 边收边写 SSE，非流式则聚合为 chat.completion
 *
 * 为什么需要它：MIR Harness 只会发 OpenAI 兼容 `POST {apiBase}/chat/completions`，
 * 而 WorkBuddy 的请求必须带官方客户端签名 header —— 只有上游 loader 会生成它们。
 *
 * 约定：
 *   - 上游返回非 2xx 时原样把状态码与消息回给调用方（绝不静默 200）；
 *   - 只服务本机回环地址（socket.remoteAddress 校验 + 监听 127.0.0.1）；
 *   - `apiKey` 同时是本地访问令牌，形如 `mir-workbuddy-gateway-<hex>`（下一节常量 = 固定标记）。
 */

import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { HARNESS_MODEL_PREFIX } from '../shared/harnessMerge.js';

/** 固定标记前缀：渲染层 / 卸载逻辑靠它识别「这是本插件注入的 Harness 模型条目」。 */
export const GATEWAY_KEY_PREFIX = 'mir-workbuddy-gateway';
export const GATEWAY_HOST = '127.0.0.1';

export function generateGatewayKey() {
  return `${GATEWAY_KEY_PREFIX}-${randomBytes(12).toString('hex')}`;
}

export function isValidGatewayKey(key) {
  return typeof key === 'string' && key.startsWith(`${GATEWAY_KEY_PREFIX}-`) && key.length > GATEWAY_KEY_PREFIX.length + 8;
}

/**
 * 归一化请求里的模型 id。
 *
 * MIR Harness 会把模型配置里的 `id` 原样放进 `body.model`，而我们注入 Harness 的 id 带
 * `workbuddy/` 前缀（避免与用户同名的 `deepseek-v4.1-flash` 等撞车，见 harnessMerge.js）。
 * 上游只认原始 id，所以网关在查表前把前缀剥掉；**原始 id 也继续支持**（直连网关的客户端、
 * 外部 ACP Agent 会用裸 id）。
 */
export function normalizeRequestedModelId(raw) {
  const id = String(raw ?? '').trim();
  if (id.startsWith(HARNESS_MODEL_PREFIX)) {
    const rest = id.slice(HARNESS_MODEL_PREFIX.length).trim();
    if (rest) return rest;
  }
  return id;
}

/** 本机地址判定（含 IPv6 回环与 IPv4-mapped）。 */
export function isLoopbackAddress(address) {
  if (!address) return false;
  const addr = String(address).trim();
  if (addr === '::1' || addr === '::ffff:127.0.0.1') return true;
  if (addr === 'localhost') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  res.end(body);
}

export function openAiError(res, status, message, { type = 'invalid_request_error', code } = {}) {
  sendJson(res, status, { error: { message, type, ...(code ? { code } : {}) } });
}

function readBody(req, limitBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 归一化 OpenAI 风格的 usage（上游 / 客户端字段名略有差异，统一成
 * `{ in, out, cacheRead, cacheWrite, total }`）。没有可用数字时返回 null。
 */
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const inTok = num(raw.prompt_tokens ?? raw.input_tokens);
  const outTok = num(raw.completion_tokens ?? raw.output_tokens);
  const cacheRead = num(raw.cache_read_input_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_tokens);
  const cacheWrite = num(raw.cache_creation_input_tokens ?? raw.cache_write_tokens);
  const total = num(raw.total_tokens) || inTok + outTok;
  if (!inTok && !outTok && !total) return null;
  return { in: inTok, out: outTok, cacheRead, cacheWrite, total };
}

/**
 * 流式 SSE 的 usage 旁路嗅探器：**只保留当前未结束的一行**与最后一个 usage 对象，
 * 绝不缓存全文（长回答不会占内存）。喂字节或字符串均可。
 */
export function createSseUsageSniffer() {
  const MAX_LINE_CHARS = 256 * 1024;
  const decoder = new TextDecoder();
  let buf = '';
  let usage = null;

  function feedLine(rawLine) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      return;
    }
    if (json && typeof json.usage === 'object' && json.usage) usage = json.usage;
  }

  function feed(text) {
    buf += String(text ?? '');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      feedLine(line);
    }
    if (buf.length > MAX_LINE_CHARS) buf = '';
  }

  function feedBytes(chunk) {
    feed(decoder.decode(chunk, { stream: true }));
  }

  function flush() {
    feed(decoder.decode());
    if (buf) {
      feedLine(buf);
      buf = '';
    }
  }

  return { feed, feedBytes, flush, usage: () => usage };
}

/**
 * 把上游 SSE 聚合成一个非流式 chat.completion（客户端请求 stream:false 时用）。
 * 导出以便离线测试。
 */
export function aggregateSse(sseText, { model, fallbackId } = {}) {
  const lines = String(sseText ?? '').split(/\r?\n/);
  let id = fallbackId || `chatcmpl-${randomUUID()}`;
  let created = Math.floor(Date.now() / 1000);
  let resolvedModel = model || '';
  let content = '';
  let reasoning = '';
  let finish = null;
  let usage = null;
  const toolCalls = new Map();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      continue;
    }
    if (typeof json.id === 'string' && json.id) id = json.id;
    if (Number.isFinite(json.created)) created = json.created;
    if (typeof json.model === 'string' && json.model) resolvedModel = json.model;
    if (json.usage && typeof json.usage === 'object') usage = json.usage;
    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string') content += delta.content;
    if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
    if (typeof delta.reasoning === 'string') reasoning += delta.reasoning;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = Number.isFinite(tc.index) ? tc.index : 0;
        const cur = toolCalls.get(index) || {
          id: tc.id || `call_${index}`,
          type: tc.type || 'function',
          function: { name: '', arguments: '' }
        };
        if (tc.id) cur.id = tc.id;
        if (tc.type) cur.type = tc.type;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (typeof tc.function?.arguments === 'string') cur.function.arguments += tc.function.arguments;
        toolCalls.set(index, cur);
      }
    }
  }

  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size > 0) {
    message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  }
  return {
    id,
    object: 'chat.completion',
    created,
    model: resolvedModel,
    choices: [{ index: 0, message, finish_reason: finish || 'stop' }],
    ...(usage ? { usage } : {})
  };
}

/**
 * @param {object} options
 * @param {() => { hooks:object, getAuth:Function, siteId:string } | null} options.getHost
 * @param {(opts?: {live?: boolean, force?: boolean}) => Promise<{models:object[], unsupported:object[]}>} options.listModels
 * @param {object} [options.logger]
 * @param {string} options.apiKey   本地访问令牌（同时也是 Harness 配置里的 apiKey）
 * @param {(entry: {model:string, stream:boolean, usage:{in:number,out:number,cacheRead:number,cacheWrite:number,total:number}}) => void} [options.onUsage]
 *        每次请求结束后回报 token 用量（旁路统计；绝不带 prompt 内容）
 */
export function createGateway({ getHost, listModels, logger, apiKey, onUsage, host = GATEWAY_HOST }) {
  if (typeof getHost !== 'function') throw new Error('createGateway requires getHost()');
  if (typeof listModels !== 'function') throw new Error('createGateway requires listModels()');
  const log = {
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {}),
    error: logger?.error?.bind(logger) ?? (() => {})
  };

  let server = null;
  let port = 0;
  let starting = null;

  /** 旁路回报 token 用量：统计失败绝不能影响请求本身。 */
  function reportUsage(model, stream, rawUsage) {
    if (typeof onUsage !== 'function') return;
    const usage = normalizeUsage(rawUsage);
    if (!usage) return;
    try {
      onUsage({ model, stream, usage });
    } catch (err) {
      log.warn(`[mir-workbuddy] usage report failed: ${err?.message || err}`);
    }
  }

  function headerKey(req) {
    const raw = req.headers['authorization'] || req.headers['x-api-key'] || '';
    const text = Array.isArray(raw) ? raw[0] : String(raw);
    const match = /^Bearer\s+(.+)$/i.exec(text.trim());
    return match ? match[1].trim() : text.trim();
  }

  function keyMatches(req) {
    if (!apiKey) return true;
    return headerKey(req) === apiKey;
  }

  async function handleModels(req, res) {
    const provided = headerKey(req);
    // 拉了模型列表不算敏感：没带 key 也允许；带了但不对则拒绝
    if (apiKey && provided && provided !== apiKey) {
      return openAiError(res, 401, '本地网关 API 密钥无效', { type: 'authentication_error', code: 'invalid_api_key' });
    }
    const { models } = await listModels({ live: true });
    const created = Math.floor(Date.now() / 1000);
    return sendJson(res, 200, {
      object: 'list',
      data: models.map((m) => ({
        id: m.id,
        object: 'model',
        created,
        owned_by: 'workbuddy',
        name: m.name,
        context_window: m.contextWindow || 0,
        max_tokens: m.maxTokens || 0,
        free: m.free === true
      }))
    });
  }

  async function handleChat(req, res) {
    if (!keyMatches(req)) {
      return openAiError(res, 401, '本地网关 API 密钥无效', { type: 'authentication_error', code: 'invalid_api_key' });
    }
    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      return openAiError(res, err?.statusCode || 400, err?.message || '读取请求体失败');
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8') || '{}');
    } catch {
      return openAiError(res, 400, '请求体不是合法 JSON（request body is not valid JSON）');
    }
    const requestedModel = String(body?.model ?? '').trim();
    if (!requestedModel) return openAiError(res, 400, '请求缺少 "model" 字段（request is missing "model"）');
    // `workbuddy/<id>`（MIR Harness 里注入的 id）与裸 `<id>` 都接受
    const modelId = normalizeRequestedModelId(requestedModel);

    let listed;
    try {
      listed = await listModels({ live: false });
    } catch (err) {
      return openAiError(res, 503, `WorkBuddy 模型列表不可用：${err?.message || err}`, { type: 'server_error' });
    }
    let model = listed.models.find((m) => m.id === modelId);
    if (!model) {
      // 可能是账号的实时模型表里才有的模型：刷新一次再找
      try {
        listed = await listModels({ live: true, force: true });
        model = listed.models.find((m) => m.id === modelId);
      } catch {
        // 忽略，按未知模型处理
      }
    }
    if (!model) {
      const blocked = listed.unsupported.find((m) => m.id === modelId);
      if (blocked) {
        const message =
          blocked.reason === 'claude'
            ? `WorkBuddy 模型 "${requestedModel}" 走 Anthropic Messages API（/v1/messages），MIR Harness 只支持 OpenAI 兼容的 /chat/completions，暂不支持 Claude 系模型（Claude models are not supported yet: served on the Anthropic Messages API /v1/messages; MIR Harness only speaks OpenAI-compatible /chat/completions）`
            : `WorkBuddy 模型 "${requestedModel}" 不是 OpenAI 兼容的 chat 模型（not an OpenAI-compatible chat model）`;
        return openAiError(res, 400, message, { code: `unsupported_model:${blocked.reason || 'other'}` });
      }
      return openAiError(res, 404, `未知模型：${requestedModel}（unknown model: ${requestedModel}）`, { code: 'model_not_found' });
    }

    const hostObj = getHost();
    if (!hostObj?.hooks?.auth?.loader) {
      return openAiError(res, 503, 'WorkBuddy 上游未加载', { type: 'server_error' });
    }
    let loader;
    try {
      loader = await hostObj.hooks.auth.loader(hostObj.getAuth);
    } catch (err) {
      return openAiError(res, 502, `WorkBuddy 鉴权失败：${err?.message || err}`, { type: 'upstream_error' });
    }
    if (!loader || typeof loader.fetch !== 'function') {
      return openAiError(res, 401, '尚未登录 WorkBuddy —— 请打开 WorkBuddy 面板先登录', {
        type: 'authentication_error',
        code: 'workbuddy_not_signed_in'
      });
    }

    const wantsStream = body.stream === true;
    const payload = { ...body, model: model.id, stream: true }; // WorkBuddy 的 chat 端点只支持流式
    const sessionId = String(req.headers['x-session-id'] || body?.session_id || randomUUID()).slice(0, 128);
    const url = `${String(model.apiUrl).replace(/\/+$/, '')}/chat/completions`;

    let upstream;
    try {
      const upstreamRequest = new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'x-magpie-workbuddy-session': sessionId
        },
        body: JSON.stringify(payload)
      });
      upstream = await loader.fetch(upstreamRequest);
    } catch (err) {
      log.warn(`[mir-workbuddy] upstream request failed: ${err?.message || err}`);
      return openAiError(res, 502, `WorkBuddy 请求失败：${err?.message || err}`, { type: 'upstream_error' });
    }

    if (!upstream || typeof upstream !== 'object') {
      return openAiError(res, 502, 'WorkBuddy 上游无响应', { type: 'upstream_error' });
    }

    if (!upstream.ok) {
      // 非 2xx：把上游状态码与消息原样回给调用方，别静默 200
      let text = '';
      try {
        text = await upstream.text();
      } catch {
        text = '';
      }
      const status = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
      const headers = {
        'content-type': upstream.headers?.get?.('content-type') || 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-mir-workbuddy-upstream-status': String(upstream.status ?? '')
      };
      let payloadOut = text;
      if (!payloadOut) payloadOut = JSON.stringify({ error: { message: `WorkBuddy 返回 HTTP ${upstream.status}`, type: 'upstream_error' } });
      res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(payloadOut) });
      res.end(payloadOut);
      return;
    }

    const contentType = upstream.headers?.get?.('content-type') || '';
    const isSse = /text\/event-stream/i.test(contentType) || (typeof upstream.body !== 'undefined' && !contentType);

    if (wantsStream && isSse) {
      return pipeStream(req, res, upstream, { model: model.id });
    }
    if (wantsStream && !isSse) {
      // 上游给了普通 JSON：原样透传
      const text = await upstream.text();
      reportUsageFromJsonText(model.id, true, text);
      res.writeHead(200, {
        'content-type': contentType || 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(text)
      });
      res.end(text);
      return;
    }
    // 非流式：上游给的是普通 JSON 就原样透传，是 SSE 就聚合成一个 chat.completion
    const text = await upstream.text();
    if (!isSse) {
      reportUsageFromJsonText(model.id, false, text);
      res.writeHead(200, {
        'content-type': contentType || 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(text)
      });
      res.end(text);
      return;
    }
    try {
      const aggregated = aggregateSse(text, { model: model.id });
      reportUsage(model.id, false, aggregated?.usage);
      return sendJson(res, 200, aggregated);
    } catch (err) {
      log.warn(`[mir-workbuddy] failed to aggregate upstream stream: ${err?.message || err}`);
      return openAiError(res, 502, 'WorkBuddy 返回了无法解析的流', { type: 'upstream_error' });
    }
  }

  function reportUsageFromJsonText(model, stream, text) {
    if (!text) return;
    try {
      const json = JSON.parse(text);
      reportUsage(model, stream, json?.usage);
    } catch {
      // 不是 JSON：没有 usage 可统计
    }
  }

  /** 边收边写 SSE：不等整个响应结束，逐块 res.write。 */
  async function pipeStream(req, res, upstream, { model }) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.flushHeaders?.();

    const body = upstream.body;
    if (!body || typeof body.getReader !== 'function') {
      res.end();
      return;
    }
    let aborted = false;
    const onClose = () => {
      aborted = true;
    };
    req.on('close', onClose);
    const reader = body.getReader();
    // 旁路嗅探 usage（只保留未结束的一行 + 最后一个 usage 对象，不缓存全文）
    const sniffer = createSseUsageSniffer();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (aborted) {
          await reader.cancel().catch(() => {});
          break;
        }
        try {
          sniffer.feedBytes(value);
        } catch {
          // 统计嗅探失败不影响转发
        }
        if (!res.write(Buffer.from(value))) {
          await new Promise((resolve) => {
            const onDrain = () => {
              res.off('close', onClose2);
              resolve();
            };
            const onClose2 = () => {
              res.off('drain', onDrain);
              resolve();
            };
            res.once('drain', onDrain);
            res.once('close', onClose2);
          });
        }
      }
    } catch (err) {
      log.warn(`[mir-workbuddy] stream pipe failed (${model}): ${err?.message || err}`);
    } finally {
      req.off('close', onClose);
      try {
        sniffer.flush();
      } catch {
        // ignore
      }
      reportUsage(model, true, sniffer.usage());
      try {
        res.end();
      } catch {
        // ignore
      }
    }
  }

  async function handle(req, res) {
    try {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        return openAiError(res, 403, 'WorkBuddy 网关只接受本机回环请求', { type: 'permission_error' });
      }
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const path = parsed.pathname.replace(/\/+$/, '') || '/';
      if (path === '/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'mir-workbuddy-gateway' });
      }
      if (path === '/v1/models' && req.method === 'GET') return await handleModels(req, res);
      if (path === '/v1/chat/completions' && req.method === 'POST') return await handleChat(req, res);
      return openAiError(res, 404, `无此路由：${req.method} ${parsed.pathname}`);
    } catch (err) {
      log.error(`[mir-workbuddy] gateway error: ${err?.message || err}`);
      if (!res.headersSent) {
        openAiError(res, 500, `网关错误：${err?.message || err}`, { type: 'server_error' });
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
  }

  function listenOn(portToTry) {
    return new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => void handle(req, res));
      s.on('error', (err) => reject(err));
      s.listen(portToTry, host, () => {
        const addr = s.address();
        resolve({ server: s, port: typeof addr === 'object' && addr ? addr.port : portToTry });
      });
    });
  }

  /**
   * 启动：优先用 `preferredPort`（上次的端口）；被占用则让系统分配一个新端口。
   * @returns {Promise<{ port: number, reused: boolean }>}
   */
  async function start(preferredPort = 0) {
    if (server) return { port, reused: true };
    if (starting) return starting;
    starting = (async () => {
      let result = null;
      let reused = false;
      if (Number.isInteger(preferredPort) && preferredPort > 0) {
        try {
          result = await listenOn(preferredPort);
          reused = true;
        } catch (err) {
          if (err?.code !== 'EADDRINUSE' && err?.code !== 'EACCES') throw err;
          log.warn(`[mir-workbuddy] port ${preferredPort} unavailable (${err.code}); picking a free port`);
        }
      }
      if (!result) result = await listenOn(0);
      server = result.server;
      port = result.port;
      return { port, reused };
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  async function stop() {
    if (!server) return;
    const s = server;
    server = null;
    await new Promise((resolve) => {
      try {
        s.close(() => resolve());
      } catch {
        resolve();
      }
      // 有些 keep-alive 连接会拖住 close：兜底超时
      setTimeout(resolve, 800);
    });
  }

  return {
    start,
    stop,
    handle,
    isRunning: () => Boolean(server),
    getPort: () => port,
    getInfo: () => ({
      running: Boolean(server),
      port,
      host,
      apiBase: port ? `http://${host}:${port}/v1` : '',
      apiKey: apiKey || ''
    })
  };
}
