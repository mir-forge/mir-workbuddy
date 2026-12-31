import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GATEWAY_KEY_PREFIX,
  HARNESS_MODEL_PREFIX,
  isLocalGatewayBase,
  buildHarnessModels,
  harnessModelId,
  isGatewayKey,
  isWorkbuddyHarnessModel,
  mergeHarnessConfig,
  removeHarnessModels,
  stripHarnessModelId
} from '../src/shared/harnessMerge.js';

const GW = { apiBase: 'http://127.0.0.1:43210/v1', apiKey: `${GATEWAY_KEY_PREFIX}-abc123` };
const MODELS = [
  { id: 'deepseek-v4.1-flash', name: 'Deepseek-V4.1-Flash', contextWindow: 1_000_000, maxTokens: 128_000 },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000, maxTokens: 0 }
];

const BASE_CONFIG = {
  apiBase: 'https://api.deepseek.com/v1',
  apiKey: 'user-key',
  model: 'deepseek-chat',
  models: [
    { id: 'deepseek-chat', name: 'DeepSeek Chat', reasoningEffort: 'max', supportsImages: true },
    { id: 'mccodex-mc/deepseek-v4.1-flash', name: 'Their own', apiBase: 'http://127.0.0.1:3425', apiKey: 'magpie' }
  ],
  maxTurns: 30,
  systemPrompt: 'keep me',
  approvalMode: 'ask'
};

test('model ids are namespaced and reversible', () => {
  assert.equal(harnessModelId('glm-5.3'), `${HARNESS_MODEL_PREFIX}glm-5.3`);
  assert.equal(harnessModelId(`${HARNESS_MODEL_PREFIX}glm-5.3`), `${HARNESS_MODEL_PREFIX}glm-5.3`);
  assert.equal(stripHarnessModelId(`${HARNESS_MODEL_PREFIX}glm-5.3`), 'glm-5.3');
  assert.equal(stripHarnessModelId('deepseek-chat'), null);
  assert.equal(harnessModelId('  '), '');
  assert.equal(isGatewayKey(`${GATEWAY_KEY_PREFIX}-abc`), true);
  assert.equal(isGatewayKey('magpie'), false);
  // 主判据：apiKey 带网关标记（与 id 无关）
  assert.equal(isWorkbuddyHarnessModel({ id: 'x', apiKey: `${GATEWAY_KEY_PREFIX}-abc` }), true);
  assert.equal(isWorkbuddyHarnessModel({ id: `${HARNESS_MODEL_PREFIX}x`, apiKey: `${GATEWAY_KEY_PREFIX}-abc` }), true);
  // 辅判据：workbuddy/ 前缀 + 没有自有 apiKey + apiBase 指向本机回环网关
  assert.equal(isWorkbuddyHarnessModel({ id: `${HARNESS_MODEL_PREFIX}x`, apiBase: 'http://127.0.0.1:41234/v1' }), true);
  // 仅凭前缀**不**认领：用户自建的同前缀模型绝不能被误删
  assert.equal(isWorkbuddyHarnessModel({ id: `${HARNESS_MODEL_PREFIX}my-model` }), false);
  assert.equal(isWorkbuddyHarnessModel({ id: `${HARNESS_MODEL_PREFIX}my-model`, apiKey: 'user-key' }), false);
  assert.equal(isWorkbuddyHarnessModel({ id: `${HARNESS_MODEL_PREFIX}my-model`, apiBase: 'https://api.example.com/v1' }), false);
  assert.equal(isWorkbuddyHarnessModel({ id: 'deepseek-chat', apiKey: 'user-key' }), false);
});

test('buildHarnessModels maps upstream models into HarnessModelConfig entries', () => {
  const list = buildHarnessModels(MODELS, GW);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'workbuddy/deepseek-v4.1-flash');
  assert.equal(list[0].name, 'WorkBuddy · Deepseek-V4.1-Flash');
  assert.equal(list[0].apiBase, GW.apiBase);
  assert.equal(list[0].apiKey, GW.apiKey);
  assert.equal(list[0].contextWindow, 1_000_000);
  assert.equal(list[0].maxTokens, 128_000);
  assert.equal(list[0].reasoningEffort, 'high');
  // maxTokens 0 → default, dedupe by id
  assert.equal(list[1].maxTokens, 32_000);
  assert.equal(buildHarnessModels([{ id: 'glm-5.3' }, { id: 'glm-5.3' }], GW).length, 1);
});

test('merge keeps user models/providers intact and only replaces our own entries', () => {
  const first = mergeHarnessConfig(BASE_CONFIG, { ...GW, models: MODELS, defaultModelId: 'glm-5.3' });
  assert.equal(first.config.apiBase, BASE_CONFIG.apiBase, 'top-level apiBase must not be touched');
  assert.equal(first.config.apiKey, BASE_CONFIG.apiKey);
  assert.equal(first.config.maxTurns, 30);
  assert.equal(first.config.systemPrompt, 'keep me');
  assert.equal(first.config.approvalMode, 'ask');
  const ids = first.config.models.map((m) => m.id);
  assert.deepEqual(ids, ['deepseek-chat', 'mccodex-mc/deepseek-v4.1-flash', 'workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  assert.deepEqual(first.added, ['workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  assert.deepEqual(first.removed, []);
  assert.equal(first.model, 'workbuddy/glm-5.3');
  assert.equal(first.config.model, 'workbuddy/glm-5.3');

  // second merge with a different selection replaces ours without duplicates
  const second = mergeHarnessConfig(first.config, { ...GW, models: [MODELS[1]] });
  assert.deepEqual(second.config.models.map((m) => m.id), ['deepseek-chat', 'mccodex-mc/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  assert.deepEqual(second.removed.sort(), ['workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  // default model was one of ours and is gone → falls back to the remaining injected model
  assert.equal(second.config.model, 'workbuddy/glm-5.3');
});

test('port drift rewrites our entries to the new gateway base', () => {
  const wired = mergeHarnessConfig(BASE_CONFIG, { ...GW, models: MODELS }).config;
  const moved = { ...GW, apiBase: 'http://127.0.0.1:55555/v1' };
  const next = mergeHarnessConfig(wired, { ...moved, models: MODELS });
  const ours = next.config.models.filter(isWorkbuddyHarnessModel);
  assert.equal(ours.length, 2);
  for (const m of ours) {
    assert.equal(m.apiBase, 'http://127.0.0.1:55555/v1');
    assert.equal(m.apiKey, moved.apiKey);
  }
  assert.equal(next.config.models.length, 4);
});

test('unwire removes only our models and restores a sane default model', () => {
  const wired = mergeHarnessConfig(BASE_CONFIG, { ...GW, models: MODELS, defaultModelId: 'glm-5.3' }).config;
  const removed = removeHarnessModels(wired);
  assert.deepEqual(removed.config.models.map((m) => m.id), ['deepseek-chat', 'mccodex-mc/deepseek-v4.1-flash']);
  assert.deepEqual(removed.removed.sort(), ['workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  assert.equal(removed.config.model, 'deepseek-chat');
  // a config without our entries is left untouched
  const untouched = removeHarnessModels(BASE_CONFIG);
  assert.deepEqual(untouched.config.models.map((m) => m.id), ['deepseek-chat', 'mccodex-mc/deepseek-v4.1-flash']);
  assert.equal(untouched.config.model, 'deepseek-chat');
});

test("a user's own `workbuddy/...` model is never claimed or removed (P3-4)", () => {
  const userModel = { id: 'workbuddy/my-model', name: 'My own workbuddy model', apiKey: 'my-own-key' };
  const userModelInherit = { id: 'workbuddy/inherited', name: 'inherits top-level key' };
  const config = {
    apiBase: 'https://api.example.com/v1',
    apiKey: 'top-level-key',
    model: 'workbuddy/my-model',
    models: [userModel, userModelInherit]
  };
  assert.equal(isLocalGatewayBase('http://127.0.0.1:41234/v1'), true);
  assert.equal(isLocalGatewayBase('https://api.example.com/v1'), false);
  assert.equal(isWorkbuddyHarnessModel(userModel), false);
  assert.equal(isWorkbuddyHarnessModel(userModelInherit), false);

  // merge 只追加我们自己的条目，用户的两个 workbuddy/* 都保留
  const merged = mergeHarnessConfig(config, { ...GW, models: MODELS });
  assert.deepEqual(merged.config.models.map((m) => m.id).sort(), [
    'workbuddy/deepseek-v4.1-flash',
    'workbuddy/glm-5.3',
    'workbuddy/inherited',
    'workbuddy/my-model'
  ]);
  assert.deepEqual(merged.removed, []);
  assert.equal(merged.config.model, 'workbuddy/my-model', 'user default model must not change');

  // 第二次合并替换我们自己的条目，用户模型依旧在
  const again = mergeHarnessConfig(merged.config, { ...GW, models: [MODELS[0]] });
  assert.deepEqual(again.removed.sort(), ['workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3']);
  assert.deepEqual(again.config.models.map((m) => m.id).sort(), [
    'workbuddy/deepseek-v4.1-flash',
    'workbuddy/inherited',
    'workbuddy/my-model'
  ]);

  // 取消接入：只摘掉我们注入的条目
  const unwired = removeHarnessModels(merged.config);
  assert.deepEqual(unwired.config.models.map((m) => m.id).sort(), ['workbuddy/inherited', 'workbuddy/my-model']);
});
