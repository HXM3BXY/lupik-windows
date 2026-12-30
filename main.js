'use strict';
/*
  ЛУПИК для Windows: оболочка вокруг того же окна (папка ui), что и на Mac.
  Что есть: Отряд, чаты, друзья, звонки, кенты, радио, профиль, шайбы.
  Чего нет: шлюза для PS5 (он завязан на Mac) и Touch Bar.
*/
const { app, BrowserWindow, ipcMain, Notification, clipboard, shell, session, Menu, screen, Tray, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const argv = process.argv.slice(1);
const SMOKE = argv.includes('--smoke');
const argVal = (k) => { const a = argv.find((x) => x.indexOf(k + '=') === 0); return a ? a.slice(k.length + 1) : ''; };
const SMOKE_OUT = argVal('--smoke-out');
const SHOT = argVal('--shot');

app.commandLine.appendSwitch('allow-file-access-from-files');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
if (SMOKE) app.disableHardwareAcceleration();
if (process.platform === 'win32') app.setAppUserModelId('ru.lupik.app');
if (SMOKE) app.setPath('userData', path.join(os.tmpdir(), 'lupik-smoke-' + process.pid));

let win = null;
let tray = null;        /* значок у часов: крестик прячет окно сюда, а не закрывает программу */
let quitting = false;   /* true только когда выходим по-настоящему (меню значка, выключение Windows) */
let notifMuted = false;
let helloSeen = false;
let micSeen = false;
let UPD = null;         /* обновление: проверка новой версии, скачивание установщика, тихая установка */
const pageErrors = [];

function readVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8'));
    if (j && j.version) return { version: String(j.version), build: j.build | 0 };
  } catch (e) { /* дальше запасной путь */ }
  try {
    const s = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8');
    const m = s.match(/id="ver">v([0-9.]+)</);
    if (m) return { version: m[1], build: 0 };
  } catch (e) { /* ничего */ }
  return { version: '0', build: 0 };
}
const VER = readVersion();

/* ---------- журнал ---------- */
let LOG_FILE = null;
function log(s) {
  try {
    if (!LOG_FILE) {
      LOG_FILE = path.join(app.getPath('userData'), 'lupik.log');
      try { if (fs.statSync(LOG_FILE).size > 512 * 1024) fs.writeFileSync(LOG_FILE, ''); } catch (e) { /* файла ещё нет */ }
    }
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + String(s).slice(0, 400) + '\n');
  } catch (e) { /* журнал не должен ломать программу */ }
}
process.on('uncaughtException', (e) => { log('uncaught: ' + (e && e.stack || e)); });

/* ---------- где стоит окно ---------- */
function stateFile() { return path.join(app.getPath('userData'), 'window.json'); }
function loadBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (!b || !(b.width >= 330) || !(b.height >= 540)) return null;
    const ok = screen.getAllDisplays().some((d) => {
      const w = d.workArea;
      return b.x + 60 < w.x + w.width && b.x + b.width - 60 > w.x && b.y + 20 < w.y + w.height && b.y + 40 > w.y;
    });
    return ok ? b : null;
  } catch (e) { return null; }
}
let saveT = 0;
function saveBounds() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      fs.writeFileSync(stateFile(), JSON.stringify(win.getContentBounds()));
    } catch (e) { /* не страшно */ }
  }, 400);
}

/* ---------- сообщения из оболочки в окно ---------- */
function send(fn, obj) {
  try {
    if (!win || win.isDestroyed()) return;
    win.webContents.executeJavaScript('try{window.lupik&&window.lupik.' + fn + '(' + JSON.stringify(obj === undefined ? null : obj) + ')}catch(e){}').catch(() => {});
  } catch (e) { /* окно закрывается */ }
}

/* ---------- треки радио ----------
   Общее радио: ведомый просит у оболочки трек, который лежит внутри программы (ui/tracks), и ждёт ответа onRadio.
   Так же отвечает и Mac-часть: либо {f, b64}, либо {f, err:1}. Без этого ответа ведомый стоит на «Сейчас начнётся». */
function radioTrack(name) {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(name) || name.indexOf('..') >= 0) { send('onRadio', { f: name, err: 1 }); return; }
  fs.readFile(path.join(__dirname, 'ui', 'tracks', name), (e, d) => {
    if (e || !d || !d.length) { log('трек радио не прочитан: ' + name + (e ? ' (' + e.code + ')' : '')); send('onRadio', { f: name, err: 1 }); return; }
    send('onRadio', { f: name, b64: d.toString('base64') });
  });
}

/* ---------- команды из окна (то же, что на Mac приходит через window.webkit) ---------- */
ipcMain.on('lupik', (ev, m) => {
  if (!m || typeof m.cmd !== 'string') return;
  switch (m.cmd) {
    case 'hello':
      helloSeen = true;
      send('onVersion', { version: VER.version, build: VER.build, configured: !!(UPD && UPD.configured), touchbar: false });
      if (UPD) UPD.hello();
      break;
    case 'checkUpdate':
      if (UPD) UPD.check();
      else send('onUpdate', { kind: 'error', silent: false, msg: 'Обновления работают в установленной копии. Скачайте установщик со страницы Releases.' });
      break;
    case 'applyUpdate':
      if (UPD) UPD.apply();
      else send('onUpdate', { kind: 'error', silent: false, msg: 'Обновления работают в установленной копии. Скачайте установщик со страницы Releases.' });
      break;
    case 'autoUpd':
      if (UPD) UPD.setAuto(Number(m.on) === 1);
      break;
    case 'start':
      send('onStartError', 'Шлюз в версии для Windows пока недоступен. Отряд, чаты и звонки работают.');
      break;
    case 'micCheck': case 'micReset':
      micSeen = true;
      send('onMic', { status: 'ok' });
      break;
    case 'camCheck': case 'camReset':
      send('onCam', { status: 'ok' });
      break;
    case 'micSettings': shell.openExternal('ms-settings:privacy-microphone').catch(() => {}); break;
    case 'camSettings': shell.openExternal('ms-settings:privacy-webcam').catch(() => {}); break;
    case 'copyText':
      if (typeof m.t === 'string' && m.t.length <= 64) clipboard.writeText(m.t);
      break;
    case 'radiotrack': radioTrack(String(m.f || '')); break;
    case 'nmute': notifMuted = Number(m.on) === 1; break;
    case 'notify':
      if (!notifMuted && Notification.isSupported()) {
        try {
          const n = new Notification({ title: String(m.title || 'ЛУПИК'), body: String(m.body || ''), icon: path.join(__dirname, 'icon.png') });
          n.on('click', () => showWindow());
          n.show();
        } catch (e) { /* без уведомления */ }
      }
      break;
    case 'uilog': log('[окно] ' + String(m.t || '')); break;
    case 'hideWindow': if (win) win.minimize(); break;
    case 'win':
      if (!win) break;
      if (m.a === 'close') win.close();
      else if (m.a === 'min') win.minimize();
      else if (m.a === 'zoom') win.setFullScreen(!win.isFullScreen());
      break;
    default:
      /* остальное (Touch Bar, значок, радио для панели, слух кентов, перетаскивание) на Windows не нужно */
      break;
  }
});

/* ---------- окно ---------- */
function createWindow() {
  const st = loadBounds();
  win = new BrowserWindow({
    width: st ? st.width : 440,
    height: st ? st.height : 720,
    x: st ? st.x : undefined,
    y: st ? st.y : undefined,
    useContentSize: true,
    frame: true,
    autoHideMenuBar: true,
    resizable: true,
    minWidth: 330,
    minHeight: 540,
    backgroundColor: '#09080d',
    show: false,
    title: 'ЛУПИК',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  });
  win.setAspectRatio(440 / 720);
  win.setMenuBarVisibility(false);
  if (!st) win.center();

  win.once('ready-to-show', () => win.show());
  win.on('minimize', () => send('onVis', false));
  win.on('restore', () => send('onVis', true));
  win.on('show', () => send('onVis', true));
  win.on('hide', () => send('onVis', false));
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  /* как на Mac: крестик прячет окно в трей, программа и звонок продолжают работать. Выход: значок у часов, правая кнопка, «Выйти».
     Если значок не создался, прятать некуда, поэтому тогда крестик закрывает программу */
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    win.hide();
    log('крестик: окно спрятано в трей');
  });
  win.on('session-end', () => { quitting = true; });
  win.on('closed', () => { win = null; app.quit(); });

  /* ссылки наружу открываем в обычном браузере, окно само никуда не уходит */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (url.indexOf('file:') !== 0) e.preventDefault(); });

  /* F12 или Ctrl+Shift+I: окно разработчика (нужно, чтобы разобраться, если что-то не работает) */
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || (input.control && input.shift && String(input.key).toLowerCase() === 'i')) {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  win.webContents.on('console-message', (e) => {
    const text = String((e && e.message) || '');
    if (/Uncaught|ReferenceError|TypeError|SyntaxError/.test(text)) { pageErrors.push(text.slice(0, 200)); log('страница: ' + text); }
  });
  win.webContents.on('render-process-gone', (e, d) => { log('окно упало: ' + JSON.stringify(d)); });

  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    if (SMOKE) setTimeout(runSmoke, 1500);
    else if (SHOT) setTimeout(() => shot().then(() => app.quit()), 3000);
  });
}

async function shot() {
  try {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(SHOT, img.toPNG());
  } catch (e) { log('снимок: ' + e); }
}

/* ---------- самопроверка для автосборки (--smoke): окно должно загрузиться и ответить ---------- */
async function runSmoke() {
  const res = { ok: false, version: VER.version, hello: false, mic: false, page: null, errors: [], platform: process.platform, electron: process.versions.electron };
  try {
    for (let i = 0; i < 40 && !helloSeen; i++) await new Promise((r) => setTimeout(r, 500));
    res.hello = helloSeen;
    await win.webContents.executeJavaScript("window.webkit.messageHandlers.lupik.postMessage({cmd:'micCheck'})");
    for (let i = 0; i < 10 && !micSeen; i++) await new Promise((r) => setTimeout(r, 300));
    res.mic = micSeen;
    await new Promise((r) => setTimeout(r, 800));
    res.page = await win.webContents.executeJavaScript(
      "({ver:(document.getElementById('ver')||{}).textContent||'',btn:!!document.getElementById('btn')," +
      "secure:window.isSecureContext,gum:!!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia)," +
      "rtc:typeof RTCPeerConnection,ws:typeof WebSocket,nowb:(function(){var w=document.getElementById('wb');return !w||getComputedStyle(w).display==='none'})()," +
      "ls:(function(){try{localStorage.setItem('__t','1');localStorage.removeItem('__t');return true}catch(e){return false}})()})"
    );
    res.errors = pageErrors.slice(0, 5);
    const p = res.page || {};
    res.ok = !!(res.hello && res.mic && p.ver === 'v' + VER.version && p.btn && p.secure && p.gum && p.rtc === 'function' && p.ws === 'function' && p.nowb && p.ls && res.errors.length === 0);
    if (SHOT) await shot();
  } catch (e) {
    res.errors.push(String(e).slice(0, 200));
  }
  try { if (SMOKE_OUT) fs.writeFileSync(SMOKE_OUT, JSON.stringify(res, null, 2)); } catch (e) { /* ничего */ }
  app.exit(res.ok ? 0 : 1);
}

/* ---------- значок у часов ---------- */
function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  log('окно показано');
}
function createTray() {
  if (SMOKE) return;
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 32, height: 32 });
    tray = new Tray(img);
    tray.setToolTip('ЛУПИК');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть ЛУПИК', click: showWindow },
      { type: 'separator' },
      { label: 'Выйти', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    log('значок у часов создан');
  } catch (e) {
    tray = null;
    log('значок у часов не создался: ' + (e && e.message));
  }
}

/* ---------- обновление ---------- */
function createUpdater() {
  if (SMOKE) return;
  try {
    UPD = require('./updater').create({
      app,
      send,
      log,
      version: VER,
      dir: app.getPath('userData'),
      notify: (title, body) => {
        if (notifMuted || !Notification.isSupported()) return;
        try {
          const n = new Notification({ title, body, icon: path.join(__dirname, 'icon.png') });
          n.on('click', () => showWindow());
          n.show();
        } catch (e) { /* без уведомления */ }
      },
      beforeInstall: () => { quitting = true; }
    });
    log('обновление: ' + (UPD.configured ? 'настроено (установленная копия)' : 'не настроено (копия без установщика)'));
  } catch (e) {
    UPD = null;
    log('обновление не запустилось: ' + (e && e.message));
  }
}

/* ---------- запуск ---------- */
if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    /* окно наше, грузит только свои файлы: микрофон, камера, уведомления разрешены без вопроса от оболочки */
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(true));
    session.defaultSession.setPermissionCheckHandler(() => true);
    createTray();
    createUpdater();
    createWindow();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => app.quit());
}
