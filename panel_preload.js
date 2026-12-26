/**
 * 糖梅宝宝桌宠 · 独立控制面板 Preload 桥接层（M5 方案 A）
 *
 * 职责：
 *   1. 在 contextIsolation: true、nodeIntegration: false、sandbox: true 前提下，
 *      通过 contextBridge.exposeInMainWorld('babyPlumPanel', api) 暴露最小化白名单 API。
 *   2. 面板进程 → 主进程：拉取只读运行态快照、拉取启动期已缓存的皮肤与 .anm2 资源包（零读盘）、
 *      发送白名单控制指令、请求隐藏面板。
 *   3. 主进程 → 面板进程：订阅只读状态更新推送。
 *
 * 禁止：
 *   - 禁止暴露原始 ipcRenderer、require、fs 或任意 Node 能力给页面。
 *   - 禁止直接读写磁盘配置（单一事实源在 main.js + storage.js）。
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const PANEL_CHANNELS = Object.freeze({
  PANEL_GET_STATE: 'baby-plum:panel-get-state',
  PANEL_GET_ASSETS: 'baby-plum:panel-get-assets',
  GET_BMFONT_BYTES: 'baby-plum:get-bmfont-bytes',
  PANEL_STATE_UPDATE: 'baby-plum:panel-state-update',
  PANEL_COMMAND: 'baby-plum:panel-command',
  PANEL_HIDE: 'baby-plum:panel-hide',
});

const ALLOWED_COMMANDS = new Set([
  'skill:trigger',
  'skin:set',
  'scale:set',
  'mute:set',
  'volume:set',
  'tears:set',
  'coin-drop:set',
  'care:checkin',
  'care:supply',
  'pomodoro:start',
  'pomodoro:start-custom',
  'pomodoro:cancel',
  'flute:collapse',
  'flute:summon',
  'reset-position',
  'hud:toggle',
  'quit',
]);

function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    throw new TypeError(`panel_preload: listener for "${channel}" must be a function`);
  }
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    ipcRenderer.removeListener(channel, listener);
  };
}

const babyPlumPanelApi = Object.freeze({
  getState() {
    return ipcRenderer.invoke(PANEL_CHANNELS.PANEL_GET_STATE);
  },

  getAssetBundle() {
    return ipcRenderer.invoke(PANEL_CHANNELS.PANEL_GET_ASSETS);
  },

  getBmFontBytes() {
    return ipcRenderer.invoke(PANEL_CHANNELS.GET_BMFONT_BYTES);
  },

  sendCommand(action, value = null) {
    if (typeof action !== 'string' || !ALLOWED_COMMANDS.has(action)) return false;
    ipcRenderer.send(PANEL_CHANNELS.PANEL_COMMAND, {
      action,
      value,
      timestamp: Date.now(),
    });
    return true;
  },

  hidePanel() {
    ipcRenderer.send(PANEL_CHANNELS.PANEL_HIDE);
  },

  onStateUpdate(callback) {
    return subscribe(PANEL_CHANNELS.PANEL_STATE_UPDATE, callback);
  },
});

contextBridge.exposeInMainWorld('babyPlumPanel', babyPlumPanelApi);
