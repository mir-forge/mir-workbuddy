import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authLockFileName, createWorkBuddyHost, validateHooks, pickPluginFactory } from '../src/main/shim.js';
import { accountFingerprint, createAuthStore } from '../src/main/authStore.js';
import { modelsFromProviderConfig } from '../src/shared/models.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const vendorIndex = join(root, 'vendor', 'upstream', 'index.mjs');

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-shim-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('shim instantiates the vendored upstream with a complete hook set and models', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  assert.equal(typeof mod.WorkBuddyAuthPlugin, 'function');
  assert.equal(typeof mod.WorkBuddyAIAuthPlugin, 'function');
  assert.equal(pickPluginFactory(mod, 'workbuddy'), mod.WorkBuddyAuthPlugin);
  assert.equal(pickPluginFactory(mod, 'workbuddy-ai'), mod.WorkBuddyAIAuthPlugin);

  await withTempDir(async (dir) => {
    const authStore = createAuthStore({ dir });
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}) });
    validateHooks(host.hooks);

    for (const key of ['config', 'chat.headers', 'provider', 'auth']) {
      assert.ok(key in host.hooks, `hooks should expose ${key}`);
    }
    assert.equal(host.siteId, 'workbuddy');

    // config() hook produces the provider + models
    const cfg = { provider: {} };
    await host.hooks.config(cfg);
    const provider = cfg.provider.workbuddy;
    assert.ok(provider, 'config() should write config.provider.workbuddy');
    assert.equal(provider.name, 'WorkBuddy');
    assert.equal(provider.npm, '@ai-sdk/openai-compatible');
    assert.match(provider.api, /\/v2$/);

    const { models, unsupported } = modelsFromProviderConfig(provider);
    assert.ok(models.length > 0, 'config() should yield at least one compatible model');
    assert.ok(models.some((m) => m.id === 'deepseek-v4.1-flash'));
    assert.ok(unsupported.every((m) => m.compatible === false));

    // auth surface
    assert.ok(Array.isArray(host.hooks.auth.methods));
    assert.ok(host.hooks.auth.methods.length >= 3);
    assert.ok(host.hooks.auth.methods.some((m) => m.type === 'api'));
    assert.equal(typeof host.hooks.auth.loader, 'function');
    assert.equal(typeof host.hooks.auth.usage, 'function');
    assert.equal(typeof host.hooks.auth.checkin, 'function');
    assert.ok(Array.isArray(host.hooks.auth.options));

    // chat.headers writes the session header
    const out = { headers: {} };
    await host.hooks['chat.headers']({ model: { providerID: 'workbuddy' }, sessionID: 'sess-123' }, out);
    assert.equal(out.headers['x-magpie-workbuddy-session'], 'sess-123');

    // loader with no auth → empty object (host should answer 401)
    const loader = await host.hooks.auth.loader(host.getAuth);
    assert.deepEqual(loader, {});

    // usage / checkin without auth give the upstream's own words
    const usage = await host.hooks.auth.usage(host.getAuth);
    assert.equal(usage.error, 'not signed in');
    const checkin = await host.hooks.auth.checkin(host.getAuth);
    assert.equal(checkin.outcome, 'failed');

    // provider.models without auth falls back to the bundled table
    const table = await host.hooks.provider.models(provider, { auth: undefined });
    assert.ok(table && typeof table === 'object');
    assert.ok(Object.keys(table).length > 0);
  });
});

test('client.auth.set / lock persist through the auth store and never leak tokens in logs', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const lines = [];
    const logger = {
      debug: (...args) => lines.push(args.join(' ')),
      info: (...args) => lines.push(args.join(' ')),
      warn: (...args) => lines.push(args.join(' ')),
      error: (...args) => lines.push(args.join(' '))
    };
    const authStore = createAuthStore({ dir, logger });
    authStore.load();
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}), logger });

    const renewed = {
      type: 'oauth',
      access: 'ACCESS-TOKEN-abcdef1234567890',
      refresh: 'REFRESH-TOKEN-zyxwvu0987654321',
      expires: Date.now() + 3600_000,
      uid: 'uid-123',
      accountId: 'tester'
    };
    await host.client.auth.set({ path: { id: 'workbuddy' }, body: renewed });
    assert.deepEqual(authStore.getAuth(), renewed);

    // lock passes the stored auth to fn
    let seen = null;
    await host.client.auth.lock({ path: { id: 'workbuddy' } }, async (stored) => {
      seen = stored;
    });
    assert.equal(seen.access, renewed.access);

    // app.log goes through redaction
    await host.client.app.log({
      body: { service: 'workbuddy', level: 'info', message: `token Bearer ${renewed.access} was refused` }
    });
    const joined = lines.join('\n');
    assert.ok(!joined.includes(renewed.access), 'access token must not appear in logs');
    assert.ok(!joined.includes(renewed.refresh), 'refresh token must not appear in logs');
    assert.ok(joined.includes('WorkBuddy') || joined.includes('token') || joined.includes('[workbuddy-upstream]'));
  });
});

test('client.auth.lock serializes across host instances, re-reads auth from disk and uses a per-account lock file', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const storeA = createAuthStore({ dir });
    const storeB = createAuthStore({ dir });
    storeA.load();
    storeB.load();
    const opts = { mod, siteId: 'workbuddy', getOptions: () => ({}), lockTimeoutMs: 1500, lockRetryMs: 10 };
    const hostA = await createWorkBuddyHost({ ...opts, authStore: storeA });
    const hostB = await createWorkBuddyHost({ ...opts, authStore: storeB });

    // 外部（另一个实例）写入新的 auth：锁回调里必须拿到磁盘最新值
    const bodyB = { type: 'oauth', access: 'access-from-host-b', refresh: 'refresh-from-host-b', expires: Date.now() + 3600_000, accountId: 'tester' };
    await hostB.client.auth.set({ path: { id: 'workbuddy' }, body: bodyB });
    const lockPath = join(dir, authLockFileName(accountFingerprint(bodyB)));
    let seen = null;
    await hostA.client.auth.lock({ path: { id: 'workbuddy' } }, async (stored) => {
      seen = stored;
    });
    assert.equal(seen.access, 'access-from-host-b', 'lock callback must read the latest auth from disk');

    // 两个 host 实例并发 lock 必须串行
    const events = [];
    let active = 0;
    let maxActive = 0;
    const run = (name, host) =>
      host.client.auth.lock({ path: { id: 'workbuddy' } }, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${name}`);
        assert.ok(existsSync(lockPath), 'the per-account lock file must exist while the lock is held');
        await new Promise((resolve) => setTimeout(resolve, 25));
        events.push(`end:${name}`);
        active -= 1;
      });
    const p1 = run('A', hostA);
    const p2 = run('B', hostB);
    await Promise.all([p1, p2]);
    assert.equal(maxActive, 1, 'two host instances in one process must be serialized');
    assert.deepEqual(events, ['start:A', 'end:A', 'start:B', 'end:B']);
    assert.equal(existsSync(lockPath), false, 'the per-account lock file must be released after the lock');
  });
});

test('client.auth.lock waits on a foreign lock file, degrades after timeout and takes over stale locks', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const warnings = [];
    const logger = {
      debug: () => {},
      info: () => {},
      warn: (...args) => warnings.push(args.join(' '))
    };
    const authStore = createAuthStore({ dir });
    authStore.load();
    // 未登录任何账号时使用 legacy 的 auth.lock（与旧版本一致）
    authStore.setAuth({ type: 'oauth', access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 3600_000, accountId: 'tester' });
    const host = await createWorkBuddyHost({
      mod,
      siteId: 'workbuddy',
      authStore,
      getOptions: () => ({}),
      logger,
      lockTimeoutMs: 120,
      lockRetryMs: 20,
      lockStaleMs: 5000
    });
    const lockPath = join(dir, authLockFileName(authStore.currentAccountId()));
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'foreign-owner', at: Date.now() }), { encoding: 'utf8', mode: 0o600 });

    const started = Date.now();
    let ran = false;
    await host.client.auth.lock({ path: { id: 'workbuddy' } }, async () => {
      ran = true;
    });
    const elapsed = Date.now() - started;
    assert.equal(ran, true, 'a busy foreign lock must not block the sign-in: degrade and run fn');
    assert.ok(elapsed >= 100, `expected to wait before degrading (waited ${elapsed}ms)`);
    assert.ok(warnings.some((line) => /\.lock/.test(line)), 'degrading must be logged');
    assert.equal(existsSync(lockPath), true, 'a foreign lock file must not be deleted');

    // 过期锁：接管并正常释放
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    await host.client.auth.lock({ path: { id: 'workbuddy' } }, async () => {});
    assert.equal(existsSync(lockPath), false, 'a stale lock must be taken over and released');
  });
});

test('client.auth.lock with no account signed in uses the legacy auth.lock file', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const authStore = createAuthStore({ dir });
    authStore.load();
    assert.equal(authStore.currentAccountId(), null, 'no account is signed in yet');
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}) });

    let sawLegacyLock = false;
    let stored = 'unset';
    await host.client.auth.lock({ path: { id: 'workbuddy' } }, async (auth) => {
      sawLegacyLock = existsSync(join(dir, 'auth.lock'));
      stored = auth;
    });
    assert.equal(sawLegacyLock, true, 'without any account the lock file must stay auth.lock');
    assert.equal(stored, undefined, 'no account signed in → the lock callback gets no auth');
    assert.equal(existsSync(join(dir, 'auth.lock')), false, 'the legacy lock file must be released');
    // 没有账号时不会凭空造出按账号的锁文件
    const files = readdirSync(dir).filter((f) => /^auth\..+\.lock$/.test(f));
    assert.deepEqual(files, [], 'no per-account lock file should be created when no account exists');
  });
});

test('client.app.log appends redacted timestamped lines to upstream.log and caps its size', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const authStore = createAuthStore({ dir });
    authStore.load();
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}) });
    const secret = 'super-secret-token-value-1234567890';
    await host.client.app.log({
      body: { service: 'workbuddy', level: 'info', message: `renewed the WorkBuddy sign-in: a new access token (Bearer ${secret})` }
    });
    await host.client.app.log({
      body: { service: 'workbuddy', level: 'error', message: 'saving the renewed WorkBuddy sign-in: disk full; tried again at its next use' }
    });
    await host.client.app.log({
      body: { service: 'workbuddy', level: 'warn', message: 'it refused the refresh token too (12153: invalid_grant: refresh token revoked)' }
    });
    const logFile = join(dir, 'upstream.log');
    const text = readFileSync(logFile, 'utf8');
    assert.ok(text.includes('renewed the WorkBuddy sign-in'));
    assert.ok(text.includes('saving the renewed WorkBuddy sign-in'));
    assert.ok(text.includes('refused the refresh token'));
    assert.ok(!text.includes(secret), 'upstream.log must never contain token plaintext');
    assert.match(text, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/m, 'each line must carry a timestamp');
    assert.equal(statSync(logFile).mode & 0o777, 0o600, 'upstream.log must be 0600');

    // 超过 200KB 上限后滚动裁剪，保留最新行
    writeFileSync(logFile, 'x'.repeat(210 * 1024), 'utf8');
    await host.client.app.log({ body: { level: 'info', message: 'renewed after rotation' } });
    assert.ok(statSync(logFile).size <= 200 * 1024, 'upstream.log must stay under 200KB');
    assert.ok(readFileSync(logFile, 'utf8').includes('renewed after rotation'));
  });
});

test('validateHooks rejects an upstream whose contract changed', () => {
  assert.throws(() => validateHooks(null), /no hooks/);
  assert.throws(() => validateHooks({ config: async () => {} }), /missing/);
  assert.throws(
    () => validateHooks({ config: async () => {}, 'chat.headers': async () => {}, provider: { models: async () => ({}) }, auth: {} }),
    /auth\.loader/
  );
});

test('the AI site plugin also instantiates (id workbuddy-ai)', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const authStore = createAuthStore({ dir });
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy-ai', authStore, getOptions: () => ({}) });
    assert.equal(host.siteId, 'workbuddy-ai');
    const provider = await host.readProviderConfig();
    assert.match(provider.api, /\/v2$/);
    const { models } = modelsFromProviderConfig(provider);
    assert.ok(models.length > 0);
  });
});
