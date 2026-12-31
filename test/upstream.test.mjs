import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  UPSTREAM_PACKAGE,
  buildUpstreamMeta,
  compareVersions,
  countLines,
  extractPackageFiles,
  extractTar,
  isNewer,
  isValidVersion,
  pickRegistryMeta,
  planUpgrade,
  readUpstreamBundle,
  registryMetaUrl,
  sha256Base64,
  sha256Hex,
  sha512Base64,
  sha512Hex,
  snapshotDirName,
  verifyIntegrity
} from '../src/shared/upstream.js';

/** 构造一个最小 tar（ustar/老式 tar 均可），每个 entry = { name, content }。 */
function makeTar(entries) {
  const blocks = [];
  for (const { name, content } of entries) {
    const data = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024)); // end-of-archive
  return Buffer.concat(blocks);
}

function makeTgz(files) {
  return gzipSync(makeTar(files));
}

const FIXTURE_INDEX = [
  'export const WorkBuddyAuthPlugin = makePlugin(SITES.workbuddy)',
  'export const WorkBuddyAIAuthPlugin = makePlugin(SITES["workbuddy-ai"])',
  'export const _internal = {}'
].join('\n');

function fixtureTgz(version = '0.2.199', extraFiles = []) {
  return makeTgz([
    { name: 'package/index.mjs', content: `${FIXTURE_INDEX}\n` },
    { name: 'package/package.json', content: JSON.stringify({ name: UPSTREAM_PACKAGE, version, license: 'MIT' }, null, 2) },
    { name: 'package/README.md', content: '# readme\n' },
    ...extraFiles
  ]);
}

test('version comparison and upgrade planning', () => {
  assert.equal(compareVersions('0.2.104', '0.2.103'), 1);
  assert.equal(compareVersions('0.2.103', '0.2.104'), -1);
  assert.equal(compareVersions('0.2.104', '0.2.104'), 0);
  assert.equal(compareVersions('0.3.0', '0.2.999'), 1);
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1);
  assert.equal(compareVersions('0.2.5-rc.1', '0.2.5'), -1);
  assert.equal(compareVersions('v0.2.104', '0.2.103'), 1);

  assert.equal(isNewer('0.2.105', '0.2.104'), true);
  assert.equal(isNewer('0.2.104', '0.2.104'), false);
  assert.equal(isNewer('0.2.103', '0.2.104'), false);
  assert.equal(isNewer('0.2.104', null), true);

  const meta = { version: '0.2.105', tarball: 'https://x/y.tgz', integrity: 'sha512-abc' };
  assert.deepEqual(planUpgrade({ meta, currentVersion: '0.2.104' }), {
    update: true,
    reason: 'newer-available',
    latest: '0.2.105',
    current: '0.2.104'
  });
  assert.equal(planUpgrade({ meta, currentVersion: '0.2.105' }).update, false);
  assert.equal(planUpgrade({ meta, currentVersion: '0.2.105' }).reason, 'up-to-date');
  assert.equal(planUpgrade({ meta, currentVersion: '0.2.105', force: true }).update, true);
  assert.equal(planUpgrade({ meta, currentVersion: '' }).reason, 'not-vendored');

  assert.equal(isValidVersion('0.2.104'), true);
  assert.equal(isValidVersion('0.2.104-beta.1'), true);
  assert.equal(isValidVersion('../evil'), false);
  assert.equal(isValidVersion(''), false);
  assert.equal(snapshotDirName('0.2.104'), '0.2.104');
  assert.throws(() => snapshotDirName('../../etc'), /invalid upstream version/);
});

test('registry metadata parsing and URL building', () => {
  assert.equal(registryMetaUrl('latest', 'https://registry.npmjs.org'), 'https://registry.npmjs.org/@magpie-community%2Fopencode-workbuddy-auth/latest');
  assert.equal(
    registryMetaUrl('0.2.104', 'https://registry.npmmirror.com/'),
    'https://registry.npmmirror.com/@magpie-community%2Fopencode-workbuddy-auth/0.2.104'
  );

  const parsed = pickRegistryMeta({
    version: '0.2.104',
    dist: {
      tarball: 'https://registry.npmjs.org/@magpie-community/opencode-workbuddy-auth/-/opencode-workbuddy-auth-0.2.104.tgz',
      integrity: 'sha512-abc123==',
      shasum: 'deadbeef'
    }
  });
  assert.equal(parsed.version, '0.2.104');
  assert.equal(parsed.integrity, 'sha512-abc123==');
  assert.equal(parsed.shasum, 'deadbeef');

  assert.throws(() => pickRegistryMeta(null), /not an object/);
  assert.throws(() => pickRegistryMeta({ version: 'nope', dist: { tarball: 'https://x', integrity: 'sha512-a' } }), /valid version/);
  assert.throws(() => pickRegistryMeta({ version: '0.2.1', dist: { tarball: 'ftp://x', integrity: 'sha512-a' } }), /tarball/);
  assert.throws(() => pickRegistryMeta({ version: '0.2.1', dist: { tarball: 'https://x', integrity: 'md5-a' } }), /integrity/);
});

test('http integrity verification (sha512 / sha256, tamper detection)', () => {
  const buf = Buffer.from('the tarball bytes');
  const s512 = `sha512-${sha512Base64(buf)}`;
  const s256 = `sha256-${sha256Base64(buf)}`;
  assert.equal(verifyIntegrity(buf, s512), true);
  assert.equal(verifyIntegrity(buf, s256), true);
  assert.equal(verifyIntegrity(buf, `${s512} ${s256}`), true);
  assert.equal(verifyIntegrity(Buffer.from('tampered'), s512), false);
  assert.equal(verifyIntegrity(buf, 'sha512-wrong'), false);
  assert.equal(verifyIntegrity(buf, ''), false);
  assert.equal(verifyIntegrity(buf, 'md5-abc'), false);

  assert.equal(sha256Base64(buf).length, 44);
  assert.equal(sha512Hex(buf).length, 128);
  assert.equal(sha256Hex(buf).length, 64);
  assert.match(sha512Base64(buf), /^[A-Za-z0-9+/]+=*$/);
});

test('tar / tgz reader extracts the upstream files and reports line counts', () => {
  const tgz = fixtureTgz('0.2.199');
  const files = extractPackageFiles(tgz);
  assert.deepEqual(Object.keys(files).sort(), ['README.md', 'index.mjs', 'package.json']);
  assert.match(files['index.mjs'].toString('utf8'), /WorkBuddyAuthPlugin/);

  const bundle = readUpstreamBundle(tgz);
  assert.equal(bundle.pkg.version, '0.2.199');
  assert.equal(bundle.lines, countLines(`${FIXTURE_INDEX}\n`));
  assert.equal(bundle.lines, 3);
  assert.equal(bundle.bytes, Buffer.byteLength(`${FIXTURE_INDEX}\n`));
  assert.ok(bundle.pkgText.endsWith('\n'));

  // a tarball without index.mjs is rejected
  const broken = makeTgz([{ name: 'package/package.json', content: '{"version":"1.0.0"}' }]);
  assert.throws(() => readUpstreamBundle(broken), /no index\.mjs/);
  // truncated archive
  const tar = makeTar([{ name: 'package/index.mjs', content: 'x'.repeat(600) }]);
  assert.throws(() => extractTar(tar.subarray(0, 700)), /truncated tar entry/);
});

test('buildUpstreamMeta records provenance fields used by UPSTREAM.json / meta.json', () => {
  const meta = buildUpstreamMeta({
    version: '0.2.104',
    tarball: 'https://x/y.tgz',
    integrity: 'sha512-abc',
    fetchedAt: '2026-12-31T00:00:00.000Z',
    lines: 9217,
    bytes: 448748,
    sha256: 'a'.repeat(64),
    sha512: 'b'.repeat(128)
  });
  assert.equal(meta.name, UPSTREAM_PACKAGE);
  assert.equal(meta.version, '0.2.104');
  assert.equal(meta.license, 'MIT');
  assert.equal(meta.lines, 9217);
  assert.equal(meta.fetchedAt, '2026-12-31T00:00:00.000Z');
  assert.equal(meta.directory, 'packages/workbuddy');
  assert.equal(meta.repository, 'https://github.com/magpie-community/plugins');
});
