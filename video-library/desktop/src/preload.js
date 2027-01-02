'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const BRIDGE_TAG = '__vtbBridge';

// 1. 暴露统一跨平台接口 window.VTB_HOST（供后续 Android Capacitor 等壳复用）
const hostApi = {
  kind: 'electron',
  version: 1,
  fetchHtml(url, referer = '', opts = {}) {
    return ipcRenderer.invoke('vtb:fetch', { url, referer, force: Boolean(opts.force) });
  },
  showVerifyWindow() {
    return ipcRenderer.invoke('vtb:show-verify');
  },
  hideVerifyWindow() {
    return ipcRenderer.invoke('vtb:hide-verify');
  },
  clearCache() {
    return ipcRenderer.invoke('vtb:clear-cache');
  },
  getState() {
    return ipcRenderer.invoke('vtb:state');
  },
  onStatus(cb) {
    if (typeof cb !== 'function') return () => {};
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on('vtb:status', handler);
    return () => ipcRenderer.removeListener('vtb:status', handler);
  },
};

contextBridge.exposeInMainWorld('VTB_HOST', hostApi);

// 2. 兼容现有 video-library/pages/app.js 的 __vtbBridge 协议（无需修改前端源码即可直接跑通）
function postToPage(msg) {
  window.postMessage({ ...msg, [BRIDGE_TAG]: 1 }, '*');
}

let bannerEl = null;
function ensureBanner() {
  if (bannerEl) return bannerEl;
  const el = document.createElement('div');
  el.id = 'vtb-desktop-banner';
  el.style.cssText = [
    'position:fixed',
    'top:12px',
    'right:12px',
    'z-index:2147483647',
    'display:none',
    'align-items:center',
    'gap:10px',
    'padding:8px 12px',
    'border-radius:10px',
    'background:rgba(18,22,28,0.92)',
    'color:#f1f5f9',
    'font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
    'border:1px solid rgba(255,255,255,0.14)',
  ].join(';');

  const text = document.createElement('span');
  text.id = 'vtb-desktop-banner-text';
  const btn = document.createElement('button');
  btn.textContent = '显示验证窗口';
  btn.style.cssText = [
    'border:none',
    'border-radius:6px',
    'padding:4px 10px',
    'cursor:pointer',
    'background:#3b82f6',
    'color:#fff',
    'font-size:12px',
  ].join(';');
  btn.addEventListener('click', async () => {
    try {
      const res = await ipcRenderer.invoke('vtb:show-verify');
      if (!res || !res.shown) {
        const txt = el.querySelector('#vtb-desktop-banner-text');
        if (txt) txt.textContent = (res && res.reason) || '当前没有等待验证的窗口';
        setTimeout(() => { el.style.display = 'none'; }, 1800);
      }
    } catch {
      el.style.display = 'none';
    }
  });

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '收起';
  closeBtn.style.cssText = [
    'border:1px solid rgba(255,255,255,0.2)',
    'border-radius:6px',
    'padding:4px 8px',
    'cursor:pointer',
    'background:transparent',
    'color:#cbd5e1',
    'font-size:12px',
  ].join(';');
  closeBtn.addEventListener('click', () => {
    el.style.display = 'none';
  });

  el.append(text, btn, closeBtn);
  document.documentElement.appendChild(el);
  bannerEl = el;
  return el;
}

ipcRenderer.on('vtb:status', (_ev, payload) => {
  if (!payload || typeof payload !== 'object') return;
  const phase = String(payload.phase || '');
  if (phase === 'need_manual') {
    const el = ensureBanner();
    const txt = el.querySelector('#vtb-desktop-banner-text');
    if (txt) txt.textContent = payload.message || '需要完成一次站点安全验证';
    el.style.display = 'flex';
    // 页面侧按 verifying 处理，延长等待超时
    postToPage({ kind: 'status', phase: 'verifying', origin: payload.origin || '' });
    return;
  }
  if (phase === 'ready' || phase === 'failed') {
    if (bannerEl) bannerEl.style.display = 'none';
  }
  postToPage({
    kind: 'status',
    phase,
    origin: payload.origin || '',
    error: payload.error || '',
  });
});

window.addEventListener('message', async (ev) => {
  const d = ev && ev.data;
  if (!d || d[BRIDGE_TAG] !== 1 || ev.source !== window) return;

  if (d.kind === 'ping') {
    postToPage({ kind: 'pong', version: 1, sync: 0 });
    return;
  }

  if (d.kind === 'sync') {
    // Drive 同步在桌面端 v1 默认未接 OAuth，返回明确提示供前端展示
    postToPage({
      kind: 'syncres',
      id: d.id,
      ok: false,
      error: '桌面端暂未接入 Google Drive OAuth，数据已保存在本地。',
      unsupported: true,
    });
    return;
  }

  if (d.kind !== 'req') return;
  const id = String(d.id || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;

  try {
    const res = await ipcRenderer.invoke('vtb:fetch', {
      url: String(d.url || ''),
      referer: typeof d.referer === 'string' ? d.referer : '',
    });
    postToPage({ kind: 'res', id, ok: true, status: res.status || 200, text: res.text || '' });
  } catch (err) {
    postToPage({
      kind: 'res',
      id,
      ok: false,
      error: String(err && err.message ? err.message : err),
    });
  }
});

// 页面加载完成后主动握手，让 pages/app.js 立刻知道桌面桥已就绪
window.addEventListener('DOMContentLoaded', () => {
  postToPage({ kind: 'pong', version: 1, sync: 0 });
});
