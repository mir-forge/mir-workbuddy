/**
 * `npm run check` 门禁自证（P2-1）。
 *
 * 背景：`node --check a.js b.js c.js` 只校验**第一个**文件（后面的全被忽略），
 * 所以把最后一个文件改坏，旧门禁仍然 exit 0 —— 是空转门禁。
 * 现在 `scripts/check.mjs` 逐文件校验（.vue 抽 <script> 块成临时 .mjs 再校验），
 * 这里既验证「真的每个文件都被校验到」，也用**最后一个文件是坏的**反例自证门禁会拦。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const checkScript = join(root, 'scripts', 'check.mjs');
const CODE_EXT = new Set(['.js', '.mjs', '.cjs']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', '.build-tmp', 'coverage']);

function run(args) {
  const res = spawnSync(process.execPath, [checkScript, ...args], { encoding: 'utf8', cwd: root });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

/** 独立于被测脚本的遍历（同样的规则），用来核对「每个文件都被校验到」。 */
function walkIndependent(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkIndependent(join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const idx = entry.name.lastIndexOf('.');
      const ext = idx === -1 ? '' : entry.name.slice(idx).toLowerCase();
      if (CODE_EXT.has(ext) || ext === '.vue') out.push(join(dir, entry.name));
    }
  }
  return out;
}

test('npm run check validates each file one by one and reports the full checked file list', () => {
  const { status, stdout, stderr } = run(['--json']);
  assert.equal(status, 0, stderr || stdout);
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);

  const expectedAbs = [];
  for (const dir of ['src', 'scripts', 'test']) walkIndependent(join(root, dir), expectedAbs);
  const expected = expectedAbs.map((f) => relative(root, f).split(sep).join('/')).sort();
  assert.ok(expected.length >= 25, `expected a healthy file count, got ${expected.length}`);

  // `--json` 必须给出**逐文件清单**（不是只有数量）：数量 + 集合都要与独立遍历一致
  assert.ok(Array.isArray(report.checked), '--json must include the checked file list');
  const listed = report.checked.map((c) => c.file);
  assert.equal(listed.length, expected.length);
  assert.equal(new Set(listed).size, listed.length, 'no duplicate entries');
  assert.deepEqual([...listed].sort(), expected, 'the gate must have checked every source file, one by one');
  assert.equal(report.files, expected.length);
  assert.equal(report.vue, 1);
  for (const entry of report.checked) {
    assert.ok(Number.isInteger(entry.units) && entry.units >= 1, `${entry.file} should report its syntax-unit count`);
  }
  // 语法单元数 ≥ 文件数（.vue 的 <script> 块也是一个单元）
  assert.ok(report.units >= report.files);

  // 关键文件都在清单里（含排序后的最后一个：旧门禁正好会漏掉它）
  for (const rel of [
    'scripts/check.mjs',
    'scripts/smoke-upstream.mjs',
    'scripts/sync-upstream.mjs',
    'src/renderer/components/WorkBuddyPanel.vue',
    'test/contract.test.mjs',
    'test/upstream.test.mjs'
  ]) {
    assert.ok(listed.includes(rel), `${rel} must be in the checked list`);
  }
});

test('relative targets resolve against the repo root, never against the current working directory (nit)', () => {
  const decoy = mkdtempSync(join(tmpdir(), 'mir-workbuddy-gate-cwd-'));
  try {
    // 在别处造一个同名 src/，里面放坏文件：如果门禁按 cwd 解析就会扫到它并报错
    mkdirSync(join(decoy, 'src', 'shared'), { recursive: true });
    writeFileSync(join(decoy, 'src', 'shared', 'bad.js'), 'export const broken = (;\n', 'utf8');
    const res = spawnSync(process.execPath, [checkScript, '--json', 'src/shared'], { encoding: 'utf8', cwd: decoy });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const report = JSON.parse(res.stdout);
    assert.ok(report.files >= 4);
    assert.ok(report.checked.every((c) => c.file.startsWith('src/shared/')), 'must have scanned the repo src/shared, not the cwd decoy');
    assert.ok(report.checked.every((c) => !c.file.includes('bad.js')));
  } finally {
    rmSync(decoy, { recursive: true, force: true });
  }
});

test('the gate catches a syntax error in the LAST file (regression for `node --check f1 f2 …`)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mir-workbuddy-gate-'));
  try {
    const good = join(dir, 'a-good.js');
    const bad = join(dir, 'z-bad.js');
    writeFileSync(good, 'export const ok = 1;\n', 'utf8');
    writeFileSync(bad, 'export const broken = (;\n', 'utf8');

    // 反证：node --check 同时给多个文件时只看第一个（这就是旧门禁空转的原因）
    const naive = spawnSync(process.execPath, ['--check', good, bad], { encoding: 'utf8' });
    assert.equal(naive.status, 0, 'node --check a b only checks `a` — that is the bug being guarded');

    const { status, stdout, stderr } = run([good, bad]);
    assert.equal(status, 1, 'the per-file gate must fail on a broken last file');
    assert.match(stderr, /FAILED .*z-bad\.js/);
    assert.match(stdout, /checked 2 files .*1 failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the gate checks .vue <script> blocks too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mir-workbuddy-gate-vue-'));
  try {
    const good = join(dir, 'a-good.mjs');
    const badVue = join(dir, 'z-bad.vue');
    writeFileSync(good, 'export const ok = 1;\n', 'utf8');
    writeFileSync(badVue, '<template><div /></template>\n<script setup>\nimport { ref } from \'vue\';\nconst a = (;\n</script>\n', 'utf8');

    const { status, stderr, stdout } = run([good, badVue]);
    assert.equal(status, 1);
    assert.match(stderr, /FAILED .*z-bad\.vue/);
    assert.match(stderr, /<script> block #1/);
    assert.match(stdout, /1 \.vue <script> blocks included/);

    // 修好后同一个文件通过
    writeFileSync(badVue, '<template><div /></template>\n<script setup>\nconst a = 1;\n</script>\n', 'utf8');
    assert.equal(run([good, badVue]).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing target is an explicit failure (typos cannot silently pass)', () => {
  const { status, stderr } = run(['does-not-exist.js']);
  assert.equal(status, 1);
  assert.match(stderr, /target not found: does-not-exist\.js/);
});

test('check.mjs exports helpers that walk and extract vue scripts', async () => {
  const mod = await import('../scripts/check.mjs');
  assert.equal(typeof mod.collectFiles, 'function');
  assert.equal(typeof mod.extractVueScripts, 'function');
  const blocks = mod.extractVueScripts('<template>x</template>\n<script setup lang="js">const a = 1;</script>\n<script>export default {}</script>');
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /const a = 1;/);
  const files = mod.collectFiles([join(root, 'src', 'shared')]);
  assert.ok(files.length >= 4);
  assert.ok(files.every((f) => statSync(f).isFile()));
  // 目录不存在时安全忽略而不是抛错
  assert.deepEqual(mod.collectFiles([join(root, 'no-such-dir-xyz')]), []);

  // 跳过规则在**独立临时目录**里验证（不往仓库根写 .build-tmp，避免与并发跑的 build.mjs 互踩）
  const isolated = mkdtempSync(join(tmpdir(), 'mir-workbuddy-gate-skip-'));
  try {
    for (const rel of ['node_modules/pkg/index.js', '.build-tmp/junk.js', 'vendor/upstream/index.mjs', 'dist/out.js', 'coverage/x.js', 'src/keep.js']) {
      mkdirSync(join(isolated, dirname(rel)), { recursive: true });
      writeFileSync(join(isolated, rel), 'export const x = 1;\n', 'utf8');
    }
    const found = mod.collectFiles([isolated]);
    assert.deepEqual(found, [join(isolated, 'src', 'keep.js')], 'only real source files are collected');
    // 仓库根扫一遍也不会扫到 build 临时目录 / node_modules / vendored 上游
    const fromRoot = mod.collectFiles([root]);
    assert.equal(fromRoot.some((f) => f.includes(`${sep}.build-tmp${sep}`)), false);
    assert.equal(fromRoot.some((f) => f.includes(`${sep}node_modules${sep}`)), false);
    assert.equal(fromRoot.some((f) => f.includes(`${sep}vendor${sep}`)), false);
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
});
