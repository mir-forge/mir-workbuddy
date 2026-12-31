/**
 * 测试用 fixture：手搓一个最小 npm 风格 tarball（`package/index.mjs` + `package/package.json`），
 * 不依赖真实网络。
 */

import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export function makeTar(entries) {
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
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export function makeTgz(files) {
  return gzipSync(makeTar(files));
}

export function packageTgz({ indexText, version, extraFiles = [] }) {
  return makeTgz([
    { name: 'package/index.mjs', content: indexText },
    {
      name: 'package/package.json',
      content: JSON.stringify(
        {
          name: '@magpie-community/opencode-workbuddy-auth',
          version,
          license: 'MIT',
          type: 'module',
          main: './opencode.mjs'
        },
        null,
        2
      )
    },
    { name: 'package/README.md', content: '# fixture\n' },
    ...extraFiles
  ]);
}

/** 一个假的 npm registry（同时应答 metadata 与 tarball）。 */
export function makeRegistryFetch({ version, indexText, integrityOverride = null, tarballStatus = 200 }) {
  const tgz = packageTgz({ indexText, version });
  const integrity = integrityOverride || `sha512-${sha512Of(tgz)}`;
  const meta = {
    version,
    dist: { tarball: `https://stub.local/opencode-workbuddy-auth-${version}.tgz`, integrity }
  };
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('.tgz')) {
      if (tarballStatus !== 200) return new Response('nope', { status: tarballStatus });
      return new Response(tgz, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    return new Response(JSON.stringify(meta), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, tgz, integrity, meta, calls };
}

function sha512Of(buf) {
  return createHash('sha512').update(buf).digest('base64');
}
