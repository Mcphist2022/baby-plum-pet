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
  SET_INTERACTIVE_ITEM_ENABLED: 'baby-plum:set-interactive-item-enabled',
  BASEMENT_GET_STATE: 'baby-plum:basement-get-state',
  BASEMENT_GET_CATALOG_META: 'baby-plum:basement-get-catalog-meta',
  BASEMENT_OPEN_SHOP: 'baby-plum:basement-open-shop',
  BASEMENT_BUY_SHOP_SLOT: 'baby-plum:basement-buy-shop-slot',
  BASEMENT_RESTOCK_SHOP: 'baby-plum:basement-restock-shop',
  BASEMENT_COLLECT_RESTOCK_DROP: 'baby-plum:basement-collect-restock-drop',
  BASEMENT_REFRESH_COOLDOWNS: 'baby-plum:basement-refresh-cooldowns',
  BASEMENT_OPEN_TREASURE: 'baby-plum:basement-open-treasure',
  BASEMENT_CLAIM_TREASURE: 'baby-plum:basement-claim-treasure',
  BASEMENT_CLOSE_TREASURE: 'baby-plum:basement-close-treasure',
  BASEMENT_OPEN_DICE: 'baby-plum:basement-open-dice',
  BASEMENT_TRIGGER_DICE: 'baby-plum:basement-trigger-dice',
  BASEMENT_CLOSE_DICE: 'baby-plum:basement-close-dice',
  BASEMENT_QUERY_COLLECTION: 'baby-plum:basement-query-collection',
  BASEMENT_GRANT_KEY: 'baby-plum:basement-grant-key',
  GET_POCKET_CATALOG: 'baby-plum:get-pocket-catalog',
  POCKET_COLLECT_PILL: 'baby-plum:pocket-collect-pill',
  POCKET_UNLOCK_RANDOM_ITEM: 'baby-plum:pocket-unlock-random-item',
  UPDATE_GET_STATE: 'baby-plum:update-get-state',
  UPDATE_CHECK: 'baby-plum:update-check',
  UPDATE_ACTION: 'baby-plum:update-action',
  IMPORT_GET_STATE: 'baby-plum:import-get-state',
  IMPORT_START: 'baby-plum:import-start',
  SET_AUTO_START: 'baby-plum:set-auto-start',
  RELEASE_NOTICE_MARK_SEEN: 'baby-plum:release-notice-mark-seen',
  DEBUG_CONSOLE_INVOKE: 'debug-console:invoke',
  DEBUG_CONSOLE_STATUS: 'debug-console:status',
  ASSETS_RELOADED: 'baby-plum:assets-reloaded',
});

const DEBUG_CONSOLE_ALLOWED_ACTIONS = new Set([
  'get_catalog',
  'card_showcase',
  'pill_showcase',
  'showcase_stop',
  'card_direct',
  'card_drop',
  'pill_direct',
  'pill_drop',
  'spawn_chest',
  'spawn_bomb',
  'spawn_coin',
  'spawn_special_drop',
  'spawn_random_card',
  'spawn_random_pill',
  'grant_coins',
  'grant_keys',
  'set_stats_preset',
]);

function sanitizeDebugConsolePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const action = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (!action || !DEBUG_CONSOLE_ALLOWED_ACTIONS.has(action)) return null;
  const safe = { action };
  const allowedKeys = ['intervalMs', 'startIndex', 'start', 'horse', 'cardId', 'pillId', 'kind', 'preset', 'amount'];
  for (let i = 0; i < allowedKeys.length; i += 1) {
    const k = allowedKeys[i];
    if (Object.prototype.hasOwnProperty.call(payload, k)) {
      safe[k] = payload[k];
    }
  }
  return safe;
}

const ALLOWED_COMMANDS = new Set([
  'skill:trigger',
  'skin:set',
  'scale:set',
  'panel-size:set',
  'mute:set',
  'volume:set',
  'tears:set',
  'coin-drop:set',
  'autostart:set',
  'startup-flute:set',
  'hourly-chime:set',
  'sedentary-reminder:set',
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

  onAssetsReloaded(callback) {
    return subscribe(PANEL_CHANNELS.ASSETS_RELOADED, callback);
  },

  setInteractiveItemEnabled(itemId, enabled) {
    const numericId = Number(itemId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      return Promise.resolve({ ok: false, reason: 'invalid_item_id' });
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.SET_INTERACTIVE_ITEM_ENABLED, {
      itemId: numericId,
      enabled: Boolean(enabled),
    });
  },

  getBasementState() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_GET_STATE);
  },

  getItemCatalogMeta() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_GET_CATALOG_META);
  },

  openBasementShop() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_OPEN_SHOP);
  },

  buyShopSlot(slotIndex) {
    const idx = Number(slotIndex);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx > 5) {
      return Promise.resolve({ ok: false, reason: 'invalid_slot' });
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_BUY_SHOP_SLOT, idx);
  },

  restockBasementShop() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_RESTOCK_SHOP);
  },

  collectShopRestockDrop(dropId = null) {
    const safeId =
      dropId === null || dropId === undefined || dropId === ''
        ? 'all'
        : typeof dropId === 'string'
        ? dropId.slice(0, 32)
        : 'all';
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_COLLECT_RESTOCK_DROP, safeId);
  },

  refreshBasementCooldowns() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_REFRESH_COOLDOWNS);
  },

  openTreasureRoom() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_OPEN_TREASURE);
  },

  claimTreasureItem() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_CLAIM_TREASURE);
  },

  closeTreasureRoom(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_CLOSE_TREASURE, { force });
  },

  openDiceRoom() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_OPEN_DICE);
  },

  triggerDiceRoom() {
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_TRIGGER_DICE);
  },

  closeDiceRoom(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_CLOSE_DICE, { force });
  },

  queryBasementCollection(filters) {
    const safeFilters = {};
    if (filters && typeof filters === 'object') {
      if (filters.status === 'all' || filters.status === 'collected' || filters.status === 'uncollected') {
        safeFilters.status = filters.status;
      }
      if (
        filters.quality === 'all' ||
        (Number.isSafeInteger(filters.quality) && filters.quality >= 0 && filters.quality <= 4)
      ) {
        safeFilters.quality = filters.quality;
      }
      if (typeof filters.featuredOnly === 'boolean') {
        safeFilters.featuredOnly = filters.featuredOnly;
      }
      if (typeof filters.search === 'string') {
        safeFilters.search = filters.search.slice(0, 64);
      }
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_QUERY_COLLECTION, safeFilters);
  },

  getPocketCatalog() {
    return ipcRenderer.invoke(PANEL_CHANNELS.GET_POCKET_CATALOG);
  },

  collectPocketPill(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    const colorId = Number(payload.colorId);
    const effectId = Number(payload.effectId);
    if (!Number.isSafeInteger(colorId) || colorId < 1 || colorId > 15) {
      return Promise.resolve({ ok: false, reason: 'invalid_color_id' });
    }
    if (!Number.isSafeInteger(effectId) || effectId < 0 || effectId > 49) {
      return Promise.resolve({ ok: false, reason: 'invalid_effect_id' });
    }
    const safeReward = {};
    if (payload.reward && typeof payload.reward === 'object') {
      for (const k of ['coins', 'keys', 'dailyLuck', 'vitality', 'fullness', 'mood', 'xp']) {
        const v = Number(payload.reward[k]);
        if (Number.isFinite(v) && v > 0) safeReward[k] = Math.floor(v);
      }
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.POCKET_COLLECT_PILL, {
      colorId,
      effectId,
      reward: safeReward,
    });
  },

  unlockRandomItem() {
    return ipcRenderer.invoke(PANEL_CHANNELS.POCKET_UNLOCK_RANDOM_ITEM);
  },

  grantBasementKey(payload = null) {
    const rawAmount =
      payload && typeof payload === 'object' && 'amount' in payload ? Number(payload.amount) : 1;
    if (!Number.isSafeInteger(rawAmount) || rawAmount < 1 || rawAmount > 3) {
      return Promise.resolve({ ok: false, reason: 'invalid_amount' });
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.BASEMENT_GRANT_KEY, { amount: rawAmount });
  },

  getUpdateState() {
    return ipcRenderer.invoke(PANEL_CHANNELS.UPDATE_GET_STATE);
  },

  checkForUpdates() {
    return ipcRenderer.invoke(PANEL_CHANNELS.UPDATE_CHECK);
  },

  triggerUpdateAction() {
    return ipcRenderer.invoke(PANEL_CHANNELS.UPDATE_ACTION);
  },

  getImportState() {
    return ipcRenderer.invoke(PANEL_CHANNELS.IMPORT_GET_STATE);
  },

  startAssetImport() {
    return ipcRenderer.invoke(PANEL_CHANNELS.IMPORT_START);
  },

  setAutoStart(enabled) {
    return ipcRenderer.invoke(PANEL_CHANNELS.SET_AUTO_START, Boolean(enabled));
  },

  markReleaseNoticeSeen(version = null) {
    const safeVersion = typeof version === 'string' ? version.trim().slice(0, 32) : '';
    return ipcRenderer.invoke(
      PANEL_CHANNELS.RELEASE_NOTICE_MARK_SEEN,
      safeVersion ? { version: safeVersion } : {}
    );
  },

  invokeDebugConsole(payload) {
    const safePayload = sanitizeDebugConsolePayload(payload);
    if (!safePayload) {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    return ipcRenderer.invoke(PANEL_CHANNELS.DEBUG_CONSOLE_INVOKE, safePayload);
  },

  onDebugConsoleStatus(callback) {
    return subscribe(PANEL_CHANNELS.DEBUG_CONSOLE_STATUS, callback);
  },
});

contextBridge.exposeInMainWorld('babyPlumPanel', babyPlumPanelApi);
