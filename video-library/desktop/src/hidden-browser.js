'use strict';

const { BrowserWindow, session } = require('electron');
const config = require('./config');
const { parseAllowedUrl, isChallengePage, isReadyHtml, classifyCacheKind, clipHtml } = require('./security');

/**
 * 单实例隐藏工作窗口管理器：
 * 1. 先尝试持久化 Session 的 net.fetch 直连（零渲染开销、共享 Cookie）。
 * 2. 若返回验证页或 403，则串行投递到唯一的隐藏 BrowserWindow({ show: false }) 中加载。
 * 3. 静默等待仍卡在验证页时，发送 need_manual 状态；仅在用户主动点击时才 show() 窗口。
 * 4. 同域名维护冷却退避与并发去重，彻底杜绝反复弹窗与请求风暴。
 */
class HiddenBrowserBridge {
  /**
   * @param {{ cache: import('./cache').HtmlCache, onStatus: (status: object) => void, mainWindow?: () => BrowserWindow | null }} opts
   */
  constructor(opts) {
    this.cache = opts.cache;
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    this.getMainWindow = typeof opts.mainWindow === 'function' ? opts.mainWindow : () => null;

    this._workerWin = null;
    this._session = null;
    this._queue = Promise.resolve();
    this._inFlightByUrl = new Map();
    this._cooldowns = new Map(); // origin -> { fails, until }
    this._browserOrigins = new Set(); // 已确认需要隐藏浏览器环境(带 cookie/TLS 指纹)的 origin
    this._disposed = false;
    this._manualPending = false;
    this._currentOrigin = '';
  }

  _getSession() {
    if (!this._session) {
      this._session = session.fromPartition(config.SESSION_PARTITION, { cache: true });
    }
    return this._session;
  }

  _emitStatus(payload) {
    this.onStatus({
      ...payload,
      at: Date.now(),
    });
  }

  _ensureWorkerWindow() {
    if (this._disposed) {
      throw new Error('后台抓取器已关闭');
    }
    if (this._workerWin && !this._workerWin.isDestroyed()) {
      return this._workerWin;
    }

    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      title: '站点验证（完成后自动隐藏）',
      autoHideMenuBar: true,
      webPreferences: {
        partition: config.SESSION_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // 允许隐藏窗口正常执行页面验证脚本，不被过度节流
        backgroundThrottling: false,
      },
    });

    // 关闭按钮只隐藏不销毁，保持单一复用实例
    win.on('close', (ev) => {
      if (!this._disposed) {
        ev.preventDefault();
        win.hide();
        this._manualPending = false;
      }
    });

    // 阻止站点脚本弹出新窗口/标签页
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    this._workerWin = win;
    return win;
  }

  _cooldownRemaining(origin) {
    const entry = this._cooldowns.get(origin);
    if (!entry) return 0;
    return Math.max(0, entry.until - Date.now());
  }

  _recordSuccess(origin) {
    this._cooldowns.delete(origin);
  }

  _recordFailure(origin) {
    const prev = this._cooldowns.get(origin) || { fails: 0, until: 0 };
    const fails = prev.fails + 1;
    const steps = config.COOLDOWN_STEPS_MS;
    const wait = steps[Math.min(fails - 1, steps.length - 1)];
    this._cooldowns.set(origin, { fails, until: Date.now() + wait });
  }

  /**
   * 尝试直接用同分区 Session 的 net.fetch 抓取（不渲染页面、最快）。
   */
  async _directFetch(url, referer) {
    const ses = this._getSession();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), config.DIRECT_FETCH_TIMEOUT_MS);
    try {
      const headers = {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      };
      if (referer) headers.Referer = String(referer).slice(0, config.MAX_URL_LENGTH);
      const res = await ses.fetch(url.href, {
        method: 'GET',
        headers,
        signal: ctrl.signal,
        redirect: 'follow',
      });
      const text = clipHtml(await res.text());
      if (res.status >= 200 && res.status < 300 && isReadyHtml(text)) {
        return { ok: true, status: res.status, text, via: 'session-fetch' };
      }
      return {
        ok: false,
        status: res.status,
        needsBrowser: res.status === 403 || res.status === 503 || isChallengePage(text),
        reason: isChallengePage(text) ? '命中站点安全检查页' : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        needsBrowser: false,
        reason: err && err.name === 'AbortError' ? '直连请求超时' : String(err?.message || err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async _readDom(win) {
    try {
      const html = await win.webContents.executeJavaScript(
        'document.documentElement ? document.documentElement.outerHTML : ""',
        true,
      );
      return clipHtml(html);
    } catch {
      return '';
    }
  }

  async _inPageFetch(win, url) {
    if (!win || win.isDestroyed()) return null;
    try {
      const cur = typeof win.webContents.getURL === 'function' ? win.webContents.getURL() : '';
      if (!cur || new URL(cur).origin !== url.origin) return null;
      const script = `(async () => {
        try {
          const r = await fetch(${JSON.stringify(url.href)}, { credentials: 'include' });
          if (!r.ok) return '';
          return await r.text();
        } catch { return ''; }
      })()`;
      const html = await win.webContents.executeJavaScript(script, true);
      const clipped = clipHtml(html);
      return isReadyHtml(clipped) ? clipped : null;
    } catch {
      return null;
    }
  }

  async _loadInHiddenWindow(url, referer) {
    const win = this._ensureWorkerWindow();
    this._currentOrigin = url.origin;

    // 优先在已停留在同域名的隐藏窗口内用页面上下文 fetch，避免重载页面和反复弹「正在验证」
    const fastHtml = await this._inPageFetch(win, url);
    if (fastHtml) {
      this._recordSuccess(url.origin);
      this._browserOrigins.add(url.origin);
      return { status: 200, text: fastHtml, via: 'hidden-fetch' };
    }

    const loadOpts = {};
    if (referer) loadOpts.httpReferrer = String(referer).slice(0, config.MAX_URL_LENGTH);

    let loadTimer = null;
    try {
      await Promise.race([
        win.loadURL(url.href, loadOpts),
        new Promise((_, reject) => {
          loadTimer = setTimeout(() => reject(new Error('隐藏窗口加载超时')), config.HIDDEN_LOAD_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      // 某些挑战页在导航时会触发重定向中断，继续读取当前 DOM 判断
      const snap = await this._readDom(win);
      if (isReadyHtml(snap)) {
        this._recordSuccess(url.origin);
        this._emitStatus({ phase: 'ready', origin: url.origin });
        return { status: 200, text: snap, via: 'hidden-dom' };
      }
      // 超时/异常的导航可能还在后台跑；先停掉再让队列里的下一个任务导航，避免互相打断。
      try { win.webContents.stop(); } catch { /* 窗口已销毁 */ }
      this._recordFailure(url.origin);
      this._emitStatus({ phase: 'failed', origin: url.origin, error: String(err?.message || err) });
      throw err;
    } finally {
      if (loadTimer) clearTimeout(loadTimer);
    }

    // 先读一次 DOM：如果直接就绪就不发 verifying/ready 刷屏提示
    const firstHtml = await this._readDom(win);
    if (isReadyHtml(firstHtml)) {
      this._recordSuccess(url.origin);
      this._browserOrigins.add(url.origin);
      return { status: 200, text: firstHtml, via: 'hidden-dom' };
    }

    // 确实命中安全验证页时，才通知前端进入 verifying 状态
    this._emitStatus({ phase: 'verifying', origin: url.origin });

    // 第一阶段：静默等待页面自动通过安全检查（用户完全不可见）
    const silentDeadline = Date.now() + config.SILENT_VERIFY_WAIT_MS;
    while (Date.now() < silentDeadline && !this._disposed) {
      const html = await this._readDom(win);
      if (isReadyHtml(html)) {
        this._recordSuccess(url.origin);
        this._browserOrigins.add(url.origin);
        this._emitStatus({ phase: 'ready', origin: url.origin });
        return { status: 200, text: html, via: 'hidden-dom' };
      }
      await new Promise((r) => setTimeout(r, 800));
    }

    // 第二阶段：仍停留在需要人工操作的验证页 -> 只发状态提示，不擅自弹出打扰用户
    this._manualPending = true;
    this._emitStatus({
      phase: 'need_manual',
      origin: url.origin,
      message: '需要完成一次站点安全验证，点击右上角按钮临时显示验证窗口。',
    });

    const manualDeadline = Date.now() + config.MANUAL_VERIFY_WAIT_MS;
    let lastHeartbeat = Date.now();
    while (Date.now() < manualDeadline && !this._disposed && this._manualPending) {
      // app.js 收到 verifying 会把在途桥请求统一延长到 90 秒；等待人工验证期间定期续期。
      if (Date.now() - lastHeartbeat >= config.VERIFY_HEARTBEAT_MS) {
        lastHeartbeat = Date.now();
        this._emitStatus({ phase: 'verifying', origin: url.origin });
      }
      const html = await this._readDom(win);
      if (isReadyHtml(html)) {
        this._manualPending = false;
        if (!win.isDestroyed()) win.hide();
        const main = this.getMainWindow();
        if (main && !main.isDestroyed()) main.focus();
        this._recordSuccess(url.origin);
        this._emitStatus({ phase: 'ready', origin: url.origin });
        return { status: 200, text: html, via: 'manual-verify' };
      }
      await new Promise((r) => setTimeout(r, 800));
    }

    this._manualPending = false;
    if (this._disposed) {
      throw new Error('后台抓取器已关闭');
    }
    if (!win.isDestroyed()) win.hide();
    this._recordFailure(url.origin);
    this._emitStatus({ phase: 'failed', origin: url.origin, error: '等待验证超时或已取消' });
    throw new Error('站点安全验证未完成');
  }

  /**
   * 统一抓取入口：缓存 -> 并发去重 -> 直连 -> 冷却检查 -> 单隐藏窗口串行加载。
   * @param {string} rawUrl
   * @param {string} [referer]
   * @param {{ force?: boolean }} [opts]
   */
  fetchHtml(rawUrl, referer = '', opts = {}) {
    const url = parseAllowedUrl(rawUrl);
    if (!url) {
      return Promise.reject(new Error('目标域名不在允许的白名单内'));
    }

    const kind = classifyCacheKind(url);
    if (!opts.force) {
      const cached = this.cache.get(url.href);
      if (cached && isReadyHtml(cached)) {
        return Promise.resolve({ status: 200, text: cached, via: 'cache' });
      }
    }

    if (this._inFlightByUrl.has(url.href)) {
      return this._inFlightByUrl.get(url.href);
    }

    const task = (async () => {
      // 若已知该 origin 需要浏览器环境，直接跳过注定 403 的直连，避免每页多等一次超时
      if (!this._browserOrigins.has(url.origin)) {
        const direct = await this._directFetch(url, referer);
        if (direct.ok) {
          this.cache.set(url.href, direct.text, kind);
          this._recordSuccess(url.origin);
          return { status: direct.status, text: direct.text, via: direct.via };
        }
        if (!direct.needsBrowser) {
          throw new Error(direct.reason || '抓取失败');
        }
        this._browserOrigins.add(url.origin);
      }

      const waitMs = this._cooldownRemaining(url.origin);
      if (waitMs > 0) {
        const sec = Math.ceil(waitMs / 1000);
        throw new Error(`站点验证冷却中，请 ${sec} 秒后再试`);
      }

      // 隐藏窗口必须串行导航，避免多个请求互相打断
      const result = await new Promise((resolve, reject) => {
        this._queue = this._queue.then(async () => {
          try {
            // 排队期间可能已经有前一个请求过完了验证，再试一次轻量的直连
            if (this._disposed) {
              reject(new Error('后台抓取器已关闭'));
              return;
            }
            if (!this._browserOrigins.has(url.origin)) {
              const retryDirect = await this._directFetch(url, referer);
              if (retryDirect.ok) {
                resolve({ status: retryDirect.status, text: retryDirect.text, via: retryDirect.via });
                return;
              }
            }
            // 排队期间若同域名刚失败进入冷却，直接放弃，避免并发请求逐个重开验证
            const queueWaitMs = this._cooldownRemaining(url.origin);
            if (queueWaitMs > 0) {
              reject(new Error(`站点验证冷却中，请 ${Math.ceil(queueWaitMs / 1000)} 秒后再试`));
              return;
            }
            const loaded = await this._loadInHiddenWindow(url, referer);
            resolve(loaded);
          } catch (err) {
            reject(err);
          }
        });
      });

      this.cache.set(url.href, result.text, kind);
      return result;
    })();

    this._inFlightByUrl.set(url.href, task);
    // 用 then(onOk, onErr) 清理：finally 会派生一个同样 reject 的新 Promise，
    // 每次抓取失败都会留下一条 unhandledRejection。
    const cleanup = () => this._inFlightByUrl.delete(url.href);
    task.then(cleanup, cleanup);
    return task;
  }

  /**
   * 仅在用户主动点击「显示验证窗口」时才弹出唯一的隐藏工作窗口。
   */
  showVerifyWindow() {
    if (this._disposed || !this._manualPending || !this._workerWin || this._workerWin.isDestroyed()) {
      return { shown: false, reason: '当前没有等待验证的窗口' };
    }
    this._workerWin.center();
    this._workerWin.show();
    this._workerWin.focus();
    return { shown: true };
  }

  hideVerifyWindow() {
    if (this._workerWin && !this._workerWin.isDestroyed()) {
      this._workerWin.hide();
    }
    return { hidden: true };
  }

  getState() {
    return {
      hasWorkerWindow: Boolean(this._workerWin && !this._workerWin.isDestroyed()),
      workerVisible: Boolean(this._workerWin && !this._workerWin.isDestroyed() && this._workerWin.isVisible()),
      manualPending: this._manualPending,
      currentOrigin: this._currentOrigin,
      inFlight: this._inFlightByUrl.size,
      cache: this.cache.stats(),
    };
  }

  dispose() {
    this._disposed = true;
    this._manualPending = false;
    if (this._workerWin && !this._workerWin.isDestroyed()) {
      this._workerWin.destroy();
    }
    this._workerWin = null;
  }
}

module.exports = { HiddenBrowserBridge };
