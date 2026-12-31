import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import esbuild from 'esbuild';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, renameSync, rmSync } from 'node:fs';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const root = resolve(__dirname, '..');

async function buildRenderer() {
  console.log('[build] Building renderer entry -> main.js + mir.css ...');
  await build({
    root,
    configFile: false,
    plugins: [vue()],
    build: {
      outDir: root,
      emptyOutDir: false,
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

  // Vite lib mode names the stylesheet after the package; normalize it to mir.css
  const candidates = ['mir-workbuddy.css', 'style.css', 'main.css'];
  const targetCss = join(root, 'mir.css');
  for (const name of candidates) {
    const candidate = join(root, name);
    if (existsSync(candidate)) {
      if (existsSync(targetCss) && candidate !== targetCss) rmSync(targetCss);
      renameSync(candidate, targetCss);
      console.log(`[build] Renamed ${name} -> mir.css`);
      break;
    }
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
