import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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


/** 已知可用快照：直接拷贝 vendored 上游。 */
function writeRealSnapshot(dataDir, version) {
  const dir = join(dataDir, 'upstream-snapshots', version);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'vendor', 'upstream', 'index.mjs'), join(dir, 'index.mjs'));
  copyFileSync(join(root, 'vendor', 'upstream', 'package.json'), join(dir, 'package.json'));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ version, installedAt: new Date().toISOString() }), 'utf8');
  return dir;
}

/**
 * 「自检通过但真实加载抛错」的 fixture 快照（P3-N1）：
 * 上游管理器在切换前会用只读 auth 视图实例化一次（verifyUpstreamModule）——第一次实例化成功；
 * 真正切换后 controller 再加载时（第二次实例化）抛错。用 globalThis 计数区分两次调用
 * （每个版本各自计数，互不干扰）。
 */
function writeLoadFailSnapshot(dataDir, version) {
  const dir = join(dataDir, 'upstream-snapshots', version);
  mkdirSync(dir, { recursive: true });
  const fixture = `// fixture: passes the instantiation self-check, throws on the real load
const VERSION = ${JSON.stringify(version)};
const counts = (globalThis.__wbLoadFailCounts ||= {});
export async function WorkBuddyAuthPlugin() {
  counts[VERSION] = (counts[VERSION] || 0) + 1;
  if (counts[VERSION] > 1) throw new Error('boom on real load ' + VERSION);
  return {
    config: async (config) => {
      config.provider ??= {};
      config.provider.workbuddy = {
        name: 'Fixture',
        npm: '@ai-sdk/openai-compatible',
        api: 'https://copilot.tencent.com/v2',
        models: { 'glm-5.3': { name: 'GLM-5.3', limit: { context: 1000, output: 100 } } }
      };
    },
    'chat.headers': async () => {},
    provider: { id: 'workbuddy', models: async (provider) => provider.models },
    auth: {
      provider: 'workbuddy',
      loader: async () => ({}),
      usage: async () => ({ error: 'not signed in', signIn: 'kept' }),
      checkin: async () => ({ outcome: 'failed', message: 'not signed in' }),
      same: () => undefined,
      methods: [{ type: 'api', label: 'WorkBuddy API key', placeholder: '' }],
      options: []
    }
  };
}
export const WorkBuddyAIAuthPlugin = WorkBuddyAuthPlugin;
`;
  writeFileSync(join(dir, 'index.mjs'), fixture, 'utf8');
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ version, installedAt: new Date().toISOString() }), 'utf8');
  return dir;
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
    // P3-5: gateway.json holds a local access token → must be 0600 on its own
    assert.equal(statSync(join(dataDir, 'gateway.json')).mode & 0o777, 0o600, 'gateway.json must be 0600');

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
    // 开关文案：英文原样保留 + 上游自带的中文（labels.zh / descriptions.zh）一起带出给渲染层
    const freeOnly = state.optionDefs.find((o) => o.key === 'free_only');
    assert.ok(freeOnly, 'free_only option must be present');
    assert.equal(freeOnly.label, 'Free models only');
    assert.equal(freeOnly.labelZh, '仅免费模型');
    assert.match(freeOnly.descriptionZh, /只列出/);
    for (const o of state.optionDefs) {
      assert.ok(o.labelZh && o.labelZh !== o.key, `${o.key} must carry a zh label`);
      assert.ok(o.descriptionZh, `${o.key} must carry a zh description`);
    }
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
    assert.equal(onDisk.version, 2);
    const entry = onDisk.accounts[onDisk.currentId];
    assert.equal(entry.auth.type, 'api');
    assert.equal(entry.auth.key, 'wb-api-key-for-test');

    const state = await controller.getState();
    assert.equal(state.signedIn, true);
    assert.equal(state.auth.type, 'api');
    assert.equal(state.auth.source, 'key');
    assert.equal(state.auth.accountId, '', 'API-key auth must not display a masked account id like AP***y');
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

test('controller: isolates the upstream state file per dataDir (OPENCODE_WORKBUDDY_STATE)', async () => {
  await withController(async ({ controller, dataDir }) => {
    assert.equal(process.env.OPENCODE_WORKBUDDY_STATE, join(dataDir, 'upstream-state.json'));
    assert.ok(controller.getCurrent(), 'upstream must be loaded after env is set');
    const state = await controller.getState();
    assert.equal(state.authExpired, false);
  });
});

test('controller: authExpired flips on signIn=expired / refused messages and clears on success or sign-in', async () => {
  await withController(async ({ controller, ctx }) => {
    const cur = controller.getCurrent();
    const hooks = cur.host.hooks;
    const origUsage = hooks.auth.usage;
    const origCheckin = hooks.auth.checkin;
    const origModels = hooks.provider.models;
    const refused = "WorkBuddy refused this account's sign-in (401); it refused the refresh token too (12153: invalid_grant: refresh token revoked); not sent to WorkBuddy: this account is held signed out until it is signed in again. Sign in to it again in magpie: Providers → WorkBuddy → this account's Sign in again.";
    try {
      controller.loginApiKey('wb-api-key-for-expiry-test');
      assert.equal((await controller.getState()).authExpired, false);
      ctx.events.length = 0;

      // usage 返回 signIn:'expired' → authExpired=true 且推送状态
      hooks.auth.usage = async () => ({ error: refused, signIn: 'expired' });
      const usage = await controller.getUsage();
      assert.equal(usage.signIn, 'expired');
      assert.equal((await controller.getState()).authExpired, true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(
        ctx.events.some((e) => e.channel === 'workbuddy:changed' && e.payload?.authExpired === true),
        'expired state must be pushed to the renderer'
      );

      // 重新登录会清掉 authExpired
      controller.loginApiKey('wb-api-key-for-expiry-test');
      assert.equal((await controller.getState()).authExpired, false);

      // checkin 返回含 held signed out 的文案 → authExpired=true
      hooks.auth.checkin = async () => ({ outcome: 'ineligible', message: refused });
      await controller.checkin();
      assert.equal((await controller.getState()).authExpired, true);

      // 成功签到 / 成功刷新额度（无 error）也会清掉
      controller.loginApiKey('wb-api-key-for-expiry-test');
      hooks.auth.checkin = async () => ({ outcome: 'claimed', credit: 1 });
      await controller.checkin();
      assert.equal((await controller.getState()).authExpired, false);

      hooks.auth.usage = async () => ({ error: refused, signIn: 'expired' });
      await controller.getUsage();
      assert.equal((await controller.getState()).authExpired, true);
      hooks.auth.usage = async () => ({ plan: 'Pro', windows: [], signIn: 'kept' });
      await controller.getUsage();
      assert.equal((await controller.getState()).authExpired, false);

      // listModels 拿到 refused 文案 → authExpired=true
      hooks.provider.models = async () => {
        throw new Error(refused);
      };
      await controller.listModels({ live: true, force: true });
      assert.equal((await controller.getState()).authExpired, true);
    } finally {
      hooks.auth.usage = origUsage;
      hooks.auth.checkin = origCheckin;
      hooks.provider.models = origModels;
    }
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

test('controller: cancelling a pending sign-in must not surface as a login error (P3-1)', async () => {
  await withController(async ({ controller, ctx }) => {
    const cur = controller.getCurrent();
    const methods = cur.host.hooks.auth.methods;
    const index = methods.findIndex((m) => m.type === 'oauth');
    assert.ok(index >= 0);

    // 模拟上游浏览器登录：callback 在 abort 时抛「This operation was aborted」
    const original = methods[index].authorize;
    let aborted = false;
    methods[index].authorize = async () => ({
      url: 'https://example.test/workbuddy-login',
      instructions: 'sign in',
      method: 'auto',
      async callback(_code, { signal } = {}) {
        await new Promise((resolve) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        });
        throw new Error('This operation was aborted');
      }
    });
    try {
      const started = await controller.startLogin({ index });
      assert.equal(started.started, true);
      assert.equal((await controller.getState()).login.pending, true);

      controller.cancelLogin();
      // 给被 abort 的 callback 一点时间跑完它的 catch/finally
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(aborted, true, 'callback should have received the abort signal');

      const login = (await controller.getState()).login;
      assert.equal(login.pending, false);
      assert.equal(login.error, '', 'a cancelled sign-in must not be reported as an error');
      assert.equal(login.cancelled, true);
      assert.equal(controller.authStore.getAuth(), null, 'cancel must not store any auth');
    } finally {
      methods[index].authorize = original;
    }
  });
});

test('controller: a broken active snapshot falls back to bundled vendor on boot and resets the pointer (P3-7)', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-snap-'));
  const ctx = createFakeCtx();
  const snapDir = join(dataDir, 'upstream-snapshots', '9.9.9');
  mkdirSync(snapDir, { recursive: true });
  writeFileSync(
    join(snapDir, 'index.mjs'),
    'export const WorkBuddyAuthPlugin = async () => ({ config: async () => {} });\nexport const WorkBuddyAIAuthPlugin = WorkBuddyAuthPlugin;\n',
    'utf8'
  );
  writeFileSync(join(snapDir, 'meta.json'), JSON.stringify({ version: '9.9.9', installedAt: new Date().toISOString() }), 'utf8');
  writeFileSync(join(dataDir, 'upstream-active.json'), JSON.stringify({ version: '9.9.9' }), 'utf8');

  const controller = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
  try {
    const info = await controller.init();
    assert.ok(info.port > 0, 'controller must still boot');
    const state = await controller.getState();
    const vendorMeta = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'UPSTREAM.json'), 'utf8'));
    assert.equal(state.upstream.active.source, 'vendor');
    assert.equal(state.upstream.active.version, vendorMeta.version);
    assert.ok(state.models.length > 0);
    // the bad pointer was reset so the next boot is clean
    const pointer = JSON.parse(readFileSync(join(dataDir, 'upstream-active.json'), 'utf8'));
    assert.equal(pointer.version, null);
  } finally {
    await controller.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('controller: activating a broken snapshot keeps the previous upstream and a reloadable state (P3-7)', async () => {
  await withController(async ({ controller, dataDir }) => {
    const vendorMeta = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'UPSTREAM.json'), 'utf8'));
    // 1) good snapshot (copy of the vendored upstream) → activate works & reloads
    const goodVersion = '0.2.190';
    const goodDir = join(dataDir, 'upstream-snapshots', goodVersion);
    mkdirSync(goodDir, { recursive: true });
    copyFileSync(join(root, 'vendor', 'upstream', 'index.mjs'), join(goodDir, 'index.mjs'));
    copyFileSync(join(root, 'vendor', 'upstream', 'package.json'), join(goodDir, 'package.json'));
    writeFileSync(join(goodDir, 'meta.json'), JSON.stringify({ version: goodVersion, installedAt: new Date().toISOString() }), 'utf8');

    const activated = await controller.upstreamActivate(goodVersion);
    assert.equal(activated.version, goodVersion);
    assert.equal((await controller.getState()).upstream.active.version, goodVersion);
    assert.ok((await controller.getState()).models.length > 0);

    // 2) broken snapshot → activate rejects, active stays on the previous good snapshot
    const badDir = join(dataDir, 'upstream-snapshots', '9.9.8');
    mkdirSync(badDir, { recursive: true });
    writeFileSync(
      join(badDir, 'index.mjs'),
      'export const WorkBuddyAuthPlugin = async () => ({ config: async () => {} });\nexport const WorkBuddyAIAuthPlugin = WorkBuddyAuthPlugin;\n',
      'utf8'
    );
    writeFileSync(join(badDir, 'meta.json'), JSON.stringify({ version: '9.9.8', installedAt: new Date().toISOString() }), 'utf8');
    await assert.rejects(() => controller.upstreamActivate('9.9.8'), /not usable|failed instantiation/i);
    const after = await controller.getState();
    assert.equal(after.upstream.active.version, goodVersion, 'a failed switch must keep the previous version');
    assert.ok(after.models.length > 0);

    // 3) switching to a valid snapshot whose module fails to load later (pointer forced) → reloadHost
    //    falls back to vendor instead of leaving the plugin dead
    controller.upstream.resetToVendor();
    await controller.reloadHost();
    assert.equal((await controller.getState()).upstream.active.source, 'vendor');
    assert.equal((await controller.getState()).upstream.active.version, vendorMeta.version);
  });
});

test('controller: a snapshot that passes self-check but fails on real load is reported as failure and keeps the previous snapshot (P3-N1)', async () => {
  await withController(async ({ controller, dataDir }) => {
    const vendorMeta = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'UPSTREAM.json'), 'utf8'));
    // 上一个可用快照（真实 vendored 上游）
    const goodVersion = '0.2.190';
    writeRealSnapshot(dataDir, goodVersion);
    await controller.upstreamActivate(goodVersion);
    assert.equal((await controller.getState()).upstream.active.version, goodVersion);

    // 目标快照：自检通过，真实加载抛错
    writeLoadFailSnapshot(dataDir, '0.2.191');
    await assert.rejects(
      () => controller.upstreamActivate('0.2.191'),
      /activating 0\.2\.191 failed \(kept 0\.2\.190\): .*boom on real load 0\.2\.191/
    );

    // 面板状态：active 必须还是上一个快照（不是 vendor），模型仍是真实上游的 17 个
    const state = await controller.getState();
    assert.equal(state.upstream.active.source, 'snapshot');
    assert.equal(state.upstream.active.version, goodVersion);
    assert.ok(state.models.length >= 10, `expected the previous snapshot's models, got ${state.models.length}`);
    assert.notEqual(state.upstream.active.version, vendorMeta.version);
    // 运行中的 host 与指针文件都与 active 一致
    assert.equal(controller.getCurrent().info.version, goodVersion);
    const pointer = JSON.parse(readFileSync(join(dataDir, 'upstream-active.json'), 'utf8'));
    assert.equal(pointer.version, goodVersion);
  });
});

test('controller: when reverting to the previous snapshot also fails to load, recovery forces the bundled vendor (P3-N1)', async () => {
  await withController(async ({ controller, dataDir }) => {
    const vendorMeta = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'UPSTREAM.json'), 'utf8'));
    // 上一个快照与目标快照都是「自检过、真实加载炸」
    writeLoadFailSnapshot(dataDir, '0.2.192');
    writeLoadFailSnapshot(dataDir, '0.2.193');
    // 模拟指针本来停在 0.2.192（上一次运行留下的）
    writeFileSync(join(dataDir, 'upstream-active.json'), JSON.stringify({ version: '0.2.192' }), 'utf8');

    await assert.rejects(
      () => controller.upstreamActivate('0.2.193'),
      /activating 0\.2\.193 failed \(kept vendor\): .*boom on real load 0\.2\.193/
    );

    // 回退到 0.2.192 也失败 → 强制落回 vendor；指针复位为 null；当前 host 是 vendor
    const state = await controller.getState();
    assert.equal(state.upstream.active.source, 'vendor');
    assert.equal(state.upstream.active.version, vendorMeta.version);
    assert.ok(state.models.length >= 10);
    assert.equal(controller.getCurrent().info.version, vendorMeta.version);
    const pointer = JSON.parse(readFileSync(join(dataDir, 'upstream-active.json'), 'utf8'));
    assert.equal(pointer.version, null);
  });
});
