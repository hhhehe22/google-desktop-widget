const { app, BrowserWindow, screen, session, Tray, Menu, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const REMOTE_URL = 'https://hhhehe22.github.io/google-desktop-widget/';

let win = null;
let loginWin = null;
let tray = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      win.show();
      win.focus();
    }
  });
}

function createTrayIcon() {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      let r = 66, g = 133, b = 244;
      if (x >= 8 && y < 8) { r = 234; g = 67; b = 53; }
      else if (x < 8 && y >= 8) { r = 251; g = 188; b = 4; }
      else if (x >= 8 && y >= 8) { r = 52; g = 168; b = 83; }
      buf[idx] = b;
      buf[idx + 1] = g;
      buf[idx + 2] = r;
      buf[idx + 3] = 255;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

const boundsFile = () => path.join(app.getPath('userData'), 'widget-bounds.json');

function getDefaultBounds() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const widgetWidth = 420;
  const margin = 16;
  return {
    width: widgetWidth,
    height: height - margin * 2,
    x: width - widgetWidth - margin,
    y: margin
  };
}

function loadBounds() {
  try {
    if (fs.existsSync(boundsFile())) {
      return JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    }
  } catch (_) {}
  return getDefaultBounds();
}

function saveBounds() {
  if (!win) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify(win.getBounds()));
  } catch (_) {}
}

function getExePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function isAutoStartEnabled() {
  return app.getLoginItemSettings({ path: getExePath() }).openAtLogin;
}

function setAutoStart(enabled) {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: getExePath()
  });
}

function loadWidgetUI() {
  win.loadURL(`${REMOTE_URL}?t=${Date.now()}`).catch(() => {
    win.loadFile(path.join(__dirname, 'docs', 'index.html'));
  });
}

function openLoginWindow() {
  if (loginWin) {
    loginWin.focus();
    return;
  }

  loginWin = new BrowserWindow({
    width: 480,
    height: 680,
    title: 'Google 로그인',
    autoHideMenuBar: true,
    webPreferences: {
      partition: 'persist:google',
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  // Electron 기본 User-Agent 그대로 로그인 페이지 로드
  loginWin.loadURL('https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com/');

  const handleNav = (_, url) => {
    if (url.startsWith('https://myaccount.google.com')) {
      if (win) win.webContents.send('widget:login-done');
      if (loginWin) loginWin.close();
    }
  };

  loginWin.webContents.on('did-navigate', handleNav);
  loginWin.webContents.on('did-navigate-in-page', handleNav);
  loginWin.on('closed', () => {
    loginWin = null;
  });
}

function createWidget() {
  const bounds = loadBounds();

  win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    resizable: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });

  loadWidgetUI();

  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  win.on('closed', () => {
    win = null;
  });

  createTray();
}

function createTray() {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('Google Desktop Widget');

  const updateMenu = () => {
    const contextMenu = Menu.buildFromTemplate([
      {
        label: '위젯 보이기 / 숨기기',
        click: () => (win.isVisible() ? win.hide() : win.show())
      },
      {
        label: '구글 계정 로그인',
        click: () => openLoginWindow()
      },
      {
        label: '항상 위에 고정',
        type: 'checkbox',
        checked: win.isAlwaysOnTop(),
        click: (item) => win.setAlwaysOnTop(item.checked)
      },
      {
        label: '윈도우 시작 시 자동 실행',
        type: 'checkbox',
        checked: isAutoStartEnabled(),
        click: (item) => setAutoStart(item.checked)
      },
      { type: 'separator' },
      {
        label: '최신 디자인으로 새로고침',
        click: () => loadWidgetUI()
      },
      {
        label: '위젯 위치 초기화',
        click: () => {
          win.setBounds(getDefaultBounds());
          saveBounds();
        }
      },
      {
        label: '로그아웃 (계정 전환)',
        click: async () => {
          const googleSession = session.fromPartition('persist:google');
          await googleSession.clearStorageData();
          loadWidgetUI();
        }
      },
      { type: 'separator' },
      {
        label: '종료',
        click: () => app.quit()
      }
    ]);
    tray.setContextMenu(contextMenu);
  };

  tray.on('click', () => (win.isVisible() ? win.hide() : win.show()));
  tray.on('right-click', updateMenu);
  updateMenu();
}

ipcMain.on('widget:hide', () => win && win.hide());
ipcMain.on('widget:quit', () => app.quit());
ipcMain.on('widget:reload-ui', () => win && loadWidgetUI());
ipcMain.on('widget:open-login', () => openLoginWindow());
ipcMain.handle('widget:get-autostart', () => isAutoStartEnabled());
ipcMain.handle('widget:toggle-autostart', () => {
  const next = !isAutoStartEnabled();
  setAutoStart(next);
  return next;
});

app.whenReady().then(createWidget);
