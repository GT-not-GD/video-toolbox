'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, Menu, shell, dialog } = require('electron');
const config = require('./config');
const { HtmlCache } = require('./cache');
const { HiddenBrowserBridge } = require('./hidden-browser');
const { startStaticServer } = require('./server');

let mainWin = null;
let staticServer = null;
let bridge = null;
let cache = null;

function renderPrefsPath() {
  return path.join(app.getPath('userData'), 'render-prefs.json');
}

function loadDisableGpu() {
  try {
    const raw = JSON.parse(fs.readFileSync(renderPrefsPath(), 'utf8'));
    return Boolean(raw && raw.disableGpu);
  } catch {
    return false;
  }
}

function saveDisableGpu(val) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(renderPrefsPath(), JSON.stringify({ disableGpu: Boolean(val) }), 'utf8');
  } catch {
    // 忽略写入失败
  }
}

// 若用户开启了兼容渲染（修复部分显卡驱动下「有声音黑屏」），必须在 ready 前禁用 GPU 加速
const gpuDisabled = loadDisableGpu() || process.argv.includes('--disable-gpu');
if (gpuDisabled) {
  app.disableHardwareAcceleration();
}

// 保证只运行一个桌面端实例，避免重复打开隐藏窗口或争抢缓存索引
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin && !mainWin.isDestroyed()) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });
}

function sendStatus(payload) {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('vtb:status', payload);
  }
}

function registerIpc() {
  ipcMain.handle('vtb:fetch', async (_ev, payload) => {
    const url = typeof payload?.url === 'string' ? payload.url : '';
    const referer = typeof payload?.referer === 'string' ? payload.referer : '';
    const force = Boolean(payload?.force);
    return bridge.fetchHtml(url, referer, { force });
  });

  ipcMain.handle('vtb:show-verify', () => bridge.showVerifyWindow());
  ipcMain.handle('vtb:hide-verify', () => bridge.hideVerifyWindow());
  ipcMain.handle('vtb:state', () => bridge.getState());
  ipcMain.handle('vtb:clear-cache', () => {
    cache.clear();
    return { cleared: true };
  });
}

function buildMenu() {
  const template = [
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        {
          label: gpuDisabled ? '关闭兼容渲染（恢复 GPU 加速并重启）' : '兼容渲染（修复黑屏并重启）',
          click: () => {
            saveDisableGpu(!gpuDisabled);
            app.relaunch();
            app.quit();
          },
        },
        {
          label: '显示验证窗口',
          click: () => bridge && bridge.showVerifyWindow(),
        },
        {
          label: '清理抓取缓存',
          click: () => cache && cache.clear(),
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow(startUrl) {
  mainWin = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    title: '我的影片整理库',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  // 禁止在主应用里随意弹出新窗口；外部链接交给系统默认浏览器
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWin.on('closed', () => {
    mainWin = null;
    shutdown().catch(() => {}).finally(() => app.quit());
  });

  await mainWin.loadURL(startUrl);
}

app.whenReady().then(async () => {
  if (!gotLock) return;

  const userDataDir = app.getPath('userData');
  cache = new HtmlCache(path.join(userDataDir, 'html-cache'));
  cache.load();

  staticServer = await startStaticServer({
    pagesDir: app.isPackaged ? path.join(process.resourcesPath, 'pages') : config.PAGES_DIR,
    host: config.LOCAL_HOST,
    port: config.LOCAL_PORT,
  });

  bridge = new HiddenBrowserBridge({
    cache,
    onStatus: sendStatus,
    mainWindow: () => mainWin,
  });

  registerIpc();
  buildMenu();
  await createMainWindow(staticServer.url);
}).catch((err) => {
  console.error('[vtb-desktop] 启动失败:', err);
  try { dialog.showErrorBox('影片整理库启动失败', String(err?.message || err)); } catch {}
  app.quit();
});

async function shutdown() {
  if (bridge) {
    bridge.dispose();
    bridge = null;
  }
  if (cache) {
    cache.flush();
  }
  if (staticServer) {
    await staticServer.close();
    staticServer = null;
  }
}

app.on('before-quit', () => {
  shutdown().catch(() => {});
});

app.on('window-all-closed', () => {
  app.quit();
});
