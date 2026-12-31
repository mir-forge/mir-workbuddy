/**
 * Pure helpers for following the upstream package
 * `@magpie-community/opencode-workbuddy-auth` (MIT, github.com/magpie-community/plugins
 * → packages/workbuddy).
 *
 * Everything in this file is offline-testable: version comparison, integrity
 * verification, npm registry metadata picking and a minimal tar.gz reader.
 * No network, no fs.
 */

import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const UPSTREAM_PACKAGE = '@magpie-community/opencode-workbuddy-auth';
export const UPSTREAM_REPO = 'https://github.com/magpie-community/plugins';
export const UPSTREAM_SUBDIR = 'packages/workbuddy';
export const UPSTREAM_LICENSE = 'MIT';

/** npm registry metadata endpoints, in order (国内直连 npmjs 不稳时回退 npmmirror). */
export const REGISTRY_BASES = [
  'https://registry.npmjs.org',
  'https://registry.npmmirror.com'
];

/** 上游包在 npm 上的 URL（`/` 需要编码成 %2F 才是 scoped 包的路径）。 */
export function registryMetaUrl(version = 'latest', base = REGISTRY_BASES[0]) {
  const pkg = UPSTREAM_PACKAGE.replace('/', '%2F');
  const suffix = version && version !== 'latest' ? encodeURIComponent(version) : 'latest';
  return `${base.replace(/\/+$/, '')}/${pkg}/${suffix}`;
}

/**
 * 解析 npm registry 的版本元数据为内部结构。非法输入直接抛错（让调用方保留旧版）。
 * @returns {{ version: string, tarball: string, integrity: string, shasum?: string }}
 */
export function pickRegistryMeta(meta) {
  if (!meta || typeof meta !== 'object') throw new Error('registry meta is not an object');
  const version = String(meta.version ?? '').trim();
  const tarball = String(meta?.dist?.tarball ?? '').trim();
  const integrity = String(meta?.dist?.integrity ?? '').trim();
  if (!/^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`registry meta has no valid version (got ${JSON.stringify(version)})`);
  }
  if (!/^https?:\/\//i.test(tarball)) throw new Error('registry meta has no valid dist.tarball');
  if (!/^sha512-[A-Za-z0-9+/=]+$/.test(integrity)) throw new Error('registry meta has no sha512 dist.integrity');
  return {
    version,
    tarball,
    integrity,
    ...(typeof meta?.dist?.shasum === 'string' && meta.dist.shasum ? { shasum: meta.dist.shasum } : {})
  };
}

/** 版本号拆成可比较的段（只支持 semver 主/次/修订 + 预发布标识，足够上游 0.2.x 用）。 */
function parseVersion(v) {
  const s = String(v ?? '').trim().replace(/^v/i, '');
  const [core, ...rest] = s.split('-');
  const parts = core.split('.').map((n) => {
    const num = Number.parseInt(n, 10);
    return Number.isFinite(num) ? num : 0;
  });
  while (parts.length < 3) parts.push(0);
  return { parts, prerelease: rest.join('-') };
}

/**
 * semver 比较：a > b → 1，a < b → -1，相等 → 0。
 * 预发布版本低于同号正式版（0.2.5-rc.1 < 0.2.5）。
 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa.parts[i] !== pb.parts[i]) return pa.parts[i] > pb.parts[i] ? 1 : -1;
  }
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease === pb.prerelease ? 0 : pa.prerelease > pb.prerelease ? 1 : -1;
}

export function isNewer(candidate, current) {
  if (!current) return true;
  return compareVersions(candidate, current) > 0;
}

export function isValidVersion(v) {
  return /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(String(v ?? '').trim());
}

/** `sha512-<base64>` / `sha256-<base64>` 校验；integrity 可含多个以空格分隔的摘要（取能算的那个）。 */
export function verifyIntegrity(buffer, integrity) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const entries = String(integrity ?? '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!entries.length) return false;
  for (const entry of entries) {
    const dash = entry.indexOf('-');
    if (dash <= 0) continue;
    const algo = entry.slice(0, dash).toLowerCase();
    const expected = entry.slice(dash + 1);
    if (algo !== 'sha512' && algo !== 'sha256' && algo !== 'sha384') continue;
    const digest = createHash(algo).update(buf).digest('base64');
    if (digest === expected) return true;
  }
  return false;
}

export function sha512Base64(buffer) {
  return createHash('sha512').update(buffer).digest('base64');
}

export function sha256Base64(buffer) {
  return createHash('sha256').update(buffer).digest('base64');
}

export function sha512Hex(buffer) {
  return createHash('sha512').update(buffer).digest('hex');
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function countLines(text) {
  if (!text) return 0;
  const s = String(text);
  return s.endsWith('\n') ? s.split('\n').length - 1 : s.split('\n').length;
}

function readCString(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function parseOctal(buf, start, length) {
  const text = readCString(buf, start, length).trim();
  if (!text) return 0;
  const num = Number.parseInt(text, 8);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

/**
 * 极简 tar 解包：只认普通文件（typeflag '0' 或 '\0'），支持 ustar 的 prefix 字段，
 * 跳过 pax/g 头与其他类型。返回 `{ 'package/index.mjs': Buffer, ... }`（去掉顶层目录）。
 */
export function extractTar(tarBuffer) {
  const buf = Buffer.isBuffer(tarBuffer) ? tarBuffer : Buffer.from(tarBuffer ?? []);
  const files = Object.create(null);
  let offset = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    // 全零块 = 归档结束
    if (header.every((byte) => byte === 0)) break;
    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const size = parseOctal(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) throw new Error(`truncated tar entry: ${name}`);
    if (typeflag === '0') {
      const full = prefix ? `${prefix}/${name}` : name;
      const rel = full.replace(/^\.\//, '').replace(/^[^/]+\//, '');
      files[rel] = buf.subarray(dataStart, dataEnd);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** 解 npm tarball（.tgz）→ 包内文件（键已去掉 `package/` 前缀）。 */
export function extractPackageFiles(tgzBuffer) {
  const buf = Buffer.isBuffer(tgzBuffer) ? tgzBuffer : Buffer.from(tgzBuffer ?? []);
  return extractTar(gunzipSync(buf));
}

/** 我们真正需要的两个文件：index.mjs（插件本体）与 package.json（版本/许可）。 */
export function readUpstreamBundle(tgzBuffer) {
  const files = extractPackageFiles(tgzBuffer);
  const index = files['index.mjs'];
  const pkgRaw = files['package.json'];
  if (!index || !index.length) throw new Error('tarball has no index.mjs');
  if (!pkgRaw || !pkgRaw.length) throw new Error('tarball has no package.json');
  let pkg;
  try {
    pkg = JSON.parse(pkgRaw.toString('utf8'));
  } catch (e) {
    throw new Error(`tarball package.json is not JSON: ${e?.message || e}`);
  }
  const indexText = index.toString('utf8');
  return {
    indexText,
    pkgText: `${JSON.stringify(pkg, null, 2)}\n`,
    pkg,
    lines: countLines(indexText),
    bytes: Buffer.byteLength(indexText)
  };
}

/** 快照目录名（仅允许安全字符，绝不接受路径分隔符）。 */
export function snapshotDirName(version) {
  const v = String(version ?? '').trim();
  if (!isValidVersion(v)) throw new Error(`invalid upstream version: ${JSON.stringify(version)}`);
  return v.replace(/[^0-9A-Za-z._+-]/g, '_');
}

/** 构造 UPSTREAM.json 内容（vendor 与快照共用）。 */
export function buildUpstreamMeta({ version, tarball, integrity, fetchedAt, lines, bytes, sha256, sha512 }) {
  return {
    name: UPSTREAM_PACKAGE,
    version,
    license: UPSTREAM_LICENSE,
    repository: UPSTREAM_REPO,
    directory: UPSTREAM_SUBDIR,
    tarball,
    integrity,
    ...(sha256 ? { sha256 } : {}),
    ...(sha512 ? { sha512 } : {}),
    ...(Number.isFinite(lines) ? { lines } : {}),
    ...(Number.isFinite(bytes) ? { bytes } : {}),
    fetchedAt: fetchedAt || new Date().toISOString()
  };
}

/** 从 registry 元数据 + tarball 结果里抽出「是否需要更新」的决策（sync 脚本与面板共用）。 */
export function planUpgrade({ meta, currentVersion, force = false }) {
  const latest = meta?.version ?? '';
  if (!latest) throw new Error('no version in registry meta');
  if (!currentVersion) return { update: true, reason: 'not-vendored', latest, current: null };
  if (!force && !isNewer(latest, currentVersion)) {
    return { update: false, reason: 'up-to-date', latest, current: currentVersion };
  }
  return { update: true, reason: 'newer-available', latest, current: currentVersion };
}
