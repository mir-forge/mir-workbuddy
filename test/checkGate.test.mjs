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
import { join, resolve } from 'node:path';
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

test('npm run check validates each file one by one and reports the count', () => {
  const { status, stdout, stderr } = run(['--json']);
  assert.equal(status, 0, stderr || stdout);
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);

  const expected = [];
  for (const dir of ['src', 'scripts', 'test']) walkIndependent(join(root, dir), expected);
  assert.ok(expected.length >= 25, `expected a healthy file count, got ${expected.length}`);
  assert.equal(report.files, expected.length, 'every source file must be counted by the gate');
  assert.equal(report.vue, 1);
  // 语法单元数 ≥ 文件数（.vue 的 <script> 块也是一个单元）
  assert.ok(report.units >= report.files);

  // 逐个文件都在被校验清单里（含最后一个：旧门禁正好会漏掉它）
  assert.ok(expected.includes(join(root, 'scripts', 'smoke-upstream.mjs')));
  assert.ok(expected.includes(join(root, 'scripts', 'sync-upstream.mjs')));
  assert.ok(expected.includes(join(root, 'scripts', 'check.mjs')));
  assert.ok(expected.includes(join(root, 'src', 'renderer', 'components', 'WorkBuddyPanel.vue')));
  assert.ok(expected.includes(join(root, 'test', 'upstream.test.mjs')));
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
  mkdirSync(join(root, '.build-tmp'), { recursive: true });
  try {
    writeFileSync(join(root, '.build-tmp', 'junk.js'), 'export const x = (;\n', 'utf8');
    const fromRoot = mod.collectFiles([root]);
    assert.equal(fromRoot.some((f) => f.includes('.build-tmp')), false, 'build tmp must be skipped');
    assert.equal(fromRoot.some((f) => f.includes('node_modules')), false, 'node_modules must be skipped');
    assert.equal(fromRoot.some((f) => f.includes('vendor/upstream')), false, 'vendored upstream is not our source');
  } finally {
    rmSync(join(root, '.build-tmp'), { recursive: true, force: true });
  }
});
