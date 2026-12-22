const { app, BrowserWindow, screen, session, Tray, Menu, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// GitHub Pages 주소 (저장소 이름이 다르면 아래 주소를 수정하세요)
const REMOTE_URL = 'https://hhhehe22.github.io/google-desktop-widget/';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let win = null;
let tray = null;

// 중복 실행 방지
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

// 별도 이미지 파일 없이 트레이용 4색 아이콘 생성 (16x16 BGRA)
function createTrayIcon() {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      let r = 66, g = 133, b = 244; // 파랑
      if (x >= 8 && y < 8) { r = 234; g = 67; b = 53; }       // 빨강
      else if (x < 8 && y >= 8) { r = 251; g = 188; b = 4; }  // 노랑
      else if (x >= 8 && y >= 8) { r = 52; g = 168; b = 83; } // 초록
      buf[idx] = b;
      buf[idx + 1] = g;
      buf[idx + 2] = r;
      buf[idx + 3] = 255;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

// 창 위치/크기 저장 경로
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

// 포터블 exe 경로를 정확히 잡아 자동 실행 설정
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
  // 원격 GitHub Pages를 불러오고, 인터넷이 끊겼을 때는 내장 HTML로 대체
  win.loadURL(`${REMOTE_URL}?t=${Date.now()}`).catch(() => {
    win.loadFile(path.join(__dirname, 'docs', 'index.html'));
  });
}

function createWidget() {
  const googleSession = session.fromPartition('persist:google');
  googleSession.setUserAgent(CHROME_UA);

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

// HTML 화면 버튼과 연결되는 IPC 통신
ipcMain.on('widget:hide', () => win && win.hide());
ipcMain.on('widget:quit', () => app.quit());
ipcMain.on('widget:reload-ui', () => win && loadWidgetUI());
ipcMain.handle('widget:get-autostart', () => isAutoStartEnabled());
ipcMain.handle('widget:toggle-autostart', () => {
  const next = !isAutoStartEnabled();
  setAutoStart(next);
  return next;
});

app.whenReady().then(createWidget);
