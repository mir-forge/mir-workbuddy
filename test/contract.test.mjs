/**
 * 跨模块契约测试：**MIR Harness 注入的模型 id（`workbuddy/<raw>`）必须能被本地网关认出来**。
 *
 * 这就是 P1-1 的回归防线：MIR 会把 Harness 配置里每个模型的 `id` 原样放进
 * `POST {apiBase}/chat/completions` 的 `body.model`（harness.ts → piEngine.ts → pi-ai），
 * 而上游只认原始 id。这里把「合并 Harness 配置 → 按 MIR 的方式发请求 → 网关归一化 → 上游收到原始 id」
 * 整条链用真实 vendored 上游走一遍（离线，mock 掉 loader.fetch 的外网部分）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkBuddyHost } from '../src/main/shim.js';
import { createAuthStore } from '../src/main/authStore.js';
import { modelsFromProviderConfig } from '../src/shared/models.js';
import { mergeHarnessConfig, HARNESS_MODEL_PREFIX, GATEWAY_KEY_PREFIX } from '../src/shared/harnessMerge.js';
import { createGateway, normalizeRequestedModelId } from '../src/main/gateway.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const vendorIndex = join(root, 'vendor', 'upstream', 'index.mjs');

async function realModels() {
  const mod = await import(pathToFileURL(vendorIndex).href);
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-contract-'));
  try {
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore: createAuthStore({ dir }), getOptions: () => ({}) });
    const provider = await host.readProviderConfig();
    const { models, unsupported } = modelsFromProviderConfig(provider);
    return { models, unsupported };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('Harness-injected `workbuddy/<raw>` ids survive the round trip through the gateway (P1-1 regression)', async () => {
  const { models } = await realModels();
  assert.ok(models.length > 0);
  const rawIds = new Set(models.map((m) => m.id));

  // 1) 渲染层「一键接入」写进 Harness 配置的模型 id 全部带前缀
  const gwKey = `${GATEWAY_KEY_PREFIX}-contract`;
  const merged = mergeHarnessConfig(
    { apiBase: 'https://api.deepseek.com/v1', apiKey: 'user-key', model: 'deepseek-chat', models: [{ id: 'deepseek-chat' }] },
    { apiBase: 'http://127.0.0.1:1/v1', apiKey: gwKey, models }
  );
  const injected = merged.config.models.filter((m) => m.apiKey === gwKey);
  assert.equal(injected.length, models.length);
  for (const m of injected) {
    assert.ok(m.id.startsWith(HARNESS_MODEL_PREFIX), `${m.id} should carry the workbuddy/ prefix`);
    const raw = m.id.slice(HARNESS_MODEL_PREFIX.length);
    assert.ok(rawIds.has(raw), `${m.id} must map back to a real upstream model id`);
    // 网关的归一化结果必须命中原生模型 id
    assert.equal(normalizeRequestedModelId(m.id), raw);
    assert.ok(rawIds.has(normalizeRequestedModelId(m.id)));
  }

  // 2) 按 MIR 的方式发一次真实聊天请求：用 Harness 配置里的 id / apiBase / apiKey
  const seen = [];
  const gateway = createGateway({
    getHost: () => ({
      siteId: 'workbuddy',
      getAuth: async () => ({ type: 'api', key: 'k' }),
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: '',
            apiKey: '',
            fetch: async (input) => {
              const req = input instanceof Request ? input : null;
              const body = req ? await req.clone().text() : undefined;
              seen.push({ url: req?.url ?? String(input), body: body ? JSON.parse(body) : null });
              const sse = [
                `data: ${JSON.stringify({ id: 'chatcmpl-c', choices: [{ index: 0, delta: { content: 'ok' } }] })}\n\n`,
                `data: ${JSON.stringify({ id: 'chatcmpl-c', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
                'data: [DONE]\n\n'
              ].join('');
              return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
            }
          })
        }
      }
    }),
    // 与真实 controller 一样：网关拿到的模型表是**原始（不带前缀）id**
    listModels: async () => ({ models, unsupported: [] }),
    apiKey: gwKey
  });
  const started = await gateway.start(0);
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const target = merged.config.models.find((m) => m.id === 'workbuddy/deepseek-v4.1-flash') || injected[0];
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${gwKey}`, // MIR 用模型条目上的 apiKey
        'x-session-id': 'mir-harness-session'
      },
      body: JSON.stringify({
        model: target.id, // ← MIR 原样发送 Harness 配置里的 id（带 workbuddy/ 前缀）
        stream: false,
        messages: [{ role: 'user', content: 'ping' }]
      })
    });
    assert.equal(res.status, 200, 'the gateway must accept the prefixed Harness model id');
    const json = await res.json();
    assert.equal(json.choices[0].message.content, 'ok');

    assert.equal(seen.length, 1);
    const expectedRaw = target.id.slice(HARNESS_MODEL_PREFIX.length);
    assert.equal(seen[0].body.model, expectedRaw, 'upstream must receive the raw WorkBuddy model id');
    const model = models.find((m) => m.id === expectedRaw);
    assert.equal(seen[0].url, `${model.apiUrl.replace(/\/+$/, '')}/chat/completions`);

    // 3) 裸 id 仍然可用（直连网关的外部客户端）
    const bare = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${gwKey}` },
      body: JSON.stringify({ model: expectedRaw, messages: [{ role: 'user', content: 'ping' }] })
    });
    assert.equal(bare.status, 200);

    // 4) /v1/models 仍返回原始 id（不破坏既有客户端 / 既有断言）
    const list = await (await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${gwKey}` } })).json();
    assert.deepEqual(list.data.map((m) => m.id).sort(), [...rawIds].sort());
    assert.ok(list.data.every((m) => !m.id.startsWith(HARNESS_MODEL_PREFIX)));
  } finally {
    await gateway.stop();
  }
});
