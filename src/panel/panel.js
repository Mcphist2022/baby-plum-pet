/**
 * 糖梅宝宝桌宠 · 独立多标签控制面板脚本（M5 + M5.1 双风格热切与以撒金币养成中枢）
 *
 * 职责：
 *   - 经 window.babyPlumPanel 白名单桥接获取只读状态快照（含 panelTheme 与 economy）与启动期缓存素材（零读盘）。
 *   - 顶部 56x56 微型 Canvas 复用 SpriteLoader 实时播放当前皮肤动态头像，并绘制原版像素硬币图标余额与等级称号。
 *   - 驱动 6 个单行胶囊 Tab（养成 / 换肤 / 定时 / 商店占位 / 监控占位 / 设置），
 *     支持现代暗色 ↔ 以撒遗嘱手绘纸风热切、原版 ui_hearts.png 心形状态条、每日签到、金币补给喂养与定时发币展示。
 *   - 绝不直接读写磁盘，全部经济与配置变更一律经 babyPlumPanel.sendCommand 交由主进程单一账本校验落盘。
 */
(function (root) {
  'use strict';

  const ns = root.BabyPlum || {};
  const bridge = root.babyPlumPanel || null;
  const economyHelper = ns.economy || null;

  const STATE_BADGE_MAP = Object.freeze({
    IDLE: { text: '待机中', cls: 'badge-idle' },
    DRAGGING: { text: '拖拽中', cls: 'badge-active' },
    SLAM: { text: '大坐中', cls: 'badge-active' },
    SPIN: { text: '螺旋旋转中', cls: 'badge-active' },
    BOUNCE: { text: '台球反弹中', cls: 'badge-active' },
    LEAVING: { text: '挥手离开中', cls: 'badge-spared' },
    SPARED: { text: '溜溜笛收起中', cls: 'badge-spared' },
    SUMMONING: { text: '溜溜笛召回中', cls: 'badge-spared' },
    DEFEATED: { text: '击破演出中', cls: 'badge-active' },
    HIDDEN: { text: '隐藏待复活', cls: 'badge-spared' },
  });

  const TEAR_THEME_LABELS = Object.freeze({
    red: '血红泪弹三件套',
    white: '乳白 Hush 泪弹三件套',
    purple: '梅子紫泪弹三件套',
  });

  // ui_hearts.png (112x64) 原版 16x16 精确裁切坐标（来自 ui_hearts.anm2）
  const HEART_CROPS = Object.freeze({
    red: {
      full: { x: 0, y: 0 },
      half: { x: 16, y: 0 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#e11d48',
      fallbackEmpty: '#64748b',
    },
    coin: {
      full: { x: 80, y: 0 },
      half: { x: 80, y: 16 },
      empty: { x: 96, y: 0 },
      fallbackFull: '#eab308',
      fallbackEmpty: '#64748b',
    },
    blue: {
      full: { x: 0, y: 16 },
      half: { x: 16, y: 16 },
      empty: { x: 32, y: 0 },
      fallbackFull: '#38bdf8',
      fallbackEmpty: '#64748b',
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

  function drawHeaderCoinIcon(canvasEl, hudPickupsImg) {
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;
    if (hudPickupsImg) {
      ctx.drawImage(hudPickupsImg, 0, 0, 16, 16, 1, 1, 16, 16);
    } else {
      ctx.fillStyle = '#eab308';
      ctx.beginPath();
      ctx.arc(9, 9, 6.5, 0, Math.PI * 2);
      ctx.fill();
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
    // 5 颗心 = 10 个半心单位（每 10 分 = 半颗心）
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
    const tabBtns = Array.from(document.querySelectorAll('.tab-pill'));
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

    const themeBtns = Array.from(document.querySelectorAll('.theme-btn'));
    const muteSwitchBtn = document.getElementById('toggle-mute');
    const hudSwitchBtn = document.getElementById('toggle-hud');
    const appVersionEl = document.getElementById('app-version');
    const safeQuitBtn = document.getElementById('btn-safe-quit');

    let state = {
      skin: 'classic',
      effectiveSkin: 'classic',
      scale: 2,
      muted: true,
      panelTheme: 'dark',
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
    const [initialState, assetBundle] = await Promise.all([
      bridge && typeof bridge.getState === 'function' ? bridge.getState().catch(() => null) : Promise.resolve(null),
      bridge && typeof bridge.getAssetBundle === 'function'
        ? bridge.getAssetBundle().catch(() => null)
        : Promise.resolve(null),
    ]);

    if (spriteLoader && assetBundle) {
      await spriteLoader.loadFromBundle(assetBundle);
    }

    const skinsManifest =
      spriteLoader && typeof spriteLoader.getSkinsManifest === 'function'
        ? spriteLoader.getSkinsManifest()
        : ns.DEFAULT_SKINS_MANIFEST;

    if (initialState && typeof initialState === 'object') {
      state = Object.assign({}, state, initialState);
    }

    const uiHeartsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.uiHearts : null;
    const hudPickupsImg = spriteLoader && spriteLoader.images ? spriteLoader.images.hudPickups : null;
    drawHeaderCoinIcon(headerCoinCanvas, hudPickupsImg);

    // 1. 构建 4 套皮肤预览卡片
    const skinCards = new Map();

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
        ctx.fillStyle = skinDef.accent_color || '#e85d8a';
        ctx.beginPath();
        ctx.arc(canvasEl.width / 2, canvasEl.height / 2, 16, 0, Math.PI * 2);
        ctx.fill();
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
        previewCanvas.width = 46;
        previewCanvas.height = 46;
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
        const descEl = document.createElement('div');
        descEl.className = 'skin-desc';
        descEl.textContent = skinDef.description;
        const tearTag = document.createElement('div');
        tearTag.className = 'skin-tear-tag';
        tearTag.textContent = TEAR_THEME_LABELS[skinDef.tear_theme] || TEAR_THEME_LABELS.red;

        info.appendChild(nameEl);
        info.appendChild(subEl);
        info.appendChild(descEl);
        info.appendChild(tearTag);

        const check = document.createElement('span');
        check.className = 'skin-check hidden';
        check.textContent = '使用中';

        card.appendChild(previewBox);
        card.appendChild(info);
        card.appendChild(check);

        card.addEventListener('click', () => {
          if (bridge) bridge.sendCommand('skin:set', skinDef.id);
        });

        skinGridEl.appendChild(card);
        skinCards.set(skinDef.id, { card, check, def: skinDef });
      }
    }

    buildSkinCards();

    // 2. 构建金币补给按钮（红心软糖 / 魂心冰饮）
    const supplyButtons = new Map();
    function ensureSupplyButtons(supplies) {
      if (!supplyGridEl || !Array.isArray(supplies) || supplies.length === 0) return;
      if (supplyButtons.size === supplies.length) return;
      supplyGridEl.innerHTML = '';
      supplyButtons.clear();

      for (const item of supplies) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'action-btn supply-btn';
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
          if (bridge) bridge.sendCommand('care:supply', item.id);
        });

        supplyGridEl.appendChild(btn);
        supplyButtons.set(item.id, { btn, item });
      }
    }

    // 3. 实时倒计时与自定义奖励估算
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

    // 4. 根据最新只读快照更新主题、养成账本与全部 UI 控件
    function renderState() {
      const theme = state.panelTheme === 'isaac_will' ? 'isaac_will' : 'dark';
      if (document.documentElement.dataset.theme !== theme) {
        document.documentElement.dataset.theme = theme;
      }

      const skinId = state.skin || 'classic';
      const skinDef =
        spriteLoader && typeof spriteLoader.getSkinDef === 'function'
          ? spriteLoader.getSkinDef(skinId)
          : skinsManifest.skins[0];

      if (formNameEl && skinDef) {
        formNameEl.textContent = `${skinDef.name} ${skinDef.subtitle}`.trim();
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
      if (badgeLevelEl) badgeLevelEl.textContent = `Lv.${level} ${title}`;
      if (badgeLuckEl) badgeLuckEl.textContent = `Luck +${effLuck}`;

      if (badgeStateEl) {
        const badge = STATE_BADGE_MAP[state.stateLabel] || { text: state.stateLabel || '待机中', cls: 'badge-idle' };
        badgeStateEl.textContent = badge.text;
        badgeStateEl.className = `status-badge ${badge.cls}`;
      }

      if (xpTextEl) xpTextEl.textContent = `Lv.${level} · ${curXp} / ${nextXp} XP`;
      if (xpBarFillEl) xpBarFillEl.style.width = `${Math.round(Math.min(1, Math.max(0, xpRatio)) * 100)}%`;

      drawHeartMeter(heartsVitalityCanvas, vitality, 'red', uiHeartsImg);
      drawHeartMeter(heartsFullnessCanvas, fullness, 'coin', uiHeartsImg);
      drawHeartMeter(heartsMoodCanvas, mood, 'blue', uiHeartsImg);
      if (valVitalityEl) valVitalityEl.textContent = String(Math.round(vitality));
      if (valFullnessEl) valFullnessEl.textContent = String(Math.round(fullness));
      if (valMoodEl) valMoodEl.textContent = String(Math.round(mood));
      if (totalEarnedTextEl) totalEarnedTextEl.textContent = `累计获得 ${totalEarned}¢`;

      if (checkinStreakBadgeEl) checkinStreakBadgeEl.textContent = `连签 ${streak} 天`;
      if (dailyCheckinBtn) {
        dailyCheckinBtn.disabled = checkedInToday;
        const mainSpan = dailyCheckinBtn.querySelector('.btn-main');
        if (mainSpan) mainSpan.textContent = checkedInToday ? '今日已签到 ✓' : '每日签到';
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

      // 互动按钮状态
      const canTriggerSkill = state.petState === 'idle' && state.petInteractive && !state.isSpared;
      for (const btn of skillBtns) {
        btn.disabled = !canTriggerSkill;
      }
      if (interactHintEl) {
        if (state.isSpared) {
          interactHintEl.textContent = '收起态，请先吹响溜溜笛召回';
        } else if (!canTriggerSkill) {
          interactHintEl.textContent = '招式演出进行中…';
        } else {
          interactHintEl.textContent = '待机时立即可放';
        }
      }

      if (fluteToggleBtn) {
        fluteToggleBtn.textContent = state.isSpared ? '吹响溜溜笛（召回）' : '放过它（和平收起）';
      }

      // 皮肤卡片选中态
      for (const [id, entry] of skinCards.entries()) {
        const active = id === skinId;
        entry.card.classList.toggle('selected', active);
        entry.check.classList.toggle('hidden', !active);
      }

      // 4 档通用体型选中态
      const currentScale = Number(state.scale) || 2;
      for (const btn of scaleBtns) {
        const btnScale = Number(btn.dataset.scale);
        btn.classList.toggle('selected', Math.abs(btnScale - currentScale) < 1e-6);
      }

      // 面板主题按钮选中态
      for (const btn of themeBtns) {
        btn.classList.toggle('selected', btn.dataset.themeChoice === theme);
      }

      // 静音与 HUD 开关
      if (muteSwitchBtn) {
        const muted = Boolean(state.muted);
        muteSwitchBtn.classList.toggle('on', muted);
        muteSwitchBtn.setAttribute('aria-checked', String(muted));
      }
      if (hudSwitchBtn) {
        const hudVisible = Boolean(state.hudVisible);
        hudSwitchBtn.classList.toggle('on', hudVisible);
        hudSwitchBtn.setAttribute('aria-checked', String(hudVisible));
      }

      if (appVersionEl && state.version) {
        appVersionEl.textContent = `v${state.version}`;
      }

      renderTimerDisplay();
    }

    // 5. 顶部 56x56 微型 Canvas：实时播放当前皮肤的 Idle / Fly 动态扑腾头像（30 FPS）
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
          avatarCtx.fillStyle = '#e85d8a';
          avatarCtx.beginPath();
          avatarCtx.arc(w / 2, h / 2, 16, 0, Math.PI * 2);
          avatarCtx.fill();
        }
      }

      window.requestAnimationFrame(drawAvatarFrame);
    }

    // 6. 绑定全部交互事件
    function switchTab(tabId) {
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
      }
    });

    if (dailyCheckinBtn) {
      dailyCheckinBtn.addEventListener('click', () => {
        if (bridge) bridge.sendCommand('care:checkin', null);
      });
    }

    for (const btn of skillBtns) {
      btn.addEventListener('click', () => {
        if (bridge) bridge.sendCommand('skill:trigger', btn.dataset.skill);
      });
    }

    if (fluteToggleBtn) {
      fluteToggleBtn.addEventListener('click', () => {
        if (!bridge) return;
        bridge.sendCommand(state.isSpared ? 'flute:summon' : 'flute:collapse', null);
      });
    }

    if (resetPosBtn) {
      resetPosBtn.addEventListener('click', () => {
        if (bridge) bridge.sendCommand('reset-position', null);
      });
    }

    for (const btn of scaleBtns) {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.scale);
        if (bridge && Number.isFinite(val)) bridge.sendCommand('scale:set', val);
      });
    }

    for (const btn of themeBtns) {
      btn.addEventListener('click', () => {
        const nextTheme = btn.dataset.themeChoice;
        if (bridge && (nextTheme === 'dark' || nextTheme === 'isaac_will')) {
          bridge.sendCommand('panel:theme_change', nextTheme);
        }
      });
    }

    for (const btn of timerPresetBtns) {
      btn.addEventListener('click', () => {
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
        if (bridge) bridge.sendCommand('pomodoro:cancel', null);
      });
    }

    if (muteSwitchBtn) {
      muteSwitchBtn.addEventListener('click', () => {
        if (bridge) bridge.sendCommand('mute:set', !state.muted);
      });
    }

    if (hudSwitchBtn) {
      hudSwitchBtn.addEventListener('click', () => {
        if (bridge) bridge.sendCommand('hud:toggle', !state.hudVisible);
      });
    }

    if (safeQuitBtn) {
      safeQuitBtn.addEventListener('click', () => {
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
