/**
 * 糖梅宝宝桌宠 · 44 张正/逆位塔罗牌 1 对 1 专属演出表、原语处理器与临时视觉/运动状态管理器（v1.0.2 Batch 5B）
 *
 * 单一职责：
 *   - 严格对照 docs/CARD_EFFECTS_DESIGN_V102.md 实现全部 44 张塔罗牌（正位 1..22、逆位 56..77）1 对 1 专属演出；
 *   - 先抽原语、再声明式表驱动：每张卡拥有独立 `handlerId` 与专属处理器（CARD_HANDLERS[id]），绝不合并为通用占位；
 *   - 光环红线：彻底清除旧通用光环，仅设计文档明确要求光环/光晕/气场/闪电环绕的 9 张卡牌允许设置 `aura`，其余 35 张一律 `aura: null`；
 *   - 防套娃红线：所有由卡牌衍生的动作、喂食、硬币/心/钥匙/炸弹/药丸/弹幕强制携带 `fromCard: true`；
 *   - 100% 安全复原：PetTempEffectController 管理缩放、滤镜、透明度、倒立、速度倍率、定身、隐身、地面预警影、悬空、抖动、自转、磁极排斥、尾迹与弹跳，到期自动复原并支持 `reset()` 原子清场。
 *
 * 禁止：
 *   - 禁止操作 Electron / DOM / Canvas / fs；
 *   - 禁止写入持久化存档。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.cardEffects = api;
    root.BabyPlum.PetTempEffectController = api.PetTempEffectController;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const UPRIGHT_CARD_IDS = Object.freeze(Array.from({ length: 22 }, (_, i) => i + 1));
  const REVERSE_CARD_IDS = Object.freeze(Array.from({ length: 22 }, (_, i) => i + 56));
  const ALL_TAROT_CARD_IDS = Object.freeze([...UPRIGHT_CARD_IDS, ...REVERSE_CARD_IDS]);

  /**
   * 仅以下 9 张卡牌在 docs/CARD_EFFECTS_DESIGN_V102.md 中明确要求光环/光晕/气场/闪电环绕，
   * 其余 35 张卡牌一律禁止绘制任何通用光圈/光环。
   */
  const CARDS_WITH_EXPLICIT_AURA = Object.freeze([2, 8, 12, 16, 20, 57, 59, 64, 71]);

  const ALLOWED_CARD_AURAS = Object.freeze([
    'purple_homing',   // #2  I - 魔术师（紫色光环 5 秒）
    'chariot_rainbow', // #8  VII - 战车（彩虹/金光无敌冲刺 4 秒）
    'strength_aura',   // #12 XI - 力量（肌肉/霸气气场 8 秒）
    'devil_aura',      // #16 XV - 恶魔（暗紫红邪气光环）
    'sun_pulse',       // #20 XIX - 太阳（金色柔和全屏脉冲光晕）
    'purple_repel',    // #57 I - 魔术师？（紫色反重力光环 6 秒）
    'pink_gentle',     // #59 III - 女皇？（温和粉红光环 6 秒）
    'golden_shimmer',  // #64 VIII - 正义？（金色闪烁光环）
    'dark_lightning',  // #71 XV - 恶魔？（暗紫红闪电环绕）
  ]);

  const ALLOWED_CARD_AURA_SET = new Set(ALLOWED_CARD_AURAS);
  const EXPLICIT_AURA_CARD_SET = new Set(CARDS_WITH_EXPLICIT_AURA);

  const MICRO_EXPRESSIONS = Object.freeze([
    'happy_giggle',
    'squint_smile',
    'sleepy_chill',
    'shy_pout',
    'peek_look',
    'happy_tilt',
  ]);

  /**
   * 44 张正/逆位塔罗牌官中展示名（用于巡演双标号与缺失图鉴兜底）。
   */
  const CARD_DISPLAY_NAMES = Object.freeze({
    1: '0 - 愚者',
    2: 'I - 魔术师',
    3: 'II - 女祭司',
    4: 'III - 女皇',
    5: 'IV - 皇帝',
    6: 'V - 教皇',
    7: 'VI - 恋人',
    8: 'VII - 战车',
    9: 'VIII - 正义',
    10: 'IX - 隐者',
    11: 'X - 命运之轮',
    12: 'XI - 力量',
    13: 'XII - 倒吊人',
    14: 'XIII - 死神',
    15: 'XIV - 节制',
    16: 'XV - 恶魔',
    17: 'XVI - 高塔',
    18: 'XVII - 星星',
    19: 'XVIII - 月亮',
    20: 'XIX - 太阳',
    21: 'XX - 审判',
    22: 'XXI - 世界',
    56: '0 - 愚者？',
    57: 'I - 魔术师？',
    58: 'II - 女祭司？',
    59: 'III - 女皇？',
    60: 'IV - 皇帝？',
    61: 'V - 教皇？',
    62: 'VI - 恋人？',
    63: 'VII - 战车？',
    64: 'VIII - 正义？',
    65: 'IX - 隐者？',
    66: 'X - 命运之轮？',
    67: 'XI - 力量？',
    68: 'XII - 倒吊人？',
    69: 'XIII - 死神？',
    70: 'XIV - 节制？',
    71: 'XV - 恶魔？',
    72: 'XVI - 高塔？',
    73: 'XVII - 星星？',
    74: 'XVIII - 月亮？',
    75: 'XIX - 太阳？',
    76: 'XX - 审判？',
    77: 'XXI - 世界？',
  });

  function getCardDisplayName(cardId) {
    const id = Number(cardId);
    if (!Number.isSafeInteger(id)) return '';
    return CARD_DISPLAY_NAMES[id] || '';
  }

  function isCardAuraExplicitlyAllowed(cardId, auraName) {
    const id = Number(cardId);
    if (!EXPLICIT_AURA_CARD_SET.has(id)) return false;
    return typeof auraName === 'string' && ALLOWED_CARD_AURA_SET.has(auraName);
  }

  function safeRng(ctx) {
    const fn = ctx && typeof ctx.rng === 'function' ? ctx.rng : Math.random;
    const raw = Number(fn());
    if (!Number.isFinite(raw)) return 0.5;
    return Math.min(0.999999, Math.max(0, raw));
  }

  function pickOne(list, ctx) {
    if (!Array.isArray(list) || list.length === 0) return null;
    return list[Math.floor(safeRng(ctx) * list.length)];
  }

  function callIf(ctx, name, ...args) {
    if (ctx && typeof ctx[name] === 'function') {
      return ctx[name](...args);
    }
    return undefined;
  }

  const JUSTICE_DROP_STAGGER_MS = Object.freeze([0, 95, 190]);
  const TOWER_BOMB_STAGGER_MS = Object.freeze([0, 90, 180]);
  const TOWER_REV_ROCKFALL_DELAYS_MS = Object.freeze([280, 390, 500, 610, 720]);
  const TOWER_REV_LOOT_DELAYS_MS = Object.freeze([980, 1260, 1540]);
  const TOWER_REV_ROCK_SMOKE_COLORS = Object.freeze(['#57534e', '#78716c', '#44403c', '#a8a29e']);
  const STARS_REV_SURPRISE_DELAYS_MS = Object.freeze([650, 1000]);

  function resolveSafeWorkAreaBounds(workArea, viewport, margin = 84) {
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
    const ax = workArea && Number.isFinite(workArea.x) ? workArea.x : 0;
    const ay = workArea && Number.isFinite(workArea.y) ? workArea.y : 0;
    const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
    const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : vh;
    const safeMargin = Math.max(24, Math.min(Math.floor(Math.min(aw, ah) * 0.25), Number.isFinite(margin) ? margin : 84));
    const minX = ax + safeMargin;
    const maxX = Math.max(minX, ax + aw - safeMargin);
    const minY = ay + safeMargin;
    const maxY = Math.max(minY, ay + ah - safeMargin);
    return { ax, ay, aw, ah, minX, maxX, minY, maxY, safeMargin };
  }

  /**
   * 在整个桌面 workArea 安全内框内挑选 count 个互相保持最小间距的随机点（供 XVI-塔 3 颗炸弹与 XVI-塔？ 5 处塌方使用）。
   */
  function pickSpreadWorkAreaPoints(count, workArea, viewport, rngFn = Math.random, options = null) {
    const safeCount = Number.isSafeInteger(count) && count > 0 ? count : 1;
    const opts = options && typeof options === 'object' ? options : {};
    const bounds = resolveSafeWorkAreaBounds(workArea, viewport, Number.isFinite(opts.margin) ? opts.margin : 84);
    const spanX = Math.max(0, bounds.maxX - bounds.minX);
    const spanY = Math.max(0, bounds.maxY - bounds.minY);
    const requestedMinDist = Number.isFinite(opts.minDist) && opts.minDist > 0 ? opts.minDist : 160;
    const effMinDist = Math.min(requestedMinDist, Math.max(48, Math.floor(Math.min(spanX, spanY) * 0.38)));
    const nextRand = () => {
      try {
        const v = Number(rngFn());
        if (Number.isFinite(v)) return Math.min(0.999999, Math.max(0, v));
      } catch (_err) {
        /* 兜底 */
      }
      return 0.5;
    };

    const points = [];
    for (let i = 0; i < safeCount; i += 1) {
      let chosen = null;
      let fallbackBest = null;
      let fallbackBestMinDist = -1;

      for (let attempt = 0; attempt < 48; attempt += 1) {
        const cx = Math.round(bounds.minX + nextRand() * spanX);
        const cy = Math.round(bounds.minY + nextRand() * spanY);
        let nearest = Infinity;
        for (let j = 0; j < points.length; j += 1) {
          const d = Math.hypot(cx - points[j].x, cy - points[j].y);
          if (d < nearest) nearest = d;
        }
        if (points.length === 0 || nearest >= effMinDist) {
          chosen = { x: cx, y: cy };
          break;
        }
        if (nearest > fallbackBestMinDist) {
          fallbackBestMinDist = nearest;
          fallbackBest = { x: cx, y: cy };
        }
      }
      points.push(chosen || fallbackBest || { x: Math.round((bounds.minX + bounds.maxX) / 2), y: Math.round((bounds.minY + bounds.maxY) / 2) });
    }
    return points;
  }

  /**
   * 为逆位「XXI - 世界？」计算对侧半屏范围内的任意随机安全钻出坐标（四周保留防裁切边距，不再贴死四角）。
   */
  function pickOppositeHalfSafePoint(anchor, workArea, viewport, margin = 72, rngFn = Math.random) {
    const bounds = resolveSafeWorkAreaBounds(workArea, viewport, margin);
    const midX = (bounds.minX + bounds.maxX) / 2;
    const halfPad = Math.min(48, Math.floor((bounds.maxX - bounds.minX) * 0.08));
    const anchorX = anchor && Number.isFinite(anchor.x) ? anchor.x : midX;
    const isLeftSide = anchorX <= midX;
    const xStart = isLeftSide ? Math.min(bounds.maxX, midX + halfPad) : bounds.minX;
    const xEnd = isLeftSide ? bounds.maxX : Math.max(bounds.minX, midX - halfPad);
    const nextRand = () => {
      try {
        const v = Number(rngFn());
        if (Number.isFinite(v)) return Math.min(0.999999, Math.max(0, v));
      } catch (_err) {
        /* 兜底 */
      }
      return 0.5;
    };
    return {
      x: Math.round(xStart + nextRand() * Math.max(0, xEnd - xStart)),
      y: Math.round(bounds.minY + nextRand() * Math.max(0, bounds.maxY - bounds.minY)),
    };
  }

  function scheduleStep(ctx, delayMs, fn) {
    if (ctx && typeof ctx.schedule === 'function') {
      return ctx.schedule(delayMs, fn);
    }
    return null;
  }

  /**
   * 全部 44 张正/逆位塔罗牌声明式效果定义表（key 为数字 ID 1..22 / 56..77）。
   * - 每张卡严格绑定独立 handlerId（与 key 一一对应）；
   * - 未在设计文档中明确要求光环的卡牌，aura 严格为 null；
   * - 全部衍生动作/掉落均标注 fromCard: true 严防套娃。
   */
  const CARD_EFFECT_TABLE = Object.freeze({
    // ==================== 正位 22 张（ID 1..22） ====================
    1: Object.freeze({
      id: 1,
      reversed: false,
      key: 'the_fool',
      handlerId: 'the_fool',
      displayName: CARD_DISPLAY_NAMES[1],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '瞬移回屏幕正中心 · 白色星光',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({ type: 'the_fool', fromCard: true }),
      particlePreset: 'white_stars',
    }),
    2: Object.freeze({
      id: 2,
      reversed: false,
      key: 'the_magician',
      handlerId: 'the_magician',
      displayName: CARD_DISPLAY_NAMES[2],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '紫光追踪 · 6 颗紫色追踪泪弹',
      reward: null,
      aura: 'purple_homing',
      filter: null,
      action: Object.freeze({
        type: 'the_magician',
        aura: 'purple_homing',
        durationMs: 5000,
        tearCount: 6,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    3: Object.freeze({
      id: 3,
      reversed: false,
      key: 'the_high_priestess',
      handlerId: 'the_high_priestess',
      displayName: CARD_DISPLAY_NAMES[3],
      flipSfx: 'card_flip_light',
      sfx: 'mom_evil_laugh',
      feedbackText: '蓄力冲天 · 预警阴影后高速砸地',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_high_priestess',
        stages: Object.freeze(['squat', 'launch_up', 'sky_lock', 'slam_impact']),
        totalDurationMs: 1600,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    4: Object.freeze({
      id: 4,
      reversed: false,
      key: 'the_empress',
      handlerId: 'the_empress',
      displayName: CARD_DISPLAY_NAMES[4],
      flipSfx: 'card_flip_light',
      sfx: 'devil_card',
      giantbook: 'what_a_night',
      feedbackText: '暗红狂暴 6s · 1.15x 体型 2x 移速',
      reward: null,
      aura: null,
      filter: 'blood_rage',
      action: Object.freeze({
        type: 'the_empress',
        filter: 'blood_rage',
        scaleMultiplier: 1.15,
        speedMultiplier: 2.0,
        trailPreset: 'red_smoke',
        durationMs: 6000,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    5: Object.freeze({
      id: 5,
      reversed: false,
      key: 'the_emperor',
      handlerId: 'the_emperor',
      displayName: CARD_DISPLAY_NAMES[5],
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '传送顶中 · Boss 出场震慑大坐',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_emperor',
        target: 'top_center',
        skill: 'slam',
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    6: Object.freeze({
      id: 6,
      reversed: false,
      key: 'the_hierophant',
      handlerId: 'the_hierophant',
      displayName: CARD_DISPLAY_NAMES[6],
      flipSfx: 'card_flip_light',
      sfx: 'card_choir',
      feedbackText: '掉落 2 颗魂心冰饮',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_hierophant',
        specialDropKind: 'heart_soul',
        count: 2,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    7: Object.freeze({
      id: 7,
      reversed: false,
      key: 'the_lovers',
      handlerId: 'the_lovers',
      displayName: CARD_DISPLAY_NAMES[7],
      flipSfx: 'card_flip_light',
      sfx: 'card_choir',
      feedbackText: '掉落 2 颗红心软糖',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_lovers',
        specialDropKind: 'heart_red',
        count: 2,
        fromCard: true,
      }),
      particlePreset: 'hearts',
    }),
    8: Object.freeze({
      id: 8,
      reversed: false,
      key: 'the_chariot',
      handlerId: 'the_chariot',
      displayName: CARD_DISPLAY_NAMES[8],
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '彩虹金光无敌冲刺 4s！',
      reward: null,
      aura: 'chariot_rainbow',
      filter: null,
      action: Object.freeze({
        type: 'chariot_dash',
        skill: 'bounce',
        durationMs: 4000,
        aura: 'chariot_rainbow',
        auraDurationMs: 4000,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    9: Object.freeze({
      id: 9,
      reversed: false,
      key: 'justice',
      handlerId: 'justice',
      displayName: CARD_DISPLAY_NAMES[9],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '掉落 1 钥匙 + 1 硬币 + 1 随机心',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'justice',
        drops: Object.freeze(['key', 'coin', 'random_heart']),
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    10: Object.freeze({
      id: 10,
      reversed: false,
      key: 'the_hermit',
      handlerId: 'the_hermit',
      displayName: CARD_DISPLAY_NAMES[10],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '瞬移右下角商店位 · 掉落 10¢ 银币',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_hermit',
        target: 'bottom_right',
        coinKind: 'dime',
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    11: Object.freeze({
      id: 11,
      reversed: false,
      key: 'wheel_of_fortune',
      handlerId: 'wheel_of_fortune',
      displayName: CARD_DISPLAY_NAMES[11],
      flipSfx: 'card_flip_light',
      sfx: 'd6_roll',
      feedbackText: '桌面老虎机 2s · 50% 喷币 / 50% 放屁',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'wheel_of_fortune',
        durationMs: 2000,
        fromCard: true,
      }),
      particlePreset: 'confetti',
    }),
    12: Object.freeze({
      id: 12,
      reversed: false,
      key: 'strength',
      handlerId: 'strength',
      displayName: CARD_DISPLAY_NAMES[12],
      flipSfx: 'card_flip_light',
      sfx: 'powerup_1',
      feedbackText: '力量巨化 1.4x (8s) · 霸气重踏',
      reward: null,
      aura: 'strength_aura',
      filter: null,
      action: Object.freeze({
        type: 'strength',
        scaleMultiplier: 1.4,
        durationMs: 8000,
        aura: 'strength_aura',
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    13: Object.freeze({
      id: 13,
      reversed: false,
      key: 'the_hanged_man',
      handlerId: 'the_hanged_man',
      displayName: CARD_DISPLAY_NAMES[13],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '180° 上下倒立悬空漂浮 6s',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_hanged_man',
        flipY: true,
        hoverLiftPx: 18,
        durationMs: 6000,
        fromCard: true,
      }),
      particlePreset: 'white_stars',
    }),
    14: Object.freeze({
      id: 14,
      reversed: false,
      key: 'death',
      handlerId: 'death',
      displayName: CARD_DISPLAY_NAMES[14],
      flipSfx: 'card_flip_light',
      sfx: 'card_death_mix',
      feedbackText: '死神降临 · 原版两段式哭脸亡语',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'card_death',
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    15: Object.freeze({
      id: 15,
      reversed: false,
      key: 'temperance',
      handlerId: 'temperance',
      displayName: CARD_DISPLAY_NAMES[15],
      flipSfx: 'card_flip_light',
      sfx: 'blood_bank_touched',
      feedbackText: '献血换钱 · 痛哭飙血 + 蹦出 2 枚硬币',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'temperance',
        coinCount: 2,
        fromCard: true,
      }),
      particlePreset: 'hearts',
    }),
    16: Object.freeze({
      id: 16,
      reversed: false,
      key: 'the_devil',
      handlerId: 'the_devil',
      displayName: CARD_DISPLAY_NAMES[16],
      flipSfx: 'card_flip_light',
      sfx: 'devil_card',
      giantbook: 'book_of_beast',
      feedbackText: '暗紫红邪气光环 · 螺旋红泪弹幕',
      reward: null,
      aura: 'devil_aura',
      filter: null,
      action: Object.freeze({
        type: 'the_devil',
        aura: 'devil_aura',
        durationMs: 6000,
        skill: 'spin',
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    17: Object.freeze({
      id: 17,
      reversed: false,
      key: 'the_tower',
      handlerId: 'the_tower',
      displayName: CARD_DISPLAY_NAMES[17],
      flipSfx: 'card_flip_light',
      sfx: 'card_unholy',
      feedbackText: '高塔降临！全屏随机 3 处错峰刷出红笑脸炸弹',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'card_bomb',
        count: 3,
        staggerMs: 90,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    18: Object.freeze({
      id: 18,
      reversed: false,
      key: 'the_stars',
      handlerId: 'the_stars',
      displayName: CARD_DISPLAY_NAMES[18],
      flipSfx: 'card_flip_light',
      sfx: 'card_superholy',
      feedbackText: '瞬移宝箱房 · 随机点亮未收集道具',
      reward: null, // 严禁全图鉴兜底奖励；未全图鉴走 POCKET_UNLOCK_RANDOM_ITEM IPC
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_stars',
        target: 'top_left',
        unlockRandomItem: true,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    19: Object.freeze({
      id: 19,
      reversed: false,
      key: 'the_moon',
      handlerId: 'the_moon',
      displayName: CARD_DISPLAY_NAMES[19],
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '烟雾瞬移隐蔽角落 · 探头张望',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_moon',
        target: 'edge_corner',
        vanishMs: 350,
        fromCard: true,
      }),
      particlePreset: 'white_stars',
    }),
    20: Object.freeze({
      id: 20,
      reversed: false,
      key: 'the_sun',
      handlerId: 'the_sun',
      displayName: CARD_DISPLAY_NAMES[20],
      flipSfx: 'card_flip_light',
      sfx: 'card_superholy',
      feedbackText: '金色脉冲光晕 · 状态拉满开心起跳',
      reward: Object.freeze({ vitality: 100, fullness: 100, mood: 100 }),
      aura: 'sun_pulse',
      filter: null,
      action: Object.freeze({
        type: 'the_sun',
        aura: 'sun_pulse',
        durationMs: 3200,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    21: Object.freeze({
      id: 21,
      reversed: false,
      key: 'judgement',
      handlerId: 'judgement',
      displayName: CARD_DISPLAY_NAMES[21],
      flipSfx: 'card_flip_light',
      sfx: 'card_choir',
      feedbackText: '乞丐转圈 · 吐硬币或补 1 点幸运',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'judgement',
        spinMs: 900,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    22: Object.freeze({
      id: 22,
      reversed: false,
      key: 'the_world',
      handlerId: 'the_world',
      displayName: CARD_DISPLAY_NAMES[22],
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '全图巡逻 · 绕屏四边滑行一周',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_world',
        durationMs: 3200,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),

    // ==================== 逆位 22 张（ID 56..77） ====================
    56: Object.freeze({
      id: 56,
      reversed: true,
      key: 'the_fool_rev',
      handlerId: 'the_fool_rev',
      displayName: CARD_DISPLAY_NAMES[56],
      flipSfx: 'card_flip_dark',
      sfx: null,
      feedbackText: '剧烈颤抖喷出硬币雨 · 一脸委屈',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_fool_rev',
        coinCount: 3,
        shakeMs: 950,
        fromCard: true,
      }),
      particlePreset: 'coin_shower',
    }),
    57: Object.freeze({
      id: 57,
      reversed: true,
      key: 'the_magician_rev',
      handlerId: 'the_magician_rev',
      displayName: CARD_DISPLAY_NAMES[57],
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '紫色反重力光环 6s · 磁极排斥鼠标',
      reward: null,
      aura: 'purple_repel',
      filter: null,
      action: Object.freeze({
        type: 'the_magician_rev',
        aura: 'purple_repel',
        repelMouse: true,
        durationMs: 6000,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    58: Object.freeze({
      id: 58,
      reversed: true,
      key: 'the_high_priestess_rev',
      handlerId: 'the_high_priestess_rev',
      displayName: CARD_DISPLAY_NAMES[58],
      flipSfx: 'card_flip_dark',
      sfx: 'mom_evil_laugh',
      feedbackText: '咚！咚！——砰！！三连抛物追踩',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_high_priestess_rev',
        stomps: 3,
        peakHeightsPx: Object.freeze([110, 135, 210]),
        apexPauseMs: 140,
        totalDurationMs: 2550,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    59: Object.freeze({
      id: 59,
      reversed: true,
      key: 'the_empress_rev',
      handlerId: 'the_empress_rev',
      displayName: CARD_DISPLAY_NAMES[59],
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      giantbook: 'morning_sun',
      feedbackText: '温和粉红光环 6s · 漂浮小红泪泡',
      reward: Object.freeze({ vitality: 15, mood: 15 }),
      aura: 'pink_gentle',
      filter: null,
      action: Object.freeze({
        type: 'the_empress_rev',
        aura: 'pink_gentle',
        durationMs: 6000,
        fromCard: true,
      }),
      particlePreset: 'hearts',
    }),
    60: Object.freeze({
      id: 60,
      reversed: true,
      key: 'the_emperor_rev',
      handlerId: 'the_emperor_rev',
      displayName: CARD_DISPLAY_NAMES[60],
      flipSfx: 'card_flip_dark',
      sfx: 'devil_card',
      feedbackText: '烟雾消失 1.5s · 怒气俯冲回中央',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_emperor_rev',
        vanishMs: 1500,
        target: 'center',
        skill: 'slam',
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    61: Object.freeze({
      id: 61,
      reversed: true,
      key: 'the_hierophant_rev',
      handlerId: 'the_hierophant_rev',
      displayName: CARD_DISPLAY_NAMES[61],
      flipSfx: 'card_flip_dark',
      sfx: 'bone_snap',
      feedbackText: '惨白骨心幽灵态 5s · 恢复少量状态',
      reward: Object.freeze({ vitality: 15, fullness: 10 }),
      aura: null,
      filter: 'pale_bone',
      action: Object.freeze({
        type: 'the_hierophant_rev',
        filter: 'pale_bone',
        scaleXMultiplier: 0.82,
        alpha: 0.68,
        durationMs: 5000,
        fromCard: true,
      }),
      particlePreset: 'white_stars',
    }),
    62: Object.freeze({
      id: 62,
      reversed: true,
      key: 'the_lovers_rev',
      handlerId: 'the_lovers_rev',
      displayName: CARD_DISPLAY_NAMES[62],
      flipSfx: 'card_flip_dark',
      sfx: 'black_heart_burst',
      feedbackText: '消耗糖梅状态 · 痛哭飙血换随机未收集道具',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_lovers_rev',
        statusCost: Object.freeze({ vitality: 15, fullness: 15, mood: 10 }),
        unlocksItem: true,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    63: Object.freeze({
      id: 63,
      reversed: true,
      key: 'the_chariot_rev',
      handlerId: 'the_chariot_rev',
      displayName: CARD_DISPLAY_NAMES[63],
      flipSfx: 'card_flip_dark',
      sfx: null,
      feedbackText: '石像定身 4s · 豆奶高频连发红泪弹',
      reward: null,
      aura: null,
      filter: 'stone',
      action: Object.freeze({
        type: 'the_chariot_rev',
        filter: 'stone',
        frozen: true,
        durationMs: 4000,
        fromCard: true,
      }),
      particlePreset: 'scatter',
    }),
    64: Object.freeze({
      id: 64,
      reversed: true,
      key: 'justice_rev',
      handlerId: 'justice_rev',
      displayName: CARD_DISPLAY_NAMES[64],
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '在糖梅周围生成 2–4 个原版金箱子',
      reward: null,
      aura: 'golden_shimmer',
      filter: null,
      action: Object.freeze({
        type: 'justice_rev',
        aura: 'golden_shimmer',
        durationMs: 4000,
        chestKind: 'chest_golden',
        minChests: 2,
        maxChests: 4,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    65: Object.freeze({
      id: 65,
      reversed: true,
      key: 'the_hermit_rev',
      handlerId: 'the_hermit_rev',
      displayName: CARD_DISPLAY_NAMES[65],
      flipSfx: 'card_flip_dark',
      sfx: 'cash_register',
      feedbackText: '典当 1–2 件已收集道具 · 爆散 15–30 枚硬币嘟嘴吸回',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_hermit_rev',
        minRemoveItems: 1,
        maxRemoveItems: 2,
        excludeItemIds: Object.freeze([416]),
        minCoins: 15,
        maxCoins: 30,
        fallbackMinCoins: 8,
        fallbackMaxCoins: 10,
        fromCard: true,
      }),
      particlePreset: 'coin_shower',
    }),
    66: Object.freeze({
      id: 66,
      reversed: true,
      key: 'wheel_of_fortune_rev',
      handlerId: 'wheel_of_fortune_rev',
      displayName: CARD_DISPLAY_NAMES[66],
      flipSfx: 'card_flip_dark',
      sfx: 'eden_glitch',
      feedbackText: '桌面大洗牌 6s · 随机叠加 2 项异变',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'wheel_of_fortune_rev',
        durationMs: 6000,
        pickCount: 2,
        fromCard: true,
      }),
      particlePreset: 'confetti',
    }),
    67: Object.freeze({
      id: 67,
      reversed: true,
      key: 'strength_rev',
      handlerId: 'strength_rev',
      displayName: CARD_DISPLAY_NAMES[67],
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '迷你宝宝 0.55x (8s) · 高频小碎步',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'strength_rev',
        scaleMultiplier: 0.55,
        speedMultiplier: 2.4,
        durationMs: 8000,
        fromCard: true,
      }),
      particlePreset: 'scatter',
    }),
    68: Object.freeze({
      id: 68,
      reversed: true,
      key: 'the_hanged_man_rev',
      handlerId: 'the_hanged_man_rev',
      displayName: CARD_DISPLAY_NAMES[68],
      flipSfx: 'card_flip_dark',
      sfx: 'devil_card',
      feedbackText: '泛黄复古滤镜 6s · 扇形三连发红泪弹',
      reward: null,
      aura: null,
      filter: 'sepia_vintage',
      action: Object.freeze({
        type: 'the_hanged_man_rev',
        filter: 'sepia_vintage',
        durationMs: 6000,
        waves: 3,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    69: Object.freeze({
      id: 69,
      reversed: true,
      key: 'death_rev',
      handlerId: 'death_rev',
      displayName: CARD_DISPLAY_NAMES[69],
      flipSfx: 'card_flip_dark',
      sfx: 'card_death_mix',
      feedbackText: '暗灰雾气 5s · 4 团白烟召唤后大笑',
      reward: null,
      aura: null,
      filter: 'ash_mist',
      action: Object.freeze({
        type: 'death_rev',
        filter: 'ash_mist',
        durationMs: 5000,
        smokeBursts: 4,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    70: Object.freeze({
      id: 70,
      reversed: true,
      key: 'temperance_rev',
      handlerId: 'temperance_rev',
      displayName: CARD_DISPLAY_NAMES[70],
      flipSfx: 'card_flip_dark',
      sfx: 'pill_vomit',
      feedbackText: '强吃 3 颗随机药丸连发演出！',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'temperance_rev',
        pillCount: 3,
        intervalMs: 900,
        fromCard: true,
      }),
      particlePreset: 'vomit_rainbow',
    }),
    71: Object.freeze({
      id: 71,
      reversed: true,
      key: 'the_devil_rev',
      handlerId: 'the_devil_rev',
      displayName: CARD_DISPLAY_NAMES[71],
      flipSfx: 'card_flip_dark',
      sfx: 'red_lightning_burst',
      giantbook: 'book_of_beast',
      feedbackText: '暗紫红闪电环绕 · 滞空斜向台球弹射',
      reward: null,
      aura: 'dark_lightning',
      filter: null,
      action: Object.freeze({
        type: 'the_devil_rev',
        aura: 'dark_lightning',
        durationMs: 4500,
        skill: 'bounce',
        fromCard: true,
      }),
      particlePreset: 'dark_lightning',
    }),
    72: Object.freeze({
      id: 72,
      reversed: true,
      key: 'the_tower_rev',
      handlerId: 'the_tower_rev',
      displayName: CARD_DISPLAY_NAMES[72],
      flipSfx: 'card_flip_dark',
      sfx: 'rock_crumble',
      feedbackText: '三段式「塌方震宝」：重砸引发 5 处落石烟雾，震出魂心与硬币',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_tower_rev',
        skill: 'slam',
        rockfallCount: 5,
        loot: Object.freeze(['heart_soul', 'coin', 'coin']),
        fromCard: true,
      }),
      particlePreset: 'scatter',
    }),
    73: Object.freeze({
      id: 73,
      reversed: true,
      key: 'the_stars_rev',
      handlerId: 'the_stars_rev',
      displayName: CARD_DISPLAY_NAMES[73],
      flipSfx: 'card_flip_dark',
      sfx: 'card_superholy',
      feedbackText: '二段式「双星降临」：星尘双环绽放，解锁道具并降临金箱子（纯演出不扣状态）',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_stars_rev',
        pureSpectacle: true,
        surpriseDelaysMs: STARS_REV_SURPRISE_DELAYS_MS,
        fromCard: true,
      }),
      particlePreset: 'star_shower',
    }),
    74: Object.freeze({
      id: 74,
      reversed: true,
      key: 'the_moon_rev',
      handlerId: 'the_moon_rev',
      displayName: CARD_DISPLAY_NAMES[74],
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '深红闪光瞬移最远角 · 4s 红雾滤镜',
      reward: null,
      aura: null,
      filter: 'crimson_mist',
      action: Object.freeze({
        type: 'the_moon_rev',
        target: 'farthest_corner',
        filter: 'crimson_mist',
        durationMs: 4000,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    75: Object.freeze({
      id: 75,
      reversed: true,
      key: 'the_sun_rev',
      handlerId: 'the_sun_rev',
      displayName: CARD_DISPLAY_NAMES[75],
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '半透明游魂滤镜 6s · 悄然飘荡',
      reward: null,
      aura: null,
      filter: 'lost_ghost',
      action: Object.freeze({
        type: 'the_sun_rev',
        filter: 'lost_ghost',
        alpha: 0.45,
        durationMs: 6000,
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
    76: Object.freeze({
      id: 76,
      reversed: true,
      key: 'judgement_rev',
      handlerId: 'judgement_rev',
      displayName: CARD_DISPLAY_NAMES[76],
      flipSfx: 'card_flip_dark',
      sfx: 'eden_glitch',
      feedbackText: '高速自转 2s 重随 · 切表情吐硬币/星光',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'judgement_rev',
        spinMs: 2000,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    77: Object.freeze({
      id: 77,
      reversed: true,
      key: 'the_world_rev',
      handlerId: 'the_world_rev',
      displayName: CARD_DISPLAY_NAMES[77],
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '缩小钻烟雾消失 2s · 对侧钻出吐硬币',
      reward: null,
      aura: null,
      filter: null,
      action: Object.freeze({
        type: 'the_world_rev',
        vanishMs: 2000,
        target: 'opposite_corner',
        fromCard: true,
      }),
      particlePreset: 'shadow_burst',
    }),
  });

  /**
   * 44 张塔罗牌 1 对 1 专属原语处理器（逐张实现，零合并占位）。
   */
  const CARD_HANDLERS = Object.freeze({
    // 1: 0 - 愚者
    1(ctx) {
      callIf(ctx, 'teleport', 'center', { beamTheme: 'holy_white', playTeleportSfx: true });
      callIf(ctx, 'spawnParticles', 'white_stars', 16);
      callIf(ctx, 'triggerExpression', 'sleepy_chill', 2200);
      return { ok: true, cardId: 1, key: 'the_fool', fromCard: true, aura: null, beamTheme: 'holy_white' };
    },

    // 2: I - 魔术师（紫色光环 5 秒 + 朝鼠标连续发射 6 颗紫色追踪泪弹）
    2(ctx) {
      callIf(ctx, 'applyTempEffect', { aura: 'purple_homing', auraDurationMs: 5000 });
      for (let i = 0; i < 6; i += 1) {
        scheduleStep(ctx, i * 140, () => {
          callIf(ctx, 'fireTears', {
            pattern: 'aim_homing_purple',
            count: 1,
            colorTheme: 'purple',
            homing: true,
            speed: 250,
            radius: 11,
            fromCard: true,
          });
        });
      }
      return { ok: true, cardId: 2, key: 'the_magician', fromCard: true, aura: 'purple_homing' };
    },

    // 3: II - 女祭司（4 段重砸时间轴：0-120ms 蓄力下蹲 -> 120-480ms 垂直冲天画外 -> 480-850ms 高空悬停脉冲阴影预警 -> 850-1020ms 重力加速砸地 + 1020ms 1.55x0.52 果冻拍扁回弹 + 冲击波/烟雾/震动）
    3(ctx) {
      const skyHeightPx = Math.max(
        480,
        Number(callIf(ctx, 'getSkyExitHeightPx')) || 560
      );

      // 第 1 段（0–120ms）：原地蓄力下蹲（scaleX: 1.25, scaleY: 0.72）
      callIf(ctx, 'applyTempEffect', {
        frozen: true,
        frozenDurationMs: 1380,
        scaleXMultiplier: 1.25,
        scaleXDurationMs: 120,
        scaleYMultiplier: 0.72,
        scaleYDurationMs: 120,
      });
      callIf(ctx, 'spawnSmoke', 4);

      // 第 2 段（120–480ms）：纵向拉伸（0.75×1.35）高速垂直冲出屏幕上方画外，地面保留预警阴影
      scheduleStep(ctx, 120, () => {
        callIf(ctx, 'spawnSmoke', 8);
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 0.75,
          scaleXDurationMs: 360,
          scaleYMultiplier: 1.35,
          scaleYDurationMs: 360,
          groundShadowWarning: true,
          groundShadowWarningDurationMs: 900,
          verticalAnim: {
            mode: 'launch_up',
            fromLiftPx: 0,
            toLiftPx: skyHeightPx,
            durationMs: 360,
          },
        });
      });

      // 第 3 段（480–850ms）：隐于高空画外，地面预警阴影由小变大再轻微收缩脉冲
      scheduleStep(ctx, 480, () => {
        callIf(ctx, 'applyTempEffect', {
          hidden: true,
          hiddenDurationMs: 370,
          groundShadowWarning: true,
          groundShadowWarningDurationMs: 540,
          groundShadowLockMode: true,
        });
      });

      // 第 4 段前半（850–1020ms）：高空重力加速（ease-in cubic）垂直猛砸回落点（竖向拉伸 0.80×1.35）
      scheduleStep(ctx, 850, () => {
        callIf(ctx, 'applyTempEffect', {
          hidden: false,
          hiddenDurationMs: 0,
          scaleXMultiplier: 0.8,
          scaleXDurationMs: 170,
          scaleYMultiplier: 1.35,
          scaleYDurationMs: 170,
          verticalAnim: {
            mode: 'slam_down',
            fromLiftPx: skyHeightPx,
            toLiftPx: 0,
            durationMs: 170,
          },
        });
      });

      // 第 4 段触地爆发（1020ms）+ 300ms 弹性回弹至 1.0
      scheduleStep(ctx, 1020, () => {
        callIf(ctx, 'applyTempEffect', {
          groundShadowWarning: false,
          groundShadowWarningDurationMs: 0,
          squashRebound: {
            fromX: 1.55,
            fromY: 0.52,
            durationMs: 300,
          },
          shakeIntensity: 8,
          shakeDurationMs: 280,
        });
        callIf(ctx, 'playSfx', 'slam', { volumeScale: 1.0 });
        callIf(ctx, 'spawnShockwave', { size: 'large', color: '#dc2626', fromCard: true });
        callIf(ctx, 'spawnSmoke', 14);
        callIf(ctx, 'spawnParticles', 'shadow_burst', 16);
        callIf(ctx, 'fireTears', { pattern: 'ring_red', count: 12, speed: 215, fromCard: true });
        callIf(ctx, 'spawnBloodStain');
      });

      return {
        ok: true,
        cardId: 3,
        key: 'the_high_priestess',
        fromCard: true,
        aura: null,
        skyHeightPx,
      };
    },

    // 4: III - 女皇（Giantbook What a Night + 暗红狂暴滤镜 + 1.15x 体型 + 2x 移速 + 红烟尾迹 6 秒）
    4(ctx) {
      callIf(ctx, 'showGiantbook', 'what_a_night', { durationMs: 1200 });
      callIf(ctx, 'applyTempEffect', {
        filter: 'blood_rage',
        filterDurationMs: 6000,
        scaleMultiplier: 1.15,
        scaleDurationMs: 6000,
        speedMultiplier: 2.0,
        speedDurationMs: 6000,
        trailPreset: 'red_smoke',
        trailDurationMs: 6000,
      });
      callIf(ctx, 'spawnSmoke', 10);
      return { ok: true, cardId: 4, key: 'the_empress', fromCard: true, aura: null, giantbook: 'what_a_night' };
    },

    // 5: IV - 皇帝（Boss 房暗红/深绯红垂直光柱瞬移到屏幕顶部中央，Boss 出场震慑姿势并触发大坐砸地）
    5(ctx) {
      callIf(ctx, 'teleport', 'top_center', { beamTheme: 'boss_crimson', playTeleportSfx: true });
      callIf(ctx, 'spawnParticles', 'stars', 16);
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: 1.18,
        scaleDurationMs: 520,
        shakeIntensity: 4,
        shakeDurationMs: 420,
      });
      callIf(ctx, 'triggerExpression', 'happy_tilt', 420);
      scheduleStep(ctx, 360, () => {
        callIf(ctx, 'triggerSkill', 'slam', { fromCard: true });
      });
      return { ok: true, cardId: 5, key: 'the_emperor', fromCard: true, aura: null, beamTheme: 'boss_crimson' };
    },

    // 6: V - 教皇（桌面掉出 2 颗可点击魂心冰饮，fromCard: true）
    6(ctx) {
      callIf(ctx, 'spawnSpecialDrop', 'heart_soul', { fromCard: true, angleOffset: -0.6 });
      scheduleStep(ctx, 180, () => {
        callIf(ctx, 'spawnSpecialDrop', 'heart_soul', { fromCard: true, angleOffset: 0.6 });
      });
      return { ok: true, cardId: 6, key: 'the_hierophant', fromCard: true, aura: null };
    },

    // 7: VI - 恋人（桌面掉出 2 颗可点击红心软糖，fromCard: true）
    7(ctx) {
      callIf(ctx, 'spawnSpecialDrop', 'heart_red', { fromCard: true, angleOffset: -0.6 });
      scheduleStep(ctx, 180, () => {
        callIf(ctx, 'spawnSpecialDrop', 'heart_red', { fromCard: true, angleOffset: 0.6 });
      });
      callIf(ctx, 'triggerExpression', 'happy_giggle', 2000);
      return { ok: true, cardId: 7, key: 'the_lovers', fromCard: true, aura: null };
    },

    // 8: VII - 战车（彩虹/金光无敌冲刺 4 秒）
    8(ctx) {
      callIf(ctx, 'applyTempEffect', { aura: 'chariot_rainbow', auraDurationMs: 4000 });
      callIf(ctx, 'triggerSkill', 'bounce', { durationMs: 4000, fromCard: true });
      return { ok: true, cardId: 8, key: 'the_chariot', fromCard: true, aura: 'chariot_rainbow' };
    },

    // 9: VIII - 正义（1 把钥匙 + 1 枚随机硬币 + 1 颗随机心，按 0ms / 95ms / 190ms 错峰扇形弹出防吞音且身旁避让）
    9(ctx) {
      const heartKind = safeRng(ctx) < 0.5 ? 'heart_red' : 'heart_soul';
      callIf(ctx, 'spawnSpecialDrop', 'key', { fromCard: true, fanIndex: 0, fanTotal: 3 });
      scheduleStep(ctx, JUSTICE_DROP_STAGGER_MS[1], () => {
        callIf(ctx, 'spawnCoin', 'random', { fromCard: true, source: 'card_justice', fanIndex: 1, fanTotal: 3 });
      });
      scheduleStep(ctx, JUSTICE_DROP_STAGGER_MS[2], () => {
        callIf(ctx, 'spawnSpecialDrop', heartKind, { fromCard: true, fanIndex: 2, fanTotal: 3 });
      });
      return {
        ok: true,
        cardId: 9,
        key: 'justice',
        fromCard: true,
        aura: null,
        heartKind,
        staggerDelaysMs: JUSTICE_DROP_STAGGER_MS.slice(),
      };
    },

    // 10: IX - 隐者（商店深黄/琥珀垂直光柱瞬移屏幕右下角商店位 + 掉出 10¢ 银币）
    10(ctx) {
      callIf(ctx, 'teleport', 'bottom_right', { beamTheme: 'shop_amber', playTeleportSfx: true });
      callIf(ctx, 'spawnParticles', 'stars', 14);
      callIf(ctx, 'spawnCoin', 'dime', { fromCard: true, source: 'card_hermit' });
      return { ok: true, cardId: 10, key: 'the_hermit', fromCard: true, aura: null, beamTheme: 'shop_amber' };
    },

    // 11: X - 命运之轮（2 秒老虎机：3 次快速切表情 -> 50% 喷 2-3 硬币，50% 放屁冒黑烟）
    11(ctx) {
      const reelExpressions = ['happy_tilt', 'peek_look', 'squint_smile'];
      for (let i = 0; i < 3; i += 1) {
        scheduleStep(ctx, i * 600, () => {
          callIf(ctx, 'triggerExpression', reelExpressions[i], 550);
          callIf(ctx, 'applyTempEffect', { shakeIntensity: 3, shakeDurationMs: 240 });
        });
      }
      const won = safeRng(ctx) < 0.5;
      scheduleStep(ctx, 1950, () => {
        if (won) {
          const count = safeRng(ctx) < 0.5 ? 2 : 3;
          callIf(ctx, 'playSfx', 'thumbs_up', { volumeScale: 0.9 });
          callIf(ctx, 'spawnParticles', 'confetti', 18);
          for (let c = 0; c < count; c += 1) {
            callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_wheel_win' });
          }
          callIf(ctx, 'triggerExpression', 'happy_giggle', 1800);
        } else {
          callIf(ctx, 'playSfx', 'fart', { volumeScale: 0.95 });
          callIf(ctx, 'spawnSmoke', 12);
          callIf(ctx, 'spawnParticles', 'shadow_burst', 12);
          callIf(ctx, 'triggerExpression', 'shy_pout', 1800);
        }
      });
      return { ok: true, cardId: 11, key: 'wheel_of_fortune', fromCard: true, aura: null, won };
    },

    // 12: XI - 力量（体型放大 1.4x 持续 8 秒 + 霸气气场 + 重踏震动）
    12(ctx) {
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: 1.4,
        scaleDurationMs: 8000,
        aura: 'strength_aura',
        auraDurationMs: 8000,
        shakeIntensity: 6,
        shakeDurationMs: 480,
      });
      callIf(ctx, 'spawnSmoke', 12);
      callIf(ctx, 'playSfx', 'slam', { volumeScale: 0.9 });
      return { ok: true, cardId: 12, key: 'strength', fromCard: true, aura: 'strength_aura' };
    },

    // 13: XII - 倒吊人（180° 上下倒立 scaleY(-1) 悬空漂浮 6 秒）
    13(ctx) {
      callIf(ctx, 'applyTempEffect', {
        flipY: true,
        flipYDurationMs: 6000,
        hoverLiftPx: 18,
        hoverLiftDurationMs: 6000,
      });
      return { ok: true, cardId: 13, key: 'the_hanged_man', fromCard: true, aura: null };
    },

    // 14: XIII - 死神（原版两段式 @0/@51 Death 哭脸亡语，fromCard: true）
    14(ctx) {
      callIf(ctx, 'triggerDeath');
      return { ok: true, cardId: 14, key: 'death', fromCard: true, aura: null };
    },

    // 15: XIV - 节制（痛哭脸 + 身上血迹 + 受伤音效 + 脚下血泊 -> 蹦出 2 枚硬币）
    15(ctx) {
      callIf(ctx, 'triggerExpression', 'hurt_cry', 1800);
      callIf(ctx, 'triggerHurtFeedback', {
        intensity: 'normal',
        durationMs: 5200,
        playSfx: true,
        includeImpact: false,
        spawnStain: true,
        expressionMs: 1800,
      });
      callIf(ctx, 'applyTempEffect', { shakeIntensity: 5, shakeDurationMs: 360 });
      callIf(ctx, 'spawnBloodStain');
      scheduleStep(ctx, 380, () => {
        callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_temperance' });
        callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_temperance' });
      });
      return { ok: true, cardId: 15, key: 'temperance', fromCard: true, aura: null, hurtFeedback: true };
    },

    // 16: XV - 恶魔（双角羊头 Giantbook + devil_card + 暗紫红邪气光环 + 螺旋红泪弹幕）
    16(ctx) {
      callIf(ctx, 'showGiantbook', 'book_of_beast', { durationMs: 1200 });
      callIf(ctx, 'applyTempEffect', { aura: 'devil_aura', auraDurationMs: 6000 });
      callIf(ctx, 'triggerSkill', 'spin', { fromCard: true });
      return { ok: true, cardId: 16, key: 'the_devil', fromCard: true, aura: 'devil_aura', giantbook: 'book_of_beast' };
    },

    // 17: XVI - 高塔（整个桌面 workArea 内随机安全位置错峰生成 3 颗红笑脸炸弹：0ms / 90ms / 180ms）
    17(ctx) {
      const points =
        ctx && typeof ctx.pickSpreadPoints === 'function'
          ? ctx.pickSpreadPoints(3, { margin: 84, minDist: 160 })
          : pickSpreadWorkAreaPoints(3, ctx && ctx.workArea, ctx && ctx.viewport, () => safeRng(ctx), {
              margin: 84,
              minDist: 160,
            });
      for (let i = 0; i < 3; i += 1) {
        const pt = points[i] || points[0];
        const delayMs = TOWER_BOMB_STAGGER_MS[i] || i * 90;
        const dropBomb = () => {
          callIf(ctx, 'spawnBomb', {
            x: pt ? pt.x : undefined,
            y: pt ? pt.y : undefined,
            fromCard: true,
            maxActive: 3,
            source: 'card_the_tower',
          });
        };
        if (delayMs === 0) dropBomb();
        else scheduleStep(ctx, delayMs, dropBomb);
      }
      return {
        ok: true,
        cardId: 17,
        key: 'the_tower',
        fromCard: true,
        aura: null,
        bombCount: 3,
        bombPoints: points,
        staggerDelaysMs: TOWER_BOMB_STAGGER_MS.slice(),
      };
    },

    // 18: XVII - 星星（宝箱房亮黄/明金垂直光柱瞬移左上角宝箱房 + 调用 POCKET_UNLOCK_RANDOM_ITEM：未全图鉴弹羊皮纸，已全图鉴仅播金色星光）
    18(ctx) {
      callIf(ctx, 'teleport', 'top_left', { beamTheme: 'treasure_gold', playTeleportSfx: true });
      callIf(ctx, 'spawnParticles', 'star_shower', 20);
      callIf(ctx, 'unlockRandomItem');
      return { ok: true, cardId: 18, key: 'the_stars', fromCard: true, aura: null, beamTheme: 'treasure_gold' };
    },

    // 19: XVIII - 月亮（冷月蓝白垂直光柱 + 烟雾瞬移到屏幕边缘隐蔽角落，再从光柱中探头）
    19(ctx) {
      callIf(ctx, 'spawnTeleportBeam', { phase: 'depart', theme: 'moon_blue', playTeleportSfx: true });
      callIf(ctx, 'spawnSmoke', 12);
      callIf(ctx, 'applyTempEffect', { hidden: true, hiddenDurationMs: 350 });
      scheduleStep(ctx, 350, () => {
        callIf(ctx, 'teleport', 'edge_corner', { beamTheme: 'moon_blue', skipDepartBeam: true, playTeleportSfx: false });
        callIf(ctx, 'applyTempEffect', { hidden: false, hiddenDurationMs: 0 });
        callIf(ctx, 'spawnSmoke', 10);
        callIf(ctx, 'triggerExpression', 'peek_look', 2400);
      });
      return { ok: true, cardId: 19, key: 'the_moon', fromCard: true, aura: null, beamTheme: 'moon_blue' };
    },

    // 20: XIX - 太阳（金色柔和脉冲光晕 + holy! + 满状态 + 原地开心起跳）
    20(ctx) {
      callIf(ctx, 'applyTempEffect', {
        aura: 'sun_pulse',
        auraDurationMs: 3200,
        hopCount: 3,
        hopHeightPx: 22,
        hopDurationMs: 1400,
      });
      callIf(ctx, 'triggerExpression', 'happy_giggle', 2400);
      callIf(ctx, 'spawnParticles', 'star_shower', 20);
      return { ok: true, cardId: 20, key: 'the_sun', fromCard: true, aura: 'sun_pulse' };
    },

    // 21: XX - 审判（星星眼/乞讨表情 + 原地转一圈 -> 50% 吐 1 随机硬币 / 50% 补 1 点当日幸运）
    21(ctx) {
      callIf(ctx, 'triggerExpression', 'happy_tilt', 2200);
      callIf(ctx, 'applyTempEffect', { spinSpeedRadS: Math.PI * 2.2, spinDurationMs: 900 });
      const rewardCoin = safeRng(ctx) < 0.5;
      scheduleStep(ctx, 900, () => {
        if (rewardCoin) {
          callIf(ctx, 'spawnCoin', 'random', { fromCard: true, source: 'card_judgement' });
        } else {
          callIf(ctx, 'grantBonusLuck', 1);
        }
      });
      return { ok: true, cardId: 21, key: 'judgement', fromCard: true, aura: null, rewardCoin };
    },

    // 22: XXI - 世界（升空绕屏幕四边高速滑行一圈后落回原位）
    22(ctx) {
      callIf(ctx, 'startPerimeterFlight', 3200);
      callIf(ctx, 'spawnParticles', 'stars', 16);
      return { ok: true, cardId: 22, key: 'the_world', fromCard: true, aura: null };
    },

    // 56: 0 - 愚者？（原地剧烈颤抖喷出硬币雨，喷完一脸委屈）
    56(ctx) {
      callIf(ctx, 'applyTempEffect', { shakeIntensity: 7, shakeDurationMs: 950 });
      for (let i = 0; i < 3; i += 1) {
        scheduleStep(ctx, i * 240, () => {
          callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_fool_rev' });
          callIf(ctx, 'spawnParticles', 'coin_shower', 10);
        });
      }
      scheduleStep(ctx, 980, () => {
        callIf(ctx, 'triggerExpression', 'shy_pout', 2200);
      });
      return { ok: true, cardId: 56, key: 'the_fool_rev', fromCard: true, aura: null };
    },

    // 57: I - 魔术师？（展开紫色反重力光环 6 秒，鼠标靠近时磁极排斥弹开）
    57(ctx) {
      callIf(ctx, 'applyTempEffect', {
        aura: 'purple_repel',
        auraDurationMs: 6000,
        repelMouse: true,
        repelMouseDurationMs: 6000,
      });
      return { ok: true, cardId: 57, key: 'the_magician_rev', fromCard: true, aura: 'purple_repel' };
    },

    // 58: II - 女祭司？（"咚！咚！——砰！！"三段式抛物追踩：110px 左前跃 -> 135px 右前跃 -> 210px 顶点停顿 140ms 终结重踏，总时长 ~2.5s）
    58(ctx) {
      // 全程锁定待机转圈，由位移弧线与垂直抛物线接管
      callIf(ctx, 'applyTempEffect', {
        frozen: true,
        frozenDurationMs: 2520,
      });

      // ===== 第 1 踩（0–680ms，轻快起手："咚！"）=====
      // 0–90ms 小蓄力
      callIf(ctx, 'applyTempEffect', {
        scaleXMultiplier: 1.18,
        scaleXDurationMs: 90,
        scaleYMultiplier: 0.82,
        scaleYDurationMs: 90,
      });
      // 90–470ms 向左前方约 55px 划出明显抛物线高跃（最高点 -110px，阴影贴地跟随）
      scheduleStep(ctx, 90, () => {
        callIf(ctx, 'startCardLeap', { dx: -56, dy: 14, durationMs: 380, fromCard: true });
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 0.86,
          scaleXDurationMs: 380,
          scaleYMultiplier: 1.22,
          scaleYDurationMs: 380,
          verticalAnim: {
            mode: 'parabola',
            peakLiftPx: 110,
            durationMs: 380,
          },
        });
      });
      // 470ms 触地拍扁（1.35×0.65）+ slam 音 + 小冲击波
      scheduleStep(ctx, 470, () => {
        callIf(ctx, 'applyTempEffect', {
          squashRebound: {
            fromX: 1.35,
            fromY: 0.65,
            durationMs: 210,
          },
          shakeIntensity: 4,
          shakeDurationMs: 160,
        });
        callIf(ctx, 'playSfx', 'slam', { volumeScale: 0.85 });
        callIf(ctx, 'spawnShockwave', { size: 'small', color: '#ef4444', fromCard: true });
        callIf(ctx, 'fireTears', { pattern: 'ring_red', count: 6, speed: 155, fromCard: true });
        callIf(ctx, 'spawnSmoke', 6);
      });

      // ===== 第 2 踩（680–1380ms，反手追踩："咚！"）=====
      // 680–760ms 借势蓄力
      scheduleStep(ctx, 680, () => {
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 1.22,
          scaleXDurationMs: 80,
          scaleYMultiplier: 0.78,
          scaleYDurationMs: 80,
        });
      });
      // 760–1160ms 向右前方跨步高跃（最高点 -135px）
      scheduleStep(ctx, 760, () => {
        callIf(ctx, 'startCardLeap', { dx: 112, dy: 10, durationMs: 400, fromCard: true });
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 0.84,
          scaleXDurationMs: 400,
          scaleYMultiplier: 1.26,
          scaleYDurationMs: 400,
          verticalAnim: {
            mode: 'parabola',
            peakLiftPx: 135,
            durationMs: 400,
          },
        });
      });
      // 1160ms 触地拍扁（1.40×0.60）+ slam 音 + 中冲击波
      scheduleStep(ctx, 1160, () => {
        callIf(ctx, 'applyTempEffect', {
          squashRebound: {
            fromX: 1.4,
            fromY: 0.6,
            durationMs: 220,
          },
          shakeIntensity: 6,
          shakeDurationMs: 200,
        });
        callIf(ctx, 'playSfx', 'slam', { volumeScale: 0.92 });
        callIf(ctx, 'spawnShockwave', { size: 'medium', color: '#dc2626', fromCard: true });
        callIf(ctx, 'fireTears', { pattern: 'ring_red', count: 8, speed: 185, fromCard: true });
        callIf(ctx, 'spawnSmoke', 9);
      });

      // ===== 第 3 踩（1380–2450ms，终结重踏："——砰！！"）=====
      // 1380–1530ms 明显蓄力
      scheduleStep(ctx, 1380, () => {
        callIf(ctx, 'spawnSmoke', 5);
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 1.32,
          scaleXDurationMs: 150,
          scaleYMultiplier: 0.68,
          scaleYDurationMs: 150,
        });
      });
      // 1530–1870ms 跃起更高（最高点 -210px），飞向中心/鼠标侧落点
      scheduleStep(ctx, 1530, () => {
        callIf(ctx, 'startCardLeap', { targetMode: 'center_or_mouse', durationMs: 340, fromCard: true });
        callIf(ctx, 'applyTempEffect', {
          scaleXMultiplier: 0.78,
          scaleXDurationMs: 340,
          scaleYMultiplier: 1.34,
          scaleYDurationMs: 340,
          groundShadowWarning: true,
          groundShadowWarningDurationMs: 620,
          verticalAnim: {
            mode: 'launch_up',
            fromLiftPx: 0,
            toLiftPx: 210,
            durationMs: 340,
          },
        });
      });
      // 1870–2010ms 顶点短暂停顿 140ms 蓄势
      scheduleStep(ctx, 1870, () => {
        callIf(ctx, 'applyTempEffect', {
          hoverLiftPx: 210,
          hoverLiftDurationMs: 140,
          scaleXMultiplier: 1.1,
          scaleXDurationMs: 140,
          scaleYMultiplier: 1.08,
          scaleYDurationMs: 140,
          groundShadowWarning: true,
          groundShadowWarningDurationMs: 280,
          groundShadowLockMode: true,
        });
      });
      // 2010–2150ms 猛然垂直重力加速砸地
      scheduleStep(ctx, 2010, () => {
        callIf(ctx, 'applyTempEffect', {
          hoverLiftPx: 0,
          hoverLiftDurationMs: 0,
          scaleXMultiplier: 0.78,
          scaleXDurationMs: 140,
          scaleYMultiplier: 1.38,
          scaleYDurationMs: 140,
          verticalAnim: {
            mode: 'slam_down',
            fromLiftPx: 210,
            toLiftPx: 0,
            durationMs: 140,
          },
        });
      });
      // 2150ms 终结触地爆发（1.58×0.50 果冻拍扁 + 300ms 弹性回弹 + 大号冲击波 + 尘土烟雾）
      scheduleStep(ctx, 2150, () => {
        callIf(ctx, 'applyTempEffect', {
          groundShadowWarning: false,
          groundShadowWarningDurationMs: 0,
          squashRebound: {
            fromX: 1.58,
            fromY: 0.5,
            durationMs: 300,
          },
          shakeIntensity: 9,
          shakeDurationMs: 300,
        });
        callIf(ctx, 'playSfx', 'slam', { volumeScale: 1.0 });
        callIf(ctx, 'spawnShockwave', { size: 'large', color: '#dc2626', fromCard: true });
        callIf(ctx, 'fireTears', { pattern: 'ring_red', count: 12, speed: 225, fromCard: true });
        callIf(ctx, 'spawnSmoke', 15);
        callIf(ctx, 'spawnParticles', 'shadow_burst', 16);
        callIf(ctx, 'spawnBloodStain');
      });

      return { ok: true, cardId: 58, key: 'the_high_priestess_rev', fromCard: true, aura: null };
    },

    // 59: III - 女皇？（Giantbook Morning Sun + 温和粉红光环 6 秒 + 开心连发慢速漂浮小红泪泡）
    59(ctx) {
      callIf(ctx, 'showGiantbook', 'morning_sun', { durationMs: 1200 });
      callIf(ctx, 'applyTempEffect', { aura: 'pink_gentle', auraDurationMs: 6000 });
      callIf(ctx, 'triggerExpression', 'happy_giggle', 2600);
      for (let i = 0; i < 6; i += 1) {
        scheduleStep(ctx, i * 420, () => {
          callIf(ctx, 'fireTears', {
            pattern: 'slow_bubbles',
            count: 3,
            speed: 75,
            radius: 7,
            fromCard: true,
          });
        });
      }
      return { ok: true, cardId: 59, key: 'the_empress_rev', fromCard: true, aura: 'pink_gentle', giantbook: 'morning_sun' };
    },

    // 60: IV - 皇帝？（起/落点 Boss 房暗红/深绯红垂直光柱 + 烟雾消失 1.5 秒 -> 怒气/挑战姿态高速俯冲回桌面中央并大坐）
    60(ctx) {
      callIf(ctx, 'spawnTeleportBeam', { phase: 'depart', theme: 'boss_crimson', playTeleportSfx: true });
      callIf(ctx, 'spawnSmoke', 14);
      callIf(ctx, 'applyTempEffect', { hidden: true, hiddenDurationMs: 1500 });
      scheduleStep(ctx, 1500, () => {
        callIf(ctx, 'teleport', 'center', { beamTheme: 'boss_crimson', skipDepartBeam: true, playTeleportSfx: false });
        callIf(ctx, 'applyTempEffect', {
          hidden: false,
          hiddenDurationMs: 0,
          shakeIntensity: 6,
          shakeDurationMs: 360,
        });
        callIf(ctx, 'playIntroDescend');
        callIf(ctx, 'triggerSkill', 'slam', { fromCard: true });
        callIf(ctx, 'spawnSmoke', 10);
      });
      return { ok: true, cardId: 60, key: 'the_emperor_rev', fromCard: true, aura: null, beamTheme: 'boss_crimson' };
    },

    // 61: V - 教皇？（惨白冷光 + 咔哒骨裂质感 + 短暂变瘦/半透明幽灵态 5 秒 + 少量恢复）
    61(ctx) {
      callIf(ctx, 'applyTempEffect', {
        filter: 'pale_bone',
        filterDurationMs: 5000,
        scaleXMultiplier: 0.82,
        scaleXDurationMs: 5000,
        alpha: 0.68,
        alphaDurationMs: 5000,
      });
      callIf(ctx, 'spawnParticles', 'white_stars', 14);
      return { ok: true, cardId: 61, key: 'the_hierophant_rev', fromCard: true, aura: null };
    },

    // 62: VI - 恋人？（痛哭脸 + 身上血迹 + 受伤音效 + 消耗状态换取 1 件未收集道具；全图鉴仅播金色星光）
    62(ctx) {
      const statusCost = { vitality: 15, fullness: 15, mood: 10, reason: 'card_lovers_rev' };
      callIf(ctx, 'triggerExpression', 'hurt_cry', 1800);
      callIf(ctx, 'triggerHurtFeedback', {
        intensity: 'normal',
        durationMs: 5200,
        playSfx: true,
        includeImpact: false,
        spawnStain: true,
        expressionMs: 1800,
      });
      callIf(ctx, 'spawnBloodStain');
      callIf(ctx, 'consumePetStatus', statusCost);
      scheduleStep(ctx, 420, () => {
        callIf(ctx, 'spawnParticles', 'star_shower', 18, { offsetY: -32 });
        callIf(ctx, 'unlockRandomItem');
      });
      return {
        ok: true,
        cardId: 62,
        key: 'the_lovers_rev',
        fromCard: true,
        aura: null,
        hurtFeedback: true,
        statusCost: { vitality: 15, fullness: 15, mood: 10 },
        unlocksItem: true,
      };
    },

    // 63: VII - 战车？（灰白石像滤镜原地定身 4 秒 + 豆奶高频连发红泪弹朝鼠标狂射，到期解冻）
    63(ctx) {
      callIf(ctx, 'applyTempEffect', {
        filter: 'stone',
        filterDurationMs: 4000,
        frozen: true,
        frozenDurationMs: 4000,
      });
      const shots = 36;
      for (let i = 0; i < shots; i += 1) {
        scheduleStep(ctx, i * 105, () => {
          callIf(ctx, 'fireTears', {
            pattern: 'soy_stream',
            count: 1,
            speed: 310,
            radius: 6.5,
            fromCard: true,
          });
        });
      }
      return { ok: true, cardId: 63, key: 'the_chariot_rev', fromCard: true, aura: null };
    },

    // 64: VIII - 正义？（在糖梅周围生成 2–4 个原版金箱子，携带 fromCard: true）
    64(ctx) {
      const rand = ctx && typeof ctx.random === 'function' ? ctx.random : Math.random;
      const r = Number(rand());
      const safeR = Number.isFinite(r) ? Math.min(0.999999, Math.max(0, r)) : 0.5;
      const chestCount = 2 + Math.floor(safeR * 3); // 2, 3, or 4
      callIf(ctx, 'applyTempEffect', { aura: 'golden_shimmer', auraDurationMs: 4000 });
      callIf(ctx, 'spawnParticles', 'star_shower', 16);
      callIf(ctx, 'spawnChests', 'chest_golden', chestCount, {
        fromCard: true,
        source: 'card_justice_rev',
      });
      return {
        ok: true,
        cardId: 64,
        key: 'justice_rev',
        fromCard: true,
        aura: 'golden_shimmer',
        chestKind: 'chest_golden',
        chestCount,
      };
    },

    // 65: IX - 隐者？（完整重做：删除 1–2 件已收集道具（保护 #416）-> "-" 羊皮纸 -> 散落 15–30 枚普通硬币（0 道具兜底 8–10 枚）-> shy_pout 嘟嘴吸回入账）
    65(ctx) {
      const hermitSpec = {
        minRemove: 1,
        maxRemove: 2,
        excludeIds: [416],
        minCoins: 15,
        maxCoins: 30,
        fallbackMinCoins: 8,
        fallbackMaxCoins: 10,
      };
      const execRes = callIf(ctx, 'executeReverseHermit', hermitSpec);
      callIf(ctx, 'spawnParticles', 'coin_shower', 18);
      return {
        ok: true,
        cardId: 65,
        key: 'the_hermit_rev',
        fromCard: true,
        aura: null,
        hermitSpec,
        execRes: execRes || null,
      };
    },

    // 66: X - 命运之轮？（桌面大洗牌：随机从 变大/变小/倒立/换色/瞬移 抽 2 个叠加 6 秒）
    66(ctx) {
      const pool = ['grow', 'shrink', 'flipY', 'hue_shift', 'teleport'];
      const firstIdx = Math.floor(safeRng(ctx) * pool.length);
      const first = pool.splice(firstIdx, 1)[0];
      // 互斥保护：若先抽到 grow/shrink 则剔除相反缩放项保证 2 个叠加视觉清晰
      if (first === 'grow') {
        const shrinkIdx = pool.indexOf('shrink');
        if (shrinkIdx >= 0) pool.splice(shrinkIdx, 1);
      } else if (first === 'shrink') {
        const growIdx = pool.indexOf('grow');
        if (growIdx >= 0) pool.splice(growIdx, 1);
      }
      const second = pool[Math.floor(safeRng(ctx) * pool.length)];
      const pickedMods = [first, second];
      const patch = {};
      for (let i = 0; i < pickedMods.length; i += 1) {
        const mod = pickedMods[i];
        if (mod === 'grow') {
          patch.scaleMultiplier = 1.35;
          patch.scaleDurationMs = 6000;
        } else if (mod === 'shrink') {
          patch.scaleMultiplier = 0.62;
          patch.scaleDurationMs = 6000;
        } else if (mod === 'flipY') {
          patch.flipY = true;
          patch.flipYDurationMs = 6000;
        } else if (mod === 'hue_shift') {
          patch.filter = 'hue_shift';
          patch.filterDurationMs = 6000;
        } else if (mod === 'teleport') {
          callIf(ctx, 'teleport', 'random', { beamTheme: 'glitch_violet', playTeleportSfx: true });
        }
      }
      if (Object.keys(patch).length > 0) {
        callIf(ctx, 'applyTempEffect', patch);
      }
      callIf(ctx, 'spawnParticles', 'confetti', 16);
      return {
        ok: true,
        cardId: 66,
        key: 'wheel_of_fortune_rev',
        fromCard: true,
        aura: null,
        pickedMods,
      };
    },

    // 67: XI - 力量？（0.55x 迷你宝宝 8 秒 + 高频小碎步）
    67(ctx) {
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: 0.55,
        scaleDurationMs: 8000,
        speedMultiplier: 2.4,
        speedDurationMs: 8000,
      });
      callIf(ctx, 'triggerExpression', 'happy_giggle', 2200);
      return { ok: true, cardId: 67, key: 'strength_rev', fromCard: true, aura: null };
    },

    // 68: XII - 倒吊人？（老旧泛黄复古滤镜 6 秒 + 朝鼠标发射 3 扇形三连发红泪弹）
    68(ctx) {
      callIf(ctx, 'applyTempEffect', {
        filter: 'sepia_vintage',
        filterDurationMs: 6000,
      });
      for (let w = 0; w < 3; w += 1) {
        scheduleStep(ctx, w * 280, () => {
          callIf(ctx, 'fireTears', {
            pattern: 'fan_triple',
            count: 3,
            speed: 250,
            radius: 10,
            fromCard: true,
          });
        });
      }
      return { ok: true, cardId: 68, key: 'the_hanged_man_rev', fromCard: true, aura: null };
    },

    // 69: XIII - 死神？（暗灰雾气 5 秒 + 原地连续爆 4 团白色像素烟雾 + 得意大笑）
    69(ctx) {
      callIf(ctx, 'applyTempEffect', {
        filter: 'ash_mist',
        filterDurationMs: 5000,
      });
      const offsets = [
        { offsetX: -36, offsetY: -12 },
        { offsetX: 36, offsetY: -12 },
        { offsetX: -28, offsetY: 22 },
        { offsetX: 28, offsetY: 22 },
      ];
      for (let i = 0; i < 4; i += 1) {
        scheduleStep(ctx, i * 350, () => {
          callIf(ctx, 'spawnSmoke', 10, offsets[i]);
        });
      }
      scheduleStep(ctx, 1500, () => {
        callIf(ctx, 'triggerExpression', 'happy_giggle', 2200);
      });
      return { ok: true, cardId: 69, key: 'death_rev', fromCard: true, aura: null };
    },

    // 70: XIV - 节制？（3 秒内连续触发 3 次随机药丸演出，复用 triggerPillBurstSequence）
    70(ctx) {
      callIf(ctx, 'triggerPillBurst', 3, 900);
      return { ok: true, cardId: 70, key: 'temperance_rev', fromCard: true, aura: null };
    },

    // 71: XV - 恶魔？（双角羊头 Giantbook + red_lightning_burst + 暗紫红闪电环绕 + 滞空悬停后高速斜向台球弹射）
    71(ctx) {
      callIf(ctx, 'showGiantbook', 'book_of_beast', { durationMs: 1200 });
      callIf(ctx, 'applyTempEffect', {
        aura: 'dark_lightning',
        auraDurationMs: 4500,
        hoverLiftPx: 26,
        hoverLiftDurationMs: 450,
      });
      callIf(ctx, 'spawnParticles', 'dark_lightning', 18);
      scheduleStep(ctx, 450, () => {
        callIf(ctx, 'triggerSkill', 'bounce', { durationMs: 2600, fromCard: true });
      });
      return { ok: true, cardId: 71, key: 'the_devil_rev', fromCard: true, aura: 'dark_lightning', giantbook: 'book_of_beast' };
    },

    // 72: XVI - 高塔？（三段式「塌方震宝」约 1.8s：重砸震屏 -> 5 处落石烟雾/裂痕 -> 震出 1 魂心 + 2 硬币高概率含金硬币）
    72(ctx) {
      const rockPoints =
        ctx && typeof ctx.pickSpreadPoints === 'function'
          ? ctx.pickSpreadPoints(5, { margin: 84, minDist: 140 })
          : pickSpreadWorkAreaPoints(5, ctx && ctx.workArea, ctx && ctx.viewport, () => safeRng(ctx), {
              margin: 84,
              minDist: 140,
            });

      // 阶段 1（0ms）：糖梅触发 slam（fromCard: true；第 19 帧招式原生播 slam，t=0 仅由 CARD_EFFECT_TABLE[72].sfx 播 rock_crumble，消除重复 slam）
      callIf(ctx, 'triggerSkill', 'slam', { fromCard: true });
      callIf(ctx, 'applyTempEffect', {
        shakeIntensity: 6,
        shakeDurationMs: 520,
      });
      callIf(ctx, 'spawnShockwave', { size: 'large', color: '#78716c', durationMs: 480, fromCard: true });

      // 阶段 2（280ms 起按 110ms 错峰）：桌面随机 5 处安全位置炸开深灰/岩土色落石烟雾与裂痕污渍
      for (let i = 0; i < 5; i += 1) {
        const pt = rockPoints[i] || rockPoints[0];
        const delayMs = TOWER_REV_ROCKFALL_DELAYS_MS[i];
        scheduleStep(ctx, delayMs, () => {
          if (ctx && typeof ctx.spawnSmokeAt === 'function') {
            ctx.spawnSmokeAt(pt.x, pt.y, {
              count: 14,
              durationMs: 780,
              colors: TOWER_REV_ROCK_SMOKE_COLORS,
            });
          } else {
            callIf(ctx, 'spawnSmoke', 14, {
              x: pt.x,
              y: pt.y,
              colors: TOWER_REV_ROCK_SMOKE_COLORS,
            });
          }
          if (ctx && typeof ctx.spawnRockCrackAt === 'function') {
            ctx.spawnRockCrackAt(pt.x, pt.y, {
              radius: 22,
              fadeMs: 2600,
              color: '#44403c',
            });
          } else {
            callIf(ctx, 'spawnBloodStain', {
              x: pt.x,
              y: pt.y,
              radius: 22,
              fadeMs: 2600,
              color: '#44403c',
            });
          }
          callIf(ctx, 'playSfx', 'smoke_01', { volumeScale: 0.55 });
        });
      }

      // 阶段 3（伴随 3 处烟雾散开错峰弹出）：1 颗魂心 + 2 枚硬币（较高概率含金硬币），全带 fromCard: true
      const lootSpotSoul = rockPoints[1] || rockPoints[0];
      const lootSpotCoin1 = rockPoints[2] || rockPoints[0];
      const lootSpotCoin2 = rockPoints[4] || rockPoints[0];
      const firstCoinKind = safeRng(ctx) < 0.55 ? 'golden' : 'nickel';
      const secondCoinKind =
        firstCoinKind === 'golden'
          ? safeRng(ctx) < 0.35
            ? 'golden'
            : 'penny'
          : safeRng(ctx) < 0.7
            ? 'golden'
            : 'penny';

      scheduleStep(ctx, TOWER_REV_LOOT_DELAYS_MS[0], () => {
        callIf(ctx, 'spawnSpecialDrop', 'heart_soul', {
          fromCard: true,
          x: lootSpotSoul.x,
          y: lootSpotSoul.y,
          originX: lootSpotSoul.x,
          originY: lootSpotSoul.y,
          targetX: lootSpotSoul.x,
          targetY: lootSpotSoul.y,
          source: 'card_tower_rev',
        });
        callIf(ctx, 'spawnParticles', 'stars', 10, { x: lootSpotSoul.x, y: lootSpotSoul.y });
      });

      scheduleStep(ctx, TOWER_REV_LOOT_DELAYS_MS[1], () => {
        callIf(ctx, 'spawnCoin', firstCoinKind, {
          fromCard: true,
          x: lootSpotCoin1.x,
          y: lootSpotCoin1.y,
          originX: lootSpotCoin1.x,
          originY: lootSpotCoin1.y,
          targetX: lootSpotCoin1.x,
          targetY: lootSpotCoin1.y,
          source: 'card_tower_rev',
        });
      });

      scheduleStep(ctx, TOWER_REV_LOOT_DELAYS_MS[2], () => {
        callIf(ctx, 'spawnCoin', secondCoinKind, {
          fromCard: true,
          x: lootSpotCoin2.x,
          y: lootSpotCoin2.y,
          originX: lootSpotCoin2.x,
          originY: lootSpotCoin2.y,
          targetX: lootSpotCoin2.x,
          targetY: lootSpotCoin2.y,
          source: 'card_tower_rev',
        });
      });

      scheduleStep(ctx, 1780, () => {
        callIf(ctx, 'triggerExpression', 'happy_tilt', 1200);
      });

      return {
        ok: true,
        cardId: 72,
        key: 'the_tower_rev',
        fromCard: true,
        aura: null,
        rockfallPoints: rockPoints,
        rockfallDelaysMs: TOWER_REV_ROCKFALL_DELAYS_MS.slice(),
        lootDelaysMs: TOWER_REV_LOOT_DELAYS_MS.slice(),
        coinKinds: [firstCoinKind, secondCoinKind],
      };
    },

    // 73: XVII - 星星？（二段式「双星降临」约 2.2s，纯演出不扣状态：轻浮星光 -> 左右错峰 350ms 炸开慢速星尘环并兑现双份惊喜）
    73(ctx) {
      // 阶段 1（0ms）：糖梅短暂轻浮 + 金色星光环绕闪烁（card_superholy 仅由 CARD_EFFECT_TABLE[73].sfx 播 1 次，修复同帧双播）
      callIf(ctx, 'applyTempEffect', {
        hoverLiftPx: 26,
        hoverLiftDurationMs: 2150,
      });
      callIf(ctx, 'spawnParticles', 'star_shower', 18);
      scheduleStep(ctx, 320, () => {
        callIf(ctx, 'spawnParticles', 'stars', 14);
      });

      // 阶段 2a（650ms，左侧）：星尘环 + 解锁 1 件随机未收集道具（全图鉴则改为金色星光雨 + 幸运硬币）
      scheduleStep(ctx, STARS_REV_SURPRISE_DELAYS_MS[0], () => {
        callIf(ctx, 'spawnParticles', 'stardust_ring', 16, { offsetX: -72, offsetY: -12 });
        callIf(ctx, 'unlockRandomItem', {
          onAllCollected: 'lucky_rain',
          fromCard: true,
          offsetX: -72,
          offsetY: -12,
        });
      });

      // 阶段 2b（1000ms，右侧，与左侧错峰 350ms）：星尘环 + 生成 1 个金箱子（或全图鉴时补一波幸运硬币雨）
      scheduleStep(ctx, STARS_REV_SURPRISE_DELAYS_MS[1], () => {
        callIf(ctx, 'spawnParticles', 'stardust_ring', 16, { offsetX: 72, offsetY: -12 });
        const allCollected = Boolean(ctx && typeof ctx.isAllItemsCollected === 'function' && ctx.isAllItemsCollected());
        if (allCollected) {
          callIf(ctx, 'spawnParticles', 'star_shower', 20, { offsetX: 72, offsetY: -12 });
          callIf(ctx, 'spawnCoin', 'lucky', { fromCard: true, source: 'card_stars_rev_all_collected' });
          scheduleStep(ctx, 90, () => {
            callIf(ctx, 'spawnCoin', 'lucky', { fromCard: true, source: 'card_stars_rev_all_collected' });
          });
        } else {
          callIf(ctx, 'spawnChests', 'chest_golden', 1, {
            fromCard: true,
            source: 'card_stars_rev',
            offsetX: 72,
            offsetY: 16,
          });
        }
      });

      scheduleStep(ctx, 1850, () => {
        callIf(ctx, 'triggerExpression', 'happy_giggle', 1300);
      });

      return {
        ok: true,
        cardId: 73,
        key: 'the_stars_rev',
        fromCard: true,
        aura: null,
        pureSpectacle: true,
        surpriseDelaysMs: STARS_REV_SURPRISE_DELAYS_MS.slice(),
      };
    },

    // 74: XVIII - 月亮？（红隐藏房鲜红垂直光柱瞬移到最远角落 + 4 秒红雾滤镜）
    74(ctx) {
      callIf(ctx, 'spawnParticles', 'shadow_burst', 16);
      callIf(ctx, 'teleport', 'farthest_corner', { beamTheme: 'red_secret', playTeleportSfx: true });
      callIf(ctx, 'applyTempEffect', {
        filter: 'crimson_mist',
        filterDurationMs: 4000,
      });
      callIf(ctx, 'spawnParticles', 'shadow_burst', 14);
      return { ok: true, cardId: 74, key: 'the_moon_rev', fromCard: true, aura: null, beamTheme: 'red_secret' };
    },

    // 75: XIX - 太阳？（半透明幽灵滤镜 alpha: 0.45 持续 6 秒悄无声息飘荡）
    75(ctx) {
      callIf(ctx, 'applyTempEffect', {
        filter: 'lost_ghost',
        filterDurationMs: 6000,
        alpha: 0.45,
        alphaDurationMs: 6000,
        hoverLiftPx: 10,
        hoverLiftDurationMs: 6000,
      });
      return { ok: true, cardId: 75, key: 'the_sun_rev', fromCard: true, aura: null };
    },

    // 76: XX - 审判？（原地高速自转 2 秒模拟重随 -> 随机切表情 + 吐 1 硬币或星光）
    76(ctx) {
      callIf(ctx, 'applyTempEffect', {
        spinSpeedRadS: Math.PI * 6,
        spinDurationMs: 2000,
      });
      const expr = pickOne(MICRO_EXPRESSIONS, ctx) || 'happy_tilt';
      const giveCoin = safeRng(ctx) < 0.5;
      scheduleStep(ctx, 2000, () => {
        callIf(ctx, 'triggerExpression', expr, 2200);
        if (giveCoin) {
          callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_judgement_rev' });
        } else {
          callIf(ctx, 'spawnParticles', 'star_shower', 18);
        }
      });
      return { ok: true, cardId: 76, key: 'judgement_rev', fromCard: true, aura: null, expr, giveCoin };
    },

    // 77: XXI - 世界？（原地缩小钻进像素烟雾消失 2 秒 -> 从屏幕另一侧半屏任意随机安全位置钻出并吐出 1 枚硬币）
    77(ctx) {
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: 0.45,
        scaleDurationMs: 320,
      });
      callIf(ctx, 'spawnSmoke', 12);
      scheduleStep(ctx, 260, () => {
        callIf(ctx, 'applyTempEffect', { hidden: true, hiddenDurationMs: 1740 });
      });
      scheduleStep(ctx, 2000, () => {
        // #77 XXI - 世界？严格保留钻洞烟雾演出，不触发垂直传送光柱与 pill_teleport
        callIf(ctx, 'teleport', 'opposite_half_random', { beam: false, playTeleportSfx: false });
        callIf(ctx, 'applyTempEffect', { hidden: false, hiddenDurationMs: 0 });
        callIf(ctx, 'spawnSmoke', 12);
        callIf(ctx, 'spawnCoin', 'penny', { fromCard: true, source: 'card_world_rev' });
      });
      return { ok: true, cardId: 77, key: 'the_world_rev', fromCard: true, aura: null, teleportMode: 'opposite_half_random' };
    },
  });

  function getCardEffect(cardId) {
    const id = Number(cardId);
    if (!Number.isSafeInteger(id)) return null;
    return CARD_EFFECT_TABLE[id] || null;
  }

  function executeCardEffect(cardId, ctx) {
    const id = Number(cardId);
    const handler = Number.isSafeInteger(id) ? CARD_HANDLERS[id] : null;
    if (typeof handler !== 'function') {
      return { ok: false, cardId: id, reason: 'unknown_card_id' };
    }
    return handler(ctx || {});
  }

  /**
   * 临时桌宠视觉与运动状态管理器（Batch 5B 增强版）：
   *   - 支持缩放、横向缩放、显式光环、滤镜、透明度、180° 倒立、速度倍率、定身、隐身、地面预警影、
   *     悬空高度、抖动、自转、磁极排斥、尾迹与原地弹跳；
   *   - 所有通道独立计时、到期 100% 自动复原、reset() 一键清场，绝不写入持久化存档。
   */
  class PetTempEffectController {
    constructor() {
      this.reset();
    }

    applyTempScale(multiplier, durationMs = 10000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(1.6, Math.max(0.4, multiplier))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10000;
      this._scaleMultiplier = m;
      this._scaleRemainingMs = dur;
      this._scaleDurationMs = dur;
    }

    applyTempAura(auraName, durationMs = 8000) {
      if (typeof auraName !== 'string' || auraName.trim().length === 0) return;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._aura = auraName.trim();
      this._auraRemainingMs = dur;
      this._auraDurationMs = dur;
    }

    applyPatch(patch) {
      if (!patch || typeof patch !== 'object') return;
      if (typeof patch.scaleMultiplier === 'number' && Number.isFinite(patch.scaleMultiplier)) {
        this.applyTempScale(patch.scaleMultiplier, patch.scaleDurationMs || patch.durationMs || 8000);
      }
      if (typeof patch.scaleXMultiplier === 'number' && Number.isFinite(patch.scaleXMultiplier)) {
        const dur = patch.scaleXDurationMs || patch.durationMs || 5000;
        this._scaleXMultiplier = Math.min(1.8, Math.max(0.4, patch.scaleXMultiplier));
        this._scaleXRemainingMs = dur > 0 ? dur : 0;
      }
      if (typeof patch.scaleYMultiplier === 'number' && Number.isFinite(patch.scaleYMultiplier)) {
        const dur = patch.scaleYDurationMs || patch.durationMs || 5000;
        this._scaleYMultiplier = Math.min(1.8, Math.max(0.4, patch.scaleYMultiplier));
        this._scaleYRemainingMs = dur > 0 ? dur : 0;
      }
      if (patch.squashRebound && typeof patch.squashRebound === 'object') {
        const sr = patch.squashRebound;
        const dur = typeof sr.durationMs === 'number' && sr.durationMs > 0 ? sr.durationMs : 300;
        this._squashRebound = {
          fromX: typeof sr.fromX === 'number' && Number.isFinite(sr.fromX) ? Math.min(1.8, Math.max(0.4, sr.fromX)) : 1.5,
          fromY: typeof sr.fromY === 'number' && Number.isFinite(sr.fromY) ? Math.min(1.8, Math.max(0.4, sr.fromY)) : 0.55,
          elapsedMs: 0,
          durationMs: dur,
        };
      }
      if (patch.verticalAnim && typeof patch.verticalAnim === 'object') {
        const va = patch.verticalAnim;
        const dur = typeof va.durationMs === 'number' && va.durationMs > 0 ? va.durationMs : 300;
        this._verticalAnim = {
          mode: va.mode || 'parabola',
          fromLiftPx: Number.isFinite(va.fromLiftPx) ? Math.max(0, va.fromLiftPx) : 0,
          toLiftPx: Number.isFinite(va.toLiftPx) ? Math.max(0, va.toLiftPx) : 0,
          peakLiftPx: Number.isFinite(va.peakLiftPx) ? Math.max(0, va.peakLiftPx) : 0,
          elapsedMs: 0,
          durationMs: dur,
        };
      } else if (patch.verticalAnim === null) {
        this._verticalAnim = null;
      }
      if (typeof patch.aura === 'string' && patch.aura.trim().length > 0) {
        this.applyTempAura(patch.aura, patch.auraDurationMs || patch.durationMs || 6000);
      }
      if ('filter' in patch) {
        if (typeof patch.filter === 'string' && patch.filter.trim().length > 0) {
          this._filter = patch.filter.trim();
          this._filterRemainingMs = patch.filterDurationMs || patch.durationMs || 6000;
        } else {
          this._filter = null;
          this._filterRemainingMs = 0;
        }
      }
      if (typeof patch.alpha === 'number' && Number.isFinite(patch.alpha)) {
        this._alpha = Math.min(1, Math.max(0.15, patch.alpha));
        this._alphaRemainingMs = patch.alphaDurationMs || patch.durationMs || 6000;
      }
      if (typeof patch.flipY === 'boolean') {
        this._flipY = patch.flipY;
        this._flipYRemainingMs = patch.flipY ? patch.flipYDurationMs || patch.durationMs || 6000 : 0;
      }
      if (typeof patch.speedMultiplier === 'number' && Number.isFinite(patch.speedMultiplier)) {
        this._speedMultiplier = Math.min(3.5, Math.max(0.25, patch.speedMultiplier));
        this._speedRemainingMs = patch.speedDurationMs || patch.durationMs || 6000;
      }
      if (typeof patch.frozen === 'boolean') {
        this._frozen = patch.frozen;
        this._frozenRemainingMs = patch.frozen ? patch.frozenDurationMs || patch.durationMs || 4000 : 0;
      }
      if (typeof patch.hidden === 'boolean') {
        this._hidden = patch.hidden;
        this._hiddenRemainingMs = patch.hidden ? patch.hiddenDurationMs || patch.durationMs || 1000 : 0;
      }
      if (typeof patch.groundShadowWarning === 'boolean') {
        this._groundShadowWarning = patch.groundShadowWarning;
        this._groundShadowWarningRemainingMs = patch.groundShadowWarning
          ? patch.groundShadowWarningDurationMs || patch.durationMs || 800
          : 0;
        this._groundShadowWarningElapsedMs = 0;
        this._groundShadowLockMode = Boolean(patch.groundShadowWarning && patch.groundShadowLockMode);
      }
      if (typeof patch.hoverLiftPx === 'number' && Number.isFinite(patch.hoverLiftPx)) {
        this._hoverLiftPx = Math.max(0, patch.hoverLiftPx);
        this._hoverLiftRemainingMs =
          this._hoverLiftPx > 0 ? patch.hoverLiftDurationMs || patch.durationMs || 6000 : 0;
      }
      if (typeof patch.shakeIntensity === 'number' && Number.isFinite(patch.shakeIntensity)) {
        this._shakeIntensity = Math.max(0, patch.shakeIntensity);
        this._shakeRemainingMs = this._shakeIntensity > 0 ? patch.shakeDurationMs || patch.durationMs || 500 : 0;
      }
      if (typeof patch.spinSpeedRadS === 'number' && Number.isFinite(patch.spinSpeedRadS)) {
        this._spinSpeedRadS = patch.spinSpeedRadS;
        this._spinRemainingMs = patch.spinDurationMs || patch.durationMs || 1000;
        if (this._spinRemainingMs <= 0) {
          this._spinSpeedRadS = 0;
          this._spinRotationRad = 0;
        }
      }
      if (typeof patch.repelMouse === 'boolean') {
        this._repelMouse = patch.repelMouse;
        this._repelMouseRemainingMs = patch.repelMouse
          ? patch.repelMouseDurationMs || patch.durationMs || 6000
          : 0;
      }
      if ('trailPreset' in patch) {
        if (typeof patch.trailPreset === 'string' && patch.trailPreset.trim().length > 0) {
          this._trailPreset = patch.trailPreset.trim();
          this._trailRemainingMs = patch.trailDurationMs || patch.durationMs || 6000;
        } else {
          this._trailPreset = null;
          this._trailRemainingMs = 0;
        }
      }
      if (typeof patch.hopCount === 'number' && patch.hopCount > 0) {
        this._hopCount = Math.max(1, Math.round(patch.hopCount));
        this._hopHeightPx =
          typeof patch.hopHeightPx === 'number' && patch.hopHeightPx > 0 ? patch.hopHeightPx : 20;
        this._hopDurationMs =
          typeof patch.hopDurationMs === 'number' && patch.hopDurationMs > 0 ? patch.hopDurationMs : 1200;
        this._hopElapsedMs = 0;
      }
    }

    update(dtMs) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      const dtSec = dtMs / 1000;

      if (this._scaleRemainingMs > 0) {
        this._scaleRemainingMs -= dtMs;
        if (this._scaleRemainingMs <= 0) {
          this._scaleRemainingMs = 0;
          this._scaleDurationMs = 0;
          this._scaleMultiplier = 1;
        }
      }
      if (this._scaleXRemainingMs > 0) {
        this._scaleXRemainingMs -= dtMs;
        if (this._scaleXRemainingMs <= 0) {
          this._scaleXRemainingMs = 0;
          this._scaleXMultiplier = 1;
        }
      }
      if (this._scaleYRemainingMs > 0) {
        this._scaleYRemainingMs -= dtMs;
        if (this._scaleYRemainingMs <= 0) {
          this._scaleYRemainingMs = 0;
          this._scaleYMultiplier = 1;
        }
      }
      if (this._squashRebound) {
        this._squashRebound.elapsedMs += dtMs;
        if (this._squashRebound.elapsedMs >= this._squashRebound.durationMs) {
          this._squashRebound = null;
        }
      }
      if (this._verticalAnim) {
        this._verticalAnim.elapsedMs += dtMs;
        if (this._verticalAnim.elapsedMs >= this._verticalAnim.durationMs) {
          this._verticalAnim = null;
        }
      }
      if (this._auraRemainingMs > 0) {
        this._auraRemainingMs -= dtMs;
        if (this._auraRemainingMs <= 0) {
          this._auraRemainingMs = 0;
          this._auraDurationMs = 0;
          this._aura = null;
        }
      }
      if (this._filterRemainingMs > 0) {
        this._filterRemainingMs -= dtMs;
        if (this._filterRemainingMs <= 0) {
          this._filterRemainingMs = 0;
          this._filter = null;
        }
      }
      if (this._alphaRemainingMs > 0) {
        this._alphaRemainingMs -= dtMs;
        if (this._alphaRemainingMs <= 0) {
          this._alphaRemainingMs = 0;
          this._alpha = 1;
        }
      }
      if (this._flipYRemainingMs > 0) {
        this._flipYRemainingMs -= dtMs;
        if (this._flipYRemainingMs <= 0) {
          this._flipYRemainingMs = 0;
          this._flipY = false;
        }
      }
      if (this._speedRemainingMs > 0) {
        this._speedRemainingMs -= dtMs;
        if (this._speedRemainingMs <= 0) {
          this._speedRemainingMs = 0;
          this._speedMultiplier = 1;
        }
      }
      if (this._frozenRemainingMs > 0) {
        this._frozenRemainingMs -= dtMs;
        if (this._frozenRemainingMs <= 0) {
          this._frozenRemainingMs = 0;
          this._frozen = false;
        }
      }
      if (this._hiddenRemainingMs > 0) {
        this._hiddenRemainingMs -= dtMs;
        if (this._hiddenRemainingMs <= 0) {
          this._hiddenRemainingMs = 0;
          this._hidden = false;
        }
      }
      if (this._groundShadowWarningRemainingMs > 0) {
        this._groundShadowWarningElapsedMs += dtMs;
        this._groundShadowWarningRemainingMs -= dtMs;
        if (this._groundShadowWarningRemainingMs <= 0) {
          this._groundShadowWarningRemainingMs = 0;
          this._groundShadowWarningElapsedMs = 0;
          this._groundShadowWarning = false;
          this._groundShadowLockMode = false;
        }
      }
      if (this._hoverLiftRemainingMs > 0) {
        this._hoverLiftRemainingMs -= dtMs;
        if (this._hoverLiftRemainingMs <= 0) {
          this._hoverLiftRemainingMs = 0;
          this._hoverLiftPx = 0;
        }
      }
      if (this._shakeRemainingMs > 0) {
        this._shakeRemainingMs -= dtMs;
        if (this._shakeRemainingMs <= 0) {
          this._shakeRemainingMs = 0;
          this._shakeIntensity = 0;
        }
      }
      if (this._spinRemainingMs > 0) {
        this._spinRotationRad = (this._spinRotationRad + this._spinSpeedRadS * dtSec) % (Math.PI * 2);
        this._spinRemainingMs -= dtMs;
        if (this._spinRemainingMs <= 0) {
          this._spinRemainingMs = 0;
          this._spinSpeedRadS = 0;
          this._spinRotationRad = 0;
        }
      }
      if (this._repelMouseRemainingMs > 0) {
        this._repelMouseRemainingMs -= dtMs;
        if (this._repelMouseRemainingMs <= 0) {
          this._repelMouseRemainingMs = 0;
          this._repelMouse = false;
        }
      }
      if (this._trailRemainingMs > 0) {
        this._trailRemainingMs -= dtMs;
        if (this._trailRemainingMs <= 0) {
          this._trailRemainingMs = 0;
          this._trailPreset = null;
        }
      }
      if (this._hopDurationMs > 0) {
        this._hopElapsedMs += dtMs;
        if (this._hopElapsedMs >= this._hopDurationMs) {
          this._hopElapsedMs = 0;
          this._hopDurationMs = 0;
          this._hopCount = 0;
          this._hopHeightPx = 0;
        }
      }
    }

    reset() {
      this._scaleMultiplier = 1;
      this._scaleRemainingMs = 0;
      this._scaleDurationMs = 0;
      this._scaleXMultiplier = 1;
      this._scaleXRemainingMs = 0;
      this._scaleYMultiplier = 1;
      this._scaleYRemainingMs = 0;
      this._squashRebound = null;
      this._verticalAnim = null;
      this._aura = null;
      this._auraRemainingMs = 0;
      this._auraDurationMs = 0;
      this._filter = null;
      this._filterRemainingMs = 0;
      this._alpha = 1;
      this._alphaRemainingMs = 0;
      this._flipY = false;
      this._flipYRemainingMs = 0;
      this._speedMultiplier = 1;
      this._speedRemainingMs = 0;
      this._frozen = false;
      this._frozenRemainingMs = 0;
      this._hidden = false;
      this._hiddenRemainingMs = 0;
      this._groundShadowWarning = false;
      this._groundShadowWarningRemainingMs = 0;
      this._groundShadowWarningElapsedMs = 0;
      this._groundShadowLockMode = false;
      this._hoverLiftPx = 0;
      this._hoverLiftRemainingMs = 0;
      this._shakeIntensity = 0;
      this._shakeRemainingMs = 0;
      this._spinSpeedRadS = 0;
      this._spinRotationRad = 0;
      this._spinRemainingMs = 0;
      this._repelMouse = false;
      this._repelMouseRemainingMs = 0;
      this._trailPreset = null;
      this._trailRemainingMs = 0;
      this._hopCount = 0;
      this._hopHeightPx = 0;
      this._hopDurationMs = 0;
      this._hopElapsedMs = 0;
    }

    getState() {
      let hopLiftPx = 0;
      if (this._hopDurationMs > 0 && this._hopCount > 0) {
        const progress = Math.min(1, Math.max(0, this._hopElapsedMs / this._hopDurationMs));
        hopLiftPx = Math.abs(Math.sin(progress * Math.PI * this._hopCount)) * this._hopHeightPx;
      }

      let verticalLiftPx = 0;
      if (this._verticalAnim) {
        const va = this._verticalAnim;
        const t = Math.min(1, Math.max(0, va.elapsedMs / Math.max(1, va.durationMs)));
        if (va.mode === 'launch_up') {
          // 高初速度垂直冲天（ease-out 二次曲线）
          const eased = 1 - (1 - t) * (1 - t);
          verticalLiftPx = va.fromLiftPx + (va.toLiftPx - va.fromLiftPx) * eased;
        } else if (va.mode === 'slam_down') {
          // 重力加速砸地（ease-in 立方曲线）
          const eased = t * t * t;
          verticalLiftPx = va.fromLiftPx + (va.toLiftPx - va.fromLiftPx) * eased;
        } else {
          // 抛物线高跃（0 -> peakLiftPx -> 0）
          verticalLiftPx = 4 * t * (1 - t) * va.peakLiftPx;
        }
      }

      let effectiveScaleX = this._scaleXMultiplier;
      let effectiveScaleY = this._scaleYMultiplier;
      if (this._squashRebound) {
        const sr = this._squashRebound;
        const t = Math.min(1, Math.max(0, sr.elapsedMs / Math.max(1, sr.durationMs)));
        // 阻尼弹性回弹：触地拍扁后在 300ms 内带轻微过冲弹回 1.0
        const decay = Math.exp(-4.6 * t) * Math.cos(t * Math.PI * 1.5);
        effectiveScaleX *= 1 + (sr.fromX - 1) * decay;
        effectiveScaleY *= 1 + (sr.fromY - 1) * decay;
      }

      let groundShadowPulseScale = 1;
      if (this._groundShadowWarning) {
        const el = this._groundShadowWarningElapsedMs || 0;
        if (this._groundShadowLockMode) {
          // 悬停锁敌：先由小变大（0..160ms），再做收缩紧绷脉冲营造妈腿压迫感
          if (el < 160) {
            groundShadowPulseScale = 0.72 + (el / 160) * 0.56;
          } else {
            groundShadowPulseScale = 1.16 + 0.14 * Math.sin(((el - 160) / 140) * Math.PI);
          }
        } else {
          groundShadowPulseScale = 0.72 + 0.28 * Math.min(1, el / 280);
        }
      }

      return {
        scaleMultiplier: this._scaleMultiplier,
        scaleRemainingMs: this._scaleRemainingMs,
        scaleDurationMs: this._scaleDurationMs,
        scaleXMultiplier: effectiveScaleX,
        scaleYMultiplier: effectiveScaleY,
        aura: this._aura,
        auraRemainingMs: this._auraRemainingMs,
        auraDurationMs: this._auraDurationMs,
        filter: this._filter,
        filterRemainingMs: this._filterRemainingMs,
        alpha: this._alpha,
        alphaRemainingMs: this._alphaRemainingMs,
        flipY: this._flipY,
        flipYRemainingMs: this._flipYRemainingMs,
        speedMultiplier: this._speedMultiplier,
        speedRemainingMs: this._speedRemainingMs,
        frozen: this._frozen,
        frozenRemainingMs: this._frozenRemainingMs,
        hidden: this._hidden,
        hiddenRemainingMs: this._hiddenRemainingMs,
        groundShadowWarning: this._groundShadowWarning,
        groundShadowPulseScale,
        hoverLiftPx: this._hoverLiftPx + hopLiftPx + verticalLiftPx,
        shakeIntensity: this._shakeIntensity,
        spinRotationRad: this._spinRotationRad,
        repelMouse: this._repelMouse,
        trailPreset: this._trailPreset,
      };
    }
  }

  return {
    UPRIGHT_CARD_IDS,
    REVERSE_CARD_IDS,
    ALL_TAROT_CARD_IDS,
    CARDS_WITH_EXPLICIT_AURA,
    ALLOWED_CARD_AURAS,
    JUSTICE_DROP_STAGGER_MS,
    TOWER_BOMB_STAGGER_MS,
    TOWER_REV_ROCKFALL_DELAYS_MS,
    TOWER_REV_LOOT_DELAYS_MS,
    STARS_REV_SURPRISE_DELAYS_MS,
    CARD_DISPLAY_NAMES,
    CARD_EFFECT_TABLE,
    CARD_HANDLERS,
    pickSpreadWorkAreaPoints,
    pickOppositeHalfSafePoint,
    getCardEffect,
    getCardDisplayName,
    isCardAuraExplicitlyAllowed,
    executeCardEffect,
    PetTempEffectController,
  };
});
