/**
 * 糖梅宝宝桌宠 · Electron 主进程入口（由 M0 占位升级为 M1 实现 + M4 配置/音效代理 + M5 独立控制面板与 4 皮肤）
 *
 * 职责（M1 实现 + M4/M5 扩展）：
 *   1. 创建“单全屏锁定画布”窗口：覆盖主显示器全屏、透明、无边框、高置顶层级、不占任务栏、不可缩放与移动、无阴影。
 *   2. 创建独立无边框圆角多标签控制面板子窗口（panel.html + panel_preload.js，启动预创建默认隐藏），
 *      就近宠物/溜溜笛弹出并严格夹紧在 workArea 内；带失焦保护窗（220ms），关闭/失焦恢复主画布 THROUGH 防锁死。
 *   3. 系统托盘（永久逃生通道）：原版像素 16x16/32x32 锐利图标（随皮肤热更）+ 动态菜单
 *      （打开控制面板 / 收起态召回 / 重置位置到屏幕中央 / 静音勾选同步 / 退出）；
 *      退出时执行 globalShortcut.unregisterAll()、强制落盘配置并彻底销毁双窗口、托盘与定时器，杜绝僵尸进程。
 *   4. 注册全局 F9 快捷键（注册失败安全降级并记录警告日志，绝不崩溃），经 IPC 通知渲染进程切换调试 HUD。
 *   5. 执行渲染进程请求的鼠标穿透切换（setIgnoreMouseEvents），配合窗口 blur、面板开关与 OS 光标看门狗防锁死。
 *   6. 经 src/core/storage.js 读写本地 config.json（schema_version: 1，含 skin 与 4 档 scale），
 *      启动一次性扫描/缓存皮肤、.anm2、素材与音效（运行期零读盘）。
 *
 * 禁止：
 *   - 不写任何游戏 / 弹幕 / 状态机业务逻辑；不直接操作 Canvas 或 DOM。
 *   - 不通过移动系统窗口实现拖拽（拖拽只改渲染进程内存坐标，避免高分屏 DPI 抖动与坐标偏移）。
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const zlib = require('node:zlib');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  powerMonitor,
  screen,
  shell,
} = require('electron');

// 保持 GPU 硬件加速开启（60 FPS + 低 CPU），配合 WS_EX_TOOLWINDOW + focusable:false
// 避免全屏透明主窗干扰 Edge/Chrome 硬件解码视频播放（零黑屏、零暂停）。
// 禁用 Chromium 原生窗口遮挡挂起与后台渲染/定时器节流，防止长时间闲置或浏览器语音浮层遮挡后渲染冻结。
if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
}

/**
 * 隔离测试目录支持：必须在 app.requestSingleInstanceLock() 之前调用，
 * 确保自动化 Dry-Run 使用独立 BABY_PLUM_DATA_DIR 时不误撞用户正在运行的桌宠，
 * 且同一 BABY_PLUM_DATA_DIR 共享同一把单实例锁以支持双开拦截验证。
 */
function configureIsolatedUserDataPath(appApi = app, env = process.env) {
  if (!appApi || typeof appApi.setPath !== 'function') return null;
  const rawDir = env && typeof env.BABY_PLUM_DATA_DIR === 'string' ? env.BABY_PLUM_DATA_DIR.trim() : '';
  if (!rawDir) return null;
  const targetUserData = path.resolve(rawDir, 'electron_user_data');
  try {
    fs.mkdirSync(targetUserData, { recursive: true });
    appApi.setPath('userData', targetUserData);
    return targetUserData;
  } catch (error) {
    console.warn('[main] 设置隔离 userData 路径失败，将回退默认路径:', error);
    return null;
  }
}

const { Storage, DEFAULT_CONFIG, createFileAdapter } = require('./src/core/storage.js');
const assetPaths = require('./src/core/asset_paths.js');
const isaacManifest = require('./src/core/isaac_asset_manifest.js');
const isaacImporter = require('./src/core/isaac_importer.js');
const { DEFAULT_SFX_VOLUME, normalizeSfxVolume } = require('./src/core/audio.js');
const remindersCore = require('./src/core/reminders.js');
const economyCore = require('./src/core/economy.js');
const itemCatalogCore = require('./src/core/item_catalog.js');
const pocketCatalogCore = require('./src/core/pocket_catalog.js');
const cardEffectsCore = require('./src/core/card_effects.js');
const pillEffectsCore = require('./src/core/pill_effects.js');
const basementCore = require('./src/core/basement.js');
const {
  AgentQuotaService,
  DSH_DEFAULT_PORT,
  createDshLoopbackServer,
} = require('./src/services/agent_quota.js');
const { UpdateService, DEFAULT_RELEASE_URL, parseSemver, compareSemver } = require('./src/services/updater.js');

const VALID_SCALES = Object.freeze([1, 1.5, 2, 3]);
const VALID_SKINS = Object.freeze(['classic', 'delirium', 'fruity', 'delirium_fruity']);
const RELEASE_NOTICE_VERSION = '1.0.3';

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
  PANEL_GET_STATE: 'baby-plum:panel-get-state',
  PANEL_GET_ASSETS: 'baby-plum:panel-get-assets',
  PANEL_STATE_UPDATE: 'baby-plum:panel-state-update',
  PANEL_COMMAND: 'baby-plum:panel-command',
  PANEL_HIDE: 'baby-plum:panel-hide',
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
  UPDATE_GET_STATE: 'baby-plum:update-get-state',
  UPDATE_CHECK: 'baby-plum:update-check',
  UPDATE_ACTION: 'baby-plum:update-action',
  IMPORT_GET_STATE: 'baby-plum:import-get-state',
  IMPORT_START: 'baby-plum:import-start',
  SET_AUTO_START: 'baby-plum:set-auto-start',
  RELEASE_NOTICE_MARK_SEEN: 'baby-plum:release-notice-mark-seen',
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

const PANEL_WIDTH = 496;
const PANEL_HEIGHT = 332;
const PANEL_SIZE_SCALES = Object.freeze({
  small: 1.0,
  medium: 1.3,
  large: 1.5,
});
const VALID_PANEL_SIZES = Object.freeze(['small', 'medium', 'large']);
const DEFAULT_PANEL_SIZE = 'small';
const PANEL_WORKAREA_MAX_RATIO = 0.92;
const PANEL_MARGIN_PX = 8;
const PANEL_ANCHOR_GAP_PX = 56;
const PANEL_BLUR_GUARD_MS = 220;

const WATCHDOG_INTERVAL_MS = 100;
const THROUGH_POLL_INTERVAL_MS = 90;
const WATCHDOG_BUTTON_UP_TICKS = 2;
const CAPTURE_STALE_OUTSIDE_MS = 500;
const CAPTURE_IDLE_RESYNC_MS = 1200;
const DRAG_FALLBACK_TIMEOUT_MS = 8000;
const PARCHMENT_POLL_INTERVAL_MS = 50;
const WIN32_ASYNC_KEY_RETRY_COOLDOWN_MS = 500;
const WIN32_PROCESS_QUERY_INFORMATION = 0x0400;
const WIN32_ERROR_ACCESS_DENIED = 5;
const VK_LBUTTON = 0x01;
const VK_RBUTTON = 0x02;
const VK_ESCAPE = 0x1b;
const WIN32_GWL_EXSTYLE = -20;
const WIN32_WS_EX_TOOLWINDOW = 0x00000080;
const WIN32_WS_EX_APPWINDOW = 0x00040000;
const WIN32_SWP_NOSIZE = 0x0001;
const WIN32_SWP_NOMOVE = 0x0002;
const WIN32_SWP_NOZORDER = 0x0004;
const WIN32_SWP_NOACTIVATE = 0x0010;
const WIN32_SWP_FRAMECHANGED = 0x0020;
const WIN32_SWP_FRAMECHANGED_FLAGS =
  WIN32_SWP_NOSIZE |
  WIN32_SWP_NOMOVE |
  WIN32_SWP_NOZORDER |
  WIN32_SWP_NOACTIVATE |
  WIN32_SWP_FRAMECHANGED;
const PARCHMENT_HIT_TOLERANCE_PX = 4;
const HARD_QUIT_MAX_MS = 2200;
const RENDERER_RECOVERY_WINDOW_MS = 60 * 1000;
const RENDERER_RECOVERY_MAX_RELOADS = 2;
const DEFAULT_SFX_SLOTS = Object.freeze([
  'slam',
  'spin',
  'bounce',
  'flute',
  'bye',
  'defeat',
  'penny_drop',
  'penny_pickup',
]);
const UI_SFX_SLOTS = Object.freeze([
  'paper_in',
  'paper_out',
  'menu_note_appear',
  'menu_note_hide',
  'book_page_turn',
  'menu_scroll',
  'character_select_left',
  'character_select_right',
  'beep',
]);
const BASEMENT_SFX_SLOTS = Object.freeze([
  'unlock',
  'cash_register',
  'coin_insert',
  'explosion_strong1',
  'smoke_01',
  'powerup_1',
  'd6_roll',
]);
/**
 * 隔离调试热键绑定表（仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 生效，正式包零注册；绝不占用 F9 / F11）。
 */
const DEV_TRIGGER_DEFAULT_PORT = 19876;

const DEV_TRIGGER_BINDINGS = Object.freeze([
  Object.freeze({ accelerator: 'F6', kind: 'golden_penny' }),
  Object.freeze({ accelerator: 'F7', kind: 'lucky_penny' }),
  Object.freeze({ accelerator: 'F8', kind: 'mega_troll_bomb' }),
  Object.freeze({ accelerator: 'Shift+F6', kind: 'tarot_card_upright' }),
  Object.freeze({ accelerator: 'Alt+F6', kind: 'tarot_card_reverse' }),
  Object.freeze({ accelerator: 'Shift+F7', kind: 'pill_random' }),
  Object.freeze({ accelerator: 'Alt+F7', kind: 'pill_cycle' }),
  Object.freeze({ accelerator: 'Shift+F8', kind: 'reminder_hourly' }),
  Object.freeze({ accelerator: 'Alt+F8', kind: 'reminder_sedentary' }),
]);

const V102_SFX_SLOTS = Object.freeze([
  'pickup_lucky',
  'bomb_fuse_fizzle',
  'bomb_explosion_0',
  'bomb_explosion_1',
  'devil_card',
  'thumbs_up',
  'thumbs_down',
  'fart',
  'pill_gulp',
  'pill_vomit',
  'moms_random_pill',
  'card_flip_light',
  'card_flip_dark',
  'card_holy',
  'card_unholy',
  'pill_drop',
  'thumbs_up_amplified',
  'thumbs_down_amplified',
  'fart_mega',
  'defeat_splat',
  'defeat_0',
  'defeat_2',
  'heart_drop',
  'heart_red_pickup',
  'key_drop',
  'key_pickup',
  'chest_drop',
  'chest_open',
  'pill_derp_0',
  'pill_derp_1',
  'pill_teleport_1',
  'pill_teleport_2',
  'pill_battery_charge',
  'pill_powerup_spewer',
  'pill_powerup_spewer_amp',
  'baby_hurt_1',
  'baby_hurt_2',
  'meat_impact',
  'blood_bank_touched',
  'card_superholy',
  'card_choir',
  'card_death_mix',
  'black_heart_burst',
  'mom_evil_laugh',
  'red_lightning_burst',
  'rock_crumble',
  'bone_snap',
  'eden_glitch',
]);

const agentQuotaService = new AgentQuotaService();

let mainWindow = null;
let panelWindow = null;
let tray = null;
let watchdogTimer = null;
let throughPollTimer = null;
let parchmentPollTimer = null;
let panelBlurRecheckTimer = null;
let quitFallbackTimer = null;
let currentIgnoreMouse = true;
let currentIgnoreForward = true;
let isDraggingActive = false;
let lastPetPressAt = 0;
let lastCaptureRendererIpcAt = 0;
let captureEntryRelPos = null;
let captureOutsideSince = 0;
const throughPollState = {
  lastX: Number.NaN,
  lastY: Number.NaN,
  wasOutsideWindow: false,
  lastButtonsDown: false,
  forceNextSync: false,
};
let watchdogButtonUpTicks = 0;
let sawPhysicalButtonDownInPress = false;
let isParchmentVisible = false;
let parchmentPetTarget = null;
let parchmentKeyApiReady = false;
let parchmentPrevLeftDown = false;
let parchmentPrevRightDown = false;
let parchmentPrevEscDown = false;
let win32User32 = undefined;
let win32Kernel32 = undefined;
let win32GetAsyncKeyState = undefined;
let win32AsyncKeyLastFailAt = 0;
let win32WindowStyleApi = undefined;
let win32UipiApi = undefined;
let win32Shell32 = undefined;
let win32QueryUserNotificationState = undefined;
let isContextMenuOpen = false;
let isPanelOpen = false;
let hasPanelBeenShown = false;
let panelShownAt = 0;
let isTraySpared = false;
let isTrayMuted = false;
let isTrayAutoStart = true;
let currentTraySkin = 'classic';
let isQuitting = false;
let isMainWindowShown = false;
let startupFluteConsumed = false;
let autoStartDelayTimer = null;
let reminderTimer = null;
let reminderScheduler = null;
let onlineCareDecayTimer = null;
let onlineCareDecayCarry = { fullness: 0, vitality: 0, mood: 0 };
let lastOnlineCareDecayTs = 0;
let careDecayPausedAt = 0;
let displayListenerAttached = false;
let powerListenersAttached = false;
let rendererRecoveryTimestamps = [];
let dshLoopbackServer = null;
let devTriggerHttpServer = null;
let cachedSkillsConfig = null;
let cachedSkinsConfig = null;
let cachedAssetBundle = null;
let cachedItemCatalog = null;
let cachedPocketCatalog = undefined;
let cachedBmFontBytes = undefined;
let cachedAppIcon = null;
const cachedSkinIcons = new Map();
let configStorage = null;
let configStorageBaseDir = null;
let latestConfigCache = null;
let latestPanelState = null;
let latestCareNotice = null;
let updateService = null;
let unsubscribeUpdateService = null;
let cachedAssetsStatus = null;
let importState = {
  status: 'idle',
  running: false,
  message: '',
  error: '',
  assetsMissing: false,
  coreMissing: false,
  extendedMissing: false,
  missingTier: 'none',
  extendedMissingCount: 0,
};

function readPackageVersion() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8').replace(/^\uFEFF/, '');
    const pkg = JSON.parse(raw);
    return pkg && typeof pkg.version === 'string' ? pkg.version : '1.0.0';
  } catch (_error) {
    return '1.0.0';
  }
}

const APP_VERSION = readPackageVersion();

function resolveExternalRawBaseDir(deps = null) {
  const env = deps && deps.env ? deps.env : process.env;
  const appApi = deps && 'app' in deps ? deps.app : app;
  if (env && typeof env.BABY_PLUM_DATA_DIR === 'string' && env.BABY_PLUM_DATA_DIR.trim().length > 0) {
    return path.resolve(env.BABY_PLUM_DATA_DIR.trim());
  }
  if (appApi && appApi.isPackaged && typeof appApi.getPath === 'function') {
    try {
      return appApi.getPath('userData');
    } catch (_error) {
      return null;
    }
  }
  return null;
}

function getRawAssetResolveOptions(deps = null) {
  const env = deps && deps.env ? deps.env : process.env;
  const disableRepoFallback = Boolean(
    env && String(env.BABY_PLUM_DISABLE_REPO_RAW_FALLBACK || '').trim() === '1'
  );
  const resourcesPath = disableRepoFallback
    ? null
    : deps && 'resourcesPath' in deps
    ? deps.resourcesPath
    : typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
    ? process.resourcesPath
    : null;
  const appRootDir = disableRepoFallback
    ? null
    : deps && typeof deps.appRootDir === 'string'
    ? deps.appRootDir
    : __dirname;
  return {
    userDataDir: resolveExternalRawBaseDir(deps),
    resourcesPath,
    appRootDir,
  };
}

function readRawTextIfExists(rawRelPath) {
  const fullPath = assetPaths.resolveRawAssetPath(rawRelPath, getRawAssetResolveOptions());
  if (!fullPath) return null;
  try {
    return fs.readFileSync(fullPath, 'utf8');
  } catch (error) {
    console.warn(`[main] 读取 ${rawRelPath} 失败，将安全降级:`, error);
    return null;
  }
}

function rawImageUrlIfExists(rawRelPath) {
  return assetPaths.resolveRawAssetUrl(rawRelPath, getRawAssetResolveOptions());
}

function localFileUrlIfExists(relativePath) {
  const fullPath = path.join(__dirname, relativePath);
  try {
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return pathToFileURL(fullPath).href;
    }
  } catch (_error) {
    /* 缺失静默返回 null */
  }
  return null;
}

function getRelativeWorkArea() {
  if (!screen || typeof screen.getPrimaryDisplay !== 'function') {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;
  const work = display.workArea;
  return {
    x: Math.max(0, work.x - bounds.x),
    y: Math.max(0, work.y - bounds.y),
    width: Math.max(1, work.width),
    height: Math.max(1, work.height),
  };
}

/**
 * 启动期一次性扫描全部音效槽位（appRoot/assets/sfx/<slot>.wav 优先，缺失经三级解析器查 raw 音效目录）。
 * 存在的音频一次性读入内存转为 base64 并返回 file:// URL，缺失项（含老用户未补全的 v1.0.2 扩展音效）为 null 触发渲染层静默跳过。
 */
function scanSfxBundleOnce(skillsConfig, resolveOptsOverride = null) {
  const baseSlots =
    skillsConfig &&
    skillsConfig.sfx &&
    Array.isArray(skillsConfig.sfx.slots) &&
    skillsConfig.sfx.slots.length > 0
      ? skillsConfig.sfx.slots.filter((s) => typeof s === 'string' && s.length > 0)
      : DEFAULT_SFX_SLOTS;
  const slots = Array.from(new Set([...baseSlots, ...UI_SFX_SLOTS, ...BASEMENT_SFX_SLOTS, ...V102_SFX_SLOTS]));
  const resolveOpts = resolveOptsOverride || getRawAssetResolveOptions();

  const sfx = {};
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    const candidateFullPaths = [];
    const localSfxPath = path.join(__dirname, 'assets', 'sfx', `${slot}.wav`);
    candidateFullPaths.push(localSfxPath);

    const rawCandidates = [
      `sfx/${slot}.wav`,
      `v102/sfx/${slot}.wav`,
      `rooms/sfx/${slot}.wav`,
      `shop/sfx/${slot}.wav`,
      `ui_theme/main_menu/sfx/${slot}.wav`,
    ];
    for (let k = 0; k < rawCandidates.length; k += 1) {
      const resolvedRaw = assetPaths.resolveRawAssetPath(rawCandidates[k], resolveOpts);
      if (resolvedRaw) {
        candidateFullPaths.push(resolvedRaw);
      }
    }

    let resolved = null;
    for (let k = 0; k < candidateFullPaths.length; k += 1) {
      const fullPath = candidateFullPaths[k];
      try {
        if (fs.existsSync(fullPath)) {
          const stat = fs.statSync(fullPath);
          if (stat.isFile() && stat.size >= 12) {
            const buf = fs.readFileSync(fullPath);
            if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') {
              resolved = {
                url: pathToFileURL(fullPath).href,
                dataBase64: buf.toString('base64'),
              };
              break;
            }
          }
        }
      } catch (_error) {
        /* 单个槽位读取失败静默降级 */
      }
    }
    sfx[slot] = resolved;
  }
  return sfx;
}

/**
 * 启动时一次性读取 data/skills.json 至内存并缓存（运行期禁止读盘）。
 * @returns {object|null}
 */
function loadSkillsConfigOnce() {
  if (cachedSkillsConfig !== null) return cachedSkillsConfig;
  const skillsPath = path.join(__dirname, 'data', 'skills.json');
  try {
    const raw = fs.readFileSync(skillsPath, 'utf8');
    const parsed = JSON.parse(raw);
    cachedSkillsConfig = parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    console.warn('[main] 读取 data/skills.json 失败，将由渲染层回退默认阈值:', error);
    cachedSkillsConfig = null;
  }
  return cachedSkillsConfig;
}

/**
 * 启动时一次性读取 data/skins.json 至内存并缓存（运行期禁止读盘）。
 * @returns {object|null}
 */
function loadSkinsConfigOnce() {
  if (cachedSkinsConfig !== null) return cachedSkinsConfig;
  const skinsPath = path.join(__dirname, 'data', 'skins.json');
  try {
    const raw = fs.readFileSync(skinsPath, 'utf8');
    const parsed = JSON.parse(raw);
    cachedSkinsConfig = parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    console.warn('[main] 读取 data/skins.json 失败，将由渲染层回退默认皮肤清单:', error);
    cachedSkinsConfig = null;
  }
  return cachedSkinsConfig;
}

/**
 * 启动时一次性读取 .anm2 文本、皮肤清单、校验素材存在性并扫描音效（运行期零读盘，缺失项为 null 触发安全兜底）。
 */
function loadAssetBundleOnce() {
  if (cachedAssetBundle !== null) {
    cachedAssetBundle.workArea = getRelativeWorkArea();
    return cachedAssetBundle;
  }
  const skills = loadSkillsConfigOnce();
  const skins = loadSkinsConfigOnce();
  const resolveOpts = getRawAssetResolveOptions();
  const menuEmptyScreenUrl = rawImageUrlIfExists('ui_theme/main_menu/emptyscreen.png');
  const menuOverlayUrl = rawImageUrlIfExists('ui_theme/main_menu/menuoverlay.png');
  const menuShadowUrl = rawImageUrlIfExists('ui_theme/main_menu/menushadow.png');

  cachedAssetBundle = {
    skins,
    anm2: {
      babyplum: readRawTextIfExists('908.000_baby plum.anm2'),
      fruityplum: readRawTextIfExists('skins/fruity_plum/003.225_fruity plum.anm2'),
      projectile: readRawTextIfExists('tears/009.000_projectile.anm2'),
      poof: readRawTextIfExists('tears/1000.014_ripple poof blood.anm2'),
      creep: readRawTextIfExists('tears/1000.022_creep (red).anm2'),
      hushProjectile: readRawTextIfExists('tears/variants/009.006_hush projectile.anm2'),
      hushPoof: readRawTextIfExists('tears/variants/1000.102_bullet poof_hush.anm2'),
      coinPenny: readRawTextIfExists('coins/005.021_penny.anm2'),
      coinNickel: readRawTextIfExists('coins/005.022_nickel.anm2'),
      coinDime: readRawTextIfExists('coins/005.023_dime.anm2'),
      coinGolden: readRawTextIfExists('coins/005.027_golden penny.anm2'),
      coinLucky: readRawTextIfExists('coins/005.026_lucky penny.anm2'),
      megaTrollBomb: readRawTextIfExists('v102/bombs/004.004_megatroll bomb.anm2'),
      bombExplosion: readRawTextIfExists('v102/bombs/1000.001_bomb explosion.anm2'),
      bombCrater: readRawTextIfExists('v102/bombs/1000.018_bomb crater.anm2'),
      tarotCard: readRawTextIfExists('v102/pocket/005.301_tarot card.anm2'),
      reverseTarotCard: readRawTextIfExists('v102/pocket/005.300.14_reverse tarot card.anm2'),
      uiCardfronts: readRawTextIfExists('v102/pocket/ui_cardfronts.anm2'),
      uiCardspills: readRawTextIfExists('v102/pocket/ui_cardspills.anm2'),
      pillPickup: readRawTextIfExists('v102/pocket/005.071_pill blue-blue.anm2'),
      pillGold: readRawTextIfExists('v102/pocket/005.084_pill gold-gold.anm2'),
      pillHorse: readRawTextIfExists('v102/pocket/005.071_horse pill blue-blue.anm2'),
      pickupHeartRed: readRawTextIfExists('v102/pickups/005.011_heart.anm2'),
      pickupHeartSoul: readRawTextIfExists('v102/pickups/005.013_heart (soul).anm2'),
      pickupKey: readRawTextIfExists('v102/pickups/005.031_key.anm2'),
      chestNormal: readRawTextIfExists('v102/chests/005.050_chest.anm2'),
      chestGolden: readRawTextIfExists('v102/chests/005.060_locked chest.anm2'),
      pickupBomb: readRawTextIfExists('v102/bombs/004.000_bomb.anm2'),
      flyOrbital: readRawTextIfExists('v102/companions/003.033_fly orbital.anm2'),
      gridPoop: readRawTextIfExists('v102/companions/grid_poop.anm2'),
      blueSpider: readRawTextIfExists('v102/companions/003.073_blue spider.anm2'),
      attackFly: readRawTextIfExists('v102/companions/003.043_attack fly.anm2'),
      optionsMenu: readRawTextIfExists('ui_theme/main_menu/optionsmenu.anm2'),
    },
    images: {
      babyplum: rawImageUrlIfExists('babyplum.png'),
      delirium: rawImageUrlIfExists('skins/delirium/babyplum.png'),
      fruity: rawImageUrlIfExists('skins/fruity_plum/familiar_fruityplum.png'),
      delirium_fruity: rawImageUrlIfExists('skins/delirium/familiar_fruityplum.png'),
      bulletAtlas: rawImageUrlIfExists('tears/BulletAtlas.png'),
      ripplePoofBlood: rawImageUrlIfExists('tears/Effect_RipplePoofBlood.png'),
      bloodPool: rawImageUrlIfExists('tears/Effect_016_BloodPool.png'),
      hushBullets: rawImageUrlIfExists('tears/variants/hushbullets.png'),
      hushPoof: rawImageUrlIfExists('tears/variants/Effect_003_BloodTear_Hush.png'),
      shadow: rawImageUrlIfExists('tears/shadow.png'),
      plumflute:
        localFileUrlIfExists('assets/sprites/plumflute_clean.png') ||
        rawImageUrlIfExists('plumflute_clean.png'),
      coinPenny: rawImageUrlIfExists('coins/pickup_002_coin.png'),
      coinNickel: rawImageUrlIfExists('coins/pickup_002_coinblack.png'),
      coinDime: rawImageUrlIfExists('coins/pickup_002_coinsilver.png'),
      coinGolden: rawImageUrlIfExists('coins/golden_penny.png'),
      coinLucky: rawImageUrlIfExists('coins/pickup_002_lucky_penny.png'),
      bombPickup: rawImageUrlIfExists('v102/bombs/pickup_016_bomb.png'),
      bombSpark: rawImageUrlIfExists('v102/bombs/bomb_spark.png'),
      bombExplosion: rawImageUrlIfExists('v102/bombs/effect_029_explosion.png'),
      bombCrater: rawImageUrlIfExists('v102/bombs/effect_017_bombradius.png'),
      cardPickup: rawImageUrlIfExists('v102/pocket/pickup_017_card.png'),
      uiCardfronts: rawImageUrlIfExists('v102/pocket/ui_cardfronts.png'),
      uiCardspills: rawImageUrlIfExists('v102/pocket/ui_cardspills.png'),
      starFlash: rawImageUrlIfExists('v102/pocket/effect_023_starflash.png'),
      giantbookBookOfBeast: rawImageUrlIfExists('v103/giantbook/giantbook_006_bookofbeast.png'),
      giantbookWhatANight: rawImageUrlIfExists('v103/giantbook/giantbook_003_whatanight.png'),
      giantbookMorningSun: rawImageUrlIfExists('v103/giantbook/giantbook_001x_morningsun.png'),
      effectBloodstains: rawImageUrlIfExists('v103/effects/effect_032_bloodstains.png'),
      effectCrackTheSky: rawImageUrlIfExists('v103/effects/crackthesky.png'),
      pillPickup: rawImageUrlIfExists('v102/pocket/pickup_007_pill.png'),
      pickupHeart: rawImageUrlIfExists('v102/pickups/pickup_001_heart.png'),
      pickupKey: rawImageUrlIfExists('v102/pickups/pickup_003_key.png'),
      pickupChests: rawImageUrlIfExists('v102/chests/pickup_005_chests.png'),
      flyOrbitalSheet: rawImageUrlIfExists('v102/companions/familiar_orbitals_04_haloofflies.png'),
      gridPoopSheet: rawImageUrlIfExists('v102/companions/grid_poop_1.png'),
      poopSpawnSheet: rawImageUrlIfExists('v102/companions/effect_poopspawn.png'),
      spiderSheet: rawImageUrlIfExists('v102/companions/monster_080_spider.png'),
      attackFlySheet: rawImageUrlIfExists('v102/companions/familiar_other_06_attackflies.png'),
      uiHearts: rawImageUrlIfExists('ui_theme/hearts/ui_hearts.png'),
      hudPickups: rawImageUrlIfExists('ui_theme/paper/hudpickups.png'),
      uiEmptyScreen: menuEmptyScreenUrl,
      uiMenuOverlay: menuOverlayUrl,
      uiMenuShadow: menuShadowUrl,
      menuEmptyScreen: menuEmptyScreenUrl,
      menuOverlay: menuOverlayUrl,
      menuShadow: menuShadowUrl,
      uiOptionsMenu: rawImageUrlIfExists('ui_theme/main_menu/optionsmenu.png'),
      uiChallengeCustom: rawImageUrlIfExists('ui_theme/main_menu/challengemenucustom.png'),
      uiPromptRebirth: rawImageUrlIfExists('ui_theme/main_menu/prompt_rebirthdata.png'),
      uiCharacterMenuBg: rawImageUrlIfExists('ui_theme/main_menu/charactermenubg.png'),
      itemsAtlas: rawImageUrlIfExists('items/items_atlas.png'),
      doorShop: rawImageUrlIfExists('rooms/doors/door_00_shopdoor.png'),
      doorTreasure: rawImageUrlIfExists('rooms/doors/door_02_treasureroomdoor.png'),
      doorDice: rawImageUrlIfExists('rooms/doors/door_00_diceroomdoor.png'),
      doorDoubleLock: rawImageUrlIfExists('rooms/doors/door_16_doublelock.png'),
      restockMachine: rawImageUrlIfExists('shop/restock_machine/slot_010_restockmachine.png'),
      shopkeepers: rawImageUrlIfExists('shop/shopkeeper/effect_000_shopkeepers.png'),
      itemAltar: rawImageUrlIfExists('items/pedestal/levelitem_001_itemaltar.png'),
      diceRoomProps: rawImageUrlIfExists('rooms/dice_room/diceroomprops.png'),
    },
    menuEmptyScreen: menuEmptyScreenUrl,
    menuOverlay: menuOverlayUrl,
    menuShadow: menuShadowUrl,
    fontDirUrl: assetPaths.resolveRawAssetDirUrl('fonts', resolveOpts),
    sfx: scanSfxBundleOnce(skills),
    workArea: getRelativeWorkArea(),
  };
  return cachedAssetBundle;
}

function loadBmFontBytesOnce() {
  if (cachedBmFontBytes !== undefined) return cachedBmFontBytes;
  const resolveOpts = getRawAssetResolveOptions();
  const fullPath = assetPaths.resolveRawAssetPath('fonts/teammeatfontextended16bold.fnt', resolveOpts);
  try {
    if (!fullPath || !fs.existsSync(fullPath)) {
      cachedBmFontBytes = null;
      return null;
    }
    const buf = fs.readFileSync(fullPath);
    if (!buf || buf.byteLength <= 0) {
      cachedBmFontBytes = null;
      return null;
    }
    const rawDirHref = pathToFileURL(path.dirname(fullPath)).href;
    const fontDirUrl = rawDirHref.endsWith('/') ? rawDirHref : `${rawDirHref}/`;
    cachedBmFontBytes = {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      fontDirUrl,
    };
  } catch (_error) {
    cachedBmFontBytes = null;
  }
  return cachedBmFontBytes;
}

function loadItemCatalogOnce() {
  if (cachedItemCatalog !== null) return cachedItemCatalog;
  const resolveOpts = getRawAssetResolveOptions();
  cachedItemCatalog = itemCatalogCore.loadItemCatalog({
    appRootDir: __dirname,
    rawAssetResolver: (relPath) => assetPaths.resolveRawAssetPath(relPath, resolveOpts),
  });
  return cachedItemCatalog;
}

function loadPocketCatalogOnce(resolveOptsOverride = null) {
  if (!resolveOptsOverride && cachedPocketCatalog !== undefined) return cachedPocketCatalog;
  const resolveOpts = resolveOptsOverride || getRawAssetResolveOptions();
  const loaded = pocketCatalogCore.loadPocketCatalog({
    appRootDir: __dirname,
    rawAssetResolver: (relPath) => assetPaths.resolveRawAssetPath(relPath, resolveOpts),
  });
  if (!resolveOptsOverride) {
    cachedPocketCatalog = loaded;
  }
  return loaded;
}

// ======================== 配置持久化（仅主进程经 storage.js 读写 config.json） ========================

function migrateLegacyExeConfigIfNeeded(userDataDir, execPath = process.execPath, fsApi = fs) {
  if (!userDataDir || !execPath) return { migrated: false, reason: 'invalid_args' };
  try {
    const resolvedUserData = path.resolve(userDataDir);
    const resolvedExeDir = path.resolve(path.dirname(execPath));
    const sameDir =
      process.platform === 'win32'
        ? resolvedUserData.toLowerCase() === resolvedExeDir.toLowerCase()
        : resolvedUserData === resolvedExeDir;
    if (sameDir) return { migrated: false, reason: 'same_dir' };

    const legacyConfigPath = path.join(resolvedExeDir, 'config.json');
    const targetConfigPath = path.join(resolvedUserData, 'config.json');
    if (fsApi.existsSync(targetConfigPath)) {
      return { migrated: false, reason: 'target_exists' };
    }
    if (!fsApi.existsSync(legacyConfigPath)) {
      return { migrated: false, reason: 'legacy_missing' };
    }
    fsApi.mkdirSync(resolvedUserData, { recursive: true });
    fsApi.copyFileSync(legacyConfigPath, targetConfigPath);
    return { migrated: true, from: legacyConfigPath, to: targetConfigPath };
  } catch (error) {
    console.warn('[main] 无损迁移旧版 exe 同目录 config.json 失败，将继续使用 userData 目录:', error);
    return { migrated: false, reason: 'error' };
  }
}

function resolveConfigDirectory(deps = null) {
  const env = deps && deps.env ? deps.env : process.env;
  const appApi = deps && 'app' in deps ? deps.app : app;
  const rootDir = deps && typeof deps.appRootDir === 'string' ? deps.appRootDir : __dirname;
  const execPath = deps && typeof deps.execPath === 'string' ? deps.execPath : process.execPath;
  const fsApi = deps && deps.fs ? deps.fs : fs;

  if (env && typeof env.BABY_PLUM_DATA_DIR === 'string' && env.BABY_PLUM_DATA_DIR.trim().length > 0) {
    return path.resolve(env.BABY_PLUM_DATA_DIR.trim());
  }
  if (!appApi || !appApi.isPackaged) {
    return rootDir;
  }
  const userDataDir = appApi.getPath('userData');
  migrateLegacyExeConfigIfNeeded(userDataDir, execPath, fsApi);
  return userDataDir;
}

function resolveDshCachePath() {
  if (typeof process.env.BABY_PLUM_DATA_DIR === 'string' && process.env.BABY_PLUM_DATA_DIR.trim().length > 0) {
    return path.join(path.resolve(process.env.BABY_PLUM_DATA_DIR.trim()), 'dsh_quota_cache.json');
  }
  try {
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'dsh_quota_cache.json');
    }
  } catch (_error) {
    /* 降级回配置目录 */
  }
  return path.join(resolveConfigDirectory(), 'dsh_quota_cache.json');
}

function resolveDshLoopbackPort() {
  const envRaw = process.env.BABY_PLUM_QUOTA_PORT || process.env.BABY_PLUM_DSH_PORT || '';
  if (typeof envRaw === 'string' && envRaw.trim().length > 0) {
    const parsed = Number(envRaw.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  const skills = loadSkillsConfigOnce();
  if (skills && Number.isSafeInteger(skills.dsh_loopback_port) && skills.dsh_loopback_port >= 1 && skills.dsh_loopback_port <= 65535) {
    return skills.dsh_loopback_port;
  }
  return DSH_DEFAULT_PORT;
}

function startDshLoopbackServer() {
  if (dshLoopbackServer || isQuitting) return;
  agentQuotaService.setDshCachePath(resolveDshCachePath());

  const port = resolveDshLoopbackPort();
  const server = createDshLoopbackServer({ quotaService: agentQuotaService });
  server.on('error', (err) => {
    if (dshLoopbackServer === server) {
      dshLoopbackServer = null;
    }
    if (err && err.code === 'EADDRINUSE') {
      console.warn(`[main] 本地 DSH 回环端口 127.0.0.1:${port} 已被占用，已静默降级。`);
    } else {
      console.warn('[main] 本地 DSH 回环接收服务启动异常，已静默降级:', err && err.code ? err.code : err);
    }
  });
  try {
    server.listen(port, '127.0.0.1');
    dshLoopbackServer = server;
  } catch (err) {
    console.warn('[main] 本地 DSH 回环接收服务监听异常，已静默降级:', err && err.code ? err.code : err);
    dshLoopbackServer = null;
  }
}

function stopDshLoopbackServer() {
  if (!dshLoopbackServer) return;
  const server = dshLoopbackServer;
  dshLoopbackServer = null;
  try {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    server.close();
  } catch (_error) {
    /* 退出清理时静默忽略 */
  }
}

function loadDefaultConfigSchema() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'data', 'config.default.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (_error) {
    /* 回退内置 DEFAULT_CONFIG */
  }
  return DEFAULT_CONFIG;
}

function getEconomyConfig() {
  const skills = loadSkillsConfigOnce();
  return skills && skills.economy && typeof skills.economy === 'object' ? skills.economy : null;
}

function getCoinValuesConfig() {
  const skills = loadSkillsConfigOnce();
  const values = skills && skills.coins && skills.coins.values ? skills.coins.values : null;
  return {
    penny: values && Number.isFinite(values.penny) && values.penny > 0 ? Math.floor(values.penny) : 1,
    nickel: values && Number.isFinite(values.nickel) && values.nickel > 0 ? Math.floor(values.nickel) : 5,
    dime: values && Number.isFinite(values.dime) && values.dime > 0 ? Math.floor(values.dime) : 10,
  };
}

const VALID_INTERACTIVE_TEAR_ID_SET = new Set(itemCatalogCore.INTERACTIVE_TEAR_ITEM_IDS);

function sanitizeDisabledInteractiveIds(rawIds) {
  if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawIds.length; i += 1) {
    const id = typeof rawIds[i] === 'number' ? rawIds[i] : Number(rawIds[i]);
    if (!Number.isSafeInteger(id) || !VALID_INTERACTIVE_TEAR_ID_SET.has(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  out.sort((a, b) => a - b);
  return out;
}

function sanitizeReleaseNoticeVersion(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const parsed = parseSemver(trimmed);
  if (parsed && parsed.normalized) return parsed.normalized;
  return trimmed.replace(/^v/i, '').slice(0, 32);
}

function shouldAutoShowReleaseNotice(options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const appVersion =
    typeof opts.appVersion === 'string' && opts.appVersion.trim().length > 0
      ? opts.appVersion.trim()
      : APP_VERSION;
  const targetVersion =
    typeof opts.targetVersion === 'string' && opts.targetVersion.trim().length > 0
      ? opts.targetVersion.trim()
      : RELEASE_NOTICE_VERSION;
  const lastSeenVersion = sanitizeReleaseNoticeVersion(opts.lastSeenVersion);

  const cmpCurrent = compareSemver(appVersion, targetVersion);
  if (cmpCurrent === null || cmpCurrent < 0) return false;
  if (!lastSeenVersion) return true;

  const cmpSeen = compareSemver(lastSeenVersion, targetVersion);
  if (cmpSeen === null) {
    return lastSeenVersion !== sanitizeReleaseNoticeVersion(targetVersion);
  }
  return cmpSeen < 0;
}

function buildReleaseNoticeSnapshot(cfg, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const currentVersion =
    typeof opts.appVersion === 'string' && opts.appVersion.trim().length > 0
      ? opts.appVersion.trim()
      : APP_VERSION;
  const targetVersion =
    typeof opts.targetVersion === 'string' && opts.targetVersion.trim().length > 0
      ? opts.targetVersion.trim()
      : RELEASE_NOTICE_VERSION;
  const lastSeenVersion = sanitizeReleaseNoticeVersion(cfg && cfg.lastSeenReleaseNoticeVersion);
  const panelOpened = typeof opts.panelOpened === 'boolean' ? opts.panelOpened : hasPanelBeenShown;
  const shouldAutoShow = shouldAutoShowReleaseNotice({
    appVersion: currentVersion,
    lastSeenVersion,
    targetVersion,
  });
  return {
    version: targetVersion,
    appVersion: currentVersion,
    lastSeenVersion,
    shouldAutoShow,
    panelOpened,
  };
}

function handleMarkReleaseNoticeSeenInMain(payload = null, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const requestedRaw =
    payload && typeof payload === 'object' && typeof payload.version === 'string'
      ? payload.version
      : typeof payload === 'string'
      ? payload
      : RELEASE_NOTICE_VERSION;
  const targetVersion = sanitizeReleaseNoticeVersion(requestedRaw) || RELEASE_NOTICE_VERSION;
  if (!parseSemver(targetVersion)) {
    return { ok: false, reason: 'invalid_version', lastSeenReleaseNoticeVersion: '' };
  }

  if (opts.storage && typeof opts.storage.update === 'function') {
    const saved = sanitizeBusinessConfig(opts.storage.update({ lastSeenReleaseNoticeVersion: targetVersion }));
    return {
      ok: true,
      lastSeenReleaseNoticeVersion: saved.lastSeenReleaseNoticeVersion,
      releaseNotice: buildReleaseNoticeSnapshot(saved, {
        appVersion: opts.appVersion,
        targetVersion: opts.targetVersion || RELEASE_NOTICE_VERSION,
        panelOpened: typeof opts.panelOpened === 'boolean' ? opts.panelOpened : true,
      }),
    };
  }

  if (typeof opts.configDir === 'string' && opts.configDir.trim().length > 0) {
    const isolatedStorage = new Storage({
      adapter: createFileAdapter(fs, path, path.resolve(opts.configDir.trim())),
      defaults: loadDefaultConfigSchema(),
      key: 'config.json',
    });
    const saved = sanitizeBusinessConfig(isolatedStorage.update({ lastSeenReleaseNoticeVersion: targetVersion }));
    return {
      ok: true,
      lastSeenReleaseNoticeVersion: saved.lastSeenReleaseNoticeVersion,
      releaseNotice: buildReleaseNoticeSnapshot(saved, {
        appVersion: opts.appVersion,
        targetVersion: opts.targetVersion || RELEASE_NOTICE_VERSION,
        panelOpened: typeof opts.panelOpened === 'boolean' ? opts.panelOpened : true,
      }),
    };
  }

  const saved = saveUserConfigPatch({ lastSeenReleaseNoticeVersion: targetVersion });
  return {
    ok: true,
    lastSeenReleaseNoticeVersion: saved.lastSeenReleaseNoticeVersion,
    releaseNotice: buildReleaseNoticeSnapshot(saved, {
      appVersion: opts.appVersion,
      targetVersion: opts.targetVersion || RELEASE_NOTICE_VERSION,
      panelOpened: typeof opts.panelOpened === 'boolean' ? opts.panelOpened : hasPanelBeenShown,
    }),
  };
}

function normalizePanelSize(value) {
  return typeof value === 'string' && VALID_PANEL_SIZES.includes(value) ? value : DEFAULT_PANEL_SIZE;
}

function sanitizeBusinessConfig(cfg) {
  const safeScale = cfg && VALID_SCALES.includes(cfg.scale) ? cfg.scale : 2;
  const safePanelSize = normalizePanelSize(cfg && cfg.panel_size);
  const safeMuted = cfg && typeof cfg.muted === 'boolean' ? cfg.muted : false;
  const safeSfxVolume = normalizeSfxVolume(cfg && cfg.sfx_volume, DEFAULT_SFX_VOLUME);
  const safeTearsEnabled = cfg && typeof cfg.tears_enabled === 'boolean' ? cfg.tears_enabled : true;
  const safeCoinDropEnabled = cfg && typeof cfg.coin_drop_enabled === 'boolean' ? cfg.coin_drop_enabled : true;
  const safeAutoStart = cfg && typeof cfg.autoStart === 'boolean' ? cfg.autoStart : true;
  // 「开机自启动」与「启动溜溜笛」合并为单个开关：统一与 autoStart 对齐，保留老配置向后兼容零报错
  const safeStartupFluteEnabled = safeAutoStart;
  const safeHourlyChimeEnabled =
    cfg && typeof cfg.hourlyChimeEnabled === 'boolean' ? cfg.hourlyChimeEnabled : true;
  const safeSedentaryReminderEnabled =
    cfg && typeof cfg.sedentaryReminderEnabled === 'boolean' ? cfg.sedentaryReminderEnabled : true;
  const safeSkin = cfg && typeof cfg.skin === 'string' && VALID_SKINS.includes(cfg.skin) ? cfg.skin : 'classic';
  const safeLastSeenReleaseNoticeVersion = sanitizeReleaseNoticeVersion(
    cfg && cfg.lastSeenReleaseNoticeVersion
  );
  const safeDisabledInteractiveIds = sanitizeDisabledInteractiveIds(cfg && cfg.disabled_interactive_ids);
  const safeBasement = basementCore.sanitizeBasementState(cfg && cfg.basement);
  const safePocketCodex = pocketCatalogCore.sanitizePocketCodex(cfg && cfg.pocket_codex);
  const safeEconomy = economyCore.syncDeepPockets(
    cfg && cfg.economy,
    safeBasement.collected_item_ids,
    getEconomyConfig()
  );
  let safePosition = null;
  if (
    cfg &&
    cfg.position &&
    typeof cfg.position === 'object' &&
    typeof cfg.position.x === 'number' &&
    Number.isFinite(cfg.position.x) &&
    typeof cfg.position.y === 'number' &&
    Number.isFinite(cfg.position.y)
  ) {
    safePosition = {
      x: Math.round(cfg.position.x),
      y: Math.round(cfg.position.y),
    };
  }
  return {
    schema_version: 1,
    scale: safeScale,
    panel_size: safePanelSize,
    muted: safeMuted,
    sfx_volume: safeSfxVolume,
    tears_enabled: safeTearsEnabled,
    coin_drop_enabled: safeCoinDropEnabled,
    autoStart: safeAutoStart,
    startupFluteEnabled: safeStartupFluteEnabled,
    hourlyChimeEnabled: safeHourlyChimeEnabled,
    sedentaryReminderEnabled: safeSedentaryReminderEnabled,
    position: safePosition,
    skin: safeSkin,
    lastSeenReleaseNoticeVersion: safeLastSeenReleaseNoticeVersion,
    disabled_interactive_ids: safeDisabledInteractiveIds,
    economy: safeEconomy,
    basement: safeBasement,
    pocket_codex: safePocketCodex,
  };
}

function ensureConfigStorage() {
  const baseDir = resolveConfigDirectory();
  if (configStorage && configStorageBaseDir === baseDir) return configStorage;
  const defaults = loadDefaultConfigSchema();
  configStorage = new Storage({
    adapter: createFileAdapter(fs, path, baseDir),
    defaults,
    key: 'config.json',
  });
  configStorageBaseDir = baseDir;
  return configStorage;
}

function loadUserConfig() {
  const storage = ensureConfigStorage();
  let hadPersistedFile = true;
  let missingAutoStartField = false;
  try {
    const rawText = storage.adapter.read(storage.key);
    hadPersistedFile = rawText !== null;
    if (hadPersistedFile && typeof rawText === 'string') {
      try {
        const parsedRaw = JSON.parse(rawText.replace(/^\uFEFF/, ''));
        if (parsedRaw && typeof parsedRaw === 'object' && !Array.isArray(parsedRaw)) {
          missingAutoStartField = !Object.prototype.hasOwnProperty.call(parsedRaw, 'autoStart');
        }
      } catch (_parseErr) {
        /* 损坏配置由 storage.load 统一回退默认 */
      }
    }
  } catch (_error) {
    hadPersistedFile = true;
  }

  const loaded = sanitizeBusinessConfig(storage.load());
  const nowMs = Date.now();
  const decayedEconomy = economyCore.applyOfflineDecay(loaded.economy, nowMs, getEconomyConfig());
  const changed =
    decayedEconomy.vitality !== loaded.economy.vitality ||
    decayedEconomy.fullness !== loaded.economy.fullness ||
    decayedEconomy.mood !== loaded.economy.mood ||
    decayedEconomy.daily_luck !== loaded.economy.daily_luck ||
    decayedEconomy.daily_luck_date !== loaded.economy.daily_luck_date;

  loaded.economy = decayedEconomy;
  if (!hadPersistedFile) {
    try {
      storage.save(loaded);
    } catch (_error) {
      /* 忽略首次默认配置落盘失败，保留内存状态 */
    }
  } else if (changed || missingAutoStartField) {
    try {
      const migratePatch = {};
      if (changed) migratePatch.economy = decayedEconomy;
      if (missingAutoStartField) migratePatch.autoStart = loaded.autoStart;
      storage.update(migratePatch);
    } catch (_error) {
      /* 忽略首次衰减或升级补齐落盘失败，保留内存最新状态 */
    }
  }

  latestConfigCache = loaded;
  isTrayMuted = loaded.muted;
  isTrayAutoStart = loaded.autoStart;
  currentTraySkin = loaded.skin;
  return loaded;
}

function saveUserConfigPatch(patch) {
  const storage = ensureConfigStorage();
  const safePatch = {};
  if (patch && typeof patch === 'object') {
    if (VALID_SCALES.includes(patch.scale)) {
      safePatch.scale = patch.scale;
    }
    if (typeof patch.panel_size === 'string' && VALID_PANEL_SIZES.includes(patch.panel_size)) {
      safePatch.panel_size = patch.panel_size;
    }
    if (typeof patch.muted === 'boolean') {
      safePatch.muted = patch.muted;
    }
    if (typeof patch.sfx_volume === 'number' && Number.isFinite(patch.sfx_volume)) {
      safePatch.sfx_volume = normalizeSfxVolume(patch.sfx_volume, DEFAULT_SFX_VOLUME);
    }
    if (typeof patch.tears_enabled === 'boolean') {
      safePatch.tears_enabled = patch.tears_enabled;
    }
    if (typeof patch.coin_drop_enabled === 'boolean') {
      safePatch.coin_drop_enabled = patch.coin_drop_enabled;
    }
    if (typeof patch.autoStart === 'boolean') {
      safePatch.autoStart = patch.autoStart;
      safePatch.startupFluteEnabled = patch.autoStart;
    } else if (typeof patch.startupFluteEnabled === 'boolean') {
      safePatch.autoStart = patch.startupFluteEnabled;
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
    if (typeof patch.lastSeenReleaseNoticeVersion === 'string') {
      safePatch.lastSeenReleaseNoticeVersion = sanitizeReleaseNoticeVersion(patch.lastSeenReleaseNoticeVersion);
    }
    if (Array.isArray(patch.disabled_interactive_ids)) {
      safePatch.disabled_interactive_ids = sanitizeDisabledInteractiveIds(patch.disabled_interactive_ids);
    }
    if (patch.pocket_codex && typeof patch.pocket_codex === 'object') {
      safePatch.pocket_codex = pocketCatalogCore.sanitizePocketCodex(patch.pocket_codex);
    }
    if (patch.position === null) {
      safePatch.position = null;
    } else if (
      patch.position &&
      typeof patch.position === 'object' &&
      typeof patch.position.x === 'number' &&
      Number.isFinite(patch.position.x) &&
      typeof patch.position.y === 'number' &&
      Number.isFinite(patch.position.y)
    ) {
      safePatch.position = {
        x: Math.round(patch.position.x),
        y: Math.round(patch.position.y),
      };
    }
  }

  try {
    const saved = sanitizeBusinessConfig(storage.update(safePatch));
    latestConfigCache = saved;
    if (latestPanelState) {
      latestPanelState.muted = saved.muted;
      latestPanelState.sfxVolume = saved.sfx_volume;
      latestPanelState.tearsEnabled = saved.tears_enabled;
      latestPanelState.coinDropEnabled = saved.coin_drop_enabled;
      latestPanelState.autoStart = saved.autoStart;
      latestPanelState.startupFluteEnabled = saved.startupFluteEnabled;
      latestPanelState.hourlyChimeEnabled = saved.hourlyChimeEnabled;
      latestPanelState.sedentaryReminderEnabled = saved.sedentaryReminderEnabled;
      latestPanelState.scale = saved.scale;
      latestPanelState.panelSize = saved.panel_size;
      latestPanelState.panel_size = saved.panel_size;
      latestPanelState.skin = saved.skin;
      latestPanelState.lastSeenReleaseNoticeVersion = saved.lastSeenReleaseNoticeVersion;
      latestPanelState.releaseNotice = buildReleaseNoticeSnapshot(saved);
      latestPanelState.disabled_interactive_ids = saved.disabled_interactive_ids.slice();
      pushPanelStateToWindow();
    }
    return saved;
  } catch (error) {
    console.error('[main] 写入 config.json 失败:', error);
    return latestConfigCache || loadUserConfig();
  }
}

function persistEconomyLedger(nextEconomy) {
  const storage = ensureConfigStorage();
  const curBasement = latestConfigCache && latestConfigCache.basement ? latestConfigCache.basement : null;
  const collectedIds = curBasement && Array.isArray(curBasement.collected_item_ids) ? curBasement.collected_item_ids : [];
  const sanitized = economyCore.syncDeepPockets(nextEconomy, collectedIds, getEconomyConfig());
  try {
    const saved = sanitizeBusinessConfig(storage.update({ economy: sanitized }));
    latestConfigCache = saved;
    return saved.economy;
  } catch (error) {
    console.error('[main] 写入经济账本失败:', error);
    if (latestConfigCache) {
      latestConfigCache.economy = sanitized;
    }
    return sanitized;
  }
}

function persistEconomyAndBasement(nextEconomy, nextBasement) {
  const storage = ensureConfigStorage();
  const sanitizedBasement = basementCore.sanitizeBasementState(nextBasement);
  const sanitizedEconomy = economyCore.syncDeepPockets(
    nextEconomy,
    sanitizedBasement.collected_item_ids,
    getEconomyConfig()
  );
  try {
    const saved = sanitizeBusinessConfig(
      storage.update({ economy: sanitizedEconomy, basement: sanitizedBasement })
    );
    latestConfigCache = saved;
    return saved;
  } catch (error) {
    console.error('[main] 写入地下室与经济账本失败:', error);
    if (latestConfigCache) {
      latestConfigCache.economy = sanitizedEconomy;
      latestConfigCache.basement = sanitizedBasement;
    }
    return latestConfigCache || { economy: sanitizedEconomy, basement: sanitizedBasement };
  }
}

function getBasementViewSnapshot(nowMs = Date.now()) {
  const cfg = latestConfigCache || loadUserConfig();
  return basementCore.buildBasementView(cfg.basement, loadItemCatalogOnce(), { nowMs });
}

function broadcastEconomyAndPanel(meta = {}) {
  const cfg = latestConfigCache || loadUserConfig();
  const nowMs = Date.now();
  const economyView = economyCore.buildEconomyView(cfg.economy, nowMs, getEconomyConfig());
  const basementView = basementCore.buildBasementView(cfg.basement, loadItemCatalogOnce(), { nowMs });

  if (meta.message && !meta.skipCareNotice) {
    latestCareNotice = {
      ok: meta.ok !== false,
      text: meta.message,
      reason: meta.reason || '',
      timestamp: nowMs,
    };
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.ECONOMY_UPDATED, {
      economy: economyView,
      basement: basementView,
      pocket_codex: pocketCatalogCore.sanitizePocketCodex(cfg.pocket_codex),
      disabled_interactive_ids: Array.isArray(cfg.disabled_interactive_ids)
        ? cfg.disabled_interactive_ids.slice()
        : [],
      reason: meta.reason || '',
      deltaCoins: Number.isFinite(meta.deltaCoins) ? meta.deltaCoins : 0,
      message: meta.message || '',
      timestamp: nowMs,
    });
  }

  pushPanelStateToWindow();
}

/**
 * 原子结算桌面塔罗牌拾取：点亮正/逆位图鉴 + 应用安全可复原经济/养成微奖励 + 原子落盘并广播双窗。
 */
function applyCardSafeRewardToEconomy(economy, reward, nowMs, ecoCfg) {
  let nextEco = economyCore.resetDailyLuckIfNeeded(economy, nowMs, ecoCfg);
  if (!reward || typeof reward !== 'object') {
    return { economy: nextEco, deltaCoins: 0, deltaKeys: 0, deltaDailyLuck: 0 };
  }
  const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);
  const clampInt = (v, max) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, Math.floor(v)) : 0;

  let deltaCoins = 0;
  let deltaKeys = 0;
  let deltaDailyLuck = 0;

  const coins = clampInt(reward.coins, 10);
  if (coins > 0) {
    const r = economyCore.addCoins(nextEco, coins, {
      xpGain: normalizedCfg.pickup_xp,
      nowMs,
      config: ecoCfg,
    });
    if (r.ok) {
      nextEco = r.economy;
      deltaCoins = r.pocketAdded;
    }
  }

  const keys = clampInt(reward.keys, 3);
  if (keys > 0) {
    const r = economyCore.addKeys(nextEco, keys, { nowMs, config: ecoCfg });
    if (r.ok) {
      nextEco = r.economy;
      deltaKeys = r.pocketAdded;
    }
  }

  const dailyLuck = clampInt(reward.dailyLuck, 2);
  const rawLuckDelta = Number(reward.dailyLuckDelta);
  const signedLuckDelta =
    Number.isFinite(rawLuckDelta) && rawLuckDelta !== 0
      ? Math.max(-2, Math.min(2, Math.trunc(rawLuckDelta)))
      : 0;
  const totalLuckShift = dailyLuck + signedLuckDelta;
  if (totalLuckShift !== 0) {
    const today = economyCore.getLocalDateKey(nowMs);
    const before = nextEco.daily_luck;
    const after = Math.max(0, Math.min(economyCore.MAX_DAILY_LUCK || 10, before + totalLuckShift));
    deltaDailyLuck = after - before;
    nextEco = economyCore.sanitizeEconomyState(
      Object.assign({}, nextEco, {
        daily_luck: after,
        daily_luck_date: today,
        last_care_ts: nowMs,
      }),
      ecoCfg
    );
  }

  const vit = clampInt(reward.vitality, 100);
  const full = clampInt(reward.fullness, 100);
  const mood = clampInt(reward.mood, 100);
  const xp = clampInt(reward.xp, 30);
  if (vit > 0 || full > 0 || mood > 0 || xp > 0) {
    const nextXp = nextEco.xp + xp;
    const progress = economyCore.computeLevelProgress(nextXp, ecoCfg);
    nextEco = economyCore.sanitizeEconomyState(
      Object.assign({}, nextEco, {
        xp: nextXp,
        level: progress.level,
        vitality: Math.min(normalizedCfg.stat_max, nextEco.vitality + vit),
        fullness: Math.min(normalizedCfg.stat_max, nextEco.fullness + full),
        mood: Math.min(normalizedCfg.stat_max, nextEco.mood + mood),
        last_care_ts: nowMs,
      }),
      ecoCfg
    );
  }

  return { economy: nextEco, deltaCoins, deltaKeys, deltaDailyLuck };
}

function handleCollectPocketCardInMain(payload, deps = null) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'invalid_payload' };
  }
  const cardId = Number(payload.cardId);
  const reversed = Boolean(payload.reversed);
  if (!Number.isSafeInteger(cardId) || cardId <= 0) {
    return { ok: false, reason: 'invalid_card_id' };
  }
  const isValidUpright =
    !reversed &&
    cardId >= pocketCatalogCore.TAROT_UPRIGHT_MIN_ID &&
    cardId <= pocketCatalogCore.TAROT_UPRIGHT_MAX_ID;
  const isValidReverse =
    reversed &&
    cardId >= pocketCatalogCore.TAROT_REVERSE_MIN_ID &&
    cardId <= pocketCatalogCore.TAROT_REVERSE_MAX_ID;
  if (!isValidUpright && !isValidReverse) {
    return { ok: false, reason: 'out_of_range_card_id' };
  }

  const nowMs = deps && Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg =
    deps && deps.config ? sanitizeBusinessConfig(deps.config) : latestConfigCache || loadUserConfig();

  const recorded = pocketCatalogCore.recordTarotCollection(cfg.pocket_codex, cardId, reversed);
  const rewardApplied = applyCardSafeRewardToEconomy(cfg.economy, payload.reward, nowMs, ecoCfg);

  if (deps && deps.dryRun) {
    return {
      ok: true,
      cardId,
      reversed,
      isNew: recorded.isNew,
      reverseUnlocked: recorded.reverseUnlocked,
      justUnlockedReverse: recorded.justUnlockedReverse,
      deltaCoins: rewardApplied.deltaCoins,
      deltaKeys: rewardApplied.deltaKeys,
      deltaDailyLuck: rewardApplied.deltaDailyLuck,
      pocket_codex: recorded.codex,
      economy: economyCore.buildEconomyView(rewardApplied.economy, nowMs, ecoCfg),
    };
  }

  const storage = ensureConfigStorage();
  try {
    const saved = sanitizeBusinessConfig(
      storage.update({
        economy: rewardApplied.economy,
        pocket_codex: recorded.codex,
      })
    );
    latestConfigCache = saved;
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'card_collect',
      deltaCoins: rewardApplied.deltaCoins,
      skipCareNotice: true,
    });
    return {
      ok: true,
      cardId,
      reversed,
      isNew: recorded.isNew,
      reverseUnlocked: recorded.reverseUnlocked,
      justUnlockedReverse: recorded.justUnlockedReverse,
      deltaCoins: rewardApplied.deltaCoins,
      deltaKeys: rewardApplied.deltaKeys,
      deltaDailyLuck: rewardApplied.deltaDailyLuck,
      pocket_codex: saved.pocket_codex,
      economy: economyCore.buildEconomyView(saved.economy, nowMs, ecoCfg),
    };
  } catch (error) {
    console.error('[main] 写入塔罗牌收集记录失败:', error);
    return { ok: false, reason: 'persist_failed' };
  }
}

function handleCollectPocketPillInMain(payload, deps = null) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'invalid_payload' };
  }
  const colorId = Number(payload.colorId);
  const effectId = Number(payload.effectId);
  if (!Number.isSafeInteger(colorId)) {
    return { ok: false, reason: 'invalid_color_id' };
  }
  if (!Number.isSafeInteger(effectId)) {
    return { ok: false, reason: 'invalid_effect_id' };
  }
  if (colorId < pocketCatalogCore.PILL_COLOR_MIN_ID || colorId > pocketCatalogCore.PILL_COLOR_MAX_ID) {
    return { ok: false, reason: 'out_of_range_color_id' };
  }
  if (effectId < pocketCatalogCore.PILL_EFFECT_MIN_ID || effectId > pocketCatalogCore.PILL_EFFECT_MAX_ID) {
    return { ok: false, reason: 'out_of_range_effect_id' };
  }

  const nowMs = deps && Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg =
    deps && deps.config ? sanitizeBusinessConfig(deps.config) : latestConfigCache || loadUserConfig();

  const recorded = pocketCatalogCore.recordPillCollection(cfg.pocket_codex, colorId, effectId);
  if (!recorded.ok) {
    return { ok: false, reason: recorded.reason || 'invalid_pill_record' };
  }

  const rewardApplied = applyCardSafeRewardToEconomy(cfg.economy, payload.reward, nowMs, ecoCfg);

  if (deps && deps.dryRun) {
    return {
      ok: true,
      colorId,
      effectId,
      isNewColor: recorded.isNewColor,
      isNewEffect: recorded.isNewEffect,
      deltaCoins: rewardApplied.deltaCoins,
      deltaKeys: rewardApplied.deltaKeys,
      deltaDailyLuck: rewardApplied.deltaDailyLuck,
      pocketCodex: recorded.codex,
      pocket_codex: recorded.codex,
      economy: economyCore.buildEconomyView(rewardApplied.economy, nowMs, ecoCfg),
    };
  }

  const storage = ensureConfigStorage();
  try {
    const saved = sanitizeBusinessConfig(
      storage.update({
        economy: rewardApplied.economy,
        pocket_codex: recorded.codex,
      })
    );
    latestConfigCache = saved;
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'pill_collect',
      deltaCoins: rewardApplied.deltaCoins,
      skipCareNotice: true,
    });
    return {
      ok: true,
      colorId,
      effectId,
      isNewColor: recorded.isNewColor,
      isNewEffect: recorded.isNewEffect,
      deltaCoins: rewardApplied.deltaCoins,
      deltaKeys: rewardApplied.deltaKeys,
      deltaDailyLuck: rewardApplied.deltaDailyLuck,
      pocketCodex: saved.pocket_codex,
      pocket_codex: saved.pocket_codex,
      economy: economyCore.buildEconomyView(saved.economy, nowMs, ecoCfg),
    };
  } catch (error) {
    console.error('[main] 写入药丸收集记录失败:', error);
    return { ok: false, reason: 'persist_failed' };
  }
}

/**
 * 纯逻辑：校验并计算交互道具启用/禁用开关变更后的 disabled_interactive_ids。
 * @param {object} cfg
 * @param {number} rawItemId
 * @param {boolean} enabled
 */
function toggleInteractiveItemEnabled(cfg, rawItemId, enabled) {
  const safeCfg = sanitizeBusinessConfig(cfg);
  const currentDisabled = safeCfg.disabled_interactive_ids.slice();
  const itemId = typeof rawItemId === 'number' ? rawItemId : Number(rawItemId);
  if (!Number.isSafeInteger(itemId) || !VALID_INTERACTIVE_TEAR_ID_SET.has(itemId)) {
    return {
      ok: false,
      reason: 'invalid_interactive_item',
      itemId: Number.isSafeInteger(itemId) ? itemId : null,
      disabled_interactive_ids: currentDisabled,
    };
  }

  const collectedIds =
    safeCfg.basement && Array.isArray(safeCfg.basement.collected_item_ids)
      ? safeCfg.basement.collected_item_ids
      : [];
  if (!collectedIds.includes(itemId)) {
    return {
      ok: false,
      reason: 'item_not_collected',
      itemId,
      disabled_interactive_ids: currentDisabled,
    };
  }

  const nextSet = new Set(currentDisabled);
  const nextEnabled = Boolean(enabled);
  if (nextEnabled) {
    nextSet.delete(itemId);
  } else {
    nextSet.add(itemId);
  }
  const nextDisabled = sanitizeDisabledInteractiveIds(Array.from(nextSet));
  return {
    ok: true,
    reason: nextEnabled ? 'interactive_item_enabled' : 'interactive_item_disabled',
    itemId,
    enabled: nextEnabled,
    disabled_interactive_ids: nextDisabled,
  };
}

function handleSetInteractiveItemEnabledInMain(payloadOrItemId, enabledArg) {
  let rawItemId = payloadOrItemId;
  let enabled = enabledArg;
  if (payloadOrItemId && typeof payloadOrItemId === 'object') {
    rawItemId = payloadOrItemId.itemId;
    enabled = payloadOrItemId.enabled;
  }

  const cfg = latestConfigCache || loadUserConfig();
  const toggleRes = toggleInteractiveItemEnabled(cfg, rawItemId, enabled);
  if (!toggleRes.ok) {
    return toggleRes;
  }

  const storage = ensureConfigStorage();
  try {
    const saved = sanitizeBusinessConfig(
      storage.update({ disabled_interactive_ids: toggleRes.disabled_interactive_ids })
    );
    latestConfigCache = saved;
    if (latestPanelState) {
      latestPanelState.disabled_interactive_ids = saved.disabled_interactive_ids.slice();
    }
    broadcastEconomyAndPanel({
      ok: true,
      reason: toggleRes.reason,
      skipCareNotice: true,
    });
    return {
      ok: true,
      reason: toggleRes.reason,
      itemId: toggleRes.itemId,
      enabled: toggleRes.enabled,
      disabled_interactive_ids: saved.disabled_interactive_ids.slice(),
    };
  } catch (error) {
    console.error('[main] 写入 disabled_interactive_ids 失败:', error);
    return {
      ok: false,
      reason: 'persist_failed',
      itemId: toggleRes.itemId,
      disabled_interactive_ids: cfg.disabled_interactive_ids.slice(),
    };
  }
}

function handleEconomyEarnInMain(payload) {
  if (!payload || typeof payload !== 'object') return;
  const cfg = latestConfigCache || loadUserConfig();
  const ecoCfg = getEconomyConfig();
  const nowMs = Date.now();

  if (payload.source === 'pickup' || payload.source === 'auto') {
    const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);
    if (payload.kind === 'lucky') {
      const res = economyCore.addLuckyPennyReward(cfg.economy, {
        count: 1,
        xpGain: normalizedCfg.pickup_xp,
        moodGain: 1,
        nowMs,
        config: ecoCfg,
      });
      if (res.ok) {
        persistEconomyLedger(res.economy);
        broadcastEconomyAndPanel({
          ok: true,
          reason: payload.source,
          kind: 'lucky',
          deltaCoins: res.added,
          dailyLuckAfter: res.dailyLuckAfter,
          dailyLuckMaxed: res.dailyLuckMaxed,
        });
      }
      return;
    }

    const coinValues = getCoinValuesConfig();
    const kind =
      payload.kind === 'dime' || payload.kind === 'nickel' || payload.kind === 'golden'
        ? payload.kind
        : 'penny';
    const amount = kind === 'golden' ? 1 : coinValues[kind] || 1;
    const res = economyCore.addCoins(cfg.economy, amount, {
      xpGain: normalizedCfg.pickup_xp,
      moodGain: 1,
      nowMs,
      config: ecoCfg,
    });
    if (res.ok) {
      persistEconomyLedger(res.economy);
      broadcastEconomyAndPanel({
        ok: true,
        reason: payload.source,
        kind,
        deltaCoins: res.added,
      });
    }
    return;
  }

  if (payload.source === 'golden_burst') {
    const count = Number.isSafeInteger(payload.count) && payload.count > 0 ? Math.min(30, payload.count) : 0;
    if (count > 0) {
      const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);
      const res = economyCore.addCoins(cfg.economy, count, {
        xpGain: count * normalizedCfg.pickup_xp,
        moodGain: Math.min(12, count),
        nowMs,
        config: ecoCfg,
      });
      if (res.ok) {
        persistEconomyLedger(res.economy);
        broadcastEconomyAndPanel({
          ok: true,
          reason: 'golden_burst',
          kind: 'golden',
          deltaCoins: res.added,
        });
      }
    }
    return;
  }

  if (payload.source === 'hermit_burst') {
    const count = Number.isSafeInteger(payload.count) && payload.count > 0 ? Math.min(30, payload.count) : 0;
    if (count > 0) {
      const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);
      const res = economyCore.addCoins(cfg.economy, count, {
        xpGain: Math.min(30, count) * normalizedCfg.pickup_xp,
        moodGain: Math.min(10, Math.ceil(count / 3)),
        nowMs,
        config: ecoCfg,
      });
      if (res.ok) {
        persistEconomyLedger(res.economy);
        broadcastEconomyAndPanel({
          ok: true,
          reason: 'hermit_burst',
          kind: 'penny',
          deltaCoins: res.added,
        });
      }
    }
    return;
  }

  if (payload.source === 'flush') {
    const coinValues = getCoinValuesConfig();
    const pennyCount = Number.isSafeInteger(payload.penny) && payload.penny > 0 ? Math.min(24, payload.penny) : 0;
    const nickelCount = Number.isSafeInteger(payload.nickel) && payload.nickel > 0 ? Math.min(24, payload.nickel) : 0;
    const dimeCount = Number.isSafeInteger(payload.dime) && payload.dime > 0 ? Math.min(24, payload.dime) : 0;
    const goldenBurstCoins =
      Number.isSafeInteger(payload.goldenBurstCoins) && payload.goldenBurstCoins > 0
        ? Math.min(30, payload.goldenBurstCoins)
        : 0;
    const luckyCount = Number.isSafeInteger(payload.lucky) && payload.lucky > 0 ? Math.min(24, payload.lucky) : 0;
    const normalCount = pennyCount + nickelCount + dimeCount + goldenBurstCoins;
    const normalAmount =
      pennyCount * coinValues.penny +
      nickelCount * coinValues.nickel +
      dimeCount * coinValues.dime +
      goldenBurstCoins;

    let nextEco = cfg.economy;
    let totalAdded = 0;
    const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);

    if (normalAmount > 0) {
      const res = economyCore.addCoins(nextEco, normalAmount, {
        xpGain: normalCount * normalizedCfg.pickup_xp,
        moodGain: Math.min(12, normalCount),
        nowMs,
        config: ecoCfg,
      });
      if (res.ok) {
        nextEco = res.economy;
        totalAdded += res.added;
      }
    }

    if (luckyCount > 0) {
      const luckyRes = economyCore.addLuckyPennyReward(nextEco, {
        count: luckyCount,
        xpGain: luckyCount * normalizedCfg.pickup_xp,
        moodGain: Math.min(12, luckyCount),
        nowMs,
        config: ecoCfg,
      });
      if (luckyRes.ok) {
        nextEco = luckyRes.economy;
        totalAdded += luckyRes.added;
      }
    }

    if (totalAdded > 0) {
      persistEconomyLedger(nextEco);
      broadcastEconomyAndPanel({
        ok: true,
        reason: 'flush',
        deltaCoins: totalAdded,
      });
    }
    return;
  }

  if (payload.source === 'timer') {
    const mode = typeof payload.mode === 'string' ? payload.mode : '';
    const minutes = Number.isFinite(payload.minutes) ? payload.minutes : null;
    const reward = economyCore.computeTimerRewardCoins(mode, minutes, ecoCfg);
    if (reward > 0) {
      const res = economyCore.addCoins(cfg.economy, reward, {
        xpGain: Math.max(5, reward),
        moodGain: 6,
        nowMs,
        config: ecoCfg,
      });
      if (res.ok) {
        persistEconomyLedger(res.economy);
        broadcastEconomyAndPanel({
          ok: true,
          reason: 'timer',
          deltaCoins: res.added,
          message: `定时完成！奖励 +${res.added}¢`,
        });
      }
    }
  }
}

function handleCareCheckinInMain() {
  const cfg = latestConfigCache || loadUserConfig();
  const res = economyCore.performDailyCheckin(cfg.economy, Date.now(), getEconomyConfig());
  if (res.ok) {
    persistEconomyLedger(res.economy);
  }
  broadcastEconomyAndPanel({
    ok: res.ok,
    reason: res.reason,
    deltaCoins: res.rewardCoins || 0,
    message: res.message,
  });
}

function handleCareSupplyInMain(supplyId) {
  const cfg = latestConfigCache || loadUserConfig();
  const res = economyCore.applyCareSupply(cfg.economy, supplyId, Date.now(), getEconomyConfig());
  if (res.ok) {
    persistEconomyLedger(res.economy);
  }
  broadcastEconomyAndPanel({
    ok: res.ok,
    reason: res.reason,
    deltaCoins: res.ok ? -(res.spentCoins || 0) : 0,
    message: res.message,
  });
  if (res.ok && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.FEED_HAPPY, {
      supplyId: res.supply ? res.supply.id : supplyId,
      supplyName: res.supply ? res.supply.name : '',
      spentCoins: res.spentCoins || 0,
      timestamp: Date.now(),
    });
  }
  return res;
}

function buildBasementActionResponse(res, nowMs) {
  const cfg = latestConfigCache || loadUserConfig();
  const catalog = loadItemCatalogOnce();
  const economyView = economyCore.buildEconomyView(cfg.economy, nowMs, getEconomyConfig());
  const basementView = basementCore.buildBasementView(cfg.basement, catalog, { nowMs });
  return Object.assign({}, res, {
    economy: economyView,
    basement: basementView,
  });
}

function executeBasementMutationInMain(mutatorFn) {
  const cfg = latestConfigCache || loadUserConfig();
  const catalog = loadItemCatalogOnce();
  const nowMs = Date.now();
  const res = mutatorFn(cfg.economy, cfg.basement, catalog, nowMs);
  if (res && res.ok) {
    persistEconomyAndBasement(res.economy || cfg.economy, res.basement || cfg.basement);
  } else if (res && res.basement) {
    const refreshed = basementCore.refreshBasementForDate(cfg.basement, { nowMs });
    if (refreshed.crossedDay) {
      persistEconomyAndBasement(cfg.economy, refreshed.basement);
    }
  }
  broadcastEconomyAndPanel({
    ok: Boolean(res && res.ok),
    reason: res && res.reason ? res.reason : '',
    message: res && res.message ? res.message : '',
    skipCareNotice: true,
  });
  return buildBasementActionResponse(res || { ok: false, reason: 'unknown_error' }, nowMs);
}

function handleGetBasementStateInMain() {
  const cfg = latestConfigCache || loadUserConfig();
  const nowMs = Date.now();
  const refreshed = basementCore.refreshBasementForDate(cfg.basement, { nowMs });
  if (refreshed.crossedDay) {
    persistEconomyAndBasement(cfg.economy, refreshed.basement);
  }
  const latest = latestConfigCache || cfg;
  const catalog = loadItemCatalogOnce();
  return {
    economy: economyCore.buildEconomyView(latest.economy, nowMs, getEconomyConfig()),
    basement: basementCore.buildBasementView(latest.basement, catalog, { nowMs }),
  };
}

function handleGetItemCatalogMetaInMain() {
  return itemCatalogCore.getCatalogSummary(loadItemCatalogOnce());
}

function handleQueryBasementCollectionInMain(filters) {
  const cfg = latestConfigCache || loadUserConfig();
  const catalog = loadItemCatalogOnce();
  return basementCore.queryCollection(catalog, cfg.basement, filters && typeof filters === 'object' ? filters : {});
}

const SPECIAL_DROP_SUPPLY_MAP = Object.freeze({
  heart_red: 'heart_candy',
  heart_soul: 'soul_soda',
  heart_candy: 'heart_candy',
  soul_soda: 'soul_soda',
});

/**
 * 桌面特殊掉落物（地下室钥匙）安全奖励入口：严格限制单次合法增量（1..3，默认 1）并持久化广播，68 核心态零报错。
 */
function handleGrantBasementKeyInMain(payload = null, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const rawAmount =
    payload && typeof payload === 'object' && 'amount' in payload ? Number(payload.amount) : 1;
  if (!Number.isSafeInteger(rawAmount) || rawAmount < 1 || rawAmount > 3) {
    return { ok: false, reason: 'invalid_amount' };
  }

  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const res = economyCore.addKeys(cfg.economy, rawAmount, { nowMs, config: ecoCfg });
  if (!res.ok) {
    return { ok: false, reason: 'add_keys_failed' };
  }

  if (opts.dryRun) {
    const catalog = opts.catalog || loadItemCatalogOnce();
    return {
      ok: true,
      requested: rawAmount,
      added: res.pocketAdded,
      keys: res.economy.keys,
      keyCap: res.keyCap || economyCore.DEFAULT_KEY_CAP || 99,
      maxed: res.pocketAdded === 0,
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(cfg.basement, catalog, { nowMs }),
    };
  }

  const savedEco = persistEconomyLedger(res.economy);
  broadcastEconomyAndPanel({
    ok: true,
    reason: 'special_drop_key',
    skipCareNotice: true,
  });
  const latestCfg = latestConfigCache || cfg;
  const catalog = opts.catalog || loadItemCatalogOnce();
  return {
    ok: true,
    requested: rawAmount,
    added: res.pocketAdded,
    keys: savedEco.keys,
    keyCap: res.keyCap || economyCore.DEFAULT_KEY_CAP || 99,
    maxed: res.pocketAdded === 0,
    economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
    basement: basementCore.buildBasementView(latestCfg.basement, catalog, { nowMs }),
  };
}

/**
 * 桌面金箱子开启消耗地下室钥匙（默认 1 把，合法范围 1..3）：不足时零写盘返回 insufficient_keys。
 */
function handleSpendBasementKeyInMain(payload = null, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const rawAmount =
    payload && typeof payload === 'object' && 'amount' in payload ? Number(payload.amount) : 1;
  if (!Number.isSafeInteger(rawAmount) || rawAmount < 1 || rawAmount > 3) {
    return { ok: false, reason: 'invalid_amount' };
  }

  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const res = economyCore.spendKeys(cfg.economy, rawAmount, { nowMs, config: ecoCfg });
  const catalog = opts.catalog || loadItemCatalogOnce();
  if (!res.ok) {
    return {
      ok: false,
      reason: res.reason || 'insufficient_keys',
      spent: 0,
      required: rawAmount,
      keys: res.keys,
      economy: economyCore.buildEconomyView(cfg.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(cfg.basement, catalog, { nowMs }),
    };
  }

  if (opts.dryRun) {
    return {
      ok: true,
      reason: 'spent',
      spent: res.spent,
      keys: res.economy.keys,
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(cfg.basement, catalog, { nowMs }),
    };
  }

  const savedEco = persistEconomyLedger(res.economy);
  broadcastEconomyAndPanel({
    ok: true,
    reason: 'chest_golden_key_spent',
    skipCareNotice: true,
  });
  const latestCfg = latestConfigCache || cfg;
  return {
    ok: true,
    reason: 'spent',
    spent: res.spent,
    keys: savedEco.keys,
    economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
    basement: basementCore.buildBasementView(latestCfg.basement, catalog, { nowMs }),
  };
}

/**
 * 逆位「VI - 恋人？」等消耗宠物状态值（活力 / 饱食度 / 心情，安全夹紧至 >= 0）并持久化广播。
 */
function handleConsumePetStatusInMain(payload = null, deps = null) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'invalid_payload' };
  }
  const opts = deps && typeof deps === 'object' ? deps : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const res = economyCore.applyStatusCost(
    cfg.economy,
    {
      vitality: payload.vitality,
      fullness: payload.fullness,
      mood: payload.mood,
    },
    nowMs,
    ecoCfg
  );
  if (!res.ok) {
    return { ok: false, reason: 'consume_status_failed' };
  }

  if (opts.dryRun) {
    return {
      ok: true,
      costApplied: res.costApplied,
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
    };
  }

  const savedEco = persistEconomyLedger(res.economy);
  broadcastEconomyAndPanel({
    ok: true,
    reason: typeof payload.reason === 'string' && payload.reason ? payload.reason : 'consume_pet_status',
    skipCareNotice: true,
  });
  return {
    ok: true,
    costApplied: res.costApplied,
    economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
  };
}

/**
 * 桌面特殊掉落物（红心软糖 / 魂心冰饮）免费喂食结算：不扣金币、满值照常允许，实时持久化并广播面板。
 */
function handleCareFeedDropInMain(payload, deps = null) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'invalid_payload' };
  }
  const rawKey =
    typeof payload.supplyId === 'string' && payload.supplyId
      ? payload.supplyId
      : typeof payload.kind === 'string'
        ? payload.kind
        : '';
  const supplyId = SPECIAL_DROP_SUPPLY_MAP[rawKey] || '';
  if (!supplyId) {
    return { ok: false, reason: 'invalid_supply' };
  }

  const opts = deps && typeof deps === 'object' ? deps : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const res = economyCore.applyFreeCareSupply(cfg.economy, supplyId, nowMs, ecoCfg);
  if (!res.ok) {
    return { ok: false, reason: res.reason || 'feed_failed' };
  }

  if (opts.dryRun) {
    return {
      ok: true,
      supplyId,
      supplyName: res.supply ? res.supply.name : '',
      spentCoins: 0,
      fromCard: Boolean(payload.fromCard),
      fromPill: Boolean(payload.fromPill),
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
    };
  }

  const savedEco = persistEconomyLedger(res.economy);
  broadcastEconomyAndPanel({
    ok: true,
    reason: 'special_drop_feed',
    skipCareNotice: true,
  });
  return {
    ok: true,
    supplyId,
    supplyName: res.supply ? res.supply.name : '',
    spentCoins: 0,
    fromCard: Boolean(payload.fromCard),
    fromPill: Boolean(payload.fromPill),
    economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
  };
}

/**
 * XVII - 星星专属 IPC：计算道具图鉴尚未收集的差集，未全收集时随机点亮 1 件道具并持久化广播；
 * 已全图鉴时不做任何数值/硬币/钥匙兜底改动，仅返回 allCollected: true。
 */
function handleUnlockRandomItemInMain(deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const catalog = opts.catalog || loadItemCatalogOnce();

  const res = basementCore.unlockRandomUncollectedItem(cfg.economy, cfg.basement, catalog, {
    nowMs,
    rng: opts.rng,
    economyConfig: ecoCfg,
  });

  let itemOut = null;
  if (res.unlocked && res.item) {
    const atlasUrl = rawImageUrlIfExists('items/items_atlas.png');
    itemOut = Object.assign({}, res.item, {
      iconPath: res.item.iconPath || atlasUrl || null,
    });
  }

  if (!res.unlocked) {
    // 已全图鉴：严格零写入、零数值/硬币/钥匙兜底改动
    return {
      ok: true,
      unlocked: false,
      allCollected: true,
      item: null,
      deepPocketsUnlocked: false,
      collectedCount: res.collectedCount,
      totalCount: res.totalCount,
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(res.basement, catalog, { nowMs }),
    };
  }

  if (opts.dryRun) {
    return {
      ok: true,
      unlocked: true,
      allCollected: false,
      item: itemOut,
      deepPocketsUnlocked: Boolean(res.deepPocketsUnlocked),
      collectedCount: res.collectedCount,
      totalCount: res.totalCount,
      economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(res.basement, catalog, { nowMs }),
    };
  }

  const saved = persistEconomyAndBasement(res.economy, res.basement);
  broadcastEconomyAndPanel({
    ok: true,
    reason: 'pocket_unlock_random_item',
    skipCareNotice: true,
  });

  return {
    ok: true,
    unlocked: true,
    allCollected: false,
    item: itemOut,
    deepPocketsUnlocked: Boolean(res.deepPocketsUnlocked),
    collectedCount: res.collectedCount,
    totalCount: res.totalCount,
    economy: economyCore.buildEconomyView(saved.economy, nowMs, ecoCfg),
    basement: basementCore.buildBasementView(saved.basement, catalog, { nowMs }),
  };
}

/**
 * 逆位 IX - 隐者？专属 IPC：随机移除 1–2 件已收集道具（始终保护 #416 深口袋），
 * 经 persistEconomyAndBasement + broadcastEconomyAndPanel 同步桌面泪弹模组与面板图鉴灰显。
 */
function handleRemoveRandomItemsInMain(payload = null, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const p = payload && typeof payload === 'object' ? payload : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const catalog = opts.catalog || loadItemCatalogOnce();

  const minCount =
    Number.isSafeInteger(Number(p.minCount)) && Number(p.minCount) >= 1 && Number(p.minCount) <= 2
      ? Number(p.minCount)
      : 1;
  const maxCount =
    Number.isSafeInteger(Number(p.maxCount)) && Number(p.maxCount) >= minCount && Number(p.maxCount) <= 2
      ? Number(p.maxCount)
      : Math.max(minCount, 2);
  const excludeIds = Array.isArray(p.excludeIds)
    ? Array.from(new Set([...p.excludeIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0), basementCore.DEEP_POCKETS_ITEM_ID]))
    : [basementCore.DEEP_POCKETS_ITEM_ID];

  const res = basementCore.removeRandomCollectedItems(cfg.basement, {
    minCount,
    maxCount,
    excludeIds,
    catalog,
    rng: opts.rng,
  });

  const atlasUrl = rawImageUrlIfExists('items/items_atlas.png');
  const itemsOut = (res.removedItems || []).map((it) =>
    Object.assign({}, it, {
      iconPath: it.iconPath || atlasUrl || null,
    })
  );

  if (res.removedCount === 0) {
    return {
      ok: true,
      removedCount: 0,
      removedIds: [],
      removedItems: [],
      remainingCount: res.remainingCount,
      economy: economyCore.buildEconomyView(cfg.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(res.basement, catalog, { nowMs }),
    };
  }

  if (opts.dryRun) {
    return {
      ok: true,
      removedCount: res.removedCount,
      removedIds: res.removedIds.slice(),
      removedItems: itemsOut,
      remainingCount: res.remainingCount,
      economy: economyCore.buildEconomyView(cfg.economy, nowMs, ecoCfg),
      basement: basementCore.buildBasementView(res.basement, catalog, { nowMs }),
    };
  }

  const saved = persistEconomyAndBasement(cfg.economy, res.basement);
  broadcastEconomyAndPanel({
    ok: true,
    reason: 'pocket_remove_random_items',
    removedIds: res.removedIds.slice(),
    skipCareNotice: true,
  });

  return {
    ok: true,
    removedCount: res.removedCount,
    removedIds: res.removedIds.slice(),
    removedItems: itemsOut,
    remainingCount: res.remainingCount,
    economy: economyCore.buildEconomyView(saved.economy, nowMs, ecoCfg),
    basement: basementCore.buildBasementView(saved.basement, catalog, { nowMs }),
  };
}

function flushConfigOnQuit() {
  if (!latestConfigCache) return;
  try {
    ensureConfigStorage().save(latestConfigCache);
  } catch (error) {
    console.warn('[main] 退出前落盘 config.json 失败:', error);
  }
}

// ======================== 动态生成 16x16 像素托盘 PNG 图标 + 4 皮肤原版托盘图标预缓存 ========================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createTrayIconPngBuffer() {
  const width = 16;
  const height = 16;
  const raw = Buffer.alloc(height * (1 + width * 4));

  const OUTLINE = [0x4a, 0x16, 0x2e, 0xff];
  const BODY = [0xe0, 0x6c, 0x9f, 0xff];
  const HIGHLIGHT = [0xf7, 0xa8, 0xc8, 0xff];
  const EYE = [0x1c, 0x0b, 0x14, 0xff];

  const cx = 7.5;
  const cy = 7.5;

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;

    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      let rgba = null;
      if (dist <= 6.8) {
        if (dist >= 5.5) {
          rgba = OUTLINE;
        } else if ((x === 5 || x === 10) && (y === 7 || y === 8)) {
          rgba = EYE;
        } else if (x >= 4 && x <= 6 && y >= 3 && y <= 4) {
          rgba = HIGHLIGHT;
        } else {
          rgba = BODY;
        }
      }

      if (rgba) {
        const offset = rowStart + 1 + x * 4;
        raw[offset] = rgba[0];
        raw[offset + 1] = rgba[1];
        raw[offset + 2] = rgba[2];
        raw[offset + 3] = rgba[3];
      }
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const iend = Buffer.alloc(0);

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', iend),
  ]);
}

function createFallbackTrayIcon() {
  try {
    const pngBuffer = createTrayIconPngBuffer();
    const img = nativeImage.createFromBuffer(pngBuffer);
    if (!img.isEmpty()) return img;
  } catch (error) {
    console.warn('[main] 动态生成托盘图标失败，将使用空图标兜底:', error);
  }
  return nativeImage.createEmpty();
}

/**
 * 从 .anm2 XML 解析 Idle 第 0 帧的精确裁切矩形（缺省兜底 { x: 0, y: 128, width: 64, height: 64 }）。
 */
function parseIdleFirstFrameCropRect(xmlText) {
  const fallback = { x: 0, y: 128, width: 64, height: 64 };
  if (typeof xmlText !== 'string' || xmlText.length === 0) return fallback;

  const idleAnimMatch = /<Animation\b[^>]*Name="Idle"[^>]*>([\s\S]*?)<\/Animation>/i.exec(xmlText);
  if (!idleAnimMatch) return fallback;
  const layerMatch = /<LayerAnimation\b[^>]*>([\s\S]*?)<\/LayerAnimation>/i.exec(idleAnimMatch[1]);
  if (!layerMatch) return fallback;
  const firstFrameMatch = /<Frame\b([^>]*?)\/?\s*>/i.exec(layerMatch[1]);
  if (!firstFrameMatch) return fallback;

  const attrText = firstFrameMatch[1];
  const readNum = (name, def) => {
    const m = new RegExp(`\\b${name}="([^"]+)"`, 'i').exec(attrText);
    const val = m ? Number(m[1]) : Number.NaN;
    return Number.isFinite(val) ? Math.round(val) : def;
  };

  const width = readNum('Width', fallback.width);
  const height = readNum('Height', fallback.height);
  if (width <= 0 || height <= 0) return fallback;
  return {
    x: Math.max(0, readNum('XCrop', fallback.x)),
    y: Math.max(0, readNum('YCrop', fallback.y)),
    width,
    height,
  };
}

/**
 * 对 BGRA 像素缓冲执行紧裁切（去除四周全透明留白并居中至 1:1 方形画布）与最近邻无损缩放。
 */
function trimAndScaleBgraNearest(bgraBuf, srcWidth, srcHeight, targetSize) {
  if (!Buffer.isBuffer(bgraBuf) || srcWidth <= 0 || srcHeight <= 0 || targetSize <= 0) {
    return null;
  }
  if (bgraBuf.length < srcWidth * srcHeight * 4) return null;

  let minX = srcWidth;
  let minY = srcHeight;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < srcHeight; y += 1) {
    for (let x = 0; x < srcWidth; x += 1) {
      const alpha = bgraBuf[(y * srcWidth + x) * 4 + 3];
      if (alpha > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const squareSide = Math.max(contentW, contentH);
  const offsetX = Math.floor((squareSide - contentW) / 2);
  const offsetY = Math.floor((squareSide - contentH) / 2);

  const squareBuf = Buffer.alloc(squareSide * squareSide * 4);
  for (let y = 0; y < contentH; y += 1) {
    const srcRow = (minY + y) * srcWidth + minX;
    const dstRow = (offsetY + y) * squareSide + offsetX;
    bgraBuf.copy(squareBuf, dstRow * 4, srcRow * 4, (srcRow + contentW) * 4);
  }

  const outBuf = Buffer.alloc(targetSize * targetSize * 4);
  for (let dy = 0; dy < targetSize; dy += 1) {
    const sy = Math.min(squareSide - 1, Math.floor(((dy + 0.5) * squareSide) / targetSize));
    for (let dx = 0; dx < targetSize; dx += 1) {
      const sx = Math.min(squareSide - 1, Math.floor(((dx + 0.5) * squareSide) / targetSize));
      const srcIdx = (sy * squareSide + sx) * 4;
      const dstIdx = (dy * targetSize + dx) * 4;
      outBuf[dstIdx] = squareBuf[srcIdx];
      outBuf[dstIdx + 1] = squareBuf[srcIdx + 1];
      outBuf[dstIdx + 2] = squareBuf[srcIdx + 2];
      outBuf[dstIdx + 3] = squareBuf[srcIdx + 3];
    }
  }

  return outBuf;
}

function buildMultiResIconFromSheet(relSheetPath, cropRect) {
  try {
    const resolvedRaw = assetPaths.resolveRawAssetPath(relSheetPath, getRawAssetResolveOptions());
    const isRawPrefixed = typeof relSheetPath === 'string' && /^(?:\.\/)*assets[\\/]raw(?:[\\/]|$)/i.test(relSheetPath);
    const spritePath = resolvedRaw || (!isRawPrefixed && typeof relSheetPath === 'string' ? path.join(__dirname, relSheetPath) : null);
    if (!spritePath || !fs.existsSync(spritePath)) return null;
    const sheetImg = nativeImage.createFromPath(spritePath);
    if (!sheetImg || sheetImg.isEmpty()) return null;
    const sheetSize = sheetImg.getSize();
    if (
      cropRect.x + cropRect.width > sheetSize.width ||
      cropRect.y + cropRect.height > sheetSize.height
    ) {
      return null;
    }

    const cropped = sheetImg.crop(cropRect);
    const croppedSize = cropped.getSize();
    const bgra = cropped.toBitmap();

    const bgra16 = trimAndScaleBgraNearest(bgra, croppedSize.width, croppedSize.height, 16);
    const bgra32 = trimAndScaleBgraNearest(bgra, croppedSize.width, croppedSize.height, 32);
    if (!bgra16 || !bgra32) return null;

    const png16 = nativeImage.createFromBitmap(bgra16, { width: 16, height: 16 }).toPNG();
    const png32 = nativeImage.createFromBitmap(bgra32, { width: 32, height: 32 }).toPNG();

    const multiResIcon = nativeImage.createEmpty();
    multiResIcon.addRepresentation({
      scaleFactor: 1,
      width: 16,
      height: 16,
      buffer: png16,
    });
    multiResIcon.addRepresentation({
      scaleFactor: 2,
      width: 32,
      height: 32,
      buffer: png32,
    });
    return multiResIcon.isEmpty() ? null : multiResIcon;
  } catch (_error) {
    return null;
  }
}

/**
 * 启动期一次性构建原版糖梅宝宝图标，并按 data/skins.json 预构建全部皮肤托盘图标（运行期零读盘）。
 */
function getBabyPlumAppIconOnce() {
  if (cachedAppIcon) return cachedAppIcon;

  const bundle = loadAssetBundleOnce();
  const cropRect = parseIdleFirstFrameCropRect(bundle && bundle.anm2 ? bundle.anm2.babyplum : null);
  const classicIcon = buildMultiResIconFromSheet('assets/raw/babyplum.png', cropRect);

  if (classicIcon) {
    cachedAppIcon = classicIcon;
    cachedSkinIcons.set('classic', classicIcon);
  } else {
    cachedAppIcon = createFallbackTrayIcon();
    cachedSkinIcons.set('classic', cachedAppIcon);
  }

  return cachedAppIcon;
}

function preloadSkinTrayIconsOnce() {
  const fallbackIcon = getBabyPlumAppIconOnce();
  const skinsCfg = loadSkinsConfigOnce();
  if (!skinsCfg || !Array.isArray(skinsCfg.skins)) return;

  for (let i = 0; i < skinsCfg.skins.length; i += 1) {
    const s = skinsCfg.skins[i];
    if (!s || typeof s.id !== 'string' || cachedSkinIcons.has(s.id)) continue;
    const crop =
      s.preview_crop && typeof s.preview_crop === 'object'
        ? {
            x: Math.max(0, Math.round(Number(s.preview_crop.x) || 0)),
            y: Math.max(0, Math.round(Number(s.preview_crop.y) || 0)),
            width: Math.max(1, Math.round(Number(s.preview_crop.width) || 32)),
            height: Math.max(1, Math.round(Number(s.preview_crop.height) || 32)),
          }
        : { x: 0, y: 0, width: 32, height: 32 };
    const icon = typeof s.sheet_path === 'string' ? buildMultiResIconFromSheet(s.sheet_path, crop) : null;
    cachedSkinIcons.set(s.id, icon || fallbackIcon);
  }
}

function getSkinTrayIcon(skinId) {
  return cachedSkinIcons.get(skinId) || getBabyPlumAppIconOnce();
}

// ======================== Win32 纯只读物理按键状态检测与主窗口 ToolWindow 样式守护（koffi） ========================

function getWin32User32(options = null) {
  const allowRetry = Boolean(options && options.retry);
  if (win32User32 && win32User32 !== null) return win32User32;
  if (win32User32 === null && !allowRetry) return null;
  if (process.platform !== 'win32') {
    win32User32 = null;
    return null;
  }
  try {
    const koffi = require('koffi');
    win32User32 = koffi.load('user32.dll');
  } catch (error) {
    if (win32User32 === undefined) {
      console.warn('[main] 加载 user32.dll 失败，将安全降级:', error);
    }
    win32User32 = null;
  }
  return win32User32;
}

function getWin32Kernel32() {
  if (win32Kernel32 !== undefined) return win32Kernel32;
  if (process.platform !== 'win32') {
    win32Kernel32 = null;
    return null;
  }
  try {
    const koffi = require('koffi');
    win32Kernel32 = koffi.load('kernel32.dll');
  } catch (_error) {
    win32Kernel32 = null;
  }
  return win32Kernel32;
}

function getWin32AsyncKeyState(options = null) {
  if (typeof win32GetAsyncKeyState === 'function') return win32GetAsyncKeyState;
  const allowRetry = Boolean(options && options.retry);
  const nowMs = Date.now();
  if (win32GetAsyncKeyState === null) {
    if (!allowRetry && nowMs - win32AsyncKeyLastFailAt < WIN32_ASYNC_KEY_RETRY_COOLDOWN_MS) {
      return null;
    }
    if (allowRetry && nowMs - win32AsyncKeyLastFailAt < WIN32_ASYNC_KEY_RETRY_COOLDOWN_MS) {
      return null;
    }
  }
  const user32 = getWin32User32({ retry: true });
  if (!user32) {
    win32GetAsyncKeyState = null;
    win32AsyncKeyLastFailAt = nowMs;
    return null;
  }
  try {
    win32GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
  } catch (error) {
    if (win32GetAsyncKeyState === undefined) {
      console.warn('[main] 加载 user32.dll!GetAsyncKeyState 失败，将安全降级:', error);
    }
    win32GetAsyncKeyState = null;
    win32AsyncKeyLastFailAt = nowMs;
  }
  return win32GetAsyncKeyState;
}

function getWin32UipiApi() {
  if (win32UipiApi !== undefined) return win32UipiApi;
  if (process.platform !== 'win32') {
    win32UipiApi = null;
    return null;
  }
  const user32 = getWin32User32();
  const kernel32 = getWin32Kernel32();
  if (!user32 || !kernel32) {
    win32UipiApi = null;
    return null;
  }
  try {
    const getForegroundWindow = user32.func('uintptr_t __stdcall GetForegroundWindow()');
    const getWindowThreadProcessId = user32.func(
      'uint32 __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32 *lpdwProcessId)'
    );
    const openProcess = kernel32.func(
      'uintptr_t __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)'
    );
    const closeHandle = kernel32.func('bool __stdcall CloseHandle(uintptr_t hObject)');
    const getLastError = kernel32.func('uint32 __stdcall GetLastError()');
    win32UipiApi = {
      getForegroundWindow,
      getWindowThreadProcessId,
      openProcess,
      closeHandle,
      getLastError,
    };
  } catch (_error) {
    win32UipiApi = null;
  }
  return win32UipiApi;
}

/**
 * 判断当前前台窗口是否属于更高完整性（如管理员/任务管理器）进程，导致 UIPI 屏蔽 GetAsyncKeyState。
 */
function isForegroundWindowUipiProtected(deps = null) {
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  if (platform !== 'win32') return false;
  const api = deps && 'uipiApi' in deps ? deps.uipiApi : getWin32UipiApi();
  if (!api) return false;
  const selfPid = deps && Number.isSafeInteger(deps.selfPid) ? deps.selfPid : process.pid;

  try {
    const hwnd = api.getForegroundWindow();
    if (!hwnd || hwnd === 0 || hwnd === 0n) return false;
    const pidOut = [0];
    api.getWindowThreadProcessId(hwnd, pidOut);
    const fgPid = Number(pidOut[0]);
    if (!Number.isSafeInteger(fgPid) || fgPid <= 0 || fgPid === selfPid) return false;
    const hProc = api.openProcess(WIN32_PROCESS_QUERY_INFORMATION, false, fgPid);
    if (hProc && hProc !== 0 && hProc !== 0n) {
      try {
        api.closeHandle(hProc);
      } catch (_closeErr) {
        /* ignore */
      }
      return false;
    }
    const lastErr = typeof api.getLastError === 'function' ? Number(api.getLastError()) : WIN32_ERROR_ACCESS_DENIED;
    return lastErr === WIN32_ERROR_ACCESS_DENIED;
  } catch (_error) {
    return false;
  }
}

function getWin32WindowStyleApi() {
  if (win32WindowStyleApi !== undefined) return win32WindowStyleApi;
  const user32 = getWin32User32();
  if (!user32) {
    win32WindowStyleApi = null;
    return null;
  }
  try {
    let getWindowLong;
    let setWindowLong;
    try {
      getWindowLong = user32.func('intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int nIndex)');
      setWindowLong = user32.func(
        'intptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t dwNewLong)'
      );
    } catch (_ptrErr) {
      getWindowLong = user32.func('uint32 __stdcall GetWindowLongW(uintptr_t hWnd, int nIndex)');
      setWindowLong = user32.func(
        'uint32 __stdcall SetWindowLongW(uintptr_t hWnd, int nIndex, uint32 dwNewLong)'
      );
    }
    const setWindowPos = user32.func(
      'bool __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)'
    );
    win32WindowStyleApi = { getWindowLong, setWindowLong, setWindowPos };
  } catch (error) {
    console.warn('[main] 加载 user32.dll 窗口样式 API 失败，将安全降级:', error);
    win32WindowStyleApi = null;
  }
  return win32WindowStyleApi;
}

function readNativeWindowHandle(win) {
  if (!win || typeof win.getNativeWindowHandle !== 'function') return null;
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return null;
  const handleBuf = win.getNativeWindowHandle();
  if (!Buffer.isBuffer(handleBuf) || handleBuf.length < 4) return null;
  const hwnd = handleBuf.length >= 8 ? handleBuf.readBigUInt64LE(0) : handleBuf.readUInt32LE(0);
  if (hwnd === 0 || hwnd === 0n) return null;
  return hwnd;
}

/**
 * 仅 Windows 生效：确保主宠物窗口始终带有 WS_EX_TOOLWINDOW 且不含 WS_EX_APPWINDOW，
 * 避免全屏尺寸主窗口在进入捕获态清除 WS_EX_TRANSPARENT/WS_EX_LAYERED 时触发底层浏览器遮挡暂停。
 * 严格保留 WS_EX_LAYERED / WS_EX_TRANSPARENT / WS_EX_NOACTIVATE / WS_EX_TOPMOST 等其余标志位；
 * 标志位已正确时零 SetWindowPos 开销直接返回。
 */
function ensureMainWindowToolWindowStyle(win, deps = null) {
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  if (platform !== 'win32') return false;

  const hwnd = readNativeWindowHandle(win);
  if (hwnd === null) return false;

  const api = deps && deps.win32Api ? deps.win32Api : getWin32WindowStyleApi();
  if (!api) return false;

  try {
    const rawExStyle = api.getWindowLong(hwnd, WIN32_GWL_EXSTYLE);
    const exStyle = Number(BigInt.asUintN(32, BigInt(rawExStyle)));
    if (
      (exStyle & WIN32_WS_EX_TOOLWINDOW) !== 0 &&
      (exStyle & WIN32_WS_EX_APPWINDOW) === 0
    ) {
      return false;
    }

    const nextExStyle = ((exStyle | WIN32_WS_EX_TOOLWINDOW) & ~WIN32_WS_EX_APPWINDOW) >>> 0;
    api.setWindowLong(hwnd, WIN32_GWL_EXSTYLE, nextExStyle);
    api.setWindowPos(hwnd, 0, 0, 0, 0, 0, WIN32_SWP_FRAMECHANGED_FLAGS);
    return true;
  } catch (error) {
    console.warn('[main] 设置主窗口 WS_EX_TOOLWINDOW 样式失败，将安全降级:', error);
    return false;
  }
}

function readWin32KeyState(vKey) {
  const fn = getWin32AsyncKeyState();
  if (!fn) return 0;
  try {
    return fn(vKey) & 0xffff;
  } catch (_error) {
    return 0;
  }
}

function isWin32KeyDown(vKey) {
  return (readWin32KeyState(vKey) & 0x8000) !== 0;
}

function isPointInsideParchmentPet(relX, relY) {
  if (!parchmentPetTarget) return false;
  const { x, y, hitRadius } = parchmentPetTarget;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(hitRadius) || hitRadius <= 0) {
    return false;
  }
  return Math.hypot(relX - x, relY - y) <= hitRadius + PARCHMENT_HIT_TOLERANCE_PX;
}

function stopParchmentOutsideClickMonitor() {
  if (parchmentPollTimer !== null) {
    clearInterval(parchmentPollTimer);
    parchmentPollTimer = null;
  }
  parchmentKeyApiReady = false;
  parchmentPrevLeftDown = false;
  parchmentPrevRightDown = false;
  parchmentPrevEscDown = false;
}

function notifyParchmentClose(reason, deps = null) {
  if (deps && typeof deps === 'object') {
    if (typeof deps.onCloseState === 'function') deps.onCloseState();
    if (typeof deps.stopMonitor === 'function') deps.stopMonitor();
    if (typeof deps.resetThroughPoll === 'function') deps.resetThroughPoll({ forceNextSync: true });
    if (typeof deps.sendClose === 'function') {
      deps.sendClose({ reason, timestamp: Date.now() });
    }
    if (typeof deps.pollThroughNow === 'function') deps.pollThroughNow();
    return;
  }

  isParchmentVisible = false;
  stopParchmentOutsideClickMonitor();
  resetThroughPollState({ forceNextSync: true });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.PARCHMENT_CLOSE, {
      reason,
      timestamp: Date.now(),
    });
  }
  pollThroughCursorNow();
}

function runParchmentMonitorTick(monitorState, deps) {
  if (!monitorState || !deps) return 'stopped';
  if (!deps.isActive()) {
    if (typeof deps.stop === 'function') deps.stop();
    return 'stopped';
  }

  // 路径 5 根治：若首次获取 Win32 按键接口失败，周期轮询中持续允许重试，拿到接口后先采样清 0x0001 历史位
  if (!monitorState.keyApiReady) {
    const keyApi = typeof deps.getKeyApi === 'function' ? deps.getKeyApi({ retry: true }) : null;
    if (!keyApi) {
      return 'retry-pending';
    }
    monitorState.keyApiReady = true;
    monitorState.prevLeftDown = (deps.readKeyState(VK_LBUTTON) & 0x8000) !== 0;
    monitorState.prevRightDown = (deps.readKeyState(VK_RBUTTON) & 0x8000) !== 0;
    monitorState.prevEscDown = (deps.readKeyState(VK_ESCAPE) & 0x8000) !== 0;
    return 'initialized';
  }

  const leftState = deps.readKeyState(VK_LBUTTON);
  const rightState = deps.readKeyState(VK_RBUTTON);
  const escState = deps.readKeyState(VK_ESCAPE);

  const leftDown = (leftState & 0x8000) !== 0;
  const rightDown = (rightState & 0x8000) !== 0;
  const escDown = (escState & 0x8000) !== 0;

  // 同时捕获当前按下边沿（0x8000）与轮询间隔内的极短轻点（0x0001）
  const leftPressedEdge =
    (!monitorState.prevLeftDown && leftDown) || (!monitorState.prevLeftDown && (leftState & 0x0001) !== 0);
  const rightPressedEdge =
    (!monitorState.prevRightDown && rightDown) || (!monitorState.prevRightDown && (rightState & 0x0001) !== 0);
  const escPressedEdge =
    (!monitorState.prevEscDown && escDown) || (!monitorState.prevEscDown && (escState & 0x0001) !== 0);

  monitorState.prevLeftDown = leftDown;
  monitorState.prevRightDown = rightDown;
  monitorState.prevEscDown = escDown;

  if (escPressedEdge) {
    deps.notifyClose('escape');
    return 'closed-escape';
  }

  if (leftPressedEdge || rightPressedEdge) {
    // 若本次物理按下已由主画布接管（例如拖拽、单击大坐、双击或长按桌宠），严禁误判为外部点击关闭羊皮纸
    if (deps.isPetPressActive()) {
      return 'ignored-pet-press';
    }
    try {
      const point = deps.getRelativeCursor();
      if (point && !deps.isPointInsidePet(point.x, point.y)) {
        deps.notifyClose('outside-click');
        return 'closed-outside';
      }
    } catch (_error) {
      /* 单次坐标采样失败时忽略，下轮继续 */
    }
  }
  return 'idle';
}

function startParchmentOutsideClickMonitor() {
  if (parchmentPollTimer !== null) return;
  if (!isParchmentVisible || isQuitting || !mainWindow || mainWindow.isDestroyed()) return;

  parchmentKeyApiReady = Boolean(getWin32AsyncKeyState({ retry: true }));
  if (parchmentKeyApiReady) {
    // 采样一次以清掉展开前遗留的 0x0001 历史按压位，并记录当前按键态防止误触发
    parchmentPrevLeftDown = (readWin32KeyState(VK_LBUTTON) & 0x8000) !== 0;
    parchmentPrevRightDown = (readWin32KeyState(VK_RBUTTON) & 0x8000) !== 0;
    parchmentPrevEscDown = (readWin32KeyState(VK_ESCAPE) & 0x8000) !== 0;
  } else {
    parchmentPrevLeftDown = false;
    parchmentPrevRightDown = false;
    parchmentPrevEscDown = false;
  }

  parchmentPollTimer = setInterval(() => {
    const monitorState = {
      keyApiReady: parchmentKeyApiReady,
      prevLeftDown: parchmentPrevLeftDown,
      prevRightDown: parchmentPrevRightDown,
      prevEscDown: parchmentPrevEscDown,
    };
    runParchmentMonitorTick(monitorState, {
      isActive: () => Boolean(isParchmentVisible && !isQuitting && mainWindow && !mainWindow.isDestroyed()),
      stop: stopParchmentOutsideClickMonitor,
      getKeyApi: (opts) => getWin32AsyncKeyState(opts),
      readKeyState: readWin32KeyState,
      isPetPressActive: () => Boolean(isDraggingActive || Date.now() - lastPetPressAt < PARCHMENT_POLL_INTERVAL_MS * 2),
      getRelativeCursor: () => {
        const cursor = screen.getCursorScreenPoint();
        const bounds = mainWindow.getBounds();
        return { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
      },
      isPointInsidePet: isPointInsideParchmentPet,
      notifyClose: notifyParchmentClose,
    });
    if (parchmentPollTimer !== null) {
      parchmentKeyApiReady = monitorState.keyApiReady;
      parchmentPrevLeftDown = monitorState.prevLeftDown;
      parchmentPrevRightDown = monitorState.prevRightDown;
      parchmentPrevEscDown = monitorState.prevEscDown;
    }
  }, PARCHMENT_POLL_INTERVAL_MS);
}

// ======================== 穿透状态与防锁死看门狗（P0-P3 横向根治） ========================

function clearPanelBlurRecheckTimer() {
  if (panelBlurRecheckTimer !== null) {
    clearTimeout(panelBlurRecheckTimer);
    panelBlurRecheckTimer = null;
  }
}

function isPanelOrDevToolsFocused(win) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  if (typeof win.isFocused === 'function' && win.isFocused()) return true;
  const wc = win.webContents;
  if (wc && typeof wc.isDevToolsFocused === 'function' && wc.isDevToolsFocused()) return true;
  return false;
}

/**
 * 路径 1 根治：panelWindow.on('blur') 处于 220ms 守卫期内时，严禁静默丢弃失焦事件；
 * 改为按剩余时间 setTimeout(PANEL_BLUR_GUARD_MS - elapsed) 复查，到期仍可见且未聚焦（含 DevTools 未聚焦）立即隐藏。
 */
function handlePanelBlurEvent(deps = null) {
  const quitting = deps && 'isQuitting' in deps ? Boolean(deps.isQuitting) : isQuitting;
  const open = deps && 'isPanelOpen' in deps ? Boolean(deps.isPanelOpen) : isPanelOpen;
  if (quitting || !open) return 'ignored';

  const getWin = deps && typeof deps.getPanelWindow === 'function' ? deps.getPanelWindow : () => panelWindow;
  const isStillOpen = deps && typeof deps.getIsPanelOpen === 'function' ? deps.getIsPanelOpen : () => isPanelOpen;
  const isStillQuitting = deps && typeof deps.getIsQuitting === 'function' ? deps.getIsQuitting : () => isQuitting;
  const shownAt = deps && Number.isFinite(deps.panelShownAt) ? deps.panelShownAt : panelShownAt;
  const nowFn = deps && typeof deps.now === 'function' ? deps.now : () => Date.now();
  const hideFn = deps && typeof deps.hidePanel === 'function' ? deps.hidePanel : hidePanelWindow;
  const scheduleFn =
    deps && typeof deps.schedule === 'function'
      ? deps.schedule
      : (delayMs, cb) => {
          clearPanelBlurRecheckTimer();
          panelBlurRecheckTimer = setTimeout(() => {
            panelBlurRecheckTimer = null;
            cb();
          }, delayMs);
        };

  const elapsed = nowFn() - shownAt;
  if (elapsed < PANEL_BLUR_GUARD_MS) {
    const remaining = Math.max(1, Math.ceil(PANEL_BLUR_GUARD_MS - elapsed));
    scheduleFn(remaining, () => {
      if (isStillQuitting() || !isStillOpen()) return;
      const curWin = getWin();
      if (!curWin || (typeof curWin.isDestroyed === 'function' && curWin.isDestroyed())) {
        hideFn('panel-blur');
        return;
      }
      const visible = typeof curWin.isVisible !== 'function' || curWin.isVisible();
      if (visible && !isPanelOrDevToolsFocused(curWin)) {
        hideFn('panel-blur');
      }
    });
    return 'scheduled';
  }

  const win = getWin();
  if (!isPanelOrDevToolsFocused(win)) {
    hideFn('panel-blur');
    return 'hidden';
  }
  return 'focused';
}

/**
 * 面板可见性对账：
 *   1. 若 isPanelOpen 为 true 但面板窗口已不存在/已销毁/实际不可见，立即自动复位防永锁；
 *   2. 守卫期（PANEL_BLUR_GUARD_MS）之后，若面板可见但未聚焦且 DevTools 未聚焦，兜底执行 hidePanelWindow('panel-reconcile')。
 */
function reconcilePanelOpenState(stateOverride = null) {
  if (stateOverride && typeof stateOverride === 'object') {
    if (!stateOverride.isPanelOpen) return false;
    const win = stateOverride.panelWindow;
    const isMinimized = Boolean(
      win &&
        (typeof win.isDestroyed !== 'function' || !win.isDestroyed()) &&
        typeof win.isMinimized === 'function' &&
        win.isMinimized()
    );
    const aliveAndVisible = Boolean(
      win &&
        (typeof win.isDestroyed !== 'function' || !win.isDestroyed()) &&
        (typeof win.isVisible !== 'function' || win.isVisible()) &&
        !isMinimized
    );
    if (!aliveAndVisible) {
      if (isMinimized) {
        if (typeof stateOverride.hidePanel === 'function') {
          stateOverride.hidePanel('panel-minimized');
        } else if (win && typeof win.hide === 'function') {
          try {
            win.hide();
          } catch (_error) {
            /* 忽略 */
          }
        }
      }
      stateOverride.isPanelOpen = false;
      return true;
    }
    const nowMs = Number.isFinite(stateOverride.nowMs) ? stateOverride.nowMs : Date.now();
    const shownAt = Number.isFinite(stateOverride.panelShownAt) ? stateOverride.panelShownAt : 0;
    if (
      typeof win.isFocused === 'function' &&
      nowMs - shownAt >= PANEL_BLUR_GUARD_MS &&
      !isPanelOrDevToolsFocused(win)
    ) {
      if (typeof stateOverride.hidePanel === 'function') {
        stateOverride.hidePanel('panel-reconcile');
      }
      stateOverride.isPanelOpen = false;
      return true;
    }
    return false;
  }

  if (!isPanelOpen) return false;
  const isMinimized = Boolean(
    panelWindow &&
      !panelWindow.isDestroyed() &&
      typeof panelWindow.isMinimized === 'function' &&
      panelWindow.isMinimized()
  );
  const aliveAndVisible = Boolean(
    panelWindow &&
      !panelWindow.isDestroyed() &&
      panelWindow.isVisible() &&
      !isMinimized
  );
  if (!aliveAndVisible) {
    clearPanelBlurRecheckTimer();
    if (isMinimized) {
      hidePanelWindow('panel-minimized');
    } else {
      isPanelOpen = false;
    }
    return true;
  }
  if (
    Date.now() - panelShownAt >= PANEL_BLUR_GUARD_MS &&
    !isPanelOrDevToolsFocused(panelWindow)
  ) {
    hidePanelWindow('panel-reconcile');
    return true;
  }
  return false;
}

function estimateCaptureHotZones() {
  const zones = [];
  const scale =
    latestPanelState && Number.isFinite(latestPanelState.scale)
      ? latestPanelState.scale
      : latestConfigCache && Number.isFinite(latestConfigCache.scale)
      ? latestConfigCache.scale
      : 2;
  const petRadius = 18 * scale + 36;

  if (
    latestPanelState &&
    latestPanelState.anchor &&
    Number.isFinite(latestPanelState.anchor.x) &&
    Number.isFinite(latestPanelState.anchor.y)
  ) {
    zones.push({
      x: latestPanelState.anchor.x,
      y: latestPanelState.anchor.y,
      radius: petRadius,
    });
  }
  if (
    parchmentPetTarget &&
    Number.isFinite(parchmentPetTarget.x) &&
    Number.isFinite(parchmentPetTarget.y)
  ) {
    zones.push({
      x: parchmentPetTarget.x,
      y: parchmentPetTarget.y,
      radius: Math.max(petRadius, (parchmentPetTarget.hitRadius || 44) + 28),
    });
  }
  if (latestPanelState && latestPanelState.fluteVisible) {
    const work = getRelativeWorkArea();
    zones.push({
      x: work.x + work.width - 48,
      y: work.y + work.height - 48,
      radius: 72,
    });
  }
  if (captureEntryRelPos && Number.isFinite(captureEntryRelPos.x) && Number.isFinite(captureEntryRelPos.y)) {
    zones.push({
      x: captureEntryRelPos.x,
      y: captureEntryRelPos.y,
      radius: 52,
    });
  }
  return zones;
}

function isPointInsideAnyHotZone(relX, relY, zones) {
  if (!Array.isArray(zones) || zones.length === 0) return false;
  for (let i = 0; i < zones.length; i += 1) {
    const z = zones[i];
    if (z && Number.isFinite(z.x) && Number.isFinite(z.y) && Number.isFinite(z.radius)) {
      if (Math.hypot(relX - z.x, relY - z.y) <= z.radius) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 计算向渲染层下发 WATCHDOG_CURSOR 时的物理按键态：
 *   - 无 GetAsyncKeyState 时为 null；
 *   - 拖拽/按压期间若从未观测到 Win32 物理按键按下边沿（UIPI 致盲场景），必须为 null（严禁报 false），
 *     彻底杜绝 createWatchdogCursorHandler 在 220ms 误清按压/拖拽锁。
 */
function resolveWatchdogPhysicalButtonsDown(ctx) {
  if (!ctx || !ctx.hasAsyncKeyState) return null;
  if (ctx.uipiBlinded) return null;
  if (ctx.isDraggingActive && !ctx.sawPhysicalButtonDownInPress) return null;
  return Boolean(ctx.anyPhysicalButtonDown);
}

/**
 * 纯决策辅助函数（便于单元测试覆盖 UIPI 致盲下降沿门禁、koffi 缺失脱困与非拖拽 CAPTURE 500ms 失联脱困）。
 */
function evaluateCaptureWatchdogTick(ctx) {
  const nowMs = Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
  const uipiBlinded = Boolean(ctx.uipiBlinded);
  const canTrustKeyState = Boolean(ctx.hasAsyncKeyState && !uipiBlinded);
  const prevSawDown = Boolean(ctx.sawPhysicalButtonDownInPress);
  const nextSawDown = Boolean(
    ctx.isDraggingActive && (prevSawDown || (canTrustKeyState && ctx.anyPhysicalButtonDown))
  );
  const reportedPhysicalButtonsDown = resolveWatchdogPhysicalButtonsDown({
    hasAsyncKeyState: Boolean(ctx.hasAsyncKeyState),
    uipiBlinded,
    isDraggingActive: Boolean(ctx.isDraggingActive),
    sawPhysicalButtonDownInPress: nextSawDown,
    anyPhysicalButtonDown: Boolean(ctx.anyPhysicalButtonDown),
  });

  if (ctx.isDraggingActive) {
    // 下降沿门禁：仅当 GetAsyncKeyState 可用、非 UIPI 致盲且本次按压中确实观测到过按下边沿，才允许按 2 拍（200ms）判定物理松手
    if (canTrustKeyState && nextSawDown) {
      if (ctx.anyPhysicalButtonDown) {
        return {
          action: 'keep-drag',
          nextButtonUpTicks: 0,
          nextOutsideSince: 0,
          nextSawPhysicalButtonDownInPress: true,
          reportedPhysicalButtonsDown,
        };
      }
      const nextTicks = (ctx.watchdogButtonUpTicks || 0) + 1;
      if (nextTicks >= WATCHDOG_BUTTON_UP_TICKS) {
        return {
          action: 'force-through',
          reason: 'watchdog-button-released',
          nextButtonUpTicks: 0,
          nextOutsideSince: 0,
          nextSawPhysicalButtonDownInPress: false,
          reportedPhysicalButtonsDown,
        };
      }
      return {
        action: 'keep-drag',
        nextButtonUpTicks: nextTicks,
        nextOutsideSince: 0,
        nextSawPhysicalButtonDownInPress: true,
        reportedPhysicalButtonsDown,
      };
    }

    // koffi 不可用或本次按压起就被 UIPI 致盲（GetAsyncKeyState 恒返回 0）：
    // 走无 koffi 的安全超时兜底（依赖渲染层活跃拖拽心跳续期 lastPetPressAt），绝不 200ms 误杀拖拽或 500ms 长按
    const dragElapsed = nowMs - (Number.isFinite(ctx.lastPetPressAt) ? ctx.lastPetPressAt : nowMs);
    if (dragElapsed >= DRAG_FALLBACK_TIMEOUT_MS) {
      return {
        action: 'force-through',
        reason: 'watchdog-drag-timeout',
        nextButtonUpTicks: 0,
        nextOutsideSince: 0,
        nextSawPhysicalButtonDownInPress: false,
        reportedPhysicalButtonsDown: null,
      };
    }
    return {
      action: 'keep-drag',
      nextButtonUpTicks: 0,
      nextOutsideSince: 0,
      nextSawPhysicalButtonDownInPress: false,
      reportedPhysicalButtonsDown: null,
    };
  }

  if (ctx.outsideWindow) {
    return {
      action: 'force-through',
      reason: 'cursor-outside',
      nextButtonUpTicks: 0,
      nextOutsideSince: 0,
      nextSawPhysicalButtonDownInPress: false,
      reportedPhysicalButtonsDown,
    };
  }

  const insideKnownHotZone = isPointInsideAnyHotZone(ctx.relX, ctx.relY, ctx.hotZones);
  const rendererSilence = nowMs - (Number.isFinite(ctx.lastCaptureRendererIpcAt) ? ctx.lastCaptureRendererIpcAt : 0);
  if (insideKnownHotZone) {
    const shouldResync = Boolean(
      ctx.hasAsyncKeyState &&
        !ctx.anyPhysicalButtonDown &&
        rendererSilence >= CAPTURE_IDLE_RESYNC_MS
    );
    return {
      action: 'forward-cursor',
      resync: shouldResync,
      nextButtonUpTicks: 0,
      nextOutsideSince: 0,
      nextSawPhysicalButtonDownInPress: false,
      reportedPhysicalButtonsDown,
    };
  }

  const outsideSince = ctx.captureOutsideSince > 0 ? ctx.captureOutsideSince : nowMs;
  const outsideElapsed = nowMs - outsideSince;
  if (outsideElapsed >= CAPTURE_STALE_OUTSIDE_MS && rendererSilence >= CAPTURE_STALE_OUTSIDE_MS) {
    return {
      action: 'force-through',
      reason: 'watchdog-capture-stale',
      nextButtonUpTicks: 0,
      nextOutsideSince: 0,
      nextSawPhysicalButtonDownInPress: false,
      reportedPhysicalButtonsDown,
    };
  }

  return {
    action: 'forward-cursor',
    resync: false,
    nextButtonUpTicks: 0,
    nextOutsideSince: outsideSince,
    nextSawPhysicalButtonDownInPress: false,
    reportedPhysicalButtonsDown,
  };
}

function resetThroughPollState(options = {}) {
  throughPollState.lastX = Number.NaN;
  throughPollState.lastY = Number.NaN;
  throughPollState.wasOutsideWindow = false;
  throughPollState.lastButtonsDown = false;
  throughPollState.forceNextSync = Boolean(options && options.forceNextSync);
}

function stopThroughCursorPoll() {
  if (throughPollTimer !== null) {
    clearInterval(throughPollTimer);
    throughPollTimer = null;
  }
  resetThroughPollState();
}

/**
 * THROUGH 态单次光标轮询步骤（纯依赖注入，便于单元测试）：
 *   - 严格在 sendCursor(...) 成功之后才更新 lastX/lastY 与 forceNextSync，防止单次异常导致同坐标永久静音；
 *   - 检测光标从主窗外回到主窗内、物理按键释放边沿或显式 forceNextSync（解决单全屏窗 reenteredWindow 恒为 false 死分支），
 *     附带 mainIgnoreMouse / physicalButtonsDown / resync 信号通知渲染层安全对账，
 *     按需幂等复核 WS_EX_TOOLWINDOW，不抢焦、不高频重设 setAlwaysOnTop。
 */
function runThroughCursorPollTick(state, deps) {
  if (!state || !deps) return { sent: false, reason: 'invalid-args' };
  const cursor = typeof deps.getCursorScreenPoint === 'function' ? deps.getCursorScreenPoint() : null;
  if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
    return { sent: false, reason: 'invalid-cursor' };
  }

  const bounds = typeof deps.getBounds === 'function' ? deps.getBounds() : null;
  if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
    return { sent: false, reason: 'invalid-bounds' };
  }

  const width = Number.isFinite(bounds.width) ? bounds.width : 0;
  const height = Number.isFinite(bounds.height) ? bounds.height : 0;
  const inBounds =
    width > 0 &&
    height > 0 &&
    cursor.x >= bounds.x &&
    cursor.x < bounds.x + width &&
    cursor.y >= bounds.y &&
    cursor.y < bounds.y + height;

  const rawButtons = typeof deps.readPhysicalButtonsDown === 'function' ? deps.readPhysicalButtonsDown() : null;
  const physicalButtonsDown = typeof rawButtons === 'boolean' ? rawButtons : null;
  const buttonReleasedEdge = Boolean(state.lastButtonsDown && physicalButtonsDown === false);
  const reenteredWindow = Boolean(state.wasOutsideWindow && inBounds);
  const forcedResync = Boolean(state.forceNextSync);
  const cursorMoved = cursor.x !== state.lastX || cursor.y !== state.lastY;

  if (!inBounds) {
    state.wasOutsideWindow = true;
    if (physicalButtonsDown !== null) {
      state.lastButtonsDown = physicalButtonsDown;
    }
    return { sent: false, reason: 'outside-window' };
  }

  const shouldResync = reenteredWindow || buttonReleasedEdge || forcedResync;
  if (!cursorMoved && !shouldResync) {
    if (physicalButtonsDown !== null) {
      state.lastButtonsDown = physicalButtonsDown;
    }
    return { sent: false, reason: 'deduped' };
  }

  if (shouldResync && typeof deps.ensureToolWindow === 'function') {
    deps.ensureToolWindow();
  }

  deps.sendCursor({
    x: cursor.x - bounds.x,
    y: cursor.y - bounds.y,
    mainIgnoreMouse: true,
    physicalButtonsDown,
    resync: shouldResync,
  });

  // 严格在 webContents.send 成功后再写入去重坐标并清除 forceNextSync，避免单次异常导致同坐标永久静音
  state.lastX = cursor.x;
  state.lastY = cursor.y;
  state.wasOutsideWindow = false;
  state.forceNextSync = false;
  if (physicalButtonsDown !== null) {
    state.lastButtonsDown = physicalButtonsDown;
  }

  return {
    sent: true,
    resync: shouldResync,
    reenteredWindow,
    buttonReleasedEdge,
    forcedResync,
  };
}

function pollThroughCursorNow() {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return false;
  reconcilePanelOpenState();
  if (!currentIgnoreMouse || isContextMenuOpen || isPanelOpen) return false;
  try {
    const hasAsyncKeyState = Boolean(getWin32AsyncKeyState());
    const uipiBlinded = hasAsyncKeyState ? isForegroundWindowUipiProtected() : false;
    const res = runThroughCursorPollTick(throughPollState, {
      getCursorScreenPoint: () => screen.getCursorScreenPoint(),
      getBounds: () => mainWindow.getBounds(),
      readPhysicalButtonsDown: () =>
        resolveWatchdogPhysicalButtonsDown({
          hasAsyncKeyState,
          uipiBlinded,
          isDraggingActive,
          sawPhysicalButtonDownInPress,
          anyPhysicalButtonDown:
            hasAsyncKeyState && !uipiBlinded
              ? isWin32KeyDown(VK_LBUTTON) || isWin32KeyDown(VK_RBUTTON)
              : false,
        }),
      ensureToolWindow: () => ensureMainWindowToolWindowStyle(mainWindow),
      sendCursor: (payload) => {
        mainWindow.webContents.send(CHANNELS.WATCHDOG_CURSOR, payload);
      },
    });
    return Boolean(res && res.sent);
  } catch (_error) {
    /* 单次采样或发送失败静默跳过，下轮按未落盘坐标自动重试 */
    return false;
  }
}

/**
 * 根治 P0：THROUGH 态轻量级光标轮询（90ms）。
 * 光标未移动且无状态重同步需求时零 IPC 开销直接返回；仅坐标变化或 UIPI/失焦/收起恢复边沿推送相对逻辑坐标，
 * 即使 Windows { forward: true } 在 Win+D/锁屏/划过管理员窗口后断流也能 <=100ms 可靠唤醒 CAPTURE。
 */
function startThroughCursorPoll() {
  if (throughPollTimer !== null) return;
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;

  throughPollTimer = setInterval(() => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) {
      stopThroughCursorPoll();
      return;
    }
    pollThroughCursorNow();
  }, THROUGH_POLL_INTERVAL_MS);
}

function stopCaptureWatchdog() {
  if (watchdogTimer !== null) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  watchdogButtonUpTicks = 0;
  captureOutsideSince = 0;
  if (!isDraggingActive) {
    sawPhysicalButtonDownInPress = false;
  }
}

function startCaptureWatchdog() {
  if (watchdogTimer !== null) return;

  watchdogTimer = setInterval(() => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) {
      stopCaptureWatchdog();
      return;
    }
    reconcilePanelOpenState();
    if (currentIgnoreMouse) {
      stopCaptureWatchdog();
      return;
    }
    if (isContextMenuOpen || isPanelOpen) return;

    try {
      const hasAsyncKeyState = Boolean(getWin32AsyncKeyState());
      const uipiBlinded = hasAsyncKeyState ? isForegroundWindowUipiProtected() : false;
      const anyPhysicalButtonDown =
        hasAsyncKeyState && !uipiBlinded
          ? isWin32KeyDown(VK_LBUTTON) || isWin32KeyDown(VK_RBUTTON)
          : false;
      if (isDraggingActive && hasAsyncKeyState && !uipiBlinded && anyPhysicalButtonDown) {
        sawPhysicalButtonDownInPress = true;
      }

      let outsideWindow = false;
      let relX = Number.NaN;
      let relY = Number.NaN;
      if (!isDraggingActive) {
        const cursor = screen.getCursorScreenPoint();
        const bounds = mainWindow.getBounds();
        outsideWindow =
          cursor.x < bounds.x ||
          cursor.x >= bounds.x + bounds.width ||
          cursor.y < bounds.y ||
          cursor.y >= bounds.y + bounds.height;
        relX = cursor.x - bounds.x;
        relY = cursor.y - bounds.y;
      }

      const decision = evaluateCaptureWatchdogTick({
        nowMs: Date.now(),
        isDraggingActive,
        hasAsyncKeyState,
        uipiBlinded,
        anyPhysicalButtonDown,
        sawPhysicalButtonDownInPress,
        watchdogButtonUpTicks,
        lastPetPressAt,
        outsideWindow,
        relX,
        relY,
        hotZones: isDraggingActive ? [] : estimateCaptureHotZones(),
        captureOutsideSince,
        lastCaptureRendererIpcAt,
      });

      watchdogButtonUpTicks = decision.nextButtonUpTicks;
      captureOutsideSince = decision.nextOutsideSince;
      sawPhysicalButtonDownInPress = Boolean(decision.nextSawPhysicalButtonDownInPress);

      if (decision.action === 'force-through') {
        applyIgnoreMouseEvents(true, true, {
          forceNative: true,
          dragging: false,
          notifyRendererReason: decision.reason,
          forcePollResync: true,
        });
        return;
      }

      if (decision.action === 'forward-cursor') {
        mainWindow.webContents.send(CHANNELS.WATCHDOG_CURSOR, {
          x: relX,
          y: relY,
          mainIgnoreMouse: false,
          physicalButtonsDown: decision.reportedPhysicalButtonsDown,
          resync: Boolean(decision.resync),
        });
      }
    } catch (_error) {
      applyIgnoreMouseEvents(true, true, {
        forceNative: true,
        dragging: false,
        notifyRendererReason: 'watchdog-error',
        forcePollResync: true,
      });
    }
  }, WATCHDOG_INTERVAL_MS);
}

function applyIgnoreMouseEvents(ignore, forward = true, meta = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const nextIgnore = Boolean(ignore);
  const nextForward = Boolean(forward);
  const {
    forceNative = false,
    notifyRendererReason = '',
    dragging = false,
    heartbeat = false,
    forcePollResync = false,
  } = meta;

  const wasDragging = isDraggingActive;
  isDraggingActive = nextIgnore ? false : Boolean(dragging);
  if (isDraggingActive) {
    if (!wasDragging) {
      sawPhysicalButtonDownInPress = false;
      lastPetPressAt = Date.now();
    } else if (heartbeat) {
      lastPetPressAt = Date.now();
    }
  } else {
    watchdogButtonUpTicks = 0;
    sawPhysicalButtonDownInPress = false;
  }

  if (nextIgnore) {
    captureEntryRelPos = null;
    captureOutsideSince = 0;
    resetThroughPollState({ forceNextSync: Boolean(forcePollResync) });
  } else {
    lastCaptureRendererIpcAt = Date.now();
    captureOutsideSince = 0;
    if (currentIgnoreMouse || !captureEntryRelPos) {
      try {
        const cursor = screen.getCursorScreenPoint();
        const bounds = mainWindow.getBounds();
        captureEntryRelPos = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
      } catch (_error) {
        captureEntryRelPos = null;
      }
    }
  }

  // 严格按实际原生状态变化去重，避免高频或冗余 setIgnoreMouseEvents 调用引发 Win32/DWM 抖动
  const nativeChanged =
    forceNative ||
    nextIgnore !== currentIgnoreMouse ||
    (nextIgnore && nextForward !== currentIgnoreForward);

  if (nativeChanged) {
    currentIgnoreMouse = nextIgnore;
    currentIgnoreForward = nextForward;
    if (nextIgnore) {
      mainWindow.setIgnoreMouseEvents(true, { forward: nextForward });
      ensureMainWindowToolWindowStyle(mainWindow);
      stopCaptureWatchdog();
      startThroughCursorPoll();
    } else {
      mainWindow.setIgnoreMouseEvents(false);
      ensureMainWindowToolWindowStyle(mainWindow);
      startCaptureWatchdog();
    }
  } else if (nextIgnore) {
    stopCaptureWatchdog();
    startThroughCursorPoll();
  } else {
    startCaptureWatchdog();
  }

  if (notifyRendererReason && nextIgnore && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.FORCE_THROUGH, { reason: notifyRendererReason });
  }
}

/**
 * 按需维护主窗顶层 Z 序：仅在主窗存活且已丢失 alwaysOnTop 状态时才补设并复核 WS_EX_TOOLWINDOW，
 * 正常已是 topmost 时直接跳过，避免无谓 DWM 重排导致视频窗口黑屏或闪烁。
 */
function reassertMainWindowTopmostIfNeeded(winOverride = null, deps = null) {
  const win = winOverride !== null && winOverride !== undefined ? winOverride : mainWindow;
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return false;
  }
  if (typeof win.isAlwaysOnTop === 'function' && win.isAlwaysOnTop()) {
    return false;
  }
  const ensureToolStyle =
    deps && typeof deps.ensureToolWindowStyle === 'function'
      ? deps.ensureToolWindowStyle
      : ensureMainWindowToolWindowStyle;
  try {
    if (typeof win.setAlwaysOnTop === 'function') {
      win.setAlwaysOnTop(true, 'screen-saver');
    }
    ensureToolStyle(win);
    return true;
  } catch (_error) {
    return false;
  }
}

function shouldReloadAfterRendererGone(timestamps, nowMs = Date.now()) {
  const cutoff = nowMs - RENDERER_RECOVERY_WINDOW_MS;
  const recent = Array.isArray(timestamps)
    ? timestamps.filter((ts) => Number.isFinite(ts) && ts > cutoff)
    : [];
  if (recent.length >= RENDERER_RECOVERY_MAX_RELOADS) {
    return { allowed: false, nextTimestamps: recent };
  }
  recent.push(nowMs);
  return { allowed: true, nextTimestamps: recent };
}

function handleSystemBeforeSleepOrLock(reason = 'system-suspend') {
  if (isQuitting) return;
  isContextMenuOpen = false;
  if (isPanelOpen || (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible())) {
    hidePanelWindow(reason);
  } else {
    reconcilePanelOpenState();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: reason,
      forcePollResync: true,
    });
  }
}

function handlePowerSuspend() {
  pauseOnlineCareDecayForSleepOrLock(Date.now());
  handleSystemBeforeSleepOrLock('system-suspend');
}

function handleLockScreen() {
  pauseOnlineCareDecayForSleepOrLock(Date.now());
  if (reminderScheduler) {
    reminderScheduler.handleScreenLockOrUnlock('lock-screen', Date.now());
  }
  handleSystemBeforeSleepOrLock('lock-screen');
}

function handleSystemResumeOrRecover(reason = 'system-resume') {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  isContextMenuOpen = false;
  reconcilePanelOpenState();
  reassertMainWindowTopmostIfNeeded();
  ensureMainWindowToolWindowStyle(mainWindow);
  applyIgnoreMouseEvents(true, true, {
    forceNative: true,
    dragging: false,
    notifyRendererReason: reason,
    forcePollResync: true,
  });
}

function handleUnlockScreen() {
  resumeOnlineCareDecayAfterSleepOrLock(Date.now());
  if (reminderScheduler) {
    reminderScheduler.handleScreenLockOrUnlock('unlock-screen', Date.now());
  }
  handleSystemResumeOrRecover('system-resume');
}

function handlePowerResume() {
  resumeOnlineCareDecayAfterSleepOrLock(Date.now());
  if (reminderScheduler) {
    reminderScheduler.handleSystemResume(Date.now());
  }
  handleSystemResumeOrRecover('system-resume');
}

// ======================== 开机自启动隔离策略 + 整点/久坐轻提醒调度 ========================

/**
 * 仅当打包态且 Windows 平台时才写入开机启动项（args: ['--autostart']）；
 * 开发态严禁调用 app.setLoginItemSettings 污染注册表。
 */
function applyAutoStartSetting(enabled, deps = null) {
  const normalized = Boolean(enabled);
  const appApi = deps && 'app' in deps ? deps.app : app;
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  const execPath = deps && typeof deps.execPath === 'string' ? deps.execPath : process.execPath;

  if (!appApi || appApi.isPackaged !== true) {
    return { ok: true, enabled: normalized, appliedToOs: false, reason: 'dev_mode' };
  }
  if (platform !== 'win32') {
    return { ok: true, enabled: normalized, appliedToOs: false, reason: 'non_windows' };
  }
  if (typeof appApi.setLoginItemSettings !== 'function') {
    return { ok: false, enabled: normalized, appliedToOs: false, reason: 'api_unavailable' };
  }
  try {
    appApi.setLoginItemSettings({
      openAtLogin: normalized,
      path: execPath,
      args: ['--autostart'],
    });
    return { ok: true, enabled: normalized, appliedToOs: true, reason: 'applied' };
  } catch (error) {
    console.warn('[main] 设置开机自启动失败，已安全降级:', error);
    return { ok: false, enabled: normalized, appliedToOs: false, reason: 'os_error' };
  }
}

function setAutoStartInMain(enabled, deps = null) {
  const normalized = Boolean(enabled);
  const saveFn = deps && typeof deps.saveConfigPatch === 'function' ? deps.saveConfigPatch : saveUserConfigPatch;
  const applyFn = deps && typeof deps.applyAutoStart === 'function' ? deps.applyAutoStart : applyAutoStartSetting;
  const rebuildTrayFn = deps && typeof deps.rebuildTray === 'function' ? deps.rebuildTray : rebuildTrayMenu;
  const pushPanelFn = deps && typeof deps.pushPanel === 'function' ? deps.pushPanel : pushPanelStateToWindow;
  const notifyRendererFn =
    deps && typeof deps.sendContextAction === 'function'
      ? deps.sendContextAction
      : (action, value) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            sendContextAction(action, value);
          }
        };

  saveFn({ autoStart: normalized, startupFluteEnabled: normalized });
  const result = applyFn(normalized, deps);
  isTrayAutoStart = normalized;
  rebuildTrayFn(isTraySpared, isTrayMuted, isTrayAutoStart);
  if (latestPanelState) {
    latestPanelState.autoStart = normalized;
    latestPanelState.startupFluteEnabled = normalized;
  }
  notifyRendererFn('reminder:startupFluteEnabled', normalized);
  pushPanelFn();
  return result;
}

function handleSetReminderToggleInMain(key, enabled) {
  if (key === 'startupFluteEnabled') {
    return setAutoStartInMain(Boolean(enabled));
  }
  const allowedKeys = ['hourlyChimeEnabled', 'sedentaryReminderEnabled'];
  if (!allowedKeys.includes(key)) return null;
  const normalized = Boolean(enabled);
  const saved = saveUserConfigPatch({ [key]: normalized });
  if (key === 'sedentaryReminderEnabled' && !normalized && reminderScheduler) {
    reminderScheduler.resetSedentary('disabled');
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    sendContextAction(`reminder:${key}`, normalized);
  }
  return saved;
}

function consumeStartupFluteOnce(deps = null) {
  const env = deps && deps.env ? deps.env : process.env;
  const stateObj = deps && deps.state ? deps.state : null;
  const disabledByEnv = Boolean(env && String(env.BABY_PLUM_DISABLE_STARTUP_SFX || '').trim() === '1');
  if (disabledByEnv) {
    return { allowed: false, reason: 'env_disabled' };
  }
  if (stateObj) {
    if (stateObj.consumed) return { allowed: false, reason: 'already_consumed' };
    stateObj.consumed = true;
    return { allowed: true, reason: 'ok' };
  }
  if (startupFluteConsumed) {
    return { allowed: false, reason: 'already_consumed' };
  }
  startupFluteConsumed = true;
  return { allowed: true, reason: 'ok' };
}

function getWin32QueryUserNotificationState() {
  if (win32QueryUserNotificationState !== undefined) return win32QueryUserNotificationState;
  if (process.platform !== 'win32') {
    win32QueryUserNotificationState = null;
    return null;
  }
  try {
    const koffi = require('koffi');
    win32Shell32 = koffi.load('shell32.dll');
    win32QueryUserNotificationState = win32Shell32.func(
      'long __stdcall SHQueryUserNotificationState(_Out_ int *pquns)'
    );
  } catch (_error) {
    win32QueryUserNotificationState = null;
  }
  return win32QueryUserNotificationState;
}

let win32FullscreenWindowApi = undefined;

const WIN32_MONITOR_DEFAULTTONEAREST = 2;
const WIN32_GWL_STYLE = -16;
const WIN32_WS_CAPTION = 0x00c00000;
const WIN32_WS_THICKFRAME = 0x00040000;
const WIN32_SHELL_DESKTOP_CLASSES = Object.freeze(
  new Set([
    'progman',
    'workerw',
    'shell_traywnd',
    'shell_secondarytraywnd',
    'windows.ui.core.corewindow',
    'notifyiconoverflowwindow',
    'tasklistthumbnailwnd',
    'multitaskingviewframe',
    'foregroundstaging',
    'applicationmanager_desktopshellwindow',
    'xaml_windowedpopupclass',
  ])
);

function getWin32FullscreenWindowApi() {
  if (win32FullscreenWindowApi !== undefined) return win32FullscreenWindowApi;
  if (process.platform !== 'win32') {
    win32FullscreenWindowApi = null;
    return null;
  }
  try {
    const koffi = require('koffi');
    const user32 = getWin32User32() || koffi.load('user32.dll');
    const RECT = koffi.struct('BABY_PLUM_RECT', {
      left: 'long',
      top: 'long',
      right: 'long',
      bottom: 'long',
    });
    const MONITORINFO = koffi.struct('BABY_PLUM_MONITORINFO', {
      cbSize: 'uint32',
      rcMonitor: RECT,
      rcWork: RECT,
      dwFlags: 'uint32',
    });
    win32FullscreenWindowApi = {
      getForegroundWindow: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
      getWindowThreadProcessId: user32.func(
        'uint32 __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32 *lpdwProcessId)'
      ),
      isWindowVisible: user32.func('int __stdcall IsWindowVisible(uintptr_t hWnd)'),
      isIconic: user32.func('int __stdcall IsIconic(uintptr_t hWnd)'),
      isZoomed: user32.func('int __stdcall IsZoomed(uintptr_t hWnd)'),
      getWindowLongW: user32.func('long __stdcall GetWindowLongW(uintptr_t hWnd, int nIndex)'),
      getWindowRect: user32.func('int __stdcall GetWindowRect(uintptr_t hWnd, _Out_ BABY_PLUM_RECT *lpRect)'),
      monitorFromWindow: user32.func('uintptr_t __stdcall MonitorFromWindow(uintptr_t hwnd, uint32 dwFlags)'),
      getMonitorInfoW: user32.func(
        'int __stdcall GetMonitorInfoW(uintptr_t hMonitor, _Inout_ BABY_PLUM_MONITORINFO *lpmi)'
      ),
      getClassNameW: user32.func('int __stdcall GetClassNameW(uintptr_t hWnd, _Out_ uint16 *lpClassName, int nMaxCount)'),
      monitorInfoSize: koffi.sizeof(MONITORINFO),
    };
  } catch (_error) {
    win32FullscreenWindowApi = null;
  }
  return win32FullscreenWindowApi;
}

/**
 * 纯函数判定外部前台窗口快照是否构成真实全屏（便于单元测试覆盖隐藏/最小化/最大化带边框/桌面壳窗口等全部边界）。
 * 注：Electron 主进程在 Windows 为 Per-Monitor V2 DPI Aware，GetWindowRect 与 GetMonitorInfoW.rcMonitor
 * 处于同一物理像素坐标系（严禁混用 DwmGetWindowAttribute 与逻辑坐标）。
 */
function evaluateForegroundWindowFullscreen(snapshot, selfPid = process.pid) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const fgPid = typeof s.fgPid === 'number' && Number.isFinite(s.fgPid) ? s.fgPid : null;
  const fgClassName = typeof s.fgClassName === 'string' ? s.fgClassName : '';
  const isVisible = Boolean(s.isVisible);
  const isIconic = Boolean(s.isIconic);
  const isZoomed = Boolean(s.isZoomed);
  const fgRect = s.fgRect && typeof s.fgRect === 'object' ? s.fgRect : null;
  const monitorRect = s.monitorRect && typeof s.monitorRect === 'object' ? s.monitorRect : null;
  const base = {
    fgPid,
    fgClassName,
    isVisible,
    isIconic,
    isZoomed,
    fgRect,
    monitorRect,
  };

  if (!s.hwnd) return Object.assign({ isFullscreen: false, reason: 'no_hwnd' }, base);
  if (fgPid !== null && fgPid === selfPid) {
    return Object.assign({ isFullscreen: false, reason: 'self_process' }, base);
  }
  if (!isVisible) {
    return Object.assign({ isFullscreen: false, reason: 'not_visible' }, base);
  }
  if (isIconic) {
    return Object.assign({ isFullscreen: false, reason: 'iconic_minimized' }, base);
  }
  if (fgClassName && WIN32_SHELL_DESKTOP_CLASSES.has(fgClassName.toLowerCase())) {
    return Object.assign({ isFullscreen: false, reason: 'shell_class' }, base);
  }

  const style = typeof s.style === 'number' && Number.isFinite(s.style) ? s.style >>> 0 : 0;
  const hasCaption =
    typeof s.hasCaption === 'boolean' ? s.hasCaption : (style & WIN32_WS_CAPTION) === WIN32_WS_CAPTION;
  const hasThickFrame =
    typeof s.hasThickFrame === 'boolean' ? s.hasThickFrame : (style & WIN32_WS_THICKFRAME) !== 0;
  // 带标准标题栏/可调边框的普通最大化窗口（即使任务栏自动隐藏导致覆盖整屏）绝不误判为全屏视频/游戏
  if (isZoomed && hasCaption && hasThickFrame) {
    return Object.assign({ isFullscreen: false, reason: 'maximized_framed_window' }, base);
  }

  if (
    !fgRect ||
    !monitorRect ||
    !Number.isFinite(fgRect.left) ||
    !Number.isFinite(fgRect.top) ||
    !Number.isFinite(fgRect.right) ||
    !Number.isFinite(fgRect.bottom) ||
    !Number.isFinite(monitorRect.left) ||
    !Number.isFinite(monitorRect.top) ||
    !Number.isFinite(monitorRect.right) ||
    !Number.isFinite(monitorRect.bottom)
  ) {
    return Object.assign({ isFullscreen: false, reason: 'invalid_rect' }, base);
  }
  if (fgRect.right <= fgRect.left || fgRect.bottom <= fgRect.top) {
    return Object.assign({ isFullscreen: false, reason: 'empty_fg_rect' }, base);
  }
  if (monitorRect.right <= monitorRect.left || monitorRect.bottom <= monitorRect.top) {
    return Object.assign({ isFullscreen: false, reason: 'empty_monitor_rect' }, base);
  }

  // 外部前台窗口完全覆盖整个显示器（含任务栏区域，允许 2px 边框容差）才认定为真实全屏视频/游戏
  const tol = 2;
  const coversMonitor =
    fgRect.left <= monitorRect.left + tol &&
    fgRect.top <= monitorRect.top + tol &&
    fgRect.right >= monitorRect.right - tol &&
    fgRect.bottom >= monitorRect.bottom - tol;

  return Object.assign(
    {
      isFullscreen: coversMonitor,
      reason: coversMonitor ? 'ok_fullscreen' : 'rect_not_covering_monitor',
    },
    base
  );
}

/**
 * 采样当前前台窗口的完整 Win32 状态并判定是否为「外部真正全屏覆盖整个显示器」的窗口，
 * 排除本桌宠自身的全屏透明画布、桌面/任务栏壳窗口、隐藏/最小化残留窗口及带边框最大化浏览器窗口。
 */
function inspectExternalForegroundWindow(deps = null) {
  const empty = {
    isFullscreen: false,
    reason: 'non_win32',
    fgPid: null,
    fgClassName: '',
    isVisible: false,
    isIconic: false,
    isZoomed: false,
    fgRect: null,
    monitorRect: null,
  };
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  if (platform !== 'win32') return empty;
  const api = deps && 'windowApi' in deps ? deps.windowApi : getWin32FullscreenWindowApi();
  if (!api) return Object.assign({}, empty, { reason: 'api_unavailable' });

  try {
    const hwnd = api.getForegroundWindow();
    if (!hwnd) return Object.assign({}, empty, { reason: 'no_hwnd' });

    const pidOut = [0];
    api.getWindowThreadProcessId(hwnd, pidOut);
    const fgPid = Number.isFinite(pidOut[0]) ? pidOut[0] : null;

    let fgClassName = '';
    try {
      const classBuf = new Uint16Array(64);
      const classLen = api.getClassNameW(hwnd, classBuf, 64);
      if (classLen > 0) {
        fgClassName = Buffer.from(classBuf.buffer, 0, classLen * 2).toString('utf16le');
      }
    } catch (_classErr) {
      fgClassName = '';
    }

    const isVisible = typeof api.isWindowVisible === 'function' ? Boolean(api.isWindowVisible(hwnd)) : true;
    const isIconic = typeof api.isIconic === 'function' ? Boolean(api.isIconic(hwnd)) : false;
    const isZoomed = typeof api.isZoomed === 'function' ? Boolean(api.isZoomed(hwnd)) : false;
    const style = typeof api.getWindowLongW === 'function' ? api.getWindowLongW(hwnd, WIN32_GWL_STYLE) >>> 0 : 0;

    let fgRect = null;
    const rawWinRect = { left: 0, top: 0, right: 0, bottom: 0 };
    if (api.getWindowRect(hwnd, rawWinRect)) {
      fgRect = {
        left: rawWinRect.left,
        top: rawWinRect.top,
        right: rawWinRect.right,
        bottom: rawWinRect.bottom,
      };
    }

    let monitorRect = null;
    const hMon = api.monitorFromWindow(hwnd, WIN32_MONITOR_DEFAULTTONEAREST);
    if (hMon) {
      const monInfo = {
        cbSize: api.monitorInfoSize || 40,
        rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 },
        rcWork: { left: 0, top: 0, right: 0, bottom: 0 },
        dwFlags: 0,
      };
      if (api.getMonitorInfoW(hMon, monInfo)) {
        monitorRect = {
          left: monInfo.rcMonitor.left,
          top: monInfo.rcMonitor.top,
          right: monInfo.rcMonitor.right,
          bottom: monInfo.rcMonitor.bottom,
        };
      }
    }

    const selfPid = deps && typeof deps.selfPid === 'number' ? deps.selfPid : process.pid;
    return evaluateForegroundWindowFullscreen(
      {
        hwnd,
        fgPid,
        fgClassName,
        isVisible,
        isIconic,
        isZoomed,
        style,
        fgRect,
        monitorRect,
      },
      selfPid
    );
  } catch (_error) {
    return Object.assign({}, empty, { reason: 'error' });
  }
}

function isExternalForegroundWindowFullscreen(deps = null) {
  return inspectExternalForegroundWindow(deps).isFullscreen;
}

/**
 * 纯只读查询 Windows SHQueryUserNotificationState 原始枚举值与全屏判定：
 *   - QUNS_RUNNING_D3D_FULL_SCREEN=3 / QUNS_PRESENTATION_MODE=4：直接判定全屏；
 *   - QUNS_BUSY=2：由于本桌宠自身的全屏透明画布也会令 Windows 返回 QUNS_BUSY=2，
 *     实机运行期必须进一步通过 inspectExternalForegroundWindow() 复核前台是否为外部真实全屏窗口，
 *     同时检查 IsWindowVisible / IsIconic / 带边框最大化窗口 / 桌面壳窗口，
 *     既彻底消除常规桌面与关闭/退出视频后的误判，又精准保留真实全屏视频/无边框全屏游戏防打扰拦截。
 */
function queryWin32QunsState(deps = null) {
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  if (platform !== 'win32') return { qunsState: null, fullscreenPaused: false, fgDiag: null };
  const fn = deps && 'queryFn' in deps ? deps.queryFn : getWin32QueryUserNotificationState();
  if (typeof fn !== 'function') return { qunsState: null, fullscreenPaused: false, fgDiag: null };
  const hasCustomQueryOnly = Boolean(
    deps && 'queryFn' in deps && !('isForegroundFullscreenFn' in deps) && !('inspectForegroundFn' in deps) && !('windowApi' in deps)
  );
  const sampleFgDiag = () => {
    if (deps && typeof deps.inspectForegroundFn === 'function') {
      return deps.inspectForegroundFn();
    }
    if (hasCustomQueryOnly) return null;
    return inspectExternalForegroundWindow(deps);
  };
  try {
    const out = [0];
    const hr = fn(out);
    if (hr !== 0) return { qunsState: null, fullscreenPaused: false, fgDiag: null };
    const state = Number(out[0]);
    if (!Number.isFinite(state)) return { qunsState: null, fullscreenPaused: false, fgDiag: null };
    if (state === 3 || state === 4) {
      return { qunsState: state, fullscreenPaused: true, fgDiag: sampleFgDiag() };
    }
    if (state === 2) {
      if (deps && 'isForegroundFullscreenFn' in deps) {
        const paused = Boolean(
          typeof deps.isForegroundFullscreenFn === 'function' ? deps.isForegroundFullscreenFn() : false
        );
        return {
          qunsState: state,
          fullscreenPaused: paused,
          fgDiag: deps && typeof deps.inspectForegroundFn === 'function' ? deps.inspectForegroundFn() : null,
        };
      }
      if (hasCustomQueryOnly) {
        return { qunsState: state, fullscreenPaused: true, fgDiag: null };
      }
      const fgDiag = sampleFgDiag();
      return {
        qunsState: state,
        fullscreenPaused: Boolean(fgDiag && fgDiag.isFullscreen),
        fgDiag,
      };
    }
    return { qunsState: state, fullscreenPaused: false, fgDiag: sampleFgDiag() };
  } catch (_error) {
    return { qunsState: null, fullscreenPaused: false, fgDiag: null };
  }
}

/**
 * 纯只读检测当前 Windows 是否处于全屏独占/演示模式（QUNS_BUSY=2 需复核外部前景全屏窗口, QUNS_RUNNING_D3D_FULL_SCREEN=3, QUNS_PRESENTATION_MODE=4）。
 * 支持 { force: true } 强制刷新缓存或直接传入 Win32 诊断 deps。
 */
function isFullscreenAppActive(optionsOrDeps = null) {
  if (optionsOrDeps && typeof optionsOrDeps === 'object' && 'force' in optionsOrDeps) {
    return getFullscreenStatusCached({
      force: Boolean(optionsOrDeps.force),
      deps: optionsOrDeps.deps || null,
      nowMs: optionsOrDeps.nowMs,
    }).fullscreenPaused;
  }
  return queryWin32QunsState(optionsOrDeps).fullscreenPaused;
}

const FULLSCREEN_STATUS_TTL_MS = 1000;
let fullscreenStatusCache = {
  fullscreenPaused: false,
  qunsState: null,
  fgDiag: null,
  checkedAt: 0,
};

/**
 * 1000ms TTL 轻量缓存全屏状态检测（避免高频 Win32 调用，支持 force 强制即时刷新供 F8 与退出全屏后立刻恢复）。
 */
function getFullscreenStatusCached(options = null) {
  const nowMs =
    options && typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const ttlMs =
    options && typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs >= 0
      ? options.ttlMs
      : FULLSCREEN_STATUS_TTL_MS;
  const force = Boolean(options && options.force);
  const deps = options && options.deps ? options.deps : null;

  if (!force && fullscreenStatusCache.checkedAt > 0 && nowMs - fullscreenStatusCache.checkedAt < ttlMs) {
    return {
      fullscreenPaused: fullscreenStatusCache.fullscreenPaused,
      qunsState: fullscreenStatusCache.qunsState,
      fgDiag: fullscreenStatusCache.fgDiag,
      checkedAt: fullscreenStatusCache.checkedAt,
    };
  }

  const queried = queryWin32QunsState(deps);
  fullscreenStatusCache = {
    fullscreenPaused: queried.fullscreenPaused,
    qunsState: queried.qunsState,
    fgDiag: queried.fgDiag || null,
    checkedAt: nowMs,
  };
  return {
    fullscreenPaused: queried.fullscreenPaused,
    qunsState: queried.qunsState,
    fgDiag: queried.fgDiag || null,
    checkedAt: nowMs,
  };
}

function stopReminderScheduler() {
  if (reminderTimer !== null) {
    clearInterval(reminderTimer);
    reminderTimer = null;
  }
  reminderScheduler = null;
}

function startReminderScheduler() {
  if (reminderTimer !== null || isQuitting) return;
  reminderScheduler = new remindersCore.ReminderScheduler({
    processStartedAtMs: Date.now(),
    getSystemIdleTime: () => {
      try {
        if (powerMonitor && typeof powerMonitor.getSystemIdleTime === 'function') {
          return powerMonitor.getSystemIdleTime();
        }
      } catch (_error) {
        /* 静默降级 */
      }
      return 0;
    },
    getConfig: () => {
      const cfg = latestConfigCache || loadUserConfig();
      return {
        hourlyChimeEnabled: cfg.hourlyChimeEnabled !== false,
        sedentaryReminderEnabled: cfg.sedentaryReminderEnabled !== false,
      };
    },
    onHourly: (payload) => {
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send(CHANNELS.REMINDER_HOURLY, {
        ...payload,
        fullscreenPaused: isFullscreenAppActive(),
      });
    },
    onSedentary: (payload) => {
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send(CHANNELS.REMINDER_SEDENTARY, {
        ...payload,
        fullscreenPaused: isFullscreenAppActive(),
      });
    },
  });

  reminderTimer = setInterval(() => {
    if (isQuitting || !reminderScheduler) {
      stopReminderScheduler();
      return;
    }
    try {
      reminderScheduler.tick(Date.now());
    } catch (_error) {
      /* 单次调度异常静默隔离 */
    }
  }, remindersCore.HOURLY_CHECK_INTERVAL_MS);
}

function pauseOnlineCareDecayForSleepOrLock(nowMs = Date.now()) {
  if (careDecayPausedAt <= 0) {
    careDecayPausedAt = Number.isFinite(nowMs) ? nowMs : Date.now();
  }
}

function resumeOnlineCareDecayAfterSleepOrLock(nowMs = Date.now(), deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
  const pausedSince = Number.isFinite(opts.pausedSince) ? opts.pausedSince : careDecayPausedAt;
  if (!opts.dryRun) {
    careDecayPausedAt = 0;
    onlineCareDecayCarry = { fullness: 0, vitality: 0, mood: 0 };
    lastOnlineCareDecayTs = ts;
  }
  if (!Number.isFinite(pausedSince) || pausedSince <= 0 || ts <= pausedSince) {
    return { ok: true, appliedOffline: false, changed: false };
  }
  const ecoCfg = getEconomyConfig();
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
  const baseEco = Object.assign({}, cfg.economy, { last_care_ts: pausedSince });
  const nextEconomy = economyCore.applyOfflineDecay(baseEco, ts, ecoCfg);
  const changed =
    nextEconomy.vitality !== cfg.economy.vitality ||
    nextEconomy.fullness !== cfg.economy.fullness ||
    nextEconomy.mood !== cfg.economy.mood;

  if (opts.dryRun) {
    return {
      ok: true,
      appliedOffline: true,
      changed,
      economy: economyCore.buildEconomyView(nextEconomy, ts, ecoCfg),
    };
  }
  if (changed) {
    persistEconomyLedger(nextEconomy);
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'sleep_offline_care_decay',
      skipCareNotice: true,
    });
  }
  return {
    ok: true,
    appliedOffline: true,
    changed,
    economy: economyCore.buildEconomyView(nextEconomy, ts, ecoCfg),
  };
}

/**
 * 执行一次在线状态时间衰减结算（每 5 分钟一次，-12 饱腹 / -10 活力 / -8 心情 每小时，最低至 0，同步双窗）。
 * 休眠/锁屏或溜溜笛收起态下暂停在线衰减，避免唤醒时误按在线速率把三维扣穿 15 保底。
 */
function runOnlineCareDecayTickInMain(deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const ecoCfg = getEconomyConfig();
  const normalizedCfg = economyCore.normalizeEconomyConfig(ecoCfg);
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const isPaused =
    typeof opts.isPaused === 'boolean'
      ? opts.isPaused
      : !opts.dryRun && (careDecayPausedAt > 0 || isTraySpared);
  if (isPaused) {
    if (!opts.dryRun) {
      lastOnlineCareDecayTs = nowMs;
    }
    return { ok: true, skipped: true, changed: false, elapsedMs: 0 };
  }
  const elapsedMs =
    Number.isFinite(opts.elapsedMs) && opts.elapsedMs > 0
      ? opts.elapsedMs
      : lastOnlineCareDecayTs > 0 && nowMs > lastOnlineCareDecayTs
        ? nowMs - lastOnlineCareDecayTs
        : normalizedCfg.online_decay_interval_ms;
  const carry = opts.carry && typeof opts.carry === 'object' ? opts.carry : onlineCareDecayCarry;
  const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();

  const nextEconomy = economyCore.applyOnlineDecay(cfg.economy, nowMs, ecoCfg, {
    elapsedMs,
    carry,
  });
  if (!opts.dryRun) {
    lastOnlineCareDecayTs = nowMs;
  }

  const changed =
    nextEconomy.vitality !== cfg.economy.vitality ||
    nextEconomy.fullness !== cfg.economy.fullness ||
    nextEconomy.mood !== cfg.economy.mood;

  if (opts.dryRun) {
    return {
      ok: true,
      changed,
      elapsedMs,
      economy: economyCore.buildEconomyView(nextEconomy, nowMs, ecoCfg),
    };
  }

  if (changed) {
    persistEconomyLedger(nextEconomy);
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'online_care_decay',
      skipCareNotice: true,
    });
  }

  return {
    ok: true,
    changed,
    elapsedMs,
    economy: economyCore.buildEconomyView(nextEconomy, nowMs, ecoCfg),
  };
}

function stopOnlineCareDecayScheduler() {
  if (onlineCareDecayTimer !== null) {
    clearInterval(onlineCareDecayTimer);
    onlineCareDecayTimer = null;
  }
  onlineCareDecayCarry = { fullness: 0, vitality: 0, mood: 0 };
  lastOnlineCareDecayTs = 0;
  careDecayPausedAt = 0;
}

function startOnlineCareDecayScheduler() {
  if (onlineCareDecayTimer !== null || isQuitting) return;
  const normalizedCfg = economyCore.normalizeEconomyConfig(getEconomyConfig());
  const intervalMs = normalizedCfg.online_decay_interval_ms || economyCore.ONLINE_DECAY_INTERVAL_MS || 300000;
  onlineCareDecayCarry = { fullness: 0, vitality: 0, mood: 0 };
  lastOnlineCareDecayTs = Date.now();
  onlineCareDecayTimer = setInterval(() => {
    if (isQuitting) {
      stopOnlineCareDecayScheduler();
      return;
    }
    try {
      runOnlineCareDecayTickInMain();
    } catch (_error) {
      /* 单次在线衰减异常静默隔离 */
    }
  }, intervalMs);
}

// ======================== 独立多标签暗色控制面板（方案 A） ========================

function getDefaultUpdateState() {
  return {
    status: 'idle',
    currentVersion: APP_VERSION,
    latestVersion: null,
    hasUpdate: false,
    percent: 0,
    releaseUrl: DEFAULT_RELEASE_URL,
    canAutoInstall: false,
    errorCode: null,
  };
}

function ensureUpdateService() {
  if (updateService) return updateService;
  updateService = new UpdateService({
    currentVersion: APP_VERSION,
    app,
    net,
    shell,
    resourcesPath:
      typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
        ? process.resourcesPath
        : null,
    env: process.env,
    onBeforeQuitAndInstall: () => prepareForUpdateQuitAndInstall(),
  });
  unsubscribeUpdateService = updateService.onStateChange(() => {
    if (!isQuitting) {
      pushPanelStateToWindow();
    }
  });
  return updateService;
}

function getUpdateStateSnapshot() {
  if (updateService) return updateService.getState();
  return getDefaultUpdateState();
}

function resolveImportUserDataDir(deps = null) {
  const ext = resolveExternalRawBaseDir(deps);
  if (ext) return ext;
  const appApi = deps && 'app' in deps ? deps.app : app;
  if (appApi && typeof appApi.getPath === 'function') {
    try {
      const userData = appApi.getPath('userData');
      if (typeof userData === 'string' && userData.trim().length > 0) {
        return path.resolve(userData.trim());
      }
    } catch (_err) {
      /* 忽略 */
    }
  }
  return resolveConfigDirectory(deps);
}

function getActiveAssetsStatusOnce(forceRefresh = false) {
  if (!cachedAssetsStatus || forceRefresh) {
    const resolveOpts = getRawAssetResolveOptions();
    cachedAssetsStatus = isaacManifest.inspectActiveAssetsStatus((rel) =>
      assetPaths.resolveRawAssetPath(rel, resolveOpts)
    );
  }
  return cachedAssetsStatus;
}

function getImportStateSnapshot() {
  const assetsStatus = getActiveAssetsStatusOnce(false);
  const coreMissing = Boolean(assetsStatus.coreMissing);
  const extendedMissing = Boolean(assetsStatus.extendedMissing);
  const missingTier =
    typeof assetsStatus.missingTier === 'string'
      ? assetsStatus.missingTier
      : coreMissing
        ? 'core'
        : extendedMissing
          ? 'extended'
          : 'none';
  const extendedMissingCount =
    assetsStatus.extended && Array.isArray(assetsStatus.extended.missing)
      ? assetsStatus.extended.missing.length
      : 0;
  return Object.assign({}, importState, {
    assetsMissing: coreMissing,
    coreMissing,
    extendedMissing,
    missingTier,
    extendedMissingCount,
    missingCount: assetsStatus.missing.length,
    totalAssets: assetsStatus.total,
  });
}

/**
 * 导入/补全素材校验通过后的免重启热重载链路：
 *   1. 彻底失效主进程素材/音效/道具/口袋图鉴/BMFont/托盘皮肤图标缓存；
 *   2. 重新扫描加载最新 cachedAssetBundle（含 sfxBundle）、itemCatalog、pocketCatalog 与 activeAssetsStatus；
 *   3. 刷新托盘图标与菜单，并向主画布与控制面板广播 ASSETS_RELOADED，触发渲染进程实时刷新 sprite_loader 与 audioManager。
 */
function reloadRuntimeAssetsAfterImport(options = {}) {
  const resolveOpts = options && options.resolveOpts ? options.resolveOpts : getRawAssetResolveOptions(options);
  cachedAssetBundle = null;
  cachedItemCatalog = null;
  cachedPocketCatalog = undefined;
  cachedBmFontBytes = undefined;
  cachedAssetsStatus = null;
  cachedSkinIcons.clear();

  cachedAssetsStatus = isaacManifest.inspectActiveAssetsStatus((rel) =>
    assetPaths.resolveRawAssetPath(rel, resolveOpts)
  );
  const skills = loadSkillsConfigOnce();
  const assetBundle = options && options.resolveOpts
    ? Object.assign({}, loadAssetBundleOnce(), { sfx: scanSfxBundleOnce(skills, resolveOpts) })
    : loadAssetBundleOnce();
  cachedAssetBundle = assetBundle;
  const itemCatalog = loadItemCatalogOnce();
  const pocketCatalog = loadPocketCatalogOnce(options && options.resolveOpts ? resolveOpts : null);
  const bmFontBytes = loadBmFontBytesOnce();

  try {
    if (tray && !tray.isDestroyed()) {
      preloadSkinTrayIconsOnce();
      const trayIcon = getTrayIconForSkin(currentTraySkin);
      if (trayIcon && !trayIcon.isEmpty()) {
        tray.setImage(trayIcon);
      }
      updateTrayMenu();
    }
  } catch (_trayErr) {
    /* 托盘刷新异常静默隔离 */
  }

  const payload = {
    reason: typeof options.reason === 'string' && options.reason ? options.reason : 'import_completed',
    timestamp: Date.now(),
    missingTier: cachedAssetsStatus.missingTier,
    totalAssets: cachedAssetsStatus.total,
    presentAssets: cachedAssetsStatus.present,
  };

  const targetMainWin = options && 'mainWindow' in options ? options.mainWindow : mainWindow;
  const targetPanelWin = options && 'panelWindow' in options ? options.panelWindow : panelWindow;
  let notifiedMain = false;
  let notifiedPanel = false;

  try {
    if (
      targetMainWin &&
      (typeof targetMainWin.isDestroyed !== 'function' || !targetMainWin.isDestroyed()) &&
      targetMainWin.webContents &&
      typeof targetMainWin.webContents.send === 'function'
    ) {
      targetMainWin.webContents.send(CHANNELS.ASSETS_RELOADED, payload);
      notifiedMain = true;
    }
  } catch (_err) {
    /* 忽略 */
  }

  try {
    if (
      targetPanelWin &&
      (typeof targetPanelWin.isDestroyed !== 'function' || !targetPanelWin.isDestroyed()) &&
      targetPanelWin.webContents &&
      typeof targetPanelWin.webContents.send === 'function'
    ) {
      targetPanelWin.webContents.send(CHANNELS.ASSETS_RELOADED, payload);
      notifiedPanel = true;
    }
  } catch (_err) {
    /* 忽略 */
  }

  const sfxLoadedSlots =
    assetBundle && assetBundle.sfx
      ? Object.keys(assetBundle.sfx).filter((k) => Boolean(assetBundle.sfx[k]))
      : [];

  return {
    ok: true,
    assetsStatus: cachedAssetsStatus,
    sfxLoadedCount: sfxLoadedSlots.length,
    sfxLoadedSlots,
    itemCount: itemCatalog && Array.isArray(itemCatalog.items) ? itemCatalog.items.length : 0,
    pocketMeta: pocketCatalog && pocketCatalog.meta ? pocketCatalog.meta : null,
    bmFontLoaded: Boolean(bmFontBytes),
    notifiedMain,
    notifiedPanel,
  };
}

let importDoneResetTimer = null;

function setImportState(patch) {
  importState = Object.assign({}, importState, patch);
  if (!isQuitting) {
    pushPanelStateToWindow();
  }
}

async function triggerIsaacAssetImport(options = {}) {
  if (isQuitting) return { ok: false, reason: 'quitting' };
  if (importState.running) {
    return { ok: false, reason: 'already_running', state: getImportStateSnapshot() };
  }

  const dialogApi = options.dialog || dialog;
  const appApi = options.app || app;
  const importerApi = options.importer || isaacImporter;
  const fromTray = options.source === 'tray';
  const parentWin =
    !fromTray && panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible() ? panelWindow : null;

  setImportState({
    status: 'detecting',
    running: true,
    message: importerApi.STAGE_LABELS.detecting,
    error: '',
  });

  const showNotice = async (type, title, message) => {
    if (dialogApi && typeof dialogApi.showMessageBox === 'function') {
      try {
        await dialogApi.showMessageBox(parentWin || undefined, {
          type,
          title,
          message,
          buttons: ['确定'],
          noLink: true,
        });
        return;
      } catch (_err) {
        /* 降级托盘气泡 */
      }
    }
    showTrayBalloonSafe(tray, type === 'info', message);
  };

  try {
    // 护栏 1：进程互斥提前拦截
    const procCheck = importerApi.checkRunningIsaacProcesses();
    if (procCheck.blocked) {
      setImportState({ status: 'idle', running: false, message: '', error: procCheck.message });
      await showNotice('warning', '导入以撒素材', procCheck.message);
      return { ok: false, reason: procCheck.code, message: procCheck.message };
    }

    // 自动探测 Steam 目录；未命中则弹出原生目录选择框
    let gameDir = typeof options.gameDir === 'string' && options.gameDir.trim().length > 0 ? options.gameDir.trim() : null;
    if (!gameDir) {
      const detected = importerApi.detectIsaacGameDir();
      if (detected && detected.found && detected.gameDir) {
        gameDir = detected.gameDir;
      } else if (dialogApi && typeof dialogApi.showOpenDialog === 'function') {
        const picked = await dialogApi.showOpenDialog(parentWin || undefined, {
          title: '选择《以撒的结合》游戏安装根目录',
          buttonLabel: '选择目录',
          properties: ['openDirectory'],
        });
        if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || picked.filePaths.length === 0) {
          setImportState({ status: 'idle', running: false, message: '', error: '' });
          return { ok: false, cancelled: true, reason: 'folder_cancelled' };
        }
        gameDir = picked.filePaths[0];
      }
    }

    // 护栏 2：正版《忏悔》校验
    const repCheck = importerApi.validateRepentanceGameDir(gameDir);
    if (!repCheck.ok) {
      setImportState({ status: 'idle', running: false, message: '', error: repCheck.message });
      await showNotice('warning', '导入以撒素材', repCheck.message);
      return { ok: false, reason: repCheck.code, message: repCheck.message };
    }
    gameDir = repCheck.gameDir;

    // 护栏 5：风险告知确认弹窗
    if (!options.skipConfirm && dialogApi && typeof dialogApi.showMessageBox === 'function') {
      const confirmRes = await dialogApi.showMessageBox(parentWin || undefined, {
        type: 'info',
        title: '一键导入正版《以撒的结合》素材',
        message: `已定位游戏目录：\n${gameDir}`,
        detail: importerApi.RISK_CONFIRM_BODY,
        buttons: ['开始导入', '取消'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (!confirmRes || confirmRes.response !== 0) {
        setImportState({ status: 'idle', running: false, message: '', error: '' });
        return { ok: false, cancelled: true, reason: 'user_cancelled' };
      }
    }

    const userDataDir = resolveImportUserDataDir(options);
    const result = await importerApi.runIsaacImport({
      gameDir,
      userDataDir,
      onProgress: (ev) => {
        if (!ev || typeof ev !== 'object') return;
        setImportState({
          status: ev.stage || 'extracting',
          running: true,
          message: ev.message || '',
          error: '',
        });
      },
    });

    // 校验通过后立即执行免重启热重载：刷新主进程资源/音效/口袋图鉴缓存并通知双窗口实时重载
    const reloaded = reloadRuntimeAssetsAfterImport({
      reason: 'import_completed',
      env: options.env,
      app: appApi,
      mainWindow: 'mainWindow' in options ? options.mainWindow : mainWindow,
      panelWindow: 'panelWindow' in options ? options.panelWindow : panelWindow,
    });

    const refreshedStatus = reloaded.assetsStatus || getActiveAssetsStatusOnce(true);
    const refreshedExtMissingCount =
      refreshedStatus.extended && Array.isArray(refreshedStatus.extended.missing)
        ? refreshedStatus.extended.missing.length
        : 0;

    setImportState({
      status: 'done',
      running: false,
      message: importerApi.STAGE_LABELS.done,
      error: '',
      assetsMissing: Boolean(refreshedStatus.coreMissing),
      coreMissing: Boolean(refreshedStatus.coreMissing),
      extendedMissing: Boolean(refreshedStatus.extendedMissing),
      missingTier: refreshedStatus.missingTier || 'none',
      extendedMissingCount: refreshedExtMissingCount,
    });

    if (importDoneResetTimer !== null) {
      clearTimeout(importDoneResetTimer);
      importDoneResetTimer = null;
    }
    if (!options.skipDoneReset) {
      importDoneResetTimer = setTimeout(() => {
        importDoneResetTimer = null;
        if (!isQuitting && importState.status === 'done' && !importState.running) {
          setImportState({
            status: 'idle',
            running: false,
            message: '',
            error: '',
          });
        }
      }, 2200);
      if (importDoneResetTimer && typeof importDoneResetTimer.unref === 'function') {
        importDoneResetTimer.unref();
      }
    }

    return { ok: true, result, reloaded, state: getImportStateSnapshot() };
  } catch (err) {
    const errMsg = err && err.message ? err.message : '导入过程发生未知错误';
    setImportState({
      status: 'error',
      running: false,
      message: '',
      error: errMsg,
    });
    await showNotice('warning', '导入以撒素材失败', errMsg);
    return { ok: false, reason: (err && err.code) || 'import_failed', message: errMsg };
  }
}

function buildDefaultPanelState() {
  const cfg = latestConfigCache || loadUserConfig();
  const nowMs = Date.now();
  return {
    skin: cfg.skin,
    effectiveSkin: cfg.skin,
    scale: cfg.scale,
    panelSize: normalizePanelSize(cfg.panel_size),
    panel_size: normalizePanelSize(cfg.panel_size),
    muted: cfg.muted,
    sfxVolume: cfg.sfx_volume,
    tearsEnabled: cfg.tears_enabled !== false,
    coinDropEnabled: cfg.coin_drop_enabled !== false,
    autoStart: cfg.autoStart !== false,
    startupFluteEnabled: cfg.autoStart !== false,
    hourlyChimeEnabled: cfg.hourlyChimeEnabled !== false,
    sedentaryReminderEnabled: cfg.sedentaryReminderEnabled !== false,
    disabled_interactive_ids: Array.isArray(cfg.disabled_interactive_ids)
      ? cfg.disabled_interactive_ids.slice()
      : [],
    economy: economyCore.buildEconomyView(cfg.economy, nowMs, getEconomyConfig()),
    basement: getBasementViewSnapshot(nowMs),
    pocket_codex: pocketCatalogCore.sanitizePocketCodex(cfg.pocket_codex),
    deathCertificateSprite: itemCatalogCore.getDeathCertificateSpriteMeta(loadItemCatalogOnce()),
    pocketCatalogReady: Boolean(loadPocketCatalogOnce()),
    careNotice: latestCareNotice,
    updateState: getUpdateStateSnapshot(),
    importState: getImportStateSnapshot(),
    lastSeenReleaseNoticeVersion: sanitizeReleaseNoticeVersion(cfg.lastSeenReleaseNoticeVersion),
    releaseNotice: buildReleaseNoticeSnapshot(cfg),
    hudVisible: false,
    petState: 'idle',
    stateLabel: 'IDLE',
    isSpared: isTraySpared,
    fluteVisible: false,
    petInteractive: true,
    anchor: cfg.position,
    version: APP_VERSION,
    pomodoro: {
      running: false,
      mode: null,
      customMinutes: null,
      durationMs: 0,
      remainingMs: 0,
      formatted: '',
      endsAtEpochMs: null,
    },
  };
}

function getPanelStateSnapshot() {
  if (!latestPanelState) {
    latestPanelState = buildDefaultPanelState();
  }
  const cfg = latestConfigCache || loadUserConfig();
  const nowMs = Date.now();
  return Object.assign({}, latestPanelState, {
    panelSize: normalizePanelSize(cfg.panel_size),
    panel_size: normalizePanelSize(cfg.panel_size),
    sfxVolume:
      typeof latestPanelState.sfxVolume === 'number' && Number.isFinite(latestPanelState.sfxVolume)
        ? normalizeSfxVolume(latestPanelState.sfxVolume, cfg.sfx_volume)
        : cfg.sfx_volume,
    tearsEnabled:
      typeof latestPanelState.tearsEnabled === 'boolean'
        ? latestPanelState.tearsEnabled
        : cfg.tears_enabled !== false,
    coinDropEnabled:
      typeof latestPanelState.coinDropEnabled === 'boolean'
        ? latestPanelState.coinDropEnabled
        : cfg.coin_drop_enabled !== false,
    autoStart: cfg.autoStart !== false,
    startupFluteEnabled: cfg.autoStart !== false,
    hourlyChimeEnabled: cfg.hourlyChimeEnabled !== false,
    sedentaryReminderEnabled: cfg.sedentaryReminderEnabled !== false,
    disabled_interactive_ids: Array.isArray(cfg.disabled_interactive_ids)
      ? cfg.disabled_interactive_ids.slice()
      : [],
    economy: economyCore.buildEconomyView(cfg.economy, nowMs, getEconomyConfig()),
    basement: getBasementViewSnapshot(nowMs),
    pocket_codex: pocketCatalogCore.sanitizePocketCodex(cfg.pocket_codex),
    deathCertificateSprite: itemCatalogCore.getDeathCertificateSpriteMeta(loadItemCatalogOnce()),
    pocketCatalogReady: Boolean(loadPocketCatalogOnce()),
    careNotice: latestCareNotice,
    updateState: getUpdateStateSnapshot(),
    importState: getImportStateSnapshot(),
    lastSeenReleaseNoticeVersion: sanitizeReleaseNoticeVersion(cfg.lastSeenReleaseNoticeVersion),
    releaseNotice: buildReleaseNoticeSnapshot(cfg),
    version: APP_VERSION,
  });
}

function pushPanelStateToWindow() {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send(CHANNELS.PANEL_STATE_UPDATE, getPanelStateSnapshot());
  }
}

function getConfiguredPanelSize() {
  const cfg = latestConfigCache || loadUserConfig();
  return normalizePanelSize(cfg && cfg.panel_size);
}

/**
 * 按档位与当前主屏 workArea 计算面板实际缩放倍率与目标宽高：
 *   - small: 1.0 (496×332) / medium: 1.3 (645×432) / large: 1.5 (744×498)；
 *   - 目标宽高不超过 workArea 的 92%，超界时等比下调 effectiveScale，保证窗口 bounds 与 zoomFactor 严格一致。
 */
function computePanelMetricsForWorkArea(panelSize, workArea) {
  const normalizedSize = normalizePanelSize(panelSize);
  const requestedScale = PANEL_SIZE_SCALES[normalizedSize] || 1.0;
  const workW =
    workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : 1920;
  const workH =
    workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : 1080;
  const maxAllowedW = Math.max(1, workW * PANEL_WORKAREA_MAX_RATIO);
  const maxAllowedH = Math.max(1, workH * PANEL_WORKAREA_MAX_RATIO);
  const maxFitScale = Math.min(maxAllowedW / PANEL_WIDTH, maxAllowedH / PANEL_HEIGHT);
  const effectiveScale =
    requestedScale <= maxFitScale
      ? requestedScale
      : Math.max(0.1, Number(maxFitScale.toFixed(4)));
  const width = Math.round(PANEL_WIDTH * effectiveScale);
  const height = Math.round(PANEL_HEIGHT * effectiveScale);
  return {
    panelSize: normalizedSize,
    requestedScale,
    effectiveScale,
    width,
    height,
  };
}

function clampPanelBoundsToWorkArea(curBounds, targetWidth, targetHeight, workArea) {
  const work =
    workArea && typeof workArea === 'object'
      ? workArea
      : { x: 0, y: 0, width: 1920, height: 1080 };
  const safeW = Math.max(1, Math.round(targetWidth));
  const safeH = Math.max(1, Math.round(targetHeight));
  const minX = work.x + PANEL_MARGIN_PX;
  const maxX = Math.max(minX, work.x + work.width - safeW - PANEL_MARGIN_PX);
  const minY = work.y + PANEL_MARGIN_PX;
  const maxY = Math.max(minY, work.y + work.height - safeH - PANEL_MARGIN_PX);
  const rawX =
    curBounds && Number.isFinite(curBounds.x)
      ? curBounds.x
      : work.x + (work.width - safeW) / 2;
  const rawY =
    curBounds && Number.isFinite(curBounds.y)
      ? curBounds.y
      : work.y + (work.height - safeH) / 2;
  return {
    x: Math.min(maxX, Math.max(minX, Math.round(rawX))),
    y: Math.min(maxY, Math.max(minY, Math.round(rawY))),
    width: safeW,
    height: safeH,
  };
}

/**
 * Windows 安全改尺寸模式（复用 syncWindowToPrimaryDisplay 已验证流程）：
 * 临时 setResizable(true) -> setBounds -> finally { setResizable(false) }，并同步 setZoomFactor。
 */
function applyPanelWindowBoundsAndZoom(win, targetBounds, effectiveScale) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  const nextBounds = {
    x: Math.round(targetBounds.x),
    y: Math.round(targetBounds.y),
    width: Math.round(targetBounds.width),
    height: Math.round(targetBounds.height),
  };
  try {
    if (typeof win.setResizable === 'function') win.setResizable(true);
    win.setBounds(nextBounds, false);
  } finally {
    if (
      !(typeof win.isDestroyed === 'function' && win.isDestroyed()) &&
      typeof win.setResizable === 'function'
    ) {
      win.setResizable(false);
    }
  }
  if (
    !(typeof win.isDestroyed === 'function' && win.isDestroyed()) &&
    win.webContents &&
    typeof win.webContents.setZoomFactor === 'function'
  ) {
    win.webContents.setZoomFactor(effectiveScale);
  }
  return true;
}

/**
 * 计算独立控制面板弹出位置：按当前缩放后的 scaledWidth/scaledHeight 就近宠物/溜溜笛锚点弹出，
 * 并严格夹紧在当前主显示器 workArea 内。
 */
function computePanelWindowPosition(anchorInDisplay, options = null) {
  const opts = options && typeof options === 'object' ? options : null;
  const display =
    opts && opts.display
      ? opts.display
      : screen && typeof screen.getPrimaryDisplay === 'function'
      ? screen.getPrimaryDisplay()
      : { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const bounds = display.bounds;
  const work = display.workArea;
  const panelSize =
    opts && typeof opts.panelSize === 'string' ? normalizePanelSize(opts.panelSize) : getConfiguredPanelSize();
  const panelMetrics = computePanelMetricsForWorkArea(panelSize, work);
  const scaledWidth = panelMetrics.width;
  const scaledHeight = panelMetrics.height;

  const minX = work.x + PANEL_MARGIN_PX;
  const maxX = Math.max(minX, work.x + work.width - scaledWidth - PANEL_MARGIN_PX);
  const minY = work.y + PANEL_MARGIN_PX;
  const maxY = Math.max(minY, work.y + work.height - scaledHeight - PANEL_MARGIN_PX);

  let desiredX = Math.round(work.x + (work.width - scaledWidth) / 2);
  let desiredY = Math.round(work.y + (work.height - scaledHeight) / 2);

  if (
    anchorInDisplay &&
    typeof anchorInDisplay === 'object' &&
    Number.isFinite(anchorInDisplay.x) &&
    Number.isFinite(anchorInDisplay.y)
  ) {
    const screenAnchorX = bounds.x + anchorInDisplay.x;
    const screenAnchorY = bounds.y + anchorInDisplay.y;

    const rightCandidate = Math.round(screenAnchorX + PANEL_ANCHOR_GAP_PX);
    const leftCandidate = Math.round(screenAnchorX - scaledWidth - PANEL_ANCHOR_GAP_PX);

    if (rightCandidate <= maxX) {
      desiredX = rightCandidate;
    } else if (leftCandidate >= minX) {
      desiredX = leftCandidate;
    } else {
      desiredX = rightCandidate;
    }
    desiredY = Math.round(screenAnchorY - scaledHeight / 2);
  }

  return {
    x: Math.min(maxX, Math.max(minX, desiredX)),
    y: Math.min(maxY, Math.max(minY, desiredY)),
    width: scaledWidth,
    height: scaledHeight,
    effectiveScale: panelMetrics.effectiveScale,
    panelSize: panelMetrics.panelSize,
  };
}

function handleSetPanelSizeInMain(sizeValue, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : null;
  const nextSize = normalizePanelSize(sizeValue);
  if (opts && typeof opts.savePatch === 'function') {
    opts.savePatch({ panel_size: nextSize });
  } else {
    saveUserConfigPatch({ panel_size: nextSize });
  }

  const win = opts && 'panelWindow' in opts ? opts.panelWindow : panelWindow;
  const display =
    opts && opts.display
      ? opts.display
      : screen && typeof screen.getPrimaryDisplay === 'function'
      ? screen.getPrimaryDisplay()
      : { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const work = display.workArea;
  const metrics = computePanelMetricsForWorkArea(nextSize, work);

  if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    const openNow =
      opts && typeof opts.isPanelOpen === 'boolean'
        ? opts.isPanelOpen
        : isPanelOpen && (typeof win.isVisible !== 'function' || win.isVisible());
    let targetBounds;
    if (openNow && typeof win.getBounds === 'function') {
      targetBounds = clampPanelBoundsToWorkArea(win.getBounds(), metrics.width, metrics.height, work);
    } else {
      const anchor =
        opts && 'anchor' in opts
          ? opts.anchor
          : latestPanelState && latestPanelState.anchor
          ? latestPanelState.anchor
          : null;
      const pos = computePanelWindowPosition(anchor, { display, panelSize: nextSize });
      targetBounds = { x: pos.x, y: pos.y, width: pos.width, height: pos.height };
    }
    applyPanelWindowBoundsAndZoom(win, targetBounds, metrics.effectiveScale);
    return {
      ok: true,
      panelSize: nextSize,
      metrics,
      bounds: targetBounds,
    };
  }

  return {
    ok: true,
    panelSize: nextSize,
    metrics,
    bounds: null,
  };
}

function createPanelWindow() {
  if (panelWindow && !panelWindow.isDestroyed()) return panelWindow;

  const pos = computePanelWindowPosition(null);
  const win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: pos.width,
    height: pos.height,
    icon: getBabyPlumAppIconOnce(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'panel_preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    const display =
      screen && typeof screen.getPrimaryDisplay === 'function'
        ? screen.getPrimaryDisplay()
        : { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
    const metrics = computePanelMetricsForWorkArea(getConfiguredPanelSize(), display.workArea);
    if (win.webContents && typeof win.webContents.setZoomFactor === 'function') {
      win.webContents.setZoomFactor(metrics.effectiveScale);
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');

  win.on('focus', () => {
    clearPanelBlurRecheckTimer();
  });

  win.on('blur', () => {
    handlePanelBlurEvent();
  });

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hidePanelWindow('panel-close');
    }
  });

  win.on('hide', () => {
    clearPanelBlurRecheckTimer();
    isPanelOpen = false;
  });

  win.on('closed', () => {
    clearPanelBlurRecheckTimer();
    isPanelOpen = false;
    panelWindow = null;
  });

  win.loadFile(path.join(__dirname, 'panel.html'));
  panelWindow = win;
  return win;
}

function showPanelWindow(anchorInDisplay = null) {
  if (isQuitting) return false;
  const win = createPanelWindow();
  if (!win || win.isDestroyed()) return false;

  const wasAlreadyOpen = isPanelOpen && win.isVisible();
  const effectiveAnchor =
    anchorInDisplay && Number.isFinite(anchorInDisplay.x) && Number.isFinite(anchorInDisplay.y)
      ? anchorInDisplay
      : latestPanelState && latestPanelState.anchor
      ? latestPanelState.anchor
      : null;

  const pos = computePanelWindowPosition(effectiveAnchor);

  clearPanelBlurRecheckTimer();
  isPanelOpen = true;
  hasPanelBeenShown = true;
  panelShownAt = Date.now();

  // 面板打开期间强制主画布保持 THROUGH，严防抢焦点或锁死穿透，且绝不中断自主招式
  applyIgnoreMouseEvents(true, true, {
    forceNative: true,
    dragging: false,
    notifyRendererReason: 'panel-open',
  });

  pushPanelStateToWindow();

  try {
    applyPanelWindowBoundsAndZoom(win, pos, pos.effectiveScale);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.show();
    win.focus();
    if (typeof win.moveTop === 'function') {
      win.moveTop();
    }
  } catch (error) {
    isPanelOpen = false;
    console.warn('[main] 展示控制面板异常，已自动回滚状态:', error);
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: 'panel-show-error',
    });
    return false;
  }

  if (!wasAlreadyOpen && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.PLAY_UI_SFX, { name: 'paper_in', timestamp: Date.now() });
  }
  return true;
}

function openPanelWindow(anchorInDisplay = null) {
  return showPanelWindow(anchorInDisplay);
}

function hidePanelWindow(reason = 'panel-hide') {
  clearPanelBlurRecheckTimer();
  const wasOpen = isPanelOpen;
  isPanelOpen = false;

  if (
    panelWindow &&
    !panelWindow.isDestroyed() &&
    (panelWindow.isVisible() || (typeof panelWindow.isMinimized === 'function' && panelWindow.isMinimized()))
  ) {
    panelWindow.hide();
  }

  if (wasOpen && !isQuitting) {
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: reason,
      forcePollResync: true,
    });
    if (mainWindow && !mainWindow.isDestroyed() && reason !== 'app-quit' && reason !== 'panel-quit') {
      mainWindow.webContents.send(CHANNELS.PLAY_UI_SFX, { name: 'paper_out', timestamp: Date.now() });
    }
  }
}

// ======================== 原生右键菜单（兼容保留）与动态系统托盘 ========================

function sendContextAction(action, value) {
  if (action === 'flute:collapse' || action === 'quit') {
    const stopReason = action === 'quit' ? 'window_quit' : 'flute_collapse';
    if (devCardShowcaseController.isRunning()) {
      devCardShowcaseController.stop(stopReason, { notifyRenderer: false });
    }
    if (devPillShowcaseController.isRunning()) {
      devPillShowcaseController.stop(stopReason, { notifyRenderer: false });
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNELS.CONTEXT_MENU_ACTION, {
      action,
      value,
      timestamp: Date.now(),
    });
  }
}

function popupNativeContextMenu(descriptor, deps = null) {
  const menuApi = deps && deps.Menu ? deps.Menu : Menu;
  const targetWin = deps && 'window' in deps ? deps.window : mainWindow;
  const stateBag = deps && deps.state ? deps.state : null;
  const onRecover = deps && typeof deps.onRecover === 'function' ? deps.onRecover : null;

  const currentlyOpen = stateBag ? Boolean(stateBag.isContextMenuOpen) : isContextMenuOpen;
  if (isQuitting || currentlyOpen || !targetWin || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())) {
    return false;
  }

  const scale = descriptor && VALID_SCALES.includes(descriptor.scale) ? descriptor.scale : 2;
  const muted = descriptor && typeof descriptor.muted === 'boolean' ? descriptor.muted : false;
  const isSpared = Boolean(descriptor && descriptor.isSpared);
  const pomodoroRunning = Boolean(descriptor && descriptor.pomodoroRunning);
  const pomodoroMode =
    descriptor && typeof descriptor.pomodoroMode === 'string' ? descriptor.pomodoroMode : null;
  const timerLabel =
    pomodoroRunning && descriptor && descriptor.pomodoroRemainingText
      ? `定时（${descriptor.pomodoroRemainingText}）`
      : '定时';

  const template = [
    {
      label: '打开控制面板',
      click: () => showPanelWindow(null),
    },
    { type: 'separator' },
    {
      label: '体型倍率',
      submenu: VALID_SCALES.map((val) => ({
        label: `${val}x`,
        type: 'radio',
        checked: scale === val,
        click: () => sendContextAction('scale:set', val),
      })),
    },
    {
      label: '静音',
      type: 'checkbox',
      checked: muted,
      click: (item) => sendContextAction('mute:set', Boolean(item.checked)),
    },
    {
      label: timerLabel,
      submenu: [
        {
          label: '10秒（测试用）',
          type: 'radio',
          checked: pomodoroRunning && pomodoroMode === 'test',
          click: () => sendContextAction('pomodoro:start', 'test'),
        },
        {
          label: '25分钟',
          type: 'radio',
          checked: pomodoroRunning && pomodoroMode === '25m',
          click: () => sendContextAction('pomodoro:start', '25m'),
        },
        {
          label: '45分钟',
          type: 'radio',
          checked: pomodoroRunning && pomodoroMode === '45m',
          click: () => sendContextAction('pomodoro:start', '45m'),
        },
        { type: 'separator' },
        {
          label: '取消',
          enabled: pomodoroRunning,
          click: () => sendContextAction('pomodoro:cancel', null),
        },
      ],
    },
    { type: 'separator' },
    isSpared
      ? {
          label: '吹响溜溜笛（召回）',
          click: () => sendContextAction('flute:summon', null),
        }
      : {
          label: '放过它（和平收起）',
          click: () => sendContextAction('flute:collapse', null),
        },
    {
      label: '重置位置到屏幕中央',
      click: () => sendContextAction('reset-position', null),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => sendContextAction('quit', null),
    },
  ];

  const setOpen = (val) => {
    if (stateBag) {
      stateBag.isContextMenuOpen = Boolean(val);
    } else {
      isContextMenuOpen = Boolean(val);
    }
  };

  setOpen(true);
  if (!stateBag) {
    isDraggingActive = false;
  }

  try {
    const menu = menuApi.buildFromTemplate(template);
    menu.popup({
      window: targetWin,
      callback: () => {
        setOpen(false);
        if (onRecover) {
          onRecover('context-menu-close');
        } else {
          applyIgnoreMouseEvents(true, true, {
            forceNative: true,
            dragging: false,
            notifyRendererReason: 'context-menu-close',
          });
        }
      },
    });
    return true;
  } catch (error) {
    setOpen(false);
    console.warn('[main] 原生右键菜单弹出异常，已自动复位穿透态:', error);
    if (onRecover) {
      onRecover('context-menu-error');
    } else {
      applyIgnoreMouseEvents(true, true, {
        forceNative: true,
        dragging: false,
        notifyRendererReason: 'context-menu-error',
      });
    }
    return false;
  }
}

function resolveUserRawAssetsDir(deps = null) {
  const env = deps && deps.env ? deps.env : process.env;
  const appApi = deps && 'app' in deps ? deps.app : app;
  const rootDir = deps && typeof deps.appRootDir === 'string' ? deps.appRootDir : __dirname;

  if (env && typeof env.BABY_PLUM_DATA_DIR === 'string' && env.BABY_PLUM_DATA_DIR.trim().length > 0) {
    return path.join(path.resolve(env.BABY_PLUM_DATA_DIR.trim()), 'assets', 'raw');
  }
  if (appApi && typeof appApi.getPath === 'function') {
    try {
      const userDataDir = appApi.getPath('userData');
      if (typeof userDataDir === 'string' && userDataDir.trim().length > 0) {
        return path.join(path.resolve(userDataDir.trim()), 'assets', 'raw');
      }
    } catch (_error) {
      /* 回退应用目录 */
    }
  }
  return path.join(rootDir, 'assets', 'raw');
}

const RAW_ASSETS_README_FILENAME = '素材放置说明.txt';
const RAW_ASSETS_README_CONTENT = [
  '糖梅宝宝桌宠 · 外置素材目录说明',
  '==================================',
  '将《以撒的结合》原版解包素材（如 babyplum.png、fonts/、gfx/、sfx/ 等）',
  '放入当前目录后，完全退出并重启「糖梅宝宝桌宠」即可自动加载生效。',
  '',
  '提示：本目录位于用户数据目录中，后续覆盖升级或卸载重装不会删除您已放入的素材。',
  '',
].join('\r\n');

function dirHasVisibleFiles(dirPath, fsApi = fs) {
  if (typeof dirPath !== 'string' || dirPath.trim().length === 0) return false;
  try {
    if (!fsApi.existsSync(dirPath)) return false;
    const stat = fsApi.statSync(dirPath);
    if (!stat.isDirectory()) return false;
  } catch (_error) {
    return false;
  }

  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fsApi.readdirSync(current, { withFileTypes: true });
    } catch (_error) {
      continue;
    }
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry || !entry.name || entry.name.startsWith('.')) continue;
      if (entry.isFile()) return true;
      if (entry.isDirectory()) {
        stack.push(path.join(current, entry.name));
      }
    }
  }
  return false;
}

function openExternalRawAssetsDir(deps = null) {
  const fsApi = deps && deps.fs ? deps.fs : fs;
  const shellApi = deps && 'shell' in deps ? deps.shell : shell;
  const appApi = deps && 'app' in deps ? deps.app : app;
  const rootDir = deps && typeof deps.appRootDir === 'string' ? deps.appRootDir : __dirname;
  const isPackaged = Boolean(appApi && appApi.isPackaged);
  const l1Dir = resolveUserRawAssetsDir(deps);
  const l3Dir = path.join(rootDir, 'assets', 'raw');

  let targetDir = l1Dir;
  let tier = 'L1';
  let readmeCreated = false;

  if (!isPackaged) {
    if (!dirHasVisibleFiles(l1Dir, fsApi) && dirHasVisibleFiles(l3Dir, fsApi)) {
      targetDir = l3Dir;
      tier = 'L3';
    } else {
      try {
        fsApi.mkdirSync(l1Dir, { recursive: true });
      } catch (error) {
        console.warn('[main] 创建外置素材目录失败:', error);
        return { ok: false, dir: l1Dir, tier: 'L1', readmeCreated: false, reason: 'mkdir_failed' };
      }
    }
  } else {
    try {
      fsApi.mkdirSync(l1Dir, { recursive: true });
    } catch (error) {
      console.warn('[main] 创建外置素材目录失败:', error);
      return { ok: false, dir: l1Dir, tier: 'L1', readmeCreated: false, reason: 'mkdir_failed' };
    }
    if (!dirHasVisibleFiles(l1Dir, fsApi)) {
      const readmePath = path.join(l1Dir, RAW_ASSETS_README_FILENAME);
      try {
        fsApi.writeFileSync(readmePath, RAW_ASSETS_README_CONTENT, 'utf8');
        readmeCreated = true;
      } catch (error) {
        console.warn('[main] 写入素材放置说明失败:', error);
      }
    }
  }

  if (!shellApi || typeof shellApi.openPath !== 'function') {
    return { ok: false, dir: targetDir, tier, readmeCreated, reason: 'shell_unavailable' };
  }
  try {
    const res = shellApi.openPath(targetDir);
    if (res && typeof res.catch === 'function') {
      res.catch((err) => console.warn('[main] 打开外置素材目录失败:', err));
    }
    return { ok: true, dir: targetDir, tier, readmeCreated };
  } catch (error) {
    console.warn('[main] 打开外置素材目录失败:', error);
    return { ok: false, dir: targetDir, tier, readmeCreated, reason: 'open_failed' };
  }
}

function showTrayBalloonSafe(trayApi, ok, content) {
  if (!trayApi || typeof trayApi.displayBalloon !== 'function') return false;
  try {
    if (typeof trayApi.isDestroyed === 'function' && trayApi.isDestroyed()) return false;
    trayApi.displayBalloon({
      iconType: ok ? 'info' : 'warning',
      title: '糖梅宝宝桌宠',
      content,
    });
    return true;
  } catch (_error) {
    return false;
  }
}

function createDesktopShortcut(deps = null) {
  const platform = deps && typeof deps.platform === 'string' ? deps.platform : process.platform;
  if (platform !== 'win32') {
    return { ok: false, reason: 'non_windows' };
  }
  const appApi = deps && 'app' in deps ? deps.app : app;
  const shellApi = deps && 'shell' in deps ? deps.shell : shell;
  const fsApi = deps && deps.fs ? deps.fs : fs;
  const trayApi = deps && 'tray' in deps ? deps.tray : tray;
  const rootDir = deps && typeof deps.appRootDir === 'string' ? deps.appRootDir : __dirname;
  const execPath = deps && typeof deps.execPath === 'string' ? deps.execPath : process.execPath;

  if (!shellApi || typeof shellApi.writeShortcutLink !== 'function') {
    console.warn('[main] 创建桌面快捷方式失败: shell.writeShortcutLink 不可用');
    showTrayBalloonSafe(trayApi, false, '创建桌面快捷方式失败：系统接口不可用');
    return { ok: false, reason: 'unsupported' };
  }
  if (!appApi || typeof appApi.getPath !== 'function') {
    console.warn('[main] 创建桌面快捷方式失败: 无法解析桌面路径');
    showTrayBalloonSafe(trayApi, false, '创建桌面快捷方式失败：无法定位桌面目录');
    return { ok: false, reason: 'no_desktop_dir' };
  }

  let desktopDir;
  try {
    desktopDir = appApi.getPath('desktop');
  } catch (_error) {
    desktopDir = '';
  }
  if (typeof desktopDir !== 'string' || desktopDir.trim().length === 0) {
    console.warn('[main] 创建桌面快捷方式失败: 桌面目录为空');
    showTrayBalloonSafe(trayApi, false, '创建桌面快捷方式失败：未找到桌面目录');
    return { ok: false, reason: 'no_desktop_dir' };
  }

  const isPackaged = Boolean(appApi.isPackaged);
  const shortcutPath = path.join(desktopDir, '糖梅宝宝桌宠.lnk');

  let iconPath = execPath;
  if (!isPackaged) {
    const devIcoPath = path.join(rootDir, 'build', 'icon.ico');
    try {
      if (fsApi.existsSync(devIcoPath) && fsApi.statSync(devIcoPath).isFile()) {
        iconPath = devIcoPath;
      }
    } catch (_error) {
      /* 图标探测异常时安全回退 process.execPath */
    }
  }

  const options = {
    target: execPath,
    cwd: isPackaged ? path.dirname(execPath) : rootDir,
    description: '糖梅宝宝桌宠',
    icon: iconPath,
    iconIndex: 0,
  };
  if (!isPackaged) {
    options.args = `"${rootDir}"`;
  }

  try {
    // 必须使用 'create'（SHORTCUT_CREATE_ALWAYS）：不存在时新建、已存在时覆盖；'replace' 在目标缺失时会静默失败返回 false
    const ok = Boolean(shellApi.writeShortcutLink(shortcutPath, 'create', options));
    if (!ok) {
      console.warn('[main] 创建桌面快捷方式失败（writeShortcutLink 返回 false）:', {
        shortcutPath,
        isPackaged,
        options,
      });
      showTrayBalloonSafe(trayApi, false, '创建桌面快捷方式失败，请检查桌面写入权限');
      return { ok: false, shortcutPath, options, reason: 'write_returned_false' };
    }
    showTrayBalloonSafe(trayApi, true, '已创建桌面快捷方式');
    return { ok: true, shortcutPath, options };
  } catch (error) {
    console.warn('[main] 创建桌面快捷方式失败:', { shortcutPath, isPackaged, options, error });
    showTrayBalloonSafe(trayApi, false, '创建桌面快捷方式失败，请稍后重试');
    return { ok: false, shortcutPath, options, reason: 'write_failed' };
  }
}

function buildTrayMenuTemplate(options = {}) {
  const spared = Boolean(options.spared);
  const muted = Boolean(options.muted);
  const autoStart = options.autoStart !== undefined ? Boolean(options.autoStart) : true;
  const platform = typeof options.platform === 'string' ? options.platform : process.platform;
  const onOpenPanel = typeof options.onOpenPanel === 'function' ? options.onOpenPanel : () => openPanelWindow(null);
  const onSummon = typeof options.onSummon === 'function' ? options.onSummon : () => sendContextAction('flute:summon', null);
  const onResetPosition =
    typeof options.onResetPosition === 'function'
      ? options.onResetPosition
      : () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(CHANNELS.RESET_POSITION, { timestamp: Date.now() });
          }
        };
  const onMuteToggle =
    typeof options.onMuteToggle === 'function'
      ? options.onMuteToggle
      : (checked) => sendContextAction('mute:set', Boolean(checked));
  const onAutoStartToggle =
    typeof options.onAutoStartToggle === 'function'
      ? options.onAutoStartToggle
      : (checked) => setAutoStartInMain(Boolean(checked));
  const onOpenRawDir =
    typeof options.onOpenRawDir === 'function' ? options.onOpenRawDir : () => openExternalRawAssetsDir();
  const onImportAssets =
    typeof options.onImportAssets === 'function'
      ? options.onImportAssets
      : () => triggerIsaacAssetImport({ source: 'tray' });
  const onCreateShortcut =
    typeof options.onCreateShortcut === 'function' ? options.onCreateShortcut : () => createDesktopShortcut();
  const onQuit = typeof options.onQuit === 'function' ? options.onQuit : () => quitCleanly();

  const items = [
    {
      label: '打开控制面板',
      click: () => onOpenPanel(),
    },
  ];

  if (spared) {
    items.push({
      label: '吹响溜溜笛（召回）',
      click: () => onSummon(),
    });
  }

  items.push(
    {
      label: '重置位置到屏幕中央',
      click: () => onResetPosition(),
    },
    {
      label: '静音',
      type: 'checkbox',
      checked: muted,
      click: (item) => onMuteToggle(Boolean(item && item.checked)),
    },
    {
      label: '开机自启动',
      type: 'checkbox',
      checked: autoStart,
      click: (item) => onAutoStartToggle(Boolean(item && item.checked)),
    },
    { type: 'separator' },
    {
      label: '打开素材目录',
      click: () => onOpenRawDir(),
    },
    {
      label: '导入以撒素材',
      click: () => onImportAssets(),
    }
  );

  if (platform === 'win32') {
    items.push({
      label: '创建桌面快捷方式',
      click: () => onCreateShortcut(),
    });
  }

  items.push(
    { type: 'separator' },
    {
      label: '退出',
      click: () => onQuit(),
    }
  );

  return items;
}

function rebuildTrayMenu(spared = isTraySpared, muted = isTrayMuted, autoStart = isTrayAutoStart) {
  isTraySpared = Boolean(spared);
  isTrayMuted = Boolean(muted);
  isTrayAutoStart = Boolean(autoStart);
  if (!tray || tray.isDestroyed()) return;

  const items = buildTrayMenuTemplate({
    spared: isTraySpared,
    muted: isTrayMuted,
    autoStart: isTrayAutoStart,
  });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// ======================== 全屏锁定窗口、托盘与 F9 热键 ========================

function syncWindowToPrimaryDisplay() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const { bounds } = screen.getPrimaryDisplay();
  const cur = mainWindow.getBounds();
  if (
    cur.x === bounds.x &&
    cur.y === bounds.y &&
    cur.width === bounds.width &&
    cur.height === bounds.height
  ) {
    ensureMainWindowToolWindowStyle(mainWindow);
    return;
  }

  try {
    mainWindow.setResizable(true);
    mainWindow.setMovable(true);
    mainWindow.setBounds(
      {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
      false
    );
  } finally {
    if (!mainWindow.isDestroyed()) {
      mainWindow.setResizable(false);
      mainWindow.setMovable(false);
      ensureMainWindowToolWindowStyle(mainWindow);
    }
  }
}

function createMainWindow() {
  const { bounds } = screen.getPrimaryDisplay();

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    icon: getBabyPlumAppIconOnce(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting || win.isDestroyed()) return;
    const reason = details && details.reason ? details.reason : 'unknown';
    console.warn(`[main] 主窗渲染进程异常退出 (reason=${reason})，正在复位穿透状态并尝试自愈...`);
    isContextMenuOpen = false;
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      forcePollResync: true,
    });
    const decision = shouldReloadAfterRendererGone(rendererRecoveryTimestamps, Date.now());
    rendererRecoveryTimestamps = decision.nextTimestamps;
    if (decision.allowed) {
      try {
        win.loadFile(path.join(__dirname, 'index.html'));
      } catch (error) {
        console.warn('[main] 主窗渲染进程自愈重载失败:', error);
      }
    } else {
      console.warn('[main] 主窗渲染进程 60 秒内自愈重载次数已达上限，已停止自动重载防死循环。');
    }
  });

  win.webContents.on('unresponsive', () => {
    if (isQuitting || win.isDestroyed()) return;
    console.warn('[main] 主窗渲染进程无响应，已强制复位为鼠标穿透防止桌面卡死。');
    isContextMenuOpen = false;
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: 'renderer-unresponsive',
      forcePollResync: true,
    });
  });

  // 仅在窗口初始化时设定一次顶层合成级别，运行期绝不反复重设 setAlwaysOnTop 引发 DWM 重排
  win.setAlwaysOnTop(true, 'screen-saver');
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch (_error) {
    /* 部分平台/系统版本不支持该选项时忽略 */
  }

  currentIgnoreMouse = true;
  currentIgnoreForward = true;
  win.setIgnoreMouseEvents(true, { forward: true });
  ensureMainWindowToolWindowStyle(win);

  win.once('ready-to-show', () => {
    presentMainWindowOnReady(win);
  });

  win.on('show', () => {
    handleSystemResumeOrRecover('system-resume');
  });

  win.on('restore', () => {
    handleSystemResumeOrRecover('system-resume');
  });

  win.on('blur', () => {
    isContextMenuOpen = false;
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: 'window-blur',
      forcePollResync: true,
    });
  });

  win.on('close', () => {
    isContextMenuOpen = false;
  });

  win.on('closed', () => {
    isContextMenuOpen = false;
    stopCaptureWatchdog();
    stopThroughCursorPoll();
    stopParchmentOutsideClickMonitor();
    isParchmentVisible = false;
    mainWindow = null;
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  mainWindow = win;
}

function showMainWindowNow(win) {
  if (isQuitting || !win || win.isDestroyed()) return false;
  syncWindowToPrimaryDisplay();
  if (!currentIgnoreMouse) {
    applyIgnoreMouseEvents(true, true, { dragging: false });
  }
  ensureMainWindowToolWindowStyle(win);
  win.showInactive();
  ensureMainWindowToolWindowStyle(win);
  startThroughCursorPoll();
  isMainWindowShown = true;
  try {
    win.webContents.send(CHANNELS.MAIN_WINDOW_SHOWN, { timestamp: Date.now() });
  } catch (_error) {
    /* 忽略发送异常 */
  }
  return true;
}

function presentMainWindowOnReady(win, deps = null) {
  const isPackaged = deps && 'isPackaged' in deps ? Boolean(deps.isPackaged) : Boolean(app && app.isPackaged);
  const argv = deps && Array.isArray(deps.argv) ? deps.argv : process.argv;
  const showFn = deps && typeof deps.showNow === 'function' ? deps.showNow : () => showMainWindowNow(win);
  const scheduleFn =
    deps && typeof deps.setTimeout === 'function'
      ? deps.setTimeout
      : (cb, ms) => {
          if (autoStartDelayTimer !== null) clearTimeout(autoStartDelayTimer);
          autoStartDelayTimer = setTimeout(() => {
            autoStartDelayTimer = null;
            cb();
          }, ms);
          return autoStartDelayTimer;
        };

  if (remindersCore.shouldDelayAutoStartShow({ isPackaged, argv })) {
    scheduleFn(() => {
      if (!isQuitting) showFn();
    }, remindersCore.AUTOSTART_SHOW_DELAY_MS);
    return { delayed: true, delayMs: remindersCore.AUTOSTART_SHOW_DELAY_MS };
  }
  showFn();
  return { delayed: false, delayMs: 0 };
}

function createTray() {
  const icon = getSkinTrayIcon(currentTraySkin);
  tray = new Tray(icon);
  tray.setToolTip('糖梅宝宝桌宠');
  rebuildTrayMenu(false, isTrayMuted, isTrayAutoStart);
}

/**
 * 双保险调试门控：仅未打包开发态（!app.isPackaged）且显式设置 BABY_PLUM_ENABLE_DEV_TRIGGERS=1 时放行。
 * 正式打包 .exe（app.isPackaged === true）下，即便外部强行注入环境变量也绝对关闭所有调试热键与本地端口。
 */
function isDevTriggersAllowed(options = null) {
  const packaged =
    options && typeof options === 'object' && 'isPackaged' in options
      ? Boolean(options.isPackaged)
      : Boolean(app && app.isPackaged);
  const env = options && options.env && typeof options.env === 'object' ? options.env : process.env;
  return !packaged && Boolean(env && env.BABY_PLUM_ENABLE_DEV_TRIGGERS === '1');
}

function resolveDevTriggerPort(env = process.env) {
  const raw = env && typeof env.BABY_PLUM_DEV_TRIGGER_PORT === 'string' ? env.BABY_PLUM_DEV_TRIGGER_PORT.trim() : '';
  if (raw) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return DEV_TRIGGER_DEFAULT_PORT;
}

/**
 * 整点报时 / 久坐提醒真实生产守卫调试触发器（Shift+F8、Alt+F8 与 127.0.0.1 HTTP 复用同一守卫链路）。
 * 严格经过：!app.isPackaged 双保险 -> 开关/静音/溜溜笛饶恕态 -> isFullscreenAppActive({ force: true })，
 * 通过则派发真实 CHANNELS.REMINDER_HOURLY / CHANNELS.REMINDER_SEDENTARY。
 */
function dispatchDevReminderTrigger(type, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'dev-trigger';
  const accelerator = typeof opts.accelerator === 'string' ? opts.accelerator : '';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;

  if (!isDevTriggersAllowed(opts)) {
    const blockedRes = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: typeof type === 'string' ? type : '',
      channel: null,
      reason: 'dev_triggers_disabled',
      source,
      accelerator,
      timestamp: nowMs,
    };
    return blockedRes;
  }

  const normalizedType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if (normalizedType !== 'hourly' && normalizedType !== 'sedentary') {
    return {
      ok: false,
      dispatched: false,
      blocked: true,
      statusCode: 400,
      type: normalizedType,
      channel: null,
      reason: 'invalid_type',
      allowed: ['hourly', 'sedentary'],
      source,
      accelerator,
      timestamp: nowMs,
    };
  }

  const channel = normalizedType === 'hourly' ? CHANNELS.REMINDER_HOURLY : CHANNELS.REMINDER_SEDENTARY;
  const cfg =
    opts.config && typeof opts.config === 'object'
      ? sanitizeBusinessConfig(opts.config)
      : latestConfigCache || loadUserConfig();
  const muted = 'muted' in opts ? Boolean(opts.muted) : Boolean(cfg.muted || isTrayMuted);
  const spared = 'spared' in opts ? Boolean(opts.spared) : Boolean(isTraySpared);
  const toggleEnabled =
    normalizedType === 'hourly'
      ? cfg.hourlyChimeEnabled !== false
      : cfg.sedentaryReminderEnabled !== false;

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const quitting = 'isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting;

  let fullscreenPaused = false;
  let qunsState = null;
  let fgDiag = null;
  if (typeof opts.isFullscreenAppActive === 'function') {
    fullscreenPaused = Boolean(opts.isFullscreenAppActive({ force: true }));
  } else {
    const fsStatus = getFullscreenStatusCached({
      force: true,
      nowMs,
      deps: opts.fullscreenDeps || null,
    });
    fullscreenPaused = Boolean(fsStatus && fsStatus.fullscreenPaused);
    qunsState = fsStatus ? fsStatus.qunsState : null;
    fgDiag = fsStatus ? fsStatus.fgDiag || null : null;
  }

  const guards = {
    toggleEnabled,
    muted,
    spared,
    fullscreenPaused,
    qunsState,
    fgDiag,
  };

  let blockedReason = null;
  if (quitting || !targetWindow || (typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed())) {
    blockedReason = 'window_unavailable';
  } else if (!toggleEnabled) {
    blockedReason = normalizedType === 'hourly' ? 'hourly_disabled' : 'sedentary_disabled';
  } else if (muted) {
    blockedReason = 'muted';
  } else if (spared) {
    blockedReason = 'spared';
  } else if (fullscreenPaused) {
    blockedReason = 'fullscreen_paused';
  }

  if (blockedReason) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: normalizedType,
      channel,
      reason: blockedReason,
      source,
      accelerator,
      guards,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] reminder:${normalizedType} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const payload =
    normalizedType === 'hourly'
      ? {
          type: 'hourly',
          hourKey: remindersCore.formatLocalHourKey(nowMs),
          label: remindersCore.formatHourLabel(nowMs),
          timestamp: nowMs,
          fullscreenPaused: false,
          source: 'dev-trigger',
        }
      : {
          type: 'sedentary',
          label: '动一动~',
          activeSeconds: remindersCore.SEDENTARY_MIN_SEC,
          thresholdSeconds: remindersCore.SEDENTARY_MIN_SEC,
          timestamp: nowMs,
          fullscreenPaused: false,
          source: 'dev-trigger',
        };

  targetWindow.webContents.send(channel, payload);

  const okRes = {
    ok: true,
    dispatched: true,
    blocked: false,
    type: normalizedType,
    channel,
    reason: 'dispatched',
    source,
    accelerator,
    payload,
    guards,
    timestamp: nowMs,
  };
  logFn(`[dev-trigger] reminder:${normalizedType} (${source}) OK: ${JSON.stringify({ channel, label: payload.label, guards })}`);
  return okRes;
}

const DEV_TAROT_ROMAN_TO_UPRIGHT_ID = Object.freeze({
  I: 2,
  II: 3,
  III: 4,
  IV: 5,
  V: 6,
  VI: 7,
  VII: 8,
  VIII: 9,
  IX: 10,
  X: 11,
  XI: 12,
  XII: 13,
  XIII: 14,
  XIV: 15,
  XV: 16,
  XVI: 17,
  XVII: 18,
  XVIII: 19,
  XIX: 20,
  XX: 21,
  XXI: 22,
});

const DEV_VALID_SPECIAL_DROP_KINDS = Object.freeze(['heart_red', 'heart_soul', 'key']);

/**
 * 解析开发态定向刷卡参数（支持正位 ID 1..22、逆位 ID 56..77、罗马编号 I..XXI 及逆位后缀 ?/r 或 reversed=1）。
 * 非法或越界值严格返回 null。
 */
function resolveDevTarotCardId(rawCardId, rawReversed = null) {
  if (rawCardId === null || rawCardId === undefined) return null;
  const text = String(rawCardId).trim();
  if (!text) return null;
  const forceRevParam =
    rawReversed === true ||
    rawReversed === 1 ||
    rawReversed === '1' ||
    String(rawReversed || '').trim().toLowerCase() === 'true';

  // 1. 纯数字（正位 1..22 或逆位 56..77）
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    if (n >= pocketCatalogCore.TAROT_UPRIGHT_MIN_ID && n <= pocketCatalogCore.TAROT_UPRIGHT_MAX_ID) {
      return forceRevParam ? { cardId: n + 55, reversed: true } : { cardId: n, reversed: false };
    }
    if (n >= pocketCatalogCore.TAROT_REVERSE_MIN_ID && n <= pocketCatalogCore.TAROT_REVERSE_MAX_ID) {
      return { cardId: n, reversed: true };
    }
    return null;
  }

  // 2. 数字加逆位后缀（如 14? / 14r / 0?）
  const numRevMatch = /^(\d+)([?？rR])$/.exec(text);
  if (numRevMatch) {
    const n = Number(numRevMatch[1]);
    if (n === 0) return { cardId: 56, reversed: true };
    if (n >= pocketCatalogCore.TAROT_UPRIGHT_MIN_ID && n <= pocketCatalogCore.TAROT_UPRIGHT_MAX_ID) {
      return { cardId: n + 55, reversed: true };
    }
    return null;
  }

  // 3. 罗马编号（如 XVII / XVII? / XIII）
  const upper = text.replace(/？/g, '?').toUpperCase();
  const hasRevSuffix = upper.endsWith('?');
  const romanKey = hasRevSuffix ? upper.slice(0, -1).trim() : upper;
  if (Object.prototype.hasOwnProperty.call(DEV_TAROT_ROMAN_TO_UPRIGHT_ID, romanKey)) {
    const uprightId = DEV_TAROT_ROMAN_TO_UPRIGHT_ID[romanKey];
    const isRev = hasRevSuffix || forceRevParam;
    return isRev ? { cardId: uprightId + 55, reversed: true } : { cardId: uprightId, reversed: false };
  }

  return null;
}

function dispatchDevCardTrigger(rawCardId, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'card',
      reason: 'dev_triggers_disabled',
      source,
      statusCode: 403,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] card (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const resolved = resolveDevTarotCardId(rawCardId, opts.reversed);
  if (!resolved) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: false,
      type: 'card',
      cardId: rawCardId === undefined || rawCardId === null ? '' : String(rawCardId),
      reason: 'invalid_card_id',
      source,
      statusCode: 400,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] card (${source}) INVALID: ${JSON.stringify(res)}`);
    return res;
  }

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const quitting = 'isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting;
  const spared = 'spared' in opts ? Boolean(opts.spared) : Boolean(latestPanelState && latestPanelState.spared);

  if (quitting || !targetWindow || (typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed())) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'card',
      cardId: resolved.cardId,
      reversed: resolved.reversed,
      reason: 'window_unavailable',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] card#${resolved.cardId} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  if (spared) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'card',
      cardId: resolved.cardId,
      reversed: resolved.reversed,
      reason: 'spared',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] card#${resolved.cardId} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const payload = {
    kind: 'tarot_card_specific',
    cardId: resolved.cardId,
    reversed: resolved.reversed,
    accelerator: source,
    source,
    timestamp: nowMs,
  };
  targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, payload);

  const okRes = {
    ok: true,
    dispatched: true,
    blocked: false,
    type: 'card',
    cardId: resolved.cardId,
    reversed: resolved.reversed,
    channel: CHANNELS.DEV_TRIGGER,
    reason: 'dispatched',
    source,
    timestamp: nowMs,
  };
  logFn(
    `[dev-trigger] card#${resolved.cardId} (${resolved.reversed ? 'reverse' : 'upright'}) (${source}) OK: ${JSON.stringify(okRes)}`
  );
  return okRes;
}

function dispatchDevSpecialDropTrigger(rawKind, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'special_drop',
      reason: 'dev_triggers_disabled',
      source,
      statusCode: 403,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] special_drop (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const kind = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : '';
  if (!DEV_VALID_SPECIAL_DROP_KINDS.includes(kind)) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: false,
      type: 'special_drop',
      kind,
      reason: 'invalid_special_drop_kind',
      source,
      statusCode: 400,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] special_drop (${source}) INVALID: ${JSON.stringify(res)}`);
    return res;
  }

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const quitting = 'isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting;
  const spared = 'spared' in opts ? Boolean(opts.spared) : Boolean(latestPanelState && latestPanelState.spared);

  if (quitting || !targetWindow || (typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed())) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'special_drop',
      kind,
      reason: 'window_unavailable',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] special_drop:${kind} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  if (spared) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'special_drop',
      kind,
      reason: 'spared',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] special_drop:${kind} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const payload = {
    kind: 'special_drop',
    dropKind: kind,
    fromCard: true,
    accelerator: source,
    source,
    timestamp: nowMs,
  };
  targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, payload);

  const okRes = {
    ok: true,
    dispatched: true,
    blocked: false,
    type: 'special_drop',
    kind,
    channel: CHANNELS.DEV_TRIGGER,
    reason: 'dispatched',
    source,
    timestamp: nowMs,
  };
  logFn(`[dev-trigger] special_drop:${kind} (${source}) OK: ${JSON.stringify(okRes)}`);
  return okRes;
}

const DEV_CHEST_KIND_MAP = Object.freeze({
  normal: 'chest_normal',
  chest_normal: 'chest_normal',
  golden: 'chest_golden',
  locked: 'chest_golden',
  chest_golden: 'chest_golden',
});

/**
 * 开发态箱子定向触发口（仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 放行）：
 *   GET /dev/trigger?type=chest&kind=normal|golden
 */
function dispatchDevChestTrigger(rawKind, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'chest',
      reason: 'dev_triggers_disabled',
      source,
      statusCode: 403,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] chest (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const normalizedInput = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : '';
  const mappedKind = DEV_CHEST_KIND_MAP[normalizedInput] || '';
  if (!mappedKind) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: false,
      type: 'chest',
      kind: normalizedInput,
      reason: 'invalid_chest_kind',
      source,
      statusCode: 400,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] chest (${source}) INVALID: ${JSON.stringify(res)}`);
    return res;
  }

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const quitting = 'isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting;
  const spared = 'spared' in opts ? Boolean(opts.spared) : Boolean(latestPanelState && latestPanelState.spared);

  if (quitting || !targetWindow || (typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed())) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'chest',
      kind: mappedKind,
      reason: 'window_unavailable',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] chest:${mappedKind} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  if (spared) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'chest',
      kind: mappedKind,
      reason: 'spared',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] chest:${mappedKind} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const payload = {
    kind: mappedKind,
    bypassKindCap: true,
    accelerator: source,
    source,
    timestamp: nowMs,
  };
  targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, payload);

  const okRes = {
    ok: true,
    dispatched: true,
    blocked: false,
    type: 'chest',
    kind: mappedKind,
    channel: CHANNELS.DEV_TRIGGER,
    reason: 'dispatched',
    source,
    timestamp: nowMs,
  };
  logFn(`[dev-trigger] chest:${mappedKind} (${source}) OK: ${JSON.stringify(okRes)}`);
  return okRes;
}

const DEV_CARD_SHOWCASE_DEFAULT_INTERVAL_MS = 5000;
const DEV_CARD_SHOWCASE_MIN_INTERVAL_MS = 1000;
const DEV_CARD_SHOWCASE_MAX_INTERVAL_MS = 30000;
const DEV_CARD_SHOWCASE_TOTAL = cardEffectsCore.ALL_TAROT_CARD_IDS.length;

/**
 * 开发态「每 5 秒自动巡演 44 张塔罗牌」控制器（严格双保险门控：仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 允许）。
 * 支持自定义 intervalMs(1000..30000) / start(1..44)、一键 showcase_stop、切牌前通知渲染端清场、以及溜溜笛收起/退出自动停表防泄漏。
 */
function createDevCardShowcaseController() {
  let active = false;
  let timer = null;
  let runId = 0;
  let currentStep = 0;
  let currentIntervalMs = DEV_CARD_SHOWCASE_DEFAULT_INTERVAL_MS;
  let clearTimerFn = clearTimeout;
  let activeTargetWindow = null;
  let activeStatusEmitter = null;

  function clearScheduledTimer() {
    if (timer !== null) {
      try {
        clearTimerFn(timer);
      } catch (_err) {
        /* 静默清理定时器 */
      }
      timer = null;
    }
  }

  function isRunning() {
    return active;
  }

  function getStatus() {
    return {
      active,
      currentStep,
      intervalMs: currentIntervalMs,
      totalSteps: DEV_CARD_SHOWCASE_TOTAL,
    };
  }

  function stop(reason = 'http_stop', options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const logFn = typeof opts.log === 'function' ? opts.log : console.log;
    const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

    if (opts.checkGate && !opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
      const blockedRes = {
        ok: false,
        stopped: false,
        blocked: true,
        type: 'showcase_stop',
        reason: 'dev_triggers_disabled',
        source,
        statusCode: 403,
        timestamp: nowMs,
      };
      logFn(`[dev-showcase] stop (${source}) BLOCKED: ${JSON.stringify(blockedRes)}`);
      return blockedRes;
    }

    const wasRunning = active;
    const stoppedAtStep = currentStep;
    const statusEmitter =
      typeof opts.onStatus === 'function' ? opts.onStatus : activeStatusEmitter || broadcastDebugConsoleStatus;
    runId += 1;
    active = false;
    activeStatusEmitter = null;
    clearScheduledTimer();

    const targetWindow = 'mainWindow' in opts ? opts.mainWindow : activeTargetWindow || mainWindow;
    activeTargetWindow = null;

    if (
      opts.notifyRenderer !== false &&
      targetWindow &&
      !(typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed()) &&
      targetWindow.webContents &&
      typeof targetWindow.webContents.send === 'function'
    ) {
      try {
        targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, {
          kind: 'card_showcase_stop',
          reason,
          source,
          timestamp: nowMs,
        });
      } catch (_err) {
        /* 窗口关闭时静默忽略 */
      }
    }

    if (opts.emitStatus !== false && wasRunning && typeof statusEmitter === 'function') {
      statusEmitter({
        running: false,
        mode: null,
        horse: false,
        stepIndex: 0,
        totalSteps: 0,
        currentId: null,
        displayName: '',
        progressText: reason === 'spared' ? '已停止（糖梅收起）' : '已停止并清场',
        completed: false,
        reason,
        timestamp: nowMs,
      });
    }

    const res = {
      ok: true,
      stopped: true,
      blocked: false,
      wasRunning,
      stoppedAtStep,
      type: 'showcase_stop',
      reason,
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-showcase] stopped (reason=${reason}, wasRunning=${wasRunning}, stoppedAtStep=${stoppedAtStep})`);
    return res;
  }

  function start(rawParams = null, options = null) {
    const params = rawParams && typeof rawParams === 'object' ? rawParams : {};
    const opts = options && typeof options === 'object' ? options : {};
    const logFn = typeof opts.log === 'function' ? opts.log : console.log;
    const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const setTimer = typeof opts.setTimeoutFn === 'function' ? opts.setTimeoutFn : setTimeout;
    const clearTimer = typeof opts.clearTimeoutFn === 'function' ? opts.clearTimeoutFn : clearTimeout;

    if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
      const blockedRes = {
        ok: false,
        started: false,
        blocked: true,
        type: 'card_showcase',
        reason: 'dev_triggers_disabled',
        source,
        statusCode: 403,
        timestamp: nowMs,
      };
      logFn(`[dev-showcase] start (${source}) BLOCKED: ${JSON.stringify(blockedRes)}`);
      return blockedRes;
    }

    const rawInterval = params.intervalMs;
    let intervalMs = DEV_CARD_SHOWCASE_DEFAULT_INTERVAL_MS;
    if (rawInterval !== undefined && rawInterval !== null && String(rawInterval).trim() !== '') {
      const parsedInterval = Number(rawInterval);
      if (
        !Number.isSafeInteger(parsedInterval) ||
        parsedInterval < DEV_CARD_SHOWCASE_MIN_INTERVAL_MS ||
        parsedInterval > DEV_CARD_SHOWCASE_MAX_INTERVAL_MS
      ) {
        const invalidRes = {
          ok: false,
          started: false,
          blocked: false,
          type: 'card_showcase',
          intervalMs: rawInterval,
          reason: 'invalid_interval_ms',
          source,
          statusCode: 400,
          timestamp: nowMs,
        };
        logFn(`[dev-showcase] start (${source}) INVALID: ${JSON.stringify(invalidRes)}`);
        return invalidRes;
      }
      intervalMs = parsedInterval;
    }

    const rawStart = params.start;
    let startStep = 1;
    if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== '') {
      const parsedStart = Number(rawStart);
      if (!Number.isSafeInteger(parsedStart) || parsedStart < 1 || parsedStart > DEV_CARD_SHOWCASE_TOTAL) {
        const invalidRes = {
          ok: false,
          started: false,
          blocked: false,
          type: 'card_showcase',
          start: rawStart,
          reason: 'invalid_start_index',
          source,
          statusCode: 400,
          timestamp: nowMs,
        };
        logFn(`[dev-showcase] start (${source}) INVALID: ${JSON.stringify(invalidRes)}`);
        return invalidRes;
      }
      startStep = parsedStart;
    }

    const getTargetWindow = () => ('mainWindow' in opts ? opts.mainWindow : mainWindow);
    const getIsQuitting = () => ('isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting);
    const getIsSpared = () =>
      typeof opts.isSpared === 'function'
        ? Boolean(opts.isSpared())
        : 'spared' in opts
          ? Boolean(opts.spared)
          : Boolean(isTraySpared || (latestPanelState && (latestPanelState.spared || latestPanelState.fluteVisible)));

    const initialWin = getTargetWindow();
    if (
      getIsQuitting() ||
      !initialWin ||
      (typeof initialWin.isDestroyed === 'function' && initialWin.isDestroyed())
    ) {
      const res = {
        ok: false,
        started: false,
        blocked: true,
        type: 'card_showcase',
        reason: 'window_unavailable',
        source,
        timestamp: nowMs,
      };
      logFn(`[dev-showcase] start (${source}) BLOCKED: ${JSON.stringify(res)}`);
      return res;
    }

    if (getIsSpared()) {
      const res = {
        ok: false,
        started: false,
        blocked: true,
        type: 'card_showcase',
        reason: 'spared',
        source,
        timestamp: nowMs,
      };
      logFn(`[dev-showcase] start (${source}) BLOCKED: ${JSON.stringify(res)}`);
      return res;
    }

    if (active) {
      stop('restarted', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }
    if (typeof devPillShowcaseController !== 'undefined' && devPillShowcaseController && devPillShowcaseController.isRunning()) {
      devPillShowcaseController.stop('switched_to_card_showcase', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }

    const statusEmitter =
      typeof opts.onStatus === 'function' ? opts.onStatus : broadcastDebugConsoleStatus;
    clearTimerFn = clearTimer;
    activeTargetWindow = initialWin;
    activeStatusEmitter = statusEmitter;
    runId += 1;
    const myRunId = runId;
    active = true;
    currentIntervalMs = intervalMs;
    currentStep = startStep;

    const dispatchStep = (stepIndex) => {
      const win = getTargetWindow();
      if (
        !active ||
        runId !== myRunId ||
        getIsQuitting() ||
        !win ||
        (typeof win.isDestroyed === 'function' && win.isDestroyed())
      ) {
        stop('window_unavailable', { notifyRenderer: false, log: logFn, onStatus: statusEmitter });
        return null;
      }
      if (getIsSpared()) {
        stop('spared', { notifyRenderer: false, log: logFn, onStatus: statusEmitter });
        return null;
      }

      const cardId = cardEffectsCore.ALL_TAROT_CARD_IDS[stepIndex - 1];
      const reversed = cardId >= pocketCatalogCore.TAROT_REVERSE_MIN_ID;
      const displayName = cardEffectsCore.getCardDisplayName(cardId) || `card#${cardId}`;
      const stepStr = String(stepIndex).padStart(2, '0');
      const progressLabel = `[${stepIndex}/${DEV_CARD_SHOWCASE_TOTAL}]`;
      const statusProgressText = `卡牌 [${stepStr}/${DEV_CARD_SHOWCASE_TOTAL}] ${displayName}`;
      const stepNow = Date.now();
      currentStep = stepIndex;

      win.webContents.send(CHANNELS.DEV_TRIGGER, {
        kind: 'card_showcase_step',
        cardId,
        reversed,
        stepIndex,
        totalSteps: DEV_CARD_SHOWCASE_TOTAL,
        progressLabel,
        displayName,
        intervalMs,
        source,
        timestamp: stepNow,
      });
      logFn(`[dev-showcase] ${progressLabel} cardId=${cardId} ${displayName}`);

      const completed = stepIndex >= DEV_CARD_SHOWCASE_TOTAL;
      if (typeof statusEmitter === 'function') {
        statusEmitter({
          running: !completed,
          mode: 'card',
          horse: false,
          stepIndex,
          totalSteps: DEV_CARD_SHOWCASE_TOTAL,
          currentId: cardId,
          displayName,
          progressText: statusProgressText,
          completed,
          reason: completed ? 'completed' : 'step',
          timestamp: stepNow,
        });
      }

      if (completed) {
        active = false;
        activeStatusEmitter = null;
        clearScheduledTimer();
        logFn(`[dev-showcase] completed (${DEV_CARD_SHOWCASE_TOTAL}/${DEV_CARD_SHOWCASE_TOTAL})`);
      } else {
        clearScheduledTimer();
        timer = setTimer(() => {
          timer = null;
          if (!active || runId !== myRunId) return;
          dispatchStep(stepIndex + 1);
        }, intervalMs);
      }

      return { cardId, reversed, displayName, progressLabel, statusProgressText, stepIndex };
    };

    const first = dispatchStep(startStep);
    if (!first) {
      return {
        ok: false,
        started: false,
        blocked: true,
        type: 'card_showcase',
        reason: 'dispatch_aborted',
        source,
        timestamp: nowMs,
      };
    }

    return {
      ok: true,
      started: true,
      blocked: false,
      type: 'card_showcase',
      start: startStep,
      intervalMs,
      totalSteps: DEV_CARD_SHOWCASE_TOTAL,
      currentStep: first.stepIndex,
      currentCardId: first.cardId,
      reversed: first.reversed,
      displayName: first.displayName,
      progressLabel: first.progressLabel,
      channel: CHANNELS.DEV_TRIGGER,
      source,
      timestamp: nowMs,
    };
  }

  return {
    start,
    stop,
    isRunning,
    getStatus,
  };
}

const devCardShowcaseController = createDevCardShowcaseController();

const DEV_PILL_SHOWCASE_DEFAULT_INTERVAL_MS = 5000;
const DEV_PILL_SHOWCASE_MIN_INTERVAL_MS = 1000;
const DEV_PILL_SHOWCASE_MAX_INTERVAL_MS = 30000;
const DEV_PILL_SHOWCASE_TOTAL = pillEffectsCore.TOTAL_PILL_EFFECT_COUNT;

function parseDevHorseFlag(rawHorse) {
  if (rawHorse === undefined || rawHorse === null) {
    return { ok: true, isHorse: false };
  }
  if (typeof rawHorse === 'boolean') {
    return { ok: true, isHorse: rawHorse };
  }
  if (typeof rawHorse === 'object') {
    return { ok: false, isHorse: false };
  }
  const s = String(rawHorse).trim().toLowerCase();
  if (s === '' || s === '0' || s === 'false') {
    return { ok: true, isHorse: false };
  }
  if (s === '1' || s === 'true') {
    return { ok: true, isHorse: true };
  }
  return { ok: false, isHorse: false };
}

/**
 * 开发态单颗药丸定向触发口（严格双保险门控：仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 放行）：
 *   GET /dev/trigger?type=pill&pillId=0&horse=0
 */
function dispatchDevPillTrigger(rawPillId, options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'pill',
      reason: 'dev_triggers_disabled',
      source,
      statusCode: 403,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] pill (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const rawStr = rawPillId === undefined || rawPillId === null ? '' : String(rawPillId).trim();
  const pillId = rawStr === '' ? NaN : Number(rawStr);
  if (
    !Number.isSafeInteger(pillId) ||
    pillId < pillEffectsCore.PILL_EFFECT_MIN_ID ||
    pillId > pillEffectsCore.PILL_EFFECT_MAX_ID
  ) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: false,
      type: 'pill',
      pillId: rawPillId,
      reason: 'invalid_pill_id',
      source,
      statusCode: 400,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] pill (${source}) INVALID: ${JSON.stringify(res)}`);
    return res;
  }

  const horseParsed = parseDevHorseFlag(opts.horse);
  if (!horseParsed.ok) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: false,
      type: 'pill',
      pillId,
      horse: opts.horse,
      reason: 'invalid_horse_flag',
      source,
      statusCode: 400,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] pill (${source}) INVALID_HORSE: ${JSON.stringify(res)}`);
    return res;
  }
  const isHorse = horseParsed.isHorse;

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const quitting = 'isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting;
  const spared =
    typeof opts.isSpared === 'function'
      ? Boolean(opts.isSpared())
      : 'spared' in opts
        ? Boolean(opts.spared)
        : Boolean(isTraySpared || (latestPanelState && (latestPanelState.spared || latestPanelState.fluteVisible)));

  if (quitting || !targetWindow || (typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed())) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'pill',
      pillId,
      isHorse,
      reason: 'window_unavailable',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] pill:${pillId} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  if (spared) {
    const res = {
      ok: false,
      dispatched: false,
      blocked: true,
      type: 'pill',
      pillId,
      isHorse,
      reason: 'spared',
      source,
      timestamp: nowMs,
    };
    logFn(`[dev-trigger] pill:${pillId} (${source}) BLOCKED: ${JSON.stringify(res)}`);
    return res;
  }

  const colorId = isHorse ? pillEffectsCore.HORSE_PILL_COLOR_ID : (pillId % 13) + 1;
  const displayName = pillEffectsCore.getPillDisplayName(pillId) || `pill#${pillId}`;
  const progressLabel = isHorse ? `[大] pillId=${pillId}` : '';

  targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, {
    kind: 'pill_direct',
    pillId,
    isHorse,
    horse: isHorse ? 1 : 0,
    colorId,
    displayName,
    progressLabel,
    source,
    timestamp: nowMs,
  });

  const okRes = {
    ok: true,
    dispatched: true,
    blocked: false,
    type: 'pill',
    pillId,
    isHorse,
    horse: isHorse ? 1 : 0,
    colorId,
    displayName,
    channel: CHANNELS.DEV_TRIGGER,
    reason: 'dispatched',
    source,
    timestamp: nowMs,
  };
  logFn(`[dev-trigger] pill:${pillId}${isHorse ? '[大]' : ''} ${displayName} (${source}) OK`);
  return okRes;
}

/**
 * 开发态「每 5 秒自动巡演 50 种药丸（含大药丸版）」控制器（严格双保险门控：仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 允许）。
 * 支持 intervalMs(1000..30000)、start(0..49)、horse(0|1)、切项清场、横幅+终端双标号、自动完结与统一 showcase_stop。
 */
function createDevPillShowcaseController(deps = null) {
  const controllerDeps = deps && typeof deps === 'object' ? deps : {};
  let active = false;
  let timer = null;
  let runId = 0;
  let currentPillId = 0;
  let currentIsHorse = false;
  let currentIntervalMs = DEV_PILL_SHOWCASE_DEFAULT_INTERVAL_MS;
  let clearTimerFn = clearTimeout;
  let activeTargetWindow = null;
  let activeStatusEmitter = null;

  function clearScheduledTimer() {
    if (timer !== null) {
      try {
        clearTimerFn(timer);
      } catch (_err) {
        /* 静默清理定时器 */
      }
      timer = null;
    }
  }

  function isRunning() {
    return active;
  }

  function getStatus() {
    return {
      active,
      currentPillId,
      isHorse: currentIsHorse,
      intervalMs: currentIntervalMs,
      totalSteps: DEV_PILL_SHOWCASE_TOTAL,
    };
  }

  function stop(reason = 'http_stop', options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const logFn = typeof opts.log === 'function' ? opts.log : console.log;
    const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

    if (opts.checkGate && !opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
      const blockedRes = {
        ok: false,
        stopped: false,
        blocked: true,
        type: 'showcase_stop',
        reason: 'dev_triggers_disabled',
        source,
        statusCode: 403,
        timestamp: nowMs,
      };
      logFn(`[dev-pill-showcase] stop (${source}) BLOCKED: ${JSON.stringify(blockedRes)}`);
      return blockedRes;
    }

    const wasRunning = active;
    const stoppedAtPillId = currentPillId;
    const statusEmitter =
      typeof opts.onStatus === 'function' ? opts.onStatus : activeStatusEmitter || broadcastDebugConsoleStatus;
    runId += 1;
    active = false;
    activeStatusEmitter = null;
    clearScheduledTimer();

    const targetWindow = 'mainWindow' in opts ? opts.mainWindow : activeTargetWindow || mainWindow;
    activeTargetWindow = null;

    if (
      opts.notifyRenderer !== false &&
      targetWindow &&
      !(typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed()) &&
      targetWindow.webContents &&
      typeof targetWindow.webContents.send === 'function'
    ) {
      try {
        targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, {
          kind: 'showcase_stop',
          reason,
          source,
          timestamp: nowMs,
        });
      } catch (_err) {
        /* 窗口关闭时静默忽略 */
      }
    }

    if (opts.emitStatus !== false && wasRunning && typeof statusEmitter === 'function') {
      statusEmitter({
        running: false,
        mode: null,
        horse: false,
        stepIndex: 0,
        totalSteps: 0,
        currentId: null,
        displayName: '',
        progressText: reason === 'spared' ? '已停止（糖梅收起）' : '已停止并清场',
        completed: false,
        reason,
        timestamp: nowMs,
      });
    }

    const res = {
      ok: true,
      stopped: true,
      blocked: false,
      wasRunning,
      stoppedAtPillId,
      type: 'showcase_stop',
      reason,
      source,
      timestamp: nowMs,
    };
    logFn(
      `[dev-pill-showcase] stopped (reason=${reason}, wasRunning=${wasRunning}, stoppedAtPillId=${stoppedAtPillId})`
    );
    return res;
  }

  function start(rawParams = null, options = null) {
    const params = rawParams && typeof rawParams === 'object' ? rawParams : {};
    const opts = options && typeof options === 'object' ? options : {};
    const logFn = typeof opts.log === 'function' ? opts.log : console.log;
    const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const setTimer = typeof opts.setTimeoutFn === 'function' ? opts.setTimeoutFn : setTimeout;
    const clearTimer = typeof opts.clearTimeoutFn === 'function' ? opts.clearTimeoutFn : clearTimeout;

    if (!opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
      const blockedRes = {
        ok: false,
        started: false,
        blocked: true,
        type: 'pill_showcase',
        reason: 'dev_triggers_disabled',
        source,
        statusCode: 403,
        timestamp: nowMs,
      };
      logFn(`[dev-pill-showcase] start (${source}) BLOCKED: ${JSON.stringify(blockedRes)}`);
      return blockedRes;
    }

    const rawInterval = params.intervalMs;
    let intervalMs = DEV_PILL_SHOWCASE_DEFAULT_INTERVAL_MS;
    if (rawInterval !== undefined && rawInterval !== null && String(rawInterval).trim() !== '') {
      const parsedInterval = Number(rawInterval);
      if (
        !Number.isSafeInteger(parsedInterval) ||
        parsedInterval < DEV_PILL_SHOWCASE_MIN_INTERVAL_MS ||
        parsedInterval > DEV_PILL_SHOWCASE_MAX_INTERVAL_MS
      ) {
        const invalidRes = {
          ok: false,
          started: false,
          blocked: false,
          type: 'pill_showcase',
          intervalMs: rawInterval,
          reason: 'invalid_interval_ms',
          source,
          statusCode: 400,
          timestamp: nowMs,
        };
        logFn(`[dev-pill-showcase] start (${source}) INVALID: ${JSON.stringify(invalidRes)}`);
        return invalidRes;
      }
      intervalMs = parsedInterval;
    }

    const rawStart = params.start;
    let startPillId = pillEffectsCore.PILL_EFFECT_MIN_ID;
    if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== '') {
      const parsedStart = Number(rawStart);
      if (
        !Number.isSafeInteger(parsedStart) ||
        parsedStart < pillEffectsCore.PILL_EFFECT_MIN_ID ||
        parsedStart > pillEffectsCore.PILL_EFFECT_MAX_ID
      ) {
        const invalidRes = {
          ok: false,
          started: false,
          blocked: false,
          type: 'pill_showcase',
          start: rawStart,
          reason: 'invalid_start_index',
          source,
          statusCode: 400,
          timestamp: nowMs,
        };
        logFn(`[dev-pill-showcase] start (${source}) INVALID: ${JSON.stringify(invalidRes)}`);
        return invalidRes;
      }
      startPillId = parsedStart;
    }

    const horseParsed = parseDevHorseFlag(params.horse);
    if (!horseParsed.ok) {
      const invalidRes = {
        ok: false,
        started: false,
        blocked: false,
        type: 'pill_showcase',
        horse: params.horse,
        reason: 'invalid_horse_flag',
        source,
        statusCode: 400,
        timestamp: nowMs,
      };
      logFn(`[dev-pill-showcase] start (${source}) INVALID_HORSE: ${JSON.stringify(invalidRes)}`);
      return invalidRes;
    }
    const isHorse = horseParsed.isHorse;

    const getTargetWindow = () => ('mainWindow' in opts ? opts.mainWindow : mainWindow);
    const getIsQuitting = () => ('isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting);
    const getIsSpared = () =>
      typeof opts.isSpared === 'function'
        ? Boolean(opts.isSpared())
        : 'spared' in opts
          ? Boolean(opts.spared)
          : Boolean(isTraySpared || (latestPanelState && (latestPanelState.spared || latestPanelState.fluteVisible)));

    const initialWin = getTargetWindow();
    if (
      getIsQuitting() ||
      !initialWin ||
      (typeof initialWin.isDestroyed === 'function' && initialWin.isDestroyed())
    ) {
      const res = {
        ok: false,
        started: false,
        blocked: true,
        type: 'pill_showcase',
        reason: 'window_unavailable',
        source,
        timestamp: nowMs,
      };
      logFn(`[dev-pill-showcase] start (${source}) BLOCKED: ${JSON.stringify(res)}`);
      return res;
    }

    if (getIsSpared()) {
      const res = {
        ok: false,
        started: false,
        blocked: true,
        type: 'pill_showcase',
        reason: 'spared',
        source,
        timestamp: nowMs,
      };
      logFn(`[dev-pill-showcase] start (${source}) BLOCKED: ${JSON.stringify(res)}`);
      return res;
    }

    if (active) {
      stop('restarted', { notifyRenderer: false, log: () => {} });
    }
    const siblingCardCtrl = controllerDeps.cardShowcaseController || devCardShowcaseController;
    if (siblingCardCtrl && typeof siblingCardCtrl.isRunning === 'function' && siblingCardCtrl.isRunning()) {
      siblingCardCtrl.stop('switched_to_pill_showcase', { notifyRenderer: false, log: () => {} });
    }

    if (active) {
      stop('restarted', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }
    if (typeof devCardShowcaseController !== 'undefined' && devCardShowcaseController && devCardShowcaseController.isRunning()) {
      devCardShowcaseController.stop('switched_to_pill_showcase', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }

    const statusEmitter =
      typeof opts.onStatus === 'function' ? opts.onStatus : broadcastDebugConsoleStatus;
    clearTimerFn = clearTimer;
    activeTargetWindow = initialWin;
    activeStatusEmitter = statusEmitter;
    runId += 1;
    const myRunId = runId;
    active = true;
    currentIntervalMs = intervalMs;
    currentPillId = startPillId;
    currentIsHorse = isHorse;

    const dispatchStep = (pillId) => {
      const win = getTargetWindow();
      if (
        !active ||
        runId !== myRunId ||
        getIsQuitting() ||
        !win ||
        (typeof win.isDestroyed === 'function' && win.isDestroyed())
      ) {
        stop('window_unavailable', { notifyRenderer: false, log: logFn, onStatus: statusEmitter });
        return null;
      }
      if (getIsSpared()) {
        stop('spared', { notifyRenderer: false, log: logFn, onStatus: statusEmitter });
        return null;
      }

      const stepNumber = pillId + 1;
      const stepStr = String(stepNumber).padStart(2, '0');
      const progressTag = isHorse
        ? `[${stepStr}/${DEV_PILL_SHOWCASE_TOTAL}][大]`
        : `[${stepStr}/${DEV_PILL_SHOWCASE_TOTAL}]`;
      const bannerProgressLabel = `${progressTag} pillId=${pillId}`;
      const displayName = pillEffectsCore.getPillDisplayName(pillId) || `pill#${pillId}`;
      const statusProgressText = `${isHorse ? '大药丸' : '药丸'} [${stepStr}/${DEV_PILL_SHOWCASE_TOTAL}] ${displayName}`;
      const colorId = isHorse ? pillEffectsCore.HORSE_PILL_COLOR_ID : (pillId % 13) + 1;
      const stepNow = Date.now();
      currentPillId = pillId;

      win.webContents.send(CHANNELS.DEV_TRIGGER, {
        kind: 'pill_showcase_step',
        pillId,
        isHorse,
        horse: isHorse ? 1 : 0,
        colorId,
        stepIndex: stepNumber,
        totalSteps: DEV_PILL_SHOWCASE_TOTAL,
        progressLabel: bannerProgressLabel,
        displayName,
        intervalMs,
        source,
        timestamp: stepNow,
      });
      logFn(`[dev-pill-showcase] ${progressTag} pillId=${pillId} ${displayName}`);

      const completed = pillId >= pillEffectsCore.PILL_EFFECT_MAX_ID;
      if (typeof statusEmitter === 'function') {
        statusEmitter({
          running: !completed,
          mode: 'pill',
          horse: isHorse,
          stepIndex: stepNumber,
          totalSteps: DEV_PILL_SHOWCASE_TOTAL,
          currentId: pillId,
          displayName,
          progressText: statusProgressText,
          completed,
          reason: completed ? 'completed' : 'step',
          timestamp: stepNow,
        });
      }

      if (completed) {
        active = false;
        activeStatusEmitter = null;
        clearScheduledTimer();
        logFn(`[dev-pill-showcase] completed (${DEV_PILL_SHOWCASE_TOTAL}/${DEV_PILL_SHOWCASE_TOTAL})`);
      } else {
        clearScheduledTimer();
        timer = setTimer(() => {
          timer = null;
          if (!active || runId !== myRunId) return;
          dispatchStep(pillId + 1);
        }, intervalMs);
      }

      return {
        pillId,
        isHorse,
        colorId,
        displayName,
        progressLabel: bannerProgressLabel,
        statusProgressText,
        stepIndex: stepNumber,
      };
    };

    const first = dispatchStep(startPillId);
    if (!first) {
      return {
        ok: false,
        started: false,
        blocked: true,
        type: 'pill_showcase',
        reason: 'dispatch_aborted',
        source,
        timestamp: nowMs,
      };
    }

    return {
      ok: true,
      started: true,
      blocked: false,
      type: 'pill_showcase',
      start: startPillId,
      horse: isHorse ? 1 : 0,
      isHorse,
      intervalMs,
      totalSteps: DEV_PILL_SHOWCASE_TOTAL,
      currentStep: first.stepIndex,
      currentPillId: first.pillId,
      displayName: first.displayName,
      progressLabel: first.progressLabel,
      channel: CHANNELS.DEV_TRIGGER,
      source,
      timestamp: nowMs,
    };
  }

  return {
    start,
    stop,
    isRunning,
    getStatus,
  };
}

const devPillShowcaseController = createDevPillShowcaseController();

function dispatchDevCardShowcaseTrigger(params = null, options = null) {
  return devCardShowcaseController.start(params, options);
}

function dispatchDevPillShowcaseTrigger(params = null, options = null) {
  return devPillShowcaseController.start(params, options);
}

/**
 * 统一叫停当前正在运行的卡牌巡演或药丸巡演，清空全部定时器并通知渲染端同时执行
 * resetTransientCardEffects() + resetTransientPillEffects()。
 */
function dispatchDevShowcaseStop(options = null, controllers = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const source = typeof opts.source === 'string' && opts.source ? opts.source : 'http';
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  if (opts.checkGate !== false && !opts.bypassDevGate && !isDevTriggersAllowed(opts)) {
    const blockedRes = {
      ok: false,
      stopped: false,
      blocked: true,
      type: 'showcase_stop',
      reason: 'dev_triggers_disabled',
      source,
      statusCode: 403,
      timestamp: nowMs,
    };
    logFn(`[dev-showcase] unified stop (${source}) BLOCKED: ${JSON.stringify(blockedRes)}`);
    return blockedRes;
  }

  const cardCtrl =
    controllers && controllers.cardController ? controllers.cardController : devCardShowcaseController;
  const pillCtrl =
    controllers && controllers.pillController ? controllers.pillController : devPillShowcaseController;

  const cardWasRunning = Boolean(cardCtrl && typeof cardCtrl.isRunning === 'function' && cardCtrl.isRunning());
  const pillWasRunning = Boolean(pillCtrl && typeof pillCtrl.isRunning === 'function' && pillCtrl.isRunning());
  const stopReason = typeof opts.reason === 'string' && opts.reason ? opts.reason : 'http_stop';

  const cardStopRes = cardCtrl
    ? cardCtrl.stop(
        stopReason,
        Object.assign({}, opts, { checkGate: false, notifyRenderer: false, emitStatus: false })
      )
    : null;
  const pillStopRes = pillCtrl
    ? pillCtrl.stop(
        stopReason,
        Object.assign({}, opts, { checkGate: false, notifyRenderer: false, emitStatus: false })
      )
    : null;

  const targetWindow = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  const stopKind = cardWasRunning && !pillWasRunning ? 'card_showcase_stop' : 'showcase_stop';
  if (
    opts.notifyRenderer !== false &&
    targetWindow &&
    !(typeof targetWindow.isDestroyed === 'function' && targetWindow.isDestroyed()) &&
    targetWindow.webContents &&
    typeof targetWindow.webContents.send === 'function'
  ) {
    try {
      targetWindow.webContents.send(CHANNELS.DEV_TRIGGER, {
        kind: stopKind,
        unifiedStop: true,
        reason: stopReason,
        source,
        timestamp: nowMs,
      });
    } catch (_err) {
      /* 窗口关闭时静默忽略 */
    }
  }

  const statusEmitter =
    typeof opts.onStatus === 'function' ? opts.onStatus : broadcastDebugConsoleStatus;
  if (opts.emitStatus !== false && typeof statusEmitter === 'function') {
    statusEmitter({
      running: false,
      mode: null,
      horse: false,
      stepIndex: 0,
      totalSteps: 0,
      currentId: null,
      displayName: '',
      progressText: '已停止并清场',
      completed: false,
      reason: stopReason,
      timestamp: nowMs,
    });
  }

  return {
    ok: true,
    stopped: true,
    blocked: false,
    wasRunning: cardWasRunning || pillWasRunning,
    stoppedCard: cardWasRunning,
    stoppedPill: pillWasRunning,
    stoppedAtStep: cardStopRes && Number.isFinite(cardStopRes.stoppedAtStep) ? cardStopRes.stoppedAtStep : 0,
    stoppedAtPillId: pillStopRes && Number.isFinite(pillStopRes.stoppedAtPillId) ? pillStopRes.stoppedAtPillId : 0,
    type: 'showcase_stop',
    reason: stopReason,
    source,
    timestamp: nowMs,
  };
}

function dispatchDevCardShowcaseStop(options = null) {
  return dispatchDevShowcaseStop(
    Object.assign({ checkGate: true }, options && typeof options === 'object' ? options : null)
  );
}

function dispatchDevPillShowcaseStop(options = null) {
  return dispatchDevShowcaseStop(
    Object.assign({ checkGate: true }, options && typeof options === 'object' ? options : null)
  );
}

// ======================== Batch 7B: 内置彩蛋「糖梅调试台（Debug Console）」纯 IPC 白名单通道 ========================
const DEBUG_CONSOLE_ALLOWED_ACTIONS = Object.freeze([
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
const DEBUG_CONSOLE_ACTION_SET = new Set(DEBUG_CONSOLE_ALLOWED_ACTIONS);
const DEBUG_CONSOLE_COIN_KIND_MAP = Object.freeze({
  golden: 'golden_penny',
  lucky: 'lucky_penny',
});
const DEBUG_CONSOLE_CHEST_KIND_SET = new Set(['normal', 'golden']);
const DEBUG_CONSOLE_STATS_PRESET_MAP = Object.freeze({
  full: 100,
  low: 20,
});

let latestDebugConsoleStatus = Object.freeze({
  running: false,
  mode: null,
  horse: false,
  stepIndex: 0,
  totalSteps: 0,
  currentId: null,
  displayName: '',
  progressText: '',
  completed: false,
  reason: 'idle',
  timestamp: 0,
});

function getDebugConsoleStatusSnapshot() {
  return Object.assign({}, latestDebugConsoleStatus);
}

const DEBUG_CONSOLE_DEV_REASON_ZH = Object.freeze({
  muted: '静音模式中',
  spared: '糖梅已被溜溜笛收起',
  pet_hidden: '糖梅当前隐藏',
  pet_not_interactive: '糖梅当前不可交互',
  document_hidden: '桌宠窗口不可见',
  fullscreen_paused: '前台全屏暂停中',
  quitting: '正在退出',
  bomb_already_active: '桌面已有炸弹',
  card_cap_reached: '桌面卡牌已达上限',
  pill_cap_reached: '桌面药丸已达上限',
  chest_cap_reached: '桌面箱子已达上限',
  special_drop_cap_reached: '特殊掉落已达上限',
  golden_penny_already_active: '已有金硬币',
  missing_mega_troll_bomb_assets: '缺少炸弹素材，请先补全素材',
  missing_tarot_card_assets: '缺少卡牌素材，请先补全素材',
  missing_pill_assets: '缺少药丸素材，请先补全素材',
  missing_golden_penny_assets: '缺少金硬币素材，请先补全素材',
  missing_lucky_penny_assets: '缺少幸运硬币素材，请先补全素材',
});

/**
 * Batch 3-补：隐藏调试台指令在渲染进程被业务拦截（全屏/上限/缺素材/不可交互等）时，
 * 把真实原因回推给控制面板的调试台状态行，杀死「面板显示已刷出、桌面却无事发生」的静默失效。
 * 不覆写 latestDebugConsoleStatus，绝不干扰巡演进度状态。
 */
function notifyDebugConsoleDevOutcome(result, deps = null) {
  if (!result || typeof result !== 'object') return null;
  if (result.accelerator !== 'debug_console' || result.ok) return null;
  const reasonRaw = typeof result.reason === 'string' && result.reason ? result.reason : 'unknown';
  const reasonKey = reasonRaw.split(':')[0];
  const reasonZh = DEBUG_CONSOLE_DEV_REASON_ZH[reasonKey] || reasonRaw;
  const statusObj = Object.assign({}, latestDebugConsoleStatus, {
    progressText: `指令未执行：${reasonZh}`,
    reason: 'dev_blocked',
    devReason: reasonRaw,
    timestamp: Date.now(),
  });
  const opts = deps && typeof deps === 'object' ? deps : {};
  const pWin = 'panelWindow' in opts ? opts.panelWindow : panelWindow;
  if (
    pWin &&
    !(typeof pWin.isDestroyed === 'function' && pWin.isDestroyed()) &&
    pWin.webContents &&
    typeof pWin.webContents.send === 'function'
  ) {
    try {
      pWin.webContents.send(CHANNELS.DEBUG_CONSOLE_STATUS, statusObj);
    } catch (_err) {
      /* 窗口销毁中静默忽略 */
    }
  }
  return statusObj;
}

/**
 * 向控制面板窗口与主窗口实时推送巡演进度状态（纯 IPC，零网络端口）。
 */
function broadcastDebugConsoleStatus(statusPayload, deps = null) {
  const src = statusPayload && typeof statusPayload === 'object' ? statusPayload : {};
  const normalized = Object.freeze({
    running: Boolean(src.running),
    mode: src.mode === 'card' || src.mode === 'pill' ? src.mode : null,
    horse: Boolean(src.horse),
    stepIndex: Number.isSafeInteger(src.stepIndex) && src.stepIndex >= 0 ? src.stepIndex : 0,
    totalSteps: Number.isSafeInteger(src.totalSteps) && src.totalSteps >= 0 ? src.totalSteps : 0,
    currentId: Number.isSafeInteger(src.currentId) ? src.currentId : null,
    displayName: typeof src.displayName === 'string' ? src.displayName : '',
    progressText: typeof src.progressText === 'string' ? src.progressText : '',
    completed: Boolean(src.completed),
    reason: typeof src.reason === 'string' ? src.reason : '',
    timestamp: Number.isFinite(src.timestamp) ? src.timestamp : Date.now(),
  });
  latestDebugConsoleStatus = normalized;

  const opts = deps && typeof deps === 'object' ? deps : {};
  const targets = [];
  const pWin = 'panelWindow' in opts ? opts.panelWindow : panelWindow;
  const mWin = 'mainWindow' in opts ? opts.mainWindow : mainWindow;
  if (pWin) targets.push(pWin);
  if (mWin && mWin !== pWin) targets.push(mWin);

  for (let i = 0; i < targets.length; i += 1) {
    const win = targets[i];
    if (
      win &&
      !(typeof win.isDestroyed === 'function' && win.isDestroyed()) &&
      win.webContents &&
      typeof win.webContents.send === 'function'
    ) {
      try {
        win.webContents.send(CHANNELS.DEBUG_CONSOLE_STATUS, normalized);
      } catch (_err) {
        /* 窗口销毁中静默忽略 */
      }
    }
  }
  return normalized;
}

/**
 * 复用现有权威定义表生成 44 张塔罗牌 + 50 种药丸只读目录（严禁手抄第二份名单）。
 */
function buildDebugConsoleCatalog() {
  const cards = cardEffectsCore.ALL_TAROT_CARD_IDS.map((cardId, index) => ({
    index,
    id: cardId,
    reversed: cardId >= pocketCatalogCore.TAROT_REVERSE_MIN_ID,
    nameZh: cardEffectsCore.getCardDisplayName(cardId) || `card#${cardId}`,
  }));
  const pills = pillEffectsCore.ALL_PILL_EFFECT_IDS.map((pillId) => ({
    id: pillId,
    nameZh: pillEffectsCore.getPillDisplayName(pillId) || `pill#${pillId}`,
  }));
  return {
    cards,
    pills,
  };
}

function parseStrictBoundedInt(raw, minVal, maxVal, defaultVal) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: defaultVal };
  }
  if (typeof raw === 'boolean' || typeof raw === 'object') {
    return { ok: false, value: null };
  }
  const s = typeof raw === 'string' ? raw.trim() : String(raw);
  if (s === '') return { ok: true, value: defaultVal };
  if (!/^-?\d+$/.test(s)) return { ok: false, value: null };
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < minVal || n > maxVal) {
    return { ok: false, value: null };
  }
  return { ok: true, value: n };
}

/**
 * 内置彩蛋「糖梅调试台（Debug Console）」纯 IPC 白名单调度核心：
 *   - 随正式包可用（不依赖 19876 HTTP 调试端口或 BABY_PLUM_ENABLE_DEV_TRIGGERS）；
 *   - 严格校验每个动作与参数边界，非法参数一律返回 { ok: false }；
 *   - 与现有巡演控制器、溜溜笛/饶恕、窗口退出共用同一套定时器互斥与清场锁。
 */
function handleDebugConsoleInvokeInMain(payload = null, deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload', timestamp: nowMs };
  }
  const action = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (!action || !DEBUG_CONSOLE_ACTION_SET.has(action)) {
    return { ok: false, action, reason: 'invalid_action', timestamp: nowMs };
  }

  const cardCtrl = opts.cardController || devCardShowcaseController;
  const pillCtrl = opts.pillController || devPillShowcaseController;
  const statusEmitter =
    typeof opts.onStatus === 'function'
      ? opts.onStatus
      : (statusObj) => broadcastDebugConsoleStatus(statusObj, opts);

  const getTargetWindow = () => ('mainWindow' in opts ? opts.mainWindow : mainWindow);
  const getIsQuitting = () => ('isQuitting' in opts ? Boolean(opts.isQuitting) : isQuitting);
  const getIsSpared = () =>
    typeof opts.isSpared === 'function'
      ? Boolean(opts.isSpared())
      : 'spared' in opts
        ? Boolean(opts.spared)
        : Boolean(isTraySpared || (latestPanelState && (latestPanelState.spared || latestPanelState.fluteVisible)));

  const ensurePetWindowReady = () => {
    const win = getTargetWindow();
    if (getIsQuitting() || !win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return { ok: false, reason: 'window_unavailable', win: null };
    }
    if (getIsSpared()) {
      return { ok: false, reason: 'spared', win: null };
    }
    return { ok: true, reason: '', win };
  };

  if (action === 'get_catalog') {
    const catalog = buildDebugConsoleCatalog();
    return {
      ok: true,
      action,
      cards: catalog.cards,
      pills: catalog.pills,
      status: getDebugConsoleStatusSnapshot(),
      timestamp: nowMs,
    };
  }

  // 1. 自动轮询巡演
  if (action === 'card_showcase') {
    const intervalParsed = parseStrictBoundedInt(
      payload.intervalMs,
      DEV_CARD_SHOWCASE_MIN_INTERVAL_MS,
      DEV_CARD_SHOWCASE_MAX_INTERVAL_MS,
      DEV_CARD_SHOWCASE_DEFAULT_INTERVAL_MS
    );
    if (!intervalParsed.ok) {
      return { ok: false, action, reason: 'invalid_interval_ms', timestamp: nowMs };
    }
    const startIdxParsed = parseStrictBoundedInt(
      payload.startIndex,
      0,
      DEV_CARD_SHOWCASE_TOTAL - 1,
      0
    );
    if (!startIdxParsed.ok) {
      return { ok: false, action, reason: 'invalid_start_index', timestamp: nowMs };
    }
    if (pillCtrl && typeof pillCtrl.isRunning === 'function' && pillCtrl.isRunning()) {
      pillCtrl.stop('switched_to_card_showcase', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }
    const res = cardCtrl.start(
      { intervalMs: intervalParsed.value, start: startIdxParsed.value + 1 },
      Object.assign({}, opts, {
        bypassDevGate: true,
        source: 'debug_console',
        nowMs,
        log: logFn,
        onStatus: statusEmitter,
      })
    );
    return Object.assign({ action, startIndex: startIdxParsed.value }, res);
  }

  if (action === 'pill_showcase') {
    const intervalParsed = parseStrictBoundedInt(
      payload.intervalMs,
      DEV_PILL_SHOWCASE_MIN_INTERVAL_MS,
      DEV_PILL_SHOWCASE_MAX_INTERVAL_MS,
      DEV_PILL_SHOWCASE_DEFAULT_INTERVAL_MS
    );
    if (!intervalParsed.ok) {
      return { ok: false, action, reason: 'invalid_interval_ms', timestamp: nowMs };
    }
    const startParsed = parseStrictBoundedInt(
      payload.start,
      pillEffectsCore.PILL_EFFECT_MIN_ID,
      pillEffectsCore.PILL_EFFECT_MAX_ID,
      pillEffectsCore.PILL_EFFECT_MIN_ID
    );
    if (!startParsed.ok) {
      return { ok: false, action, reason: 'invalid_start_index', timestamp: nowMs };
    }
    const horseParsed = parseDevHorseFlag(payload.horse);
    if (!horseParsed.ok) {
      return { ok: false, action, reason: 'invalid_horse_flag', timestamp: nowMs };
    }
    if (cardCtrl && typeof cardCtrl.isRunning === 'function' && cardCtrl.isRunning()) {
      cardCtrl.stop('switched_to_pill_showcase', { notifyRenderer: false, emitStatus: false, log: () => {} });
    }
    const res = pillCtrl.start(
      { intervalMs: intervalParsed.value, start: startParsed.value, horse: horseParsed.isHorse ? 1 : 0 },
      Object.assign({}, opts, {
        bypassDevGate: true,
        source: 'debug_console',
        nowMs,
        log: logFn,
        onStatus: statusEmitter,
      })
    );
    return Object.assign({ action }, res);
  }

  if (action === 'showcase_stop') {
    const res = dispatchDevShowcaseStop(
      Object.assign({}, opts, {
        bypassDevGate: true,
        source: 'debug_console',
        reason: 'debug_console_stop',
        nowMs,
        log: logFn,
        onStatus: statusEmitter,
      }),
      { cardController: cardCtrl, pillController: pillCtrl }
    );
    return Object.assign({ action }, res);
  }

  // 2. 定向单发（卡牌/药丸：直接发动 或 掉落至桌面）
  if (action === 'card_direct' || action === 'card_drop') {
    if (typeof payload.cardId === 'boolean' || (payload.cardId && typeof payload.cardId === 'object')) {
      return { ok: false, action, reason: 'invalid_card_id', timestamp: nowMs };
    }
    const resolved = resolveDevTarotCardId(payload.cardId, null);
    if (!resolved) {
      return { ok: false, action, reason: 'invalid_card_id', timestamp: nowMs };
    }
    if (action === 'card_drop') {
      const res = dispatchDevCardTrigger(
        resolved.cardId,
        Object.assign({}, opts, {
          bypassDevGate: true,
          source: 'debug_console',
          nowMs,
          log: logFn,
        })
      );
      return Object.assign({ action }, res);
    }
    const guard = ensurePetWindowReady();
    if (!guard.ok) {
      return { ok: false, action, dispatched: false, blocked: true, reason: guard.reason, timestamp: nowMs };
    }
    const displayName = cardEffectsCore.getCardDisplayName(resolved.cardId) || `card#${resolved.cardId}`;
    guard.win.webContents.send(CHANNELS.DEV_TRIGGER, {
      kind: 'card_direct',
      cardId: resolved.cardId,
      reversed: resolved.reversed,
      displayName,
      source: 'debug_console',
      timestamp: nowMs,
    });
    return {
      ok: true,
      action,
      dispatched: true,
      cardId: resolved.cardId,
      reversed: resolved.reversed,
      displayName,
      channel: CHANNELS.DEV_TRIGGER,
      timestamp: nowMs,
    };
  }

  if (action === 'pill_direct' || action === 'pill_drop') {
    const pillParsed = parseStrictBoundedInt(
      payload.pillId,
      pillEffectsCore.PILL_EFFECT_MIN_ID,
      pillEffectsCore.PILL_EFFECT_MAX_ID,
      null
    );
    if (!pillParsed.ok || pillParsed.value === null) {
      return { ok: false, action, reason: 'invalid_pill_id', timestamp: nowMs };
    }
    const horseParsed = parseDevHorseFlag(payload.horse);
    if (!horseParsed.ok) {
      return { ok: false, action, reason: 'invalid_horse_flag', timestamp: nowMs };
    }
    if (action === 'pill_direct') {
      const res = dispatchDevPillTrigger(
        pillParsed.value,
        Object.assign({}, opts, {
          horse: horseParsed.isHorse ? 1 : 0,
          bypassDevGate: true,
          source: 'debug_console',
          nowMs,
          log: logFn,
        })
      );
      return Object.assign({ action }, res);
    }
    const guard = ensurePetWindowReady();
    if (!guard.ok) {
      return { ok: false, action, dispatched: false, blocked: true, reason: guard.reason, timestamp: nowMs };
    }
    const pillId = pillParsed.value;
    const isHorse = horseParsed.isHorse;
    const colorId = isHorse ? pillEffectsCore.HORSE_PILL_COLOR_ID : (pillId % 13) + 1;
    const displayName = pillEffectsCore.getPillDisplayName(pillId) || `pill#${pillId}`;
    guard.win.webContents.send(CHANNELS.DEV_TRIGGER, {
      kind: 'pill_specific',
      pillId,
      isHorse,
      horse: isHorse ? 1 : 0,
      colorId,
      displayName,
      source: 'debug_console',
      accelerator: 'debug_console',
      timestamp: nowMs,
    });
    return {
      ok: true,
      action,
      dispatched: true,
      pillId,
      isHorse,
      horse: isHorse ? 1 : 0,
      colorId,
      displayName,
      channel: CHANNELS.DEV_TRIGGER,
      timestamp: nowMs,
    };
  }

  // 3. 桌面刷物
  if (action === 'spawn_chest') {
    const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : '';
    if (!DEBUG_CONSOLE_CHEST_KIND_SET.has(kind)) {
      return { ok: false, action, reason: 'invalid_chest_kind', timestamp: nowMs };
    }
    const res = dispatchDevChestTrigger(
      kind,
      Object.assign({}, opts, {
        bypassDevGate: true,
        source: 'debug_console',
        nowMs,
        log: logFn,
      })
    );
    return Object.assign({ action }, res);
  }

  if (action === 'spawn_special_drop') {
    const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : '';
    if (!DEV_VALID_SPECIAL_DROP_KINDS.includes(kind)) {
      return { ok: false, action, reason: 'invalid_special_drop_kind', timestamp: nowMs };
    }
    const res = dispatchDevSpecialDropTrigger(
      kind,
      Object.assign({}, opts, {
        bypassDevGate: true,
        source: 'debug_console',
        nowMs,
        log: logFn,
      })
    );
    return Object.assign({ action }, res);
  }

  if (action === 'spawn_coin') {
    const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : '';
    const mapped = DEBUG_CONSOLE_COIN_KIND_MAP[kind] || '';
    if (!mapped) {
      return { ok: false, action, reason: 'invalid_coin_kind', timestamp: nowMs };
    }
    const guard = ensurePetWindowReady();
    if (!guard.ok) {
      return { ok: false, action, dispatched: false, blocked: true, reason: guard.reason, timestamp: nowMs };
    }
    guard.win.webContents.send(CHANNELS.DEV_TRIGGER, {
      kind: mapped,
      source: 'debug_console',
      accelerator: 'debug_console',
      timestamp: nowMs,
    });
    return {
      ok: true,
      action,
      dispatched: true,
      kind,
      triggerKind: mapped,
      channel: CHANNELS.DEV_TRIGGER,
      timestamp: nowMs,
    };
  }

  if (action === 'spawn_bomb' || action === 'spawn_random_card' || action === 'spawn_random_pill') {
    const guard = ensurePetWindowReady();
    if (!guard.ok) {
      return { ok: false, action, dispatched: false, blocked: true, reason: guard.reason, timestamp: nowMs };
    }
    const triggerKind =
      action === 'spawn_bomb'
        ? 'mega_troll_bomb'
        : action === 'spawn_random_card'
          ? 'card'
          : 'pill_random';
    guard.win.webContents.send(CHANNELS.DEV_TRIGGER, {
      kind: triggerKind,
      source: 'debug_console',
      accelerator: 'debug_console',
      timestamp: nowMs,
    });
    return {
      ok: true,
      action,
      dispatched: true,
      triggerKind,
      channel: CHANNELS.DEV_TRIGGER,
      timestamp: nowMs,
    };
  }

  // 4. 补给与状态预设（正式记账、夹紧并落盘广播）
  if (action === 'grant_coins') {
    const amountParsed = parseStrictBoundedInt(payload.amount, 1, 999, 50);
    if (!amountParsed.ok) {
      return { ok: false, action, reason: 'invalid_amount', timestamp: nowMs };
    }
    const amount = amountParsed.value;
    const ecoCfg = getEconomyConfig();
    const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
    const res = economyCore.addCoins(cfg.economy, amount, { nowMs, config: ecoCfg });
    if (!res || !res.ok) {
      return { ok: false, action, reason: 'add_coins_failed', timestamp: nowMs };
    }
    if (opts.dryRun) {
      return {
        ok: true,
        action,
        requested: amount,
        added: res.pocketAdded,
        coins: res.economy.coins,
        coinCap: res.coinCap || economyCore.getCoinCap(res.economy),
        economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
        timestamp: nowMs,
      };
    }
    const savedEco = persistEconomyLedger(res.economy);
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'debug_console_grant_coins',
      deltaCoins: res.pocketAdded,
      skipCareNotice: true,
    });
    return {
      ok: true,
      action,
      requested: amount,
      added: res.pocketAdded,
      coins: savedEco.coins,
      coinCap: res.coinCap || economyCore.getCoinCap(savedEco),
      economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
      timestamp: nowMs,
    };
  }

  if (action === 'grant_keys') {
    const amountParsed = parseStrictBoundedInt(payload.amount, 1, 99, 10);
    if (!amountParsed.ok) {
      return { ok: false, action, reason: 'invalid_amount', timestamp: nowMs };
    }
    const amount = amountParsed.value;
    const ecoCfg = getEconomyConfig();
    const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
    const res = economyCore.addKeys(cfg.economy, amount, { nowMs, config: ecoCfg });
    if (!res || !res.ok) {
      return { ok: false, action, reason: 'add_keys_failed', timestamp: nowMs };
    }
    if (opts.dryRun) {
      return {
        ok: true,
        action,
        requested: amount,
        added: res.pocketAdded,
        keys: res.economy.keys,
        keyCap: res.keyCap || economyCore.DEFAULT_KEY_CAP || 99,
        economy: economyCore.buildEconomyView(res.economy, nowMs, ecoCfg),
        timestamp: nowMs,
      };
    }
    const savedEco = persistEconomyLedger(res.economy);
    broadcastEconomyAndPanel({
      ok: true,
      reason: 'debug_console_grant_keys',
      deltaKeys: res.pocketAdded,
      skipCareNotice: true,
    });
    return {
      ok: true,
      action,
      requested: amount,
      added: res.pocketAdded,
      keys: savedEco.keys,
      keyCap: res.keyCap || economyCore.DEFAULT_KEY_CAP || 99,
      economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
      timestamp: nowMs,
    };
  }

  if (action === 'set_stats_preset') {
    const preset = typeof payload.preset === 'string' ? payload.preset.trim().toLowerCase() : '';
    if (!Object.prototype.hasOwnProperty.call(DEBUG_CONSOLE_STATS_PRESET_MAP, preset)) {
      return { ok: false, action, reason: 'invalid_stats_preset', timestamp: nowMs };
    }
    const targetVal = DEBUG_CONSOLE_STATS_PRESET_MAP[preset];
    const ecoCfg = getEconomyConfig();
    const cfg = opts.config ? sanitizeBusinessConfig(opts.config) : latestConfigCache || loadUserConfig();
    const nextEco = economyCore.sanitizeEconomyState(
      Object.assign({}, cfg.economy, {
        vitality: targetVal,
        fullness: targetVal,
        mood: targetVal,
        last_stat_tick_at: nowMs,
      }),
      ecoCfg
    );
    if (opts.dryRun) {
      return {
        ok: true,
        action,
        preset,
        vitality: nextEco.vitality,
        fullness: nextEco.fullness,
        mood: nextEco.mood,
        economy: economyCore.buildEconomyView(nextEco, nowMs, ecoCfg),
        timestamp: nowMs,
      };
    }
    const savedEco = persistEconomyLedger(nextEco);
    broadcastEconomyAndPanel({
      ok: true,
      reason: `debug_console_stats_${preset}`,
      skipCareNotice: true,
    });
    return {
      ok: true,
      action,
      preset,
      vitality: savedEco.vitality,
      fullness: savedEco.fullness,
      mood: savedEco.mood,
      economy: economyCore.buildEconomyView(savedEco, nowMs, ecoCfg),
      timestamp: nowMs,
    };
  }

  return { ok: false, action, reason: 'invalid_action', timestamp: nowMs };
}

function createDevTriggerHttpServer(deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const dispatchFn =
    typeof opts.dispatchReminder === 'function'
      ? opts.dispatchReminder
      : (type) => dispatchDevReminderTrigger(type, Object.assign({ source: 'http' }, opts));
  const dispatchCardFn =
    typeof opts.dispatchCard === 'function'
      ? opts.dispatchCard
      : (cardId, extra) =>
          dispatchDevCardTrigger(cardId, Object.assign({ source: 'http' }, opts, extra || null));
  const dispatchPillFn =
    typeof opts.dispatchPill === 'function'
      ? opts.dispatchPill
      : (pillId, extra) =>
          dispatchDevPillTrigger(pillId, Object.assign({ source: 'http' }, opts, extra || null));
  const dispatchSpecialDropFn =
    typeof opts.dispatchSpecialDrop === 'function'
      ? opts.dispatchSpecialDrop
      : (kind) => dispatchDevSpecialDropTrigger(kind, Object.assign({ source: 'http' }, opts));
  const dispatchChestFn =
    typeof opts.dispatchChest === 'function'
      ? opts.dispatchChest
      : (kind) => dispatchDevChestTrigger(kind, Object.assign({ source: 'http' }, opts));
  const showcaseController = opts.showcaseController || devCardShowcaseController;
  const pillShowcaseController = opts.pillShowcaseController || devPillShowcaseController;
  const dispatchCardShowcaseFn =
    typeof opts.dispatchCardShowcase === 'function'
      ? opts.dispatchCardShowcase
      : (params) => {
          if (pillShowcaseController && pillShowcaseController.isRunning()) {
            pillShowcaseController.stop('switched_to_card_showcase', { notifyRenderer: false, log: () => {} });
          }
          return showcaseController.start(params, Object.assign({ source: 'http' }, opts));
        };
  const dispatchPillShowcaseFn =
    typeof opts.dispatchPillShowcase === 'function'
      ? opts.dispatchPillShowcase
      : (params) => {
          if (showcaseController && showcaseController.isRunning()) {
            showcaseController.stop('switched_to_pill_showcase', { notifyRenderer: false, log: () => {} });
          }
          return pillShowcaseController.start(params, Object.assign({ source: 'http' }, opts));
        };
  const dispatchShowcaseStopFn =
    typeof opts.dispatchShowcaseStop === 'function'
      ? opts.dispatchShowcaseStop
      : typeof opts.dispatchCardShowcaseStop === 'function'
        ? opts.dispatchCardShowcaseStop
        : () =>
            dispatchDevShowcaseStop(Object.assign({ source: 'http', checkGate: true }, opts), {
              cardController: showcaseController,
              pillController: pillShowcaseController,
            });

  return http.createServer((req, res) => {
    const sendJson = (statusCode, body) => {
      const json = JSON.stringify(body);
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(json);
    };

    if (!isDevTriggersAllowed(opts)) {
      sendJson(403, { ok: false, blocked: true, reason: 'dev_triggers_disabled' });
      return;
    }

    if (req.method !== 'GET') {
      sendJson(405, { ok: false, reason: 'method_not_allowed' });
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_err) {
      sendJson(400, { ok: false, reason: 'invalid_url' });
      return;
    }

    if (parsedUrl.pathname !== '/dev/trigger') {
      sendJson(404, { ok: false, reason: 'not_found' });
      return;
    }

    const type = (parsedUrl.searchParams.get('type') || '').trim().toLowerCase();
    let result;
    if (type === 'card') {
      const cardId = parsedUrl.searchParams.get('cardId');
      const reversed = parsedUrl.searchParams.get('reversed');
      result = dispatchCardFn(cardId, { reversed });
    } else if (type === 'pill') {
      const pillId = parsedUrl.searchParams.get('pillId');
      const horse = parsedUrl.searchParams.get('horse');
      result = dispatchPillFn(pillId, { horse });
    } else if (type === 'special_drop') {
      const kind = parsedUrl.searchParams.get('kind');
      result = dispatchSpecialDropFn(kind);
    } else if (type === 'chest') {
      const kind = parsedUrl.searchParams.get('kind');
      result = dispatchChestFn(kind);
    } else if (type === 'card_showcase') {
      const intervalMs = parsedUrl.searchParams.get('intervalMs');
      const start = parsedUrl.searchParams.get('start');
      result = dispatchCardShowcaseFn({ intervalMs, start });
    } else if (type === 'pill_showcase') {
      const intervalMs = parsedUrl.searchParams.get('intervalMs');
      const start = parsedUrl.searchParams.get('start');
      const horse = parsedUrl.searchParams.get('horse');
      result = dispatchPillShowcaseFn({ intervalMs, start, horse });
    } else if (type === 'showcase_stop') {
      result = dispatchShowcaseStopFn();
    } else {
      result = dispatchFn(type);
    }
    const statusCode = result && Number.isSafeInteger(result.statusCode) ? result.statusCode : 200;
    sendJson(statusCode, result);
  });
}

function startDevTriggerHttpServer(deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  if (!isDevTriggersAllowed(opts)) {
    return null;
  }
  if (devTriggerHttpServer || isQuitting) {
    return devTriggerHttpServer;
  }

  const port =
    Number.isSafeInteger(opts.port) && opts.port >= 0 && opts.port <= 65535
      ? opts.port
      : resolveDevTriggerPort(opts.env || process.env);
  const server = createDevTriggerHttpServer(opts);
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const warnFn = typeof opts.warn === 'function' ? opts.warn : console.warn;

  server.on('listening', () => {
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : port;
    logFn(
      `[dev-trigger] local HTTP trigger listening on http://127.0.0.1:${actualPort}/dev/trigger?type=hourly|sedentary`
    );
  });

  server.on('error', (err) => {
    if (devTriggerHttpServer === server) {
      devTriggerHttpServer = null;
    }
    if (err && err.code === 'EADDRINUSE') {
      warnFn(`[dev-trigger] 本地触发口 127.0.0.1:${port} 端口被占用，已安全降级继续运行。`);
    } else {
      warnFn('[dev-trigger] 本地触发口启动异常，已安全降级继续运行:', err && err.code ? err.code : err);
    }
  });

  try {
    server.listen(port, '127.0.0.1');
    devTriggerHttpServer = server;
    return server;
  } catch (err) {
    warnFn('[dev-trigger] 本地触发口监听异常，已安全降级继续运行:', err && err.code ? err.code : err);
    devTriggerHttpServer = null;
    return null;
  }
}

function stopDevTriggerHttpServer() {
  if (devCardShowcaseController.isRunning()) {
    devCardShowcaseController.stop('window_quit', { notifyRenderer: false });
  }
  if (devPillShowcaseController.isRunning()) {
    devPillShowcaseController.stop('window_quit', { notifyRenderer: false });
  }
  if (!devTriggerHttpServer) return;
  const server = devTriggerHttpServer;
  devTriggerHttpServer = null;
  try {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    server.close();
  } catch (_error) {
    /* 退出清理时静默忽略 */
  }
}

function registerGlobalHotkeys(deps = null) {
  const opts = deps && typeof deps === 'object' ? deps : {};
  const shortcutApi = opts.globalShortcut || globalShortcut;
  const logFn = typeof opts.log === 'function' ? opts.log : console.log;
  const warnFn = typeof opts.warn === 'function' ? opts.warn : console.warn;
  const targetWindowGetter =
    typeof opts.getMainWindow === 'function' ? opts.getMainWindow : () => mainWindow;

  try {
    const f9Cb = () => {
      const win = targetWindowGetter();
      if (win && !win.isDestroyed()) {
        win.webContents.send(CHANNELS.TOGGLE_HUD, { timestamp: Date.now() });
      }
    };
    const ok = opts.globalShortcut
      ? opts.globalShortcut.register('F9', f9Cb)
      : globalShortcut.register('F9', f9Cb);
    if (!ok) {
      warnFn('[main] 全局快捷键 F9 注册失败（可能已被其他程序占用），已安全降级继续运行。');
    }
  } catch (error) {
    warnFn('[main] 全局快捷键 F9 注册异常，已安全降级继续运行:', error);
  }

  // 双保险隔离调试开关：仅 !app.isPackaged && BABY_PLUM_ENABLE_DEV_TRIGGERS=1 时注册调试热键；正式打包 .exe 绝对零注册
  const devEnabled = isDevTriggersAllowed(opts);
  const registeredDevBindings = [];
  if (devEnabled) {
    for (let i = 0; i < DEV_TRIGGER_BINDINGS.length; i += 1) {
      const binding = DEV_TRIGGER_BINDINGS[i];
      let registered = false;
      try {
        registered = Boolean(
          shortcutApi.register(binding.accelerator, () => {
            if (binding.kind === 'reminder_hourly' || binding.kind === 'reminder_sedentary') {
              const reminderType = binding.kind === 'reminder_hourly' ? 'hourly' : 'sedentary';
              dispatchDevReminderTrigger(reminderType, {
                source: 'hotkey',
                accelerator: binding.accelerator,
                isPackaged: 'isPackaged' in opts ? opts.isPackaged : undefined,
                env: opts.env,
                mainWindow: targetWindowGetter(),
                config: opts.config,
                muted: opts.muted,
                spared: opts.spared,
                isFullscreenAppActive: opts.isFullscreenAppActive,
                fullscreenDeps: opts.fullscreenDeps,
                log: logFn,
              });
              return;
            }
            const win = targetWindowGetter();
            if (!win || win.isDestroyed()) {
              logFn(
                `[dev-trigger] ${binding.accelerator} (${binding.kind}) skipped: mainWindow unavailable`
              );
              return;
            }
            logFn(`[dev-trigger] ${binding.accelerator} pressed -> dispatch ${binding.kind}`);
            win.webContents.send(CHANNELS.DEV_TRIGGER, {
              kind: binding.kind,
              accelerator: binding.accelerator,
              timestamp: Date.now(),
            });
          })
        );
      } catch (err) {
        warnFn(`[dev-trigger] globalShortcut.register(${binding.accelerator}) error:`, err);
      }
      registeredDevBindings.push({ accelerator: binding.accelerator, kind: binding.kind, registered });
      logFn(
        `[dev-trigger] globalShortcut.register(${binding.accelerator}) => ${registered} (${binding.kind})`
      );
    }
  }
  return { devEnabled, registeredDevBindings };
}

function registerIpcHandlers() {
  ipcMain.on(CHANNELS.SET_IGNORE_MOUSE, (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    reconcilePanelOpenState();
    if (isContextMenuOpen || isPanelOpen) {
      if (payload.ignore === false && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(CHANNELS.FORCE_THROUGH, {
          reason: isPanelOpen ? 'panel-guard' : 'context-menu-guard',
        });
      }
      return;
    }
    const ignore = Boolean(payload.ignore);
    const forward = 'forward' in payload ? Boolean(payload.forward) : true;
    const dragging = 'dragging' in payload ? Boolean(payload.dragging) : false;
    const heartbeat = 'heartbeat' in payload ? Boolean(payload.heartbeat) : false;
    applyIgnoreMouseEvents(ignore, forward, { dragging, heartbeat });
  });

  ipcMain.handle(CHANNELS.GET_SKILLS_CONFIG, () => loadSkillsConfigOnce());
  ipcMain.handle(CHANNELS.GET_ASSET_BUNDLE, () => loadAssetBundleOnce());
  ipcMain.handle(CHANNELS.GET_BMFONT_BYTES, () => loadBmFontBytesOnce());
  ipcMain.handle(CHANNELS.GET_CONFIG, () => loadUserConfig());
  ipcMain.handle(CHANNELS.SAVE_CONFIG, (_event, patch) => saveUserConfigPatch(patch));
  ipcMain.handle(CHANNELS.SET_INTERACTIVE_ITEM_ENABLED, (_event, payloadOrItemId, enabledArg) =>
    handleSetInteractiveItemEnabledInMain(payloadOrItemId, enabledArg)
  );
  ipcMain.handle(CHANNELS.GET_AGENT_QUOTA, (_event, options) => {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return agentQuotaService.getActiveAgents({ force }).catch(() => ({
      agents: [],
      updatedAt: Date.now(),
    }));
  });
  ipcMain.handle(CHANNELS.GET_FULLSCREEN_STATUS, (_event, options) => {
    const force = Boolean(options && typeof options === 'object' && options.force);
    return getFullscreenStatusCached({ force });
  });
  ipcMain.handle(CHANNELS.GET_POCKET_CATALOG, () =>
    pocketCatalogCore.serializePocketCatalog(loadPocketCatalogOnce())
  );
  ipcMain.handle(CHANNELS.POCKET_COLLECT_CARD, (_event, payload) =>
    handleCollectPocketCardInMain(payload)
  );
  ipcMain.handle(CHANNELS.POCKET_COLLECT_PILL, (_event, payload) =>
    handleCollectPocketPillInMain(payload)
  );
  ipcMain.handle(CHANNELS.POCKET_UNLOCK_RANDOM_ITEM, () =>
    handleUnlockRandomItemInMain()
  );
  ipcMain.handle(CHANNELS.POCKET_REMOVE_RANDOM_ITEMS, (_event, payload) =>
    handleRemoveRandomItemsInMain(payload)
  );
  ipcMain.handle(CHANNELS.BASEMENT_GRANT_KEY, (_event, payload) =>
    handleGrantBasementKeyInMain(payload)
  );
  ipcMain.handle(CHANNELS.BASEMENT_SPEND_KEY, (_event, payload) =>
    handleSpendBasementKeyInMain(payload)
  );
  ipcMain.handle(CHANNELS.CARE_FEED_DROP, (_event, payload) =>
    handleCareFeedDropInMain(payload)
  );
  ipcMain.handle(CHANNELS.CARE_CONSUME_STATUS, (_event, payload) =>
    handleConsumePetStatusInMain(payload)
  );
  ipcMain.handle(CHANNELS.DEBUG_CONSOLE_INVOKE, (_event, payload) =>
    handleDebugConsoleInvokeInMain(payload)
  );
  ipcMain.on(CHANNELS.DEV_TRIGGER_RESULT, (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    notifyDebugConsoleDevOutcome(payload);
    const key = typeof payload.accelerator === 'string' && payload.accelerator ? payload.accelerator : 'dev';
    const kind = typeof payload.kind === 'string' ? payload.kind : 'unknown';
    if (payload.ok) {
      const coord =
        Number.isFinite(payload.x) && Number.isFinite(payload.y)
          ? ` at (${Math.round(payload.x)}, ${Math.round(payload.y)})`
          : '';
      const extra = typeof payload.reason === 'string' && payload.reason ? ` [${payload.reason}]` : '';
      console.log(`[dev-trigger] ${key} (${kind}) OK${coord}${extra}`);
    } else {
      const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'unknown';
      const fallbackFs = getFullscreenStatusCached({ force: false });
      const fg = fallbackFs && fallbackFs.fgDiag ? fallbackFs.fgDiag : null;
      const diag = {
        reason,
        qunsState:
          payload.qunsState !== null && payload.qunsState !== undefined
            ? payload.qunsState
            : fallbackFs.qunsState,
        fullscreenPaused:
          typeof payload.fullscreenPaused === 'boolean'
            ? payload.fullscreenPaused
            : Boolean(fallbackFs.fullscreenPaused),
        fgPid: payload.fgPid !== null && payload.fgPid !== undefined ? payload.fgPid : fg ? fg.fgPid : null,
        fgClassName:
          typeof payload.fgClassName === 'string' && payload.fgClassName.length > 0
            ? payload.fgClassName
            : fg
              ? fg.fgClassName
              : '',
        isVisible:
          typeof payload.isVisible === 'boolean' ? payload.isVisible : fg ? Boolean(fg.isVisible) : null,
        isIconic:
          typeof payload.isIconic === 'boolean' ? payload.isIconic : fg ? Boolean(fg.isIconic) : null,
        fgRect: payload.fgRect || (fg ? fg.fgRect : null),
        monitorRect: payload.monitorRect || (fg ? fg.monitorRect : null),
        activeBombs:
          typeof payload.activeBombs === 'number' && Number.isFinite(payload.activeBombs)
            ? payload.activeBombs
            : null,
      };
      console.log(`[dev-trigger] ${key} (${kind}) BLOCKED: ${JSON.stringify(diag)}`);
    }
  });
  ipcMain.on(CHANNELS.ECONOMY_EARN, (_event, payload) => {
    handleEconomyEarnInMain(payload);
  });

  // 地下室核心引擎 IPC 通道（商店 / 宝箱房 / 骰子房 / 721 图鉴目录）
  ipcMain.handle(CHANNELS.BASEMENT_GET_STATE, () => handleGetBasementStateInMain());
  ipcMain.handle(CHANNELS.BASEMENT_GET_CATALOG_META, () => handleGetItemCatalogMetaInMain());
  ipcMain.handle(CHANNELS.BASEMENT_OPEN_SHOP, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.openShop(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_BUY_SHOP_SLOT, (_event, slotIndex) =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.buyShopSlot(economy, basement, catalog, slotIndex, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_RESTOCK_SHOP, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.restockShop(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_COLLECT_RESTOCK_DROP, (_event, dropId) =>
    executeBasementMutationInMain((economy, basement, _catalog, nowMs) =>
      basementCore.collectShopRestockDrop(economy, basement, dropId, {
        nowMs,
        economyConfig: getEconomyConfig(),
      })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_REFRESH_COOLDOWNS, () =>
    executeBasementMutationInMain((economy, basement, _catalog, nowMs) => {
      const res = basementCore.forceRefreshCooldowns(basement, { nowMs });
      return Object.assign({}, res, { economy });
    })
  );
  ipcMain.handle(CHANNELS.BASEMENT_OPEN_TREASURE, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.openTreasureRoom(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_CLAIM_TREASURE, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.revealAndClaimTreasure(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_CLOSE_TREASURE, (_event, options) =>
    executeBasementMutationInMain((economy, basement) => {
      const res = basementCore.closeTreasureRoom(basement, options && typeof options === 'object' ? options : {});
      return Object.assign({}, res, { economy });
    })
  );
  ipcMain.handle(CHANNELS.BASEMENT_OPEN_DICE, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.openDiceRoom(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_TRIGGER_DICE, () =>
    executeBasementMutationInMain((economy, basement, catalog, nowMs) =>
      basementCore.triggerDiceRoom(economy, basement, catalog, { nowMs, economyConfig: getEconomyConfig() })
    )
  );
  ipcMain.handle(CHANNELS.BASEMENT_CLOSE_DICE, (_event, options) =>
    executeBasementMutationInMain((economy, basement) => {
      const res = basementCore.closeDiceRoom(basement, options && typeof options === 'object' ? options : {});
      return Object.assign({}, res, { economy });
    })
  );
  ipcMain.handle(CHANNELS.BASEMENT_QUERY_COLLECTION, (_event, filters) =>
    handleQueryBasementCollectionInMain(filters)
  );

  // 小羊皮纸显隐与宠物命中区同步：仅展开期间启用 50ms 纯只读外部点击/Esc 轮询，关闭立即停表
  ipcMain.on(CHANNELS.PARCHMENT_STATE, (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (
      payload.pet &&
      typeof payload.pet === 'object' &&
      Number.isFinite(payload.pet.x) &&
      Number.isFinite(payload.pet.y) &&
      Number.isFinite(payload.pet.hitRadius) &&
      payload.pet.hitRadius > 0
    ) {
      parchmentPetTarget = {
        x: payload.pet.x,
        y: payload.pet.y,
        hitRadius: payload.pet.hitRadius,
      };
    }
    const nextVisible = Boolean(payload.visible);
    isParchmentVisible = nextVisible;
    if (nextVisible) {
      startParchmentOutsideClickMonitor();
    } else {
      stopParchmentOutsideClickMonitor();
    }
  });

  ipcMain.on(CHANNELS.WATCHDOG_READY, () => {
    resetThroughPollState({ forceNextSync: true });
    pollThroughCursorNow();
  });

  // 独立控制面板 IPC 通道
  ipcMain.on(CHANNELS.OPEN_PANEL, (_event, payload) => {
    const anchor = payload && payload.anchor && typeof payload.anchor === 'object' ? payload.anchor : null;
    openPanelWindow(anchor);
  });

  ipcMain.on(CHANNELS.SYNC_PANEL_STATE, (_event, snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return;
    const prevFluteVisible = Boolean(latestPanelState && latestPanelState.fluteVisible);
    const forceCursorResync = Boolean(snapshot.forceCursorResync);
    const cleanSnapshot = Object.assign({}, snapshot);
    delete cleanSnapshot.forceCursorResync;
    latestPanelState = Object.assign(buildDefaultPanelState(), cleanSnapshot, { version: APP_VERSION });
    pushPanelStateToWindow();

    // 切入溜溜笛隐藏态（flute_hidden）时立即重置 THROUGH 轮询并补采一次光标，确保静止在笛子上的鼠标首次左键即吹笛召回
    const enteredFlute = !prevFluteVisible && Boolean(latestPanelState.fluteVisible);
    if ((enteredFlute || latestPanelState.spared) && devCardShowcaseController.isRunning()) {
      devCardShowcaseController.stop('spared', { notifyRenderer: false });
    }
    if ((enteredFlute || latestPanelState.spared) && devPillShowcaseController.isRunning()) {
      devPillShowcaseController.stop('spared', { notifyRenderer: false });
    }
    if (enteredFlute || forceCursorResync) {
      resetThroughPollState({ forceNextSync: true });
      pollThroughCursorNow();
    }
  });

  ipcMain.handle(CHANNELS.PANEL_GET_STATE, () => getPanelStateSnapshot());
  ipcMain.handle(CHANNELS.PANEL_GET_ASSETS, () => loadAssetBundleOnce());

  // 双引擎版本更新 IPC 通道
  ipcMain.handle(CHANNELS.UPDATE_GET_STATE, () => getUpdateStateSnapshot());
  ipcMain.handle(CHANNELS.UPDATE_CHECK, () => ensureUpdateService().checkForUpdates({ silent: false }));
  ipcMain.handle(CHANNELS.UPDATE_ACTION, () => ensureUpdateService().triggerUpdateAction());

  // 一键正版《以撒》素材导入 IPC 通道
  ipcMain.handle(CHANNELS.IMPORT_GET_STATE, () => getImportStateSnapshot());
  ipcMain.handle(CHANNELS.IMPORT_START, () => triggerIsaacAssetImport({ source: 'panel' }));

  // 开机自启动与启动溜溜笛 IPC 通道
  ipcMain.handle(CHANNELS.SET_AUTO_START, (_event, enabled) => setAutoStartInMain(Boolean(enabled)));
  ipcMain.handle(CHANNELS.RELEASE_NOTICE_MARK_SEEN, (_event, payload) =>
    handleMarkReleaseNoticeSeenInMain(payload)
  );
  ipcMain.handle(CHANNELS.GET_STARTUP_STATE, () => ({
    shown: isMainWindowShown,
    consumed: startupFluteConsumed,
    disableStartupSfx: String(process.env.BABY_PLUM_DISABLE_STARTUP_SFX || '').trim() === '1',
    isAutoStartLaunch: remindersCore.shouldDelayAutoStartShow({
      isPackaged: Boolean(app && app.isPackaged),
      argv: process.argv,
    }),
  }));
  ipcMain.handle(CHANNELS.CONSUME_STARTUP_FLUTE, () => consumeStartupFluteOnce());

  ipcMain.on(CHANNELS.PANEL_COMMAND, (_event, payload) => {
    handlePanelCommandPayload(payload, {
      handleCareCheckin: handleCareCheckinInMain,
      handleCareSupply: handleCareSupplyInMain,
      handleSetAutoStart: setAutoStartInMain,
      handleSetReminderToggle: handleSetReminderToggleInMain,
      handleSetPanelSize: handleSetPanelSizeInMain,
      hidePanel: hidePanelWindow,
      sendContextAction,
    });
  });

  ipcMain.on(CHANNELS.PANEL_HIDE, () => {
    hidePanelWindow('panel-hide');
  });

  ipcMain.on(CHANNELS.SHOW_CONTEXT_MENU, (_event, descriptor) => {
    popupNativeContextMenu(descriptor);
  });

  ipcMain.on(CHANNELS.SYNC_TRAY_STATE, (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    const spared = Boolean(payload.isSpared);
    const muted = typeof payload.muted === 'boolean' ? payload.muted : isTrayMuted;
    const skin = typeof payload.skin === 'string' && VALID_SKINS.includes(payload.skin) ? payload.skin : currentTraySkin;

    if (spared && devCardShowcaseController.isRunning()) {
      devCardShowcaseController.stop('spared', { notifyRenderer: false });
    }
    if (spared && devPillShowcaseController.isRunning()) {
      devPillShowcaseController.stop('spared', { notifyRenderer: false });
    }
    if (spared !== isTraySpared || muted !== isTrayMuted) {
      rebuildTrayMenu(spared, muted);
    }
    if (skin !== currentTraySkin) {
      currentTraySkin = skin;
      if (tray && !tray.isDestroyed()) {
        try {
          tray.setImage(getSkinTrayIcon(skin));
        } catch (_error) {
          /* 忽略个别系统托盘热换图异常 */
        }
      }
    }
  });

  ipcMain.on(CHANNELS.REQUEST_QUIT, (_event, payload) => {
    hidePanelWindow('app-quit');
    const immediate = Boolean(payload && payload.immediate);
    if (immediate) {
      quitCleanly();
      return;
    }
    const rawTimeout = payload && Number.isFinite(payload.timeoutMs) ? payload.timeoutMs : HARD_QUIT_MAX_MS;
    const timeoutMs = Math.max(200, Math.min(HARD_QUIT_MAX_MS, Math.round(rawTimeout)));
    if (quitFallbackTimer !== null) {
      clearTimeout(quitFallbackTimer);
    }
    quitFallbackTimer = setTimeout(() => {
      quitFallbackTimer = null;
      quitCleanly();
    }, timeoutMs);
  });
}

function handleDisplayMetricsChanged() {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  syncWindowToPrimaryDisplay();
  reassertMainWindowTopmostIfNeeded();
  const workArea = getRelativeWorkArea();
  if (cachedAssetBundle) cachedAssetBundle.workArea = workArea;
  mainWindow.webContents.send(CHANNELS.DISPLAY_WORK_AREA, workArea);
  if (isPanelOpen && panelWindow && !panelWindow.isDestroyed()) {
    const display = screen.getPrimaryDisplay();
    const metrics = computePanelMetricsForWorkArea(getConfiguredPanelSize(), display.workArea);
    const curBounds =
      typeof panelWindow.getBounds === 'function'
        ? panelWindow.getBounds()
        : computePanelWindowPosition(latestPanelState ? latestPanelState.anchor : null);
    const clamped = clampPanelBoundsToWorkArea(curBounds, metrics.width, metrics.height, display.workArea);
    applyPanelWindowBoundsAndZoom(panelWindow, clamped, metrics.effectiveScale);
  }
}

function cleanupResources() {
  stopCaptureWatchdog();
  stopThroughCursorPoll();
  stopParchmentOutsideClickMonitor();
  clearPanelBlurRecheckTimer();
  stopReminderScheduler();
  stopOnlineCareDecayScheduler();
  stopDshLoopbackServer();
  stopDevTriggerHttpServer();
  if (autoStartDelayTimer !== null) {
    clearTimeout(autoStartDelayTimer);
    autoStartDelayTimer = null;
  }
  if (unsubscribeUpdateService) {
    try {
      unsubscribeUpdateService();
    } catch (_error) {
      /* 忽略 */
    }
    unsubscribeUpdateService = null;
  }
  if (updateService) {
    try {
      updateService.dispose();
    } catch (_error) {
      /* 忽略 */
    }
    updateService = null;
  }
  isParchmentVisible = false;
  isContextMenuOpen = false;
  if (quitFallbackTimer !== null) {
    clearTimeout(quitFallbackTimer);
    quitFallbackTimer = null;
  }

  flushConfigOnQuit();

  try {
    globalShortcut.unregisterAll();
  } catch (error) {
    console.warn('[main] 注销全局快捷键时发生异常:', error);
  }

  if (displayListenerAttached) {
    try {
      screen.removeListener('display-metrics-changed', handleDisplayMetricsChanged);
      screen.removeListener('display-added', handleDisplayMetricsChanged);
      screen.removeListener('display-removed', handleDisplayMetricsChanged);
    } catch (_error) {
      /* 忽略 */
    }
    displayListenerAttached = false;
  }

  if (powerListenersAttached && powerMonitor) {
    try {
      powerMonitor.removeListener('suspend', handlePowerSuspend);
      powerMonitor.removeListener('lock-screen', handleLockScreen);
      powerMonitor.removeListener('unlock-screen', handleUnlockScreen);
      powerMonitor.removeListener('resume', handlePowerResume);
    } catch (_error) {
      /* 忽略 */
    }
    powerListenersAttached = false;
  }

  if (tray) {
    try {
      if (!tray.isDestroyed()) tray.destroy();
    } catch (_error) {
      /* 忽略 */
    }
    tray = null;
  }
}

function prepareForUpdateQuitAndInstall(deps = null) {
  if (deps && typeof deps === 'object') {
    if (typeof deps.setIsQuitting === 'function') deps.setIsQuitting(true);
    if (typeof deps.stopBackgroundServices === 'function') deps.stopBackgroundServices();
    if (typeof deps.flushConfig === 'function') deps.flushConfig();
    if (deps.tray) {
      try {
        if (typeof deps.tray.isDestroyed !== 'function' || !deps.tray.isDestroyed()) {
          deps.tray.destroy();
        }
      } catch (_error) {
        /* 忽略 */
      }
    }
    const wins = [deps.panelWindow, deps.mainWindow];
    for (let i = 0; i < wins.length; i += 1) {
      const win = wins[i];
      if (!win) continue;
      try {
        if (typeof win.isDestroyed === 'function' && win.isDestroyed()) continue;
        if (typeof win.removeAllListeners === 'function') {
          win.removeAllListeners('close');
          win.removeAllListeners('blur');
        }
        if (typeof win.hide === 'function') {
          win.hide();
        }
      } catch (_error) {
        /* 忽略 */
      }
    }
    return { ok: true };
  }

  isQuitting = true;
  isPanelOpen = false;
  isParchmentVisible = false;
  isContextMenuOpen = false;

  stopCaptureWatchdog();
  stopThroughCursorPoll();
  stopParchmentOutsideClickMonitor();
  clearPanelBlurRecheckTimer();
  stopReminderScheduler();
  stopOnlineCareDecayScheduler();
  stopDshLoopbackServer();
  stopDevTriggerHttpServer();
  if (autoStartDelayTimer !== null) {
    clearTimeout(autoStartDelayTimer);
    autoStartDelayTimer = null;
  }

  if (quitFallbackTimer !== null) {
    clearTimeout(quitFallbackTimer);
    quitFallbackTimer = null;
  }

  flushConfigOnQuit();

  try {
    globalShortcut.unregisterAll();
  } catch (_error) {
    /* 忽略 */
  }

  if (displayListenerAttached) {
    try {
      screen.removeListener('display-metrics-changed', handleDisplayMetricsChanged);
      screen.removeListener('display-added', handleDisplayMetricsChanged);
      screen.removeListener('display-removed', handleDisplayMetricsChanged);
    } catch (_error) {
      /* 忽略 */
    }
    displayListenerAttached = false;
  }

  if (powerListenersAttached && powerMonitor) {
    try {
      powerMonitor.removeListener('suspend', handlePowerSuspend);
      powerMonitor.removeListener('lock-screen', handleLockScreen);
      powerMonitor.removeListener('unlock-screen', handleUnlockScreen);
      powerMonitor.removeListener('resume', handlePowerResume);
    } catch (_error) {
      /* 忽略 */
    }
    powerListenersAttached = false;
  }

  if (tray) {
    try {
      if (!tray.isDestroyed()) tray.destroy();
    } catch (_error) {
      /* 忽略 */
    }
    tray = null;
  }

  if (panelWindow && !panelWindow.isDestroyed()) {
    try {
      panelWindow.removeAllListeners('close');
      panelWindow.removeAllListeners('blur');
      panelWindow.hide();
    } catch (_error) {
      /* 忽略 */
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.removeAllListeners('close');
      mainWindow.removeAllListeners('blur');
      mainWindow.hide();
    } catch (_error) {
      /* 忽略 */
    }
  }

  return { ok: true };
}

function quitCleanly() {
  if (isQuitting) return;
  isQuitting = true;
  isPanelOpen = false;

  cleanupResources();

  if (panelWindow && !panelWindow.isDestroyed()) {
    try {
      panelWindow.removeAllListeners('close');
      panelWindow.removeAllListeners('blur');
      panelWindow.destroy();
    } catch (_error) {
      /* 忽略 */
    }
    panelWindow = null;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.removeAllListeners('close');
      mainWindow.removeAllListeners('blur');
      mainWindow.destroy();
    } catch (_error) {
      /* 忽略 */
    }
    mainWindow = null;
  }

  app.quit();
}

// ======================== 应用生命周期（严格单实例锁） ========================

function handleSecondInstance() {
  if (isQuitting) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!mainWindow.isVisible()) {
      ensureMainWindowToolWindowStyle(mainWindow);
      mainWindow.showInactive();
    }
    ensureMainWindowToolWindowStyle(mainWindow);
    applyIgnoreMouseEvents(true, true, {
      forceNative: true,
      dragging: false,
      notifyRendererReason: 'second-instance',
    });
  }
  showPanelWindow(null);
}

function bootstrapSingleInstance(deps = null) {
  const appRef = deps && 'app' in deps ? deps.app : app;
  const env = deps && deps.env ? deps.env : process.env;
  const onPrimary = deps && typeof deps.onPrimary === 'function' ? deps.onPrimary : null;
  const onSecond = deps && typeof deps.onSecondInstance === 'function' ? deps.onSecondInstance : handleSecondInstance;

  return runSingleInstanceBootstrap(appRef, env, onPrimary, onSecond);
}

function runSingleInstanceBootstrap(app, env, onPrimary, onSecond) {
  if (!app || typeof app.requestSingleInstanceLock !== 'function') {
    return { skipped: true, acquired: false };
  }

  // 严格在 requestSingleInstanceLock 之前应用隔离 userData 路径
  const isolatedUserDataPath = configureIsolatedUserDataPath(app, env);
  const gotSingleInstanceLock = Boolean(app.requestSingleInstanceLock());
  if (!gotSingleInstanceLock) {
    app.quit();
    return { skipped: false, acquired: false, isolatedUserDataPath };
  }

  app.on('second-instance', () => {
    onSecond();
  });

  if (onPrimary) {
    onPrimary();
  }
  return { skipped: false, acquired: true, isolatedUserDataPath };
}

bootstrapSingleInstance({
  app,
  env: process.env,
  onSecondInstance: handleSecondInstance,
  onPrimary: () => {
    app.whenReady().then(() => {
      const initialCfg = loadUserConfig();
      applyAutoStartSetting(initialCfg.autoStart);
      loadSkillsConfigOnce();
      loadSkinsConfigOnce();
      loadItemCatalogOnce();
      loadAssetBundleOnce();
      preloadSkinTrayIconsOnce();
      startDshLoopbackServer();
      registerIpcHandlers();
      createMainWindow();
      createPanelWindow();
      createTray();
      registerGlobalHotkeys();
      startDevTriggerHttpServer();
      startReminderScheduler();
      startOnlineCareDecayScheduler();
      ensureUpdateService().scheduleStartupCheck();

      // 崩溃/断电恢复检查：若上次素材导入中途异常遗留恢复日志且游戏未运行，自动安全补清新增临时文件
      try {
        const recoveryBase = resolveImportUserDataDir();
        if (recoveryBase) {
          const rec = isaacImporter.recoverFromCrashLog({ userDataDir: recoveryBase });
          if (rec && rec.recovered && (rec.removedFiles > 0 || rec.removedDirs > 0)) {
            console.log(
              `[main] 已自动补清上次异常中断遗留的临时解包文件（文件 ${rec.removedFiles}，目录 ${rec.removedDirs}）`
            );
          }
        }
      } catch (recErr) {
        console.warn('[main] 导入器崩溃恢复检查异常，已安全忽略:', recErr);
      }

      // 打包态启动后非阻塞异步沉淀随包素材至用户外置目录（不阻塞窗口与首帧）
      if (app && app.isPackaged && typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0) {
        const externalBaseDir = resolveExternalRawBaseDir();
        if (externalBaseDir) {
          assetPaths
            .seedExternalRawAssetsAsync({
              sourceRawDir: path.join(process.resourcesPath, 'assets', 'raw'),
              targetRawDir: path.join(externalBaseDir, 'assets', 'raw'),
              appVersion: APP_VERSION,
            })
            .catch((err) => {
              console.warn('[main] 外置素材异步沉淀异常，已安全忽略:', err);
            });
        }
      }

      screen.on('display-metrics-changed', handleDisplayMetricsChanged);
      screen.on('display-added', handleDisplayMetricsChanged);
      screen.on('display-removed', handleDisplayMetricsChanged);
      displayListenerAttached = true;

      if (powerMonitor && typeof powerMonitor.on === 'function') {
        powerMonitor.on('suspend', handlePowerSuspend);
        powerMonitor.on('lock-screen', handleLockScreen);
        powerMonitor.on('unlock-screen', handleUnlockScreen);
        powerMonitor.on('resume', handlePowerResume);
        powerListenersAttached = true;
      }
    });

    app.on('before-quit', () => {
      isQuitting = true;
      cleanupResources();
    });

    app.on('will-quit', () => {
      cleanupResources();
    });

    app.on('window-all-closed', () => {
      cleanupResources();
      app.quit();
    });

    process.on('SIGINT', () => {
      quitCleanly();
    });

    process.on('SIGTERM', () => {
      quitCleanly();
    });
  },
});

function handlePanelCommandPayload(payload, deps) {
  if (!payload || typeof payload !== 'object' || typeof payload.action !== 'string' || !deps) {
    return false;
  }
  if (payload.action === 'care:checkin') {
    if (typeof deps.handleCareCheckin === 'function') deps.handleCareCheckin();
    return true;
  }
  if (payload.action === 'care:supply') {
    if (typeof deps.handleCareSupply === 'function') deps.handleCareSupply(payload.value);
    return true;
  }
  if (payload.action === 'panel-size:set') {
    if (typeof deps.handleSetPanelSize === 'function') deps.handleSetPanelSize(payload.value);
    return true;
  }
  if (payload.action === 'autostart:set') {
    if (typeof deps.handleSetAutoStart === 'function') deps.handleSetAutoStart(Boolean(payload.value));
    return true;
  }
  if (payload.action === 'startup-flute:set') {
    if (typeof deps.handleSetReminderToggle === 'function') {
      deps.handleSetReminderToggle('startupFluteEnabled', Boolean(payload.value));
    }
    return true;
  }
  if (payload.action === 'hourly-chime:set') {
    if (typeof deps.handleSetReminderToggle === 'function') {
      deps.handleSetReminderToggle('hourlyChimeEnabled', Boolean(payload.value));
    }
    return true;
  }
  if (payload.action === 'sedentary-reminder:set') {
    if (typeof deps.handleSetReminderToggle === 'function') {
      deps.handleSetReminderToggle('sedentaryReminderEnabled', Boolean(payload.value));
    }
    return true;
  }
  if (payload.action === 'flute:collapse') {
    if (typeof deps.hidePanel === 'function') deps.hidePanel('flute-collapse');
  } else if (payload.action === 'quit') {
    if (typeof deps.hidePanel === 'function') deps.hidePanel('panel-quit');
  }
  if (typeof deps.sendContextAction === 'function') {
    deps.sendContextAction(payload.action, payload.value);
  }
  return true;
}

module.exports = {
  CHANNELS,
  PANEL_WIDTH,
  PANEL_HEIGHT,
  PANEL_SIZE_SCALES,
  VALID_PANEL_SIZES,
  DEFAULT_PANEL_SIZE,
  PANEL_WORKAREA_MAX_RATIO,
  PANEL_BLUR_GUARD_MS,
  normalizePanelSize,
  computePanelMetricsForWorkArea,
  clampPanelBoundsToWorkArea,
  applyPanelWindowBoundsAndZoom,
  computePanelWindowPosition,
  handleSetPanelSizeInMain,
  CAPTURE_STALE_OUTSIDE_MS,
  CAPTURE_IDLE_RESYNC_MS,
  DRAG_FALLBACK_TIMEOUT_MS,
  THROUGH_POLL_INTERVAL_MS,
  configureIsolatedUserDataPath,
  resolveConfigDirectory,
  migrateLegacyExeConfigIfNeeded,
  resolveExternalRawBaseDir,
  getRawAssetResolveOptions,
  resolveUserRawAssetsDir,
  RAW_ASSETS_README_FILENAME,
  dirHasVisibleFiles,
  openExternalRawAssetsDir,
  triggerIsaacAssetImport,
  reloadRuntimeAssetsAfterImport,
  getImportStateSnapshot,
  loadAssetBundleOnce,
  scanSfxBundleOnce,
  V102_SFX_SLOTS,
  DEV_TRIGGER_DEFAULT_PORT,
  DEV_TRIGGER_BINDINGS,
  isDevTriggersAllowed,
  resolveDevTriggerPort,
  dispatchDevReminderTrigger,
  resolveDevTarotCardId,
  dispatchDevCardTrigger,
  dispatchDevPillTrigger,
  dispatchDevSpecialDropTrigger,
  dispatchDevChestTrigger,
  createDevCardShowcaseController,
  createDevPillShowcaseController,
  dispatchDevCardShowcaseTrigger,
  dispatchDevCardShowcaseStop,
  dispatchDevPillShowcaseTrigger,
  dispatchDevPillShowcaseStop,
  dispatchDevShowcaseStop,
  DEV_CARD_SHOWCASE_DEFAULT_INTERVAL_MS,
  DEV_CARD_SHOWCASE_MIN_INTERVAL_MS,
  DEV_CARD_SHOWCASE_MAX_INTERVAL_MS,
  DEV_PILL_SHOWCASE_DEFAULT_INTERVAL_MS,
  DEV_PILL_SHOWCASE_MIN_INTERVAL_MS,
  DEV_PILL_SHOWCASE_MAX_INTERVAL_MS,
  DEV_PILL_SHOWCASE_TOTAL,
  DEBUG_CONSOLE_ALLOWED_ACTIONS,
  buildDebugConsoleCatalog,
  broadcastDebugConsoleStatus,
  getDebugConsoleStatusSnapshot,
  handleDebugConsoleInvokeInMain,
  notifyDebugConsoleDevOutcome,
  createDevTriggerHttpServer,
  startDevTriggerHttpServer,
  stopDevTriggerHttpServer,
  registerGlobalHotkeys,
  loadPocketCatalogOnce,
  createDesktopShortcut,
  prepareForUpdateQuitAndInstall,
  buildTrayMenuTemplate,
  applyAutoStartSetting,
  setAutoStartInMain,
  presentMainWindowOnReady,
  consumeStartupFluteOnce,
  isFullscreenAppActive,
  evaluateForegroundWindowFullscreen,
  inspectExternalForegroundWindow,
  getFullscreenStatusCached,
  handleEconomyEarnInMain,
  handleCollectPocketCardInMain,
  handleCollectPocketPillInMain,
  handleUnlockRandomItemInMain,
  handleRemoveRandomItemsInMain,
  handleGrantBasementKeyInMain,
  handleSpendBasementKeyInMain,
  handleCareFeedDropInMain,
  handleConsumePetStatusInMain,
  runOnlineCareDecayTickInMain,
  pauseOnlineCareDecayForSleepOrLock,
  resumeOnlineCareDecayAfterSleepOrLock,
  startOnlineCareDecayScheduler,
  stopOnlineCareDecayScheduler,
  bootstrapSingleInstance,
  RELEASE_NOTICE_VERSION,
  sanitizeReleaseNoticeVersion,
  shouldAutoShowReleaseNotice,
  buildReleaseNoticeSnapshot,
  handleMarkReleaseNoticeSeenInMain,
  sanitizeDisabledInteractiveIds,
  sanitizeBusinessConfig,
  toggleInteractiveItemEnabled,
  isPanelOrDevToolsFocused,
  handlePanelBlurEvent,
  reconcilePanelOpenState,
  isForegroundWindowUipiProtected,
  resolveWatchdogPhysicalButtonsDown,
  evaluateCaptureWatchdogTick,
  runThroughCursorPollTick,
  runParchmentMonitorTick,
  notifyParchmentClose,
  handlePanelCommandPayload,
  popupNativeContextMenu,
  ensureMainWindowToolWindowStyle,
  reassertMainWindowTopmostIfNeeded,
  shouldReloadAfterRendererGone,
  RENDERER_RECOVERY_WINDOW_MS,
  RENDERER_RECOVERY_MAX_RELOADS,
  WIN32_GWL_EXSTYLE,
  WIN32_WS_EX_TOOLWINDOW,
  WIN32_WS_EX_APPWINDOW,
  WIN32_SWP_FRAMECHANGED_FLAGS,
};
