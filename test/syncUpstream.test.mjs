/**
 * scripts/sync-upstream.mjs 的离线测试（P2-2）。
 *
 * 用本地 fixture registry（可篡改 tarball / 篡改 integrity / 篡改 package.json 版本）验证：
 *   - 篡改过的 tarball 必须被 sha512 校验拦下，vendor **一个字节都不动**；
 *   - 正常升级成功落盘，UPSTREAM.json 记全 provenance；
 *   - 冒烟自检失败 → vendor 回滚到同步前；--no-test 可跳过；
 *   - --check / 已是最新 不改任何文件。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageTgz, makeTgz } from './fixtures.mjs';
import { parseArgs, runSync } from '../scripts/sync-upstream.mjs';

const silentLogger = { log: () => {}, warn: () => {}, error: () => {} };
const OLD_INDEX = '// old vendored upstream\nexport const WorkBuddyAuthPlugin = () => ({})\n';
const NEW_INDEX = '// new upstream\nexport const WorkBuddyAuthPlugin = () => ({})\nexport const WorkBuddyAIAuthPlugin = () => ({})\n';

function sha512(b64 = true) {
  return (buf) => createHash('sha512').update(buf).digest(b64 ? 'base64' : 'hex');
}

function seedVendor(dir, { version = '0.2.100', indexText = OLD_INDEX } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.mjs'), indexText, 'utf8');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: '@magpie-community/opencode-workbuddy-auth', version, license: 'MIT' }, null, 2),
    'utf8'
  );
  writeFileSync(
    join(dir, 'UPSTREAM.json'),
    JSON.stringify({ name: '@magpie-community/opencode-workbuddy-auth', version, integrity: 'sha512-old', lines: 2 }, null, 2),
    'utf8'
  );
  writeFileSync(join(dir, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 magpie-community contributors\n', 'utf8');
  return {
    dir,
    indexPath: join(dir, 'index.mjs'),
    metaPath: join(dir, 'UPSTREAM.json'),
    snapshot() {
      return {
        index: readFileSync(join(dir, 'index.mjs'), 'utf8'),
        pkg: readFileSync(join(dir, 'package.json'), 'utf8'),
        meta: readFileSync(join(dir, 'UPSTREAM.json'), 'utf8')
      };
    }
  };
}

/**
 * 假 registry：metadata + tarball 都从本地 fixture 出。
 * 可以分别控制「metadata 里的 integrity」与「真正下发的 tarball 字节」，用来造篡改场景。
 */
function makeRegistry({ version = '0.2.200', indexText = NEW_INDEX, metaIntegrity = null, servedTgz = null, pkgVersion = null } = {}) {
  const cleanTgz = packageTgz({ version: pkgVersion ?? version, indexText });
  const integrity = metaIntegrity || `sha512-${sha512()(cleanTgz)}`;
  const served = servedTgz || cleanTgz;
  const calls = [];
  const meta = { version, dist: { tarball: `https://stub.local/opencode-workbuddy-auth-${version}.tgz`, integrity } };
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('.tgz')) {
      return new Response(served, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    return new Response(JSON.stringify(meta), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, cleanTgz, integrity, meta, calls };
}

async function withVendor(fn) {
  const base = await mkdtemp(join(tmpdir(), 'mir-workbuddy-sync-'));
  const vendorDir = join(base, 'vendor-upstream');
  try {
    return await fn({ base, vendorDir });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('parseArgs understands --version / --check / --force / --no-test and rejects junk', () => {
  assert.deepEqual(parseArgs([]), { version: '', check: false, force: false, test: true, help: false });
  assert.equal(parseArgs(['--version', '0.2.104']).version, '0.2.104');
  assert.equal(parseArgs(['-v', '0.2.104']).version, '0.2.104');
  assert.equal(parseArgs(['--check']).check, true);
  assert.equal(parseArgs(['--force']).force, true);
  assert.equal(parseArgs(['--no-test']).test, false);
  assert.equal(parseArgs(['--help']).help, true);
  assert.throws(() => parseArgs(['--version']), /needs a value/);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
});

test('a tampered tarball is rejected by the sha512 gate and leaves vendor untouched', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();

    // 诚实 registry 的 integrity 是给干净 tarball 的，但下发的 tarball 被改过
    const clean = packageTgz({ version: '0.2.200', indexText: NEW_INDEX });
    const tampered = packageTgz({ version: '0.2.200', indexText: NEW_INDEX + '// injected by attacker\n' });
    assert.notEqual(clean.toString('base64'), tampered.toString('base64'));
    const registry = makeRegistry({
      version: '0.2.200',
      metaIntegrity: `sha512-${sha512()(clean)}`,
      servedTgz: tampered
    });

    let smokeCalled = false;
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      runSmoke: () => {
        smokeCalled = true;
      },
      logger: silentLogger
    });

    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.equal(res.stage, 'verify');
    assert.match(res.error, /integrity/);
    assert.equal(smokeCalled, false, 'must never reach the smoke step with a tampered tarball');
    assert.deepEqual(vendor.snapshot(), before, 'vendor must stay byte-identical after an integrity failure');
  });
});

test('an integrity digest that is not sha512 / is garbage is also rejected', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();
    const registry = makeRegistry({ version: '0.2.200', metaIntegrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' });
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      logger: silentLogger
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'verify');
    assert.deepEqual(vendor.snapshot(), before);
  });
});

test('a tarball whose package.json version disagrees with the registry is rejected', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();
    // metadata 声称 0.2.200，但 tarball 里的 package.json 写的是 0.2.199（integrity 对得上）
    const registry = makeRegistry({ version: '0.2.200', pkgVersion: '0.2.199' });
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      logger: silentLogger
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'verify');
    assert.match(res.error, /不一致|disagree|0\.2\.199/);
    assert.deepEqual(vendor.snapshot(), before);
  });
});

test('a clean upgrade writes vendor, updates UPSTREAM.json provenance and runs the smoke check', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const registry = makeRegistry({ version: '0.2.200', indexText: NEW_INDEX });
    const smokeCalls = [];
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      runSmoke: (indexFile, ctx) => {
        smokeCalls.push({ indexFile, version: ctx.version });
      },
      now: () => '2026-12-31T00:00:00.000Z',
      logger: silentLogger
    });

    assert.equal(res.ok, true, res.error);
    assert.equal(res.action, 'synced');
    assert.equal(res.version, '0.2.200');
    assert.equal(res.previous, '0.2.100');
    assert.equal(res.linesAfter, NEW_INDEX.endsWith('\n') ? NEW_INDEX.split('\n').length - 1 : NEW_INDEX.split('\n').length);
    assert.ok(res.delta > 0);

    assert.equal(smokeCalls.length, 1);
    assert.equal(smokeCalls[0].version, '0.2.200');
    assert.equal(smokeCalls[0].indexFile, join(vendorDir, 'index.mjs'));

    const snap = vendor.snapshot();
    assert.equal(snap.index, NEW_INDEX);
    const meta = JSON.parse(snap.meta);
    assert.equal(meta.version, '0.2.200');
    assert.equal(meta.integrity, registry.integrity);
    assert.equal(meta.tarball, registry.meta.dist.tarball);
    assert.equal(meta.fetchedAt, '2026-12-31T00:00:00.000Z');
    assert.equal(meta.license, 'MIT');
    assert.equal(meta.sha256, createHash('sha256').update(Buffer.from(NEW_INDEX, 'utf8')).digest('hex'));
    assert.equal(meta.sha512, sha512(false)(Buffer.from(NEW_INDEX, 'utf8')));
    assert.equal(JSON.parse(snap.pkg).version, '0.2.200');
    // LICENSE was already there → kept as is
    assert.match(readFileSync(join(vendorDir, 'LICENSE'), 'utf8'), /magpie-community contributors/);
    assert.ok(registry.calls.some((u) => u.endsWith('.tgz')));
  });
});

test('a failing smoke check rolls the vendor directory back to the previous version', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();
    const registry = makeRegistry({ version: '0.2.200', indexText: NEW_INDEX });
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      runSmoke: () => {
        throw new Error('smoke test failed (exit 1)');
      },
      logger: silentLogger
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.equal(res.stage, 'smoke');
    assert.equal(res.restored, true);
    assert.match(res.error, /smoke test failed/);
    assert.deepEqual(vendor.snapshot(), before, 'vendor must be restored to the pre-sync content');
  });
});

test('--no-test skips the smoke hook; --check and up-to-date never write', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();

    // --check: reports the update, touches nothing
    const registry = makeRegistry({ version: '0.2.200', indexText: NEW_INDEX });
    const check = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      check: true,
      logger: silentLogger
    });
    assert.equal(check.ok, true);
    assert.equal(check.action, 'check');
    assert.equal(check.update, true);
    assert.equal(check.latest, '0.2.200');
    assert.equal(check.current, '0.2.100');
    assert.deepEqual(vendor.snapshot(), before);

    // same version → skip
    const same = await runSync({
      fetchImpl: makeRegistry({ version: '0.2.100', indexText: OLD_INDEX }).fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      logger: silentLogger
    });
    assert.equal(same.ok, true);
    assert.equal(same.action, 'skip');
    assert.equal(same.reason, 'up-to-date');
    assert.deepEqual(vendor.snapshot(), before);

    // --no-test: syncs but never calls runSmoke
    let smokeCalled = false;
    const synced = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      test: false,
      runSmoke: () => {
        smokeCalled = true;
      },
      logger: silentLogger
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.action, 'synced');
    assert.equal(smokeCalled, false);
    assert.equal(vendor.snapshot().index, NEW_INDEX);
  });
});

test('registry failures (all bases down) are reported without touching vendor', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();
    const res = await runSync({
      fetchImpl: async () => new Response('nope', { status: 503 }),
      registryBases: ['https://registry.npmjs.org', 'https://registry.npmmirror.com'],
      vendorDir,
      logger: silentLogger
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'registry');
    assert.match(res.error, /cannot read/);
    assert.deepEqual(vendor.snapshot(), before);
    assert.equal(existsSync(join(vendorDir, 'index.mjs')), true);
  });
});

test('a tarball missing index.mjs is rejected before any write', async () => {
  await withVendor(async ({ vendorDir }) => {
    const vendor = seedVendor(vendorDir);
    const before = vendor.snapshot();
    const brokenTgz = makeTgz([{ name: 'package/package.json', content: JSON.stringify({ name: 'x', version: '0.2.200' }) }]);
    const registry = makeRegistry({ version: '0.2.200', servedTgz: brokenTgz, metaIntegrity: `sha512-${sha512()(brokenTgz)}` });
    const res = await runSync({
      fetchImpl: registry.fetchImpl,
      registryBases: ['https://registry.npmjs.org'],
      vendorDir,
      logger: silentLogger
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'verify');
    assert.match(res.error, /no index\.mjs/);
    assert.deepEqual(vendor.snapshot(), before);
  });
});
