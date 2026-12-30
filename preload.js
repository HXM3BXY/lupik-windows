'use strict';
/* Мост: окно ЛУПИКа ждёт window.webkit.messageHandlers.lupik.postMessage (так оно говорит с Mac-частью).
   Здесь это то же самое имя, но сообщения уходят в оболочку для Windows.
   Окно в Windows обычное, со стандартной рамкой и кнопками Windows, поэтому нарисованные страницей
   кружки закрытия, сворачивания и разворачивания скрываются. */
const { contextBridge, ipcRenderer } = require('electron');

function hideMacButtons() {
  if (document.getElementById('__lupnowb')) return;
  const st = document.createElement('style');
  st.id = '__lupnowb';
  st.textContent = '#wb{display:none!important}';
  document.head.appendChild(st);
}
window.addEventListener('DOMContentLoaded', hideMacButtons);

contextBridge.exposeInMainWorld('webkit', {
  messageHandlers: {
    lupik: {
      postMessage: (m) => {
        try { ipcRenderer.send('lupik', m); } catch (e) { /* мост не должен ронять страницу */ }
      }
    }
  }
});
