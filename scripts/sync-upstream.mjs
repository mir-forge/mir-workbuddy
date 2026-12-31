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
 *   node scripts/sync-upstream.mjs --check         # 只检查是否有新版本（不改文件，不联网失败即非 0）
 *   node scripts/sync-upstream.mjs --force         # 版本相同也重写 vendor
 *   node scripts/sync-upstream.mjs --no-test       # 跳过冒烟自检（不推荐）
 *
 * 走代理：Node ≥22 的 fetch 认 HTTPS_PROXY/HTTP_PROXY 环境变量。例如
 *   HTTPS_PROXY=http://127.0.0.1:7899 node scripts/sync-upstream.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
  isNewer,
  pickRegistryMeta,
  planUpgrade,
  readUpstreamBundle,
  registryMetaUrl,
  sha256Hex,
  sha512Hex,
  verifyIntegrity
} from '../src/shared/upstream.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const vendorDir = join(root, 'vendor', 'upstream');
const indexFile = join(vendorDir, 'index.mjs');
const pkgFile = join(vendorDir, 'package.json');
const metaFile = join(vendorDir, 'UPSTREAM.json');
const licenseFile = join(vendorDir, 'LICENSE');
const LICENSE_URL = 'https://raw.githubusercontent.com/magpie-community/plugins/main/LICENSE';

function parseArgs(argv) {
  const args = { version: '', check: false, force: false, test: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' || a === '-v') {
      args.version = String(argv[++i] || '').trim();
      if (!args.version) throw new Error('--version needs a value, e.g. --version 0.2.104');
    } else if (a === '--check') args.check = true;
    else if (a === '--force') args.force = true;
    else if (a === '--no-test') args.test = false;
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/sync-upstream.mjs [--version x.y.z] [--check] [--force] [--no-test]');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return args;
}

function readCurrentUpstream() {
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

async function fetchRegistryMeta(version) {
  const errors = [];
  for (const base of REGISTRY_BASES) {
    const url = registryMetaUrl(version || 'latest', base);
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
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

async function downloadTarball(url) {
  const res = await fetch(url, { headers: { accept: 'application/octet-stream' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`tarball download failed: HTTP ${res.status} (${url})`);
  return Buffer.from(await res.arrayBuffer());
}

async function ensureLicense() {
  if (existsSync(licenseFile)) return;
  try {
    const res = await fetch(LICENSE_URL);
    if (res.ok) {
      writeFileSync(licenseFile, await res.text(), 'utf8');
      console.log('[sync] vendor/upstream/LICENSE 缺失，已从上游仓库根补回（MIT）');
    }
  } catch (err) {
    console.warn(`[sync] 无法自动补回 LICENSE（${err?.message || err}）——请手工把上游仓库根 LICENSE 放到 vendor/upstream/LICENSE`);
  }
}

function restore(prev) {
  if (prev.indexText) writeFileSync(indexFile, prev.indexText, 'utf8');
  if (prev.pkgText) writeFileSync(pkgFile, prev.pkgText, 'utf8');
  if (prev.metaText) writeFileSync(metaFile, prev.metaText, 'utf8');
  console.warn(`[sync] 已回滚 vendor/upstream 到同步前的版本 ${prev.version || '(无)'}`);
}

function runSmoke() {
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'smoke-upstream.mjs'), indexFile], {
    cwd: root,
    encoding: 'utf8'
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.status !== 0) throw new Error(`smoke test failed (exit ${run.status})`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prev = readCurrentUpstream();
  let meta;
  try {
    meta = await fetchRegistryMeta(args.version);
  } catch (err) {
    console.error(`[sync] ${err.message}`);
    process.exit(1);
  }
  const decision = planUpgrade({ meta, currentVersion: prev.version, force: args.force });

  console.log(`[sync] 当前 vendor: ${prev.version || '(未 vendor)'} · ${prev.lines} 行`);
  console.log(`[sync] npm ${meta.registry}: ${meta.version} · ${meta.tarball}`);

  if (args.check) {
    if (decision.update) {
      console.log(`[sync] 有新版本可升级：${prev.version || '-'} → ${meta.version}`);
      console.log(`[sync] 执行 \`npm run sync-upstream\` 升级`);
      process.exit(0);
    }
    console.log(`[sync] 已是最新（${compareVersions(meta.version, prev.version) === 0 ? '相同版本' : `本地 ${prev.version} 不落后`}）`);
    process.exit(0);
  }

  if (!decision.update) {
    console.log(`[sync] 无需升级（${decision.reason}: latest=${meta.version}, current=${prev.version}）；用 --force 可强制重写`);
    return;
  }

  let bundle;
  let buf;
  try {
    buf = await downloadTarball(meta.tarball);
    if (!verifyIntegrity(buf, meta.integrity)) {
      throw new Error(`sha512 integrity 校验失败：期望 ${meta.integrity}，实际 sha512-${sha512Hex(buf)}`);
    }
    console.log(`[sync] integrity 校验通过：${meta.integrity}`);
    bundle = readUpstreamBundle(buf);
    if (String(bundle.pkg?.version || '') !== meta.version) {
      throw new Error(`tarball package.json 版本是 ${bundle.pkg?.version}，与 registry 的 ${meta.version} 不一致`);
    }
  } catch (err) {
    console.error(`[sync] 下载 / 校验失败：${err?.message || err}`);
    process.exit(1);
  }

  try {
    writeFileSync(indexFile, bundle.indexText, 'utf8');
    writeFileSync(pkgFile, bundle.pkgText, 'utf8');
    const nextMeta = buildUpstreamMeta({
      version: meta.version,
      tarball: meta.tarball,
      integrity: meta.integrity,
      fetchedAt: new Date().toISOString(),
      lines: bundle.lines,
      bytes: bundle.bytes,
      sha256: sha256Hex(Buffer.from(bundle.indexText, 'utf8')),
      sha512: sha512Hex(Buffer.from(bundle.indexText, 'utf8'))
    });
    writeFileSync(
      metaFile,
      `${JSON.stringify(
        {
          ...nextMeta,
          license: UPSTREAM_LICENSE,
          repository: UPSTREAM_REPO,
          directory: UPSTREAM_SUBDIR
        },
        null,
        2
      )}\n`,
      'utf8'
    );
    await ensureLicense();

    if (args.test) {
      console.log('[sync] 跑冒烟自检（shim 实例化 + hook 集合 + config 产出模型）...');
      runSmoke();
    } else {
      console.log('[sync] 已跳过冒烟自检（--no-test）');
    }

    const delta = bundle.lines - prev.lines;
    console.log(
      `[sync] 完成：${prev.version || '(none)'} → ${meta.version} · index.mjs ${prev.lines} → ${bundle.lines} 行（${delta >= 0 ? '+' : ''}${delta}） · ${bundle.bytes} 字节`
    );
    console.log('[sync] 记得把 vendor/upstream/* 与插件版本号一起 commit（改动已落盘）');
  } catch (err) {
    console.error(`[sync] 同步失败：${err?.message || err}`);
    restore(prev);
    process.exit(1);
  }
}

await main();
