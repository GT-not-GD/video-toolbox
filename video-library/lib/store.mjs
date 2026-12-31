import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeKey } from './sites.mjs';

const VALID_STATUS = new Set(['planned', 'watching', 'done']);

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, items: [], blacklist: [] };
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (raw && raw.version === 1 && Array.isArray(raw.items) && Array.isArray(raw.blacklist)) {
        this.data = raw;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return this.data;
  }

  // 串行化写盘，避免并发导入时后写覆盖前写。
  async write() {
    this.queue = this.queue.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(this.data, null, 2));
      await fs.rename(tmp, this.file);
    });
    return this.queue;
  }

  list() {
    return this.data.items.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  get(id) {
    return this.data.items.find((x) => x.id === id) || null;
  }

  // 先按 站点+站内编号 命中，再按归一化片名命中；同名补集数，不覆盖已有播放缓存。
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
      favorite: false,
      tags: [],
      notes: '',
      rating: 0,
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
    const allowed = ['status', 'favorite', 'tags', 'notes', 'rating'];
    for (const k of allowed) {
      if (!(k in changes)) continue;
      if (k === 'status' && VALID_STATUS.has(changes[k])) item.status = changes[k];
      else if (k === 'favorite') item.favorite = Boolean(changes[k]);
      else if (k === 'tags') item.tags = Array.isArray(changes[k]) ? changes[k].map(String).slice(0, 30) : item.tags;
      else if (k === 'notes') item.notes = String(changes[k] ?? '').slice(0, 4000);
      else if (k === 'rating') item.rating = Math.max(0, Math.min(5, Number(changes[k]) || 0));
    }
    item.updatedAt = Date.now();
    return item;
  }

  progress(id, input) {
    const item = this.get(id);
    if (!item) return null;
    const ep = Math.max(1, parseInt(input.ep, 10) || 1);
    const pos = Math.max(0, Math.round(Number(input.pos) || 0));
    const dur = Math.max(0, Math.round(Number(input.dur) || 0));
    item.progress = { ep, pos, dur, updatedAt: Date.now() };
    if (item.status === 'planned') item.status = 'watching';
    return item;
  }

  remove(id) {
    const i = this.data.items.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.data.items.splice(i, 1);
    return true;
  }

  blacklistAdd(title) {
    const key = makeKey(title);
    if (key && !this.data.blacklist.includes(key)) {
      this.data.blacklist.push(key);
      return true;
    }
    return false;
  }

  blacklistRemove(title) {
    const key = makeKey(title);
    const i = this.data.blacklist.indexOf(key);
    if (i < 0) return false;
    this.data.blacklist.splice(i, 1);
    return true;
  }

  restore(doc) {
    if (!doc || doc.version !== 1 || !Array.isArray(doc.items)) throw new Error('备份格式不兼容');
    this.data = {
      version: 1,
      items: doc.items.filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string'),
      blacklist: Array.isArray(doc.blacklist) ? doc.blacklist : [],
    };
  }
}
