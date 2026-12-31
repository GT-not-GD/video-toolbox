import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { Store, validateSyncDoc, SYNC_SCHEMA } from '../pages/store.js';

const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const USERSCRIPT = path.join(ROOT, '..', '..', 'video-toolbox.user.js');
const source = await fs.readFile(USERSCRIPT, 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');

const dom = new JSDOM(html, { url: 'https://gt-not-gd.github.io/video-toolbox/video-library/pages/' });
globalThis.localStorage = dom.window.localStorage;
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const sha256hex = async (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// ── 页面上的整理库：本地结构、屏蔽/观看记录叠加层、双向合并 ──────────────────
{
  const store = new Store();
  store.load();
  const { item } = store.upsert({
    site: 'gqc', siteId: '102611', title: '凡人修仙传', cover: 'https://cdn.example.com/a.jpg',
    description: '简介', meta: { year: '2020' }, origin: 'https://gqc2.top',
    detailUrl: 'https://gqc2.top/neirong/102611.html', episodes: [{ ep: 1, href: 'https://gqc2.top/bofang/102611-6-1.html' }],
  });
  assert.ok(item && item.id);
  assert.equal('favorite' in item, false);
  assert.equal('rating' in item, false);
  assert.equal('notes' in item, false);
  assert.equal(store.patch(item.id, { status: 'watching', tags: ['玄幻'], favorite: true, rating: 5, notes: '不该存在' }).status, 'watching');
  assert.deepEqual(store.get(item.id).tags, ['玄幻']);
  assert.equal('notes' in store.get(item.id), false);

  store.progress(item.id, { ep: 3, pos: 120, dur: 600 });
  assert.equal(store.data.overlays.progress.length, 1);
  const entry = store.data.overlays.progress[0];
  assert.deepEqual(Object.keys(entry).sort(), ['dur', 'ep', 'key', 'pos', 'site', 'siteId', 'title', 'updatedAt']);
  assert.equal(entry.ep, 3);
  assert.equal(entry.siteId, '102611');
  assert.equal(store.get(item.id).status, 'watching');

  assert.equal(store.blacklistAdd('仙逆', '237278'), true);
  assert.ok(store.data.blacklist.includes('仙逆'));
  assert.equal(store.hiddenIds().has('237278'), true);

  const doc = store.syncDoc();
  assert.equal(doc.schema, SYNC_SCHEMA);
  assert.deepEqual(Object.keys(doc).sort(), ['blacklist', 'items', 'overlays', 'schema', 'version']);
  const text = JSON.stringify(doc);
  assert.equal(text, JSON.stringify(store.syncDoc()), '同步文档必须稳定，否则摘要会一直变化');
  assert.equal(await sha256hex(text), await sha256hex(JSON.stringify(store.syncDoc())));

  // 云端条目按 updatedAt 后写胜；黑名单取并集；观看记录按 updatedAt 与墓碑合并。
  const remoteItem = { ...doc.items[0], title: '凡人修仙传 年番', updatedAt: Date.now() + 10000 };
  const remote = {
    schema: SYNC_SCHEMA, version: 1,
    items: [remoteItem, { id: 'cloud-1', title: '云端片', updatedAt: 1, episodes: [] }],
    blacklist: ['云端屏蔽'],
    overlays: { blacklist: [{ id: '9001', title: '云端屏蔽片', at: 10 }], progress: [] },
  };
  const pulled = {
    blacklist: [{ id: '102611', title: '凡人修仙传' }, { id: '9002', title: '脚本屏蔽片' }],
    progress: {
      entries: [{ key: '仙逆', title: '仙逆', ep: 173, pos: 44, dur: 1325, site: 'gqc', siteId: '237278', updatedAt: Date.now() + 20000 }],
      cleared: [{ key: '旧记录', updatedAt: Date.now() + 10000 }],
    },
  };
  const out = store.applySync(remote, pulled);
  assert.equal(out.items, 2);
  assert.equal(store.get(item.id).title, '凡人修仙传 年番');
  assert.ok(store.data.blacklist.includes('云端屏蔽'));
  assert.ok(store.hiddenIds().has('9001') && store.hiddenIds().has('9002'));
  assert.ok(store.data.overlays.progress.some((x) => x.key === '仙逆' && x.ep === 173));
  assert.ok(store.data.overlays.progress.some((x) => x.key === '凡人修仙传' && x.pos === 120));
  assert.ok(!store.data.overlays.progress.some((x) => x.key === '旧记录'));
  assert.throws(() => validateSyncDoc({ schema: 'other', version: 1, items: [], blacklist: [] }), /备份格式不兼容/);
  assert.throws(() => validateSyncDoc({ ...remote, items: 'oops' }), /备份格式不兼容/);
  assert.deepEqual(validateSyncDoc(remote).items.length, 2);

  const cont = store.continueEntries();
  assert.ok(cont.some((x) => x.key === '仙逆' && x.item === null), '脚本同步来的观看记录也要出现在继续观看');
  assert.ok(cont.some((x) => x.item && x.item.id === item.id), '片库条目带播放链接');
}

// ── 索引页与客户端：文案、按钮、废弃字段都不再出现 ──────────────────────────
{
  assert.doesNotMatch(html, /Service Worker 就绪/);
  assert.doesNotMatch(html, /共青春影院内置频道 · 数据存本浏览器/);
  assert.doesNotMatch(html, /statusbar/);
  assert.doesNotMatch(html, /id="btn-export"|id="btn-restore"|id="only-fav"|id="detail-rating"|id="detail-fav"|id="detail-notes"/);
  assert.doesNotMatch(app, /renderStatus|btn-export|btn-restore|only-fav|detail-rating|detail-fav|detail-notes/);
  assert.match(app, /kind: 'sync'/);
  assert.match(app, /store\.applySync/);
  assert.match(html, /id="btn-sync"/);
}

// ── WORKER：抽用户脚本里的真实源码，验证整理库快照命令 ──────────────────────
const start = source.indexOf('const WORKER=(function(){');
const end = source.indexOf('const FRAME=(function(){', start);
assert.ok(start > 0 && end > start, '未找到 WORKER 源码');
const workerCode = source.slice(start, end);

class FakeDriveTransport {
  constructor() {
    this.files = new Map();
    this.next = 0;
    FakeDriveTransport.last = this;
  }
  async listSnapshots(folder, key, value) {
    return [...this.files.values()].filter((f) => f.appProperties[key] === value)
      .map((f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime, appProperties: { ...f.appProperties } }));
  }
  async readSnapshot(id) { return this.files.get(id).doc; }
  async deleteSnapshot(id) { this.files.delete(id); return true; }
  async createSnapshot(folder, snapshot, digest, opts) {
    const id = 'f' + (++this.next);
    this.files.set(id, {
      id, doc: snapshot, name: opts.name + '-' + digest.slice(0, 12) + '.json',
      modifiedTime: new Date().toISOString(),
      appProperties: { [opts.propKey]: opts.propValue, vtbDigest: digest },
    });
    return { id };
  }
}

const ctx = {
  DRIVE: { DriveTransport: FakeDriveTransport },
  CORE: { merge: (...logs) => logs.flat() },
  UBL: {}, PROG: { validateSnapshot: (d) => d },
  console, URLSearchParams, Date, Error, Math, JSON, Object, Array, String, Number, Set, Map, Promise,
};
vm.createContext(ctx);
vm.runInContext(workerCode, ctx, { filename: 'userscript-WORKER.js' });
const buildWorker = vm.runInContext('WORKER.buildWorker', ctx);
const send = await buildWorker(async () => ({ status: 200, text: '{}' }), 'token', 'folder-1', 'acc-1', sha256hex);
const drive = FakeDriveTransport.last;

const doc = { schema: SYNC_SCHEMA, version: 1, items: [], blacklist: [], overlays: { blacklist: [], progress: [] } };
const text = JSON.stringify(doc);
const digest = await sha256hex(text);
assert.deepEqual(await send({ action: 'libList' }), []);
const created = await send({ action: 'libCreate', snapshot: text, digest });
assert.equal(created.id, 'f1');
assert.equal(drive.files.size, 1);
const list = await send({ action: 'libList' });
assert.equal(list.length, 1);
assert.equal(list[0].appProperties.vtbLibrary, 'v1');
assert.equal(list[0].appProperties.vtbDigest, digest);
assert.deepEqual(await send({ action: 'libRead', id: created.id }), doc);

await assert.rejects(() => send({ action: 'libCreate', snapshot: text, digest: 'b'.repeat(64) }), /checksum mismatch/);
await assert.rejects(() => send({ action: 'libCreate', snapshot: '{', digest }), /Invalid library snapshot/);
await assert.rejects(() => send({ action: 'libCreate', snapshot: JSON.stringify(doc, null, 2), digest }), /not canonical|checksum mismatch/);
await assert.rejects(() => send({ action: 'libCreate', snapshot: JSON.stringify({ schema: 'evil' }), digest }), /Invalid library backup/);
await assert.rejects(() => send({ action: 'libDelete', id: 'not-listed' }), /not in authorized folder/);
assert.equal((await send({ action: 'libDelete', id: created.id })).deleted, true);
assert.equal(drive.files.size, 0);
await assert.rejects(() => send({ action: 'libList', extra: 1 }), /Invalid worker command/);

console.log('Pages 云端同步通过：整理库叠加层/双向合并、废弃 UI 清理、Drive 快照校验与动作白名单');
