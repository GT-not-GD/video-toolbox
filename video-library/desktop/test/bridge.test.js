'use strict';

/* 用假的 electron 模块把 hidden-browser.js 的真源码跑起来：
   本环境装不到 Electron 二进制，但主进程逻辑不需要真的 Chromium 就能验证。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const unhandled = [];
process.on('unhandledRejection', (err) => unhandled.push(String(err?.message || err)));

let lastWindow = null;
let fromPartitionArg = null;
const CHALLENGE = '<!doctype html><html><head><title>Just a moment...</title></head><body>'
  + 'checking your browser cdn-cgi/challenge ' + 'x'.repeat(200) + '</body></html>';

class FakeBrowserWindow {
  constructor(options) {
    this.options = options;
    this._destroyed = false;
    this._visible = false;
    this.stopped = false;
    this.events = {};
    this.webContents = {
      setWindowOpenHandler: () => {},
      stop: () => { this.stopped = true; },
      executeJavaScript: async () => CHALLENGE,
    };
    lastWindow = this;
  }
  on(ev, fn) { this.events[ev] = fn; }
  loadURL() { return Promise.reject(new Error('隐藏窗口加载失败（模拟）')); }
  isDestroyed() { return this._destroyed; }
  destroy() { this._destroyed = true; }
  hide() { this._visible = false; }
  show() { this._visible = true; }
  focus() {}
  center() {}
  isVisible() { return this._visible; }
}

const fakeSession = {
  fetch: async () => ({ status: 403, text: async () => CHALLENGE }),
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') {
    return {
      BrowserWindow: FakeBrowserWindow,
      session: { fromPartition: (p) => { fromPartitionArg = p; return fakeSession; } },
    };
  }
  return originalLoad.call(this, request, ...rest);
};
const { HiddenBrowserBridge } = require('../src/hidden-browser');
const { HtmlCache } = require('../src/cache');
const config = require('../src/config');
Module._load = originalLoad;

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtb-desktop-bridge-'));
  const statuses = [];
  const bridge = new HiddenBrowserBridge({
    cache: new HtmlCache(dir),
    onStatus: (s) => statuses.push(s),
  });
  try {
    // 1. 默认 Session（主窗口/隐藏窗口/直连 fetch 共用 Cookie）+ 窗口安全开关
    await assert.rejects(() => bridge.fetchHtml('https://gqc2.top/neirong/1.html'), /隐藏窗口加载失败/);
    assert.equal(fromPartitionArg, '', '空分区=默认 Session，直连层才能复用隐藏窗口的 clearance Cookie');
    assert.ok(lastWindow, '应创建过隐藏窗口');
    assert.equal(lastWindow.options.show, false);
    assert.equal(lastWindow.options.webPreferences.partition, '');
    assert.equal(lastWindow.options.webPreferences.sandbox, true);
    assert.equal(lastWindow.options.webPreferences.contextIsolation, true);
    assert.equal(lastWindow.stopped, true, '加载失败后要 stop 掉仍在飞的导航，避免与队列下一项打架');

    // 2. 加载失败也要进冷却、发 failed 状态，且不能留下 unhandledRejection / 在途 Map 残留
    assert.ok(bridge._cooldownRemaining('https://gqc2.top') > 0, '异常路径也要记录失败冷却');
    assert.equal(statuses.some((s) => s.phase === 'verifying'), false, '普通加载失败不应误报 verifying 刷屏');
    assert.ok(statuses.some((s) => s.phase === 'failed'));
    assert.equal(bridge.getState().inFlight, 0);
    await assert.rejects(() => bridge.fetchHtml('https://gqc2.top/neirong/2.html'), /冷却中/);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(unhandled, [], '抓取失败不能派生未处理的 Promise rejection');

    // 3. 人工验证窗口只在真的等待验证时可显示
    assert.equal(bridge.showVerifyWindow().shown, false);
    bridge._manualPending = true;
    assert.equal(bridge.showVerifyWindow().shown, true);
    bridge.hideVerifyWindow();
    assert.equal(lastWindow.isVisible(), false);

    // 4. dispose 真销毁窗口（否则关主窗口不会退出进程）
    bridge.dispose();
    assert.equal(lastWindow.isDestroyed(), true);
    assert.equal(bridge.showVerifyWindow().shown, false);

    // 5. 白名单与超时口径：桌面端等人工验证不得超过页面侧桥超时
    assert.ok(config.MANUAL_VERIFY_WAIT_MS <= 90000);
    assert.ok(config.VERIFY_HEARTBEAT_MS < config.MANUAL_VERIFY_WAIT_MS);
    await assert.rejects(() => bridge.fetchHtml('https://example.com/x'), /白名单/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // 6. v1.2: 并发 403 队列内二次检查冷却，第二个请求不会再触发隐藏窗口加载
  let loadCalls = 0;
  const origLoad = FakeBrowserWindow.prototype.loadURL;
  FakeBrowserWindow.prototype.loadURL = function () {
    loadCalls++;
    return Promise.reject(new Error('模拟并发加载失败'));
  };
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vtb-desktop-bridge2-'));
  const b2 = new HiddenBrowserBridge({ cache: new HtmlCache(dir2), onStatus: () => {} });
  try {
    const results = await Promise.allSettled([
      b2.fetchHtml('https://gqc2.top/neirong/101.html'),
      b2.fetchHtml('https://gqc2.top/neirong/102.html'),
    ]);
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[1].status, 'rejected');
    assert.match(String(results[1].reason?.message || ''), /冷却中/);
    assert.equal(loadCalls, 1, '队列内二次冷却检查必须阻止第二个请求重开验证');
  } finally {
    b2.dispose();
    FakeBrowserWindow.prototype.loadURL = origLoad;
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  console.log('DESKTOP BRIDGE TESTS PASSED');
}

run().catch((err) => { console.error(err); process.exit(1); });
