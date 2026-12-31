#!/usr/bin/env node
// 生成 Pages 静态版的共享模块与 vendor 资源。lib/*.mjs 是唯一事实来源，这里只做扩展名与导入路径的改写。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = path.join(ROOT, 'lib');
const OUT = path.join(ROOT, 'pages', 'lib');
const VENDOR = path.join(ROOT, 'pages', 'vendor');

await fs.mkdir(OUT, { recursive: true });
await fs.mkdir(VENDOR, { recursive: true });

const modules = {
  'sites.mjs': 'sites.js',
  'extract.mjs': 'extract.js',
  'playlist.mjs': 'playlist.js',
};
for (const [src, dest] of Object.entries(modules)) {
  let text = await fs.readFile(path.join(LIB, src), 'utf8');
  for (const [from, to] of Object.entries(modules)) text = text.split(`'./${from}'`).join(`'./${to}'`);
  await fs.writeFile(path.join(OUT, dest), text);
}
const hls = path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js');
await fs.copyFile(hls, path.join(VENDOR, 'hls.min.js'));
const size = (await fs.stat(path.join(VENDOR, 'hls.min.js'))).size;
console.log(`pages/lib: ${Object.values(modules).join(', ')}；vendor/hls.min.js: ${size} 字节`);
