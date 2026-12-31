import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkBuddyHost, validateHooks, pickPluginFactory } from '../src/main/shim.js';
import { createAuthStore } from '../src/main/authStore.js';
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
