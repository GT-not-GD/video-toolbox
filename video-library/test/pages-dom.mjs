import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// 静态核对：app.js 里所有 $('#id') 都能在 index.html 找到，相对资源路径都存在。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const doc = new JSDOM(html).window.document;

const ids = [...app.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]);
const missing = [...new Set(ids)].filter((id) => !doc.getElementById(id));
assert.deepEqual(missing, [], `app.js 引用了不存在的元素：${missing.join(', ')}`);
assert.ok(ids.length > 40, `选择器数量异常：${ids.length}`);

for (const key of ['channel', 'sort', 'type', 'region', 'year']) {
  assert.ok(doc.getElementById(`cat-${key}`), `缺少 cat-${key}`);
}
for (const src of [...html.matchAll(/(?:src|href)="([^"#]+\.(?:css|js))"/g)].map((m) => m[1])) {
  await fs.access(path.join(ROOT, src));
}
for (const mod of [...app.matchAll(/from '(\.\/[^']+)'/g)].map((m) => m[1])) {
  await fs.access(path.join(ROOT, mod));
}
console.log(`Pages DOM 通过：${new Set(ids).size} 个元素引用、样式/脚本/模块路径齐全`);
