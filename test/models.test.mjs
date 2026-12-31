import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTHROPIC_NPM,
  OPENAI_NPM,
  isAnthropicModel,
  isOpenAiCompatibleUrl,
  isSpeechModel,
  modelsFromProviderConfig,
  normalizeModel,
  normalizeModelTable
} from '../src/shared/models.js';

test('normalizeModelTable keeps /v2 OpenAI-compatible models and excludes Claude (/v1) with a reason', () => {
  const provider = {
    api: 'https://copilot.tencent.com/v2',
    npm: OPENAI_NPM,
    models: {
      'glm-5.3': { name: 'GLM-5.3', limit: { context: 1_000_000, output: 131_072 }, reasoning: true },
      'claude-sonnet-4-5': {
        name: 'Claude Sonnet 4.5',
        limit: { context: 200_000 },
        provider: { npm: ANTHROPIC_NPM, api: 'https://copilot.tencent.com/v1' }
      },
      'workbuddy-tts': { name: 'WorkBuddy TTS' }
    }
  };
  const { models, unsupported } = modelsFromProviderConfig(provider);
  assert.deepEqual(models.map((m) => m.id), ['glm-5.3']);
  assert.equal(models[0].apiUrl, 'https://copilot.tencent.com/v2');
  assert.equal(models[0].contextWindow, 1_000_000);
  assert.equal(models[0].maxTokens, 131_072);
  assert.equal(models[0].reasoning, true);

  const claude = unsupported.find((m) => m.id === 'claude-sonnet-4-5');
  assert.ok(claude, 'claude model should be reported as unsupported');
  assert.equal(claude.compatible, false);
  assert.equal(claude.reason, 'claude');
  assert.equal(claude.apiUrl, 'https://copilot.tencent.com/v1');

  const speech = unsupported.find((m) => m.id === 'workbuddy-tts');
  assert.ok(speech);
  assert.equal(speech.reason, 'speech');
});

test('normalizeModelTable handles the live provider.models shape (api.url per model)', () => {
  const live = {
    'deepseek-v4.1-flash': {
      id: 'deepseek-v4.1-flash',
      name: 'Deepseek-V4.1-Flash',
      api: { id: 'deepseek-v4.1-flash', url: 'https://copilot.tencent.com/v2', npm: OPENAI_NPM },
      limit: { context: 1_000_000, output: 128_000 },
      capabilities: { reasoning: true, attachment: true },
      free: true,
      rate: 0
    },
    'claude-opus-4-5': {
      id: 'claude-opus-4-5',
      name: 'Claude Opus 4.5',
      api: { id: 'claude-opus-4-5', url: 'https://copilot.tencent.com/v1', npm: ANTHROPIC_NPM },
      limit: { context: 200_000 }
    }
  };
  const { models, unsupported } = normalizeModelTable(live, { apiUrl: 'https://copilot.tencent.com/v2', npm: OPENAI_NPM });
  assert.deepEqual(models.map((m) => m.id), ['deepseek-v4.1-flash']);
  assert.equal(models[0].free, true);
  assert.equal(models[0].supportsImages, true);
  assert.equal(models[0].rate, 0);
  assert.deepEqual(unsupported.map((m) => m.id), ['claude-opus-4-5']);
  assert.equal(unsupported[0].reason, 'claude');
});

test('compatibility predicate: only /v2 URLs and no Anthropic npm; claude-* always Anthropic', () => {
  assert.equal(isOpenAiCompatibleUrl('https://copilot.tencent.com/v2'), true);
  assert.equal(isOpenAiCompatibleUrl('https://copilot.tencent.com/v2/'), true);
  assert.equal(isOpenAiCompatibleUrl('https://copilot.tencent.com/v1'), false);
  assert.equal(isOpenAiCompatibleUrl(''), false);

  assert.equal(isAnthropicModel('glm-5.3', 'https://copilot.tencent.com/v1', OPENAI_NPM), true);
  assert.equal(isAnthropicModel('claude-sonnet-4-5', 'https://copilot.tencent.com/v2', OPENAI_NPM), true);
  assert.equal(isAnthropicModel('glm-5.3', 'https://copilot.tencent.com/v2', ANTHROPIC_NPM), true);
  assert.equal(isAnthropicModel('glm-5.3', 'https://copilot.tencent.com/v2', OPENAI_NPM), false);

  // a non-/v2, non-claude endpoint is "other", still not compatible
  const other = normalizeModel('weird-model', { name: 'Weird' }, { apiUrl: 'https://example.com/api', npm: OPENAI_NPM });
  assert.equal(other.compatible, false);
  assert.equal(other.reason, 'other');

  assert.equal(isSpeechModel('workbuddy-transcribe', {}), true);
  assert.equal(isSpeechModel('x', { name: 'WorkBuddy speech recognition' }), true);
  assert.equal(isSpeechModel('glm-5.3', { name: 'GLM-5.3' }), false);
});

test('the real vendored upstream yields only /v2 compatible models and marks the rest', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const { createWorkBuddyHost } = await import('../src/main/shim.js');
  const { createAuthStore } = await import('../src/main/authStore.js');

  const root = resolve(fileURLToPath(import.meta.url), '..', '..');
  const mod = await import(pathToFileURL(join(root, 'vendor', 'upstream', 'index.mjs')).href);
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-models-'));
  try {
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore: createAuthStore({ dir }), getOptions: () => ({}) });
    const provider = await host.readProviderConfig();
    const { models, unsupported } = modelsFromProviderConfig(provider);
    assert.ok(models.length >= 10, `expected a healthy model list, got ${models.length}`);
    for (const m of models) {
      assert.match(m.apiUrl, /\/v2\/?$/, `${m.id} must be served on the OpenAI-compatible /v2 endpoint`);
      assert.equal(m.compatible, true);
      assert.ok(!/^claude-/i.test(m.id), 'claude models must not be in the compatible list');
    }
    for (const m of unsupported) {
      assert.equal(m.compatible, false);
      assert.ok(m.reason, 'unsupported models must carry a reason');
    }
    // 语音模型（TTS / 转写）不得进入可用列表
    assert.ok(!models.some((m) => m.id === 'workbuddy-tts' || m.id === 'workbuddy-transcribe'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
