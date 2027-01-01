import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGateway,
  aggregateSse,
  isLoopbackAddress,
  normalizeRequestedModelId,
  GATEWAY_KEY_PREFIX,
  generateGatewayKey
} from '../src/main/gateway.js';

const MODEL = {
  id: 'glm-5.3',
  name: 'GLM-5.3',
  apiUrl: 'https://copilot.tencent.com/v2',
  npm: '@ai-sdk/openai-compatible',
  contextWindow: 1_000_000,
  maxTokens: 131_072,
  free: true,
  compatible: true
};

const CLAUDE = { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', reason: 'claude', compatible: false };

function sse(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function encode(text) {
  return new TextEncoder().encode(text);
}

/** 一个可以「卡住」的 SSE 流：用来证明网关是边收边写，而不是整包缓冲。 */
function gatedSseResponse(release) {
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(encode(sse({ id: 'chatcmpl-1', created: 1, model: MODEL.id, choices: [{ index: 0, delta: { role: 'assistant', content: 'hello ' } }] })));
      if (release) await release;
      controller.enqueue(encode(sse({ id: 'chatcmpl-1', created: 1, model: MODEL.id, choices: [{ index: 0, delta: { content: 'world' } }] })));
      controller.enqueue(encode(sse({ id: 'chatcmpl-1', created: 1, model: MODEL.id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })));
      controller.enqueue(encode('data: [DONE]\n\n'));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function withGateway(options, fn) {
  const requests = [];
  const apiKey = generateGatewayKey();
  const signedIn = options.signedIn !== false;
  const fetchImpl = options.fetchImpl || (async () => gatedSseResponse(Promise.resolve()));
  const gateway = createGateway({
    getHost: () =>
      signedIn
        ? {
            siteId: 'workbuddy',
            getAuth: async () => ({ type: 'api', key: 'k' }),
            hooks: {
              auth: {
                loader: async () =>
                  signedIn
                    ? {
                        baseURL: '',
                        apiKey: '',
                        fetch: async (input, init) => {
                          const req = input instanceof Request ? input : null;
                          const body = init?.body ?? (req ? await req.clone().text() : undefined);
                          requests.push({ url: typeof input === 'string' ? input : input.url, input, init, body });
                          return fetchImpl({ url: typeof input === 'string' ? input : input.url, body, headers: req ? req.headers : null });
                        }
                      }
                    : {}
              }
            }
          }
        : {
            siteId: 'workbuddy',
            getAuth: async () => undefined,
            hooks: { auth: { loader: async () => ({}) } }
          },
    listModels: async () => ({ models: [MODEL], unsupported: [CLAUDE] }),
    apiKey
  });
  const started = await gateway.start(0);
  const base = `http://127.0.0.1:${started.port}`;
  try {
    return await fn({ gateway, base, apiKey, requests });
  } finally {
    await gateway.stop();
  }
}

test('GET /v1/models lists OpenAI-compatible models only', async () => {
  await withGateway({}, async ({ base, apiKey }) => {
    const res = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${apiKey}` } });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.object, 'list');
    assert.deepEqual(json.data.map((m) => m.id), ['glm-5.3']);
    assert.equal(json.data[0].context_window, 1_000_000);

    // no key is tolerated for the read-only model list; a wrong key is rejected
    const noKey = await fetch(`${base}/v1/models`);
    assert.equal(noKey.status, 200);
    const wrong = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);
  });
});

test('POST /v1/chat/completions streams SSE chunk by chunk (no full buffering)', { timeout: 8000 }, async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await withGateway({ fetchImpl: async () => gatedSseResponse(gate) }, async ({ base, apiKey, requests }) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'x-session-id': 'sess-abc' },
      body: JSON.stringify({ model: 'glm-5.3', stream: true, messages: [{ role: 'user', content: 'hi' }] })
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    // The first chunk MUST arrive while the upstream stream is still gated — a buffering
    // gateway would deadlock here and hit the test timeout.
    const first = await reader.read();
    assert.equal(first.done, false);
    const firstText = decoder.decode(first.value, { stream: true });
    assert.match(firstText, /hello /);
    assert.ok(!firstText.includes('world'));

    release();
    let rest = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
    }
    assert.match(rest, /world/);
    assert.match(rest, /\[DONE\]/);

    // the upstream request was built correctly
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://copilot.tencent.com/v2/chat/completions');
    const upstreamBody = JSON.parse(requests[0].body);
    assert.equal(upstreamBody.model, 'glm-5.3');
    assert.equal(upstreamBody.stream, true, 'upstream must always be streamed');
    assert.equal(upstreamBody.messages[0].content, 'hi');
    assert.equal(requests[0].input.headers.get('x-magpie-workbuddy-session'), 'sess-abc');
  });
});

test('POST /v1/chat/completions aggregates SSE when the client asked for stream:false', async () => {
  await withGateway({}, async ({ base, apiKey }) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: 'glm-5.3', stream: false, messages: [{ role: 'user', content: 'hi' }] })
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.object, 'chat.completion');
    assert.equal(json.choices[0].message.role, 'assistant');
    assert.equal(json.choices[0].message.content, 'hello world');
    assert.equal(json.choices[0].finish_reason, 'stop');
    assert.equal(json.usage.total_tokens, 5);
  });
});

test('model id normalization: MIR Harness-injected `workbuddy/<id>` and bare `<id>` both work', async () => {
  // unit: prefix is stripped, raw ids and non-prefixed namespaces stay untouched
  assert.equal(normalizeRequestedModelId('workbuddy/glm-5.3'), 'glm-5.3');
  assert.equal(normalizeRequestedModelId('  workbuddy/glm-5.3  '), 'glm-5.3');
  assert.equal(normalizeRequestedModelId('glm-5.3'), 'glm-5.3');
  assert.equal(normalizeRequestedModelId('workbuddy/deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(normalizeRequestedModelId('mccodex-mc/deepseek-v4.1-flash'), 'mccodex-mc/deepseek-v4.1-flash');
  assert.equal(normalizeRequestedModelId('workbuddy/'), 'workbuddy/');
  assert.equal(normalizeRequestedModelId(''), '');
  assert.equal(normalizeRequestedModelId(undefined), '');

  await withGateway({}, async ({ base, apiKey, requests }) => {
    for (const model of ['workbuddy/glm-5.3', 'glm-5.3']) {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.equal(res.status, 200, `model ${model} must be accepted`);
      const json = await res.json();
      assert.equal(json.choices[0].message.content, 'hello world');
      // the upstream always receives the raw upstream model id
      const sent = JSON.parse(requests[requests.length - 1].body);
      assert.equal(sent.model, 'glm-5.3', `model ${model} must be forwarded as the raw upstream id`);
    }
    assert.equal(requests.length, 2);
  });

  // a prefixed *unsupported* model still gets the Claude-specific explanation
  await withGateway({}, async ({ base, apiKey }) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: 'workbuddy/claude-sonnet-4-5', messages: [] })
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error.code, /unsupported_model:claude/);
  });
});

test('a plain JSON upstream reply (non-SSE) is passed through untouched', async () => {
  const plain = { id: 'chatcmpl-json', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'plain' }, finish_reason: 'stop' }] };
  await withGateway(
    { fetchImpl: async () => new Response(JSON.stringify(plain), { status: 200, headers: { 'content-type': 'application/json' } }) },
    async ({ base, apiKey }) => {
      for (const stream of [true, false]) {
        const res = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: 'glm-5.3', stream, messages: [{ role: 'user', content: 'hi' }] })
        });
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
        assert.deepEqual(await res.json(), plain);
      }
    }
  );
});

test('gateway rejects wrong key, unknown model, claude models and unsigned-in accounts with clear errors', async () => {
  await withGateway({}, async ({ base, apiKey }) => {
    const post = (payload, key = apiKey) =>
      fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(payload)
      });

    const badKey = await post({ model: 'glm-5.3', messages: [] }, 'wrong-key');
    assert.equal(badKey.status, 401);
    const badKeyErr = (await badKey.json()).error;
    assert.equal(badKeyErr.code, 'invalid_api_key');
    assert.equal(badKeyErr.message, '本地网关 API 密钥无效');

    const noKey = await post({ model: 'glm-5.3', messages: [] }, '');
    assert.equal(noKey.status, 401);

    const missingModel = await post({ messages: [] });
    assert.equal(missingModel.status, 400);
    assert.match((await missingModel.json()).error.message, /请求缺少 "model" 字段/);

    const unknown = await post({ model: 'gpt-404', messages: [] });
    assert.equal(unknown.status, 404);
    const unknownErr = (await unknown.json()).error;
    assert.equal(unknownErr.code, 'model_not_found');
    assert.match(unknownErr.message, /未知模型：gpt-404/);

    const claude = await post({ model: 'claude-sonnet-4-5', messages: [] });
    assert.equal(claude.status, 400);
    const claudeErr = (await claude.json()).error;
    assert.match(claudeErr.code, /unsupported_model:claude/);
    assert.match(claudeErr.message, /Anthropic Messages|\/v1\/messages/);
    assert.match(claudeErr.message, /暂不支持 Claude 系模型/);
  });

  await withGateway({ signedIn: false }, async ({ base, apiKey }) => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: 'glm-5.3', messages: [] })
    });
    assert.equal(res.status, 401);
    const err = (await res.json()).error;
    assert.equal(err.code, 'workbuddy_not_signed_in');
    assert.match(err.message, /尚未登录 WorkBuddy/);
    assert.match(err.message, /WorkBuddy 面板/);
  });
});

test('upstream non-2xx statuses are forwarded, never masked as 200', async () => {
  await withGateway(
    { fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'upstream said no', code: 11140 } }), { status: 403, headers: { 'content-type': 'application/json' } }) },
    async ({ base, apiKey }) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: 'glm-5.3', stream: true, messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.equal(res.status, 403);
      const json = await res.json();
      assert.equal(json.error.code, 11140);
      assert.equal(res.headers.get('x-mir-workbuddy-upstream-status'), '403');
    }
  );

  // loader.fetch throwing → 502
  await withGateway(
    { fetchImpl: async () => { throw new Error('socket hang up'); } },
    async ({ base, apiKey }) => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: 'glm-5.3', messages: [] })
      });
      assert.equal(res.status, 502);
      assert.match((await res.json()).error.message, /socket hang up/);
    }
  );
});

test('non-loopback requests are refused and the gateway reports its own info', async () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('127.0.0.42'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('10.0.0.2'), false);
  assert.equal(isLoopbackAddress('192.168.1.5'), false);
  assert.equal(isLoopbackAddress(''), false);

  assert.ok(generateGatewayKey().startsWith(`${GATEWAY_KEY_PREFIX}-`));
  assert.ok(new Set([generateGatewayKey(), generateGatewayKey()]).size === 2);

  await withGateway({}, async ({ gateway, base, apiKey }) => {
    const info = gateway.getInfo();
    assert.equal(info.running, true);
    assert.equal(info.apiBase, `${base}/v1`);
    assert.equal(info.apiKey, apiKey);

    // drive the handler directly with a fake remote address
    const result = await new Promise((resolve) => {
      const req = { socket: { remoteAddress: '10.1.2.3' }, url: '/v1/models', method: 'GET', headers: {} };
      const chunks = [];
      const res = {
        headersSent: false,
        writeHead(status) {
          this.status = status;
          this.headersSent = true;
        },
        end(buf) {
          if (buf) chunks.push(buf);
          resolve({ status: this.status, body: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8') });
        }
      };
      void gateway.handle(req, res);
    });
    assert.equal(result.status, 403);

    // health route
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    // unknown route
    const nope = await fetch(`${base}/v1/nope`);
    assert.equal(nope.status, 404);
  });
});

test('aggregateSse merges tool calls and reasoning deltas', () => {
  const text = [
    sse({ id: 'x', choices: [{ index: 0, delta: { reasoning_content: 'think ' } }] }),
    sse({ id: 'x', choices: [{ index: 0, delta: { reasoning_content: 'hard' } }] }),
    sse({ id: 'x', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_', arguments: '{"a"' } }] } }] }),
    sse({ id: 'x', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'time', arguments: ':1}' } }] } }] }),
    sse({ id: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ].join('');
  const out = aggregateSse(text, { model: 'glm-5.3' });
  assert.equal(out.model, 'glm-5.3');
  assert.equal(out.choices[0].finish_reason, 'tool_calls');
  assert.equal(out.choices[0].message.reasoning_content, 'think hard');
  assert.equal(out.choices[0].message.tool_calls[0].function.name, 'get_time');
  assert.equal(out.choices[0].message.tool_calls[0].function.arguments, '{"a":1}');
});
