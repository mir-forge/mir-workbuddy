import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import esbuild from 'esbuild';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const root = resolve(__dirname, '..');
// Vite 的 outDir 不能是仓库根（会告警且有覆盖源码的风险）→ 先打到临时目录再搬到仓库根，
// 产物文件名/内容与之前保持一致（可 cmp 复现）。
const tmpOut = join(root, '.build-tmp');
const ARTIFACTS = ['main.js', 'main.js.map'];

function cleanTmp() {
  rmSync(tmpOut, { recursive: true, force: true });
}

function moveIntoRepo(fromDir, name, targetName = name) {
  const src = join(fromDir, name);
  if (!existsSync(src)) return false;
  const dest = join(root, targetName);
  rmSync(dest, { force: true });
  renameSync(src, dest);
  return true;
}

async function buildRenderer() {
  console.log('[build] Building renderer entry -> main.js + mir.css ...');
  cleanTmp();
  mkdirSync(tmpOut, { recursive: true });
  try {
    await build({
      root,
      configFile: false,
      plugins: [vue()],
      build: {
        outDir: tmpOut,
        emptyOutDir: true,
        lib: {
          entry: resolve(root, 'src/renderer/index.js'),
          formats: ['es'],
          fileName: () => 'main.js'
        },
        rollupOptions: {
          external: ['vue', 'pinia', 'electron']
        },
        cssCodeSplit: false,
        target: 'esnext',
        minify: false,
        sourcemap: true
      }
    });

    for (const name of ARTIFACTS) moveIntoRepo(tmpOut, name);

    // Vite lib mode names the stylesheet after the package; normalize it to mir.css
    const cssName = readdirSync(tmpOut).find((f) => f.endsWith('.css'));
    if (cssName) {
      moveIntoRepo(tmpOut, cssName, 'mir.css');
      console.log(`[build] Renamed ${cssName} -> mir.css`);
    }
  } finally {
    // 失败时也清掉临时目录（否则 .build-tmp 会留在仓库里）
    cleanTmp();
  }
}

async function buildMain() {
  console.log('[build] Building main-main.js with esbuild ...');
  await esbuild.build({
    entryPoints: [resolve(root, 'src/main/index.js')],
    outfile: resolve(root, 'main-main.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: true,
    // 'electron' is only required lazily via ctx.require('electron') — keep it external.
    external: ['electron'],
    logLevel: 'info'
  });
}

await buildRenderer();
await buildMain();
console.log('[build] Done.');
