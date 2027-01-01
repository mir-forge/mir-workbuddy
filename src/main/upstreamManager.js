/**
 * 上游版本管理：vendor 内置版 + 运行时下载的版本快照（可切换 / 回滚）。
 *
 * 目录：
 *   <pluginDir>/vendor/upstream/            内置版（随插件发布，离线可用）
 *     index.mjs / package.json / UPSTREAM.json / LICENSE
 *   <dataDir>/upstream-snapshots/<version>/ 运行时下载的快照（index.mjs / package.json / meta.json）
 *   <dataDir>/upstream-active.json          { "version": "0.2.104" } 或 { "version": null }（= vendor）
 *
 * 切换后必须重载上游模块：ESM 的 import 缓存按 URL 命中。这里按 `indexFile + version`
 * 缓存同一模块实例——同一版本只 import 一次（保住上游进程内的去重表 / 状态机），
 * 只有版本或文件本身（mtime/size）真的变了才换新 URL 重新 import。
 * 失败保护：下载 / 校验 / 实例化（拿 hook + config 产出模型）任一步失败 → 保持旧版本不变。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  REGISTRY_BASES,
  UPSTREAM_PACKAGE,
  buildUpstreamMeta,
  isValidVersion,
  isNewer,
  pickRegistryMeta,
  readUpstreamBundle,
  registryMetaUrl,
  sha256Hex,
  sha512Hex,
  snapshotDirName,
  verifyIntegrity
} from '../shared/upstream.js';

const ACTIVE_FILE = 'upstream-active.json';
const SNAPSHOTS_DIR = 'upstream-snapshots';

function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {string} options.pluginDir    插件安装目录（含 vendor/upstream）
 * @param {string} options.dataDir      插件数据目录
 * @param {(url: string, init?: object) => Promise<Response>} [options.fetchImpl]
 * @param {(indexFile: string, version: string) => Promise<{models:number}>} [options.verifyModule]
 * @param {object} [options.logger]
 */
export function createUpstreamManager({ pluginDir, dataDir, fetchImpl, verifyModule, logger } = {}) {
  if (!pluginDir) throw new Error('upstream manager requires pluginDir');
  if (!dataDir) throw new Error('upstream manager requires dataDir');
  const log = {
    info: logger?.info?.bind(logger) ?? (() => {}),
    warn: logger?.warn?.bind(logger) ?? (() => {})
  };
  const vendorDir = join(pluginDir, 'vendor', 'upstream');
  const snapshotsDir = join(dataDir, SNAPSHOTS_DIR);
  const activeFile = join(dataDir, ACTIVE_FILE);
  const doFetch = (url, init) => {
    const f = fetchImpl || globalThis.fetch;
    if (typeof f !== 'function') throw new Error('no fetch implementation available');
    return f(url, init);
  };

  function getVendorInfo() {
    const meta = readJsonFile(join(vendorDir, 'UPSTREAM.json')) || {};
    const pkg = readJsonFile(join(vendorDir, 'package.json')) || {};
    const version = String(meta.version || pkg.version || '').trim();
    let lines = Number(meta.lines) || 0;
    let bytes = Number(meta.bytes) || 0;
    try {
      const text = readFileSync(join(vendorDir, 'index.mjs'), 'utf8');
      if (!bytes) bytes = Buffer.byteLength(text);
      if (!lines) lines = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
    } catch {
      // ignore
    }
    return {
      version,
      lines,
      bytes,
      license: meta.license || pkg.license || 'MIT',
      repository: meta.repository || 'https://github.com/magpie-community/plugins',
      directory: meta.directory || 'packages/workbuddy',
      tarball: meta.tarball || '',
      integrity: meta.integrity || '',
      fetchedAt: meta.fetchedAt || null
    };
  }

  function readActivePointer() {
    const raw = readJsonFile(activeFile);
    const version = raw && typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : null;
    return { version };
  }

  function writeActivePointer(version) {
    mkdirSync(dataDir, { recursive: true });
    const tmp = `${activeFile}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    const payload = `${JSON.stringify({ version: version || null, updatedAt: new Date().toISOString() }, null, 2)}\n`;
    writeFileSync(tmp, payload, 'utf8');
    renameSync(tmp, activeFile);
  }

  function snapshotIndexFile(version) {
    return join(snapshotsDir, snapshotDirName(version), 'index.mjs');
  }

  function listSnapshots() {
    if (!existsSync(snapshotsDir)) return [];
    const active = readActivePointer().version;
    const out = [];
    for (const entry of readdirSync(snapshotsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(snapshotsDir, entry.name);
      const indexFile = join(dir, 'index.mjs');
      if (!existsSync(indexFile)) continue;
      const meta = readJsonFile(join(dir, 'meta.json')) || {};
      const version = String(meta.version || entry.name);
      out.push({
        version,
        dir,
        indexFile,
        installedAt: meta.installedAt || null,
        bytes: Number(meta.bytes) || statSync(indexFile).size,
        lines: Number(meta.lines) || 0,
        tarball: meta.tarball || '',
        integrity: meta.integrity || '',
        active: version === active
      });
    }
    out.sort((a, b) => (a.version < b.version ? 1 : a.version > b.version ? -1 : 0));
    return out;
  }

  /** 当前应当加载的上游：激活的快照（若存在且完整）→ 否则 vendor 内置版。 */
  function resolveActive() {
    const vendor = getVendorInfo();
    const pointer = readActivePointer();
    if (pointer.version) {
      const indexFile = snapshotIndexFile(pointer.version);
      if (existsSync(indexFile)) {
        const meta = readJsonFile(join(snapshotsDir, snapshotDirName(pointer.version), 'meta.json')) || {};
        return {
          source: 'snapshot',
          version: pointer.version,
          dir: join(snapshotsDir, snapshotDirName(pointer.version)),
          indexFile,
          pkgFile: join(snapshotsDir, snapshotDirName(pointer.version), 'package.json'),
          meta: { ...meta, version: pointer.version }
        };
      }
      log.warn(`[mir-workbuddy] active snapshot ${pointer.version} is missing; falling back to bundled upstream ${vendor.version}`);
    }
    return {
      source: 'vendor',
      version: vendor.version,
      dir: vendorDir,
      indexFile: join(vendorDir, 'index.mjs'),
      pkgFile: join(vendorDir, 'package.json'),
      meta: vendor
    };
  }

  const moduleCache = new Map(); // indexFile -> { version, signature, promise }

  function fileSignature(indexFile) {
    try {
      const st = statSync(indexFile);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  }

  /**
   * 动态 import 上游模块，按 `indexFile + version`（+ 文件 mtime/size）复用同一实例。
   * 每次 `?t=Date.now()` 会得到全新模块实例，把上游的 renewing / renewed /
   * refusedRefresh / unsavedSignIns / STATE 全部重置，等于丢失去重表。
   */
  async function importUpstream(indexFile, version) {
    const key = resolvePath(indexFile);
    const ver = String(version || '0');
    const signature = fileSignature(key);
    const cached = moduleCache.get(key);
    if (cached && cached.version === ver && cached.signature === signature) {
      return cached.promise;
    }
    const url = `${pathToFileURL(key).href}?v=${encodeURIComponent(ver)}${signature ? `&m=${encodeURIComponent(signature)}` : ''}`;
    const entry = { version: ver, signature, promise: null };
    entry.promise = import(url).catch((err) => {
      if (moduleCache.get(key) === entry) moduleCache.delete(key);
      throw err;
    });
    moduleCache.set(key, entry);
    return entry.promise;
  }

  /** 依次尝试 npmjs / npmmirror，取版本元数据。 */
  async function fetchRegistryMeta(version = 'latest') {
    let lastError = null;
    for (const base of REGISTRY_BASES) {
      const url = registryMetaUrl(version, base);
      try {
        const res = await doFetch(url, { headers: { accept: 'application/json' } });
        if (!res || !res.ok) {
          lastError = new Error(`${base} answered HTTP ${res?.status ?? '?'}`);
          continue;
        }
        const meta = pickRegistryMeta(await res.json());
        return { ...meta, registry: base };
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(`cannot read ${UPSTREAM_PACKAGE} metadata from any registry: ${lastError?.message || lastError}`);
  }

  /** 检查 npm 上是否有比当前更新的版本（只读，不改任何东西）。 */
  async function checkLatest() {
    const active = resolveActive();
    const vendor = getVendorInfo();
    const meta = await fetchRegistryMeta('latest');
    const newestKnown = [active.version, vendor.version].filter(Boolean).sort((a, b) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0))[0];
    return {
      latest: meta.version,
      tarball: meta.tarball,
      integrity: meta.integrity,
      registry: meta.registry,
      activeVersion: active.version,
      vendorVersion: vendor.version,
      updateAvailable: isNewer(meta.version, newestKnown || active.version)
    };
  }

  /** 下载 + 校验 + 解包 + 实例化自检，写入快照目录（不切激活）。 */
  async function downloadSnapshot(version) {
    const target = String(version || '').trim();
    if (!isValidVersion(target)) throw new Error(`invalid upstream version: ${JSON.stringify(version)}`);
    const meta = await fetchRegistryMeta(target);
    if (meta.version !== target) throw new Error(`registry returned ${meta.version}, expected ${target}`);
    const res = await doFetch(meta.tarball, { headers: { accept: 'application/octet-stream' } });
    if (!res || !res.ok) throw new Error(`tarball download failed: HTTP ${res?.status ?? '?'}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!verifyIntegrity(buf, meta.integrity)) {
      throw new Error(`tarball integrity check failed (${meta.integrity})`);
    }
    const bundle = readUpstreamBundle(buf);
    if (String(bundle.pkg?.version || '') !== target) {
      throw new Error(`tarball package.json says ${bundle.pkg?.version}, expected ${target}`);
    }

    mkdirSync(snapshotsDir, { recursive: true });
    const finalDir = join(snapshotsDir, snapshotDirName(target));
    const tmpDir = join(snapshotsDir, `.tmp-${snapshotDirName(target)}-${process.pid}-${randomBytes(4).toString('hex')}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      writeFileSync(join(tmpDir, 'index.mjs'), bundle.indexText, 'utf8');
      writeFileSync(join(tmpDir, 'package.json'), bundle.pkgText, 'utf8');
      const snapshotMeta = buildUpstreamMeta({
        version: target,
        tarball: meta.tarball,
        integrity: meta.integrity,
        fetchedAt: new Date().toISOString(),
        lines: bundle.lines,
        bytes: bundle.bytes,
        sha256: sha256Hex(Buffer.from(bundle.indexText, 'utf8')),
        sha512: sha512Hex(Buffer.from(bundle.indexText, 'utf8'))
      });
      writeFileSync(join(tmpDir, 'meta.json'), `${JSON.stringify({ ...snapshotMeta, source: 'runtime-snapshot' }, null, 2)}\n`, 'utf8');

      // 实例化自检：跑不起上游 / 拿不到 hook / config 产不出模型 → 直接判定这个版本不可用
      if (typeof verifyModule === 'function') {
        try {
          await verifyModule(join(tmpDir, 'index.mjs'), target);
        } catch (err) {
          throw new Error(`upstream ${target} failed instantiation check: ${err?.message || err}`);
        }
      }

      if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
      renameSync(tmpDir, finalDir);
      return {
        version: target,
        dir: finalDir,
        indexFile: join(finalDir, 'index.mjs'),
        meta: snapshotMeta
      };
    } catch (err) {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw err;
    }
  }

  /**
   * 下载并切换到指定版本（缺省 = npm latest）。
   * 任一步失败 → 抛出并保持原激活版本不变。
   */
  async function install(version) {
    let target = String(version || '').trim();
    if (!target) {
      const meta = await fetchRegistryMeta('latest');
      target = meta.version;
    }
    const prev = resolveActive();
    const snapshot = await downloadSnapshot(target);
    writeActivePointer(snapshot.version);
    return {
      ok: true,
      version: snapshot.version,
      previous: { source: prev.source, version: prev.version },
      snapshot: {
        version: snapshot.version,
        dir: snapshot.dir,
        bytes: snapshot.meta.bytes,
        lines: snapshot.meta.lines,
        installedAt: snapshot.meta.fetchedAt
      }
    };
  }

  /** 切换激活版本（'vendor' / null 表示回到内置版）。切换前先实例化自检。 */
  async function activate(version) {
    if (!version || version === 'vendor') {
      const prev = resolveActive();
      writeActivePointer(null);
      return { ok: true, version: getVendorInfo().version, source: 'vendor', previous: { source: prev.source, version: prev.version } };
    }
    const target = String(version).trim();
    const indexFile = snapshotIndexFile(target);
    if (!existsSync(indexFile)) throw new Error(`snapshot ${target} is not installed`);
    if (typeof verifyModule === 'function') {
      try {
        await verifyModule(indexFile, target);
      } catch (err) {
        throw new Error(`snapshot ${target} is not usable: ${err?.message || err}`);
      }
    }
    const prev = resolveActive();
    writeActivePointer(target);
    return { ok: true, version: target, source: 'snapshot', previous: { source: prev.source, version: prev.version } };
  }

  /**
   * 强制把激活指针复位到 vendor 内置版（不做自检、不抛错）。
   * 给恢复链用：重载失败后连「切回上一版」也失败时，绝不让指针停在坏快照上（P3-7）。
   */
  function resetToVendor() {
    writeActivePointer(null);
    return { ok: true, source: 'vendor', version: getVendorInfo().version };
  }

  function removeSnapshot(version) {
    const target = String(version || '').trim();
    if (readActivePointer().version === target) throw new Error(`snapshot ${target} is active; switch away before removing it`);
    const dir = join(snapshotsDir, snapshotDirName(target));
    if (!existsSync(dir)) throw new Error(`snapshot ${target} is not installed`);
    rmSync(dir, { recursive: true, force: true });
    return { ok: true, removed: target };
  }

  function summary() {
    const vendor = getVendorInfo();
    const active = resolveActive();
    const snapshots = listSnapshots().map(({ dir, indexFile, ...rest }) => rest);
    return {
      active: { source: active.source, version: active.version, lines: Number(active.meta?.lines) || 0 },
      vendor: { version: vendor.version, lines: vendor.lines, bytes: vendor.bytes, fetchedAt: vendor.fetchedAt },
      snapshots
    };
  }

  return {
    vendorDir,
    snapshotsDir,
    getVendorInfo,
    listSnapshots,
    resolveActive,
    importUpstream,
    fetchRegistryMeta,
    checkLatest,
    downloadSnapshot,
    install,
    activate,
    resetToVendor,
    removeSnapshot,
    summary,
    readActivePointer
  };
}

