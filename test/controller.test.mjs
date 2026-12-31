import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authFromSignIn, createController } from '../src/main/controller.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

/** 一个足够 controller 用的假 MainPluginContext（不碰 Electron / 网络）。 */
function createFakeCtx() {
  const storeMap = new Map();
  const events = [];
  return {
    store: {
      get: (k) => storeMap.get(k),
      set: (k, v) => storeMap.set(k, v),
      delete: (k) => storeMap.delete(k)
    },
    ipc: {
      registerHandler: () => {},
      registerOn: () => {},
      send: (channel, payload) => events.push({ channel, payload })
    },
    paths: { userData: '', home: '', pluginsDir: '', pluginDir: root },
    shell: { openExternal: async () => {} },
    authWindow: { open: async () => ({ url: null, cancelled: true }) },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    events,
    storeMap
  };
}

async function withController(fn) {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-ctl-'));
  const ctx = createFakeCtx();
  const controller = createController({
    ctx,
    dataDir,
    pluginDir: root,
    fetchImpl: async () => {
      throw new Error('offline in tests');
    },
    logger: ctx.logger
  });
  try {
    const info = await controller.init();
    return await fn({ controller, ctx, dataDir, info });
  } finally {
    await controller.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
}

test('authFromSignIn builds a storeable oauth auth object', () => {
  const auth = authFromSignIn({
    type: 'success',
    access: 'a',
    refresh: 'r',
    expires: 123,
    accountId: 'Zhang San',
    uid: 'u-1',
    domain: 'acme.sso.copilot.tencent.com',
    enterpriseId: 'ent-9',
    source: 'desktop',
    plan: 'Pro'
  });
  assert.equal(auth.type, 'oauth');
  assert.equal(auth.access, 'a');
  assert.equal(auth.refresh, 'r');
  assert.equal(auth.expires, 123);
  assert.equal(auth.domain, 'acme.sso.copilot.tencent.com');
  assert.equal(auth.enterpriseId, 'ent-9');
  assert.equal(auth.source, 'desktop');
  assert.equal(auth.plan, 'Pro');
  // empty fields are dropped
  const minimal = authFromSignIn({ type: 'success', access: 'a', refresh: '', expires: 0 });
  assert.deepEqual(minimal, { type: 'oauth', access: 'a', refresh: '', expires: 0 });
});

test('controller boots: upstream loaded, gateway on loopback, models listed, state is token-free', async () => {
  await withController(async ({ controller, dataDir, info }) => {
    assert.ok(info.port > 0);
    assert.ok(existsSync(join(dataDir, 'gateway.json')));
    const gw = JSON.parse(readFileSync(join(dataDir, 'gateway.json'), 'utf8'));
    assert.equal(gw.port, info.port);
    assert.match(gw.apiKey, /^mir-workbuddy-gateway-[0-9a-f]+$/);

    const state = await controller.getState();
    assert.equal(state.site, 'workbuddy');
    assert.equal(state.signedIn, false);
    assert.equal(state.gateway.running, true);
    assert.equal(state.gateway.apiBase, `http://127.0.0.1:${info.port}/v1`);
    assert.ok(state.models.length > 0);
    assert.ok(state.models.every((m) => /\/v2\/?$/.test(m.apiUrl)));
    assert.ok(state.unsupportedModels.every((m) => m.compatible === false && m.reason));
    assert.deepEqual(state.selected.sort(), state.models.map((m) => m.id).sort());
    assert.ok(state.methods.some((m) => m.type === 'api'));
    assert.ok(state.methods.some((m) => m.type === 'oauth'));
    assert.ok(state.upstream.vendor.version);
    assert.equal(state.upstream.active.source, 'vendor');

    // the gateway actually answers /v1/models with the loopback apiKey
    const res = await fetch(`${state.gateway.apiBase}/models`, {
      headers: { authorization: `Bearer ${state.gateway.apiKey}` }
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.data.length > 0);
    assert.ok(json.data.some((m) => m.id === 'deepseek-v4.1-flash'));
    assert.ok(!json.data.some((m) => /^claude-/.test(m.id)));
  });
});

test('controller: api-key login persists 0600 auth, state hides the key, logout clears it', async () => {
  await withController(async ({ controller, dataDir }) => {
    controller.loginApiKey('wb-api-key-for-test');
    const authPath = join(dataDir, 'auth.json');
    assert.equal(statSync(authPath).mode & 0o777, 0o600);
    const onDisk = JSON.parse(readFileSync(authPath, 'utf8'));
    assert.equal(onDisk.auth.type, 'api');
    assert.equal(onDisk.auth.key, 'wb-api-key-for-test');

    const state = await controller.getState();
    assert.equal(state.signedIn, true);
    assert.equal(state.auth.type, 'api');
    assert.equal(state.auth.source, 'key');
    const serialized = JSON.stringify(state);
    assert.ok(!serialized.includes('wb-api-key-for-test'), 'IPC state must never expose the API key');

    assert.throws(() => controller.loginApiKey('   '), /empty/);
    // unknown option / api index misuse are rejected
    assert.throws(() => controller.setOption('nope', true), /unknown option/);
    await assert.rejects(() => controller.startLogin({ index: state.methods.find((m) => m.type === 'api').index }), /workbuddy:login:api/);

    controller.logout();
    assert.equal(controller.authStore.getAuth(), null);
    assert.equal(existsSync(authPath), false);
    assert.equal((await controller.getState()).signedIn, false);
  });
});

test('controller: options, selection and injected record persist through ctx.store', async () => {
  await withController(async ({ controller, ctx }) => {
    controller.setOption('free_only', true);
    assert.equal(ctx.storeMap.get('options').free_only, true);

    controller.setSelectedModelIds(['glm-5.3', 'glm-5.3', 'deepseek-v4.1-flash']);
    assert.deepEqual(controller.setSelectedModelIds(['glm-5.3']).length, 1);
    assert.deepEqual(controller.selectedModelIds([{ id: 'glm-5.3' }, { id: 'hy3' }]), ['glm-5.3']);

    const rec = controller.recordInjected({ apiBase: 'http://127.0.0.1:9999/v1', modelIds: ['glm-5.3'] });
    assert.equal(rec.apiBase, 'http://127.0.0.1:9999/v1');
    const state = await controller.getState();
    assert.equal(state.injected.apiBase, 'http://127.0.0.1:9999/v1');
    assert.deepEqual(state.injected.modelIds, ['glm-5.3']);
  });
});

test('controller: usage and checkin report "not signed in" instead of failing hard', async () => {
  await withController(async ({ controller }) => {
    const usage = await controller.getUsage();
    assert.equal(usage.error, 'not signed in');
    const checkin = await controller.checkin();
    assert.equal(checkin.outcome, 'failed');
  });
});

test('controller: gateway reuse of the persisted port; a busy port falls back to a new one', async () => {
  // 1st boot: sticky port persisted
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-port-'));
  const ctx = createFakeCtx();
  const a = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
  const first = await a.init();
  await a.dispose();

  // 2nd boot: same port reused
  const b = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
  const second = await b.init();
  assert.equal(second.port, first.port);
  await b.dispose();

  // 3rd boot: hold the persisted port so the gateway has to pick a new one
  const net = await import('node:net');
  const blocker = net.createServer();
  await new Promise((resolveListen) => blocker.listen(first.port, '127.0.0.1', resolveListen));
  try {
    const c = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
    const third = await c.init();
    assert.notEqual(third.port, first.port);
    const persisted = JSON.parse(readFileSync(join(dataDir, 'gateway.json'), 'utf8'));
    assert.equal(persisted.port, third.port, 'new port must be persisted for the harness port-drift repair');
    assert.equal(persisted.apiKey, JSON.parse(readFileSync(join(dataDir, 'gateway.json'), 'utf8')).apiKey);
    await c.dispose();
  } finally {
    await new Promise((resolveClose) => blocker.close(resolveClose));
    await rm(dataDir, { recursive: true, force: true });
  }
});
