'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');

const FLUSH_DEBOUNCE_MS = 5000;

/**
 * 轻量磁盘缓存（索引 + 单条 HTML 文件），重启后保留并按 TTL/容量自动淘汰。
 * get() 命中只更新内存时间戳并节流落盘，避免每次读缓存同步 rewrite/rename 阻塞主进程。
 */
class HtmlCache {
  /**
   * @param {string} cacheDir
   * @param {{ maxEntries?: number, maxBytes?: number, flushDelayMs?: number }} [opts]
   */
  constructor(cacheDir, opts = {}) {
    this.cacheDir = cacheDir;
    this.indexPath = path.join(cacheDir, 'index.json');
    this.maxEntries = opts.maxEntries || config.CACHE_MAX_ENTRIES;
    this.maxBytes = opts.maxBytes || config.CACHE_MAX_BYTES;
    this.flushDelayMs = typeof opts.flushDelayMs === 'number' ? opts.flushDelayMs : FLUSH_DEBOUNCE_MS;
    this.entries = {};
    this._totalBytes = 0;
    this._loaded = false;
    this._dirty = false;
    this._flushTimer = null;
  }

  _ensureDir() {
    fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  _keyOf(url) {
    return crypto.createHash('sha256').update(String(url)).digest('hex').slice(0, 32);
  }

  _entryPath(key) {
    return path.join(this.cacheDir, `${key}.html`);
  }

  load() {
    if (this._loaded) return;
    this._loaded = true;
    this._ensureDir();
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        this.entries = raw;
      }
    } catch {
      this.entries = {};
    }
    this._recomputeBytes();
    this._cleanOrphans();
    this.prune();
  }

  _recomputeBytes() {
    let total = 0;
    for (const key of Object.keys(this.entries)) {
      total += Number(this.entries[key]?.bytes) || 0;
    }
    this._totalBytes = total;
  }

  _cleanOrphans() {
    try {
      for (const name of fs.readdirSync(this.cacheDir)) {
        if (!/^[a-f0-9]{32}\.html$/.test(name)) continue;
        if (!this.entries[name.slice(0, -5)]) {
          try { fs.unlinkSync(path.join(this.cacheDir, name)); } catch { /* 已不在 */ }
        }
      }
    } catch { /* 目录不可读就跳过，不影响启动 */ }
  }

  _scheduleFlush() {
    this._dirty = true;
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this.flush();
    }, this.flushDelayMs);
    if (typeof this._flushTimer.unref === 'function') this._flushTimer.unref();
  }

  flush() {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    if (!this._dirty) return;
    this._dirty = false;
    this._saveIndex();
  }

  _saveIndex() {
    this._ensureDir();
    const tmp = `${this.indexPath}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.entries), 'utf8');
      fs.renameSync(tmp, this.indexPath);
    } catch {
      // 磁盘临时锁（如杀软扫描）不打断主流程，下次写入重试
      this._dirty = true;
    }
  }

  _deleteKey(key) {
    const meta = this.entries[key];
    if (meta) {
      this._totalBytes = Math.max(0, this._totalBytes - (Number(meta.bytes) || 0));
      delete this.entries[key];
    }
    try {
      fs.unlinkSync(this._entryPath(key));
    } catch {
      // 文件已不存在，忽略
    }
  }

  /**
   * @param {string} url
   * @returns {string | null}
   */
  get(url) {
    this.load();
    const key = this._keyOf(url);
    const meta = this.entries[key];
    if (!meta) return null;
    if (Date.now() > Number(meta.expiresAt || 0)) {
      this._deleteKey(key);
      this._saveIndex();
      return null;
    }
    try {
      const html = fs.readFileSync(this._entryPath(key), 'utf8');
      meta.lastAccessAt = Date.now();
      this._scheduleFlush();
      return html;
    } catch {
      this._deleteKey(key);
      this._saveIndex();
      return null;
    }
  }

  /**
   * @param {string} url
   * @param {string} html
   * @param {'catalog' | 'detail' | 'play' | 'default'} kind
   */
  set(url, html, kind = 'default') {
    this.load();
    const text = String(html || '');
    if (!text) return;
    const key = this._keyOf(url);
    const ttl = config.CACHE_TTL[kind] || config.CACHE_TTL.default;
    const now = Date.now();
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > this.maxBytes) return;

    const old = this.entries[key];
    if (old) {
      this._totalBytes = Math.max(0, this._totalBytes - (Number(old.bytes) || 0));
    }

    try {
      fs.writeFileSync(this._entryPath(key), text, 'utf8');
    } catch {
      return;
    }
    this.entries[key] = {
      url,
      kind,
      bytes,
      createdAt: now,
      lastAccessAt: now,
      expiresAt: now + ttl,
    };
    this._totalBytes += bytes;
    this.prune();
    this._dirty = false;
    this._saveIndex();
  }

  prune() {
    const now = Date.now();
    for (const [key, meta] of Object.entries(this.entries)) {
      if (now > Number(meta?.expiresAt || 0)) {
        this._deleteKey(key);
      }
    }
    const keys = Object.keys(this.entries);
    if (keys.length <= this.maxEntries && this._totalBytes <= this.maxBytes) {
      return;
    }
    keys.sort((a, b) => (Number(this.entries[a]?.lastAccessAt) || 0) - (Number(this.entries[b]?.lastAccessAt) || 0));
    while (keys.length > this.maxEntries || this._totalBytes > this.maxBytes) {
      const oldest = keys.shift();
      if (!oldest) break;
      this._deleteKey(oldest);
    }
  }

  clear() {
    this.load();
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    this._dirty = false;
    for (const key of Object.keys(this.entries)) {
      this._deleteKey(key);
    }
    this._saveIndex();
  }

  stats() {
    this.load();
    return {
      entries: Object.keys(this.entries).length,
      bytes: this._totalBytes,
    };
  }
}

module.exports = { HtmlCache };
