import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUpstreamManager } from '../src/main/upstreamManager.js';
import { smokeUpstream } from '../scripts/smoke-upstream.mjs';
import { makeRegistryFetch } from './fixtures.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const vendorIndex = join(root, 'vendor', 'upstream', 'index.mjs');
const vendorMeta = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'UPSTREAM.json'), 'utf8'));
const realIndexText = readFileSync(vendorIndex, 'utf8');

const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

async function withManager(fn, extra = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-upstream-'));
  try {
    const manager = createUpstreamManager({
      pluginDir: root,
      dataDir,
      logger: quietLogger,
      verifyModule: async (indexFile) => smokeUpstream(indexFile),
      ...extra
    });
    return await fn({ manager, dataDir });
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}

function writeSnapshot(dataDir, version, indexText, meta = {}) {
  const dir = join(dataDir, 'upstream-snapshots', version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.mjs'), indexText, 'utf8');
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify({ version, installedAt: new Date().toISOString(), lines: indexText.split('\n').length, bytes: Buffer.byteLength(indexText), ...meta }, null, 2),
    'utf8'
  );
  return dir;
}

test('defaults to the bundled vendor version and lists no snapshots', async () => {
  await withManager(async ({ manager }) => {
    const summary = manager.summary();
    assert.equal(summary.active.source, 'vendor');
    assert.equal(summary.active.version, vendorMeta.version);
    assert.equal(summary.vendor.version, vendorMeta.version);
    assert.deepEqual(summary.snapshots, []);
    assert.equal(manager.resolveActive().indexFile, vendorIndex);
  });
});

test('snapshot activate / rollback to vendor / rollback to older snapshot', async () => {
  await withManager(async ({ manager, dataDir }) => {
    writeSnapshot(dataDir, '0.2.199', realIndexText);
    writeSnapshot(dataDir, '0.2.200', realIndexText);

    let list = manager.listSnapshots();
    assert.deepEqual(list.map((s) => s.version), ['0.2.200', '0.2.199']);
    assert.ok(list.every((s) => s.active === false));

    const act1 = await manager.activate('0.2.199');
    assert.equal(act1.version, '0.2.199');
    assert.equal(manager.resolveActive().source, 'snapshot');
    assert.equal(manager.resolveActive().version, '0.2.199');
    assert.match(manager.resolveActive().indexFile, /0\.2\.199[\\/]index\.mjs$/);
    assert.equal(manager.listSnapshots().find((s) => s.version === '0.2.199').active, true);

    // 回滚到旧版本（切到另一个快照 = 上一版）
    await manager.activate('0.2.200');
    assert.equal(manager.resolveActive().version, '0.2.200');

    // 回到内置版
    await manager.activate('vendor');
    assert.equal(manager.resolveActive().source, 'vendor');
    assert.equal(manager.resolveActive().version, vendorMeta.version);
    assert.ok(manager.listSnapshots().every((s) => s.active === false));
  });
});

test('a broken snapshot is rejected and the previously active version is kept', async () => {
  await withManager(async ({ manager, dataDir }) => {
    writeSnapshot(dataDir, '0.2.199', realIndexText);
    await manager.activate('0.2.199');

    writeSnapshot(dataDir, '9.9.9', 'export const nothing = 1;\n');
    await assert.rejects(() => manager.activate('9.9.9'), /not usable|missing export|failed/i);
    assert.equal(manager.resolveActive().version, '0.2.199', 'active version must stay unchanged');
    assert.equal(manager.resolveActive().source, 'snapshot');

    await assert.rejects(() => manager.activate('0.0.0'), /not installed/);
  });
});

test('removing a snapshot is refused while it is active', async () => {
  await withManager(async ({ manager, dataDir }) => {
    writeSnapshot(dataDir, '0.2.199', realIndexText);
    writeSnapshot(dataDir, '0.2.200', realIndexText);
    await manager.activate('0.2.199');

    assert.throws(() => manager.removeSnapshot('0.2.199'), /active/);
    assert.equal(manager.removeSnapshot('0.2.200').removed, '0.2.200');
    assert.deepEqual(manager.listSnapshots().map((s) => s.version), ['0.2.199']);
    assert.equal(existsSync(join(dataDir, 'upstream-snapshots', '0.2.200')), false);
  });
});

test('checkLatest compares npm against vendor and active versions', async () => {
  const newer = makeRegistryFetch({ version: '0.2.500', indexText: realIndexText });
  await withManager(
    async ({ manager }) => {
      const res = await manager.checkLatest();
      assert.equal(res.latest, '0.2.500');
      assert.equal(res.vendorVersion, vendorMeta.version);
      assert.equal(res.updateAvailable, true);
      assert.equal(res.integrity, newer.integrity);
    },
    { fetchImpl: newer.fetchImpl }
  );

  const same = makeRegistryFetch({ version: vendorMeta.version, indexText: realIndexText });
  await withManager(
    async ({ manager }) => {
      const res = await manager.checkLatest();
      assert.equal(res.latest, vendorMeta.version);
      assert.equal(res.updateAvailable, false);
    },
    { fetchImpl: same.fetchImpl }
  );
});

test('install downloads, verifies sha512, smoke-checks and switches; integrity failure keeps the old version', async () => {
  const ok = makeRegistryFetch({ version: '0.2.198', indexText: realIndexText });
  await withManager(
    async ({ manager, dataDir }) => {
      const res = await manager.install('0.2.198');
      assert.equal(res.ok, true);
      assert.equal(res.version, '0.2.198');
      assert.equal(res.previous.source, 'vendor');
      assert.equal(manager.resolveActive().source, 'snapshot');
      assert.equal(manager.resolveActive().version, '0.2.198');

      const meta = JSON.parse(readFileSync(join(dataDir, 'upstream-snapshots', '0.2.198', 'meta.json'), 'utf8'));
      assert.equal(meta.version, '0.2.198');
      assert.equal(meta.integrity, ok.integrity);
      assert.match(meta.tarball, /^https:\/\//);
      assert.ok(meta.lines > 0);
      assert.ok(ok.calls.some((u) => u.endsWith('.tgz')));
    },
    { fetchImpl: ok.fetchImpl }
  );

  // integrity mismatch → rejected, no snapshot dir left, active stays vendor
  const bad = makeRegistryFetch({ version: '0.2.197', indexText: realIndexText, integrityOverride: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' });
  await withManager(
    async ({ manager, dataDir }) => {
      await assert.rejects(() => manager.install('0.2.197'), /integrity check failed/);
      assert.equal(manager.resolveActive().source, 'vendor');
      assert.deepEqual(manager.listSnapshots(), []);
      assert.equal(existsSync(join(dataDir, 'upstream-snapshots', '0.2.197')), false);
    },
    { fetchImpl: bad.fetchImpl }
  );

  // tarball HTTP failure → rejected, old version kept
  const failing = makeRegistryFetch({ version: '0.2.196', indexText: realIndexText, tarballStatus: 500 });
  await withManager(
    async ({ manager }) => {
      await assert.rejects(() => manager.install('0.2.196'), /tarball download failed/);
      assert.equal(manager.resolveActive().source, 'vendor');
    },
    { fetchImpl: failing.fetchImpl }
  );

  // upstream whose hooks are incomplete → smoke check fails → rejected and old version kept
  const brokenIndex = 'export const WorkBuddyAuthPlugin = async () => ({ config: async () => {} });\nexport const WorkBuddyAIAuthPlugin = WorkBuddyAuthPlugin;\n';
  const broken = makeRegistryFetch({ version: '0.2.195', indexText: brokenIndex });
  await withManager(
    async ({ manager, dataDir }) => {
      await assert.rejects(() => manager.install('0.2.195'), /failed instantiation check/);
      assert.equal(manager.resolveActive().source, 'vendor');
      assert.equal(existsSync(join(dataDir, 'upstream-snapshots', '0.2.195')), false);
    },
    { fetchImpl: broken.fetchImpl }
  );
});

test('importUpstream busts the ESM module cache per version', async () => {
  await withManager(async ({ manager }) => {
    const a = await manager.importUpstream(vendorIndex, '0.2.104');
    const b = await manager.importUpstream(vendorIndex, '0.2.105');
    assert.equal(typeof a.WorkBuddyAuthPlugin, 'function');
    assert.equal(typeof b.WorkBuddyAuthPlugin, 'function');
    assert.notEqual(a.WorkBuddyAuthPlugin, b.WorkBuddyAuthPlugin, 'each version must get a fresh module instance');
  });
});

test('importUpstream reuses the module instance for the same version/file and reloads only when it changes', async () => {
  await withManager(async ({ manager, dataDir }) => {
    const a = await manager.importUpstream(vendorIndex, '0.2.104');
    const b = await manager.importUpstream(vendorIndex, '0.2.104');
    assert.equal(a, b, 'same version and unchanged file must reuse the same module instance');
    assert.equal(a.WorkBuddyAuthPlugin, b.WorkBuddyAuthPlugin);

    // 切换快照 → 不同文件路径，必须是新实例
    writeSnapshot(dataDir, '0.2.104', realIndexText);
    const snapIndex = join(dataDir, 'upstream-snapshots', '0.2.104', 'index.mjs');
    const c = await manager.importUpstream(snapIndex, '0.2.104');
    assert.equal(typeof c.WorkBuddyAuthPlugin, 'function');
    assert.notEqual(c.WorkBuddyAuthPlugin, a.WorkBuddyAuthPlugin, 'a snapshot must get its own module instance');
    assert.equal(await manager.importUpstream(snapIndex, '0.2.104'), c);

    // 同版本但文件内容改变（mtime + size 变）→ 必须重新 import
    writeFileSync(snapIndex, `${realIndexText}\n// touched\n`, 'utf8');
    const d = await manager.importUpstream(snapIndex, '0.2.104');
    assert.notEqual(d.WorkBuddyAuthPlugin, c.WorkBuddyAuthPlugin, 'a changed file must be re-imported');
  });
});

test('vendor LICENSE and UPSTREAM.json carry the upstream attribution', async () => {
  const license = readFileSync(join(root, 'vendor', 'upstream', 'LICENSE'), 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 magpie-community contributors/);
  assert.equal(vendorMeta.name, '@magpie-community/opencode-workbuddy-auth');
  assert.equal(vendorMeta.license, 'MIT');
  assert.match(vendorMeta.integrity, /^sha512-/);
  assert.match(vendorMeta.tarball, /^https:\/\/registry\./);
  assert.ok(vendorMeta.lines > 1000);
  // vendor/upstream/package.json must agree with UPSTREAM.json
  const pkg = JSON.parse(readFileSync(join(root, 'vendor', 'upstream', 'package.json'), 'utf8'));
  assert.equal(pkg.version, vendorMeta.version);
  assert.equal(pkg.license, 'MIT');
  // the vendored index.mjs is a real file (copied, not a stub)
  assert.ok(realIndexText.includes('WorkBuddyAuthPlugin'));
});
