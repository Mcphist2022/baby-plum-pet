/**
 * 糖梅宝宝桌宠 · 50 种药丸 1 对 1 专属效果引擎、大药丸（Horse Pill）强化与临时视觉/运动控制器（v1.0.2 Batch 6B）
 *
 * 单一职责：
 *   1. 严格对照 docs/PILL_EFFECTS_DESIGN_V102.md 实现全部 50 种药丸（id 0..49，正/负/中性）1 对 1 专属处理器与大药丸强化参数：
 *      - 声明式表驱动 PILL_EFFECT_TABLE[0..49] + 50 个独立处理器 PILL_HANDLERS[0..49]，严禁合并占位；
 *      - 彻底清理旧占位光环/通用敷衍表现，仅在设计文档明确要求光环/雾气/火花/护盾/彩虹的药丸上使用 ALLOWED_PILL_AURAS；
 *      - 全面复用 Batch 6A 伴随物池（fly_orbital / attack_fly / blue_spider / poop / bomb_to_key）、
 *        Batch 5A 桌面特殊掉落池（heart_red / heart_soul / key）与 7 个药丸细分原版音效
 *        （pill_derp 双变体、pill_teleport 双变体、pill_battery_charge、pill_powerup_spewer、pill_powerup_spewer_amp）；
 *      - 全部由药丸衍生的动作、掉落、箱子、伴随物、泪弹与炸弹强制携带 fromPill: true 严防套娃；
 *   2. 金药丸（colorId = 14）：点击即吞服并连发 3–5 个不重复随机效果（间隔 850ms），同时保留 evaluateGoldPillSwallow 纯函数契约；
 *   3. 大药丸（colorId = 15）：数值奖励 2×、时长/缩放/移速/数量强化、音效切为 amplified / fart_mega / pill_powerup_spewer_amp；
 *   4. PillTempEffectController 统一托管所有临时缩放、移速、时间流速、滤镜、马赛克像素化、倒立/镜像、气场、头顶贴纸、
 *      定身、摇晃、颤抖、悬空、尾迹、磁吸、晕眩画圈、受惊弹开与重踏，支持到期 100% 自动复原及 reset() 原子清场。
 *
 * 禁止：
 *   - 禁止操作 Electron / DOM / Canvas / fs；禁止写入持久化存档。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.pillEffects = api;
    root.BabyPlum.PillTempEffectController = api.PillTempEffectController;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PILL_EFFECT_MIN_ID = 0;
  const PILL_EFFECT_MAX_ID = 49;
  const TOTAL_PILL_EFFECT_COUNT = 50;
  const REGULAR_PILL_COLOR_COUNT = 13;
  const GOLD_PILL_COLOR_ID = 14;
  const HORSE_PILL_COLOR_ID = 15;
  const TOTAL_PILL_COLOR_COUNT = 15;

  const GOLD_PILL_WEIGHT = 0.05;
  const HORSE_PILL_WEIGHT = 0.08;
  const GOLD_PILL_BURST_MIN_COUNT = 3;
  const GOLD_PILL_BURST_MAX_COUNT = 5;
  const GOLD_PILL_BURST_INTERVAL_MS = 850;
  const GOLD_PILL_SURVIVE_RATE = 0.8;
  const GOLD_PILL_MAX_USES = 10;

  const ALL_PILL_EFFECT_IDS = Object.freeze(Array.from({ length: TOTAL_PILL_EFFECT_COUNT }, (_, i) => i));

  /**
   * 严格光环/雾气/护盾/火花白名单（仅设计文档明确要求者允许设置 aura，杜绝 Batch 4 遗留通用占位圆环）。
   */
  const ALLOWED_PILL_AURAS = Object.freeze([
    'toxic_gas',        // #0  毒气：浓绿毒雾扩散
    'metallic_blue',    // #2  钢铁双蛋：金属蓝冷光
    'heal_warm_ring',   // #5  生命全满：暖红+金光治愈环
    'warm_red_ring',    // #7  生命上升：暖红光环
    'electric_sparks',  // #20 48小时能量！：黄色电流火花
    'pheromone_mist',   // #24 费洛蒙：粉红爱心雾气
    'percs_shield',     // #28 止痛药！：浅蓝半透明护盾光圈
    'power_pill_flash', // #36 大力丸！：蓝白高亮吃豆人无敌闪烁
    'rainbow_sunshine', // #45 漫步阳光！：七彩彩虹跑马灯
  ]);
  const ALLOWED_PILL_AURA_SET = new Set(ALLOWED_PILL_AURAS);

  const PILLS_WITH_EXPLICIT_AURA = Object.freeze([0, 2, 5, 7, 20, 24, 28, 36, 45]);
  const EXPLICIT_AURA_PILL_SET = new Set(PILLS_WITH_EXPLICIT_AURA);

  const PILL_NEW_SFX_SLOTS = Object.freeze([
    'pill_derp',
    'pill_derp_0',
    'pill_derp_1',
    'pill_teleport',
    'pill_teleport_1',
    'pill_teleport_2',
    'pill_battery_charge',
    'pill_powerup_spewer',
    'pill_powerup_spewer_amp',
  ]);

  // #49 实验性药丸组合池（严格排除 #46 反刍与 #49 自身，杜绝套娃递归）
  const EXPERIMENTAL_POSITIVE_POOL = Object.freeze([0, 2, 5, 7, 10, 12, 14, 16, 18, 20, 23, 26, 28, 32, 34, 36, 38, 45, 48]);
  const EXPERIMENTAL_NEGATIVE_POOL = Object.freeze([1, 6, 11, 13, 15, 17, 22, 25, 27, 29, 31, 33, 37, 39, 40, 41, 42, 47]);

  function clamp01(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0.5;
    return Math.min(0.999999, Math.max(0, n));
  }

  function safeRng(ctx) {
    const fn = ctx && typeof ctx.rng === 'function' ? ctx.rng : Math.random;
    return clamp01(fn());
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

  function scheduleStep(ctx, delayMs, fn) {
    if (ctx && typeof ctx.schedule === 'function') {
      return ctx.schedule(delayMs, fn);
    }
    return null;
  }

  function isPillAuraExplicitlyAllowed(effectId, auraName) {
    const id = Number(effectId);
    if (!EXPLICIT_AURA_PILL_SET.has(id)) return false;
    return typeof auraName === 'string' && ALLOWED_PILL_AURA_SET.has(auraName);
  }

  function defEffect({
    id,
    key,
    name_en,
    name_zh,
    polarity,
    sfx,
    horseSfx,
    secondarySfx = null,
    horseSecondarySfx = null,
    skipGulpSfx = false,
    feedbackText,
    reward = null,
    action = null,
    aura = null,
    auraDurationMs = 0,
    particlePreset = 'stars',
  }) {
    const validAura = aura && isPillAuraExplicitlyAllowed(id, aura) ? aura : null;
    const validAuraDurationMs = validAura && Number.isFinite(auraDurationMs) && auraDurationMs > 0 ? auraDurationMs : 0;
    const frozenAction = action ? Object.freeze(Object.assign({}, action, { fromPill: true })) : null;
    const frozenReward = reward ? Object.freeze(Object.assign({}, reward)) : null;
    return Object.freeze({
      id,
      handlerId: `pill_${id}_${key}`,
      key,
      name_en,
      name_zh,
      polarity,
      sfx,
      horseSfx,
      secondarySfx,
      horseSecondarySfx,
      skipGulpSfx: Boolean(skipGulpSfx),
      feedbackText,
      reward: frozenReward,
      action: frozenAction,
      aura: validAura,
      auraDurationMs: validAuraDurationMs,
      particlePreset,
      fromPill: true,
    });
  }

  /**
   * 全部 50 种药丸声明式元数据表（id 0..49，极性/音效/演出严格对照 docs/PILL_EFFECTS_DESIGN_V102.md）。
   */
  const PILL_EFFECT_TABLE = Object.freeze({
    0: defEffect({
      id: 0,
      key: 'bad_gas',
      name_en: 'Bad Gas',
      name_zh: '剧毒臭屁',
      polarity: 'neutral',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      feedbackText: '原地炸开浓绿毒雾扩散！',
      reward: { vitality: 8 },
      action: { type: 'toxic_gas_burst', durationMs: 4200 },
      aura: 'toxic_gas',
      auraDurationMs: 4200,
      particlePreset: 'green_gas',
    }),
    1: defEffect({
      id: 1,
      key: 'bad_trip',
      name_en: 'Bad Trip',
      name_zh: '过激幻觉',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '痛哭哆嗦飙血泊！心情极低时触发反转彩蛋',
      action: { type: 'bad_trip_scare', expressionId: 'hurt_cry', durationMs: 2600 },
      particlePreset: 'shadow_burst',
    }),
    2: defEffect({
      id: 2,
      key: 'balls_of_steel',
      name_en: 'Balls of Steel',
      name_zh: '钢铁双蛋',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '金属蓝冷光 + 掉出 2 颗原版魂心！',
      reward: { vitality: 20 },
      action: { type: 'spawn_soul_hearts', count: 2, durationMs: 4500 },
      aura: 'metallic_blue',
      auraDurationMs: 4500,
      particlePreset: 'stars',
    }),
    3: defEffect({
      id: 3,
      key: 'bombs_are_key',
      name_en: 'Bombs are Key',
      name_zh: '炸弹变钥匙',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '原版炸弹虚晃化烟，变成 1 把地面钥匙！',
      action: { type: 'bomb_morph_to_key', count: 1, durationMs: 900 },
      particlePreset: 'stars',
    }),
    4: defEffect({
      id: 4,
      key: 'explosive_diarrhea',
      name_en: 'Explosive Diarrhea',
      name_zh: '爆炸性腹泻',
      polarity: 'neutral',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      secondarySfx: 'thumbs_down',
      horseSecondarySfx: 'thumbs_down_amplified',
      feedbackText: '慌张逃窜！3 秒内每隔 1 秒拉出红笑脸炸弹！',
      action: { type: 'explosive_diarrhea_trail', count: 3, intervalMs: 1000, durationMs: 3200 },
      particlePreset: 'scatter',
    }),
    5: defEffect({
      id: 5,
      key: 'full_health',
      name_en: 'Full Health',
      name_zh: '体力回满',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '暖红+金光治愈环！饱食度与心情拉满开心蹦跶',
      reward: { vitality: 100, fullness: 100, mood: 100 },
      action: { type: 'full_health_cheer', durationMs: 4500 },
      aura: 'heal_warm_ring',
      auraDurationMs: 4500,
      particlePreset: 'hearts',
    }),
    6: defEffect({
      id: 6,
      key: 'health_down',
      name_en: 'Health Down',
      name_zh: '体力下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '痛哭委屈 + 轻度受击灰暗 4 秒（无永久扣减）',
      action: { type: 'filter_temp', filter: 'gloomy_gray', expressionId: 'hurt_cry', durationMs: 4000 },
      particlePreset: 'scatter',
    }),
    7: defEffect({
      id: 7,
      key: 'health_up',
      name_en: 'Health Up',
      name_zh: '体力上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '暖红光环 + 桌面掉出 1 颗原版红心！',
      reward: { vitality: 15, fullness: 10 },
      action: { type: 'spawn_red_hearts', count: 1, durationMs: 4000 },
      aura: 'warm_red_ring',
      auraDurationMs: 4000,
      particlePreset: 'hearts',
    }),
    8: defEffect({
      id: 8,
      key: 'i_found_pills',
      name_en: 'I Found Pills',
      name_zh: '我找到枚怪药',
      polarity: 'neutral',
      sfx: 'pill_derp',
      horseSfx: 'pill_derp',
      skipGulpSfx: true,
      feedbackText: '定格滑稽呆滞鬼脸 8 秒，零数值变动',
      action: { type: 'derp_face', durationMs: 8000 },
      particlePreset: 'confetti',
    }),
    9: defEffect({
      id: 9,
      key: 'puberty',
      name_en: 'Puberty',
      name_zh: '青春期',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '头顶冒像素呆毛 8 秒！吃满 3 次长大了吐硬币',
      action: { type: 'puberty_ahoge', durationMs: 8000 },
      particlePreset: 'stars',
    }),
    10: defEffect({
      id: 10,
      key: 'pretty_fly',
      name_en: 'Pretty Fly',
      name_zh: '漂亮苍蝇',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '生成原版黑苍蝇绕糖梅公转 12 秒（最多叠 3 只）',
      action: { type: 'spawn_companion', companionKind: 'fly_orbital', count: 1, durationMs: 12000 },
      particlePreset: 'stars',
    }),
    11: defEffect({
      id: 11,
      key: 'range_down',
      name_en: 'Range Down',
      name_zh: '射程下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '费力吐出 3 颗飞出半寸就垂直坠地的短程红泪弹',
      action: { type: 'fire_tears', pattern: 'pill_range_down', count: 3, durationMs: 1200 },
      particlePreset: 'scatter',
    }),
    12: defEffect({
      id: 12,
      key: 'range_up',
      name_en: 'Range Up',
      name_zh: '射程上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '朝鼠标连射 5 颗超远贯穿屏幕的长程红泪弹！',
      action: { type: 'fire_tears', pattern: 'pill_range_up', count: 5, durationMs: 1200 },
      particlePreset: 'stars',
    }),
    13: defEffect({
      id: 13,
      key: 'speed_down',
      name_en: 'Speed Down',
      name_zh: '移速下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '沉重蓝灰滤镜 + 移速降至 0.45× 持续 8 秒',
      action: { type: 'speed_temp', speedMultiplier: 0.45, filter: 'heavy_blue_gray', durationMs: 8000 },
      particlePreset: 'scatter',
    }),
    14: defEffect({
      id: 14,
      key: 'speed_up',
      name_en: 'Speed Up',
      name_zh: '移速上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '疾风残影 + 移速飙升至 1.8× 持续 8 秒！',
      action: { type: 'speed_temp', speedMultiplier: 1.8, trailPreset: 'wind_afterimage', durationMs: 8000 },
      particlePreset: 'stars',
    }),
    15: defEffect({
      id: 15,
      key: 'tears_down',
      name_en: 'Tears Down',
      name_zh: '射速下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '憋足劲慢悠悠挤出 1 颗超大号笨重泪弹',
      action: { type: 'fire_tears', pattern: 'pill_tears_down_heavy', count: 1, durationMs: 1400 },
      particlePreset: 'scatter',
    }),
    16: defEffect({
      id: 16,
      key: 'tears_up',
      name_en: 'Tears Up',
      name_zh: '射速上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '高频连发朝鼠标狂喷 2 秒红泪弹雨！',
      action: { type: 'fire_tears', pattern: 'pill_tears_up_rain', durationMs: 2000 },
      particlePreset: 'stars',
    }),
    17: defEffect({
      id: 17,
      key: 'luck_down',
      name_en: 'Luck Down',
      name_zh: '运气下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '头顶飘小灰乌云，当日幸运微降（不低于 0）',
      action: { type: 'luck_down_cloud', delta: -1, durationMs: 6000 },
      particlePreset: 'shadow_burst',
    }),
    18: defEffect({
      id: 18,
      key: 'luck_up',
      name_en: 'Luck Up',
      name_zh: '运气上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '金色星光闪耀！当日幸运 +1',
      reward: { dailyLuck: 1 },
      action: { type: 'luck_up_stars', durationMs: 3000 },
      particlePreset: 'star_shower',
    }),
    19: defEffect({
      id: 19,
      key: 'telepills',
      name_en: 'Telepills',
      name_zh: '传送胶囊',
      polarity: 'neutral',
      sfx: 'pill_teleport',
      horseSfx: 'pill_teleport',
      feedbackText: '白光闪现到屏幕随机落点，落地懵圈 1 秒！',
      action: { type: 'teleport_random', stunMs: 1000, durationMs: 1200 },
      particlePreset: 'stars',
    }),
    20: defEffect({
      id: 20,
      key: 'energy_48h',
      name_en: '48 Hour Energy!',
      name_zh: '48小时能量！',
      polarity: 'positive',
      sfx: 'pill_battery_charge',
      horseSfx: 'pill_battery_charge',
      secondarySfx: 'thumbs_up',
      horseSecondarySfx: 'thumbs_up_amplified',
      feedbackText: '周身爆黄色电流火花 5 秒，触发开心招式！',
      reward: { vitality: 20, xp: 10 },
      action: { type: 'battery_energy', skill: 'spin', durationMs: 5000 },
      aura: 'electric_sparks',
      auraDurationMs: 5000,
      particlePreset: 'stars',
    }),
    21: defEffect({
      id: 21,
      key: 'hematemesis',
      name_en: 'Hematemesis',
      name_zh: '呕血',
      polarity: 'neutral',
      sfx: 'pill_vomit',
      horseSfx: 'pill_vomit',
      horseSecondarySfx: 'thumbs_up_amplified',
      feedbackText: '喷出一滩血泊 + 掉出 1–2 颗原版红心！',
      action: { type: 'hematemesis_hearts', minHearts: 1, maxHearts: 2, durationMs: 3000 },
      particlePreset: 'hearts',
    }),
    22: defEffect({
      id: 22,
      key: 'paralysis',
      name_en: 'Paralysis',
      name_zh: '麻痹',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '原地石化定身 3.5 秒（轻微僵硬抽搐）',
      action: { type: 'freeze_temp', filter: 'stone', shakeIntensity: 1.5, durationMs: 3500 },
      particlePreset: 'scatter',
    }),
    23: defEffect({
      id: 23,
      key: 'i_can_see_forever',
      name_en: 'I can see forever!',
      name_zh: '洞悉万物！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '双眼放光发金色声呐波纹，挖出 1–2 枚隐藏硬币！',
      reward: { coins: 2, xp: 10 },
      action: { type: 'sonar_dig_coins', minCoins: 1, maxCoins: 2, durationMs: 3000 },
      particlePreset: 'star_shower',
    }),
    24: defEffect({
      id: 24,
      key: 'pheromones',
      name_en: 'Pheromones',
      name_zh: '信息素',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'fart_mega',
      horseSecondarySfx: 'thumbs_up_amplified',
      feedbackText: '散发粉红爱心雾气 6 秒，鼠标靠近主动粘人贴贴',
      reward: { mood: 15 },
      action: { type: 'pheromone_attract', durationMs: 6000 },
      aura: 'pheromone_mist',
      auraDurationMs: 6000,
      particlePreset: 'hearts',
    }),
    25: defEffect({
      id: 25,
      key: 'amnesia',
      name_en: 'Amnesia',
      name_zh: '失忆',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '头顶冒 ??? 气泡 6 秒，原地晕头转向画圈',
      action: { type: 'amnesia_dizzy', durationMs: 6000 },
      particlePreset: 'scatter',
    }),
    26: defEffect({
      id: 26,
      key: 'lemon_party',
      name_en: 'Lemon Party',
      name_zh: '柠檬派对',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '脸红并在脚下摊开大片亮黄色像素水渍（8 秒蒸发）',
      action: { type: 'lemon_puddle', durationMs: 8000 },
      particlePreset: 'confetti',
    }),
    27: defEffect({
      id: 27,
      key: 'ru_a_wizard',
      name_en: 'R U A Wizard?',
      name_zh: '你是巫师吗？',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '斗鸡眼晕眩 6 秒，自动 ±45° 交叉乱射红泪弹！',
      action: { type: 'wobble_temp', pattern: 'pill_wizard_cross', durationMs: 6000 },
      particlePreset: 'scatter',
    }),
    28: defEffect({
      id: 28,
      key: 'percs',
      name_en: 'Percs!',
      name_zh: '止痛药！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '浅蓝半透明护盾光圈 8 秒，淡定放松表情',
      reward: { vitality: 15 },
      action: { type: 'percs_shield', expressionId: 'sleepy_chill', durationMs: 8000 },
      aura: 'percs_shield',
      auraDurationMs: 8000,
      particlePreset: 'stars',
    }),
    29: defEffect({
      id: 29,
      key: 'addicted',
      name_en: 'Addicted!',
      name_zh: '成瘾！',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '微红焦虑滤镜 + 高频打颤 6 秒，点到吓一跳弹开',
      action: { type: 'addicted_jitters', filter: 'anxious_red', shakeIntensity: 3.2, durationMs: 6000 },
      particlePreset: 'shadow_burst',
    }),
    30: defEffect({
      id: 30,
      key: 'relax',
      name_en: 'Re-Lax',
      name_zh: '放松',
      polarity: 'neutral',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      secondarySfx: 'thumbs_down',
      horseSecondarySfx: 'thumbs_down_amplified',
      feedbackText: '6 秒内边移动边在身后拉出原版棕色便便！',
      action: { type: 'relax_poop_trail', count: 4, intervalMs: 1200, durationMs: 6000 },
      particlePreset: 'scatter',
    }),
    31: defEffect({
      id: 31,
      key: 'question_marks',
      name_en: '???',
      name_zh: '???',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      secondarySfx: 'pill_teleport',
      horseSecondarySfx: 'pill_teleport',
      feedbackText: '6 秒内每隔 2 秒触发短距垂直光柱闪现（共 3 次）',
      action: { type: 'cursed_short_teleports', count: 3, intervalMs: 2000, durationMs: 6000 },
      particlePreset: 'scatter',
    }),
    32: defEffect({
      id: 32,
      key: 'one_makes_you_larger',
      name_en: 'One makes you larger',
      name_zh: '变大胶囊',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '体型膨胀至 1.45× 持续 10 秒，自带重踏感！',
      action: { type: 'scale_temp', scaleMultiplier: 1.45, heavyStomp: true, durationMs: 10000 },
      particlePreset: 'stars',
    }),
    33: defEffect({
      id: 33,
      key: 'one_makes_you_small',
      name_en: 'One makes you small',
      name_zh: '变小胶囊',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '体型缩成 0.5× 迷你宝宝持续 10 秒，高频小碎步！',
      action: { type: 'scale_temp', scaleMultiplier: 0.5, speedMultiplier: 1.45, durationMs: 10000 },
      particlePreset: 'confetti',
    }),
    34: defEffect({
      id: 34,
      key: 'infested_excl',
      name_en: 'Infested!',
      name_zh: '大量滋生！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '脚下生成 1–2 坨原版便便，随后爆出追随鼠标的蓝蜘蛛群！',
      action: { type: 'infested_poop_spiders', poopMin: 1, poopMax: 2, spiderCount: 3, durationMs: 6000 },
      particlePreset: 'stars',
    }),
    35: defEffect({
      id: 35,
      key: 'infested_quest',
      name_en: 'Infested?',
      name_zh: '大量滋生？',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '吓得原地蹦起，抖出 3 只原版蓝蜘蛛围着自己打转 5 秒！',
      action: { type: 'spawn_companion', companionKind: 'blue_spider', behavior: 'follow_cursor', count: 3, durationMs: 5000 },
      particlePreset: 'stars',
    }),
    36: defEffect({
      id: 36,
      key: 'power_pill',
      name_en: 'Power Pill!',
      name_zh: '大力丸！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '蓝白吃豆人无敌闪烁 + 5 秒满屏高速台球冲刺！',
      reward: { xp: 10 },
      action: { type: 'power_pill_dash', skill: 'bounce', speedMultiplier: 1.8, durationMs: 5000 },
      aura: 'power_pill_flash',
      auraDurationMs: 5000,
      particlePreset: 'star_shower',
    }),
    37: defEffect({
      id: 37,
      key: 'retro_vision',
      name_en: 'Retro Vision',
      name_zh: '复古视野',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '分 3 波间歇触发低分辨率马赛克像素化滤镜！',
      action: { type: 'filter_temp', filter: 'retro_pixel', waves: 3, waveDurationMs: 1500, gapMs: 900, durationMs: 6300 },
      particlePreset: 'scatter',
    }),
    38: defEffect({
      id: 38,
      key: 'friends_till_the_end',
      name_en: 'Friends Till The End!',
      name_zh: '好朋友一辈子！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '召唤 3 只原版蓝苍蝇绕糖梅欢快飞舞 8 秒！',
      action: { type: 'spawn_companion', companionKind: 'attack_fly', count: 3, durationMs: 8000 },
      particlePreset: 'stars',
    }),
    39: defEffect({
      id: 39,
      key: 'xlax',
      name_en: 'X-Lax',
      name_zh: '泻药',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '脚下冒出褐色打滑渍，糖梅惯性向前打滑刹车！',
      action: { type: 'xlax_slip_slide', durationMs: 6500 },
      particlePreset: 'scatter',
    }),
    40: defEffect({
      id: 40,
      key: 'somethings_wrong',
      name_en: "Something's wrong...",
      name_zh: '哪里不对…',
      polarity: 'neutral',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '脚下渗出黑色粘稠焦油滩并冒黑泡，踩上移速变慢',
      action: { type: 'black_tar_puddle', speedMultiplier: 0.45, durationMs: 8000 },
      particlePreset: 'shadow_burst',
    }),
    41: defEffect({
      id: 41,
      key: 'im_drowsy',
      name_en: "I'm Drowsy...",
      name_zh: '好困…',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '8 秒子弹时间（动作/移动/泪弹 0.5× 慢动作 + Zzz）',
      action: { type: 'speed_temp', speedMultiplier: 0.5, timeScale: 0.5, durationMs: 8000 },
      particlePreset: 'stars',
    }),
    42: defEffect({
      id: 42,
      key: 'im_excited',
      name_en: "I'm Excited!!!",
      name_zh: '好兴奋！！！',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '8 秒鬼畜加速（动作/移动/弹跳 1.8× 狂飙抖动）',
      action: { type: 'speed_temp', speedMultiplier: 1.8, timeScale: 1.8, shakeIntensity: 2.2, durationMs: 8000 },
      particlePreset: 'confetti',
    }),
    43: defEffect({
      id: 43,
      key: 'gulp',
      name_en: 'Gulp!',
      name_zh: '咕噜！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '将桌面闲置硬币一口吸干入账，满意打嗝！',
      reward: { fullness: 10 },
      action: { type: 'gulp_coins', expressionId: 'happy_giggle', durationMs: 2200 },
      particlePreset: 'stars',
    }),
    44: defEffect({
      id: 44,
      key: 'horf',
      name_en: 'Horf!',
      name_zh: '呕！',
      polarity: 'neutral',
      sfx: 'pill_vomit',
      horseSfx: 'pill_vomit',
      horseSecondarySfx: 'fart_mega',
      feedbackText: '朝鼠标吐出绿色抛物线吐根炸弹，落地炸绿烟！',
      action: { type: 'fire_tears', pattern: 'pill_horf_ipecac', count: 1, durationMs: 1800 },
      particlePreset: 'vomit_rainbow',
    }),
    45: defEffect({
      id: 45,
      key: 'walking_on_sunshine',
      name_en: "Feels like I'm walking on sunshine!",
      name_zh: '感觉像漫步在阳光下！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '七彩彩虹跑马灯闪烁 7 秒，半空欢快摇摆！',
      reward: { mood: 20, vitality: 10 },
      action: { type: 'sunshine_rainbow', hoverLiftPx: 18, durationMs: 7000 },
      aura: 'rainbow_sunshine',
      auraDurationMs: 7000,
      particlePreset: 'confetti',
    }),
    46: defEffect({
      id: 46,
      key: 'vurp',
      name_en: 'Vurp!',
      name_zh: '嗝！',
      polarity: 'positive',
      sfx: 'pill_vomit',
      horseSfx: 'pill_vomit',
      horseSecondarySfx: 'thumbs_up_amplified',
      feedbackText: '在桌面重新吐出 1 颗随机新药丸（排除 #46 防套娃）',
      action: { type: 'vurp_spawn_pill', count: 1, excludeEffectIds: [46], durationMs: 1400 },
      particlePreset: 'vomit_rainbow',
    }),
    47: defEffect({
      id: 47,
      key: 'shot_speed_down',
      name_en: 'Shot Speed Down',
      name_zh: '弹速下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '吹出一排慢悠悠漂浮滞空 4 秒的气泡状红泪弹',
      action: { type: 'fire_tears', pattern: 'pill_shot_speed_down_bubbles', count: 5, durationMs: 4000 },
      particlePreset: 'scatter',
    }),
    48: defEffect({
      id: 48,
      key: 'shot_speed_up',
      name_en: 'Shot Speed Up',
      name_zh: '弹速上升',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      secondarySfx: 'pill_powerup_spewer',
      horseSecondarySfx: 'pill_powerup_spewer_amp',
      feedbackText: '朝鼠标瞬间连射 4 发极速狙击红泪弹！',
      action: { type: 'fire_tears', pattern: 'pill_shot_speed_up_sniper', count: 4, durationMs: 1200 },
      particlePreset: 'stars',
    }),
    49: defEffect({
      id: 49,
      key: 'experimental_pill',
      name_en: 'Experimental Pill',
      name_zh: '实验性胶囊',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '随机叠加 1 个正面特效 + 1 个负面整活！',
      action: { type: 'experimental_combo', durationMs: 8000 },
      particlePreset: 'confetti',
    }),
  });

  function getPillEffect(effectId) {
    const id = Number(effectId);
    if (!Number.isSafeInteger(id) || id < PILL_EFFECT_MIN_ID || id > PILL_EFFECT_MAX_ID) {
      return null;
    }
    return PILL_EFFECT_TABLE[id] || null;
  }

  function getPillDisplayName(effectId) {
    const eff = getPillEffect(effectId);
    return eff ? eff.name_zh : '';
  }

  /**
   * 药丸外形抽取纯函数：
   *   - 金药丸（#14）：5%（r ∈ [0, 0.05)）
   *   - 大药丸（#15）：8%（r ∈ [0.05, 0.13)）
   *   - 常规 13 色（1..13）：均匀瓜分剩余 87%（r ∈ [0.13, 1)）
   * @param {() => number} [randomFn=Math.random]
   * @returns {{ colorId: number, isGold: boolean, isHorse: boolean, tier: 'gold'|'horse'|'regular' }}
   */
  function drawPillAppearance(randomFn = Math.random) {
    const rand = typeof randomFn === 'function' ? randomFn : Math.random;
    const r = clamp01(rand());
    if (r < GOLD_PILL_WEIGHT) {
      return { colorId: GOLD_PILL_COLOR_ID, isGold: true, isHorse: false, tier: 'gold' };
    }
    if (r < GOLD_PILL_WEIGHT + HORSE_PILL_WEIGHT) {
      return { colorId: HORSE_PILL_COLOR_ID, isGold: false, isHorse: true, tier: 'horse' };
    }
    const regularSpan = 1 - GOLD_PILL_WEIGHT - HORSE_PILL_WEIGHT;
    const norm = Math.min(0.999999, Math.max(0, (r - GOLD_PILL_WEIGHT - HORSE_PILL_WEIGHT) / regularSpan));
    const colorId = 1 + Math.min(REGULAR_PILL_COLOR_COUNT - 1, Math.floor(norm * REGULAR_PILL_COLOR_COUNT));
    return { colorId, isGold: false, isHorse: false, tier: 'regular' };
  }

  /**
   * 从 0..49 均匀随机抽取 1 个药丸效果 ID（支持 excludeIds 防套娃，例如 #46 Vurp! 排除 46）。
   * @param {() => number} [randomFn=Math.random]
   * @param {number[] | Set<number> | null} [excludeIds=null]
   * @returns {number}
   */
  function drawPillEffectId(randomFn = Math.random, excludeIds = null) {
    const rand = typeof randomFn === 'function' ? randomFn : Math.random;
    const r = clamp01(rand());
    if (!excludeIds) {
      return Math.min(PILL_EFFECT_MAX_ID, Math.floor(r * TOTAL_PILL_EFFECT_COUNT));
    }
    const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
    const candidates = [];
    for (let i = PILL_EFFECT_MIN_ID; i <= PILL_EFFECT_MAX_ID; i += 1) {
      if (!excluded.has(i)) candidates.push(i);
    }
    if (candidates.length === 0) {
      return Math.min(PILL_EFFECT_MAX_ID, Math.floor(r * TOTAL_PILL_EFFECT_COUNT));
    }
    return candidates[Math.min(candidates.length - 1, Math.floor(r * candidates.length))];
  }

  /**
   * 判定金药丸（#14）本次吞服是否留场（默认 80% 留场 / 20% 消失，硬上限 10 次）。
   */
  function evaluateGoldPillSwallow(options = {}) {
    const usesSoFar =
      typeof options.usesSoFar === 'number' && Number.isFinite(options.usesSoFar) && options.usesSoFar >= 0
        ? Math.floor(options.usesSoFar)
        : 0;
    const maxUses =
      typeof options.maxUses === 'number' && Number.isFinite(options.maxUses) && options.maxUses >= 1
        ? Math.floor(options.maxUses)
        : GOLD_PILL_MAX_USES;
    const surviveRate =
      typeof options.surviveRate === 'number' && Number.isFinite(options.surviveRate)
        ? Math.min(1, Math.max(0, options.surviveRate))
        : GOLD_PILL_SURVIVE_RATE;
    const rand = typeof options.random === 'function' ? options.random : Math.random;

    const usesAfter = usesSoFar + 1;
    if (usesAfter >= maxUses) {
      return {
        usesAfter,
        maxUses,
        remainingMax: 0,
        survives: false,
        consumed: true,
        capped: true,
        roll: 1,
      };
    }

    const roll = clamp01(rand());
    const survives = roll < surviveRate;
    return {
      usesAfter,
      maxUses,
      remainingMax: survives ? Math.max(0, maxUses - usesAfter) : 0,
      survives,
      consumed: !survives,
      capped: false,
      roll,
    };
  }

  /**
   * 对指定药丸效果施加「大药丸（Horse Pill, colorId = 15）」强化：
   *   - 数值类奖励 2×；
   *   - 视觉缩放、移速、时间流速、持续时长与气场强度强化（严格对齐设计文档大药丸数值：变大 1.75× / 变小 0.35× 等）；
   *   - 音效切为 amplified / fart_mega / pill_powerup_spewer_amp；
   *   - 全链路保留 fromPill: true。
   */
  function applyHorsePillEnhancement(baseEffect) {
    if (!baseEffect || typeof baseEffect !== 'object') return null;

    let enhancedReward = null;
    if (baseEffect.reward && typeof baseEffect.reward === 'object') {
      enhancedReward = {};
      const keys = Object.keys(baseEffect.reward);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        const v = Number(baseEffect.reward[k]);
        if (Number.isFinite(v) && v > 0) {
          enhancedReward[k] = Math.round(v * 2);
        }
      }
      enhancedReward = Object.freeze(enhancedReward);
    }

    let enhancedAction = null;
    if (baseEffect.action && typeof baseEffect.action === 'object') {
      const next = Object.assign({}, baseEffect.action, {
        fromPill: true,
        isHorse: true,
      });
      if (typeof next.durationMs === 'number' && Number.isFinite(next.durationMs) && next.durationMs > 0) {
        next.durationMs = Math.round(next.durationMs * 1.45);
      }
      if (next.type === 'scale_temp' && typeof next.scaleMultiplier === 'number') {
        if (baseEffect.id === 32) {
          next.scaleMultiplier = 1.75; // 设计文档：大药丸 1.75× 巨无霸
          next.durationMs = 14000;
        } else if (baseEffect.id === 33) {
          next.scaleMultiplier = 0.35; // 设计文档：大药丸 0.35× 迷你宝宝
          next.speedMultiplier = 1.75;
          next.durationMs = 14000;
        } else if (next.scaleMultiplier >= 1) {
          next.scaleMultiplier = Number(Math.min(1.9, 1 + (next.scaleMultiplier - 1) * 1.5).toFixed(3));
        } else {
          next.scaleMultiplier = Number(Math.max(0.35, 1 - (1 - next.scaleMultiplier) * 1.3).toFixed(3));
        }
      }
      if (next.type === 'speed_temp' && typeof next.speedMultiplier === 'number') {
        if (next.speedMultiplier >= 1) {
          next.speedMultiplier = Number(Math.min(2.2, 1 + (next.speedMultiplier - 1) * 1.4).toFixed(3));
        } else {
          next.speedMultiplier = Number(Math.max(0.32, 1 - (1 - next.speedMultiplier) * 1.25).toFixed(3));
        }
        if (typeof next.timeScale === 'number') {
          next.timeScale = next.timeScale >= 1 ? 2.15 : 0.35;
        }
      }
      if (typeof next.count === 'number' && Number.isFinite(next.count) && next.count >= 1) {
        next.count = Math.min(8, next.count + (next.count >= 3 ? 2 : 1));
      }
      enhancedAction = Object.freeze(next);
    }

    const enhancedAuraDurationMs =
      typeof baseEffect.auraDurationMs === 'number' && baseEffect.auraDurationMs > 0
        ? Math.round(baseEffect.auraDurationMs * 1.5)
        : 0;

    let enhancedSfx = baseEffect.horseSfx || null;
    if (!enhancedSfx) {
      if (baseEffect.sfx === 'fart') enhancedSfx = 'fart_mega';
      else if (baseEffect.sfx === 'thumbs_down' || baseEffect.polarity === 'negative') enhancedSfx = 'thumbs_down_amplified';
      else enhancedSfx = 'thumbs_up_amplified';
    }

    const enhancedSecondarySfx = baseEffect.horseSecondarySfx || baseEffect.secondarySfx || null;

    return Object.freeze({
      id: baseEffect.id,
      handlerId: baseEffect.handlerId,
      key: baseEffect.key,
      name_en: baseEffect.name_en,
      name_zh: baseEffect.name_zh,
      polarity: baseEffect.polarity,
      sfx: enhancedSfx,
      baseSfx: baseEffect.sfx,
      secondarySfx: enhancedSecondarySfx,
      skipGulpSfx: Boolean(baseEffect.skipGulpSfx),
      isHorse: true,
      rewardMultiplier: 2,
      auraIntensity: 1.6,
      visualScaleBoost: 1.25,
      reward: enhancedReward,
      action: enhancedAction,
      aura: baseEffect.aura,
      auraDurationMs: enhancedAuraDurationMs,
      particlePreset: baseEffect.particlePreset,
      feedbackText: `大药丸强化！${baseEffect.feedbackText}`,
      fromPill: true,
    });
  }

  /**
   * 生成金药丸（#14）或批量药丸连发（如 XIV-节制？）的不重复随机效果队列。
   */
  function buildGoldPillBurstQueue(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const rand = typeof opts.random === 'function' ? opts.random : Math.random;
    const colorId =
      Number.isSafeInteger(Number(opts.colorId)) && Number(opts.colorId) >= 1 && Number(opts.colorId) <= TOTAL_PILL_COLOR_COUNT
        ? Number(opts.colorId)
        : GOLD_PILL_COLOR_ID;
    const isGold = colorId === GOLD_PILL_COLOR_ID;
    const isHorse = colorId === HORSE_PILL_COLOR_ID;
    const minCount =
      Number.isSafeInteger(Number(opts.minCount)) && Number(opts.minCount) >= 1
        ? Math.min(TOTAL_PILL_EFFECT_COUNT, Number(opts.minCount))
        : GOLD_PILL_BURST_MIN_COUNT;
    const maxCount =
      Number.isSafeInteger(Number(opts.maxCount)) && Number(opts.maxCount) >= minCount
        ? Math.min(TOTAL_PILL_EFFECT_COUNT, Number(opts.maxCount))
        : Math.max(minCount, GOLD_PILL_BURST_MAX_COUNT);
    const intervalMs =
      typeof opts.intervalMs === 'number' && Number.isFinite(opts.intervalMs) && opts.intervalMs >= 0
        ? Math.round(opts.intervalMs)
        : GOLD_PILL_BURST_INTERVAL_MS;

    let chosenIds = [];
    if (Array.isArray(opts.effectIds) && opts.effectIds.length > 0) {
      const seen = new Set();
      for (let i = 0; i < opts.effectIds.length; i += 1) {
        const eid = Number(opts.effectIds[i]);
        if (!Number.isSafeInteger(eid) || eid < PILL_EFFECT_MIN_ID || eid > PILL_EFFECT_MAX_ID) continue;
        if (seen.has(eid)) continue;
        seen.add(eid);
        chosenIds.push(eid);
      }
    }

    if (chosenIds.length === 0) {
      let targetCount;
      if (Number.isSafeInteger(Number(opts.count)) && Number(opts.count) >= 1) {
        targetCount = Math.min(TOTAL_PILL_EFFECT_COUNT, Number(opts.count));
      } else {
        const span = maxCount - minCount + 1;
        targetCount = minCount + Math.min(span - 1, Math.floor(clamp01(rand()) * span));
      }

      const pool = ALL_PILL_EFFECT_IDS.slice();
      for (let i = 0; i < targetCount && pool.length > 0; i += 1) {
        const pickIdx = Math.min(pool.length - 1, Math.floor(clamp01(rand()) * pool.length));
        chosenIds.push(pool[pickIdx]);
        pool.splice(pickIdx, 1);
      }
    }

    const totalSteps = chosenIds.length;
    const queue = chosenIds.map((effectId, idx) => {
      const baseEffect = getPillEffect(effectId);
      const finalEffect = isHorse ? applyHorsePillEnhancement(baseEffect) : baseEffect;
      const stepNumber = idx + 1;
      return Object.freeze({
        ok: true,
        stepIndex: idx,
        stepNumber,
        totalSteps,
        progressLabel: `(${stepNumber}/${totalSteps})`,
        delayMs: idx * intervalMs,
        colorId,
        effectId,
        handlerId: finalEffect.handlerId,
        collectColorId: colorId,
        collectEffectId: effectId,
        isGold,
        isHorse,
        fromPill: true,
        polarity: finalEffect.polarity,
        name_en: finalEffect.name_en,
        name_zh: finalEffect.name_zh,
        sfx: finalEffect.sfx,
        secondarySfx: finalEffect.secondarySfx || null,
        skipGulpSfx: Boolean(finalEffect.skipGulpSfx),
        reward: finalEffect.reward,
        action: finalEffect.action,
        aura: finalEffect.aura,
        auraDurationMs: finalEffect.auraDurationMs,
        auraIntensity: isHorse ? finalEffect.auraIntensity : 1.0,
        visualScaleBoost: isHorse ? finalEffect.visualScaleBoost : 1.0,
        particlePreset: finalEffect.particlePreset,
        feedbackText: finalEffect.feedbackText,
        consumed: true,
      });
    });

    return {
      ok: queue.length > 0,
      colorId,
      count: queue.length,
      intervalMs,
      fromPill: true,
      queue,
    };
  }

  /**
   * 药丸自动连发队列调度器（金药丸 #14 与 XIV-节制？共用）。
   */
  class PillBurstRunner {
    constructor(options = {}) {
      this._setTimeout =
        typeof options.setTimeoutFn === 'function'
          ? options.setTimeoutFn
          : (fn, ms) => setTimeout(fn, ms);
      this._clearTimeout =
        typeof options.clearTimeoutFn === 'function'
          ? options.clearTimeoutFn
          : (id) => clearTimeout(id);
      this._defaultIntervalMs =
        typeof options.defaultIntervalMs === 'number' && Number.isFinite(options.defaultIntervalMs) && options.defaultIntervalMs >= 0
          ? Math.round(options.defaultIntervalMs)
          : GOLD_PILL_BURST_INTERVAL_MS;
      this._runToken = 0;
      this._timers = new Set();
      this._active = false;
      this._totalSteps = 0;
      this._completedSteps = 0;
    }

    start(queue, onStep, options = {}) {
      this.cancel();
      if (!Array.isArray(queue) || queue.length === 0 || typeof onStep !== 'function') {
        return { started: false, count: 0 };
      }

      const opts = options && typeof options === 'object' ? options : {};
      const intervalMs =
        typeof opts.intervalMs === 'number' && Number.isFinite(opts.intervalMs) && opts.intervalMs >= 0
          ? Math.round(opts.intervalMs)
          : this._defaultIntervalMs;
      const onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : null;

      this._runToken += 1;
      const token = this._runToken;
      this._active = true;
      this._totalSteps = queue.length;
      this._completedSteps = 0;

      const fireStep = (idx) => {
        if (token !== this._runToken) return;
        const item = queue[idx];
        this._completedSteps = idx + 1;
        try {
          onStep(item, idx, queue.length);
        } catch (_err) {
          /* 隔离单步异常 */
        }
        if (token === this._runToken && this._completedSteps >= queue.length) {
          this._active = false;
          this._timers.clear();
          if (onComplete) {
            try {
              onComplete({ count: queue.length });
            } catch (_err) {
              /* 忽略收尾异常 */
            }
          }
        }
      };

      fireStep(0);

      for (let i = 1; i < queue.length; i += 1) {
        if (token !== this._runToken) break;
        const item = queue[i];
        const delayMs =
          item && typeof item.delayMs === 'number' && Number.isFinite(item.delayMs) && item.delayMs >= 0
            ? item.delayMs
            : i * intervalMs;
        const handle = this._setTimeout(() => {
          this._timers.delete(handle);
          fireStep(i);
        }, delayMs);
        this._timers.add(handle);
      }

      return { started: true, count: queue.length, intervalMs };
    }

    cancel() {
      const cancelled = this._timers.size;
      this._runToken += 1;
      for (const handle of this._timers) {
        try {
          this._clearTimeout(handle);
        } catch (_err) {
          /* 静默忽略 */
        }
      }
      this._timers.clear();
      this._active = false;
      this._totalSteps = 0;
      this._completedSteps = 0;
      return cancelled;
    }

    destroy() {
      return this.cancel();
    }

    isActive() {
      return this._active;
    }

    getPendingCount() {
      return this._timers.size;
    }

    getState() {
      return {
        active: this._active,
        totalSteps: this._totalSteps,
        completedSteps: this._completedSteps,
        pendingTimers: this._timers.size,
      };
    }
  }

  /**
   * 统一药丸吞服结算纯函数（同时支持 1..13 常规药丸、14 金药丸一键 3–5 效果连发与 15 大药丸强化）。
   */
  function resolvePillConsumption(input) {
    if (!input || typeof input !== 'object') return null;
    const colorId = Number(input.colorId);
    if (!Number.isSafeInteger(colorId) || colorId < 1 || colorId > TOTAL_PILL_COLOR_COUNT) {
      return null;
    }

    const rand = typeof input.random === 'function' ? input.random : Math.random;
    const isGold = colorId === GOLD_PILL_COLOR_ID;
    const isHorse = colorId === HORSE_PILL_COLOR_ID;

    if (isGold) {
      const explicitIds =
        Array.isArray(input.burstEffectIds) && input.burstEffectIds.length > 0
          ? input.burstEffectIds
          : null;
      const burst = buildGoldPillBurstQueue({
        colorId: GOLD_PILL_COLOR_ID,
        count: input.burstCount,
        minCount: input.minCount,
        maxCount: input.maxCount,
        intervalMs: input.burstIntervalMs,
        random: rand,
        effectIds: explicitIds,
      });
      if (!burst.ok || burst.queue.length === 0) return null;
      const first = burst.queue[0];
      return {
        ok: true,
        colorId: GOLD_PILL_COLOR_ID,
        effectId: first.effectId,
        handlerId: first.handlerId,
        collectColorId: GOLD_PILL_COLOR_ID,
        collectEffectId: first.effectId,
        isGold: true,
        isHorse: false,
        fromPill: true,
        polarity: first.polarity,
        name_en: first.name_en,
        name_zh: first.name_zh,
        sfx: first.sfx,
        secondarySfx: first.secondarySfx || null,
        skipGulpSfx: Boolean(first.skipGulpSfx),
        reward: first.reward,
        action: first.action,
        aura: first.aura,
        auraDurationMs: first.auraDurationMs,
        auraIntensity: 1.0,
        visualScaleBoost: 1.0,
        particlePreset: first.particlePreset,
        feedbackText: first.feedbackText,
        burstQueue: burst.queue,
        burstCount: burst.count,
        burstIntervalMs: burst.intervalMs,
        goldSurvival: null,
        consumed: true,
      };
    }

    let resolvedEffectId;
    if (
      input.effectId !== null &&
      input.effectId !== undefined &&
      Number.isSafeInteger(Number(input.effectId)) &&
      Number(input.effectId) >= PILL_EFFECT_MIN_ID &&
      Number(input.effectId) <= PILL_EFFECT_MAX_ID
    ) {
      resolvedEffectId = Number(input.effectId);
    } else {
      resolvedEffectId = drawPillEffectId(rand, input.excludeEffectIds || null);
    }

    const baseEffect = getPillEffect(resolvedEffectId);
    if (!baseEffect) return null;

    const finalEffect = isHorse ? applyHorsePillEnhancement(baseEffect) : baseEffect;

    return {
      ok: true,
      colorId,
      effectId: resolvedEffectId,
      handlerId: finalEffect.handlerId,
      collectColorId: colorId,
      collectEffectId: resolvedEffectId,
      isGold: false,
      isHorse,
      fromPill: true,
      polarity: finalEffect.polarity,
      name_en: finalEffect.name_en,
      name_zh: finalEffect.name_zh,
      sfx: finalEffect.sfx,
      secondarySfx: finalEffect.secondarySfx || null,
      skipGulpSfx: Boolean(finalEffect.skipGulpSfx),
      reward: finalEffect.reward,
      action: finalEffect.action,
      aura: finalEffect.aura,
      auraDurationMs: finalEffect.auraDurationMs,
      auraIntensity: isHorse ? finalEffect.auraIntensity : 1.0,
      visualScaleBoost: isHorse ? finalEffect.visualScaleBoost : 1.0,
      particlePreset: finalEffect.particlePreset,
      feedbackText: finalEffect.feedbackText,
      burstQueue: null,
      burstCount: 1,
      burstIntervalMs: GOLD_PILL_BURST_INTERVAL_MS,
      goldSurvival: null,
      consumed: true,
    };
  }

  // ==================== 50 种药丸 1 对 1 专属处理器（ID 0..49） ====================

  function emitStandardSfx(resolved, ctx, sfxLog) {
    const play = (name, opts) => {
      if (!name) return;
      sfxLog.push(name);
      callIf(ctx, 'playSfx', name, opts);
    };
    const isHorse = Boolean(resolved && resolved.isHorse);
    if (!resolved.skipGulpSfx) {
      play('pill_gulp', { volumeScale: 0.9 });
    }
    const primary = resolved.sfx;
    const secondary = resolved.secondarySfx;
    const vol = isHorse ? 1.0 : 0.92;
    if (resolved.skipGulpSfx) {
      play(primary, { volumeScale: isHorse ? 1.05 : 1.0 });
    } else if (primary && primary !== 'pill_gulp') {
      scheduleStep(ctx, 110, () => play(primary, { volumeScale: vol }));
    }
    if (secondary && secondary !== primary) {
      scheduleStep(ctx, resolved.skipGulpSfx ? 90 : 180, () =>
        play(secondary, { volumeScale: isHorse ? 0.95 : 0.88 })
      );
    }
  }

  const PILL_HANDLERS = Object.freeze({
    // #0 毒气 (Bad Gas)：播 fart，原地炸开浓绿毒雾扩散（大药丸范围更大）
    0(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        aura: 'toxic_gas',
        auraDurationMs: h ? 6200 : 4200,
        auraIntensity: h ? 1.7 : 1.0,
        trailPreset: 'green_gas',
        trailDurationMs: h ? 4200 : 2800,
      });
      callIf(ctx, 'spawnShockwave', {
        color: '#22c55e',
        fillColor: 'rgba(74, 222, 128, 0.28)',
        maxRadius: h ? 220 : 140,
        durationMs: h ? 900 : 650,
        fromPill: true,
      });
      if (h) {
        scheduleStep(ctx, 220, () => {
          callIf(ctx, 'spawnShockwave', {
            color: '#4ade80',
            fillColor: 'rgba(134, 239, 172, 0.22)',
            maxRadius: 270,
            durationMs: 950,
            fromPill: true,
          });
        });
      }
      callIf(ctx, 'spawnSmoke', h ? 18 : 11, { color: '#4ade80', fromPill: true });
      callIf(ctx, 'spawnParticles', 'green_gas', h ? 26 : 16);
      return { ok: true, id: 0, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #1 噩梦 (Bad Trip)：惨叫哆嗦飙血泊；心情极低时触发反转彩蛋开心拉满
    1(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      const moodVal = callIf(ctx, 'getMood');
      const isReversal = typeof moodVal === 'number' && Number.isFinite(moodVal) && moodVal <= 25;
      if (isReversal) {
        sfxLog.push('pill_gulp');
        callIf(ctx, 'playSfx', 'pill_gulp', { volumeScale: 0.9 });
        const revSfx = h ? 'thumbs_up_amplified' : 'thumbs_up';
        scheduleStep(ctx, 110, () => {
          sfxLog.push(revSfx);
          callIf(ctx, 'playSfx', revSfx, { volumeScale: 1.0 });
        });
        callIf(ctx, 'applyTempEffect', {
          aura: 'heal_warm_ring',
          auraDurationMs: h ? 5200 : 3800,
          auraIntensity: h ? 1.5 : 1.0,
        });
        callIf(ctx, 'triggerExpression', 'happy_giggle', 3000);
        callIf(ctx, 'startLeap', { liftPx: h ? 68 : 48, durationMs: 520, fromPill: true });
        callIf(ctx, 'spawnParticles', 'hearts', h ? 26 : 18);
        callIf(ctx, 'grantSafeReward', { mood: 100, fullness: 100, vitality: h ? 100 : 30, fromPill: true });
        callIf(ctx, 'showToast', '绝境反转！噩梦变美梦！', 2400);
        return {
          ok: true,
          id: 1,
          handlerId: resolved.handlerId,
          reversedEasterEgg: true,
          fromPill: true,
          isHorse: h,
          sfxPlayed: sfxLog,
        };
      }
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'triggerExpression', 'hurt_cry', h ? 3400 : 2400);
      callIf(ctx, 'triggerHurtFeedback', {
        intensity: 'normal',
        durationMs: h ? 5800 : 5000,
        playSfx: true,
        includeImpact: false,
        spawnStain: true,
        expressionMs: h ? 3400 : 2400,
      });
      callIf(ctx, 'applyTempEffect', {
        shakeIntensity: h ? 6.5 : 4.0,
        shakeDurationMs: h ? 2800 : 2000,
      });
      const stainCount = h ? 3 : 1;
      for (let i = 0; i < stainCount; i += 1) {
        callIf(ctx, 'spawnBloodStain', {
          offsetX: i === 0 ? 0 : (i % 2 === 0 ? 22 : -22),
          offsetY: i * 5,
          radius: h ? 22 : 16,
          fromPill: true,
        });
      }
      callIf(ctx, 'spawnParticles', 'shadow_burst', h ? 20 : 12);
      return { ok: true, id: 1, handlerId: resolved.handlerId, reversedEasterEgg: false, hurtFeedback: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #2 钢铁双蛋 (Balls of Steel)：金属蓝冷光 + 掉出 2 颗原版地面魂心（大药丸 3 颗）
    2(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        aura: 'metallic_blue',
        auraDurationMs: h ? 6500 : 4500,
        auraIntensity: h ? 1.5 : 1.0,
        filter: 'metallic_blue',
        filterDurationMs: h ? 5200 : 3600,
      });
      const count = h ? 3 : 2;
      const drops = [];
      for (let i = 0; i < count; i += 1) {
        callIf(ctx, 'spawnSpecialDrop', 'heart_soul', { fromPill: true, index: i });
        drops.push('heart_soul');
      }
      callIf(ctx, 'spawnParticles', 'stars', h ? 22 : 14);
      return { ok: true, id: 2, handlerId: resolved.handlerId, spawnedDrops: drops, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #3 炸弹变钥匙 (Bombs are Key)：原地生成原版炸弹虚晃一枪，化烟变为 1 把地面钥匙（大药丸 2 把）
    3(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 2 : 1;
      const companions = [];
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * 260, () => {
          callIf(ctx, 'spawnCompanion', 'bomb_to_key', {
            durationMs: 900,
            fromPill: true,
            offsetX: i === 0 ? 0 : 44,
          });
        });
        companions.push('bomb_to_key');
      }
      callIf(ctx, 'spawnParticles', 'stars', h ? 18 : 12);
      return { ok: true, id: 3, handlerId: resolved.handlerId, spawnedCompanions: companions, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #4 爆炸性腹泻 (Explosive Diarrhea)：播 fart + thumbs_down，痛哭慌张逃窜（帧级 hurt_cry 覆写，绝不大笑），每隔 1 秒在身后拉出红笑脸炸弹（3 颗 / 大药丸 5 颗）
    4(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 5 : 3;
      const runMs = count * 1000 + 300;
      callIf(ctx, 'triggerSkill', 'bounce', { durationMs: runMs, fromPill: true, forceHurtFace: true });
      callIf(ctx, 'triggerExpression', 'hurt_cry', runMs + 200);
      callIf(ctx, 'applyTempEffect', {
        speedMultiplier: h ? 1.65 : 1.4,
        speedDurationMs: count * 1000 + 400,
      });
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * 1000, () => {
          callIf(ctx, 'spawnBomb', { fromPill: true, source: 'pill_explosive_diarrhea', index: i });
        });
      }
      callIf(ctx, 'spawnParticles', 'scatter', h ? 22 : 14);
      return { ok: true, id: 4, handlerId: resolved.handlerId, bombCount: count, forceHurtFace: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #5 生命全满 (Full Health)：播 thumbs_up + pill_powerup_spewer，暖红+金光治愈环，饱食度与心情拉满并开心蹦跶
    5(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        aura: 'heal_warm_ring',
        auraDurationMs: h ? 6500 : 4500,
        auraIntensity: h ? 1.6 : 1.0,
      });
      callIf(ctx, 'triggerExpression', 'happy_giggle', h ? 3600 : 2600);
      callIf(ctx, 'startLeap', { liftPx: h ? 62 : 42, durationMs: 480, fromPill: true });
      if (h) {
        scheduleStep(ctx, 520, () => {
          callIf(ctx, 'startLeap', { liftPx: 54, durationMs: 440, fromPill: true });
        });
      }
      callIf(ctx, 'spawnParticles', 'hearts', h ? 28 : 18);
      return { ok: true, id: 5, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #6 生命下降 (Health Down)：播 thumbs_down，痛哭脸 + 轻度受击反馈 + 灰暗垂头丧气滤镜 4 秒（无永久扣减）
    6(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        filter: 'gloomy_gray',
        filterDurationMs: h ? 6000 : 4000,
        scaleYMultiplier: h ? 0.88 : 0.94,
        scaleXYDurationMs: h ? 6000 : 4000,
      });
      callIf(ctx, 'triggerExpression', 'hurt_cry', h ? 3800 : 2600);
      callIf(ctx, 'triggerHurtFeedback', {
        intensity: 'light',
        durationMs: 4500,
        playSfx: true,
        includeImpact: false,
        spawnStain: false,
        expressionMs: h ? 3800 : 2600,
      });
      callIf(ctx, 'spawnParticles', 'scatter', 10);
      return { ok: true, id: 6, handlerId: resolved.handlerId, hurtFeedback: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #7 生命上升 (Health Up)：播 thumbs_up + pill_powerup_spewer，暖红光环 + 桌面掉出 1 颗原版红心（大药丸 2 颗）
    7(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        aura: 'warm_red_ring',
        auraDurationMs: h ? 6000 : 4000,
        auraIntensity: h ? 1.5 : 1.0,
      });
      const count = h ? 2 : 1;
      const drops = [];
      for (let i = 0; i < count; i += 1) {
        callIf(ctx, 'spawnSpecialDrop', 'heart_red', { fromPill: true, index: i });
        drops.push('heart_red');
      }
      callIf(ctx, 'spawnParticles', 'hearts', h ? 20 : 14);
      return { ok: true, id: 7, handlerId: resolved.handlerId, spawnedDrops: drops, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #8 我嗑药了 (I Found Pills)：直放 pill_derp（不播 pill_gulp），定格滑稽呆滞鬼脸 8 秒，零数值变动
    8(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'derp_face',
        overlayDurationMs: dur,
        overlayScale: h ? 1.35 : 1.0,
        scaleXMultiplier: h ? 1.18 : 1.08,
        scaleYMultiplier: h ? 0.86 : 0.93,
        scaleXYDurationMs: dur,
      });
      return { ok: true, id: 8, handlerId: resolved.handlerId, skippedGulp: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #9 青春期 (Puberty)：头顶冒像素呆毛 8 秒；单次会话累计吃 3 次触发“长大了！”彩蛋大跳并吐硬币
    9(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'puberty_ahoge',
        overlayDurationMs: dur,
        overlayScale: h ? 1.4 : 1.0,
      });
      const count = callIf(ctx, 'incrementPubertyCount', h ? 2 : 1);
      const grownUp = typeof count === 'number' && count >= 3;
      if (grownUp) {
        callIf(ctx, 'resetPubertyCount');
        callIf(ctx, 'startLeap', { liftPx: h ? 76 : 56, durationMs: 560, fromPill: true });
        const coins = h ? 2 : 1;
        for (let i = 0; i < coins; i += 1) {
          callIf(ctx, 'spawnCoin', 'random', { source: 'pill_puberty', fromPill: true });
        }
        callIf(ctx, 'spawnParticles', 'confetti', h ? 28 : 18);
        callIf(ctx, 'showToast', '长大了！', 2400);
      } else {
        callIf(ctx, 'spawnParticles', 'stars', 10);
      }
      return { ok: true, id: 9, handlerId: resolved.handlerId, grownUp, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #10 漂亮苍蝇 (Pretty Fly)：生成 1 只原版黑苍蝇（fly_orbital）绕糖梅公转 12 秒（最多叠 3 只；大药丸 2 只 18 秒）
    10(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 2 : 1;
      const dur = h ? 18000 : 12000;
      const companions = [];
      for (let i = 0; i < count; i += 1) {
        callIf(ctx, 'spawnCompanion', 'fly_orbital', {
          durationMs: dur,
          fromPill: true,
          orbitAngle: i * Math.PI,
        });
        companions.push('fly_orbital');
      }
      callIf(ctx, 'spawnParticles', 'stars', 12);
      return { ok: true, id: 10, handlerId: resolved.handlerId, spawnedCompanions: companions, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #11 射程下降 (Range Down)：费力吐出 3 颗飞出半寸就垂直坠地的短程红泪弹（大药丸 5 颗）
    11(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'fireTears', {
        pattern: 'pill_range_down',
        count: h ? 5 : 3,
        fromPill: true,
      });
      callIf(ctx, 'triggerExpression', 'shy_pout', 1600);
      return { ok: true, id: 11, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #12 射程上升 (Range Up)：朝鼠标方向连射 5 颗超远贯穿屏幕的长程红泪弹（大药丸 8 颗）
    12(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 8 : 5;
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * 95, () => {
          callIf(ctx, 'fireTears', { pattern: 'pill_range_up', count: 1, fromPill: true });
        });
      }
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return { ok: true, id: 12, handlerId: resolved.handlerId, shotCount: count, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #13 移速下降 (Speed Down)：沉重蓝灰滤镜 + 移速降至 0.45× 持续 8 秒（大药丸 0.32× 12 秒）
    13(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        filter: 'heavy_blue_gray',
        filterDurationMs: dur,
        speedMultiplier: h ? 0.32 : 0.45,
        speedDurationMs: dur,
      });
      return { ok: true, id: 13, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #14 移速上升 (Speed Up)：疾风残影 + 移速飙升至 1.8× 持续 8 秒（大药丸 2.15× 12 秒）
    14(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        speedMultiplier: h ? 2.15 : 1.8,
        speedDurationMs: dur,
        trailPreset: 'wind_afterimage',
        trailDurationMs: dur,
      });
      callIf(ctx, 'spawnParticles', 'stars', h ? 20 : 14);
      return { ok: true, id: 14, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #15 射速下降 (Tears Down)：憋足劲慢悠悠挤出 1 颗超大号笨重泪弹（大药丸巨无霸）
    15(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', { shakeIntensity: 2.0, shakeDurationMs: 420 });
      scheduleStep(ctx, 360, () => {
        callIf(ctx, 'fireTears', {
          pattern: 'pill_tears_down_heavy',
          radius: h ? 26 : 20,
          fromPill: true,
        });
      });
      return { ok: true, id: 15, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #16 射速上升 (Tears Up)：复用豆奶高频连发朝鼠标狂喷 2 秒红泪弹雨（大药丸 3 秒）
    16(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const totalMs = h ? 3000 : 2000;
      const stepMs = h ? 80 : 100;
      const shots = Math.floor(totalMs / stepMs);
      for (let i = 0; i < shots; i += 1) {
        scheduleStep(ctx, i * stepMs, () => {
          callIf(ctx, 'fireTears', { pattern: 'soy_stream', radius: h ? 7.5 : 6.5, fromPill: true });
        });
      }
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return { ok: true, id: 16, handlerId: resolved.handlerId, shots, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #17 幸运下降 (Luck Down)：头顶飘小灰乌云，当日幸运微降（不低于保底下限 0）
    17(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 9000 : 6000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'gray_cloud',
        overlayDurationMs: dur,
        overlayScale: h ? 1.35 : 1.0,
      });
      callIf(ctx, 'adjustDailyLuck', h ? -2 : -1);
      callIf(ctx, 'spawnParticles', 'shadow_burst', 10);
      return { ok: true, id: 17, handlerId: resolved.handlerId, luckDelta: h ? -2 : -1, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #18 幸运上升 (Luck Up)：金色星光演出并给当日幸运 +1（绝不复用额外羊皮纸幸运提示，避免横幅重叠）
    18(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'spawnParticles', 'star_shower', h ? 30 : 20);
      callIf(ctx, 'spawnShockwave', {
        color: '#facc15',
        fillColor: 'rgba(254, 240, 138, 0.22)',
        maxRadius: h ? 160 : 110,
        durationMs: 650,
        fromPill: true,
      });
      return {
        ok: true,
        id: 18,
        handlerId: resolved.handlerId,
        suppressExtraLuckBanner: true,
        luckGain: h ? 2 : 1,
        fromPill: true,
        isHorse: h,
        sfxPlayed: sfxLog,
      };
    },

    // #19 传送药丸 (Telepills)：播 pill_teleport（hell portal 1/2），白/冰蓝垂直光柱闪现到屏幕随机落点，落地懵圈 1 秒（大药丸二连闪现）
    19(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const doWarp = () => {
        callIf(ctx, 'spawnShockwave', {
          color: '#ffffff',
          fillColor: 'rgba(255, 255, 255, 0.45)',
          maxRadius: h ? 130 : 95,
          durationMs: 380,
          fromPill: true,
        });
        callIf(ctx, 'teleport', 'random', { beamTheme: 'ice_blue', playTeleportSfx: false });
        callIf(ctx, 'spawnShockwave', {
          color: '#e0f2fe',
          fillColor: 'rgba(255, 255, 255, 0.38)',
          maxRadius: h ? 135 : 95,
          durationMs: 420,
          fromPill: true,
        });
      };
      doWarp();
      if (h) {
        scheduleStep(ctx, 520, () => {
          sfxLog.push('pill_teleport');
          callIf(ctx, 'playSfx', 'pill_teleport', { volumeScale: 1.0 });
          doWarp();
        });
      }
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'dizzy_stars',
        overlayDurationMs: h ? 2000 : 1200,
      });
      callIf(ctx, 'triggerExpression', 'peek_look', h ? 1600 : 1000);
      return { ok: true, id: 19, handlerId: resolved.handlerId, warps: h ? 2 : 1, beamTheme: 'ice_blue', fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #20 48小时能量！ (48 Hour Energy!)：播 pill_battery_charge + thumbs_up，周身爆黄色电流火花 5 秒，触发开心招式
    20(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        aura: 'electric_sparks',
        auraDurationMs: h ? 7500 : 5000,
        auraIntensity: h ? 1.7 : 1.0,
      });
      callIf(ctx, 'triggerSkill', h ? 'bounce' : 'spin', { durationMs: h ? 2400 : 1800, fromPill: true });
      callIf(ctx, 'spawnParticles', 'star_shower', h ? 26 : 18);
      return { ok: true, id: 20, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #21 呕血 (Hematemesis)：播 pill_vomit + 痛哭脸 + 身上血迹 + 受伤音效，喷出一滩血泊 + 掉出 1–2 颗原版红心（大药丸 3–4 颗）
    21(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'triggerExpression', 'hurt_cry', h ? 2600 : 1800);
      callIf(ctx, 'triggerHurtFeedback', {
        intensity: 'normal',
        durationMs: 5200,
        playSfx: true,
        includeImpact: false,
        spawnStain: true,
        expressionMs: h ? 2600 : 1800,
      });
      const stainCount = h ? 4 : 2;
      for (let i = 0; i < stainCount; i += 1) {
        callIf(ctx, 'spawnBloodStain', {
          offsetX: (i - (stainCount - 1) / 2) * 18,
          offsetY: (i % 2) * 6,
          radius: h ? 24 : 18,
          fromPill: true,
        });
      }
      const minH = h ? 3 : 1;
      const maxH = h ? 4 : 2;
      const heartCount = minH + Math.floor(safeRng(ctx) * (maxH - minH + 1));
      const drops = [];
      for (let i = 0; i < heartCount; i += 1) {
        callIf(ctx, 'spawnSpecialDrop', 'heart_red', { fromPill: true, index: i });
        drops.push('heart_red');
      }
      callIf(ctx, 'spawnParticles', 'hearts', h ? 22 : 14);
      return { ok: true, id: 21, handlerId: resolved.handlerId, spawnedDrops: drops, hurtFeedback: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #22 麻痹 (Paralysis)：原地石化定身 3.5 秒（轻微僵硬抽搐 + 痛哭委屈脸），到期解冻（大药丸 5 秒）
    22(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 5000 : 3500;
      callIf(ctx, 'triggerExpression', 'hurt_cry', dur);
      callIf(ctx, 'applyTempEffect', {
        frozen: true,
        freezeDurationMs: dur,
        filter: 'stone',
        filterDurationMs: dur,
        shakeIntensity: h ? 2.4 : 1.5,
        shakeDurationMs: dur,
      });
      return { ok: true, id: 22, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #23 洞悉万物！ (I can see forever!)：双眼放光发金色声呐波纹，从桌面挖出 1–2 枚隐藏硬币（大药丸 3–4 枚）
    23(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'sonar_eyes',
        overlayDurationMs: h ? 4200 : 3000,
      });
      const waves = h ? 3 : 2;
      for (let w = 0; w < waves; w += 1) {
        scheduleStep(ctx, w * 260, () => {
          callIf(ctx, 'spawnShockwave', {
            color: '#facc15',
            fillColor: 'rgba(250, 204, 21, 0.14)',
            maxRadius: h ? 240 : 180,
            durationMs: 780,
            fromPill: true,
          });
        });
      }
      const minC = h ? 3 : 1;
      const maxC = h ? 4 : 2;
      const coinCount = minC + Math.floor(safeRng(ctx) * (maxC - minC + 1));
      for (let i = 0; i < coinCount; i += 1) {
        callIf(ctx, 'spawnCoin', 'random', { source: 'pill_sonar', fromPill: true });
      }
      callIf(ctx, 'spawnParticles', 'star_shower', h ? 24 : 16);
      return { ok: true, id: 23, handlerId: resolved.handlerId, spawnedCoins: coinCount, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #24 费洛蒙 (Pheromones)：粉红爱心雾气 6 秒（大药丸叠播 fart_mega），鼠标靠近主动粘人贴贴
    24(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 9000 : 6000;
      callIf(ctx, 'applyTempEffect', {
        aura: 'pheromone_mist',
        auraDurationMs: dur,
        auraIntensity: h ? 1.65 : 1.0,
        attractMouse: true,
        attractDurationMs: dur,
      });
      callIf(ctx, 'spawnParticles', 'hearts', h ? 26 : 16);
      scheduleStep(ctx, 1800, () => callIf(ctx, 'spawnParticles', 'hearts', h ? 16 : 10));
      scheduleStep(ctx, 3600, () => callIf(ctx, 'spawnParticles', 'hearts', h ? 16 : 10));
      return { ok: true, id: 24, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #25 失忆 (Amnesia)：头顶冒 ??? 气泡 6 秒，原地晕头转向画圈（大药丸 9 秒）
    25(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 9000 : 6000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'amnesia_q',
        overlayDurationMs: dur,
        overlayScale: h ? 1.3 : 1.0,
        dizzyOrbit: true,
        dizzyDurationMs: dur,
        wobble: true,
        wobbleDurationMs: dur,
      });
      return { ok: true, id: 25, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #26 柠檬派对 (Lemon Party)：脸红并在脚下摊开大片亮黄色像素水渍（8 秒蒸发；大药丸更大 11 秒）
    26(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 11000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'blush',
        overlayDurationMs: h ? 4500 : 3200,
      });
      callIf(ctx, 'triggerExpression', 'shy_pout', 2200);
      callIf(ctx, 'spawnPuddle', {
        kind: 'lemon',
        radius: h ? 112 : 78,
        isHorse: h,
        durationMs: dur,
        fromPill: true,
      });
      callIf(ctx, 'spawnParticles', 'confetti', h ? 18 : 12);
      return { ok: true, id: 26, handlerId: resolved.handlerId, puddleKind: 'lemon', fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #27 你是巫师吗？ (R U A Wizard?)：切斗鸡眼晕眩态 6 秒，自动呈 ±45° 斜角交叉乱射红泪弹（大药丸 9 秒）
    27(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 9000 : 6000;
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'wizard_eyes',
        overlayDurationMs: dur,
        wobble: true,
        wobbleDurationMs: dur,
      });
      const stepMs = h ? 340 : 480;
      const volleys = Math.max(4, Math.floor((dur - 400) / stepMs));
      for (let i = 0; i < volleys; i += 1) {
        scheduleStep(ctx, i * stepMs, () => {
          callIf(ctx, 'fireTears', { pattern: 'pill_wizard_cross', doubleShot: h, fromPill: true });
        });
      }
      return { ok: true, id: 27, handlerId: resolved.handlerId, volleys, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #28 止痛药！ (Percs!)：浅蓝半透明护盾光圈 8 秒，淡定放松表情（大药丸 12 秒）
    28(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      callIf(ctx, 'applyTempEffect', {
        aura: 'percs_shield',
        auraDurationMs: dur,
        auraIntensity: h ? 1.5 : 1.0,
      });
      callIf(ctx, 'triggerExpression', 'sleepy_chill', h ? 4200 : 3000);
      callIf(ctx, 'spawnParticles', 'stars', 12);
      return { ok: true, id: 28, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #29 成瘾！ (Addicted!)：微红焦虑滤镜 + 痛哭委屈脸 + 高频打颤 6 秒，点到会吓一跳弹开（大药丸 9 秒）
    29(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 9000 : 6000;
      callIf(ctx, 'triggerExpression', 'hurt_cry', dur);
      callIf(ctx, 'applyTempEffect', {
        filter: 'anxious_red',
        filterDurationMs: dur,
        shakeIntensity: h ? 5.0 : 3.2,
        shakeDurationMs: dur,
        skittishOnClick: true,
        skittishDurationMs: dur,
      });
      return { ok: true, id: 29, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #30 泻药 (Re-Lax)：播 fart + thumbs_down，6 秒内边移动边在身后拉出原版棕色便便（poop）
    30(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 6 : 4;
      const intervalMs = 1100;
      callIf(ctx, 'startSlipSlide', { distance: h ? 150 : 110, durationMs: count * intervalMs, fromPill: true });
      const companions = [];
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * intervalMs, () => {
          callIf(ctx, 'spawnCompanion', 'poop', {
            durationMs: h ? 8000 : 6500,
            scale: h ? 2.4 : 2.0,
            fromPill: true,
          });
        });
        companions.push('poop');
      }
      return { ok: true, id: 30, handlerId: resolved.handlerId, spawnedCompanions: companions, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #31 ???：6 秒内每隔 2 秒触发 1 次随机短距垂直光柱闪现（共 3 次，统一使用 pill_teleport；大药丸 4 次）
    31(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 4 : 3;
      const intervalMs = h ? 1800 : 2000;
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * intervalMs, () => {
          if (i > 0) {
            sfxLog.push('pill_teleport');
            callIf(ctx, 'playSfx', 'pill_teleport', { volumeScale: 0.9 });
          }
          callIf(ctx, 'teleport', 'short_random', {
            beamTheme: 'ice_blue',
            shortBeam: true,
            playTeleportSfx: false,
          });
          callIf(ctx, 'spawnParticles', 'scatter', 10);
        });
      }
      callIf(ctx, 'applyTempEffect', {
        overlayBadge: 'amnesia_q',
        overlayDurationMs: count * intervalMs,
      });
      return { ok: true, id: 31, handlerId: resolved.handlerId, teleports: count, beamTheme: 'ice_blue', shortBeam: true, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #32 变大 (One makes you larger)：体型膨胀至 1.45× 持续 10 秒（大药丸 1.75× 巨无霸），带重踏感
    32(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 14000 : 10000;
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: h ? 1.75 : 1.45,
        scaleDurationMs: dur,
        heavyStomp: true,
        heavyStompDurationMs: dur,
      });
      callIf(ctx, 'spawnShockwave', {
        color: '#94a3b8',
        fillColor: 'rgba(148, 163, 184, 0.22)',
        maxRadius: h ? 155 : 105,
        durationMs: 480,
        fromPill: true,
      });
      if (h) {
        scheduleStep(ctx, 260, () => {
          callIf(ctx, 'spawnShockwave', {
            color: '#64748b',
            fillColor: 'rgba(100, 116, 139, 0.18)',
            maxRadius: 195,
            durationMs: 560,
            fromPill: true,
          });
        });
      }
      return { ok: true, id: 32, handlerId: resolved.handlerId, scaleMultiplier: h ? 1.75 : 1.45, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #33 变小 (One makes you small)：体型缩成 0.5× 迷你宝宝持续 10 秒（大药丸 0.35×），高频小碎步
    33(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 14000 : 10000;
      callIf(ctx, 'applyTempEffect', {
        scaleMultiplier: h ? 0.35 : 0.5,
        scaleDurationMs: dur,
        speedMultiplier: h ? 1.75 : 1.45,
        speedDurationMs: dur,
      });
      callIf(ctx, 'spawnParticles', 'confetti', 12);
      return { ok: true, id: 33, handlerId: resolved.handlerId, scaleMultiplier: h ? 0.35 : 0.5, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #34 大量滋生！ (Infested!)：还原原版 Infested!——脚下生成 1–2 坨原版便便（grid_poop + smoke_01），随后爆出追随鼠标的蓝蜘蛛群
    34(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const poopCount = h ? 2 : safeRng(ctx) < 0.5 ? 1 : 2;
      const spiderCount = h ? 5 : 3;
      const poopDur = h ? 7500 : 6000;
      const spiderDur = h ? 7500 : 5500;
      const companions = [];
      for (let i = 0; i < poopCount; i += 1) {
        callIf(ctx, 'spawnCompanion', 'poop', {
          durationMs: poopDur,
          scale: h ? 2.2 : 1.9,
          offsetX: poopCount > 1 ? (i === 0 ? -18 : 18) : 0,
          fromPill: true,
        });
        companions.push('poop');
      }
      sfxLog.push('smoke_01');
      callIf(ctx, 'playSfx', 'smoke_01', { volumeScale: 0.85 });
      callIf(ctx, 'spawnSmoke', h ? 12 : 8, { fromPill: true });
      for (let i = 0; i < spiderCount; i += 1) {
        companions.push('blue_spider');
      }
      scheduleStep(ctx, 220, () => {
        for (let i = 0; i < spiderCount; i += 1) {
          callIf(ctx, 'spawnCompanion', 'blue_spider', {
            behavior: 'follow_cursor',
            durationMs: spiderDur,
            orbitAngle: (Math.PI * 2 * i) / spiderCount,
            fromPill: true,
          });
        }
      });
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return {
        ok: true,
        id: 34,
        handlerId: resolved.handlerId,
        poopCount,
        spiderCount,
        spawnedCompanions: companions,
        fromPill: true,
        isHorse: h,
        sfxPlayed: sfxLog,
      };
    },

    // #35 虫害？ (Infested?)：糖梅吓得原地蹦起，从身上抖出 3 只原版蓝蜘蛛朝鼠标光标小步追随并散落待命 5 秒（大药丸 5 只 7 秒）
    35(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'startLeap', { liftPx: h ? 70 : 48, durationMs: 460, fromPill: true });
      const count = h ? 5 : 3;
      const dur = h ? 7000 : 5000;
      const companions = [];
      for (let i = 0; i < count; i += 1) {
        callIf(ctx, 'spawnCompanion', 'blue_spider', {
          behavior: 'follow_cursor',
          durationMs: dur,
          orbitAngle: (Math.PI * 2 * i) / count,
          fromPill: true,
        });
        companions.push('blue_spider');
      }
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return { ok: true, id: 35, handlerId: resolved.handlerId, spawnedCompanions: companions, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #36 大力丸！ (Power Pill!)：蓝白高亮吃豆人无敌闪烁，5 秒满屏高速台球冲刺（大药丸 7.5 秒）
    36(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 7500 : 5000;
      callIf(ctx, 'applyTempEffect', {
        aura: 'power_pill_flash',
        auraDurationMs: dur,
        auraIntensity: h ? 1.65 : 1.0,
        filter: 'pacman_flash',
        filterDurationMs: dur,
        speedMultiplier: h ? 2.1 : 1.8,
        speedDurationMs: dur,
      });
      callIf(ctx, 'triggerSkill', 'bounce', { durationMs: dur, fromPill: true });
      callIf(ctx, 'spawnParticles', 'star_shower', h ? 24 : 16);
      return { ok: true, id: 36, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #37 复古视觉 (Retro Vision)：分 3 波间歇触发低分辨率马赛克像素化滤镜（每波 1.5 秒；大药丸 4 波更粗）
    37(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const waves = h ? 4 : 3;
      const waveMs = h ? 1800 : 1500;
      const gapMs = 900;
      const level = h ? 9 : 6;
      for (let w = 0; w < waves; w += 1) {
        const startDelay = w * (waveMs + gapMs);
        const applyWave = () => {
          callIf(ctx, 'applyTempEffect', {
            filter: 'retro_pixel',
            filterDurationMs: waveMs,
            pixelateLevel: level,
            pixelateDurationMs: waveMs,
          });
        };
        if (w === 0) applyWave();
        else scheduleStep(ctx, startDelay, applyWave);
      }
      return { ok: true, id: 37, handlerId: resolved.handlerId, waves, pixelateLevel: level, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #38 一生挚友！ (Friends Till The End!)：召唤 3 只原版蓝苍蝇（attack_fly）绕糖梅欢快飞舞 8 秒（大药丸 5 只 12 秒）
    38(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 5 : 3;
      const dur = h ? 12000 : 8000;
      const companions = [];
      for (let i = 0; i < count; i += 1) {
        callIf(ctx, 'spawnCompanion', 'attack_fly', {
          durationMs: dur,
          orbitAngle: (Math.PI * 2 * i) / count,
          orbitRadius: h ? 76 : 64,
          fromPill: true,
        });
        companions.push('attack_fly');
      }
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return { ok: true, id: 38, handlerId: resolved.handlerId, spawnedCompanions: companions, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #39 强效泻药 (X-Lax)：脚下冒出褐色打滑渍，糖梅惯性向前打滑一段刹车
    39(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'spawnPuddle', {
        kind: 'brown_slip',
        radius: h ? 94 : 66,
        isHorse: h,
        durationMs: h ? 8500 : 6500,
        fromPill: true,
      });
      callIf(ctx, 'startSlipSlide', { distance: h ? 220 : 145, durationMs: h ? 900 : 680, fromPill: true });
      callIf(ctx, 'applyTempEffect', { wobble: true, wobbleDurationMs: h ? 1400 : 950 });
      return { ok: true, id: 39, handlerId: resolved.handlerId, puddleKind: 'brown_slip', fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #40 有点不对劲… (Something's wrong...)：脚下渗出黑色粘稠焦油滩并冒黑泡，踩在上面移速变慢
    40(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 11000 : 8000;
      callIf(ctx, 'spawnPuddle', {
        kind: 'black_tar',
        radius: h ? 110 : 80,
        isHorse: h,
        durationMs: dur,
        slowZone: true,
        slowMultiplier: h ? 0.35 : 0.45,
        fromPill: true,
      });
      callIf(ctx, 'applyTempEffect', {
        speedMultiplier: h ? 0.35 : 0.45,
        speedDurationMs: Math.min(dur, 4500),
      });
      callIf(ctx, 'spawnParticles', 'shadow_burst', h ? 20 : 12);
      return { ok: true, id: 40, handlerId: resolved.handlerId, puddleKind: 'black_tar', fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #41 我好困… (I'm Drowsy...)：8 秒子弹时间（动作帧率、移动与泪弹 0.5× 慢动作，头顶飘 Zzz；大药丸 0.35× 12 秒）
    41(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      const scale = h ? 0.35 : 0.5;
      callIf(ctx, 'applyTempEffect', {
        speedMultiplier: scale,
        speedDurationMs: dur,
        timeScale: scale,
        timeScaleDurationMs: dur,
        overlayBadge: 'sleepy_zzz',
        overlayDurationMs: dur,
        overlayScale: h ? 1.35 : 1.0,
      });
      return { ok: true, id: 41, handlerId: resolved.handlerId, timeScale: scale, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #42 我好兴奋！！！ (I'm Excited!!!)：8 秒鬼畜加速（动作帧率、移动与弹跳 1.8× 狂飙抖动；大药丸 2.15× 12 秒）
    42(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 12000 : 8000;
      const scale = h ? 2.15 : 1.8;
      callIf(ctx, 'applyTempEffect', {
        speedMultiplier: scale,
        speedDurationMs: dur,
        timeScale: scale,
        timeScaleDurationMs: dur,
        shakeIntensity: h ? 3.8 : 2.2,
        shakeDurationMs: dur,
      });
      return { ok: true, id: 42, handlerId: resolved.handlerId, timeScale: scale, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #43 吞下！ (Gulp!)：将桌面当前闲置硬币一口吸干入账，满意打嗝
    43(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const collected = callIf(ctx, 'collectAllDesktopCoins') || 0;
      callIf(ctx, 'triggerExpression', 'happy_giggle', 2200);
      callIf(ctx, 'applyTempEffect', {
        scaleXMultiplier: h ? 1.24 : 1.15,
        scaleYMultiplier: h ? 1.24 : 1.15,
        scaleXYDurationMs: 650,
      });
      callIf(ctx, 'spawnShockwave', {
        color: '#facc15',
        fillColor: 'rgba(250, 204, 21, 0.16)',
        maxRadius: h ? 160 : 110,
        durationMs: 480,
        fromPill: true,
      });
      callIf(ctx, 'spawnParticles', 'stars', h ? 22 : 14);
      return { ok: true, id: 43, handlerId: resolved.handlerId, collectedCoins: collected, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #44 呕！ (Horf!)：播 pill_vomit，朝鼠标方向吐出一颗绿色抛物线吐根炸弹，落地炸绿烟（大药丸 3 颗扇形）
    44(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 3 : 1;
      callIf(ctx, 'fireTears', {
        pattern: 'pill_horf_ipecac',
        count,
        fromPill: true,
      });
      callIf(ctx, 'spawnParticles', 'vomit_rainbow', h ? 20 : 12);
      return { ok: true, id: 44, handlerId: resolved.handlerId, count, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #45 漫步阳光！ (Feels like I'm walking on sunshine!)：七彩彩虹跑马灯闪烁 7 秒，半空欢快摇摆（大药丸 10.5 秒）
    45(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const dur = h ? 10500 : 7000;
      callIf(ctx, 'applyTempEffect', {
        aura: 'rainbow_sunshine',
        auraDurationMs: dur,
        auraIntensity: h ? 1.65 : 1.0,
        filter: 'rainbow_cycle',
        filterDurationMs: dur,
        hoverLiftPx: h ? 28 : 18,
        hoverDurationMs: dur,
        wobble: true,
        wobbleDurationMs: dur,
        trailPreset: 'rainbow_sparkle',
        trailDurationMs: dur,
      });
      callIf(ctx, 'spawnParticles', 'confetti', h ? 28 : 18);
      return { ok: true, id: 45, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #46 反刍！ (Vurp!)：播 pill_vomit，在桌面重新吐出 1 颗随机新药丸（排除再抽到 #46 防套娃；大药丸吐大药丸）
    46(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const spawned = callIf(ctx, 'spawnPill', {
        colorId: h ? HORSE_PILL_COLOR_ID : null,
        excludeEffectIds: [46],
        source: 'pill_vurp',
        fromPill: true,
      });
      callIf(ctx, 'spawnParticles', 'vomit_rainbow', 14);
      return {
        ok: true,
        id: 46,
        handlerId: resolved.handlerId,
        excludedEffectIds: [46],
        spawnedPill: Boolean(spawned),
        fromPill: true,
        isHorse: h,
        sfxPlayed: sfxLog,
      };
    },

    // #47 弹速下降 (Shot Speed Down)：吹出一排慢悠悠漂浮滞空 4 秒的气泡状红泪弹（大药丸 8 颗 5.5 秒）
    47(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      callIf(ctx, 'fireTears', {
        pattern: 'pill_shot_speed_down_bubbles',
        count: h ? 8 : 5,
        lifetimeMs: h ? 5500 : 4000,
        fromPill: true,
      });
      return { ok: true, id: 47, handlerId: resolved.handlerId, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #48 弹速上升 (Shot Speed Up)：播 thumbs_up + pill_powerup_spewer，朝鼠标瞬间连射 4 发极速狙击红泪弹（大药丸 7 发）
    48(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const count = h ? 7 : 4;
      for (let i = 0; i < count; i += 1) {
        scheduleStep(ctx, i * 70, () => {
          callIf(ctx, 'fireTears', { pattern: 'pill_shot_speed_up_sniper', count: 1, fromPill: true });
        });
      }
      callIf(ctx, 'spawnParticles', 'stars', 14);
      return { ok: true, id: 48, handlerId: resolved.handlerId, shotCount: count, fromPill: true, isHorse: h, sfxPlayed: sfxLog };
    },

    // #49 实验性药丸 (Experimental Pill)：随机抽取 1 个正面特效 + 1 个负面整活同时叠加（排除 #46/#49 防套娃）
    49(resolved, ctx, sfxLog) {
      const h = Boolean(resolved.isHorse);
      emitStandardSfx(resolved, ctx, sfxLog);
      const posId = pickOne(EXPERIMENTAL_POSITIVE_POOL, ctx);
      const negId = pickOne(EXPERIMENTAL_NEGATIVE_POOL, ctx);
      const subCtx = Object.assign({}, ctx || {}, {
        // 子效果不再重复播放主吞服音，但放行传送/烟雾等关键动作音效（如继承 #31 ??? 短距闪现）
        playSfx(name, opts) {
          if (name === 'pill_teleport' || name === 'smoke_01') {
            sfxLog.push(name);
            callIf(ctx, 'playSfx', name, opts);
          }
        },
      });
      const colorId = h ? HORSE_PILL_COLOR_ID : 1;
      const posResolved = resolvePillConsumption({ colorId, effectId: posId });
      const negResolved = resolvePillConsumption({ colorId, effectId: negId });
      if (posResolved && typeof PILL_HANDLERS[posId] === 'function') {
        PILL_HANDLERS[posId](posResolved, subCtx, []);
      }
      if (negResolved && typeof PILL_HANDLERS[negId] === 'function') {
        PILL_HANDLERS[negId](negResolved, subCtx, []);
      }
      callIf(ctx, 'spawnParticles', 'confetti', h ? 26 : 18);
      return {
        ok: true,
        id: 49,
        handlerId: resolved.handlerId,
        combo: { positiveId: posId, negativeId: negId },
        fromPill: true,
        isHorse: h,
        sfxPlayed: sfxLog,
      };
    },
  });

  function hasDedicatedPillHandler(effectId) {
    const id = Number(effectId);
    return Number.isSafeInteger(id) && typeof PILL_HANDLERS[id] === 'function';
  }

  /**
   * 执行指定药丸的 1 对 1 专属处理器（支持传入 resolved 对象或纯 effectId）。
   */
  function executePillEffect(resolvedOrId, ctx = null, options = null) {
    let resolved = null;
    if (resolvedOrId && typeof resolvedOrId === 'object' && Number.isSafeInteger(Number(resolvedOrId.effectId !== undefined ? resolvedOrId.effectId : resolvedOrId.id))) {
      const eid = Number(resolvedOrId.effectId !== undefined ? resolvedOrId.effectId : resolvedOrId.id);
      const base = getPillEffect(eid);
      if (!base) return { ok: false, reason: 'unknown_pill_id', id: eid };
      resolved = Object.assign({}, resolvedOrId.isHorse ? applyHorsePillEnhancement(base) : base, resolvedOrId, {
        effectId: eid,
        handlerId: base.handlerId,
        fromPill: true,
      });
    } else {
      const eid = Number(resolvedOrId);
      const isHorse = Boolean(options && options.isHorse);
      resolved = resolvePillConsumption({
        colorId: isHorse ? HORSE_PILL_COLOR_ID : 1,
        effectId: eid,
      });
    }
    if (!resolved) {
      return { ok: false, reason: 'invalid_pill' };
    }
    const handler = PILL_HANDLERS[resolved.effectId];
    if (typeof handler !== 'function') {
      return { ok: false, reason: 'missing_handler', id: resolved.effectId };
    }
    const sfxLog = [];
    return handler(resolved, ctx || {}, sfxLog);
  }

  /**
   * 药丸临时状态/视觉特效管理器：
   *   - 统一托管临时缩放、XY 拉伸、移速倍率、时间流速、滤镜、马赛克像素化、倒立/镜像、气场、头顶贴纸、
   *     定身、摇晃、颤抖、悬空、尾迹、磁吸、晕眩画圈、受惊弹开与重踏；
   *   - 支持 applyPatch 局部叠加刷新与兼容 applyFromResolvedPill；
   *   - update(dtMs) 到期 100% 自动复原，reset() 原子清场零残留。
   */
  class PillTempEffectController {
    constructor() {
      this.reset();
    }

    reset() {
      this._scaleMultiplier = 1;
      this._scaleRemainingMs = 0;
      this._scaleXMultiplier = 1;
      this._scaleYMultiplier = 1;
      this._scaleXYRemainingMs = 0;
      this._speedMultiplier = 1;
      this._speedRemainingMs = 0;
      this._timeScale = 1;
      this._timeScaleRemainingMs = 0;
      this._filter = null;
      this._filterRemainingMs = 0;
      this._pixelateLevel = 0;
      this._pixelateRemainingMs = 0;
      this._aura = null;
      this._auraIntensity = 1;
      this._auraRemainingMs = 0;
      this._overlayBadge = null;
      this._overlayScale = 1;
      this._overlayRemainingMs = 0;
      this._frozen = false;
      this._freezeRemainingMs = 0;
      this._wobble = false;
      this._wobbleRemainingMs = 0;
      this._flipY = false;
      this._flipYRemainingMs = 0;
      this._flipX = false;
      this._flipXRemainingMs = 0;
      this._shakeIntensity = 0;
      this._shakeRemainingMs = 0;
      this._hoverLiftPx = 0;
      this._hoverRemainingMs = 0;
      this._trailPreset = null;
      this._trailRemainingMs = 0;
      this._attractMouse = false;
      this._attractRemainingMs = 0;
      this._dizzyOrbit = false;
      this._dizzyRemainingMs = 0;
      this._skittishOnClick = false;
      this._skittishRemainingMs = 0;
      this._heavyStomp = false;
      this._heavyStompRemainingMs = 0;
    }

    applyTempScale(multiplier, durationMs = 10000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(2.0, Math.max(0.3, multiplier))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10000;
      this._scaleMultiplier = m;
      this._scaleRemainingMs = dur;
    }

    applyTempSpeed(multiplier, durationMs = 8000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(2.4, Math.max(0.3, multiplier))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._speedMultiplier = m;
      this._speedRemainingMs = dur;
    }

    applyTempTimeScale(timeScale, durationMs = 8000) {
      const m =
        typeof timeScale === 'number' && Number.isFinite(timeScale)
          ? Math.min(2.4, Math.max(0.3, timeScale))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._timeScale = m;
      this._timeScaleRemainingMs = dur;
    }

    applyTempFilter(filterName, durationMs = 8000) {
      if (typeof filterName !== 'string' || filterName.trim().length === 0) return;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._filter = filterName.trim();
      this._filterRemainingMs = dur;
    }

    applyTempAura(auraName, durationMs = 8000, intensity = 1) {
      if (typeof auraName !== 'string' || !ALLOWED_PILL_AURA_SET.has(auraName.trim())) return;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._aura = auraName.trim();
      this._auraIntensity =
        typeof intensity === 'number' && Number.isFinite(intensity) && intensity > 0 ? Math.min(2.5, intensity) : 1;
      this._auraRemainingMs = dur;
    }

    applyTempFreeze(durationMs = 3500) {
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 3500;
      this._frozen = true;
      this._freezeRemainingMs = dur;
    }

    applyTempWobble(durationMs = 6000) {
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 6000;
      this._wobble = true;
      this._wobbleRemainingMs = dur;
    }

    applyPatch(patch) {
      if (!patch || typeof patch !== 'object') return false;
      if (Number.isFinite(patch.scaleMultiplier)) {
        this.applyTempScale(patch.scaleMultiplier, patch.scaleDurationMs || patch.durationMs || 10000);
      }
      if (Number.isFinite(patch.scaleXMultiplier) || Number.isFinite(patch.scaleYMultiplier)) {
        const dur = patch.scaleXYDurationMs || patch.durationMs || 3000;
        if (Number.isFinite(patch.scaleXMultiplier)) {
          this._scaleXMultiplier = Math.min(1.8, Math.max(0.5, patch.scaleXMultiplier));
        }
        if (Number.isFinite(patch.scaleYMultiplier)) {
          this._scaleYMultiplier = Math.min(1.8, Math.max(0.5, patch.scaleYMultiplier));
        }
        this._scaleXYRemainingMs = dur > 0 ? dur : 3000;
      }
      if (Number.isFinite(patch.speedMultiplier)) {
        this.applyTempSpeed(patch.speedMultiplier, patch.speedDurationMs || patch.durationMs || 8000);
      }
      if (Number.isFinite(patch.timeScale)) {
        this.applyTempTimeScale(patch.timeScale, patch.timeScaleDurationMs || patch.durationMs || 8000);
      }
      if (typeof patch.filter === 'string' && patch.filter.trim()) {
        this.applyTempFilter(patch.filter, patch.filterDurationMs || patch.durationMs || 6000);
      }
      if (Number.isFinite(patch.pixelateLevel) && patch.pixelateLevel > 0) {
        this._pixelateLevel = Math.min(16, Math.max(2, Math.round(patch.pixelateLevel)));
        this._pixelateRemainingMs = patch.pixelateDurationMs || patch.durationMs || 1500;
      }
      if (typeof patch.aura === 'string' && patch.aura.trim()) {
        this.applyTempAura(patch.aura, patch.auraDurationMs || patch.durationMs || 6000, patch.auraIntensity || 1);
      }
      if (typeof patch.overlayBadge === 'string' && patch.overlayBadge.trim()) {
        this._overlayBadge = patch.overlayBadge.trim();
        this._overlayScale =
          Number.isFinite(patch.overlayScale) && patch.overlayScale > 0 ? Math.min(2.2, patch.overlayScale) : 1;
        this._overlayRemainingMs = patch.overlayDurationMs || patch.durationMs || 6000;
      }
      if (patch.frozen === true) {
        this.applyTempFreeze(patch.freezeDurationMs || patch.durationMs || 3500);
      }
      if (patch.wobble === true) {
        this.applyTempWobble(patch.wobbleDurationMs || patch.durationMs || 6000);
      }
      if (patch.flipY === true) {
        this._flipY = true;
        this._flipYRemainingMs = patch.flipYDurationMs || patch.durationMs || 5000;
      }
      if (patch.flipX === true) {
        this._flipX = true;
        this._flipXRemainingMs = patch.flipXDurationMs || patch.durationMs || 5000;
      }
      if (Number.isFinite(patch.shakeIntensity) && patch.shakeIntensity > 0) {
        this._shakeIntensity = Math.min(12, patch.shakeIntensity);
        this._shakeRemainingMs = patch.shakeDurationMs || patch.durationMs || 2500;
      }
      if (Number.isFinite(patch.hoverLiftPx) && patch.hoverLiftPx > 0) {
        this._hoverLiftPx = Math.min(60, patch.hoverLiftPx);
        this._hoverRemainingMs = patch.hoverDurationMs || patch.durationMs || 6000;
      }
      if (typeof patch.trailPreset === 'string' && patch.trailPreset.trim()) {
        this._trailPreset = patch.trailPreset.trim();
        this._trailRemainingMs = patch.trailDurationMs || patch.durationMs || 6000;
      }
      if (patch.attractMouse === true) {
        this._attractMouse = true;
        this._attractRemainingMs = patch.attractDurationMs || patch.durationMs || 6000;
      }
      if (patch.dizzyOrbit === true) {
        this._dizzyOrbit = true;
        this._dizzyRemainingMs = patch.dizzyDurationMs || patch.durationMs || 6000;
      }
      if (patch.skittishOnClick === true) {
        this._skittishOnClick = true;
        this._skittishRemainingMs = patch.skittishDurationMs || patch.durationMs || 6000;
      }
      if (patch.heavyStomp === true) {
        this._heavyStomp = true;
        this._heavyStompRemainingMs = patch.heavyStompDurationMs || patch.durationMs || 10000;
      }
      return true;
    }

    applyFromResolvedPill(resolved) {
      if (!resolved || typeof resolved !== 'object') return false;
      if (resolved.aura && resolved.auraDurationMs > 0) {
        this.applyTempAura(resolved.aura, resolved.auraDurationMs, resolved.auraIntensity || 1);
      }
      const act = resolved.action;
      if (act && typeof act === 'object') {
        if (act.type === 'scale_temp') {
          this.applyTempScale(act.scaleMultiplier, act.durationMs);
          if (Number.isFinite(act.speedMultiplier)) {
            this.applyTempSpeed(act.speedMultiplier, act.durationMs);
          }
          if (act.heavyStomp) {
            this._heavyStomp = true;
            this._heavyStompRemainingMs = act.durationMs || 10000;
          }
        } else if (act.type === 'speed_temp') {
          this.applyTempSpeed(act.speedMultiplier, act.durationMs);
          if (Number.isFinite(act.timeScale)) {
            this.applyTempTimeScale(act.timeScale, act.durationMs);
          }
          if (act.filter) this.applyTempFilter(act.filter, act.durationMs);
          if (act.trailPreset) {
            this._trailPreset = act.trailPreset;
            this._trailRemainingMs = act.durationMs || 8000;
          }
          if (Number.isFinite(act.shakeIntensity) && act.shakeIntensity > 0) {
            this._shakeIntensity = act.shakeIntensity;
            this._shakeRemainingMs = act.durationMs || 8000;
          }
        } else if (act.type === 'filter_temp') {
          this.applyTempFilter(act.filter, act.waveDurationMs || act.durationMs);
          if (act.filter === 'retro_pixel') {
            this._pixelateLevel = act.isHorse ? 9 : 6;
            this._pixelateRemainingMs = act.waveDurationMs || 1500;
          }
        } else if (act.type === 'freeze_temp') {
          this.applyTempFreeze(act.durationMs);
          if (act.filter) this.applyTempFilter(act.filter, act.durationMs);
          if (Number.isFinite(act.shakeIntensity) && act.shakeIntensity > 0) {
            this._shakeIntensity = act.shakeIntensity;
            this._shakeRemainingMs = act.durationMs || 3500;
          }
        } else if (act.type === 'wobble_temp') {
          this.applyTempWobble(act.durationMs);
        }
      }
      return true;
    }

    update(dtMs) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      if (this._scaleRemainingMs > 0) {
        this._scaleRemainingMs -= dtMs;
        if (this._scaleRemainingMs <= 0) {
          this._scaleRemainingMs = 0;
          this._scaleMultiplier = 1;
        }
      }
      if (this._scaleXYRemainingMs > 0) {
        this._scaleXYRemainingMs -= dtMs;
        if (this._scaleXYRemainingMs <= 0) {
          this._scaleXYRemainingMs = 0;
          this._scaleXMultiplier = 1;
          this._scaleYMultiplier = 1;
        }
      }
      if (this._speedRemainingMs > 0) {
        this._speedRemainingMs -= dtMs;
        if (this._speedRemainingMs <= 0) {
          this._speedRemainingMs = 0;
          this._speedMultiplier = 1;
        }
      }
      if (this._timeScaleRemainingMs > 0) {
        this._timeScaleRemainingMs -= dtMs;
        if (this._timeScaleRemainingMs <= 0) {
          this._timeScaleRemainingMs = 0;
          this._timeScale = 1;
        }
      }
      if (this._filterRemainingMs > 0) {
        this._filterRemainingMs -= dtMs;
        if (this._filterRemainingMs <= 0) {
          this._filterRemainingMs = 0;
          this._filter = null;
        }
      }
      if (this._pixelateRemainingMs > 0) {
        this._pixelateRemainingMs -= dtMs;
        if (this._pixelateRemainingMs <= 0) {
          this._pixelateRemainingMs = 0;
          this._pixelateLevel = 0;
        }
      }
      if (this._auraRemainingMs > 0) {
        this._auraRemainingMs -= dtMs;
        if (this._auraRemainingMs <= 0) {
          this._auraRemainingMs = 0;
          this._aura = null;
          this._auraIntensity = 1;
        }
      }
      if (this._overlayRemainingMs > 0) {
        this._overlayRemainingMs -= dtMs;
        if (this._overlayRemainingMs <= 0) {
          this._overlayRemainingMs = 0;
          this._overlayBadge = null;
          this._overlayScale = 1;
        }
      }
      if (this._freezeRemainingMs > 0) {
        this._freezeRemainingMs -= dtMs;
        if (this._freezeRemainingMs <= 0) {
          this._freezeRemainingMs = 0;
          this._frozen = false;
        }
      }
      if (this._wobbleRemainingMs > 0) {
        this._wobbleRemainingMs -= dtMs;
        if (this._wobbleRemainingMs <= 0) {
          this._wobbleRemainingMs = 0;
          this._wobble = false;
        }
      }
      if (this._flipYRemainingMs > 0) {
        this._flipYRemainingMs -= dtMs;
        if (this._flipYRemainingMs <= 0) {
          this._flipYRemainingMs = 0;
          this._flipY = false;
        }
      }
      if (this._flipXRemainingMs > 0) {
        this._flipXRemainingMs -= dtMs;
        if (this._flipXRemainingMs <= 0) {
          this._flipXRemainingMs = 0;
          this._flipX = false;
        }
      }
      if (this._shakeRemainingMs > 0) {
        this._shakeRemainingMs -= dtMs;
        if (this._shakeRemainingMs <= 0) {
          this._shakeRemainingMs = 0;
          this._shakeIntensity = 0;
        }
      }
      if (this._hoverRemainingMs > 0) {
        this._hoverRemainingMs -= dtMs;
        if (this._hoverRemainingMs <= 0) {
          this._hoverRemainingMs = 0;
          this._hoverLiftPx = 0;
        }
      }
      if (this._trailRemainingMs > 0) {
        this._trailRemainingMs -= dtMs;
        if (this._trailRemainingMs <= 0) {
          this._trailRemainingMs = 0;
          this._trailPreset = null;
        }
      }
      if (this._attractRemainingMs > 0) {
        this._attractRemainingMs -= dtMs;
        if (this._attractRemainingMs <= 0) {
          this._attractRemainingMs = 0;
          this._attractMouse = false;
        }
      }
      if (this._dizzyRemainingMs > 0) {
        this._dizzyRemainingMs -= dtMs;
        if (this._dizzyRemainingMs <= 0) {
          this._dizzyRemainingMs = 0;
          this._dizzyOrbit = false;
        }
      }
      if (this._skittishRemainingMs > 0) {
        this._skittishRemainingMs -= dtMs;
        if (this._skittishRemainingMs <= 0) {
          this._skittishRemainingMs = 0;
          this._skittishOnClick = false;
        }
      }
      if (this._heavyStompRemainingMs > 0) {
        this._heavyStompRemainingMs -= dtMs;
        if (this._heavyStompRemainingMs <= 0) {
          this._heavyStompRemainingMs = 0;
          this._heavyStomp = false;
        }
      }
    }

    getState() {
      return {
        scaleMultiplier: this._scaleMultiplier,
        scaleRemainingMs: this._scaleRemainingMs,
        scaleXMultiplier: this._scaleXMultiplier,
        scaleYMultiplier: this._scaleYMultiplier,
        scaleXYRemainingMs: this._scaleXYRemainingMs,
        speedMultiplier: this._speedMultiplier,
        speedRemainingMs: this._speedRemainingMs,
        timeScale: this._timeScale,
        timeScaleRemainingMs: this._timeScaleRemainingMs,
        filter: this._filter,
        filterRemainingMs: this._filterRemainingMs,
        pixelateLevel: this._pixelateLevel,
        pixelateRemainingMs: this._pixelateRemainingMs,
        aura: this._aura,
        auraIntensity: this._auraIntensity,
        auraRemainingMs: this._auraRemainingMs,
        overlayBadge: this._overlayBadge,
        overlayScale: this._overlayScale,
        overlayRemainingMs: this._overlayRemainingMs,
        frozen: this._frozen,
        freezeRemainingMs: this._freezeRemainingMs,
        wobble: this._wobble,
        wobbleRemainingMs: this._wobbleRemainingMs,
        flipY: this._flipY,
        flipYRemainingMs: this._flipYRemainingMs,
        flipX: this._flipX,
        flipXRemainingMs: this._flipXRemainingMs,
        shakeIntensity: this._shakeIntensity,
        shakeRemainingMs: this._shakeRemainingMs,
        hoverLiftPx: this._hoverLiftPx,
        hoverRemainingMs: this._hoverRemainingMs,
        trailPreset: this._trailPreset,
        trailRemainingMs: this._trailRemainingMs,
        attractMouse: this._attractMouse,
        attractRemainingMs: this._attractRemainingMs,
        dizzyOrbit: this._dizzyOrbit,
        dizzyRemainingMs: this._dizzyRemainingMs,
        skittishOnClick: this._skittishOnClick,
        skittishRemainingMs: this._skittishRemainingMs,
        heavyStomp: this._heavyStomp,
        heavyStompRemainingMs: this._heavyStompRemainingMs,
      };
    }
  }

  return {
    PILL_EFFECT_MIN_ID,
    PILL_EFFECT_MAX_ID,
    TOTAL_PILL_EFFECT_COUNT,
    REGULAR_PILL_COLOR_COUNT,
    GOLD_PILL_COLOR_ID,
    HORSE_PILL_COLOR_ID,
    TOTAL_PILL_COLOR_COUNT,
    GOLD_PILL_WEIGHT,
    HORSE_PILL_WEIGHT,
    GOLD_PILL_BURST_MIN_COUNT,
    GOLD_PILL_BURST_MAX_COUNT,
    GOLD_PILL_BURST_INTERVAL_MS,
    GOLD_PILL_SURVIVE_RATE,
    GOLD_PILL_MAX_USES,
    ALL_PILL_EFFECT_IDS,
    ALLOWED_PILL_AURAS,
    PILLS_WITH_EXPLICIT_AURA,
    PILL_NEW_SFX_SLOTS,
    EXPERIMENTAL_POSITIVE_POOL,
    EXPERIMENTAL_NEGATIVE_POOL,
    PILL_EFFECT_TABLE,
    PILL_HANDLERS,
    getPillEffect,
    getPillDisplayName,
    hasDedicatedPillHandler,
    isPillAuraExplicitlyAllowed,
    drawPillAppearance,
    drawPillEffectId,
    evaluateGoldPillSwallow,
    buildGoldPillBurstQueue,
    applyHorsePillEnhancement,
    resolvePillConsumption,
    executePillEffect,
    PillBurstRunner,
    PillTempEffectController,
  };
});
