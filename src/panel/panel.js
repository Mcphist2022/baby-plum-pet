/**
 * 糖梅宝宝桌宠 · 纯以撒像素宽屏控制面板脚本（M5.1 重构版）
 *
 * 职责：
 *   - 彻底移除现代暗色主题与双主题切换，100% 固定纯以撒像素纸面宽屏风格。
 *   - 启动期一次性从预加载原版图集离屏裁切撕边纸 9-slice（prompt_rebirthdata.png / challengemenucustom.png）、
 *     图钉（charactermenubg.png）、► 指针与顺时针 90° ON/OFF 开关（optionsmenu.png），注入 CSS 变量。
 *   - 接入原版纸张/菜单音效（book_page_turn / menu_scroll / character_select_left/right / beep），
 *     与静音总开关统一同步。
 *   - 仅驱动 4 个实装 Tab：养成与互动 / 换肤与体型 / 专注定时 / 系统设置（含「泪弹特效」开关）。
 */
(function (root) {
  'use strict';

  const ns = root.BabyPlum || {};
  const bridge = root.babyPlumPanel || null;
  const economyHelper = ns.economy || null;

  const STATE_BADGE_MAP = Object.freeze({
    IDLE: { text: '待机中', cls: 'tag-idle' },
    DRAGGING: { text: '拖拽中', cls: 'tag-active' },
    SLAM: { text: '大坐中', cls: 'tag-active' },
    SPIN: { text: '螺旋旋转', cls: 'tag-active' },
    BOUNCE: { text: '台球反弹', cls: 'tag-active' },
    LEAVING: { text: '挥手离开', cls: 'tag-spared' },
    SPARED: { text: '溜溜笛收起', cls: 'tag-spared' },
    SUMMONING: { text: '溜溜笛召回', cls: 'tag-spared' },
    DEFEATED: { text: '击破演出', cls: 'tag-active' },
    HIDDEN: { text: '隐藏复活中', cls: 'tag-spared' },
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
      return { valid: false, minutes: null, error: '仅支持 1～180 的正整数分钟' };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < 1 || num > 180) {
      return { valid: false, minutes: null, error: '分钟数需在 1～180 之间' };
    }
    return { valid: true, minutes: num, error: '' };
  }

  /**
   * 离屏像素裁切工具（绝不修改磁盘素材，仅在启动期生成 DataURL 注入 CSS 变量）。
   */
  function sliceToDataUrl(img, sx, sy, sw, sh, rotateCw90 = false) {
    if (!img || typeof document === 'undefined') return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = rotateCw90 ? sh : sw;
      canvas.height = rotateCw90 ? sw : sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = false;
      if (rotateCw90) {
        ctx.translate(sh / 2, sw / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      } else {
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      }
      return canvas.toDataURL('image/png');
    } catch (_err) {
      return null;
    }
  }

  function injectIsaacUiSprites(images, switchButtons) {
    const rootStyle = document.documentElement.style;

    // 1. 空白撕边纸 9-slice（prompt_rebirthdata.png (0,208,400,192)）
    const blankPaperUrl = sliceToDataUrl(images.uiPromptRebirth, 0, 208, 400, 192, false);
    if (blankPaperUrl) {
      rootStyle.setProperty('--ui-paper-blank-url', `url("${blankPaperUrl}")`);
    }

    // 2. 侧栏便签撕边纸（challengemenucustom.png 中段+底段拼接或回退 blankPaperUrl）
    let cardPaperUrl = null;
    if (images.uiChallengeCustom) {
      try {
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 160;
        const cctx = c.getContext('2d');
        if (cctx) {
          cctx.imageSmoothingEnabled = false;
          // 顶段取 Piece1 区域，中段重复，底段取 Bottom (0,208,256,48)
          cctx.drawImage(images.uiChallengeCustom, 0, 48, 256, 32, 0, 0, 256, 32);
          cctx.drawImage(images.uiChallengeCustom, 0, 80, 256, 32, 0, 32, 256, 32);
          cctx.drawImage(images.uiChallengeCustom, 0, 112, 256, 32, 0, 64, 256, 32);
          cctx.drawImage(images.uiChallengeCustom, 0, 144, 256, 16, 0, 96, 256, 16);
          cctx.drawImage(images.uiChallengeCustom, 0, 208, 256, 48, 0, 112, 256, 48);
          cardPaperUrl = c.toDataURL('image/png');
        }
      } catch (_err) {
        cardPaperUrl = null;
      }
    }
    if (cardPaperUrl || blankPaperUrl) {
      rootStyle.setProperty('--ui-paper-card-url', `url("${cardPaperUrl || blankPaperUrl}")`);
    }

    // 3. 独立图钉（charactermenubg.png (480,0,32,32)）
    const pinUrl = sliceToDataUrl(images.uiCharacterMenuBg, 480, 0, 32, 32, false);
    if (pinUrl) {
      rootStyle.setProperty('--ui-pin-url', `url("${pinUrl}")`);
    }

    // 4. ► 指针 + 顺时针旋转 90° 的 ON/OFF 像素开关（optionsmenu.png）
    const cursorUrl = sliceToDataUrl(images.uiOptionsMenu, 235, 24, 18, 22, false);
    if (cursorUrl) {
      rootStyle.setProperty('--ui-cursor-url', `url("${cursorUrl}")`);
    }

    const onUrl = sliceToDataUrl(images.uiOptionsMenu, 235, 127, 21, 40, true);
    const offUrl = sliceToDataUrl(images.uiOptionsMenu, 236, 74, 20, 39, true);
    if (onUrl && offUrl) {
      rootStyle.setProperty('--ui-switch-on-url', `url("${onUrl}")`);
      rootStyle.setProperty('--ui-switch-off-url', `url("${offUrl}")`);
    } else {
      for (const btn of switchButtons) {
        if (btn) btn.classList.add('no-sprite');
      }
    }
  }

  function drawHeaderCoinIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      ctx.drawImage(hudPickupsImg, 0, 0, 16, 16, 1, 1, 16, 16);
    } else {
      ctx.fillStyle = '#b47412';
      ctx.fillRect(4, 3, 10, 12);
    }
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

    for (let i = 0; i < 5; i += 1) {
      const heartFill = Math.max(0, Math.min(2, halfUnits - i * 2));
      const dx = i * 19;
      const dy = 1;
      if (uiHeartsImg) {
        const crop = heartFill >= 2 ? style.full : heartFill === 1 ? style.half : style.empty;
        ctx.drawImage(uiHeartsImg, crop.x, crop.y, 16, 16, dx, dy, 16, 16);
      } else {
        ctx.fillStyle = heartFill > 0 ? style.fallbackFull : style.fallbackEmpty;
        ctx.fillRect(dx + 2, dy + 3, heartFill === 1 ? 6 : 12, 10);
      }
    }
  }

  async function initPanel() {
    const avatarCanvas = document.getElementById('avatar-canvas');
    const avatarCtx = avatarCanvas ? avatarCanvas.getContext('2d') : null;
    const headerCoinCanvas = document.getElementById('header-coin-canvas');
    const headerCoinValueEl = document.getElementById('header-coin-value');
    const formNameEl = document.getElementById('panel-form-name');
    const badgeLevelEl = document.getElementById('badge-level');
    const badgeStateEl = document.getElementById('badge-state');
    const badgeLuckEl = document.getElementById('badge-luck');
    const badgeTimerEl = document.getElementById('badge-timer');
    const closeBtn = document.getElementById('btn-close-panel');
    const tabBtns = Array.from(document.querySelectorAll('.tab-item'));
    const tabPanes = Array.from(document.querySelectorAll('.tab-pane'));

    // 养成与互动控件
    const xpTextEl = document.getElementById('xp-text');
    const xpBarFillEl = document.getElementById('xp-bar-fill');
    const heartsVitalityCanvas = document.getElementById('hearts-vitality');
    const heartsFullnessCanvas = document.getElementById('hearts-fullness');
    const heartsMoodCanvas = document.getElementById('hearts-mood');
    const valVitalityEl = document.getElementById('val-vitality');
    const valFullnessEl = document.getElementById('val-fullness');
    const valMoodEl = document.getElementById('val-mood');
    const totalEarnedTextEl = document.getElementById('total-earned-text');
    const checkinStreakBadgeEl = document.getElementById('checkin-streak-badge');
    const dailyCheckinBtn = document.getElementById('btn-daily-checkin');
    const checkinMarkEl = document.getElementById('checkin-mark');
    const checkinTitleEl = document.getElementById('checkin-title');
    const checkinSubEl = document.getElementById('checkin-sub');
    const supplyGridEl = document.getElementById('supply-grid');
    const careNoticeEl = document.getElementById('care-notice');

    const skillBtns = Array.from(document.querySelectorAll('.skill-btn'));
    const interactHintEl = document.getElementById('interact-hint');
    const fluteToggleBtn = document.getElementById('btn-flute-toggle');
    const resetPosBtn = document.getElementById('btn-reset-pos');

    const skinGridEl = document.getElementById('skin-grid');
    const scaleBtns = Array.from(document.querySelectorAll('.scale-btn'));

    const timerStatusLabelEl = document.getElementById('timer-status-label');
    const timerCountdownEl = document.getElementById('timer-countdown');
    const timerRewardBannerEl = document.getElementById('timer-reward-banner');
    const timerPresetBtns = Array.from(document.querySelectorAll('.timer-preset-btn'));
    const customMinutesInput = document.getElementById('custom-minutes-input');
    const customRewardHintEl = document.getElementById('custom-reward-hint');
    const startCustomTimerBtn = document.getElementById('btn-start-custom-timer');
    const customTimerErrorEl = document.getElementById('custom-timer-error');
    const cancelTimerBtn = document.getElementById('btn-cancel-timer');

    const muteSwitchBtn = document.getElementById('toggle-mute');
    const sfxVolumeRange = document.getElementById('range-sfx-volume');
    const sfxVolumeValEl = document.getElementById('val-sfx-volume');
    const tearsSwitchBtn = document.getElementById('toggle-tears');
    const coinDropSwitchBtn = document.getElementById('toggle-coin-drop');
    const hudSwitchBtn = document.getElementById('toggle-hud');
    const appVersionEl = document.getElementById('app-version');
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

    const [initialState, assetBundle] = await Promise.all([
      bridge && typeof bridge.getState === 'function' ? bridge.getState().catch(() => null) : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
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

    const skinsManifest =
      spriteLoader && typeof spriteLoader.getSkinsManifest === 'function'
        ? spriteLoader.getSkinsManifest()
        : ns.DEFAULT_SKINS_MANIFEST;

    if (spriteLoader && spriteLoader.images) {
      injectIsaacUiSprites(spriteLoader.images, [muteSwitchBtn, tearsSwitchBtn, coinDropSwitchBtn, hudSwitchBtn]);
    }

    const uiHeartsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiHearts : null;
    const hudPickupsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.hudPickups : null;
    drawHeaderCoinIcon(headerCoinCanvas, hudPickupsImg);

    // 1. 构建 4 套皮肤卡片
    const skinCards = new Map();
    const skinOrder = Array.isArray(skinsManifest.skins) ? skinsManifest.skins.map((s) => s.id) : [];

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
        ctx.fillStyle = skinDef.accent_color || '#941f24';
        ctx.fillRect(8, 8, 28, 28);
      }
    }

    function buildSkinCards() {
      if (!skinGridEl || !skinsManifest || !Array.isArray(skinsManifest.skins)) return;
      skinGridEl.innerHTML = '';
      skinCards.clear();

      for (const skinDef of skinsManifest.skins) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'skin-card';
        card.dataset.skin = skinDef.id;

        const previewBox = document.createElement('div');
        previewBox.className = 'skin-preview-box';
        const previewCanvas = document.createElement('canvas');
        previewCanvas.className = 'skin-preview-canvas';
        previewCanvas.width = 44;
        previewCanvas.height = 44;
        drawSkinPreview(previewCanvas, skinDef);
        previewBox.appendChild(previewCanvas);

        const info = document.createElement('div');
        info.className = 'skin-info';
        const nameEl = document.createElement('div');
        nameEl.className = 'skin-name';
        nameEl.textContent = skinDef.name;
        const subEl = document.createElement('div');
        subEl.className = 'skin-sub';
        subEl.textContent = skinDef.subtitle;
        const tearTag = document.createElement('div');
        tearTag.className = 'skin-tear-tag';
        tearTag.textContent = TEAR_THEME_LABELS[skinDef.tear_theme] || TEAR_THEME_LABELS.red;

        info.appendChild(nameEl);
        info.appendChild(subEl);
        info.appendChild(tearTag);

        const check = document.createElement('span');
        check.className = 'skin-check hidden';
        check.textContent = '当前';

        card.appendChild(previewBox);
        card.appendChild(info);
        card.appendChild(check);

        card.addEventListener('click', () => {
          const prevIdx = skinOrder.indexOf(state.skin);
          const nextIdx = skinOrder.indexOf(skinDef.id);
          playUiSfx(nextIdx < prevIdx ? 'character_select_left' : 'character_select_right');
          if (bridge) bridge.sendCommand('skin:set', skinDef.id);
        });

        skinGridEl.appendChild(card);
        skinCards.set(skinDef.id, { card, check, def: skinDef });
      }
    }

    buildSkinCards();

    // 2. 构建金币补给按钮
    const supplyButtons = new Map();
    function ensureSupplyButtons(supplies) {
      if (!supplyGridEl || !Array.isArray(supplies) || supplies.length === 0) return;
      if (supplyButtons.size === supplies.length) return;
      supplyGridEl.innerHTML = '';
      supplyButtons.clear();

      for (const item of supplies) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'isaac-btn supply-btn';
        btn.dataset.supplyId = item.id;

        const top = document.createElement('div');
        top.className = 'supply-top';
        const name = document.createElement('span');
        name.className = 'supply-name';
        name.textContent = item.name;
        const cost = document.createElement('span');
        cost.className = 'supply-cost';
        cost.textContent = `${item.cost}¢`;
        top.appendChild(name);
        top.appendChild(cost);

        const desc = document.createElement('span');
        desc.className = 'supply-desc';
        desc.textContent = item.desc || '';

        btn.appendChild(top);
        btn.appendChild(desc);

        btn.addEventListener('click', () => {
          playUiSfx('beep');
          if (bridge) bridge.sendCommand('care:supply', item.id);
        });

        supplyGridEl.appendChild(btn);
        supplyButtons.set(item.id, { btn, item });
      }
    }

    // 3. 定时显示
    function getLiveRemainingMs() {
      const pomo = state.pomodoro;
      if (!pomo || !pomo.running) return 0;
      if (Number.isFinite(pomo.endsAtEpochMs)) {
        return Math.max(0, pomo.endsAtEpochMs - Date.now());
      }
      return Math.max(0, Number.isFinite(pomo.remainingMs) ? pomo.remainingMs : 0);
    }

    function updateCustomRewardPreview() {
      if (!customRewardHintEl || !customMinutesInput) return;
      const check = validateMinutes(customMinutesInput.value);
      if (!check.valid) {
        customRewardHintEl.textContent = '1～180 整数分钟';
        return;
      }
      const coins =
        economyHelper && typeof economyHelper.computeTimerRewardCoins === 'function'
          ? economyHelper.computeTimerRewardCoins('custom', check.minutes)
          : Math.max(1, Math.ceil(check.minutes * 0.6));
      customRewardHintEl.textContent = `完成奖 +${coins}¢`;
    }

    function renderTimerDisplay() {
      const pomo = state.pomodoro;
      const running = Boolean(pomo && pomo.running);
      const remMs = getLiveRemainingMs();
      const text = running ? formatCountdown(remMs) : '00:00';

      if (timerCountdownEl) {
        timerCountdownEl.textContent = text;
        timerCountdownEl.classList.toggle('running', running);
      }
      if (timerStatusLabelEl) {
        if (!running) {
          timerStatusLabelEl.textContent = '未开启定时（完成后自动发币）';
          timerStatusLabelEl.classList.remove('running');
        } else {
          let modeText = '定时运行中';
          if (pomo.mode === 'test') modeText = '10秒测试 倒计时中';
          else if (pomo.mode === '25m') modeText = '25分钟专注 倒计时中';
          else if (pomo.mode === '45m') modeText = '45分钟专注 倒计时中';
          else if (pomo.mode === 'custom' && Number.isFinite(pomo.customMinutes)) {
            modeText = `自定义 ${pomo.customMinutes} 分钟 倒计时中`;
          }
          timerStatusLabelEl.textContent = modeText;
          timerStatusLabelEl.classList.add('running');
        }
      }

      if (badgeTimerEl) {
        if (running) {
          badgeTimerEl.textContent = `定时 ${text}`;
          badgeTimerEl.classList.remove('hidden');
        } else {
          badgeTimerEl.classList.add('hidden');
        }
      }

      for (const btn of timerPresetBtns) {
        btn.classList.toggle('selected', running && pomo.mode === btn.dataset.mode);
      }

      if (cancelTimerBtn) {
        cancelTimerBtn.disabled = !running;
      }
    }

    function applySwitchUi(btn, isOn) {
      if (!btn) return;
      const on = Boolean(isOn);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      const fb = btn.querySelector('.switch-fallback');
      if (fb) fb.textContent = on ? 'ON' : 'OFF';
    }

    // 4. 渲染只读状态快照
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

      if (formNameEl && skinDef) {
        formNameEl.textContent = skinDef.name;
      }

      const eco = state.economy && typeof state.economy === 'object' ? state.economy : {};
      const coins = Number.isFinite(eco.coins) ? eco.coins : 0;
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
      const totalEarned = Number.isFinite(eco.total_coins_earned) ? eco.total_coins_earned : coins;
      const checkedInToday = Boolean(eco.checkedInToday);

      if (headerCoinValueEl) headerCoinValueEl.textContent = `${coins}¢`;
      if (totalEarnedTextEl) totalEarnedTextEl.textContent = `累计 ${totalEarned}¢`;
      if (badgeLevelEl) badgeLevelEl.textContent = `Lv.${level} ${title}`;
      if (badgeLuckEl) badgeLuckEl.textContent = `LUCK +${effLuck}`;

      if (badgeStateEl) {
        const badge = STATE_BADGE_MAP[state.stateLabel] || { text: state.stateLabel || '待机中', cls: 'tag-idle' };
        badgeStateEl.textContent = badge.text;
        badgeStateEl.className = `status-tag ${badge.cls}`;
      }

      if (xpTextEl) xpTextEl.textContent = `Lv.${level} · ${curXp} / ${nextXp} XP`;
      if (xpBarFillEl) xpBarFillEl.style.width = `${Math.round(Math.min(1, Math.max(0, xpRatio)) * 100)}%`;

      drawHeartMeter(heartsVitalityCanvas, vitality, 'red', uiHeartsImg);
      drawHeartMeter(heartsFullnessCanvas, fullness, 'coin', uiHeartsImg);
      drawHeartMeter(heartsMoodCanvas, mood, 'blue', uiHeartsImg);
      if (valVitalityEl) valVitalityEl.textContent = String(Math.round(vitality));
      if (valFullnessEl) valFullnessEl.textContent = String(Math.round(fullness));
      if (valMoodEl) valMoodEl.textContent = String(Math.round(mood));

      if (checkinStreakBadgeEl) checkinStreakBadgeEl.textContent = `连签 ${streak} 天`;
      if (dailyCheckinBtn) {
        dailyCheckinBtn.disabled = checkedInToday;
      }
      if (checkinMarkEl) {
        checkinMarkEl.classList.toggle('hidden', !checkedInToday);
      }
      if (checkinTitleEl) {
        checkinTitleEl.textContent = checkedInToday ? '今日已签到' : '每日签到';
      }
      if (checkinSubEl) {
        const nextReward = Number.isFinite(eco.nextCheckinReward) ? eco.nextCheckinReward : 10;
        checkinSubEl.textContent = checkedInToday ? '明日再来领币' : `今日可领 +${nextReward}¢`;
      }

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
        if (notice && typeof notice.text === 'string' && notice.text.length > 0 && Date.now() - notice.timestamp < 15000) {
          careNoticeEl.textContent = notice.text;
          careNoticeEl.classList.toggle('warn', notice.ok === false);
          careNoticeEl.classList.remove('hidden');
        } else {
          careNoticeEl.classList.add('hidden');
        }
      }

      if (timerRewardBannerEl) {
        const notice = state.careNotice;
        if (notice && notice.reason === 'timer' && Date.now() - notice.timestamp < 30000) {
          timerRewardBannerEl.textContent = notice.text;
          timerRewardBannerEl.classList.remove('hidden');
        } else {
          timerRewardBannerEl.classList.add('hidden');
        }
      }

      const canTriggerSkill = state.petState === 'idle' && state.petInteractive && !state.isSpared;
      for (const btn of skillBtns) {
        btn.disabled = !canTriggerSkill;
      }
      if (interactHintEl) {
        if (state.isSpared) {
          interactHintEl.textContent = '收起态，需先吹笛召回';
        } else if (!canTriggerSkill) {
          interactHintEl.textContent = '招式演出中…';
        } else {
          interactHintEl.textContent = '待机立即可放';
        }
      }

      if (fluteToggleBtn) {
        fluteToggleBtn.textContent = state.isSpared ? '吹响溜溜笛（召回）' : '放过它（和平收起）';
      }

      for (const [id, entry] of skinCards.entries()) {
        const active = id === skinId;
        entry.card.classList.toggle('selected', active);
        entry.check.classList.toggle('hidden', !active);
      }

      const currentScale = Number(state.scale) || 2;
      for (const btn of scaleBtns) {
        const btnScale = Number(btn.dataset.scale);
        btn.classList.toggle('selected', Math.abs(btnScale - currentScale) < 1e-6);
      }

      applySwitchUi(muteSwitchBtn, Boolean(state.muted));
      if (sfxVolumeRange) {
        sfxVolumeRange.value = String(normalizedVol);
      }
      if (sfxVolumeValEl) {
        sfxVolumeValEl.textContent = `${normalizedVol} / 10`;
      }
      applySwitchUi(tearsSwitchBtn, state.tearsEnabled !== false);
      applySwitchUi(coinDropSwitchBtn, state.coinDropEnabled !== false);
      applySwitchUi(hudSwitchBtn, Boolean(state.hudVisible));

      if (appVersionEl && state.version) {
        appVersionEl.textContent = `v${state.version}`;
      }

      renderTimerDisplay();
    }

    // 5. 动态像素小头像（30 FPS）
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
          const baseScale = isFamiliar ? 1.5 : 0.84;
          const bobY = Number.isFinite(frame.centerRelY) ? (frame.centerRelY - -28) * 0.7 : 0;
          avatarCtx.save();
          avatarCtx.imageSmoothingEnabled = false;
          avatarCtx.translate(w / 2, h / 2 + bobY + (isFamiliar ? 0 : 2));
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
          avatarCtx.fillRect(14, 14, 28, 28);
        }
      }

      window.requestAnimationFrame(drawAvatarFrame);
    }

    // 6. 绑定交互与纸张/菜单音效
    let activeTabId = 'nurture';
    function switchTab(tabId) {
      if (tabId === activeTabId) return;
      activeTabId = tabId;
      playUiSfx('book_page_turn');
      for (const btn of tabBtns) {
        const active = btn.dataset.tab === tabId;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      }
      for (const pane of tabPanes) {
        pane.classList.toggle('active', pane.id === `tab-${tabId}`);
      }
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
        bridge.sendCommand(state.isSpared ? 'flute:summon' : 'flute:collapse', null);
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
          customTimerErrorEl.textContent = check.error;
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

    if (sfxVolumeRange) {
      const handleVolumeInput = (shouldBeep) => {
        const nextVol = Math.min(10, Math.max(0, Math.round(Number(sfxVolumeRange.value))));
        state.sfxVolume = nextVol;
        if (sfxVolumeValEl) {
          sfxVolumeValEl.textContent = `${nextVol} / 10`;
        }
        if (uiAudio) {
          uiAudio.setVolume(nextVol);
          if (shouldBeep && !state.muted && nextVol > 0) {
            playUiSfx('beep');
          }
        }
        if (bridge) bridge.sendCommand('volume:set', nextVol);
      };
      sfxVolumeRange.addEventListener('input', () => handleVolumeInput(false));
      sfxVolumeRange.addEventListener('change', () => handleVolumeInput(true));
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
