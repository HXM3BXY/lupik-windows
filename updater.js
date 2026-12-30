'use strict';
/*
  Обновление ЛУПИК для Windows: как на Mac, только вместо «собрать из исходников» здесь скачивается готовый установщик.
  Новые версии лежат на странице Releases репозитория HXM3BXY/lupik-windows (файл latest.yml и Lupik-Setup-<версия>.exe).
  Окну отвечаем теми же сообщениями onUpdate, что и Mac: avail, none, progress (dl, install), done, error.
*/
const fs = require('fs');
const path = require('path');

/* версия пакета для установщика: «2.65» и сборка 76 → «2.65.76». В окно возвращаем обратно «2.65» */
function uiVersion(pkgVer) {
  const p = String(pkgVer || '').split('.');
  return p.length > 2 ? p.slice(0, -1).join('.') : p.join('.');
}

function friendly(e) {
  const code = String((e && e.code) || '');
  const msg = String((e && e.message) || e || '');
  const status = e && e.statusCode;
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_INTERNET|ERR_NETWORK|ERR_CONNECTION|ERR_NAME|socket hang up|net::/i.test(code + ' ' + msg)) {
    return 'Нет связи с GitHub. Проверьте интернет и VPN';
  }
  if (status === 404 || /ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|ERR_UPDATER_NO_PUBLISHED_VERSIONS|No published versions|Cannot find latest/i.test(code + ' ' + msg)) {
    return 'Не нашёл новую версию на GitHub. Страница Releases должна быть публичной';
  }
  if (status === 403 || status === 429) return 'GitHub временно не отвечает на запросы. Попробуйте через несколько минут';
  if (status) return 'GitHub ответил ошибкой ' + status;
  if (/CHECKSUM|sha512|sha256/i.test(code + ' ' + msg)) return 'Скачанный файл оказался повреждён. Попробуйте ещё раз';
  if (/ENOSPC/.test(code + ' ' + msg)) return 'Не хватает места на диске';
  return 'Не получилось обновиться. Скачайте установщик на странице Releases и запустите его поверх';
}

/*
  o.app          — electron.app
  o.send(fn,obj) — отправить в окно
  o.log(text)    — в журнал
  o.version      — { version:'2.65', build:76 } этой копии
  o.dir          — папка для служебных файлов (userData)
  o.notify(t,b)  — системное уведомление
  o.beforeInstall() — вызвать перед выходом на установку (чтобы крестик не прятал окно в трей)
  o.updater      — готовый объект обновления (для проверки); по умолчанию настоящий electron-updater
  o.force        — считать обновления настроенными, даже если это не установленная копия (для проверки)
*/
function create(o) {
  const log = o.log || function () {};
  let au = o.updater || null;
  let configured = false;
  try {
    if (!au) {
      /* настоящий путь: только у установленной копии есть resources/app-update.yml */
      const installed = !!(o.app && o.app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')));
      if (installed) au = require('electron-updater').autoUpdater;
    }
    if (au) configured = true;
  } catch (e) {
    log('обновление не подключилось: ' + (e && e.message));
    au = null;
  }
  if (au) {
    au.autoDownload = false;
    au.autoInstallOnAppQuit = false;
    au.autoRunAppAfterInstall = true;
    au.disableDifferentialDownload = true;
    au.allowPrerelease = false;
    au.allowDowngrade = false;
    au.logger = {
      info: (m) => log('обновление: ' + m),
      warn: (m) => log('обновление, предупреждение: ' + m),
      error: (m) => log('обновление, ошибка: ' + m),
      debug: () => {}
    };
    au.on('download-progress', (p) => onProgress(p));
  }

  let st = 'idle';          /* idle | checking | dl | installing */
  let found = null;         /* { ver } когда новая версия найдена */
  let auto = false;         /* «обновляться само»: переключатель в колокольчике */
  let lastAt = 0;           /* когда проверяли в последний раз */
  let lastKind = '';        /* что вышло: avail | none */
  let wantApply = false;    /* нажали «Обновить» раньше, чем закончилась проверка */
  let lastProg = 0;
  const stateFile = () => path.join(o.dir, 'update-state.json');
  const notedFile = () => path.join(o.dir, 'update-noted.json');
  const THROTTLE = o.throttleMs === undefined ? 20000 : o.throttleMs;

  function err(msg) {
    st = 'idle';
    o.send('onUpdate', { kind: 'error', silent: false, msg });
  }

  function onProgress(p) {
    if (st !== 'dl') return;
    const now = Date.now();
    const done = p && p.total > 0 && p.transferred >= p.total;
    if (!done && now - lastProg < 350) return;
    lastProg = now;
    o.send('onUpdate', { kind: 'progress', phase: 'dl', text: 'Скачиваю обновление…', got: Math.round((p && p.transferred) || 0), total: Math.round((p && p.total) || 0), est: 0, sec: 0 });
  }

  function noteOnce(ver) {
    try {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(notedFile(), 'utf8')); } catch (e) { j = {}; }
      if (j.ver === ver && Date.now() - (j.at || 0) < 86400000) return;
      fs.writeFileSync(notedFile(), JSON.stringify({ ver, at: Date.now() }));
      if (o.notify) o.notify('Вышла новая версия ЛУПИК ' + ver, 'Откройте ЛУПИК, нажмите на колокольчик и «Обновить».');
    } catch (e) { /* уведомление не обязательно */ }
  }

  function reportFound() {
    o.send('onUpdate', { kind: 'avail', version: found.ver });
  }

  function check() {
    if (!configured) {
      err('Обновления работают в установленной копии. Скачайте установщик со страницы Releases');
      return;
    }
    if (st === 'checking' || st === 'dl' || st === 'installing') return;
    if (Date.now() - lastAt < THROTTLE) {
      if (lastKind === 'avail' && found) { reportFound(); if (auto) apply(); return; }
      if (lastKind === 'none') { o.send('onUpdate', { kind: 'none', version: o.version.version, build: o.version.build }); return; }
    }
    st = 'checking';
    Promise.resolve()
      .then(() => au.checkForUpdates())
      .then((r) => {
        st = 'idle';
        lastAt = Date.now();
        const info = r && r.updateInfo;
        if (r && r.isUpdateAvailable && info && info.version) {
          found = { ver: uiVersion(info.version), pkg: String(info.version) };
          lastKind = 'avail';
          log('найдена новая версия ' + found.pkg);
          reportFound();
          noteOnce(found.ver);
          if (auto || wantApply) { wantApply = false; apply(); }
        } else {
          found = null;
          lastKind = 'none';
          wantApply = false;
          o.send('onUpdate', { kind: 'none', version: o.version.version, build: o.version.build });
        }
      })
      .catch((e) => {
        log('проверка не удалась: ' + (e && (e.stack || e.message) || e));
        wantApply = false;
        err(friendly(e));
      });
  }

  function apply() {
    if (st === 'dl' || st === 'installing') return;
    if (!configured) {
      err('Обновления работают в установленной копии. Скачайте установщик со страницы Releases');
      return;
    }
    if (!found) {
      /* «Обновить» нажали, а проверки ещё не было: сначала проверим */
      wantApply = true;
      check();
      return;
    }
    st = 'dl';
    lastProg = 0;
    o.send('onUpdate', { kind: 'progress', phase: 'dl', text: 'Скачиваю обновление…', got: 0, total: 0, est: 0, sec: 0 });
    Promise.resolve()
      .then(() => au.downloadUpdate())
      .then(() => {
        st = 'installing';
        o.send('onUpdate', { kind: 'progress', phase: 'install', text: 'Ставлю новую версию. Окно сейчас перезапустится…', got: 0, total: 0, est: 0, sec: 0 });
        try { fs.writeFileSync(stateFile(), JSON.stringify({ to: found.ver, from: o.version.version, at: Date.now() })); } catch (e) { /* не страшно */ }
        if (o.beforeInstall) o.beforeInstall();
        log('ставлю версию ' + found.pkg);
        setTimeout(() => {
          try { au.quitAndInstall(true, true); } catch (e) { log('установка не запустилась: ' + (e && e.message)); err(friendly(e)); }
        }, o.installDelayMs === undefined ? 1500 : o.installDelayMs);
      })
      .catch((e) => {
        log('скачивание не удалось: ' + (e && (e.stack || e.message) || e));
        err(friendly(e));
      });
  }

  /* окно открылось: если только что обновились, сообщаем результат */
  function hello() {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { return; }
    try { fs.unlinkSync(stateFile()); } catch (e) { /* уже нет */ }
    if (!j || Date.now() - (j.at || 0) > 15 * 60 * 1000) return;
    if (j.to === o.version.version) {
      o.send('onUpdate', { kind: 'done', version: o.version.version });
    } else {
      o.send('onUpdate', { kind: 'error', silent: false, msg: 'Обновление не установилось. Скачайте установщик со страницы Releases и запустите его поверх' });
    }
  }

  function setAuto(on) {
    auto = !!on;
    if (auto && found && st === 'idle') apply();
  }

  return { configured, check, apply, hello, setAuto, state: () => st };
}

module.exports = { create, uiVersion, friendly };
