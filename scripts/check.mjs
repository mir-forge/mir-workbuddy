#!/usr/bin/env node
/**
 * 语法门禁（逐文件校验）。
 *
 * 为什么不是 `node --check a.js b.js c.js`：Node 只校验**第一个**文件，后面的全被忽略
 * （实测：把最后一个文件改坏，`node --check f1 f2 f3` 仍然 exit 0）。这里改成**每个文件
 * 各起一次 `node --check`**，并对 `.vue` 抽出 `<script>` 块落到临时 `.mjs` 后同样校验。
 *
 * 用法：
 *   node scripts/check.mjs                    # 校验 src/ scripts/ test/（默认）
 *   node scripts/check.mjs <file|dir>...      # 只校验给定路径（门禁自证 / 单文件排查）
 *   node scripts/check.mjs --json             # 机器可读输出（测试用）
 *
 * 输出被校验的文件数与语法单元数（js/mjs 文件 + vue 的 script 块），任一失败 exit 1。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const DEFAULT_TARGETS = ['src', 'scripts', 'test'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', '.build-tmp', 'coverage']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs']);

function extOf(file) {
  const idx = file.lastIndexOf('.');
  return idx === -1 ? '' : file.slice(idx).toLowerCase();
}

function walk(target, out) {
  let st;
  try {
    st = statSync(target);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(target, entry.name), out);
      } else if (entry.isFile()) {
        const ext = extOf(entry.name);
        if (CODE_EXT.has(ext) || ext === '.vue') out.push(join(target, entry.name));
      }
    }
    return;
  }
  if (st.isFile()) out.push(target);
}

/**
 * 目标路径解析：**一律相对本脚本所属仓库根**（脚本位置往上两层），不看当前工作目录。
 * 否则在另一个也有同名 `src/` 的目录里跑 `node <repo>/scripts/check.mjs src/main` 会扫错目录。
 * 绝对路径原样使用（`resolve(root, '/abs/x') === '/abs/x'`）。
 */
export function resolveTarget(target) {
  return resolve(root, String(target));
}

/** 收集要校验的文件（去重、排序）。 */
export function collectFiles(targets) {
  const found = [];
  for (const target of targets) walk(resolveTarget(target), found);
  return [...new Set(found)].sort();
}

export function extractVueScripts(text) {
  const blocks = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(String(text ?? ''))) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

function nodeCheck(file) {
  const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (run.status === 0) return { ok: true };
  const detail = `${run.stderr || ''}${run.stdout || ''}`.trim();
  return { ok: false, error: detail || `node --check exited ${run.status}` };
}

/** 校验单个文件；返回 { file, ok, units, errors }。 */
export function checkFile(file, tmpDir) {
  const ext = extOf(file);
  const result = { file, ok: true, units: 0, errors: [] };

  if (ext === '.vue') {
    let blocks;
    try {
      blocks = extractVueScripts(readFileSync(file, 'utf8'));
    } catch (err) {
      return { file, ok: false, units: 0, errors: [`cannot read: ${err?.message || err}`] };
    }
    blocks.forEach((code, index) => {
      result.units += 1;
      const tmpFile = join(tmpDir, `${basename(file).replace(/[^\w.-]/g, '_')}.${index}.mjs`);
      writeFileSync(tmpFile, code, 'utf8');
      const res = nodeCheck(tmpFile);
      if (!res.ok) result.errors.push(`<script> block #${index + 1}: ${res.error}`);
    });
    result.ok = result.errors.length === 0;
    return result;
  }

  result.units = 1;
  // 坑：Node 22 的 `node --check x.js` 在「没有 package.json type:module」的目录里遇到 ESM 语法
  // 会走 detect-module 分支，甚至**语法错误也 exit 0**（实测）。所以 .js/.mjs 一律复制成临时
  // `.mjs` 再校验（ESM 模式一定能报错），.cjs 保持原样按 CJS 校验。
  if (ext === '.cjs') {
    const res = nodeCheck(file);
    if (!res.ok) result.errors.push(res.error);
    result.ok = result.errors.length === 0;
    return result;
  }
  const tmpFile = join(tmpDir, `${basename(file).replace(/[^\w.-]/g, '_')}.mjs`);
  try {
    writeFileSync(tmpFile, readFileSync(file, 'utf8'), 'utf8');
  } catch (err) {
    return { file, ok: false, units: 1, errors: [`cannot read: ${err?.message || err}`] };
  }
  const res = nodeCheck(tmpFile);
  if (!res.ok) result.errors.push(res.error);
  result.ok = result.errors.length === 0;
  return result;
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const targets = argv.filter((a) => !a.startsWith('--'));
  const effectiveTargets = targets.length ? targets : DEFAULT_TARGETS.map((t) => join(root, t));

  const missing = effectiveTargets.filter((t) => !existsSync(resolveTarget(t)));
  if (missing.length) {
    console.error(`[check] target not found: ${missing.join(', ')}`);
    process.exit(1);
  }
  const files = collectFiles(effectiveTargets);
  if (!files.length) {
    console.error('[check] no source files found in: ' + effectiveTargets.join(', '));
    process.exit(1);
  }
  const tmpDir = mkdtempSync(join(tmpdir(), 'mir-workbuddy-check-'));
  let results;
  try {
    results = files.map((file) => checkFile(file, tmpDir));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const relPath = (file) => (relative(root, file) || file).split(sep).join('/');
  const checked = results.map((r) => ({
    file: relPath(r.file),
    units: r.units,
    ok: r.ok
  }));
  const failed = results.filter((r) => !r.ok);
  const unitCount = results.reduce((n, r) => n + r.units, 0);
  const vueCount = results.filter((r) => extOf(r.file) === '.vue').length;

  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: failed.length === 0,
          files: checked.length,
          units: unitCount,
          vue: vueCount,
          // 被校验文件清单（相对仓库根、'/' 分隔、已排序）：测试据此逐项核对「每个文件都被校验到」
          checked: checked.map(({ file, units }) => ({ file, units })),
          failures: failed.map((r) => ({ file: relPath(r.file), errors: r.errors }))
        },
        null,
        2
      )
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }

  for (const r of failed) {
    console.error(`[check] FAILED ${relPath(r.file)}`);
    for (const err of r.errors) console.error(`         ${err.split('\n').join('\n         ')}`);
  }
  console.log(
    `[check] node --check: checked ${results.length} files (${unitCount} syntax units; ${vueCount} .vue <script> blocks included), ${failed.length} failed`
  );
  if (failed.length) process.exit(1);
  console.log('[check] OK');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
