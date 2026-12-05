const { app, BrowserWindow, ipcMain, session, shell, screen, nativeTheme, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { isInterestingApiUrl, extractMediaFromGraphqlJson, searchPageExhausted } = require('./x-extractor');
const { expandKeyword, TARGET_LANGS } = require('./keyword-translator');

// Enable seamless video autoplay for the swipeable video feed
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const X_PARTITION = 'persist:x-desktop';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

let mainWindow = null;
let downloadedUpdateVersion = null;
let manualUpdateCheck = false;
let refreshAppMenu = null;

function notifyUpdateMessage(msg) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:message', msg);
  }
}

function installDownloadedUpdate() {
  if (!downloadedUpdateVersion || !app.isPackaged || process.platform !== 'win32') return false;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.quitAndInstall(true, true);
  return true;
}

function triggerUpdateCheck(manual = false) {
  if (!(app.isPackaged && process.platform === 'win32')) {
    if (manual) {
      notifyUpdateMessage('当前为源码开发模式，安装正式版后可自动从 GitHub Releases 更新');
    }
    return;
  }
  if (downloadedUpdateVersion) {
    if (manual) {
      notifyUpdateMessage(`新版本 v${downloadedUpdateVersion} 已下载，点右上角「安装更新」完成`);
    }
    return;
  }
  const { autoUpdater } = require('electron-updater');
  manualUpdateCheck = Boolean(manual);
  autoUpdater.checkForUpdates().catch(() => {});
}
const pipState = {
  active: false,
  normalBounds: null,
  wasMaximized: false,
  prevAlwaysOnTop: false,
  lastPipBounds: null,
};

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'x-flow-settings.json');
}

function getWatchedPath() {
  return path.join(app.getPath('userData'), 'x-flow-watched.json');
}

let watchedSet = null;
let watchedSaveTimer = null;

function ensureWatchedLoaded() {
  if (watchedSet) return watchedSet;
  try {
    const raw = fs.readFileSync(getWatchedPath(), 'utf-8');
    const arr = JSON.parse(raw);
    watchedSet = new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    watchedSet = new Set();
  }
  return watchedSet;
}

function flushWatchedSave() {
  if (!watchedSaveTimer) return;
  clearTimeout(watchedSaveTimer);
  watchedSaveTimer = null;
  const file = getWatchedPath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(Array.from(watchedSet)), 'utf-8');
    fs.renameSync(file + '.tmp', file);
  } catch (err) {
    console.error('[watched] save failed:', err);
    scheduleWatchedSave();
  }
}

function scheduleWatchedSave() {
  if (!watchedSaveTimer) watchedSaveTimer = setTimeout(flushWatchedSave, 1200);
}

app.on('before-quit', flushWatchedSave);

function loadSettings() {
  const defaults = {
    proxyMode: 'system', // 'system' | 'custom' | 'direct'
    proxyUrl: 'http://127.0.0.1:7890',
    autoNext: false,
    muted: false,
    volume: 0.85,
  };
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf-8');
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

function saveSettings(next) {
  const merged = { ...loadSettings(), ...next };
  try {
    fs.mkdirSync(path.dirname(getSettingsPath()), { recursive: true });
    fs.writeFileSync(getSettingsPath(), JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    console.error('[settings] failed to save:', err);
  }
  return merged;
}

async function applyProxy(settings) {
  const sessions = [session.defaultSession, session.fromPartition(X_PARTITION)];
  if (app.isPackaged && process.platform === 'win32') {
    sessions.push(require('electron-updater').autoUpdater.netSession);
  }
  let proxyConfig;
  if (settings.proxyMode === 'direct') {
    proxyConfig = { mode: 'direct' };
  } else if (settings.proxyMode === 'custom' && settings.proxyUrl && settings.proxyUrl.trim()) {
    proxyConfig = {
      mode: 'fixed_servers',
      proxyRules: settings.proxyUrl.trim(),
      proxyBypassRules: 'localhost,127.0.0.1,<local>',
    };
  } else {
    proxyConfig = { mode: 'system' };
  }

  for (const ses of sessions) {
    try {
      await ses.setProxy(proxyConfig);
    } catch (err) {
      console.error('[proxy] setProxy failed:', err);
    }
  }
}

function configureSessions() {
  const xSession = session.fromPartition(X_PARTITION);
  const sessions = [session.defaultSession, xSession];

  for (const ses of sessions) {
    ses.setUserAgent(CHROME_UA);

    // Ensure twimg video & image requests carry a clean X referer
    ses.webRequest.onBeforeSendHeaders(
      { urls: ['*://*.twimg.com/*', '*://video.twimg.com/*', '*://pbs.twimg.com/*'] },
      (details, callback) => {
        const headers = { ...details.requestHeaders };
        headers['Referer'] = 'https://x.com/';
        headers['Origin'] = 'https://x.com';
        callback({ requestHeaders: headers });
      }
    );
  }

  // Allow x.com OAuth / external popups cleanly
  xSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ['media', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write'];
    callback(allowed.includes(permission));
  });
}

function createWindow() {
  nativeTheme.themeSource = 'dark';

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 920,
    minHeight: 620,
    frame: false,
    darkTheme: true,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    title: 'X Flow',
    icon: path.join(__dirname, '../assets/x-flow.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/shell-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false,
    },
  });

  function buildAppMenu() {
    const updateLabel = downloadedUpdateVersion
      ? `立即重启并更新至 v${downloadedUpdateVersion}`
      : '检查更新…';
    const menu = Menu.buildFromTemplate([
      {
        label: 'X Flow',
        submenu: [
          {
            label: `版本 v${app.getVersion()}`,
            enabled: false,
          },
          {
            label: updateLabel,
            click: () => {
              if (downloadedUpdateVersion) installDownloadedUpdate();
              else triggerUpdateCheck(true);
            },
          },
          { type: 'separator' },
          {
            label: '网络代理设置…',
            accelerator: 'CmdOrCtrl+,',
            click: () => mainWindow?.webContents.send('menu:command', 'open-settings'),
          },
          {
            label: '清除已看视频去重记录',
            click: () => {
              ensureWatchedLoaded().clear();
              scheduleWatchedSave();
              mainWindow?.webContents.send('menu:command', 'watched-cleared');
            },
          },
          { type: 'separator' },
          { role: 'quit', label: '退出' },
        ],
      },
      {
        label: '视图',
        submenu: [
          {
            label: '切换浏览 / 沉浸流',
            accelerator: 'CmdOrCtrl+1',
            click: () => mainWindow?.webContents.send('menu:command', 'toggle-mode'),
          },
          {
            label: '画中画悬浮窗',
            accelerator: 'CmdOrCtrl+Shift+P',
            click: () => mainWindow?.webContents.send('menu:command', 'toggle-pip'),
          },
          {
            label: '刷新当前页',
            accelerator: 'CmdOrCtrl+R',
            click: () => mainWindow?.webContents.send('menu:command', 'reload-x'),
          },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '全屏' },
          { role: 'toggleDevTools', label: '开发者工具' },
        ],
      },
    ]);
    Menu.setApplicationMenu(menu);
  }
  refreshAppMenu = buildAppMenu;
  buildAppMenu();

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.once('ready-to-show', () => {
    console.log('[main] ready-to-show');
    mainWindow?.show();
    mainWindow?.focus();
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[main] did-fail-load:', code, desc, url);
  });
  console.log('[main] BrowserWindow created, visible:', mainWindow.isVisible());

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', false);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  let mainXWebContentsId = null;

  // Handle webview new-window requests & attach CDP network sniffer to main X webview
  mainWindow.webContents.on('did-attach-webview', (_event, wc) => {
    wc.setUserAgent(CHROME_UA);

    if (mainXWebContentsId === null) {
      mainXWebContentsId = wc.id;
      attachNetworkExtractor(wc);
      wc.once('destroyed', () => {
        if (mainXWebContentsId === wc.id) mainXWebContentsId = null;
      });
    }

    wc.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (
          parsed.hostname === 'x.com' ||
          parsed.hostname.endsWith('.x.com') ||
          parsed.hostname === 'twitter.com' ||
          parsed.hostname.endsWith('.twitter.com') ||
          parsed.hostname === 'accounts.google.com' ||
          parsed.hostname === 'appleid.apple.com'
        ) {
          return { action: 'allow' };
        }
      } catch {
        // ignore invalid url
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

function attachNetworkExtractor(wc) {
  try {
    wc.debugger.attach('1.3');
  } catch (err) {
    console.error('[debugger] attach failed:', err);
    return;
  }

  const tracked = new Map();
  const documentStartTimes = new Map();

  wc.debugger.on('message', async (_event, method, params) => {
    if (method === 'Network.requestWillBeSent' && params.type === 'Document') {
      documentStartTimes.set(params.loaderId, params.wallTime * 1000);
      if (documentStartTimes.size > 256) documentStartTimes.delete(documentStartTimes.keys().next().value);
    } else if (method === 'Network.responseReceived') {
      const url = params?.response?.url || '';
      const mime = params?.response?.mimeType || '';
      if (params.response.status >= 200 && params.response.status < 300 &&
          isInterestingApiUrl(url) && (mime.includes('json') || mime === '')) {
        if (tracked.size > 250) {
          const oldest = tracked.keys().next().value;
          tracked.delete(oldest);
        }
        tracked.set(params.requestId, { reqUrl: url, documentStartedAt: documentStartTimes.get(params.loaderId) });
      }
    } else if (method === 'Network.loadingFinished') {
      const request = tracked.get(params.requestId);
      if (!request) return;
      const { reqUrl, documentStartedAt } = request;
      tracked.delete(params.requestId);

      try {
        const res = await wc.debugger.sendCommand('Network.getResponseBody', {
          requestId: params.requestId,
        });
        if (!res || !res.body) return;
        const text = res.base64Encoded
          ? Buffer.from(res.body, 'base64').toString('utf8')
          : res.body;
        const json = JSON.parse(text);
        if (reqUrl.includes('/account/settings.json') && json?.screen_name) {
          saveSettings({ myScreenName: json.screen_name });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('x:profile', { screenName: json.screen_name });
          }
          return;
        }
        const pageUrl = wc.isDestroyed() ? '' : wc.getURL();
        const extracted = extractMediaFromGraphqlJson(json, reqUrl, pageUrl);
        extracted.documentStartedAt = documentStartedAt;
        if (extracted.source === '搜索') {
          const params = new URL(reqUrl).searchParams;
          const variables = JSON.parse(params.get('variables') || '{}');
          extracted.searchQuery = variables.rawQuery ?? params.get('q');
          extracted.searchProduct = variables.product;
          extracted.searchExhausted = searchPageExhausted(json, variables.cursor);
        }
        if ((extracted.videos.length > 0 || extracted.searchExhausted !== undefined) &&
            mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('x:media-batch', extracted);
        }
      } catch {
        // Ignore non-JSON or aborted responses
      }
    } else if (method === 'Network.loadingFailed') {
      tracked.delete(params.requestId);
    }
  });

  wc.debugger.sendCommand('Network.enable', { maxPostDataSize: 65536 }).catch((err) => {
    console.error('[debugger] Network.enable failed:', err);
  });
}

function resolveXPreloadUrl() {
  const srcPreload = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'main', 'x-preload.js')
    : path.join(__dirname, 'x-preload.js');
  // Electron <webview preload> can reject UNC file://host/share URLs on Windows;
  // mirror x-preload.js to local userData when running from a network share.
  if (srcPreload.startsWith('\\\\')) {
    const localPreload = path.join(app.getPath('userData'), 'x-preload.js');
    try {
      fs.mkdirSync(path.dirname(localPreload), { recursive: true });
      fs.copyFileSync(srcPreload, localPreload);
      return pathToFileURL(localPreload).href;
    } catch (err) {
      console.error('[preload] failed to mirror UNC preload:', err);
    }
  }
  return pathToFileURL(srcPreload).href;
}

function registerIpc() {
  ipcMain.handle('app:get-config', () => {
    return {
      xPreloadUrl: resolveXPreloadUrl(),
      partition: X_PARTITION,
      settings: loadSettings(),
      watchedIds: Array.from(ensureWatchedLoaded()),
      version: app.getVersion(),
    };
  });

  ipcMain.handle('watched:record', (_event, ids) => {
    const set = ensureWatchedLoaded();
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (id) set.add(String(id));
      }
      scheduleWatchedSave();
    }
    return set.size;
  });

  ipcMain.handle('watched:get-recent', () => {
    const set = ensureWatchedLoaded();
    return Array.from(set).filter(key => !key.startsWith('media:')).slice(-70)
      .map(key => key.replace(/^post:/, ''));
  });

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    } else {
      mainWindow.maximize();
      return true;
    }
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('window:set-always-on-top', (_event, flag) => {
    const next = Boolean(flag);
    if (!pipState.active) {
      pipState.prevAlwaysOnTop = next;
      mainWindow?.setAlwaysOnTop(next);
    }
    return next;
  });

  ipcMain.handle('window:set-pip', (_event, enabled) => {
    if (!mainWindow) return false;
    const next = Boolean(enabled);
    if (next === pipState.active) return pipState.active;

    if (next) {
      pipState.wasMaximized = mainWindow.isMaximized();
      pipState.prevAlwaysOnTop = mainWindow.isAlwaysOnTop();
      if (pipState.wasMaximized) {
        mainWindow.unmaximize();
      }
      pipState.normalBounds = mainWindow.getBounds();

      mainWindow.setMinimumSize(260, 320);
      mainWindow.setAlwaysOnTop(true, 'floating');

      let targetBounds = pipState.lastPipBounds;
      if (!targetBounds) {
        const display = screen.getDisplayMatching(pipState.normalBounds);
        const work = display.workArea;
        const w = 360;
        const h = Math.min(620, Math.max(460, work.height - 80));
        targetBounds = {
          width: w,
          height: h,
          x: Math.round(work.x + work.width - w - 24),
          y: Math.round(work.y + work.height - h - 24),
        };
      }
      mainWindow.setBounds(targetBounds, true);
      pipState.active = true;
    } else {
      pipState.lastPipBounds = mainWindow.getBounds();
      mainWindow.setMinimumSize(920, 620);
      mainWindow.setAlwaysOnTop(pipState.prevAlwaysOnTop);
      if (pipState.normalBounds) {
        mainWindow.setBounds(pipState.normalBounds, true);
      }
      if (pipState.wasMaximized) {
        mainWindow.maximize();
      }
      pipState.active = false;
    }

    return pipState.active;
  });

  ipcMain.handle('update:check', () => {
    triggerUpdateCheck(true);
  });

  ipcMain.handle('update:install', () => installDownloadedUpdate());

  ipcMain.handle('search:expand-keyword', async (_event, keyword, languages) => {
    const text = typeof keyword === 'string' ? keyword.trim() : '';
    if (!text || text.length > 120) return [];
    const langs = Array.isArray(languages)
      ? [...new Set(languages)].filter(lang => TARGET_LANGS.includes(lang))
      : TARGET_LANGS;
    if (!langs.length) return [];
    try {
      return await expandKeyword(session.defaultSession, text, langs);
    } catch (err) {
      console.error('[translate] expand keyword failed:', err);
      return [];
    }
  });

  ipcMain.handle('settings:save', async (_event, partial) => {
    const updated = saveSettings(partial);
    if ('proxyMode' in partial || 'proxyUrl' in partial) {
      await applyProxy(updated);
    }
    return updated;
  });

  ipcMain.handle('shell:open-external', (_event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  });
}

// Only one instance may run: a second copy would own its own window and
// processes, so closing the visible window would leave the other one running
// (and holding the install files). A second launch just brings the first
// window back to front.
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
} else {
  app.quit();
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  configureSessions();
  await applyProxy(loadSettings());
  registerIpc();
  createWindow();
  if (app.isPackaged && process.platform === 'win32') {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.allowPrerelease = false;
    autoUpdater.autoDownload = true;
    // Updates are installed only when the user clicks the toolbar button (or
    // the menu item); quitting the app normally never triggers an install.
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('update-available', (info) => {
      manualUpdateCheck = false;
      if (info?.version) {
        notifyUpdateMessage(`发现新版本 v${info.version}，正在后台下载…`);
      }
    });
    autoUpdater.on('update-not-available', () => {
      if (manualUpdateCheck) {
        manualUpdateCheck = false;
        notifyUpdateMessage(`当前已是最新版本 (v${app.getVersion()})`);
      }
    });
    autoUpdater.on('update-downloaded', (info) => {
      downloadedUpdateVersion = info?.version || null;
      refreshAppMenu?.();
      if (downloadedUpdateVersion && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:ready', { version: downloadedUpdateVersion });
        notifyUpdateMessage(`新版本 v${downloadedUpdateVersion} 已下载，点右上角「安装更新」重启完成`);
      }
    });
    autoUpdater.on('error', (error) => {
      console.warn('[update]', error.message);
      if (manualUpdateCheck) {
        manualUpdateCheck = false;
        notifyUpdateMessage('检查更新失败，请检查网络或代理设置');
      }
    });

    const initialTimer = setTimeout(() => triggerUpdateCheck(false), 5000);
    const intervalTimer = setInterval(() => triggerUpdateCheck(false), 6 * 60 * 60 * 1000);
    app.once('before-quit', () => {
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
