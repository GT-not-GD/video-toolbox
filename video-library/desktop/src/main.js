'use strict';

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
    // 隐藏工作窗口的 close 事件永远 preventDefault + hide，window-all-closed 不会触发；
    // 关主窗口时必须主动销毁工作窗口并退出，否则进程带着隐藏窗口常驻后台。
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
  if (staticServer) {
    await staticServer.close();
    staticServer = null;
  }
}

app.on('before-quit', () => {
  shutdown().catch(() => {});
});

// 随开随关：所有主窗口关闭即退出进程，不在后台常驻占资源
app.on('window-all-closed', () => {
  app.quit();
});
