/**
 * 上游冒烟自检：用宿主垫片实例化 vendor/upstream/index.mjs（或指定路径），
 * 断言：导出两个插件函数、hook 集合完整、config() 能产出模型、未登录时 loader 返回 {}。
 *
 *   node scripts/smoke-upstream.mjs [index.mjs 路径] [--json]
 *
 * 退出码 0 = 通过，1 = 失败（sync-upstream 用它做升级门禁）。
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkBuddyHost, validateHooks } from '../src/main/shim.js';
import { createAuthStore } from '../src/main/authStore.js';
import { modelsFromProviderConfig } from '../src/shared/models.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

export async function smokeUpstream(indexFile) {
  const mod = await import(`${pathToFileURL(indexFile).href}?smoke=${Date.now()}`);
  const exports = Object.keys(mod);
  if (typeof mod.WorkBuddyAuthPlugin !== 'function') throw new Error(`missing export WorkBuddyAuthPlugin (got ${exports.join(', ')})`);
  if (typeof mod.WorkBuddyAIAuthPlugin !== 'function') throw new Error('missing export WorkBuddyAIAuthPlugin');

  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-smoke-'));
  try {
    const authStore = createAuthStore({ dir });
    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}) });
    validateHooks(host.hooks);
    const provider = await host.readProviderConfig();
    const { models, unsupported } = modelsFromProviderConfig(provider);
    if (!models.length) throw new Error('config() produced no OpenAI-compatible models');
    const loader = await host.hooks.auth.loader(host.getAuth);
    if (!loader || typeof loader.fetch === 'function') throw new Error('loader() must return {} when signed out');
    return {
      ok: true,
      exports,
      hooks: Object.keys(host.hooks),
      authMethods: host.hooks.auth.methods.map((m) => m.type),
      provider: { name: provider.name, api: provider.api, npm: provider.npm },
      models: models.length,
      unsupported: unsupported.length,
      modelIds: models.map((m) => m.id)
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const explicit = args.find((a) => !a.startsWith('--'));
  const indexFile = explicit ? resolve(explicit) : join(root, 'vendor', 'upstream', 'index.mjs');
  try {
    const res = await smokeUpstream(indexFile);
    if (json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`[smoke] ${indexFile}`);
      console.log(`  exports: ${res.exports.join(', ')}`);
      console.log(`  hooks: ${res.hooks.join(', ')}`);
      console.log(`  login methods: ${res.authMethods.join(', ')}`);
      console.log(`  provider: ${res.provider.name} · ${res.provider.api} · ${res.provider.npm}`);
      console.log(`  models: ${res.models} OpenAI-compatible, ${res.unsupported} unsupported`);
      console.log(`  model ids: ${res.modelIds.join(', ')}`);
      console.log('[smoke] OK');
    }
  } catch (err) {
    console.error(`[smoke] FAILED: ${err?.message || err}`);
    process.exit(1);
  }
}
