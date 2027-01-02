import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 第二十七轮：公共代理已确认不可用，默认代理必须是用户自建 Worker，且不得再作为备用模板回落。
const LIB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PAGES = path.join(LIB, 'pages');
const app = await fs.readFile(path.join(PAGES, 'app.js'), 'utf8');
const sw = await fs.readFile(path.join(PAGES, 'sw.js'), 'utf8');
const server = await fs.readFile(path.join(LIB, 'desktop', 'src', 'server.js'), 'utf8');
const readme = await fs.readFile(path.join(PAGES, 'README.md'), 'utf8');
const arch = await fs.readFile(path.join(LIB, 'desktop', 'ARCHITECTURE.md'), 'utf8');
const WORKER_TPL = 'https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}';
const PUBLIC_HOSTS = ['api.allorigins.win', 'corsproxy.io', 'api.codetabs.com'];

// 1) 默认模板：前端与 Service Worker 都指向自建 Worker，备用模板为空。
assert.ok(app.includes(`const DEFAULT_TPL = '${WORKER_TPL}';`), 'app.js 默认模板应是自建 Worker');
assert.ok(sw.includes(`const DEFAULT_TPL = '${WORKER_TPL}';`), 'sw.js 默认模板应与 app.js 一致');
assert.match(app, /const DEFAULT_FALLBACKS = \[\];/, '默认备用模板必须为空');
assert.ok(app.includes("$('#set-tpls').value = DEFAULT_FALLBACKS.join('\\n')"), '「恢复默认」也要清空备用模板');
for (const host of PUBLIC_HOSTS) {
  // app.js 里保留域名是为了识别并清理旧设置，但不能再出现任何可请求的公共代理 URL。
  assert.ok(!app.includes(`https://${host}`), `app.js 不应再带公共代理 URL ${host}`);
  assert.ok(!sw.includes(host), `sw.js 不应再带公共代理 ${host}`);
}

// 2) 跑真实源码里的 isLegacyPublicTpl / loadSettings，验证旧 localStorage 的自动迁移。
const legacyStart = app.indexOf('const LEGACY_PUBLIC_HOSTS');
const legacyEnd = app.indexOf('const BRIDGE_TAG');
const settingsStart = app.indexOf('function loadSettings');
const settingsEnd = app.indexOf('function saveSettings');
assert.ok(legacyStart > 0 && legacyEnd > legacyStart && settingsStart > legacyEnd && settingsEnd > settingsStart);
let stored = null;
const ctx = {
  URL, JSON, console,
  DEFAULT_TPL: WORKER_TPL,
  DEFAULT_FALLBACKS: [],
  SETTINGS_KEY: 'vtb_settings_v1',
  DEFAULT_CACHE_MB: 300,
  cacheBudgetMB: (x) => Number(x) || 300,
  localStorage: { getItem: () => stored },
};
vm.createContext(ctx);
vm.runInContext(app.slice(legacyStart, legacyEnd) + app.slice(settingsStart, settingsEnd), ctx, { filename: 'proxy-settings.js' });
const isLegacyPublicTpl = vm.runInContext('isLegacyPublicTpl', ctx);
const loadSettings = vm.runInContext('loadSettings', ctx);

for (const host of PUBLIC_HOSTS) assert.equal(isLegacyPublicTpl(`https://${host}/?url={url}`), true);
assert.equal(isLegacyPublicTpl(WORKER_TPL), false);
assert.equal(isLegacyPublicTpl('https://me.workers.dev/proxy?url={url}'), false);

stored = null;
assert.deepEqual([loadSettings().tpl, loadSettings().fallbacks], [WORKER_TPL, []]);

stored = JSON.stringify({
  tpl: 'https://api.allorigins.win/raw?url={url}',
  fallbacks: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy?quest={url}'],
  playProxy: true, cacheMB: 300,
});
const migrated = loadSettings();
assert.equal(migrated.tpl, WORKER_TPL, '旧公共主模板应回落到自建 Worker');
assert.deepEqual(migrated.fallbacks, [], '旧公共备用模板应被剔除');

stored = JSON.stringify({
  tpl: 'https://me.workers.dev/proxy?url={url}&referer={referer}',
  fallbacks: ['https://backup.workers.dev/proxy?url={url}', 'https://corsproxy.io/?url={url}'],
  playProxy: false, autoLine: true, cacheMB: 500,
});
const custom = loadSettings();
assert.equal(custom.tpl, 'https://me.workers.dev/proxy?url={url}&referer={referer}', '用户自定义 Worker 要保留');
assert.deepEqual(custom.fallbacks, ['https://backup.workers.dev/proxy?url={url}'], '只剔除公共代理，保留自定义备用');
assert.equal(custom.playProxy, false);
assert.equal(custom.autoLine, true);

stored = '{ broken json';
assert.deepEqual([loadSettings().tpl, loadSettings().fallbacks], [WORKER_TPL, []], '坏设置要安全回落');

// 3) 桌面版本机代理：不读 tpl、用空直通 SW 顶替旧的第三方代理 SW。
assert.ok(server.includes("const ASSET_PATH = '/__vtb__/asset';"));
assert.ok(!server.includes("searchParams.get('tpl')"), '桌面端不应把请求转发到外部代理模板');
assert.ok(!/addEventListener\('fetch'/.test(server.slice(server.indexOf('const DESKTOP_SW_JS'), server.indexOf('function isPrivateIp'))),
  '空直通 SW 不应再劫持媒体请求');
assert.ok(server.includes('rewritePlaylist'), '本机要负责 m3u8 改写');
assert.ok(arch.includes('既不用第三方公共 CORS 代理'), '架构文档要说明本机代理已落地');

// 4) 文档不能再把公共代理写成默认。
assert.ok(!readme.includes('默认 `https://api.allorigins.win'), 'Pages README 的默认值已过时');
assert.ok(readme.includes(WORKER_TPL), 'Pages README 要写明自建 Worker 是默认模板');

console.log('代理默认配置通过：自建 Worker 为唯一默认模板、公共代理已移除、旧设置自动迁移、桌面端本机直连');
