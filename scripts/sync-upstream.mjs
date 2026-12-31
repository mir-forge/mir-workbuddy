#!/usr/bin/env node
/**
 * 跟进上游 @magpie-community/opencode-workbuddy-auth：
 *   读 npm registry（npmjs → npmmirror 回退）→ 比版本 → 下载 tarball → 校验 integrity(sha512)
 *   → 解包 index.mjs / package.json → 覆盖 vendor/upstream/ → 更新 UPSTREAM.json
 *   → 跑冒烟测试（scripts/smoke-upstream.mjs）→ 打印新旧行数差异与版本。
 *   任何一步失败都回滚 vendor 到同步前的样子。
 *
 * 用法：
 *   node scripts/sync-upstream.mjs                 # 升级到 npm latest
 *   node scripts/sync-upstream.mjs --version 0.2.104
 *   node scripts/sync-upstream.mjs --check         # 只检查是否有新版本（不改文件）
 *   node scripts/sync-upstream.mjs --force         # 版本相同也重写 vendor
 *   node scripts/sync-upstream.mjs --no-test       # 跳过冒烟自检（不推荐）
 *
 * 走代理：Node ≥22 的 fetch 认 HTTPS_PROXY/HTTP_PROXY 环境变量。例如
 *   HTTPS_PROXY=http://127.0.0.1:7899 node scripts/sync-upstream.mjs
 *
 * 可测性：核心逻辑导出为 `runSync({ fetchImpl, registryBases, vendorDir, runSmoke, logger, … })`，
 * 测试用本地 fixture registry（含篡改 tarball）离线验证 integrity 门禁与回滚（test/syncUpstream.test.mjs）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGISTRY_BASES,
  UPSTREAM_LICENSE,
  UPSTREAM_PACKAGE,
  UPSTREAM_REPO,
  UPSTREAM_SUBDIR,
  buildUpstreamMeta,
  compareVersions,
  pickRegistryMeta,
  planUpgrade,
  readUpstreamBundle,
  registryMetaUrl,
  sha256Hex,
  sha512Hex,
  verifyIntegrity
} from '../src/shared/upstream.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const defaultVendorDir = join(root, 'vendor', 'upstream');
const LICENSE_URL = 'https://raw.githubusercontent.com/magpie-community/plugins/main/LICENSE';

export const USAGE = 'usage: node scripts/sync-upstream.mjs [--version x.y.z] [--check] [--force] [--no-test]';

export function parseArgs(argv) {
  const args = { version: '', check: false, force: false, test: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' || a === '-v') {
      args.version = String(argv[++i] || '').trim();
      if (!args.version) throw new Error('--version needs a value, e.g. --version 0.2.104');
    } else if (a === '--check') args.check = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-test') args.test = false;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

function vendorPaths(vendorDir) {
  return {
    indexFile: join(vendorDir, 'index.mjs'),
    pkgFile: join(vendorDir, 'package.json'),
    metaFile: join(vendorDir, 'UPSTREAM.json'),
    licenseFile: join(vendorDir, 'LICENSE')
  };
}

export function readCurrentUpstream(vendorDir = defaultVendorDir) {
  const { indexFile, pkgFile, metaFile } = vendorPaths(vendorDir);
  try {
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    const text = existsSync(indexFile) ? readFileSync(indexFile, 'utf8') : '';
    return {
      version: String(meta.version || ''),
      lines: text ? (text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length) : 0,
      indexText: text,
      pkgText: existsSync(pkgFile) ? readFileSync(pkgFile, 'utf8') : '',
      metaText: existsSync(metaFile) ? readFileSync(metaFile, 'utf8') : ''
    };
  } catch {
    return { version: '', lines: 0, indexText: '', pkgText: '', metaText: '' };
  }
}

async function fetchRegistryMeta(fetchImpl, registryBases, version) {
  const errors = [];
  for (const base of registryBases) {
    const url = registryMetaUrl(version || 'latest', base);
    try {
      const res = await fetchImpl(url, { headers: { accept: 'application/json' } });
      if (!res.ok) {
        errors.push(`${base}: HTTP ${res.status}`);
        continue;
      }
      return { ...pickRegistryMeta(await res.json()), registry: base };
    } catch (err) {
      errors.push(`${base}: ${err?.message || err}`);
    }
  }
  throw new Error(`cannot read ${UPSTREAM_PACKAGE}@${version || 'latest'} metadata:\n  ${errors.join('\n  ')}`);
}

async function downloadTarball(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/octet-stream' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`tarball download failed: HTTP ${res.status} (${url})`);
  return Buffer.from(await res.arrayBuffer());
}

async function ensureLicense(fetchImpl, vendorDir, logger) {
  const { licenseFile } = vendorPaths(vendorDir);
  if (existsSync(licenseFile)) return;
  try {
    const res = await fetchImpl(LICENSE_URL);
    if (res && res.ok) {
      writeFileSync(licenseFile, await res.text(), 'utf8');
      logger.log?.('[sync] vendor/upstream/LICENSE 缺失，已从上游仓库根补回（MIT）');
    }
  } catch (err) {
    logger.warn?.(
      `[sync] 无法自动补回 LICENSE（${err?.message || err}）——请手工把上游仓库根 LICENSE 放到 vendor/upstream/LICENSE`
    );
  }
}

function restoreVendor(vendorDir, prev) {
  const { indexFile, pkgFile, metaFile } = vendorPaths(vendorDir);
  if (prev.indexText) writeFileSync(indexFile, prev.indexText, 'utf8');
  if (prev.pkgText) writeFileSync(pkgFile, prev.pkgText, 'utf8');
  if (prev.metaText) writeFileSync(metaFile, prev.metaText, 'utf8');
}

function writeVendorFiles(vendorDir, bundle, meta) {
  const { indexFile, pkgFile, metaFile } = vendorPaths(vendorDir);
  mkdirSync(vendorDir, { recursive: true });
  writeFileSync(indexFile, bundle.indexText, 'utf8');
  writeFileSync(pkgFile, bundle.pkgText, 'utf8');
  const nextMeta = buildUpstreamMeta({
    version: meta.version,
    tarball: meta.tarball,
    integrity: meta.integrity,
    fetchedAt: meta.fetchedAt,
    lines: bundle.lines,
    bytes: bundle.bytes,
    sha256: sha256Hex(Buffer.from(bundle.indexText, 'utf8')),
    sha512: sha512Hex(Buffer.from(bundle.indexText, 'utf8'))
  });
  writeFileSync(
    metaFile,
    `${JSON.stringify(
      { ...nextMeta, license: UPSTREAM_LICENSE, repository: UPSTREAM_REPO, directory: UPSTREAM_SUBDIR },
      null,
      2
    )}\n`,
    'utf8'
  );
}

/** 默认冒烟：拉起 repo 里的 scripts/smoke-upstream.mjs（子进程，结果进 stdout/stderr）。 */
export function defaultRunSmoke(indexFile) {
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'smoke-upstream.mjs'), indexFile], {
    cwd: root,
    encoding: 'utf8'
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.status !== 0) throw new Error(`smoke test failed (exit ${run.status})`);
}

/**
 * 同步主流程（纯函数式：所有外部依赖都可注入，绝不调用 process.exit）。
 *
 * @param {object} [options]
 * @param {(url: string, init?: object) => Promise<Response>} [options.fetchImpl]
 * @param {string[]} [options.registryBases]
 * @param {string} [options.version]         '' = latest；否则指定版本
 * @param {boolean} [options.check]          只检查不改文件
 * @param {boolean} [options.force]          版本相同也重写
 * @param {boolean} [options.test]           是否跑冒烟自检
 * @param {string} [options.vendorDir]       vendor/upstream 目录
 * @param {(indexFile: string, ctx: object) => unknown|Promise<unknown>} [options.runSmoke]
 * @param {(iso: string) => string} [options.now]
 * @param {{ log?: Function, warn?: Function, error?: Function }} [options.logger]
 * @returns {Promise<{ ok: boolean, action: 'check'|'skip'|'synced'|'error', exitCode: number,
 *                     error?: string, stage?: string, update?: boolean, version?: string,
 *                     latest?: string, current?: string|null, previous?: string|null,
 *                     linesBefore?: number, linesAfter?: number, delta?: number, restored?: boolean }>}
 */
export async function runSync(options = {}) {
  const {
    fetchImpl = globalThis.fetch,
    registryBases = REGISTRY_BASES,
    version = '',
    check = false,
    force = false,
    test = true,
    vendorDir = defaultVendorDir,
    runSmoke = defaultRunSmoke,
    now = () => new Date().toISOString(),
    logger = console
  } = options;
  const paths = vendorPaths(vendorDir);
  const prev = readCurrentUpstream(vendorDir);

  let meta;
  try {
    meta = await fetchRegistryMeta(fetchImpl, registryBases, version);
  } catch (err) {
    logger.error?.(`[sync] ${err.message}`);
    return { ok: false, action: 'error', exitCode: 1, stage: 'registry', error: err.message };
  }

  const decision = planUpgrade({ meta, currentVersion: prev.version, force });
  logger.log?.(`[sync] 当前 vendor: ${prev.version || '(未 vendor)'} · ${prev.lines} 行`);
  logger.log?.(`[sync] npm ${meta.registry}: ${meta.version} · ${meta.tarball}`);

  if (check) {
    if (decision.update) {
      logger.log?.(`[sync] 有新版本可升级：${prev.version || '-'} → ${meta.version}`);
      logger.log?.('[sync] 执行 `npm run sync-upstream` 升级');
    } else {
      logger.log?.(
        `[sync] 已是最新（${compareVersions(meta.version, prev.version) === 0 ? '相同版本' : `本地 ${prev.version} 不落后`}）`
      );
    }
    return {
      ok: true,
      action: 'check',
      exitCode: 0,
      update: decision.update,
      reason: decision.reason,
      latest: meta.version,
      current: prev.version || null,
      tarball: meta.tarball,
      integrity: meta.integrity
    };
  }

  if (!decision.update) {
    logger.log?.(
      `[sync] 无需升级（${decision.reason}: latest=${meta.version}, current=${prev.version}）；用 --force 可强制重写`
    );
    return {
      ok: true,
      action: 'skip',
      exitCode: 0,
      reason: decision.reason,
      latest: meta.version,
      current: prev.version || null
    };
  }

  // ---- 下载 + integrity 校验（这两步失败时 vendor 还没动过，不需要回滚）-----------
  let bundle;
  try {
    const buf = await downloadTarball(fetchImpl, meta.tarball);
    if (!verifyIntegrity(buf, meta.integrity)) {
      throw new Error(`sha512 integrity 校验失败：期望 ${meta.integrity}，实际 sha512-${sha512Hex(buf)}`);
    }
    logger.log?.(`[sync] integrity 校验通过：${meta.integrity}`);
    bundle = readUpstreamBundle(buf);
    if (String(bundle.pkg?.version || '') !== meta.version) {
      throw new Error(`tarball package.json 版本是 ${bundle.pkg?.version}，与 registry 的 ${meta.version} 不一致`);
    }
  } catch (err) {
    logger.error?.(`[sync] 下载 / 校验失败：${err?.message || err}`);
    return {
      ok: false,
      action: 'error',
      exitCode: 1,
      stage: 'verify',
      error: err?.message || String(err),
      latest: meta.version,
      current: prev.version || null
    };
  }

  // ---- 写 vendor → 冒烟自检；任一步失败回滚 vendor ------------------------------
  try {
    writeVendorFiles(vendorDir, bundle, { ...meta, fetchedAt: now() });
    await ensureLicense(fetchImpl, vendorDir, logger);

    if (test) {
      logger.log?.('[sync] 跑冒烟自检（shim 实例化 + hook 集合 + config 产出模型）...');
      await runSmoke(paths.indexFile, { vendorDir, version: meta.version, logger });
    } else {
      logger.log?.('[sync] 已跳过冒烟自检（--no-test）');
    }

    const delta = bundle.lines - prev.lines;
    logger.log?.(
      `[sync] 完成：${prev.version || '(none)'} → ${meta.version} · index.mjs ${prev.lines} → ${bundle.lines} 行（${delta >= 0 ? '+' : ''}${delta}） · ${bundle.bytes} 字节`
    );
    logger.log?.('[sync] 记得把 vendor/upstream/* 与插件版本号一起 commit（改动已落盘）');
    return {
      ok: true,
      action: 'synced',
      exitCode: 0,
      version: meta.version,
      previous: prev.version || null,
      latest: meta.version,
      linesBefore: prev.lines,
      linesAfter: bundle.lines,
      delta,
      bytes: bundle.bytes,
      tarball: meta.tarball,
      integrity: meta.integrity
    };
  } catch (err) {
    logger.error?.(`[sync] 同步失败：${err?.message || err}`);
    restoreVendor(vendorDir, prev);
    logger.warn?.(`[sync] 已回滚 vendor/upstream 到同步前的版本 ${prev.version || '(无)'}`);
    return {
      ok: false,
      action: 'error',
      exitCode: 1,
      stage: 'smoke',
      error: err?.message || String(err),
      restored: true,
      latest: meta.version,
      current: prev.version || null
    };
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[sync] ${err.message}`);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const res = await runSync({ version: args.version, check: args.check, force: args.force, test: args.test });
  process.exit(res.ok ? 0 : 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
