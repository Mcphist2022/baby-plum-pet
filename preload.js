/**
 * 糖梅宝宝桌宠 · Electron Preload 桥接层（由 M0 占位升级为 M1/M4/M5 实现）
 *
 * 职责（M1/M4/M5 实现）：
 *   1. 在 contextIsolation: true、nodeIntegration: false、sandbox: true 前提下，
 *      通过 contextBridge.exposeInMainWorld('babyPlum', api) 暴露最小化白名单 API。
 *   2. 渲染进程 → 主进程：切换鼠标穿透状态、读取/保存 config.json（含 skin 与 4 档 scale）、
 *      打开独立控制面板、同步面板与托盘状态、弹出原生右键菜单（兼容保留）、请求安全退出。
 *   3. 主进程 → 渲染进程：监听托盘重置位置、全局 F9 调试 HUD 开关、控制面板/托盘动作回调、
 *      显示器工作区变化、以及主进程失焦 / 面板开关 / 越界兜底时的穿透同步与光标安全校验。
 *
 * 禁止：
 *   - 禁止暴露原始 ipcRenderer、require、fs 或任意 Node 能力给页面。
 *   - 禁止承载业务逻辑或对事件做语义解释（只做参数白名单校验与转发）。
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const VALID_SCALES = [1, 1.5, 2, 3];
const VALID_SKINS = ['classic', 'delirium', 'fruity', 'delirium_fruity'];
const VALID_COIN_KINDS = ['penny', 'nickel', 'dime', 'golden', 'lucky'];
const VALID_TIMER_MODES = ['test', '25m', '45m', 'custom'];

const CHANNELS = Object.freeze({
  SET_IGNORE_MOUSE: 'baby-plum:set-ignore-mouse',
  GET_SKILLS_CONFIG: 'baby-plum:get-skills-config',
  GET_ASSET_BUNDLE: 'baby-plum:get-asset-bundle',
  GET_BMFONT_BYTES: 'baby-plum:get-bmfont-bytes',
  GET_CONFIG: 'baby-plum:get-config',
  SAVE_CONFIG: 'baby-plum:save-config',
  SET_INTERACTIVE_ITEM_ENABLED: 'baby-plum:set-interactive-item-enabled',
  GET_AGENT_QUOTA: 'baby-plum:get-agent-quota',
  PLAY_UI_SFX: 'baby-plum:play-ui-sfx',
  ECONOMY_EARN: 'baby-plum:economy-earn',
  ECONOMY_UPDATED: 'baby-plum:economy-updated',
  FEED_HAPPY: 'baby-plum:feed-happy',
  SHOW_CONTEXT_MENU: 'baby-plum:show-context-menu',
  CONTEXT_MENU_ACTION: 'baby-plum:context-menu-action',
  OPEN_PANEL: 'baby-plum:open-panel',
  SYNC_PANEL_STATE: 'baby-plum:sync-panel-state',
  SYNC_TRAY_STATE: 'baby-plum:sync-tray-state',
  REQUEST_QUIT: 'baby-plum:request-quit',
  DISPLAY_WORK_AREA: 'baby-plum:display-work-area',
  RESET_POSITION: 'baby-plum:tray-reset-position',
  TOGGLE_HUD: 'baby-plum:toggle-hud',
  FORCE_THROUGH: 'baby-plum:force-through',
  WATCHDOG_CURSOR: 'baby-plum:watchdog-cursor',
  WATCHDOG_READY: 'baby-plum:watchdog-ready',
  PARCHMENT_STATE: 'baby-plum:parchment-state',
  PARCHMENT_CLOSE: 'baby-plum:parchment-close',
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
  BASEMENT_SPEND_KEY: 'baby-plum:basement-spend-key',
  CARE_FEED_DROP: 'baby-plum:care-feed-drop',
  CARE_CONSUME_STATUS: 'baby-plum:care-consume-status',
  SET_AUTO_START: 'baby-plum:set-auto-start',
  GET_STARTUP_STATE: 'baby-plum:get-startup-state',
  MAIN_WINDOW_SHOWN: 'baby-plum:main-window-shown',
  CONSUME_STARTUP_FLUTE: 'baby-plum:consume-startup-flute',
  REMINDER_HOURLY: 'baby-plum:reminder-hourly',
  REMINDER_SEDENTARY: 'baby-plum:reminder-sedentary',
  GET_FULLSCREEN_STATUS: 'baby-plum:get-fullscreen-status',
  GET_POCKET_CATALOG: 'baby-plum:get-pocket-catalog',
  POCKET_COLLECT_CARD: 'baby-plum:pocket-collect-card',
  POCKET_COLLECT_PILL: 'baby-plum:pocket-collect-pill',
  POCKET_UNLOCK_RANDOM_ITEM: 'baby-plum:pocket-unlock-random-item',
  POCKET_REMOVE_RANDOM_ITEMS: 'baby-plum:pocket-remove-random-items',
  DEV_TRIGGER: 'baby-plum:dev-trigger',
  DEV_TRIGGER_RESULT: 'baby-plum:dev-trigger-result',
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

/**
 * 订阅主进程单向通知并返回幂等退订函数。
 * @param {string} channel
 * @param {Function} callback
 * @returns {() => void}
 */
function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    throw new TypeError(`preload: listener for "${channel}" must be a function`);
  }

  const listener = (_event, payload) => {
    callback(payload);
  };
  ipcRenderer.on(channel, listener);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    ipcRenderer.removeListener(channel, listener);
  };
}

const babyPlumApi = Object.freeze({
  /**
   * 切换窗口鼠标穿透状态。
   * @param {boolean} ignore true 为穿透态 THROUGH，false 为捕获态 CAPTURE
   * @param {{ forward?: boolean, dragging?: boolean, heartbeat?: boolean }} [options]
   */
  setIgnoreMouseEvents(ignore, options) {
    const normalizedIgnore = Boolean(ignore);
    const forward =
      options && typeof options === 'object' && 'forward' in options
        ? Boolean(options.forward)
        : true;
    const dragging =
      options && typeof options === 'object' && 'dragging' in options
        ? Boolean(options.dragging)
        : false;
    const heartbeat =
      options && typeof options === 'object' && 'heartbeat' in options
        ? Boolean(options.heartbeat)
        : false;
    const payload = {
      ignore: normalizedIgnore,
      forward,
      dragging,
    };
    if (heartbeat) {
      payload.heartbeat = true;
    }
    ipcRenderer.send(CHANNELS.SET_IGNORE_MOUSE, payload);
  },

  /**
   * 读取启动阶段已由主进程载入内存的只读 data/skills.json 配置（运行期不读盘）。
   * @returns {Promise<object|null>}
   */
  getSkillsConfig() {
    return ipcRenderer.invoke(CHANNELS.GET_SKILLS_CONFIG);
  },

  /**
   * 读取启动阶段已由主进程缓存的 .anm2、皮肤清单、图片路径、可用音频字节与工作区信息（运行期不读盘）。
   * @returns {Promise<object|null>}
   */
  getAssetBundle() {
    return ipcRenderer.invoke(CHANNELS.GET_ASSET_BUNDLE);
  },

  /**
   * 只读获取已缓存的官中 BMFont v3 二进制字节（缺失返回 null 触发安全回退）。
   * @returns {Promise<Uint8Array|null>}
   */
  getBmFontBytes() {
    return ipcRenderer.invoke(CHANNELS.GET_BMFONT_BYTES);
  },

  /**
   * 读取主进程经 storage.js 归一化后的 config.json。
   */
  getConfig() {
    return ipcRenderer.invoke(CHANNELS.GET_CONFIG);
  },

  /**
   * 请求主进程将白名单配置补丁原子落盘到 config.json。
   * @param {{ scale?: number, muted?: boolean, sfx_volume?: number, tears_enabled?: boolean, coin_drop_enabled?: boolean, skin?: string, position?: { x: number, y: number } | null }} patch
   * @returns {Promise<object|null>}
   */
  saveConfig(patch) {
    if (!patch || typeof patch !== 'object') return Promise.resolve(null);
    const safePatch = {};
    if (VALID_SCALES.includes(patch.scale)) {
      safePatch.scale = patch.scale;
    }
    if (typeof patch.muted === 'boolean') {
      safePatch.muted = patch.muted;
    }
    if (typeof patch.sfx_volume === 'number' && Number.isFinite(patch.sfx_volume)) {
      safePatch.sfx_volume = Math.min(10, Math.max(0, Math.round(patch.sfx_volume)));
    }
    if (typeof patch.tears_enabled === 'boolean') {
      safePatch.tears_enabled = patch.tears_enabled;
    }
    if (typeof patch.coin_drop_enabled === 'boolean') {
      safePatch.coin_drop_enabled = patch.coin_drop_enabled;
    }
    if (typeof patch.autoStart === 'boolean') {
      safePatch.autoStart = patch.autoStart;
    }
    if (typeof patch.startupFluteEnabled === 'boolean') {
      safePatch.startupFluteEnabled = patch.startupFluteEnabled;
    }
    if (typeof patch.hourlyChimeEnabled === 'boolean') {
      safePatch.hourlyChimeEnabled = patch.hourlyChimeEnabled;
    }
    if (typeof patch.sedentaryReminderEnabled === 'boolean') {
      safePatch.sedentaryReminderEnabled = patch.sedentaryReminderEnabled;
    }
    if (typeof patch.skin === 'string' && VALID_SKINS.includes(patch.skin)) {
      safePatch.skin = patch.skin;
    }
    if (Array.isArray(patch.disabled_interactive_ids)) {
      safePatch.disabled_interactive_ids = patch.disabled_interactive_ids
        .map((id) => Number(id))
        .filter((id) => Number.isSafeInteger(id) && id > 0);
    }
    if (patch.position === null) {
      safePatch.position = null;
    } else if (
      patch.position &&
      typeof patch.position === 'object' &&
      Number.isFinite(patch.position.x) &&
      Number.isFinite(patch.position.y)
    ) {
      safePatch.position = {
        x: Math.round(patch.position.x),
        y: Math.round(patch.position.y),
      };
    }
    return ipcRenderer.invoke(CHANNELS.SAVE_CONFIG, safePatch);
  },

  /**
   * 权威切换单件交互道具的启用/禁用状态（主进程校验已收集、落盘并广播双窗）。
   * @param {number} itemId
   * @param {boolean} enabled
   */
  setInteractiveItemEnabled(itemId, enabled) {
    const numericId = Number(itemId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      return Promise.resolve({ ok: false, reason: 'invalid_item_id' });
    }
    return ipcRenderer.invoke(CHANNELS.SET_INTERACTIVE_ITEM_ENABLED, {
      itemId: numericId,
      enabled: Boolean(enabled),
    });
  },

  /**
   * 向主进程单一账本上报硬币拾取、金硬币折算、关闭掉币时的自动入账/清屏折算或定时完成发币事件（由主进程校验金额并原子落盘）。
   * @param {{ source: 'pickup' | 'auto' | 'golden_burst' | 'flush' | 'timer', kind?: string, count?: number, penny?: number, nickel?: number, dime?: number, goldenBurstCoins?: number, lucky?: number, mode?: string, minutes?: number | null }} payload
   */
  earnCoins(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.source === 'pickup' || payload.source === 'auto') {
      const kind = typeof payload.kind === 'string' && VALID_COIN_KINDS.includes(payload.kind) ? payload.kind : 'penny';
      ipcRenderer.send(CHANNELS.ECONOMY_EARN, { source: payload.source, kind });
      return;
    }
    if (payload.source === 'golden_burst') {
      const count = Number.isSafeInteger(payload.count) && payload.count > 0 ? Math.min(30, payload.count) : 0;
      if (count > 0) {
        ipcRenderer.send(CHANNELS.ECONOMY_EARN, { source: 'golden_burst', count });
      }
      return;
    }
    if (payload.source === 'hermit_burst') {
      const count = Number.isSafeInteger(payload.count) && payload.count > 0 ? Math.min(30, payload.count) : 0;
      if (count > 0) {
        ipcRenderer.send(CHANNELS.ECONOMY_EARN, { source: 'hermit_burst', count });
      }
      return;
    }
    if (payload.source === 'flush') {
      const clampCount = (n, max = 24) => (Number.isSafeInteger(n) && n > 0 ? Math.min(max, n) : 0);
      const penny = clampCount(payload.penny);
      const nickel = clampCount(payload.nickel);
      const dime = clampCount(payload.dime);
      const goldenBurstCoins = clampCount(payload.goldenBurstCoins, 30);
      const lucky = clampCount(payload.lucky);
      if (penny + nickel + dime + goldenBurstCoins + lucky > 0) {
        ipcRenderer.send(CHANNELS.ECONOMY_EARN, {
          source: 'flush',
          penny,
          nickel,
          dime,
          goldenBurstCoins,
          lucky,
        });
      }
      return;
    }
    if (payload.source === 'timer') {
      const mode = typeof payload.mode === 'string' && VALID_TIMER_MODES.includes(payload.mode) ? payload.mode : '';
      if (!mode) return;
      const minutes = Number.isSafeInteger(payload.minutes) ? payload.minutes : null;
      ipcRenderer.send(CHANNELS.ECONOMY_EARN, { source: 'timer', mode, minutes });
    }
  },

  /**
   * 拉取主进程只读采集的 3-Agent 动态活跃额度快照（严禁包含凭据或 CSRF Token）。
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<{ agents: Array<object>, updatedAt: number }>}
   */
  getAgentQuota(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(CHANNELS.GET_AGENT_QUOTA, { force });
  },

  /**
   * 监听主进程触发的 UI 纸张/菜单音效播放通知（受静音总开关控制）。
   */
  onPlayUiSfx(callback) {
    return subscribe(CHANNELS.PLAY_UI_SFX, callback);
  },

  /**
   * 订阅主进程校验落盘后的只读经济账本更新通知。
   */
  onEconomyUpdated(callback) {
    return subscribe(CHANNELS.ECONOMY_UPDATED, callback);
  },

  /**
   * 订阅主进程投喂补给成功后的开心互动通知（余额不足或失败时不会触发）。
   */
  onFeedHappy(callback) {
    return subscribe(CHANNELS.FEED_HAPPY, callback);
  },

  /**
   * 请求主进程在宠物/溜溜笛就近位置打开独立暗色控制面板（严格夹紧在 workArea 内）。
   * @param {{ x?: number, y?: number }} [anchor]
   */
  openPanel(anchor) {
    const safeAnchor =
      anchor && typeof anchor === 'object' && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
        ? { x: Math.round(anchor.x), y: Math.round(anchor.y) }
        : null;
    ipcRenderer.send(CHANNELS.OPEN_PANEL, { anchor: safeAnchor });
  },

  /**
   * 将主画布最新只读运行态快照同步给主进程，供独立控制面板实时渲染。
   * @param {object} snapshot
   */
  syncPanelState(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    ipcRenderer.send(CHANNELS.SYNC_PANEL_STATE, {
      skin: typeof snapshot.skin === 'string' && VALID_SKINS.includes(snapshot.skin) ? snapshot.skin : 'classic',
      effectiveSkin:
        typeof snapshot.effectiveSkin === 'string' && VALID_SKINS.includes(snapshot.effectiveSkin)
          ? snapshot.effectiveSkin
          : 'classic',
      scale: VALID_SCALES.includes(snapshot.scale) ? snapshot.scale : 2,
      muted: typeof snapshot.muted === 'boolean' ? snapshot.muted : false,
      sfxVolume:
        typeof snapshot.sfxVolume === 'number' && Number.isFinite(snapshot.sfxVolume)
          ? Math.min(10, Math.max(0, Math.round(snapshot.sfxVolume)))
          : 3,
      tearsEnabled: typeof snapshot.tearsEnabled === 'boolean' ? snapshot.tearsEnabled : true,
      coinDropEnabled: typeof snapshot.coinDropEnabled === 'boolean' ? snapshot.coinDropEnabled : true,
      hudVisible: Boolean(snapshot.hudVisible),
      petState: typeof snapshot.petState === 'string' ? snapshot.petState : 'idle',
      stateLabel: typeof snapshot.stateLabel === 'string' ? snapshot.stateLabel : 'IDLE',
      isSpared: Boolean(snapshot.isSpared),
      fluteVisible: Boolean(snapshot.fluteVisible),
      petInteractive: snapshot.petInteractive !== false,
      anchor:
        snapshot.anchor && Number.isFinite(snapshot.anchor.x) && Number.isFinite(snapshot.anchor.y)
          ? { x: Math.round(snapshot.anchor.x), y: Math.round(snapshot.anchor.y) }
          : null,
      pomodoro:
        snapshot.pomodoro && typeof snapshot.pomodoro === 'object'
          ? {
              running: Boolean(snapshot.pomodoro.running),
              mode: typeof snapshot.pomodoro.mode === 'string' ? snapshot.pomodoro.mode : null,
              customMinutes: Number.isFinite(snapshot.pomodoro.customMinutes)
                ? snapshot.pomodoro.customMinutes
                : null,
              durationMs: Number.isFinite(snapshot.pomodoro.durationMs) ? snapshot.pomodoro.durationMs : 0,
              remainingMs: Number.isFinite(snapshot.pomodoro.remainingMs) ? snapshot.pomodoro.remainingMs : 0,
              formatted: typeof snapshot.pomodoro.formatted === 'string' ? snapshot.pomodoro.formatted : '',
              endsAtEpochMs: Number.isFinite(snapshot.pomodoro.endsAtEpochMs)
                ? snapshot.pomodoro.endsAtEpochMs
                : null,
            }
          : { running: false, mode: null, customMinutes: null, durationMs: 0, remainingMs: 0, formatted: '', endsAtEpochMs: null },
    });
  },

  /**
   * 请求主进程弹出 Electron 原生右键菜单（兼容保留）。
   * @param {object} descriptor
   */
  showContextMenu(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') return;
    ipcRenderer.send(CHANNELS.SHOW_CONTEXT_MENU, {
      scale: VALID_SCALES.includes(descriptor.scale) ? descriptor.scale : 2,
      skin: typeof descriptor.skin === 'string' && VALID_SKINS.includes(descriptor.skin) ? descriptor.skin : 'classic',
      muted: typeof descriptor.muted === 'boolean' ? descriptor.muted : false,
      isSpared: Boolean(descriptor.isSpared),
      pomodoroRunning: Boolean(descriptor.pomodoroRunning),
      pomodoroMode: typeof descriptor.pomodoroMode === 'string' ? descriptor.pomodoroMode : null,
      pomodoroRemainingText:
        typeof descriptor.pomodoroRemainingText === 'string' ? descriptor.pomodoroRemainingText : '',
    });
  },

  /**
   * 同步托盘状态（溜溜笛收起态、静音勾选与当前皮肤图标）。
   * @param {{ isSpared?: boolean, muted?: boolean, skin?: string }} state
   */
  syncTrayState(state) {
    const payload = {
      isSpared: Boolean(state && state.isSpared),
    };
    if (state && typeof state.muted === 'boolean') {
      payload.muted = state.muted;
    }
    if (state && typeof state.skin === 'string' && VALID_SKINS.includes(state.skin)) {
      payload.skin = state.skin;
    }
    ipcRenderer.send(CHANNELS.SYNC_TRAY_STATE, payload);
  },

  /**
   * 请求主进程退出（支持挥手动画期间硬超时兜底或立即退出）。
   * @param {{ immediate?: boolean, timeoutMs?: number }} [options]
   */
  requestQuit(options) {
    const immediate = Boolean(options && options.immediate);
    const timeoutMs =
      options && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? Math.min(2200, Math.round(options.timeoutMs))
        : 2200;
    ipcRenderer.send(CHANNELS.REQUEST_QUIT, { immediate, timeoutMs });
  },

  /**
   * 监听独立控制面板、原生右键菜单或托盘触发的动作回调。
   * @param {(payload: { action: string, value?: any, timestamp?: number }) => void} callback
   * @returns {() => void}
   */
  onContextMenuAction(callback) {
    return subscribe(CHANNELS.CONTEXT_MENU_ACTION, callback);
  },

  /**
   * 监听主显示器工作区（避开任务栏）变化通知。
   * @param {(payload: { x: number, y: number, width: number, height: number }) => void} callback
   * @returns {() => void}
   */
  onDisplayWorkArea(callback) {
    return subscribe(CHANNELS.DISPLAY_WORK_AREA, callback);
  },

  /**
   * 监听托盘菜单“重置位置到屏幕中央”事件。
   * @param {() => void} callback
   * @returns {() => void}
   */
  onResetPosition(callback) {
    return subscribe(CHANNELS.RESET_POSITION, callback);
  },

  /**
   * 监听全局 F9 切换调试 HUD 事件。
   * @param {(payload?: { timestamp?: number }) => void} callback
   * @returns {() => void}
   */
  onToggleHud(callback) {
    return subscribe(CHANNELS.TOGGLE_HUD, callback);
  },

  /**
   * 监听主进程在窗口失焦、面板开关或鼠标越界时强制恢复穿透态的通知。
   * @param {(payload: { reason: string }) => void} callback
   * @returns {() => void}
   */
  onForceThrough(callback) {
    return subscribe(CHANNELS.FORCE_THROUGH, callback);
  },

  /**
   * 监听主进程仅在 CAPTURE 态下发出的周期性 OS 光标兜底位置（相对窗口左上角的 DIP 逻辑坐标）。
   * @param {(payload: { x: number, y: number }) => void} callback
   * @returns {() => void}
   */
  onWatchdogCursor(callback) {
    return subscribe(CHANNELS.WATCHDOG_CURSOR, callback);
  },

  /**
   * 渲染层完成 WATCHDOG_CURSOR 订阅后通知主进程重置 THROUGH 去重坐标并补发一次同步，防止启动加载期丢包导致穿透卡死。
   */
  notifyWatchdogReady() {
    ipcRenderer.send(CHANNELS.WATCHDOG_READY);
  },

  /**
   * 同步小羊皮纸显隐与宠物当前命中圆给主进程（仅展开期间启用轻量纯只读外部点击检测）。
   * @param {{ visible: boolean, pet?: { x: number, y: number, hitRadius: number } | null }} state
   */
  syncParchmentState(state) {
    if (!state || typeof state !== 'object') return;
    const payload = {
      visible: Boolean(state.visible),
    };
    if (
      state.pet &&
      typeof state.pet === 'object' &&
      Number.isFinite(state.pet.x) &&
      Number.isFinite(state.pet.y) &&
      Number.isFinite(state.pet.hitRadius) &&
      state.pet.hitRadius > 0
    ) {
      payload.pet = {
        x: Math.round(state.pet.x),
        y: Math.round(state.pet.y),
        hitRadius: Math.round(state.pet.hitRadius),
      };
    }
    ipcRenderer.send(CHANNELS.PARCHMENT_STATE, payload);
  },

  /**
   * 监听主进程检测到的外部点击或 Esc 关闭小羊皮纸通知。
   * @param {(payload: { reason: string, timestamp?: number }) => void} callback
   * @returns {() => void}
   */
  onParchmentClose(callback) {
    return subscribe(CHANNELS.PARCHMENT_CLOSE, callback);
  },

  /**
   * 获取主进程启动窗口显示状态与启动音效一次性消费状态。
   */
  getStartupState() {
    return ipcRenderer.invoke(CHANNELS.GET_STARTUP_STATE);
  },

  /**
   * 原子申请本进程唯一的启动溜溜笛播放权（每进程最多允许 1 次）。
   */
  consumeStartupFlute() {
    return ipcRenderer.invoke(CHANNELS.CONSUME_STARTUP_FLUTE);
  },

  /**
   * 监听主窗口首次现身桌面通知（用于 --autostart 2500ms 错峰后触发启动音效）。
   */
  onMainWindowShown(callback) {
    return subscribe(CHANNELS.MAIN_WINDOW_SHOWN, callback);
  },

  /**
   * 监听主进程派发的整点报时轻提醒。
   */
  onReminderHourly(callback) {
    return subscribe(CHANNELS.REMINDER_HOURLY, callback);
  },

  /**
   * 监听主进程派发的 2~3 小时随机久坐轻提醒。
   */
  onReminderSedentary(callback) {
    return subscribe(CHANNELS.REMINDER_SEDENTARY, callback);
  },

  /**
   * 查询主进程缓存（1000ms TTL，支持 force 强制即时刷新）的系统全屏独占/演示状态与前台窗口诊断信息。
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<{ fullscreenPaused: boolean, qunsState: number | null, checkedAt: number, fgDiag?: object | null }>}
   */
  getFullscreenStatus(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(CHANNELS.GET_FULLSCREEN_STATUS, { force });
  },

  /**
   * 读取启动期已缓存在内存的 v1.0.2 口袋图鉴（塔罗牌正/逆位 + 药丸 + 黑桃 A 图标）；68 核心态返回 { ready: false, catalog: null }。
   */
  getPocketCatalog() {
    return ipcRenderer.invoke(CHANNELS.GET_POCKET_CATALOG);
  },

  /**
   * 拾取桌面塔罗牌后向主进程原子写入图鉴收集记录并结算安全微奖励。
   */
  collectPocketCard(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    const cardId = Number(payload.cardId);
    if (!Number.isSafeInteger(cardId) || cardId <= 0) {
      return Promise.resolve({ ok: false, reason: 'invalid_card_id' });
    }
    const safeReward = {};
    if (payload.reward && typeof payload.reward === 'object') {
      for (const k of ['coins', 'keys', 'dailyLuck', 'vitality', 'fullness', 'mood', 'xp']) {
        const v = Number(payload.reward[k]);
        if (Number.isFinite(v) && v > 0) safeReward[k] = Math.floor(v);
      }
    }
    return ipcRenderer.invoke(CHANNELS.POCKET_COLLECT_CARD, {
      cardId,
      reversed: Boolean(payload.reversed),
      reward: safeReward,
    });
  },

  /**
   * 吞服桌面药丸后向主进程原子写入外形（1..15）与效果（0..49）收集记录并广播控制面板。
   */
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
    return ipcRenderer.invoke(CHANNELS.POCKET_COLLECT_PILL, {
      colorId,
      effectId,
      reward: safeReward,
    });
  },

  /**
   * XVII - 星星专属：随机解锁 1 件未收集道具并持久化广播；已全图鉴时返回 allCollected: true。
   */
  unlockRandomItem() {
    return ipcRenderer.invoke(CHANNELS.POCKET_UNLOCK_RANDOM_ITEM);
  },

  /**
   * 逆位 IX - 隐者？专属：随机移除 1–2 件已收集道具（始终保护 #416 深口袋）并持久化广播。
   */
  removeRandomItems(options = null) {
    const o = options && typeof options === 'object' ? options : {};
    const minCount =
      Number.isSafeInteger(Number(o.minCount)) && Number(o.minCount) >= 1 && Number(o.minCount) <= 2
        ? Number(o.minCount)
        : 1;
    const maxCount =
      Number.isSafeInteger(Number(o.maxCount)) && Number(o.maxCount) >= minCount && Number(o.maxCount) <= 2
        ? Number(o.maxCount)
        : Math.max(minCount, 2);
    const excludeIds = Array.isArray(o.excludeIds)
      ? Array.from(new Set([...o.excludeIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0), 416]))
      : [416];
    return ipcRenderer.invoke(CHANNELS.POCKET_REMOVE_RANDOM_ITEMS, {
      minCount,
      maxCount,
      excludeIds,
    });
  },

  /**
   * 桌面特殊掉落物（钥匙）：安全奖励 +1（1..3）把地下室钥匙并持久化广播。
   */
  grantBasementKey(payload = null) {
    const rawAmount =
      payload && typeof payload === 'object' && 'amount' in payload ? Number(payload.amount) : 1;
    if (!Number.isSafeInteger(rawAmount) || rawAmount < 1 || rawAmount > 3) {
      return Promise.resolve({ ok: false, reason: 'invalid_amount' });
    }
    return ipcRenderer.invoke(CHANNELS.BASEMENT_GRANT_KEY, { amount: rawAmount });
  },

  /**
   * 桌面金箱子开启消耗地下室钥匙（默认 1 把，范围 1..3）。
   */
  spendBasementKey(payload = null) {
    const rawAmount =
      payload && typeof payload === 'object' && 'amount' in payload ? Number(payload.amount) : 1;
    if (!Number.isSafeInteger(rawAmount) || rawAmount < 1 || rawAmount > 3) {
      return Promise.resolve({ ok: false, reason: 'invalid_amount' });
    }
    const reason =
      payload && typeof payload === 'object' && typeof payload.reason === 'string'
        ? payload.reason.slice(0, 64)
        : 'chest_golden';
    return ipcRenderer.invoke(CHANNELS.BASEMENT_SPEND_KEY, { amount: rawAmount, reason });
  },

  /**
   * 消耗宠物状态值（活力/饱食度/心情，供逆位 VI - 恋人？等以状态换道具效果使用）。
   */
  consumePetStatus(payload = null) {
    if (!payload || typeof payload !== 'object') {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    const clampCost = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.min(50, Math.round(n)) : 0;
    };
    const reason = typeof payload.reason === 'string' ? payload.reason.slice(0, 64) : 'consume_pet_status';
    return ipcRenderer.invoke(CHANNELS.CARE_CONSUME_STATUS, {
      vitality: clampCost(payload.vitality),
      fullness: clampCost(payload.fullness),
      mood: clampCost(payload.mood),
      reason,
    });
  },

  /**
   * 桌面特殊掉落物（红心软糖 / 魂心冰饮）：免费喂食状态回复并持久化广播。
   */
  feedSpecialDrop(payload) {
    if (!payload || typeof payload !== 'object') {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    const kind =
      payload.kind === 'heart_red' || payload.kind === 'heart_soul' ? payload.kind : '';
    const supplyId =
      payload.supplyId === 'heart_candy' || payload.supplyId === 'soul_soda' ? payload.supplyId : '';
    if (!kind && !supplyId) {
      return Promise.resolve({ ok: false, reason: 'invalid_supply' });
    }
    return ipcRenderer.invoke(CHANNELS.CARE_FEED_DROP, {
      kind,
      supplyId,
      fromCard: Boolean(payload.fromCard),
      fromPill: Boolean(payload.fromPill),
    });
  },

  /**
   * 监听主进程素材导入/补全完成后的免重启热重载通知。
   */
  onAssetsReloaded(callback) {
    return subscribe(CHANNELS.ASSETS_RELOADED, callback);
  },

  /**
   * 监听主进程隔离调试触发事件（仅当 BABY_PLUM_ENABLE_DEV_TRIGGERS=1 时主进程才会派发）。
   */
  onDevTrigger(callback) {
    return subscribe(CHANNELS.DEV_TRIGGER, callback);
  },

  /**
   * 向主进程回传隔离调试热键（F6/F7/F8）执行结果，确保 stdout 明确打印坐标或结构化拦截诊断。
   */
  reportDevTriggerResult(result) {
    if (!result || typeof result !== 'object') return;
    const sanitizeRect = (r) =>
      r &&
      typeof r === 'object' &&
      Number.isFinite(r.left) &&
      Number.isFinite(r.top) &&
      Number.isFinite(r.right) &&
      Number.isFinite(r.bottom)
        ? {
            left: Math.round(r.left),
            top: Math.round(r.top),
            right: Math.round(r.right),
            bottom: Math.round(r.bottom),
          }
        : null;
    ipcRenderer.send(CHANNELS.DEV_TRIGGER_RESULT, {
      kind: typeof result.kind === 'string' ? result.kind.slice(0, 32) : 'unknown',
      accelerator: typeof result.accelerator === 'string' ? result.accelerator.slice(0, 16) : '',
      ok: Boolean(result.ok),
      reason: typeof result.reason === 'string' ? result.reason.slice(0, 96) : '',
      x: Number.isFinite(result.x) ? Math.round(result.x) : null,
      y: Number.isFinite(result.y) ? Math.round(result.y) : null,
      qunsState:
        typeof result.qunsState === 'number' && Number.isFinite(result.qunsState) ? result.qunsState : null,
      fullscreenPaused:
        typeof result.fullscreenPaused === 'boolean' ? result.fullscreenPaused : null,
      fgPid: typeof result.fgPid === 'number' && Number.isFinite(result.fgPid) ? result.fgPid : null,
      fgClassName: typeof result.fgClassName === 'string' ? result.fgClassName.slice(0, 128) : '',
      isVisible: typeof result.isVisible === 'boolean' ? result.isVisible : null,
      isIconic: typeof result.isIconic === 'boolean' ? result.isIconic : null,
      fgRect: sanitizeRect(result.fgRect),
      monitorRect: sanitizeRect(result.monitorRect),
      activeBombs:
        typeof result.activeBombs === 'number' && Number.isFinite(result.activeBombs)
          ? Math.max(0, Math.floor(result.activeBombs))
          : null,
    });
  },

  /**
   * 读取当前地下室与经济状态快照（含三房间状态与 721 收集册统计）。
   */
  getBasementState() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_GET_STATE);
  },

  /**
   * 读取 721 道具目录元数据摘要（总数、兼容特色池与白名单核验信息）。
   */
  getItemCatalogMeta() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_GET_CATALOG_META);
  },

  /**
   * 消耗 1 把钥匙打开商店（当天常开，二次进出 0 钥匙消耗）。
   */
  openBasementShop() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_OPEN_SHOP);
  },

  /**
   * 购买商店指定货架槽位（0–4 为道具，5 为固定 5¢ 钥匙）。
   * @param {number} slotIndex
   */
  buyShopSlot(slotIndex) {
    const idx = Number(slotIndex);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx > 5) {
      return Promise.resolve({ ok: false, reason: 'invalid_slot' });
    }
    return ipcRenderer.invoke(CHANNELS.BASEMENT_BUY_SHOP_SLOT, idx);
  },

  /**
   * 使用商店补货机（随机投币 1–5¢ 重生成全套 6 格）。
   */
  restockBasementShop() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_RESTOCK_SHOP);
  },

  /**
   * 拾取商店补货机炸毁散落在地的硬币（单枚 dropId 或 'all'/null 一键拾取）。
   * @param {string|null} [dropId]
   */
  collectShopRestockDrop(dropId = null) {
    const safeId =
      dropId === null || dropId === undefined || dropId === ''
        ? 'all'
        : typeof dropId === 'string'
        ? dropId.slice(0, 32)
        : 'all';
    return ipcRenderer.invoke(CHANNELS.BASEMENT_COLLECT_RESTOCK_DROP, safeId);
  },

  /**
   * 一键立即刷新补货机残骸/冷却与宝箱房冷却。
   */
  refreshBasementCooldowns() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_REFRESH_COOLDOWNS);
  },

  /**
   * 宝箱房第 1 步：消耗 1 把钥匙（或免钥匙资格）开锁，进入盲视问号底座态。
   */
  openTreasureRoom() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_OPEN_TREASURE);
  },

  /**
   * 宝箱房第 2 步：点击底座问号揭晓并领取道具。
   */
  claimTreasureItem() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_CLAIM_TREASURE);
  },

  /**
   * 离开宝箱房（已领取后恢复锁门态）。
   * @param {{ force?: boolean }} [options]
   */
  closeTreasureRoom(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(CHANNELS.BASEMENT_CLOSE_TREASURE, { force });
  },

  /**
   * 骰子房第 1 步：消耗 2 把钥匙解锁双锁大门并展示 1–6 点骰面。
   */
  openDiceRoom() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_OPEN_DICE);
  },

  /**
   * 骰子房第 2 步：点击地板骰面触发当前点数特效。
   */
  triggerDiceRoom() {
    return ipcRenderer.invoke(CHANNELS.BASEMENT_TRIGGER_DICE);
  },

  /**
   * 离开骰子房（已触发后恢复双锁态）。
   * @param {{ force?: boolean }} [options]
   */
  closeDiceRoom(options) {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return ipcRenderer.invoke(CHANNELS.BASEMENT_CLOSE_DICE, { force });
  },

  /**
   * 按状态/品质筛选 721 道具收集册。
   * @param {{ status?: 'all' | 'collected' | 'uncollected', quality?: number | 'all' | null, featuredOnly?: boolean, search?: string }} [filters]
   */
  queryBasementCollection(filters) {
    const safeFilters = {};
    if (filters && typeof filters === 'object') {
      if (filters.status === 'all' || filters.status === 'collected' || filters.status === 'uncollected') {
        safeFilters.status = filters.status;
      }
      if (filters.quality === 'all' || (Number.isSafeInteger(filters.quality) && filters.quality >= 0 && filters.quality <= 4)) {
        safeFilters.quality = filters.quality;
      }
      if (typeof filters.featuredOnly === 'boolean') {
        safeFilters.featuredOnly = filters.featuredOnly;
      }
      if (typeof filters.search === 'string') {
        safeFilters.search = filters.search.slice(0, 64);
      }
    }
    return ipcRenderer.invoke(CHANNELS.BASEMENT_QUERY_COLLECTION, safeFilters);
  },

  /**
   * 内置彩蛋「糖梅调试台（Debug Console）」白名单 IPC 调用（纯 IPC，零网络端口）。
   * @param {object} payload
   */
  invokeDebugConsole(payload) {
    const safePayload = sanitizeDebugConsolePayload(payload);
    if (!safePayload) {
      return Promise.resolve({ ok: false, reason: 'invalid_payload' });
    }
    return ipcRenderer.invoke(CHANNELS.DEBUG_CONSOLE_INVOKE, safePayload);
  },

  /**
   * 订阅「糖梅调试台」巡演进度实时推送事件（debug-console:status）。
   * @param {(status: object) => void} callback
   * @returns {() => void}
   */
  onDebugConsoleStatus(callback) {
    return subscribe(CHANNELS.DEBUG_CONSOLE_STATUS, callback);
  },
});

contextBridge.exposeInMainWorld('babyPlum', babyPlumApi);
