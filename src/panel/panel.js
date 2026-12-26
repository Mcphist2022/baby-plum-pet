/**
 * 糖梅宝宝桌宠 · 原版《以撒》纸面风格宽屏控制面板脚本（M5.1 Batch 3 重做版）
 *
 * 职责：
 *   - 全面接入共享 BMFont v3 二进制官中字体渲染器（src/core/isaac_bmfont.js），无 raw 时自动无缝回退 IsaacPixelCJK。
 *   - 启动期从预加载原版图集离屏裁切撕边纸 9-slice（prompt_rebirthdata.png / challengemenucustom.png）、
 *     图钉（charactermenubg.png）与 ► 指针（optionsmenu.png），彻底移除现代黑框与标题栏。
 *   - 解析 optionsmenu.anm2 精确切出 11 帧手绘竖杠刻度条 Adjustor1（0–10 档），支持点击与拖拽实时调节音效音量。
 *   - 布尔开关全面采用裸纸手写大号「开 / 关」并配 ► 指针与原版纸张/菜单音效。
 *   - 完整保留 4 个实装 Tab（养成 / 换肤 / 定时 / 设置）全部既有交互逻辑。
 */
(function (root) {
  'use strict';

  const ns = root.BabyPlum || {};
  const bridge = root.babyPlumPanel || null;
  const economyHelper = ns.economy || null;
  const PANEL_INK = Object.freeze({
    primary: '#2b2420',
    secondary: '#6a5f56',
    reward: '#5e534a',
    mutedOff: '#8a7e75',
    accent: '#7d2922',
    xpFill: '#3a312c',
    xpEmpty: '#c2b8ae',
  });

  const STATE_BADGE_MAP = Object.freeze({
    IDLE: '待机中',
    DRAGGING: '拖拽中',
    HAPPY: '开心互动',
    SLAM: '大坐中',
    SPIN: '螺旋中',
    BOUNCE: '反弹中',
    LEAVING: '挥手离开',
    SPARED: '溜溜笛收起',
    SUMMONING: '召回中',
    DEFEATED: '击破演出',
    HIDDEN: '隐藏复活中',
  });

  const TEAR_THEME_LABELS = Object.freeze({
    red: '血红泪弹',
    white: '乳白 Hush 泪弹',
    purple: '梅子紫泪弹',
  });

  // ui_hearts.png (112x64) 原版 16x16 精确裁切坐标
  const HEART_CROPS = Object.freeze({
    red: {
      full: { x: 0, y: 0 },
      half: { x: 16, y: 0 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#941f24',
      fallbackEmpty: '#a3928c',
    },
    coin: {
      full: { x: 80, y: 0 },
      half: { x: 80, y: 16 },
      empty: { x: 96, y: 0 },
      fallbackFull: '#b47412',
      fallbackEmpty: '#a3928c',
    },
    blue: {
      full: { x: 0, y: 16 },
      half: { x: 16, y: 16 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#33658a',
      fallbackEmpty: '#a3928c',
    },
  });

  function formatCountdown(ms) {
    if (typeof ns.formatRemainingTime === 'function') {
      return ns.formatRemainingTime(ms);
    }
    const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const totalSec = Math.ceil(safeMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function validateMinutes(val) {
    if (typeof ns.validateCustomMinutes === 'function') {
      return ns.validateCustomMinutes(val);
    }
    const str = String(val ?? '').trim();
    if (!/^\d+$/.test(str)) {
      return { valid: false, minutes: null, error: '仅支持 1~180 的正整数分钟' };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < 1 || num > 180) {
      return { valid: false, minutes: null, error: '分钟数需在 1~180 之间' };
    }
    return { valid: true, minutes: num, error: '' };
  }

  function trimTransparentCanvas(srcCanvas, alphaThreshold = 8) {
    if (!srcCanvas || typeof document === 'undefined') return srcCanvas;
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const ctx = srcCanvas.getContext('2d');
    if (!ctx || w <= 0 || h <= 0) return srcCanvas;
    try {
      const data = ctx.getImageData(0, 0, w, h).data;
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < h; y += 1) {
        const rowOff = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          if (data[rowOff + x * 4 + 3] > alphaThreshold) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return srcCanvas;
      const cw = maxX - minX + 1;
      const ch = maxY - minY + 1;
      if (minX === 0 && minY === 0 && cw === w && ch === h) return srcCanvas;
      const trimmed = document.createElement('canvas');
      trimmed.width = cw;
      trimmed.height = ch;
      const tctx = trimmed.getContext('2d');
      if (!tctx) return srcCanvas;
      tctx.imageSmoothingEnabled = false;
      tctx.drawImage(srcCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
      return trimmed;
    } catch (_err) {
      return srcCanvas;
    }
  }

  function findRowOpaqueSpan(imgData, width, rowY, alphaThreshold = 8) {
    const rowOff = rowY * width * 4;
    let left = -1;
    let right = -1;
    for (let x = 0; x < width; x += 1) {
      if (imgData[rowOff + x * 4 + 3] > alphaThreshold) {
        if (left < 0) left = x;
        right = x;
      }
    }
    return { left, right };
  }

  function sliceToDataUrl(img, sx, sy, sw, sh, options = {}) {
    if (!img || typeof document === 'undefined') return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const out = options.trimTransparent ? trimTransparentCanvas(canvas) : canvas;
      return out.toDataURL('image/png');
    } catch (_err) {
      return null;
    }
  }

  /**
   * 精确拼接 challengemenucustom.png 便签纸面：
   *   - 去掉底部 6 行全透明空白（208..249 共 42 行）；
   *   - 自动匹配上下段左右描边衔接行并紧裁四周透明留白，杜绝接缝错位与外圈白边。
   */
  function buildChallengeCardDataUrl(img) {
    if (!img || typeof document === 'undefined') return null;
    try {
      const topH = 112;
      const bottomH = 42; // 原 48 行末尾含 6 行全透明空白
      const topCanvas = document.createElement('canvas');
      topCanvas.width = 256;
      topCanvas.height = topH;
      const topCtx = topCanvas.getContext('2d');
      const botCanvas = document.createElement('canvas');
      botCanvas.width = 256;
      botCanvas.height = bottomH;
      const botCtx = botCanvas.getContext('2d');
      if (!topCtx || !botCtx) return null;

      topCtx.imageSmoothingEnabled = false;
      botCtx.imageSmoothingEnabled = false;
      topCtx.drawImage(img, 0, 48, 256, topH, 0, 0, 256, topH);
      botCtx.drawImage(img, 0, 208, 256, bottomH, 0, 0, 256, bottomH);

      // 寻找 topCanvas 末尾区（76..111）与 botCanvas 首行左右边线最贴合的接合行，消除接缝错位
      let joinTopH = topH;
      let botShiftX = 0;
      try {
        const topData = topCtx.getImageData(0, 0, 256, topH).data;
        const botData = botCtx.getImageData(0, 0, 256, bottomH).data;
        const botSpan = findRowOpaqueSpan(botData, 256, 0);
        if (botSpan.left >= 0 && botSpan.right >= botSpan.left) {
          let bestScore = Infinity;
          for (let y = 76; y < topH; y += 1) {
            const topSpan = findRowOpaqueSpan(topData, 256, y);
            if (topSpan.left < 0) continue;
            const leftDiff = Math.abs(topSpan.left - botSpan.left);
            const rightDiff = Math.abs(topSpan.right - botSpan.right);
            const score = leftDiff + rightDiff;
            if (score < bestScore) {
              bestScore = score;
              joinTopH = y + 1;
              botShiftX = Math.round(((topSpan.left - botSpan.left) + (topSpan.right - botSpan.right)) / 2);
            }
          }
          if (Math.abs(botShiftX) > 4) {
            botShiftX = 0;
          }
        }
      } catch (_err) {
        joinTopH = topH;
        botShiftX = 0;
      }

      const merged = document.createElement('canvas');
      merged.width = 256;
      merged.height = joinTopH + bottomH;
      const mctx = merged.getContext('2d');
      if (!mctx) return null;
      mctx.imageSmoothingEnabled = false;
      mctx.drawImage(topCanvas, 0, 0, 256, joinTopH, 0, 0, 256, joinTopH);
      mctx.drawImage(botCanvas, 0, 0, 256, bottomH, botShiftX, joinTopH, 256, bottomH);

      const trimmed = trimTransparentCanvas(merged);
      return trimmed.toDataURL('image/png');
    } catch (_err) {
      return null;
    }
  }

  function injectIsaacUiSprites(images) {
    const rootStyle = document.documentElement.style;

    // 1. 空白撕边纸 9-slice（prompt_rebirthdata.png (0,208,400,192)，紧裁外圈全透明边）
    const blankPaperUrl = sliceToDataUrl(images.uiPromptRebirth, 0, 208, 400, 192, { trimTransparent: true });
    if (blankPaperUrl) {
      rootStyle.setProperty('--ui-paper-blank-url', `url("${blankPaperUrl}")`);
    }

    // 2. 便签/导航撕边纸（challengemenucustom.png 去底 6 行空白 + 齐缝拼接，缺图回退 blankPaperUrl）
    const cardPaperUrl = buildChallengeCardDataUrl(images.uiChallengeCustom) || blankPaperUrl;
    if (cardPaperUrl) {
      rootStyle.setProperty('--ui-paper-card-url', `url("${cardPaperUrl}")`);
    }

    if (!blankPaperUrl && !cardPaperUrl) {
      document.documentElement.classList.add('no-paper-sprites');
    } else {
      document.documentElement.classList.remove('no-paper-sprites');
    }

    // 3. 独立图钉（charactermenubg.png (480,0,32,32)）
    const pinUrl = sliceToDataUrl(images.uiCharacterMenuBg, 480, 0, 32, 32);
    if (pinUrl) {
      rootStyle.setProperty('--ui-pin-url', `url("${pinUrl}")`);
    }

    // 4. ► 指针（optionsmenu.png (235,24,18,22)）
    const cursorUrl = sliceToDataUrl(images.uiOptionsMenu, 235, 24, 18, 22);
    if (cursorUrl) {
      rootStyle.setProperty('--ui-cursor-url', `url("${cursorUrl}")`);
    }
  }

  function formatPickupCount(value, cap = 99) {
    if (economyHelper && typeof economyHelper.formatPickupCount === 'function') {
      return economyHelper.formatPickupCount(value, cap);
    }
    const safeCap = typeof cap === 'number' && Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : 99;
    const digits = safeCap >= 100 ? String(safeCap).length : 2;
    const safeVal = Number.isFinite(value) ? Math.floor(value) : 0;
    const clamped = Math.min(safeCap, Math.max(0, safeVal));
    return String(clamped).padStart(digits, '0');
  }

  function drawPickupCoinIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      ctx.drawImage(hudPickupsImg, 0, 0, 16, 16, 0, 0, canvasEl.width, canvasEl.height);
      return;
    }
    // 无 raw 像素画布兜底：原版风格金黄像素硬币
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(4, 2, 8, 12);
    ctx.fillRect(3, 4, 10, 8);
    ctx.fillStyle = '#d9a426';
    ctx.fillRect(5, 3, 6, 10);
    ctx.fillRect(4, 5, 8, 6);
    ctx.fillStyle = '#fae17d';
    ctx.fillRect(6, 4, 3, 5);
  }

  function drawPickupKeyIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      // hudpickups.png (128x80) 第一行第 2 格 (16, 0, 16, 16) 为以撒原版银钥匙
      ctx.drawImage(hudPickupsImg, 16, 0, 16, 16, 0, 0, canvasEl.width, canvasEl.height);
      return;
    }
    // 无 raw 像素画布兜底：原版风格斜向像素银钥匙
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(6, 1, 7, 7);
    ctx.fillRect(5, 6, 6, 4);
    ctx.fillRect(3, 8, 6, 6);
    ctx.fillRect(2, 10, 5, 5);
    ctx.fillStyle = '#bfc5cc';
    ctx.fillRect(7, 2, 5, 5);
    ctx.fillRect(6, 7, 3, 3);
    ctx.fillRect(4, 9, 4, 4);
    ctx.fillRect(3, 11, 2, 3);
    ctx.fillStyle = '#1b1411';
    ctx.fillRect(9, 4, 2, 2);
    ctx.fillStyle = '#eef2f6';
    ctx.fillRect(7, 2, 3, 1);
    ctx.fillRect(6, 7, 1, 2);
    ctx.fillRect(4, 9, 1, 2);
  }

  function drawHeartMeter(canvasEl, value, styleKey, uiHeartsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;

    const style = HEART_CROPS[styleKey] || HEART_CROPS.red;
    const safeVal = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
    const halfUnits = Math.round(safeVal / 10);
    const heartSize = Math.min(14, canvasEl.height);
    const stride = Math.max(14, Math.floor((canvasEl.width - heartSize) / 4));

    for (let i = 0; i < 5; i += 1) {
      const heartFill = Math.max(0, Math.min(2, halfUnits - i * 2));
      const dx = i * stride;
      const dy = 0;
      if (uiHeartsImg) {
        const crop = heartFill >= 2 ? style.full : heartFill === 1 ? style.half : style.empty;
        ctx.drawImage(uiHeartsImg, crop.x, crop.y, 16, 16, dx, dy, heartSize, heartSize);
      } else {
        ctx.fillStyle = heartFill > 0 ? style.fallbackFull : style.fallbackEmpty;
        ctx.fillRect(dx + 2, dy + 2, heartFill === 1 ? 5 : 10, 9);
      }
    }
  }

  function drawXpSketchBar(canvasEl, ratio) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
    const totalTicks = 24;
    const filled = Math.round(clamped * totalTicks);
    const step = w / totalTicks;

    for (let i = 0; i < totalTicks; i += 1) {
      const x = Math.round(i * step + 1);
      const barH = i % 3 === 0 ? h - 1 : h - 2;
      const y = Math.round((h - barH) / 2);
      ctx.fillStyle = i < filled ? PANEL_INK.xpFill : PANEL_INK.xpEmpty;
      ctx.fillRect(x, y, Math.max(4, Math.floor(step * 0.56)), barH);
    }
  }

  async function initPanel() {
    const avatarCanvas = document.getElementById('avatar-canvas');
    const avatarCtx = avatarCanvas ? avatarCanvas.getContext('2d') : null;
    const pickupCoinCanvas = document.getElementById('pickup-coin-canvas');
    const pickupKeyCanvas = document.getElementById('pickup-key-canvas');
    const closeBtn = document.getElementById('btn-close-panel');
    const closeXCanvas = document.getElementById('bm-close-x');
    const tabBtns = Array.from(document.querySelectorAll('.tab-item'));
    const tabPanes = Array.from(document.querySelectorAll('.tab-pane'));

    // 左侧档案与独立硬币/钥匙小羊皮纸 BMFont Canvas
    const bmFormName = document.getElementById('bm-form-name');
    const bmLevelTag = document.getElementById('bm-level-tag');
    const bmStateLuck = document.getElementById('bm-state-luck');
    const bmCoinValue = document.getElementById('bm-coin-value');
    const bmKeyValue = document.getElementById('bm-key-value');
    const badgeTimerEl = document.getElementById('badge-timer');
    const bmBadgeTimer = document.getElementById('bm-badge-timer');

    // 养成与互动控件
    const bmXpText = document.getElementById('bm-xp-text');
    const xpSketchCanvas = document.getElementById('xp-sketch-canvas');
    const heartsVitalityCanvas = document.getElementById('hearts-vitality');
    const heartsFullnessCanvas = document.getElementById('hearts-fullness');
    const heartsMoodCanvas = document.getElementById('hearts-mood');
    const bmValVitality = document.getElementById('bm-val-vitality');
    const bmValFullness = document.getElementById('bm-val-fullness');
    const bmValMood = document.getElementById('bm-val-mood');
    const bmCheckinStreak = document.getElementById('bm-checkin-streak');
    const dailyCheckinBtn = document.getElementById('btn-daily-checkin');
    const checkinMarkEl = document.getElementById('checkin-mark');
    const bmCheckinTitle = document.getElementById('bm-checkin-title');
    const bmCheckinSub = document.getElementById('bm-checkin-sub');
    const supplyGridEl = document.getElementById('supply-grid');
    const careNoticeEl = document.getElementById('care-notice');
    const bmCareNotice = document.getElementById('bm-care-notice');

    const skillBtns = Array.from(document.querySelectorAll('.skill-btn'));
    const bmInteractHint = document.getElementById('bm-interact-hint');
    const fluteToggleBtn = document.getElementById('btn-flute-toggle');
    const bmFluteToggle = document.getElementById('bm-flute-toggle');
    const resetPosBtn = document.getElementById('btn-reset-pos');

    // 换肤与体型
    const skinGridEl = document.getElementById('skin-grid');
    const scaleBtns = Array.from(document.querySelectorAll('.scale-btn'));

    // 专注定时
    const bmTimerStatus = document.getElementById('bm-timer-status');
    const bmTimerCountdown = document.getElementById('bm-timer-countdown');
    const timerRewardBannerEl = document.getElementById('timer-reward-banner');
    const bmTimerReward = document.getElementById('bm-timer-reward');
    const timerPresetBtns = Array.from(document.querySelectorAll('.timer-preset-btn'));
    const customMinutesInput = document.getElementById('custom-minutes-input');
    const bmCustomReward = document.getElementById('bm-custom-reward');
    const startCustomTimerBtn = document.getElementById('btn-start-custom-timer');
    const customTimerErrorEl = document.getElementById('custom-timer-error');
    const bmCustomError = document.getElementById('bm-custom-error');
    const cancelTimerBtn = document.getElementById('btn-cancel-timer');
    const bmCancelTimer = document.getElementById('bm-cancel-timer');

    // 系统设置
    const muteSwitchBtn = document.getElementById('toggle-mute');
    const bmToggleMute = document.getElementById('bm-toggle-mute');
    const adjustorCanvas = document.getElementById('sfx-volume-adjustor');
    const bmSfxVolume = document.getElementById('bm-sfx-volume');
    const tearsSwitchBtn = document.getElementById('toggle-tears');
    const bmToggleTears = document.getElementById('bm-toggle-tears');
    const coinDropSwitchBtn = document.getElementById('toggle-coin-drop');
    const bmToggleCoinDrop = document.getElementById('bm-toggle-coin-drop');
    const hudSwitchBtn = document.getElementById('toggle-hud');
    const bmToggleHud = document.getElementById('bm-toggle-hud');
    const bmAppVersion = document.getElementById('bm-app-version');
    const safeQuitBtn = document.getElementById('btn-safe-quit');

    let state = {
      skin: 'classic',
      effectiveSkin: 'classic',
      scale: 2,
      muted: false,
      sfxVolume: 3,
      tearsEnabled: true,
      coinDropEnabled: true,
      economy: {
        coins: 0,
        keys: 0,
        has_deep_pockets: false,
        coinCap: 99,
        keyCap: 99,
        xp: 0,
        level: 1,
        title: '地下室小梅宝',
        currentLevelXp: 0,
        nextLevelXp: 50,
        xpProgressRatio: 0,
        vitality: 80,
        fullness: 80,
        mood: 80,
        luck: 0,
        effectiveLuck: 0,
        checkedInToday: false,
        checkin_streak: 0,
        total_coins_earned: 0,
        supplies: economyHelper ? economyHelper.DEFAULT_ECONOMY_CONFIG.supplies : [],
      },
      careNotice: null,
      hudVisible: false,
      petState: 'idle',
      stateLabel: 'IDLE',
      isSpared: false,
      fluteVisible: false,
      petInteractive: true,
      version: '0.1.0',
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

    const spriteLoader = ns.SpriteLoader ? new ns.SpriteLoader() : null;
    const uiAudio = ns.AudioManager ? new ns.AudioManager({ muted: false, sfxVolume: 3 }) : null;
    const bmfont = ns.IsaacBMFont
      ? new ns.IsaacBMFont({
          readBytes:
            bridge && typeof bridge.getBmFontBytes === 'function' ? () => bridge.getBmFontBytes() : null,
        })
      : null;

    const [initialState, assetBundle] = await Promise.all([
      bridge && typeof bridge.getState === 'function' ? bridge.getState().catch(() => null) : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
      bmfont ? bmfont.load() : Promise.resolve(null),
    ]);

    if (initialState && typeof initialState === 'object') {
      state = Object.assign({}, state, initialState);
    }

    if (uiAudio) {
      uiAudio.setMuted(Boolean(state.muted));
      uiAudio.setVolume(typeof state.sfxVolume === 'number' ? state.sfxVolume : 3);
      if (assetBundle && assetBundle.sfx) {
        await uiAudio.preloadFromBundle(assetBundle.sfx);
      }
    }

    function playUiSfx(name) {
      if (!uiAudio) return;
      uiAudio.unlock();
      uiAudio.play(name);
    }

    if (spriteLoader && assetBundle) {
      await spriteLoader.loadFromBundle(assetBundle);
    }

    const adjustorFrames =
      typeof ns.parseAdjustor1FramesFromAnm2 === 'function'
        ? ns.parseAdjustor1FramesFromAnm2(assetBundle && assetBundle.anm2 ? assetBundle.anm2.optionsMenu : '')
        : ns.DEFAULT_ADJUSTOR1_FRAMES;

    const skinsManifest =
      spriteLoader && typeof spriteLoader.getSkinsManifest === 'function'
        ? spriteLoader.getSkinsManifest()
        : ns.DEFAULT_SKINS_MANIFEST;

    if (spriteLoader && spriteLoader.images) {
      injectIsaacUiSprites(spriteLoader.images);
    }

    const uiHeartsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiHearts : null;
    const hudPickupsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.hudPickups : null;
    const uiOptionsMenuImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiOptionsMenu : null;
    drawPickupCoinIcon(pickupCoinCanvas, hudPickupsImg);
    drawPickupKeyIcon(pickupKeyCanvas, hudPickupsImg);

    // BMFont 文本绘制缓存：避免同文本/同样式重复重绘
    const bmCache = new WeakMap();
    function paintBmText(canvasEl, text, options = {}) {
      if (!canvasEl || !bmfont) return;
      const str = text === null || text === undefined ? '' : String(text);
      const scale = Number.isFinite(options.scale) ? options.scale : 1;
      const color = options.color || PANEL_INK.primary;
      const jitter = options.jitter || 'handwritten';
      const seed = options.seed !== undefined ? options.seed : str;
      const key = `${str}|${scale}|${color}|${jitter}|${seed}`;
      if (bmCache.get(canvasEl) === key) return;
      bmCache.set(canvasEl, key);
      bmfont.renderToCanvasElement(canvasEl, str, {
        scale,
        color,
        jitter,
        seed,
        padX: Number.isFinite(options.padX) ? options.padX : undefined,
        padY: Number.isFinite(options.padY) ? options.padY : undefined,
      });
    }

    function paintStaticBmLabels() {
      paintBmText(closeXCanvas, '×', { scale: 0.92, color: PANEL_INK.primary, jitter: 'handwritten', seed: 'close-x', padX: 3, padY: 1 });

      const staticEls = document.querySelectorAll('[data-bm-static]');
      for (const el of staticEls) {
        const text = el.getAttribute('data-bm-static') || '';
        const scale = Number(el.getAttribute('data-bm-scale')) || 1;
        const jitter = el.getAttribute('data-bm-jitter') || 'handwritten';
        const colorKey = el.getAttribute('data-bm-color') || 'primary';
        const color = PANEL_INK[colorKey] || colorKey || PANEL_INK.primary;
        paintBmText(el, text, { scale, jitter, color, seed: text });
      }
    }

    let activeTabId = 'nurture';
    function renderTabLabels() {
      for (const btn of tabBtns) {
        const canvas = btn.querySelector('.tab-bm');
        const label = canvas ? canvas.getAttribute('data-tab-label') || '' : '';
        const active = btn.dataset.tab === activeTabId;
        paintBmText(canvas, label, {
          scale: 0.9,
          color: active ? PANEL_INK.accent : PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `tab:${btn.dataset.tab}`,
        });
      }
    }

    paintStaticBmLabels();
    renderTabLabels();

    // 1. 构建 4 套裸纸皮肤入口（严格单 ► 指针逻辑）
    const skinCards = new Map();
    const skinOrder = Array.isArray(skinsManifest.skins) ? skinsManifest.skins.map((s) => s.id) : [];

    function clearSkinHoverState() {
      if (!skinGridEl) return;
      skinGridEl.classList.remove('has-hover');
      for (const entry of skinCards.values()) {
        entry.card.classList.remove('hovered');
      }
    }

    function drawSkinPreview(canvasEl, skinDef) {
      if (!canvasEl) return;
      const ctx = canvasEl.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.imageSmoothingEnabled = false;

      const img =
        spriteLoader && spriteLoader.images ? spriteLoader.images[skinDef.sheet_key] || spriteLoader.images.babyplum : null;
      if (img && skinDef.preview_crop) {
        const c = skinDef.preview_crop;
        const size = Math.min(canvasEl.width, canvasEl.height);
        ctx.drawImage(img, c.x, c.y, c.width, c.height, 0, 0, size, size);
      } else {
        ctx.fillStyle = skinDef.accent_color || '#7d2922';
        ctx.fillRect(6, 6, 30, 30);
      }
    }

    function buildSkinCards() {
      if (!skinGridEl || !skinsManifest || !Array.isArray(skinsManifest.skins)) return;
      skinGridEl.innerHTML = '';
      skinCards.clear();

      for (const skinDef of skinsManifest.skins) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'skin-item';
        card.dataset.skin = skinDef.id;
        card.setAttribute('aria-label', skinDef.name);

        const cursor = document.createElement('span');
        cursor.className = 'mini-cursor';
        cursor.setAttribute('aria-hidden', 'true');

        const previewCanvas = document.createElement('canvas');
        previewCanvas.className = 'skin-preview-canvas';
        previewCanvas.width = 32;
        previewCanvas.height = 32;
        drawSkinPreview(previewCanvas, skinDef);

        const info = document.createElement('div');
        info.className = 'skin-info';
        const nameCanvas = document.createElement('canvas');
        nameCanvas.className = 'bm-canvas';
        const subCanvas = document.createElement('canvas');
        subCanvas.className = 'bm-canvas';
        const tearCanvas = document.createElement('canvas');
        tearCanvas.className = 'bm-canvas';

        paintBmText(subCanvas, skinDef.subtitle || '', {
          scale: 0.44,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `skin-sub:${skinDef.id}`,
          padY: 1,
        });
        paintBmText(tearCanvas, TEAR_THEME_LABELS[skinDef.tear_theme] || TEAR_THEME_LABELS.red, {
          scale: 0.46,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `skin-tear:${skinDef.id}`,
          padY: 1,
        });

        info.appendChild(nameCanvas);
        info.appendChild(subCanvas);
        info.appendChild(tearCanvas);

        card.appendChild(cursor);
        card.appendChild(previewCanvas);
        card.appendChild(info);

        card.addEventListener('mouseenter', () => {
          for (const entry of skinCards.values()) {
            entry.card.classList.toggle('hovered', entry.card === card);
          }
          skinGridEl.classList.add('has-hover');
        });

        card.addEventListener('mouseleave', () => {
          card.classList.remove('hovered');
          if (!skinGridEl.querySelector('.skin-item.hovered')) {
            skinGridEl.classList.remove('has-hover');
          }
        });

        card.addEventListener('click', () => {
          const prevIdx = skinOrder.indexOf(state.skin);
          const nextIdx = skinOrder.indexOf(skinDef.id);
          playUiSfx(nextIdx < prevIdx ? 'character_select_left' : 'character_select_right');
          if (bridge) bridge.sendCommand('skin:set', skinDef.id);
        });

        skinGridEl.appendChild(card);
        skinCards.set(skinDef.id, { card, nameCanvas, def: skinDef });
      }

      skinGridEl.addEventListener('mouseleave', clearSkinHoverState);
    }

    buildSkinCards();

    // 2. 构建裸纸金币补给项
    const supplyButtons = new Map();
    function ensureSupplyButtons(supplies) {
      if (!supplyGridEl || !Array.isArray(supplies) || supplies.length === 0) return;
      if (supplyButtons.size === supplies.length) return;
      supplyGridEl.innerHTML = '';
      supplyButtons.clear();

      for (const item of supplies) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'paper-action supply-btn';
        btn.dataset.supplyId = item.id;

        const line = document.createElement('span');
        line.className = 'action-line';
        const cur = document.createElement('span');
        cur.className = 'mini-cursor';
        cur.setAttribute('aria-hidden', 'true');
        const titleCanvas = document.createElement('canvas');
        titleCanvas.className = 'bm-canvas';
        paintBmText(titleCanvas, `${item.name} ${item.cost}¢`, {
          scale: 0.54,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `supply:${item.id}`,
          padY: 1,
        });
        line.appendChild(cur);
        line.appendChild(titleCanvas);

        const descCanvas = document.createElement('canvas');
        descCanvas.className = 'bm-canvas action-sub-canvas';
        paintBmText(descCanvas, item.desc || '', {
          scale: 0.43,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: `supply-desc:${item.id}`,
          padY: 1,
        });

        btn.appendChild(line);
        btn.appendChild(descCanvas);

        btn.addEventListener('click', () => {
          const curCoins =
            state.economy && Number.isFinite(state.economy.coins) ? state.economy.coins : 0;
          if (curCoins < item.cost) {
            playUiSfx('beep');
            return;
          }
          // 投喂成功由主宠物窗口播放糖梅溜溜笛音效，面板侧不叠加通用 beep 避免冲突
          if (bridge) bridge.sendCommand('care:supply', item.id);
        });

        supplyGridEl.appendChild(btn);
        supplyButtons.set(item.id, { btn, item });
      }
    }

    // 3. 11 帧 Adjustor1 音量竖杠渲染与点击/拖拽交互
    function renderVolumeAdjustor(level) {
      const normalizedVol = Math.min(10, Math.max(0, Math.round(Number.isFinite(level) ? level : 3)));
      if (adjustorCanvas) {
        adjustorCanvas.setAttribute('aria-valuenow', String(normalizedVol));
        const ctx = adjustorCanvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, adjustorCanvas.width, adjustorCanvas.height);
          if (typeof ns.drawAdjustor1Bar === 'function') {
            ns.drawAdjustor1Bar(
              ctx,
              uiOptionsMenuImg,
              normalizedVol,
              0,
              0,
              adjustorCanvas.width,
              adjustorCanvas.height,
              { frames: adjustorFrames }
            );
          }
        }
      }
      paintBmText(bmSfxVolume, `${normalizedVol}/10`, {
        scale: 0.6,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'sfx-vol',
      });
    }

    // 4. 定时显示
    function getLiveRemainingMs() {
      const pomo = state.pomodoro;
      if (!pomo || !pomo.running) return 0;
      if (Number.isFinite(pomo.endsAtEpochMs)) {
        return Math.max(0, pomo.endsAtEpochMs - Date.now());
      }
      return Math.max(0, Number.isFinite(pomo.remainingMs) ? pomo.remainingMs : 0);
    }

    function updateCustomRewardPreview() {
      if (!customMinutesInput) return;
      const check = validateMinutes(customMinutesInput.value);
      if (!check.valid) {
        paintBmText(bmCustomReward, '1~180 整数', {
          scale: 0.56,
          color: PANEL_INK.secondary,
          jitter: 'subtle',
          seed: 'custom-rew',
        });
        return;
      }
      const coins =
        economyHelper && typeof economyHelper.computeTimerRewardCoins === 'function'
          ? economyHelper.computeTimerRewardCoins('custom', check.minutes)
          : Math.max(1, Math.ceil(check.minutes * 0.6));
      paintBmText(bmCustomReward, `完成奖 +${coins}¢`, {
        scale: 0.56,
        color: PANEL_INK.reward,
        jitter: 'subtle',
        seed: 'custom-rew',
      });
    }

    function renderTimerDisplay() {
      const pomo = state.pomodoro;
      const running = Boolean(pomo && pomo.running);
      const remMs = getLiveRemainingMs();
      const text = running ? formatCountdown(remMs) : '00:00';

      paintBmText(bmTimerCountdown, text, {
        scale: 1.48,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'timer-clock',
      });

      let modeText = '未开启定时（完成后自动发币）';
      if (running) {
        modeText = '定时运行中';
        if (pomo.mode === 'test') modeText = '10秒测试 倒计时中';
        else if (pomo.mode === '25m') modeText = '25分钟专注 倒计时中';
        else if (pomo.mode === '45m') modeText = '45分钟专注 倒计时中';
        else if (pomo.mode === 'custom' && Number.isFinite(pomo.customMinutes)) {
          modeText = `自定义 ${pomo.customMinutes} 分钟 倒计时中`;
        }
      }
      paintBmText(bmTimerStatus, modeText, {
        scale: 0.62,
        color: running ? PANEL_INK.primary : PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'timer-status',
      });

      if (badgeTimerEl) {
        if (running) {
          paintBmText(bmBadgeTimer, `定时 ${text}`, {
            scale: 0.54,
            color: PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'badge-timer',
          });
          badgeTimerEl.classList.remove('hidden');
        } else {
          badgeTimerEl.classList.add('hidden');
        }
      }

      for (const btn of timerPresetBtns) {
        const selected = running && pomo.mode === btn.dataset.mode;
        btn.classList.toggle('selected', selected);
        const c = btn.querySelector('.preset-bm');
        const label = c ? c.getAttribute('data-preset-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.68,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `preset:${btn.dataset.mode}`,
        });
      }

      if (cancelTimerBtn) {
        cancelTimerBtn.disabled = !running;
      }
      paintBmText(bmCancelTimer, '取消定时', {
        scale: 0.7,
        color: running ? PANEL_INK.primary : PANEL_INK.secondary,
        jitter: 'handwritten',
        seed: 'cancel-timer',
      });
    }

    function applyBareToggleUi(btn, canvasEl, isOn, seedKey) {
      if (!btn) return;
      const on = Boolean(isOn);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      paintBmText(canvasEl, on ? '开' : '关', {
        scale: 0.9,
        color: on ? PANEL_INK.primary : PANEL_INK.mutedOff,
        jitter: 'handwritten',
        seed: `${seedKey}:${on ? 'on' : 'off'}`,
      });
    }

    let lastFeedFailNoticeTs = 0;

    // 5. 渲染只读状态快照
    function renderState() {
      const normalizedVol =
        typeof state.sfxVolume === 'number' && Number.isFinite(state.sfxVolume)
          ? Math.min(10, Math.max(0, Math.round(state.sfxVolume)))
          : 3;
      if (uiAudio) {
        uiAudio.setMuted(Boolean(state.muted));
        uiAudio.setVolume(normalizedVol);
      }

      const skinId = state.skin || 'classic';
      const skinDef =
        spriteLoader && typeof spriteLoader.getSkinDef === 'function'
          ? spriteLoader.getSkinDef(skinId)
          : skinsManifest.skins[0];

      const eco = state.economy && typeof state.economy === 'object' ? state.economy : {};
      const coins = Number.isFinite(eco.coins) ? eco.coins : 0;
      const keys = Number.isFinite(eco.keys) ? eco.keys : 0;
      const coinCap =
        economyHelper && typeof economyHelper.getCoinCap === 'function'
          ? economyHelper.getCoinCap(eco)
          : eco.has_deep_pockets
          ? 999
          : 99;
      const keyCap = Number.isFinite(eco.keyCap) && eco.keyCap >= 1 ? eco.keyCap : 99;
      const level = Number.isFinite(eco.level) ? eco.level : 1;
      const title = typeof eco.title === 'string' && eco.title.length > 0 ? eco.title : '地下室小梅宝';
      const curXp = Number.isFinite(eco.currentLevelXp) ? eco.currentLevelXp : 0;
      const nextXp = Number.isFinite(eco.nextLevelXp) && eco.nextLevelXp > 0 ? eco.nextLevelXp : 50;
      const xpRatio = Number.isFinite(eco.xpProgressRatio) ? eco.xpProgressRatio : Math.min(1, curXp / nextXp);
      const vitality = Number.isFinite(eco.vitality) ? eco.vitality : 80;
      const fullness = Number.isFinite(eco.fullness) ? eco.fullness : 80;
      const mood = Number.isFinite(eco.mood) ? eco.mood : 80;
      const effLuck = Number.isFinite(eco.effectiveLuck) ? eco.effectiveLuck : Number.isFinite(eco.luck) ? eco.luck : 0;
      const streak = Number.isFinite(eco.checkin_streak) ? eco.checkin_streak : 0;
      const checkedInToday = Boolean(eco.checkedInToday);

      paintBmText(bmFormName, skinDef ? skinDef.name : '糖梅宝宝', {
        scale: 0.62,
        color: PANEL_INK.primary,
        jitter: 'handwritten',
        seed: 'form-name',
        padY: 1,
      });
      paintBmText(bmLevelTag, `Lv.${level} ${title}`, {
        scale: 0.48,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'level-tag',
        padY: 1,
      });
      const stateText = STATE_BADGE_MAP[state.stateLabel] || state.stateLabel || '待机中';
      paintBmText(bmStateLuck, `${stateText} · LUCK+${effLuck}`, {
        scale: 0.43,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'state-luck',
        padY: 1,
      });
      paintBmText(bmCoinValue, formatPickupCount(coins, coinCap), {
        scale: coinCap >= 100 ? 0.66 : 0.72,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'pickup-coin',
        padY: 1,
      });
      paintBmText(bmKeyValue, formatPickupCount(keys, keyCap), {
        scale: 0.72,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'pickup-key',
        padY: 1,
      });

      // 养成页
      paintBmText(bmXpText, `Lv.${level} · ${curXp}/${nextXp} XP`, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'xp-text',
      });
      drawXpSketchBar(xpSketchCanvas, xpRatio);

      drawHeartMeter(heartsVitalityCanvas, vitality, 'red', uiHeartsImg);
      drawHeartMeter(heartsFullnessCanvas, fullness, 'coin', uiHeartsImg);
      drawHeartMeter(heartsMoodCanvas, mood, 'blue', uiHeartsImg);
      paintBmText(bmValVitality, String(Math.round(vitality)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-vit',
      });
      paintBmText(bmValFullness, String(Math.round(fullness)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-ful',
      });
      paintBmText(bmValMood, String(Math.round(mood)), {
        scale: 0.58,
        color: PANEL_INK.primary,
        jitter: 'subtle',
        seed: 'val-mood',
      });

      paintBmText(bmCheckinStreak, `连签 ${streak} 天`, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'checkin-streak',
      });
      if (dailyCheckinBtn) dailyCheckinBtn.disabled = checkedInToday;
      if (checkinMarkEl) checkinMarkEl.classList.toggle('hidden', !checkedInToday);
      paintBmText(bmCheckinTitle, checkedInToday ? '今日已签' : '每日签到', {
        scale: 0.66,
        color: checkedInToday ? PANEL_INK.mutedOff : PANEL_INK.primary,
        jitter: 'handwritten',
        seed: 'checkin-title',
        padY: 1,
      });
      const nextReward = Number.isFinite(eco.nextCheckinReward) ? eco.nextCheckinReward : 10;
      paintBmText(bmCheckinSub, checkedInToday ? '明日再来' : `可领 +${nextReward}¢`, {
        scale: 0.48,
        color: PANEL_INK.reward,
        jitter: 'subtle',
        seed: 'checkin-sub',
        padY: 1,
      });

      const supplies =
        Array.isArray(eco.supplies) && eco.supplies.length > 0
          ? eco.supplies
          : economyHelper
          ? economyHelper.DEFAULT_ECONOMY_CONFIG.supplies
          : [];
      ensureSupplyButtons(supplies);
      for (const { btn, item } of supplyButtons.values()) {
        const affordable = coins >= item.cost;
        btn.disabled = !affordable;
        btn.title = affordable ? `花费 ${item.cost}¢ 投喂「${item.name}」` : `金币不足（需要 ${item.cost}¢，当前 ${coins}¢）`;
      }

      if (careNoticeEl) {
        const notice = state.careNotice;
        const noticeActive = Boolean(
          notice && typeof notice.text === 'string' && notice.text.length > 0 && Date.now() - notice.timestamp < 15000
        );
        if (noticeActive) {
          if (
            notice.ok === false &&
            (notice.reason === 'insufficient_coins' || notice.reason === 'unknown_supply') &&
            notice.timestamp !== lastFeedFailNoticeTs
          ) {
            lastFeedFailNoticeTs = notice.timestamp;
            playUiSfx('beep');
          }
          paintBmText(bmCareNotice, notice.text, {
            scale: 0.48,
            color: notice.ok === false ? PANEL_INK.accent : PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'care-notice',
            padY: 1,
          });
          careNoticeEl.classList.remove('hidden');
          if (bmCheckinStreak) bmCheckinStreak.classList.add('hidden');
        } else {
          careNoticeEl.classList.add('hidden');
          if (bmCheckinStreak) bmCheckinStreak.classList.remove('hidden');
        }
      }

      if (timerRewardBannerEl) {
        const notice = state.careNotice;
        if (notice && notice.reason === 'timer' && Date.now() - notice.timestamp < 30000) {
          paintBmText(bmTimerReward, notice.text, {
            scale: 0.58,
            color: PANEL_INK.primary,
            jitter: 'subtle',
            seed: 'timer-reward',
          });
          timerRewardBannerEl.classList.remove('hidden');
        } else {
          timerRewardBannerEl.classList.add('hidden');
        }
      }

      const canTriggerSkill = state.petState === 'idle' && state.petInteractive && !state.isSpared;
      for (const btn of skillBtns) {
        btn.disabled = !canTriggerSkill;
      }
      const interactText = state.isSpared
        ? '收起态，需先吹笛召回'
        : !canTriggerSkill
        ? '招式演出中...'
        : '待机立即可放';
      paintBmText(bmInteractHint, interactText, {
        scale: 0.52,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'interact-hint',
      });
      paintBmText(bmFluteToggle, state.isSpared ? '吹响溜溜笛（召回）' : '放过它（和平收起）', {
        scale: 0.62,
        color: PANEL_INK.accent,
        jitter: 'handwritten',
        seed: 'flute-toggle',
      });

      // 换肤与体型（全炭黑墨色，选中态靠 ► 与炭黑下划线区分）
      for (const [id, entry] of skinCards.entries()) {
        const active = id === skinId;
        entry.card.classList.toggle('selected', active);
        paintBmText(entry.nameCanvas, entry.def.name, {
          scale: 0.62,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `skin-name:${id}`,
          padY: 1,
        });
      }

      const currentScale = Number(state.scale) || 2;
      for (const btn of scaleBtns) {
        const btnScale = Number(btn.dataset.scale);
        const active = Math.abs(btnScale - currentScale) < 1e-6;
        btn.classList.toggle('selected', active);
        const c = btn.querySelector('.scale-bm');
        const label = c ? c.getAttribute('data-scale-label') || '' : '';
        paintBmText(c, label, {
          scale: 0.58,
          color: PANEL_INK.primary,
          jitter: 'handwritten',
          seed: `scale:${btn.dataset.scale}`,
        });
      }

      // 系统设置
      applyBareToggleUi(muteSwitchBtn, bmToggleMute, Boolean(state.muted), 'mute');
      renderVolumeAdjustor(normalizedVol);
      applyBareToggleUi(tearsSwitchBtn, bmToggleTears, state.tearsEnabled !== false, 'tears');
      applyBareToggleUi(coinDropSwitchBtn, bmToggleCoinDrop, state.coinDropEnabled !== false, 'coin-drop');
      applyBareToggleUi(hudSwitchBtn, bmToggleHud, Boolean(state.hudVisible), 'hud');

      paintBmText(bmAppVersion, `版本 v${state.version || '0.1.0'}`, {
        scale: 0.58,
        color: PANEL_INK.secondary,
        jitter: 'subtle',
        seed: 'app-ver',
        padY: 1,
      });

      renderTimerDisplay();
    }

    // 6. 动态像素小头像（30 FPS）
    let avatarTick = 0;
    let lastAvatarTime = performance.now();

    function drawAvatarFrame(now) {
      const dtMs = Math.min(50, Math.max(0, now - lastAvatarTime));
      lastAvatarTime = now;

      if (!document.hidden && avatarCtx && avatarCanvas) {
        avatarTick += (dtMs / 1000) * 30;
        const w = avatarCanvas.width;
        const h = avatarCanvas.height;
        avatarCtx.clearRect(0, 0, w, h);
        avatarCtx.imageSmoothingEnabled = false;

        const skinId = state.effectiveSkin || state.skin || 'classic';
        const frame =
          spriteLoader && typeof spriteLoader.sampleSkinFrame === 'function'
            ? spriteLoader.sampleSkinFrame(skinId, 'Idle', avatarTick)
            : null;
        const img =
          spriteLoader && typeof spriteLoader.getSkinImage === 'function'
            ? spriteLoader.getSkinImage(skinId)
            : null;

        if (frame && img) {
          const isFamiliar = frame.width <= 32;
          const baseScale = isFamiliar ? 1.04 : 0.58;
          const bobY = Number.isFinite(frame.centerRelY) ? (frame.centerRelY - -28) * 0.45 : 0;
          avatarCtx.save();
          avatarCtx.imageSmoothingEnabled = false;
          avatarCtx.translate(w / 2, h / 2 + bobY + (isFamiliar ? 0 : 1));
          avatarCtx.scale((frame.xScale / 100) * baseScale, (frame.yScale / 100) * baseScale);
          avatarCtx.drawImage(
            img,
            frame.xCrop,
            frame.yCrop,
            frame.width,
            frame.height,
            -frame.width / 2,
            -frame.height / 2,
            frame.width,
            frame.height
          );
          avatarCtx.restore();
        } else {
          avatarCtx.fillStyle = '#941f24';
          avatarCtx.fillRect(8, 8, 20, 20);
        }
      }

      window.requestAnimationFrame(drawAvatarFrame);
    }

    // 7. 绑定交互与纸张/菜单音效
    function switchTab(tabId) {
      if (tabId === activeTabId) return;
      activeTabId = tabId;
      clearSkinHoverState();
      playUiSfx('book_page_turn');
      for (const btn of tabBtns) {
        const active = btn.dataset.tab === tabId;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      }
      for (const pane of tabPanes) {
        pane.classList.toggle('active', pane.id === `tab-${tabId}`);
      }
      renderTabLabels();
    }

    for (const btn of tabBtns) {
      btn.addEventListener('mouseenter', () => {
        if (btn.dataset.tab !== activeTabId) {
          playUiSfx('menu_scroll');
        }
      });
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        if (bridge) bridge.hidePanel();
      });
    }

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (bridge) bridge.hidePanel();
      } else if (event.key === 'F9') {
        event.preventDefault();
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('hud:toggle', !state.hudVisible);
      }
    });

    if (dailyCheckinBtn) {
      dailyCheckinBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('care:checkin', null);
      });
    }

    for (const btn of skillBtns) {
      btn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('skill:trigger', btn.dataset.skill);
      });
    }

    if (fluteToggleBtn) {
      fluteToggleBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (!bridge) return;
        const collapsing = !state.isSpared;
        bridge.sendCommand(collapsing ? 'flute:collapse' : 'flute:summon', null);
        if (collapsing && typeof bridge.hidePanel === 'function') {
          bridge.hidePanel();
        }
      });
    }

    if (resetPosBtn) {
      resetPosBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('reset-position', null);
      });
    }

    for (const btn of scaleBtns) {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.scale);
        const cur = Number(state.scale) || 2;
        playUiSfx(val < cur ? 'character_select_left' : 'character_select_right');
        if (bridge && Number.isFinite(val)) bridge.sendCommand('scale:set', val);
      });
    }

    for (const btn of timerPresetBtns) {
      btn.addEventListener('click', () => {
        playUiSfx('beep');
        if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
        if (bridge) bridge.sendCommand('pomodoro:start', btn.dataset.mode);
      });
    }

    function submitCustomTimer() {
      const check = validateMinutes(customMinutesInput ? customMinutesInput.value : '');
      if (!check.valid) {
        if (customTimerErrorEl) {
          paintBmText(bmCustomError, check.error, {
            scale: 0.66,
            color: PANEL_INK.accent,
            jitter: 'subtle',
            seed: 'custom-err',
          });
          customTimerErrorEl.classList.remove('hidden');
        }
        return;
      }
      playUiSfx('beep');
      if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
      if (bridge) bridge.sendCommand('pomodoro:start-custom', check.minutes);
    }

    if (startCustomTimerBtn) {
      startCustomTimerBtn.addEventListener('click', submitCustomTimer);
    }

    if (customMinutesInput) {
      customMinutesInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitCustomTimer();
        }
      });
      customMinutesInput.addEventListener('input', () => {
        if (customTimerErrorEl) customTimerErrorEl.classList.add('hidden');
        updateCustomRewardPreview();
      });
    }

    if (cancelTimerBtn) {
      cancelTimerBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('pomodoro:cancel', null);
      });
    }

    if (muteSwitchBtn) {
      muteSwitchBtn.addEventListener('click', () => {
        const nextMuted = !state.muted;
        if (!nextMuted && uiAudio) {
          uiAudio.setMuted(false);
          playUiSfx('beep');
        }
        if (bridge) bridge.sendCommand('mute:set', nextMuted);
      });
    }

    // 原版 11 帧 Adjustor1 点击/拖拽/键盘调节 0–10 档
    if (adjustorCanvas) {
      let draggingAdjustor = false;

      const computeLevelFromClientX = (clientX) => {
        const rect = adjustorCanvas.getBoundingClientRect();
        if (!rect || rect.width <= 0) return state.sfxVolume;
        const rel = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        return Math.round(rel * 10);
      };

      const applyVolumeLevel = (nextVol, shouldBeep) => {
        const clamped = Math.min(10, Math.max(0, Math.round(nextVol)));
        const changed = clamped !== state.sfxVolume;
        state.sfxVolume = clamped;
        renderVolumeAdjustor(clamped);
        if (uiAudio) {
          uiAudio.setVolume(clamped);
          if (shouldBeep && !state.muted && clamped > 0) {
            playUiSfx('beep');
          }
        }
        if (changed && bridge) {
          bridge.sendCommand('volume:set', clamped);
        }
      };

      adjustorCanvas.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        draggingAdjustor = true;
        try {
          adjustorCanvas.setPointerCapture(event.pointerId);
        } catch (_err) {
          /* ignore */
        }
        applyVolumeLevel(computeLevelFromClientX(event.clientX), true);
      });

      adjustorCanvas.addEventListener('pointermove', (event) => {
        if (!draggingAdjustor) return;
        const nextVol = computeLevelFromClientX(event.clientX);
        if (nextVol !== state.sfxVolume) {
          applyVolumeLevel(nextVol, false);
        }
      });

      const stopDrag = (event) => {
        if (!draggingAdjustor) return;
        draggingAdjustor = false;
        try {
          if (adjustorCanvas.hasPointerCapture(event.pointerId)) {
            adjustorCanvas.releasePointerCapture(event.pointerId);
          }
        } catch (_err) {
          /* ignore */
        }
        if (!state.muted && state.sfxVolume > 0) {
          playUiSfx('beep');
        }
      };

      adjustorCanvas.addEventListener('pointerup', stopDrag);
      adjustorCanvas.addEventListener('pointercancel', stopDrag);

      adjustorCanvas.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          applyVolumeLevel(state.sfxVolume - 1, true);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          applyVolumeLevel(state.sfxVolume + 1, true);
        } else if (event.key === 'Home') {
          event.preventDefault();
          applyVolumeLevel(0, false);
        } else if (event.key === 'End') {
          event.preventDefault();
          applyVolumeLevel(10, true);
        }
      });
    }

    if (tearsSwitchBtn) {
      tearsSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('tears:set', !(state.tearsEnabled !== false));
      });
    }

    if (coinDropSwitchBtn) {
      coinDropSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('coin-drop:set', !(state.coinDropEnabled !== false));
      });
    }

    if (hudSwitchBtn) {
      hudSwitchBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (bridge) bridge.sendCommand('hud:toggle', !state.hudVisible);
      });
    }

    if (safeQuitBtn) {
      safeQuitBtn.addEventListener('click', () => {
        playUiSfx('beep');
        if (!bridge) return;
        bridge.hidePanel();
        bridge.sendCommand('quit', null);
      });
    }

    if (bridge && typeof bridge.onStateUpdate === 'function') {
      bridge.onStateUpdate((nextState) => {
        if (nextState && typeof nextState === 'object') {
          state = Object.assign({}, state, nextState);
          renderState();
        }
      });
    }

    // 暴露轻量只读状态查询（便于端到端核验 BMFont 加载状态与 Tab 切换）
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.panelInspect = {
      getBmFontStatus: () => (bmfont ? bmfont.getStatus() : null),
      getActiveTab: () => activeTabId,
      switchTab,
    };

    window.setInterval(renderTimerDisplay, 250);
    updateCustomRewardPreview();
    renderState();
    window.requestAnimationFrame(drawAvatarFrame);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPanel);
    } else {
      initPanel();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
