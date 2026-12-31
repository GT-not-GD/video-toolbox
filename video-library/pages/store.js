import { makeKey } from './lib/sites.js';

// Pages 版没有后端：整库存 localStorage，云端副本由用户脚本桥写进 Google Drive。
export const SYNC_SCHEMA = 'vtb-library-snapshot-v1';
const KEY = 'vtb_library_v1';
const VALID_STATUS = new Set(['planned', 'watching', 'done']);
const MAX_ITEMS = 5000, MAX_BLACKLIST = 20000, MAX_PROGRESS = 2000;

function emptyOverlays() { return { blacklist: [], progress: [] }; }

function normalizeOverlays(raw) {
  const out = emptyOverlays();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (Array.isArray(raw.blacklist)) {
    out.blacklist = raw.blacklist.filter((x) => x && typeof x.id === 'string' && /^\d{1,32}$/.test(x.id)
      && typeof x.title === 'string' && x.title).slice(0, MAX_BLACKLIST)
      .map((x) => ({ id: x.id, title: x.title, at: Number.isFinite(x.at) ? x.at : 0 }));
  }
  if (Array.isArray(raw.progress)) {
    out.progress = raw.progress.filter((x) => x && typeof x.key === 'string' && /^[\p{L}\p{N}]{1,100}$/u.test(x.key)
      && typeof x.title === 'string' && x.title && Number.isFinite(x.updatedAt)).slice(0, MAX_PROGRESS)
      .map((x) => ({
        key: x.key, title: x.title, ep: Math.max(1, Math.round(Number(x.ep) || 1)),
        pos: Math.max(0, Math.round(Number(x.pos) || 0)), dur: Math.max(0, Math.round(Number(x.dur) || 0)),
        site: x.site || 'gqc', siteId: String(x.siteId || ''), updatedAt: Math.round(x.updatedAt),
      }));
  }
  return out;
}

// 云端快照在边界处校验：形状不对就整体拒绝，绝不拿脏数据覆盖本地库。
export function validateSyncDoc(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.schema !== SYNC_SCHEMA || doc.version !== 1
    || !Array.isArray(doc.items) || !Array.isArray(doc.blacklist)) throw new Error('备份格式不兼容');
  if (doc.items.length > MAX_ITEMS || doc.blacklist.length > MAX_BLACKLIST) throw new Error('备份体积超出上限');
  const items = normalizeItems(doc.items.filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string'));
  const blacklist = doc.blacklist.filter((x) => typeof x === 'string').slice(0, MAX_BLACKLIST);
  return { schema: SYNC_SCHEMA, version: 1, items, blacklist, overlays: normalizeOverlays(doc.overlays) };
}

function stamp(x) { return Number.isFinite(x?.updatedAt) ? x.updatedAt : (Number.isFinite(x?.addedAt) ? x.addedAt : 0); }

// 老库里的收藏/评分/备注字段已经不再使用，读写时抹掉，别让它们混进云端快照。
function normalizeItems(items) {
  return items.map((x) => {
    const y = { ...x };
    delete y.favorite; delete y.rating; delete y.notes;
    return y;
  });
}

function mergeItems(local, remote) {
  const byId = new Map();
  for (const x of local) byId.set(x.id, x);
  for (const x of remote) {
    const prev = byId.get(x.id);
    byId.set(x.id, !prev || stamp(x) >= stamp(prev) ? x : prev);
  }
  return normalizeItems([...byId.values()].sort((a, b) => stamp(b) - stamp(a)).slice(0, MAX_ITEMS));
}

function mergeBlocked(local, remote) {
  const byId = new Map();
  for (const x of local) byId.set(x.id, x);
  for (const x of remote) if (!byId.has(x.id) || (x.at || 0) > (byId.get(x.id).at || 0)) byId.set(x.id, x);
  return [...byId.values()].slice(0, MAX_BLACKLIST);
}

function mergeProgress(local, incoming, cleared = []) {
  const tombs = new Map();
  for (const c of cleared) {
    if (c && typeof c.key === 'string' && Number.isFinite(c.updatedAt)) tombs.set(c.key, Math.max(tombs.get(c.key) || 0, c.updatedAt));
  }
  const byKey = new Map();
  for (const x of [...local, ...incoming]) {
    if (!x || typeof x.key !== 'string') continue;
    const prev = byKey.get(x.key);
    if (!prev || (x.updatedAt || 0) >= (prev.updatedAt || 0)) byKey.set(x.key, x);
  }
  return [...byKey.values()].filter((x) => !(tombs.has(x.key) && tombs.get(x.key) >= (x.updatedAt || 0)))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_PROGRESS);
}

export class Store {
  constructor() {
    this.data = { version: 1, items: [], blacklist: [], overlays: emptyOverlays() };
  }

  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (raw && raw.version === 1 && Array.isArray(raw.items) && Array.isArray(raw.blacklist)) {
        this.data = { version: 1, items: normalizeItems(raw.items), blacklist: raw.blacklist, overlays: normalizeOverlays(raw.overlays) };
      }
    } catch { /* 损坏的本地数据按空库处理，不覆盖原始值 */ }
    return this.data;
  }

  write() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      throw new Error('本地存储写入失败（配额可能已满），先同步到 Drive 再清理旧条目');
    }
  }

  list() {
    return this.data.items.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  get(id) {
    return this.data.items.find((x) => x.id === id) || null;
  }

  upsert(incoming) {
    const key = makeKey(incoming.title);
    if (!key || this.data.blacklist.includes(key)) return { item: null, reason: 'blacklisted' };
    let item = this.data.items.find((x) => x.site === incoming.site && x.siteId === incoming.siteId)
      || this.data.items.find((x) => x.key === key);
    const now = Date.now();
    if (item) {
      item.title = incoming.title || item.title;
      item.cover = incoming.cover || item.cover;
      item.description = incoming.description || item.description;
      item.meta = { ...item.meta, ...incoming.meta };
      item.origin = incoming.origin || item.origin;
      item.detailUrl = incoming.detailUrl || item.detailUrl;
      item.hex = incoming.hex || item.hex;
      item.prefix = incoming.prefix || item.prefix;
      const known = new Set(item.episodes.map((e) => e.href));
      for (const ep of incoming.episodes || []) {
        if (!known.has(ep.href)) { item.episodes.push(ep); known.add(ep.href); }
      }
      item.updatedAt = now;
      return { item, reason: 'merged' };
    }
    item = {
      id: crypto.randomUUID(),
      site: incoming.site,
      siteId: incoming.siteId,
      key,
      title: incoming.title,
      cover: incoming.cover || '',
      description: incoming.description || '',
      meta: incoming.meta || {},
      origin: incoming.origin,
      detailUrl: incoming.detailUrl,
      hex: incoming.hex || '',
      prefix: incoming.prefix || '',
      episodes: incoming.episodes || [],
      streams: {},
      status: 'planned',
      tags: [],
      progress: { ep: 1, pos: 0, dur: 0, updatedAt: 0 },
      addedAt: now,
      updatedAt: now,
    };
    this.data.items.push(item);
    return { item, reason: 'created' };
  }

  patch(id, changes) {
    const item = this.get(id);
    if (!item) return null;
    if ('status' in changes && VALID_STATUS.has(changes.status)) item.status = changes.status;
    if ('tags' in changes && Array.isArray(changes.tags)) item.tags = changes.tags.map(String).slice(0, 30);
    item.updatedAt = Date.now();
    return item;
  }

  progress(id, input) {
    const item = this.get(id);
    if (!item) return null;
    const ep = Math.max(1, parseInt(input.ep, 10) || 1);
    const pos = Math.max(0, Math.round(Number(input.pos) || 0));
    const dur = Math.max(0, Math.round(Number(input.dur) || 0));
    const at = Date.now();
    item.progress = { ep, pos, dur, updatedAt: at };
    if (item.status === 'planned') item.status = 'watching';
    const key = makeKey(item.title);
    if (key && /^\d{1,32}$/.test(String(item.siteId || ''))) {
      this.data.overlays.progress = mergeProgress(this.data.overlays.progress, [{
        key, title: item.title, ep, pos, dur, site: item.site || 'gqc',
        siteId: String(item.siteId), updatedAt: at,
      }]);
    }
    return item;
  }

  remove(id) {
    const i = this.data.items.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.data.items.splice(i, 1);
    return true;
  }

  blacklistAdd(title, siteId = '') {
    const key = makeKey(title);
    let changed = false;
    if (key && !this.data.blacklist.includes(key)) { this.data.blacklist.push(key); changed = true; }
    if (/^\d{1,32}$/.test(String(siteId)) && !this.data.overlays.blacklist.some((x) => x.id === String(siteId))) {
      this.data.overlays.blacklist.push({ id: String(siteId), title, at: Date.now() });
      changed = true;
    }
    return changed;
  }

  hiddenIds() {
    return new Set(this.data.overlays.blacklist.map((x) => x.id));
  }

  /* 唯一数据源是共青春影院 v1 池的操作日志：pull 回来的物化名单是权威值，
     整体替换本地缓存（包括解除屏蔽后的消失），不让旧快照把已解除的片带回来。 */
  setBlocklist(list) {
    const prev = new Map(this.data.overlays.blacklist.map((x) => [x.id, x]));
    const clean = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.id === 'string'
      && /^\d{1,32}$/.test(x.id) && typeof x.title === 'string' && x.title)
      .slice(0, MAX_BLACKLIST)
      .map((x) => ({ id: x.id, title: x.title.slice(0, 200), at: prev.get(x.id)?.at || 0 }));
    this.data.overlays.blacklist = clean;
    this.data.blacklist = [...new Set(clean.map((x) => makeKey(x.title)).filter(Boolean))].slice(0, MAX_BLACKLIST);
    return clean.length;
  }

  // 网页起播写回的观看记录；返回是否真的改变了，避免每 10 秒无谓落盘。
  setOverlayProgress(entry) {
    const before = JSON.stringify(this.data.overlays.progress);
    this.data.overlays.progress = mergeProgress(this.data.overlays.progress, [entry]);
    return JSON.stringify(this.data.overlays.progress) !== before;
  }

  // 云端同步用的规范文档：键顺序固定，数组顺序也固定，摘要按 JSON.stringify 的 UTF-8 字节算。
  // 排序是必要的：pull 回来的物化名单按编号排序、进度按 key 排序，applySync 又会按时间重排，
  // 不归一化就会每轮算出不同摘要 → 反复写 Drive 新快照，看起来像「同步失败」。
  syncDoc() {
    const items = normalizeItems(this.data.items).slice()
      .sort((a, b) => stamp(b) - stamp(a) || String(a.id).localeCompare(String(b.id)));
    const blacklist = [...new Set(this.data.blacklist)].sort();
    const overlays = normalizeOverlays({
      blacklist: this.data.overlays.blacklist.slice().sort((a, b) => a.id.localeCompare(b.id)),
      progress: this.data.overlays.progress.slice().sort((a, b) =>
        (b.updatedAt || 0) - (a.updatedAt || 0) || a.key.localeCompare(b.key)),
    });
    return { schema: SYNC_SCHEMA, version: 1, items, blacklist, overlays };
  }

  // 双向合并：条目按 updatedAt 后写胜，黑名单取并集，观看记录按 updatedAt 与墓碑合并。
  applySync(doc, pulled = {}) {
    const remote = doc ? validateSyncDoc(doc) : null;
    if (remote) {
      this.data.items = mergeItems(this.data.items, remote.items);
      for (const k of remote.blacklist) if (!this.data.blacklist.includes(k)) this.data.blacklist.push(k);
      this.data.overlays.blacklist = mergeBlocked(this.data.overlays.blacklist, remote.overlays.blacklist);
      this.data.overlays.progress = mergeProgress(this.data.overlays.progress, remote.overlays.progress);
    }
    // pulled.blacklist 来自 v1 池操作日志，是权威名单：整体替换，而非并集。
    if (Array.isArray(pulled.blacklist)) this.setBlocklist(pulled.blacklist);
    const prog = pulled.progress;
    if (prog && Array.isArray(prog.entries)) {
      const entries = prog.entries.filter((x) => x && typeof x.key === 'string' && typeof x.title === 'string'
        && Number.isFinite(x.updatedAt)).map((x) => ({
        key: x.key, title: x.title, ep: Math.max(1, Math.round(x.ep || 1)), pos: Math.round(x.pos || 0),
        dur: Math.round(x.dur || 0), site: x.site || 'gqc', siteId: String(x.siteId || ''),
        updatedAt: Math.round(x.updatedAt),
      }));
      this.data.overlays.progress = mergeProgress(this.data.overlays.progress, entries,
        Array.isArray(prog.cleared) ? prog.cleared : []);
    }
    return { items: this.data.items.length, blacklist: this.data.blacklist.length, progress: this.data.overlays.progress.length };
  }

  // 继续观看：片库条目进度 + 脚本同步过来的观看记录，按归一化片名去重。
  continueEntries() {
    const byKey = new Map();
    for (const x of this.data.overlays.progress) {
      if (!x || !x.key || !(x.dur > 0) || !(x.pos > 5) || x.pos >= x.dur * 0.95) continue;
      byKey.set(x.key, { ...x, item: null });
    }
    for (const item of this.list()) {
      const p = item.progress;
      if (!(p?.dur > 0) || !(p.pos > 5) || p.pos >= p.dur * 0.95 || item.status === 'done') continue;
      const key = item.key || makeKey(item.title);
      const prev = byKey.get(key);
      if (prev && (prev.updatedAt || 0) > (p.updatedAt || 0)) { prev.item = item; continue; }
      byKey.set(key, {
        key, title: item.title, ep: p.ep, pos: p.pos, dur: p.dur,
        site: item.site, siteId: item.siteId, updatedAt: p.updatedAt || 0, item,
      });
    }
    return [...byKey.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 12);
  }
}
