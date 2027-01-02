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
  assert.equal('status' in item, false, '状态字段已删除');
  store.patch(item.id, { status: 'watching', tags: ['玄幻'], favorite: true, rating: 5, notes: '不该存在' });
  assert.equal('status' in store.get(item.id), false);
  assert.deepEqual(store.get(item.id).tags, ['玄幻']);
  assert.equal('notes' in store.get(item.id), false);

  store.progress(item.id, { ep: 3, pos: 120, dur: 600 });
  assert.equal(store.data.overlays.progress.length, 1);
  const entry = store.data.overlays.progress[0];
  assert.deepEqual(Object.keys(entry).sort(), ['dur', 'ep', 'key', 'pos', 'site', 'siteId', 'title', 'updatedAt']);
  assert.equal(entry.ep, 3);
  assert.equal(entry.siteId, '102611');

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
  // 屏蔽名单以 v1 池操作日志为准：pull 回来的物化名单是权威值，旧缓存里的多余项要消失。
  assert.ok(store.data.blacklist.includes('凡人修仙传') && store.data.blacklist.includes('脚本屏蔽片'));
  assert.equal(store.data.blacklist.includes('云端屏蔽'), false);
  assert.ok(store.hiddenIds().has('102611') && store.hiddenIds().has('9002'));
  assert.equal(store.hiddenIds().has('9001'), false);
  assert.equal(store.hiddenIds().has('237278'), false);
  assert.ok(store.data.overlays.progress.some((x) => x.key === '仙逆' && x.ep === 173));
  assert.ok(store.data.overlays.progress.some((x) => x.key === '凡人修仙传' && x.pos === 120));
  assert.ok(!store.data.overlays.progress.some((x) => x.key === '旧记录'));
  assert.throws(() => validateSyncDoc({ schema: 'other', version: 1, items: [], blacklist: [] }), /备份格式不兼容/);
  assert.throws(() => validateSyncDoc({ ...remote, items: 'oops' }), /备份格式不兼容/);
  assert.deepEqual(validateSyncDoc(remote).items.length, 2);

  const cont = store.continueEntries();
  assert.ok(cont.some((x) => x.key === '仙逆' && x.item === null), '脚本同步来的观看记录也要出现在继续观看');
  assert.ok(cont.some((x) => x.item && x.item.id === item.id), '片库条目带播放链接');

  // 解除屏蔽后整体替换名单；网页起播写回的观看记录按 updatedAt 合并。
  store.setBlocklist([{ id: '102611', title: '凡人修仙传' }]);
  assert.deepEqual([...store.hiddenIds()], ['102611']);
  assert.deepEqual(store.data.blacklist, ['凡人修仙传']);
  assert.equal(store.setOverlayProgress({ key: '仙逆', title: '仙逆', ep: 174, pos: 50, dur: 1325,
    site: 'gqc', siteId: '237278', updatedAt: Date.now() + 30000 }), true);
  assert.ok(store.data.overlays.progress.some((x) => x.key === '仙逆' && x.ep === 174));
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
  assert.match(html, /id="btn-fullscreen"/);
  assert.match(app, /async function openContinue/);
  assert.doesNotMatch(app, /window\.open\(`\$\{GQC_ORIGIN\}\/neirong/);
  assert.match(app, /function episodeStats/);
  assert.match(app, /episodeStats\(item\)\.episodes/);
  assert.doesNotMatch(app, /\$\{item\.episodes\.length\} 集/);
  assert.match(app, /async function probeStream/);
  assert.match(app, /PROBE_CONCURRENCY/);
  assert.match(app, /function toggleCinema/);
  // 第九轮：状态删除、下一集自动播放/预取、播放器内选集与全屏按钮合并。
  assert.doesNotMatch(html, /id="filter-status"|id="detail-status"|id="player-status"/);
  assert.doesNotMatch(app, /#detail-status|#filter-status|#player-status/);
  assert.match(html, /id="btn-next-ep"/);
  assert.match(html, /id="btn-player-episodes"/);
  assert.match(html, /id="player-episodes"/);
  assert.match(html, /id="player-hint"/);
  assert.match(app, /async function playNext/);
  assert.match(app, /async function prefetchNext/);
  assert.match(app, /function findEpisode/);
  assert.match(app, /function episodeSequence/);
  assert.match(app, /function onPlaybackError/);
  assert.match(app, /NEXT_LEAD/);
  assert.match(app, /function togglePlayerEpisodes/);
  // 第十轮：按钮做成进度条上的小 icon，每集只用自己的播放地址。
  assert.match(html, /class="player-tools"/);
  assert.doesNotMatch(html, /class="head-actions"/);
  assert.match(html, /id="btn-fullscreen" class="tool"/);
  assert.match(app, /streamOwners/);
  assert.match(app, /STREAMS_CACHE_V/);
  assert.match(app, /if \(playCtx && playCtx\.ep\.href !== ep\.href\)/);
  assert.match(await fs.readFile(path.join(ROOT, 'lib', 'extract.js'), 'utf8'), /function queryMedia/);
  assert.match(await fs.readFile(path.join(ROOT, 'lib', 'extract.js'), 'utf8'), /playlist: true/);
  assert.match(app, /fullscreenchange/);
  assert.match(app, /syncMessage\('block'/);
  assert.match(app, /syncMessage\('progress'/);
  assert.match(app, /async function commitBlock/);
  assert.match(app, /card-block/);
  // 第八轮：两站代码与 Drive 池标签一并移除，网页不再有顶部继续观看横条。
  assert.doesNotMatch(source, /didahd|dyrs|嘀嗒影视|电影人生|godyrs|kingtv/);
  assert.doesNotMatch(app, /didahd|dyrs/);
  assert.doesNotMatch(html, /id="continue"/);
  assert.match(app, /syncMessage\('unblock'/);
  assert.match(app, /function renderSyncInfo/);
  assert.match(app, /initInfiniteScroll\(\)/);
  assert.match(await fs.readFile(path.join(ROOT, 'style.css'), 'utf8'), /#modal-player\.cinema/);
  assert.match(await fs.readFile(path.join(ROOT, 'store.js'), 'utf8'), /setBlocklist\(list\)/);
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
  togglePlayerLines: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []),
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

// 屏蔽名单/进度写回用的正是这两个命令：create 收文档对象，摘要按规范化 JSON 算。
const opDoc = { schema: 'vtb-sync-snapshot-v1', operations: [
  { actor: 'a'.repeat(32), clock: 1, id: '102611', kind: 'add', title: '凡人修仙传', at: 1 },
] };
const opDigest = await sha256hex(JSON.stringify(opDoc));
const opFile = await send({ action: 'create', pool: 'v1', snapshot: opDoc, digest: opDigest });
assert.equal(opFile.id, 'f2');
const plain = (x) => JSON.parse(JSON.stringify(x));
assert.deepEqual(plain(await send({ action: 'list', pool: 'v1' })), [
  { id: 'f2', modifiedTime: FakeDriveTransport.last.files.get('f2').modifiedTime,
    appProperties: { vtbSnapshot: 'v1', vtbDigest: opDigest } },
]);
assert.deepEqual(plain(await send({ action: 'read', id: 'f2', pool: 'v1' })), opDoc);
await assert.rejects(() => send({ action: 'create', pool: 'v1', snapshot: JSON.stringify(opDoc), digest: opDigest }), /Invalid backup/);
assert.equal((await send({ action: 'delete', id: 'f2', pool: 'v1' })).deleted, true);

const progDoc = { schema: 'vtb-progress-snapshot-v1', entries: [
  { key: '仙逆', title: '仙逆', ep: 173, pos: 44, dur: 1325, site: 'gqc', siteId: '237278', updatedAt: 1000 },
], cleared: [] };
const progDigest = await sha256hex(JSON.stringify(progDoc));
const progFile = await send({ action: 'progressCreate', snapshot: progDoc, digest: progDigest });
assert.ok(progFile.id);
assert.ok((await send({ action: 'progressList' })).some((f) => f.id === progFile.id));

console.log('Pages 云端同步通过：整理库叠加层/双向合并、废弃 UI 清理、Drive 快照校验与动作白名单');


// ── 第二十五轮 BUG-13 防回归：pull 回来的进度条目走统一形状校验 ────────────
{
  const store = new Store();
  store.load();
  const dirty = {
    blacklist: [],
    progress: { entries: [
      { key: '../bad', title: '坏键', ep: 1, pos: -10, dur: -1, updatedAt: Date.now() },
      { key: '负数位置', title: '负数位置', ep: -5, pos: -100, dur: -20, site: 'gqc', siteId: '9', updatedAt: Date.now() },
      { key: '正常片', title: '正常片', ep: 3, pos: 44, dur: 1325, site: 'gqc', siteId: '7', updatedAt: Date.now() },
    ], cleared: [] },
  };
  store.applySync(null, dirty);
  assert.equal(store.data.overlays.progress.length, 2, '非法 key 必须被过滤');
  assert.ok(!store.data.overlays.progress.some((x) => x.key === '../bad'));
  const clamped = store.data.overlays.progress.find((x) => x.key === '负数位置');
  assert.ok(clamped, '合法键的合法字段仍要入库');
  assert.equal(clamped.pos, 0, '负数 pos 钳到 0');
  assert.equal(clamped.dur, 0, '负数 dur 钳到 0');
  assert.equal(clamped.ep, 1, '负数集数钳到 1');
  // 没有站点编号的手工屏蔽词不要写进会被 v1 池整体覆写的黑名单字段。
  assert.equal(store.blacklistAdd('手工屏蔽片'), false);
  assert.ok(!store.data.blacklist.includes('手工屏蔽片'));
  assert.equal(store.blacklistAdd('有编号片', '9003'), true);
  assert.ok(store.hiddenIds().has('9003'));
}
