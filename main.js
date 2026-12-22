const {
  app,
  BrowserWindow,
  screen,
  session,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  shell,
  safeStorage
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const REMOTE_URL = 'https://hhhehe22.github.io/google-desktop-widget/';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
].join(' ');

let win = null;
let keepPopupWin = null;
let keepHiddenWin = null;
let keepSyncInProgress = false;
let tray = null;
let activeAuthServer = null;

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

// ─── 파일 경로 헬퍼 ───
const userDataPath = (file) => path.join(app.getPath('userData'), file);
const boundsFile = () => userDataPath('widget-bounds.json');
const tokenFile = () => userDataPath('google-oauth-tokens.dat');
const keepCacheFile = () => userDataPath('keep-cache.json');

function loadOAuthConfig() {
  const candidates = [
    userDataPath('oauth-config.json'),
    path.join(__dirname, 'oauth-config.json')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (parsed.clientId && parsed.clientSecret) {
          return {
            clientId: String(parsed.clientId).trim(),
            clientSecret: String(parsed.clientSecret).trim()
          };
        }
      }
    } catch (_) {}
  }
  return null;
}

// ─── 토큰 안전 저장 / 로드 ───
function saveTokens(tokens) {
  try {
    const raw = JSON.stringify(tokens);
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      const enc = safeStorage.encryptString(raw);
      fs.writeFileSync(tokenFile(), enc);
    } else {
      fs.writeFileSync(tokenFile(), raw, 'utf8');
    }
  } catch (err) {
    console.error('saveTokens error:', err);
  }
}

function loadTokens() {
  try {
    if (!fs.existsSync(tokenFile())) return null;
    const buf = fs.readFileSync(tokenFile());
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      try {
        return JSON.parse(safeStorage.decryptString(buf));
      } catch (_) {
        return JSON.parse(buf.toString('utf8'));
      }
    }
    return JSON.parse(buf.toString('utf8'));
  } catch (_) {
    return null;
  }
}

function clearTokens() {
  try {
    if (fs.existsSync(tokenFile())) fs.unlinkSync(tokenFile());
  } catch (_) {}
}

// ─── OAuth 2.0 Loopback 로그인 (기본 브라우저) ───
function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function startGoogleOAuthLogin() {
  const cfg = loadOAuthConfig();
  if (!cfg) {
    throw new Error('OAuth 설정(oauth-config.json)을 찾을 수 없습니다. GitHub Secrets를 확인해 주세요.');
  }

  if (activeAuthServer) {
    try { activeAuthServer.close(); } catch (_) {}
    activeAuthServer = null;
  }

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const stateToken = base64Url(crypto.randomBytes(16));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (activeAuthServer) {
        try { activeAuthServer.close(); } catch (_) {}
        activeAuthServer = null;
      }
      if (err) reject(err);
      else resolve(data);
    };

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end();
          return;
        }

        const error = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        const returnedState = reqUrl.searchParams.get('state');

        if (error || !code || returnedState !== stateToken) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!doctype html><html lang="ko"><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;background:#f8fafc;color:#1e293b;">
              <div style="text-align:center;padding:32px;background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.08);">
                <h2>로그인 취소 또는 오류</h2>
                <p>창을 닫고 위젯에서 다시 시도해 주세요. (${error || 'invalid_state'})</p>
              </div>
            </body></html>
          `);
          finish(new Error(error || 'OAuth 로그인에 실패했습니다.'));
          return;
        }

        const port = server.address().port;
        const redirectUri = `http://127.0.0.1:${port}/callback`;

        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            code,
            code_verifier: codeVerifier,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code'
          })
        });

        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.access_token) {
          throw new Error(tokenData.error_description || tokenData.error || '토큰 발급 실패');
        }

        let userInfo = { email: '', name: '' };
        try {
          const uRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
          });
          if (uRes.ok) {
            const u = await uRes.json();
            userInfo = { email: u.email || '', name: u.name || '' };
          }
        } catch (_) {}

        const stored = {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token || (loadTokens()?.refresh_token || ''),
          expires_at: Date.now() + (Number(tokenData.expires_in || 3600) * 1000),
          user: userInfo
        };
        saveTokens(stored);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!doctype html><html lang="ko"><body style="font-family:'Malgun Gothic',sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:linear-gradient(135deg,#e0ecff,#f5f3ff);color:#1e293b;">
            <div style="text-align:center;padding:36px 44px;background:rgba(255,255,255,0.9);border-radius:20px;box-shadow:0 12px 36px rgba(15,23,42,0.12);">
              <div style="font-size:40px;margin-bottom:10px;">✓</div>
              <h2 style="margin:0 0 8px;">Google 계정 연결 완료</h2>
              <p style="margin:0;color:#475569;font-size:14px;">${userInfo.email || '로그인되었습니다.'}<br/>이 브라우저 탭을 닫고 바탕화면 위젯을 확인해 주세요.</p>
            </div>
          </body></html>
        `);

        if (win) {
          win.show();
          win.webContents.send('auth:changed', { loggedIn: true, user: userInfo });
        }
        finish(null, { loggedIn: true, user: userInfo });
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>로그인 처리 중 오류가 발생했습니다.</h2>');
        finish(err);
      }
    });

    const timeoutId = setTimeout(() => {
      finish(new Error('로그인 시간이 초과되었습니다. 다시 시도해 주세요.'));
    }, 5 * 60 * 1000);

    server.listen(0, '127.0.0.1', () => {
      activeAuthServer = server;
      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', cfg.clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', OAUTH_SCOPES);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', stateToken);

      shell.openExternal(authUrl.toString());
    });

    server.on('error', (err) => finish(err));
  });
}

async function refreshAccessToken(tokens) {
  const cfg = loadOAuthConfig();
  if (!cfg || !tokens || !tokens.refresh_token) {
    clearTokens();
    if (win) win.webContents.send('auth:changed', { loggedIn: false, user: null });
    throw new Error('로그인이 필요합니다.');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: tokens.refresh_token,
      grant_type: 'refresh_token'
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    if (data.error === 'invalid_grant') {
      clearTokens();
      if (win) win.webContents.send('auth:changed', { loggedIn: false, user: null });
    }
    throw new Error(data.error_description || '토큰 갱신에 실패했습니다.');
  }

  const updated = {
    ...tokens,
    access_token: data.access_token,
    expires_at: Date.now() + (Number(data.expires_in || 3600) * 1000)
  };
  saveTokens(updated);
  return updated.access_token;
}

async function getValidAccessToken(forceRefresh = false) {
  const tokens = loadTokens();
  if (!tokens || !tokens.access_token) {
    throw new Error('AUTH_REQUIRED');
  }
  if (forceRefresh || !tokens.expires_at || Date.now() > tokens.expires_at - 60000) {
    return refreshAccessToken(tokens);
  }
  return tokens.access_token;
}

async function googleApiFetch(url, options = {}, retried = false) {
  const token = await getValidAccessToken(retried);
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  if (res.status === 401 && !retried) {
    return googleApiFetch(url, options, true);
  }
  if (res.status === 204) return { ok: true };

  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (_) {}

  if (!res.ok) {
    const msg = json?.error?.message || `Google API 오류 (${res.status})`;
    throw new Error(msg);
  }
  return json;
}

// ─── Google Keep 백그라운드 데이터 추출 & 팝업 ───
function loadKeepCache() {
  try {
    if (fs.existsSync(keepCacheFile())) {
      return JSON.parse(fs.readFileSync(keepCacheFile(), 'utf8'));
    }
  } catch (_) {}
  return { loggedIn: false, notes: [], labels: [], updatedAt: null };
}

function saveKeepCache(data) {
  try {
    fs.writeFileSync(keepCacheFile(), JSON.stringify(data), 'utf8');
  } catch (_) {}
}

const KEEP_SCRAPER_JS = `
(function() {
  try {
    const url = location.href || '';
    if (url.includes('accounts.google.com') || url.includes('workspace.google.com')) {
      return { loggedIn: false, notes: [], labels: [] };
    }

    // 1) 사이드바 라벨 목록 추출
    const labelSet = new Set();
    const skipLabels = new Set(['메모', '알림', '라벨 수정', '보관처리', '휴지통', 'Notes', 'Reminders', 'Edit labels', 'Archive', 'Trash', 'Google Keep', '기본 메뉴', 'Main menu']);
    document.querySelectorAll('[role="navigation"] [role="menuitem"], [role="navigation"] li, [role="navigation"] a, a[href*="#label/"]').forEach((el) => {
      const txt = (el.innerText || el.textContent || '').trim();
      if (txt && txt.length <= 28 && !skipLabels.has(txt) && !txt.includes('\\n')) {
        labelSet.add(txt);
      }
    });

    // 2) 배경색을 글래스 틴트 이름으로 매핑
    function mapColor(rgb) {
      if (!rgb || rgb === 'rgba(0, 0, 0, 0)' || rgb === 'transparent') return 'default';
      const m = rgb.match(/\\d+/g);
      if (!m || m.length < 3) return 'default';
      const [r, g, b] = m.map(Number);
      if (r > 245 && g > 245 && b > 245) return 'default';
      if (r < 45 && g < 45 && b < 50) return 'default';
      if (r > 235 && g > 225 && b < 210) return 'cream';
      if (r > 235 && g > 190 && b < 200) return 'peach';
      if (r > 230 && g < 210 && b > 210) return 'rose';
      if (g >= r && g >= b && b < 225) return 'mint';
      if (b >= r && b >= g && r < 225) return 'sky';
      if (r > 200 && b > 225) return 'lavender';
      return 'gray';
    }

    // 3) 메모 카드 탐지 (작성창 완전 제외)
    const rawCards = Array.from(document.querySelectorAll('.IZ65Hb-n0tgWb'));
    const notes = [];
    const seen = new Set();

    rawCards.forEach((card, idx) => {
      const cardText = (card.innerText || '').trim();
      if (!cardText) return;
      // 상단 "메모 작성..." / "Take a note..." 입력창 제외
      if (
        cardText === '메모 작성...' ||
        cardText === 'Take a note...' ||
        cardText.startsWith('메모 작성...') ||
        cardText.startsWith('Take a note...') ||
        card.querySelector('[aria-label*="메모 작성"], [aria-label*="Take a note"]')
      ) {
        return;
      }
      const rect = card.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 40) return;

      // 고정 여부: 언핀 버튼 존재 여부
      const unpinBtn = card.querySelector('[aria-label*="고정 해제"], [aria-label*="Unpin"]');
      const pinned = Boolean(unpinBtn);

      // 카드 내 라벨 추출 (라벨 삭제 버튼 기준 + 칩 기준)
      const cardLabels = [];
      card.querySelectorAll('[aria-label*="라벨 삭제"], [aria-label*="Remove label"]').forEach((delBtn) => {
        const chip = delBtn.parentElement;
        if (chip) {
          const t = (chip.innerText || '').trim();
          if (t && t.length <= 28 && !t.includes('\\n')) {
            if (!cardLabels.includes(t)) cardLabels.push(t);
            labelSet.add(t);
          }
        }
      });
      card.querySelectorAll('[role="link"], .Q0hgme-LgbsSe, .XKSfm-L9AdLc').forEach((chip) => {
        const t = (chip.innerText || '').trim();
        if (t && t.length <= 24 && !t.includes('\\n') && labelSet.has(t)) {
          if (!cardLabels.includes(t)) cardLabels.push(t);
        }
      });

      // 제목 추출
      let title = '';
      const titleEl = card.querySelector('.r4nke-YPqjbf, [role="heading"]');
      if (titleEl) {
        const tt = (titleEl.innerText || '').trim();
        if (tt && tt !== '메모 작성...' && tt !== 'Take a note...') title = tt;
      }

      // 체크리스트 추출
      const checklist = [];
      const checkEls = card.querySelectorAll('[role="checkbox"]');
      checkEls.forEach((cb) => {
        const checked = cb.getAttribute('aria-checked') === 'true';
        const row = cb.closest('[role="listitem"]') || cb.parentElement;
        let text = '';
        if (row) {
          const cloned = row.cloneNode(true);
          cloned.querySelectorAll('button, [role="button"], [role="checkbox"]').forEach(n => n.remove());
          text = (cloned.innerText || cloned.textContent || '').trim();
        }
        if (text) checklist.push({ text, checked });
      });

      // 본문 추출
      let body = '';
      const bodyEl = card.querySelector('.h1U9Be-YPqjbf, .Q0hgme-yfqBxc');
      if (bodyEl) {
        body = (bodyEl.innerText || '').trim();
      } else if (checklist.length === 0) {
        const lines = cardText.split('\\n').map(s => s.trim()).filter(s => s && !cardLabels.includes(s));
        if (title && lines[0] === title) lines.shift();
        body = lines.slice(0, 6).join('\\n');
      }

      const surface = card.querySelector('.IZ65Hb-TBnied') || card;
      const bgColor = getComputedStyle(surface).backgroundColor;
      const color = mapColor(bgColor);

      if (!title && !body && checklist.length === 0) return;
      const dedupKey = title + '|' + body.slice(0, 40) + '|' + checklist.map(c => c.text).join(',');
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      notes.push({
        id: 'keep_' + idx,
        title: title.slice(0, 80),
        body: body.slice(0, 400),
        checklist: checklist.slice(0, 8),
        labels: cardLabels,
        pinned,
        color
      });
    });

    notes.sort((a, b) => Number(b.pinned) - Number(a.pinned));

    return {
      loggedIn: true,
      notes,
      labels: Array.from(labelSet),
      updatedAt: Date.now()
    };
  } catch (e) {
    return { loggedIn: false, error: String(e), notes: [], labels: [] };
  }
})();
`;

async function syncKeepNotes() {
  if (keepSyncInProgress) return loadKeepCache();
  keepSyncInProgress = true;

  try {
    if (!keepHiddenWin || keepHiddenWin.isDestroyed()) {
      keepHiddenWin = new BrowserWindow({
        width: 1280,
        height: 960,
        show: false,
        webPreferences: {
          partition: 'persist:google',
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      keepHiddenWin.on('closed', () => { keepHiddenWin = null; });
    }

    await keepHiddenWin.loadURL('https://keep.google.com/u/0/#home');

    // 로그인 페이지로 리다이렉트됐는지 확인 & 메모 렌더링 대기 (최대 9초)
    let result = { loggedIn: false, notes: [], labels: [] };
    for (let i = 0; i < 12; i++) {
      const currentUrl = keepHiddenWin.webContents.getURL();
      if (currentUrl.includes('accounts.google.com') || currentUrl.includes('workspace.google.com')) {
        result = { loggedIn: false, notes: [], labels: [], updatedAt: Date.now() };
        break;
      }
      await new Promise((r) => setTimeout(r, 750));
      result = await keepHiddenWin.webContents.executeJavaScript(KEEP_SCRAPER_JS);
      if (result.loggedIn && (result.notes.length > 0 || i >= 4)) {
        break;
      }
    }

    saveKeepCache(result);
    if (win && !win.isDestroyed()) {
      win.webContents.send('keep:updated', result);
    }
    return result;
  } catch (err) {
    console.error('syncKeepNotes error:', err);
    return loadKeepCache();
  } finally {
    keepSyncInProgress = false;
  }
}


async function createKeepNote({ title = '', body = '' } = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanBody = String(body || '').trim();
  if (!cleanTitle && !cleanBody) {
    throw new Error('제목 또는 내용을 입력해 주세요.');
  }

  if (!keepHiddenWin || keepHiddenWin.isDestroyed()) {
    keepHiddenWin = new BrowserWindow({
      width: 1280,
      height: 960,
      show: false,
      webPreferences: {
        partition: 'persist:google',
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    keepHiddenWin.on('closed', () => { keepHiddenWin = null; });
  }

  const curUrl = keepHiddenWin.webContents.getURL() || '';
  if (!curUrl.includes('keep.google.com/u/0/#home')) {
    await keepHiddenWin.loadURL('https://keep.google.com/u/0/#home');
  }

  // Keep 홈 화면 및 작성창이 로드될 때까지 최대 6초 대기
  for (let i = 0; i < 12; i++) {
    const u = keepHiddenWin.webContents.getURL() || '';
    if (u.includes('accounts.google.com') || u.includes('workspace.google.com')) {
      throw new Error('먼저 Google Keep에 로그인해 주세요.');
    }
    const ready = await keepHiddenWin.webContents.executeJavaScript(`
      Boolean(
        document.querySelector('[aria-label*="메모 작성"], [aria-label*="Take a note"], [role="textbox"]')
      )
    `).catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const script = `
    (async function() {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const titleText = ${JSON.stringify(cleanTitle)};
      const bodyText = ${JSON.stringify(cleanBody)};

      function isVisible(el) {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 10 && r.height > 10;
      }

      // 1. 메모 작성창 열기 (부분 일치 + role="textbox" + 텍스트 탐색)
      let trigger =
        Array.from(document.querySelectorAll('[aria-label*="메모 작성"], [aria-label*="Take a note"]')).find(isVisible) ||
        Array.from(document.querySelectorAll('div, span')).find(el => {
          if (!isVisible(el)) return false;
          const t = (el.textContent || '').trim();
          return el.children.length === 0 && (t.includes('메모 작성') || t.includes('Take a note'));
        }) ||
        Array.from(document.querySelectorAll('[role="textbox"]')).find(isVisible);

      if (!trigger) {
        return { ok: false, error: 'Keep 화면이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.' };
      }

      trigger.focus();
      trigger.click();
      await wait(550);

      // 2. 열린 작성창에서 제목/본문 입력칸 찾기
      const visibleBoxes = Array.from(document.querySelectorAll('[role="textbox"], [contenteditable="true"]')).filter(isVisible);

      const titleEl =
        visibleBoxes.find(el => /제목|Title/i.test(el.getAttribute('aria-label') || '')) ||
        (visibleBoxes.length >= 2 ? visibleBoxes[0] : null);

      const bodyEl =
        visibleBoxes.find(el => /메모 작성|Take a note/i.test(el.getAttribute('aria-label') || '')) ||
        (visibleBoxes.length >= 2 ? visibleBoxes[1] : visibleBoxes[0]);

      if (!bodyEl && !titleEl) {
        return { ok: false, error: '메모 입력칸을 열지 못했습니다. Keep 창에서 작성해 주세요.' };
      }

      function typeInto(el, text) {
        if (!el || !text) return;
        el.focus();
        const ok = document.execCommand('insertText', false, text);
        if (!ok || !(el.innerText || '').trim()) {
          el.textContent = text;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }

      if (titleText && titleEl) {
        typeInto(titleEl, titleText);
        await wait(150);
      }

      if (bodyText && bodyEl) {
        typeInto(bodyEl, bodyText);
        await wait(150);
      } else if (titleText && !titleEl && bodyEl) {
        typeInto(bodyEl, titleText);
        await wait(150);
      }

      // 3. 닫기 버튼 클릭해 저장 (없으면 바깥 클릭)
      await wait(250);
      const closeBtn = Array.from(document.querySelectorAll('[role="button"], button')).find(el => {
        if (!isVisible(el)) return false;
        const t = (el.textContent || '').trim();
        return t === '닫기' || t === 'Close';
      });
      if (closeBtn) {
        closeBtn.click();
      } else {
        document.body.click();
      }
      await wait(800);
      return { ok: true };
    })();
  `;

  const res = await keepHiddenWin.webContents.executeJavaScript(script);
  if (!res || !res.ok) {
    throw new Error(res?.error || 'Keep 메모 저장에 실패했습니다.');
  }

  // 저장 직후 재동기화
  const updated = await syncKeepNotes();
  return { ok: true, data: updated };
}

function openKeepPopup(opts = {}) {
  const targetUrl = opts.label
    ? `https://keep.google.com/u/0/#label/${encodeURIComponent(opts.label)}`
    : 'https://keep.google.com/u/0/#home';

  if (keepPopupWin && !keepPopupWin.isDestroyed()) {
    keepPopupWin.loadURL(targetUrl);
    keepPopupWin.show();
    keepPopupWin.focus();
    return;
  }

  let x;
  let y;
  if (win && !win.isDestroyed()) {
    const b = win.getBounds();
    const display = screen.getDisplayMatching(b).workArea;
    x = Math.max(display.x + 16, b.x - 536);
    y = Math.max(display.y + 16, b.y);
  }

  keepPopupWin = new BrowserWindow({
    width: 520,
    height: 680,
    x,
    y,
    title: 'Google Keep',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      partition: 'persist:google',
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  keepPopupWin.loadURL(targetUrl);

  keepPopupWin.on('closed', () => {
    keepPopupWin = null;
    // 팝업 닫을 때 자동으로 Keep 메모 재동기화
    syncKeepNotes();
  });
}

// ─── 위젯 창 & 트레이 관리 ───
function createTrayIcon() {
  return nativeImage
    .createFromPath(path.join(__dirname, 'icon.png'))
    .resize({ width: 16, height: 16 });
}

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
  if (!win || win.isDestroyed()) return;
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
  if (!win || win.isDestroyed()) return;
  win.loadURL(`${REMOTE_URL}?t=${Date.now()}`).catch(() => {
    win.loadFile(path.join(__dirname, 'docs', 'index.html'));
  });
}

function createWidget() {
  const bounds = loadBounds();

  win = new BrowserWindow({
    ...bounds,
    minWidth: 340,
    minHeight: 460,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    resizable: true,
    hasShadow: false,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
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
        label: 'Google 계정 연결 (캘린더·태스크)',
        click: () => startGoogleOAuthLogin().catch(() => {})
      },
      {
        label: 'Google Keep 창 열기',
        click: () => openKeepPopup()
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
          clearTokens();
          const googleSession = session.fromPartition('persist:google');
          await googleSession.clearStorageData();
          saveKeepCache({ loggedIn: false, notes: [], labels: [], updatedAt: null });
          if (win) {
            win.webContents.send('auth:changed', { loggedIn: false, user: null });
            win.webContents.send('keep:updated', { loggedIn: false, notes: [], labels: [] });
          }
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

// ─── IPC 핸들러 ───
ipcMain.on('widget:hide', () => win && win.hide());
ipcMain.on('widget:quit', () => app.quit());
ipcMain.on('widget:reload-ui', () => win && loadWidgetUI());
ipcMain.on('widget:open-external', (_, url) => {
  if (typeof url === 'string' && /^https?:\/\//.test(url)) shell.openExternal(url);
});

ipcMain.handle('widget:get-autostart', () => isAutoStartEnabled());
ipcMain.handle('widget:toggle-autostart', () => {
  const next = !isAutoStartEnabled();
  setAutoStart(next);
  return next;
});

// OAuth
ipcMain.handle('auth:status', () => {
  const tokens = loadTokens();
  const hasConfig = Boolean(loadOAuthConfig());
  return {
    loggedIn: Boolean(tokens && (tokens.access_token || tokens.refresh_token)),
    user: tokens?.user || null,
    hasConfig
  };
});

ipcMain.handle('auth:login', async () => {
  return startGoogleOAuthLogin();
});

ipcMain.handle('auth:logout', async () => {
  clearTokens();
  if (win) win.webContents.send('auth:changed', { loggedIn: false, user: null });
  return { ok: true };
});

// Google Calendar API
ipcMain.handle('cal:list', async () => {
  const data = await googleApiFetch(
    'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader'
  );
  return (data.items || []).map((c) => ({
    id: c.id,
    summary: c.summaryOverride || c.summary || '이름 없음',
    color: c.backgroundColor || '#4285f4',
    primary: Boolean(c.primary),
    selected: c.selected !== false,
    accessRole: c.accessRole
  }));
});

ipcMain.handle('cal:events', async (_, { calendarIds = ['primary'], calendarColors = {}, timeMin, timeMax }) => {
  const results = await Promise.allSettled(
    calendarIds.map(async (calId) => {
      const qs = new URLSearchParams({
        timeMin,
        timeMax,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250'
      });
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?${qs}`;
      const data = await googleApiFetch(url);
      return (data.items || [])
        .filter((ev) => ev.status !== 'cancelled')
        .map((ev) => ({
          id: ev.id,
          calendarId: calId,
          color: calendarColors[calId] || '#4285f4',
          summary: ev.summary || '(제목 없음)',
          description: ev.description || '',
          location: ev.location || '',
          allDay: Boolean(ev.start && ev.start.date),
          start: ev.start?.dateTime || ev.start?.date || '',
          end: ev.end?.dateTime || ev.end?.date || '',
          htmlLink: ev.htmlLink || ''
        }));
    })
  );

  const allEvents = [];
  for (const r of results) {
    if (r.status === 'fulfilled') allEvents.push(...r.value);
  }
  allEvents.sort((a, b) => a.start.localeCompare(b.start));
  return allEvents;
});

ipcMain.handle('cal:create', async (_, { calendarId = 'primary', event }) => {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  return googleApiFetch(url, {
    method: 'POST',
    body: JSON.stringify(event)
  });
});

ipcMain.handle('cal:delete', async (_, { calendarId = 'primary', eventId }) => {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  return googleApiFetch(url, { method: 'DELETE' });
});

// Google Tasks API
ipcMain.handle('tasks:lists', async () => {
  const data = await googleApiFetch('https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=50');
  return (data.items || []).map((l) => ({ id: l.id, title: l.title }));
});

ipcMain.handle('tasks:get', async (_, taskListId = '@default') => {
  const qs = new URLSearchParams({
    showCompleted: 'true',
    showHidden: 'false',
    maxResults: '100'
  });
  const url = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(taskListId)}/tasks?${qs}`;
  const data = await googleApiFetch(url);
  return (data.items || [])
    .filter((t) => t.title && t.title.trim() !== '')
    .map((t) => ({
      id: t.id,
      title: t.title,
      notes: t.notes || '',
      due: t.due || '',
      status: t.status || 'needsAction',
      completed: t.status === 'completed',
      position: t.position || ''
    }));
});

ipcMain.handle('tasks:create', async (_, { taskListId = '@default', task }) => {
  const url = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(taskListId)}/tasks`;
  return googleApiFetch(url, {
    method: 'POST',
    body: JSON.stringify(task)
  });
});

ipcMain.handle('tasks:update', async (_, { taskListId = '@default', taskId, patch }) => {
  const url = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`;
  return googleApiFetch(url, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
});

ipcMain.handle('tasks:delete', async (_, { taskListId = '@default', taskId }) => {
  const url = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`;
  return googleApiFetch(url, { method: 'DELETE' });
});

// Google Keep
ipcMain.handle('keep:cached', () => loadKeepCache());
ipcMain.handle('keep:sync', () => syncKeepNotes());
ipcMain.handle('keep:create', (_, params) => createKeepNote(params));
ipcMain.handle('keep:open', (_, opts) => {
  openKeepPopup(opts);
  return { ok: true };
});
ipcMain.handle('keep:logout', async () => {
  const googleSession = session.fromPartition('persist:google');
  await googleSession.clearStorageData();
  const empty = { loggedIn: false, notes: [], labels: [], updatedAt: null };
  saveKeepCache(empty);
  if (win) win.webContents.send('keep:updated', empty);
  return empty;
});

app.whenReady().then(createWidget);
app.on('before-quit', () => {
  if (keepHiddenWin && !keepHiddenWin.isDestroyed()) keepHiddenWin.destroy();
});
