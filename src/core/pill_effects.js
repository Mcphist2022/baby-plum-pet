/**
 * 糖梅宝宝桌宠 · 50 种药丸效果引擎、金药丸连吃规则与大药丸强化机制（v1.0.2 Batch 4A）
 *
 * 单一职责：
 *   1. 完整覆盖《以撒的结合：忏悔》全部 50 种药丸效果（id 0..49，与 pocket_catalog.json 官中标题一一对应）：
 *      - 强制标记极性 polarity（'positive' | 'negative' | 'neutral'）；
 *      - 全部桌宠反馈幽默贴梗、绝对安全且 100% 自动复原（不永久扣属性、不破坏存档缩放/皮肤）；
 *      - 全部衍生动作/硬币/特效均强制携带 fromPill: true，杜绝二次进入掉落轮盘套娃；
 *      - 满币/满状态时仍可正常吞服并点亮图鉴。
 *   2. 金药丸（colorId = 14）：默认 80% 留场可再吃 / 20% 吃完消失，单颗硬上限 10 次防死循环，
 *      每次吞服随机抽 1 个效果并同时点亮 #14 外形与对应效果 ID。
 *   3. 大药丸（colorId = 15）：数值类奖励 2×、视觉缩放/气场时长与强度更夸张、音效切换为
 *      thumbs_up_amplified / thumbs_down_amplified / fart_mega，点亮 #15 外形与对应效果 ID。
 *   4. 抽取纯函数：金药丸 5% + 大药丸 8% + 常规 13 色均匀瓜分 87%。
 *   5. 提供 PillTempEffectController 管理临时缩放/移速/滤镜/气场/定身/摇晃，支持覆盖刷新与到期 100% 自动复原。
 *
 * 禁止：
 *   - 禁止操作 Electron / DOM / Canvas / fs。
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

  function clamp01(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0.5;
    return Math.min(0.999999, Math.max(0, n));
  }

  function defEffect({
    id,
    key,
    name_en,
    name_zh,
    polarity,
    sfx,
    horseSfx,
    feedbackText,
    reward = null,
    action = null,
    aura = null,
    auraDurationMs = 0,
    particlePreset = 'stars',
  }) {
    const frozenAction = action ? Object.freeze(Object.assign({}, action, { fromPill: true })) : null;
    const frozenReward = reward ? Object.freeze(Object.assign({}, reward)) : null;
    return Object.freeze({
      id,
      key,
      name_en,
      name_zh,
      polarity,
      sfx,
      horseSfx,
      feedbackText,
      reward: frozenReward,
      action: frozenAction,
      aura,
      auraDurationMs,
      particlePreset,
      fromPill: true,
    });
  }

  /**
   * 全部 50 种药丸效果映射表（id 0..49，与官中 pocket_catalog.json 逐项对齐）。
   */
  const PILL_EFFECT_TABLE = Object.freeze({
    0: defEffect({
      id: 0,
      key: 'bad_gas',
      name_en: 'Bad Gas',
      name_zh: '剧毒臭屁',
      polarity: 'positive',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      feedbackText: '放了个绿烟响屁！活力+8',
      reward: { vitality: 8 },
      action: { type: 'aura', aura: 'toxic_gas', durationMs: 5000 },
      aura: 'toxic_gas',
      auraDurationMs: 5000,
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
      feedbackText: '天旋地转！眼冒金星 6s',
      action: { type: 'expression', expressionId: 'shy_pout', durationMs: 2400 },
      aura: 'bad_trip',
      auraDurationMs: 6000,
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
      feedbackText: '魂心护体！活力+20',
      reward: { vitality: 20 },
      action: { type: 'aura', aura: 'shield_ring', durationMs: 8000 },
      aura: 'shield_ring',
      auraDurationMs: 8000,
      particlePreset: 'stars',
    }),
    3: defEffect({
      id: 3,
      key: 'bombs_are_key',
      name_en: 'Bombs are Key',
      name_zh: '炸弹变钥匙',
      polarity: 'neutral',
      sfx: 'moms_random_pill',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '叮当！获得 +1 钥匙',
      reward: { keys: 1 },
      action: { type: 'aura', aura: 'golden', durationMs: 4000 },
      aura: 'golden',
      auraDurationMs: 4000,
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
      feedbackText: '屁股喷火！原地弹跳逃窜！',
      action: { type: 'pill_skill', skill: 'bounce', durationMs: 1800 },
      aura: 'blood_rage',
      auraDurationMs: 5000,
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
      feedbackText: '红心满格！活力瞬间回满',
      reward: { vitality: 100, fullness: 30, mood: 20 },
      action: { type: 'aura', aura: 'holy', durationMs: 6000 },
      aura: 'holy',
      auraDurationMs: 6000,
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
      feedbackText: '哎呀漏气了！委屈趴一会儿',
      action: { type: 'expression', expressionId: 'sleepy_chill', durationMs: 2200 },
      aura: 'void_rift',
      auraDurationMs: 5000,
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
      feedbackText: '红心容器+1！活力+25 饱腹+15',
      reward: { vitality: 25, fullness: 15 },
      action: { type: 'aura', aura: 'holy', durationMs: 5000 },
      aura: 'holy',
      auraDurationMs: 5000,
      particlePreset: 'hearts',
    }),
    8: defEffect({
      id: 8,
      key: 'i_found_pills',
      name_en: 'I Found Pills',
      name_zh: '我找到枚怪药',
      polarity: 'neutral',
      sfx: 'pill_gulp',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '…然后一口吞了下去（做鬼脸 6s）',
      action: { type: 'expression', expressionId: 'happy_giggle', durationMs: 3000 },
      aura: 'goofy_face',
      auraDurationMs: 6000,
      particlePreset: 'confetti',
    }),
    9: defEffect({
      id: 9,
      key: 'puberty',
      name_en: 'Puberty',
      name_zh: '青春期',
      polarity: 'neutral',
      sfx: 'moms_random_pill',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '长大了！经验+12 微微长高 8s',
      reward: { xp: 12 },
      action: { type: 'scale_temp', scaleMultiplier: 1.15, durationMs: 8000 },
      aura: 'holy',
      auraDurationMs: 8000,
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
      feedbackText: '召唤环绕小苍蝇护卫 10s！心情+15',
      reward: { mood: 15 },
      action: { type: 'aura', aura: 'pretty_fly', durationMs: 10000 },
      aura: 'pretty_fly',
      auraDurationMs: 10000,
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
      feedbackText: '手变短了！委屈鼓脸 5s',
      action: { type: 'expression', expressionId: 'shy_pout', durationMs: 2000 },
      aura: 'stone',
      auraDurationMs: 5000,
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
      feedbackText: '射程飙升！旋风转圈庆祝',
      reward: { xp: 8 },
      action: { type: 'pill_skill', skill: 'spin' },
      aura: 'purple_homing',
      auraDurationMs: 6000,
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
      feedbackText: '慢动作散步 0.65x (8s)',
      action: { type: 'speed_temp', speedMultiplier: 0.65, durationMs: 8000 },
      aura: 'stone',
      auraDurationMs: 8000,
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
      feedbackText: '疾风小梅！加速 1.45x (8s)',
      reward: { vitality: 10 },
      action: { type: 'speed_temp', speedMultiplier: 1.45, durationMs: 8000 },
      aura: 'golden',
      auraDurationMs: 8000,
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
      feedbackText: '泪腺放假 5s…打个哈欠',
      action: { type: 'expression', expressionId: 'sleepy_chill', durationMs: 2200 },
      aura: 'moon',
      auraDurationMs: 5000,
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
      feedbackText: '弹幕连发！心情+12',
      reward: { mood: 12 },
      action: { type: 'pill_skill', skill: 'spin' },
      aura: 'holy',
      auraDurationMs: 6000,
      particlePreset: 'star_shower',
    }),
    17: defEffect({
      id: 17,
      key: 'luck_down',
      name_en: 'Luck Down',
      name_zh: '运气下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '乌云盖顶 5s（不扣真实幸运）',
      action: { type: 'expression', expressionId: 'shy_pout', durationMs: 2000 },
      aura: 'void_rift',
      auraDurationMs: 5000,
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
      feedbackText: '幸运+1！闪亮四叶草光环',
      reward: { dailyLuck: 1, mood: 10 },
      action: { type: 'aura', aura: 'golden', durationMs: 8000 },
      aura: 'golden',
      auraDurationMs: 8000,
      particlePreset: 'star_shower',
    }),
    19: defEffect({
      id: 19,
      key: 'telepills',
      name_en: 'Telepills',
      name_zh: '传送胶囊',
      polarity: 'neutral',
      sfx: 'moms_random_pill',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '咻！随机瞬移到桌面新位置',
      action: { type: 'teleport_random' },
      aura: 'purple_homing',
      auraDurationMs: 4000,
      particlePreset: 'stars',
    }),
    20: defEffect({
      id: 20,
      key: '48_hour_energy',
      name_en: '48 Hour Energy!',
      name_zh: '48小时能量！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '电量拉满！活力+35 经验+12',
      reward: { vitality: 35, xp: 12 },
      action: { type: 'aura', aura: 'golden', durationMs: 8000 },
      aura: 'golden',
      auraDurationMs: 8000,
      particlePreset: 'star_shower',
    }),
    21: defEffect({
      id: 21,
      key: 'hematemesis',
      name_en: 'Hematemesis',
      name_zh: '呕血',
      polarity: 'neutral',
      sfx: 'pill_vomit',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '噗哇！吐出一堆红心彩粒',
      reward: { fullness: 15 },
      action: { type: 'expression', expressionId: 'shy_pout', durationMs: 2200 },
      aura: 'blood_rage',
      auraDurationMs: 5000,
      particlePreset: 'vomit_rainbow',
    }),
    22: defEffect({
      id: 22,
      key: 'paralysis',
      name_en: 'Paralysis',
      name_zh: '麻痹',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '原地石化定身 3s！（到期自动解冻）',
      action: { type: 'freeze_temp', durationMs: 3000 },
      aura: 'stone',
      auraDurationMs: 3000,
      particlePreset: 'scatter',
    }),
    23: defEffect({
      id: 23,
      key: 'i_can_see_forever',
      name_en: 'I can see forever!',
      name_zh: '我能永远看清！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '发现隐藏房私房钱！+2¢ 经验+10',
      reward: { coins: 2, xp: 10 },
      action: { type: 'aura', aura: 'holy', durationMs: 8000 },
      aura: 'holy',
      auraDurationMs: 8000,
      particlePreset: 'star_shower',
    }),
    24: defEffect({
      id: 24,
      key: 'pheromones',
      name_en: 'Pheromones',
      name_zh: '信息素',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '粉色魅惑爱心冒泡泡！心情+20',
      reward: { mood: 20 },
      action: { type: 'aura', aura: 'pink_charm', durationMs: 8000 },
      aura: 'pink_charm',
      auraDurationMs: 8000,
      particlePreset: 'hearts',
    }),
    25: defEffect({
      id: 25,
      key: 'amnesia',
      name_en: 'Amnesia',
      name_zh: '失忆症',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '我是谁我在哪？头顶问号发呆 6s',
      action: { type: 'expression', expressionId: 'peek_look', durationMs: 2600 },
      aura: 'moon',
      auraDurationMs: 6000,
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
      feedbackText: '酸爽柠檬金光浴！+2¢ 心情+10',
      reward: { coins: 2, mood: 10 },
      action: { type: 'aura', aura: 'lemon_glow', durationMs: 8000 },
      aura: 'lemon_glow',
      auraDurationMs: 8000,
      particlePreset: 'confetti',
    }),
    27: defEffect({
      id: 27,
      key: 'r_u_a_wizard',
      name_en: 'R U A Wizard?',
      name_zh: '你是巫师吗？',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '头晕歪斜走斜线 8s！',
      action: { type: 'wobble_temp', durationMs: 8000 },
      aura: 'purple_homing',
      auraDurationMs: 8000,
      particlePreset: 'stars',
    }),
    28: defEffect({
      id: 28,
      key: 'percs',
      name_en: 'Percs!',
      name_zh: '止痛药！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '神清气爽护盾！活力+20 心情+10',
      reward: { vitality: 20, mood: 10 },
      action: { type: 'aura', aura: 'shield_ring', durationMs: 8000 },
      aura: 'shield_ring',
      auraDurationMs: 8000,
      particlePreset: 'hearts',
    }),
    29: defEffect({
      id: 29,
      key: 'addicted',
      name_en: 'Addicted!',
      name_zh: '上瘾！',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '抖个不停！暗红特效 6s',
      action: { type: 'wobble_temp', durationMs: 6000 },
      aura: 'devil',
      auraDurationMs: 6000,
      particlePreset: 'shadow_burst',
    }),
    30: defEffect({
      id: 30,
      key: 're_lax',
      name_en: 'Re-Lax',
      name_zh: '放-松',
      polarity: 'neutral',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      feedbackText: '噗噗噗～彻底放松了！',
      reward: { fullness: 10 },
      action: { type: 'expression', expressionId: 'squint_smile', durationMs: 2400 },
      aura: 'toxic_gas',
      auraDurationMs: 5000,
      particlePreset: 'green_gas',
    }),
    31: defEffect({
      id: 31,
      key: 'question_marks',
      name_en: '???',
      name_zh: '???',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '迷宫诅咒！随机瞬移并蒙上迷雾 6s',
      action: { type: 'teleport_random' },
      aura: 'dark_eclipse',
      auraDurationMs: 6000,
      particlePreset: 'shadow_burst',
    }),
    32: defEffect({
      id: 32,
      key: 'one_makes_you_larger',
      name_en: 'One makes you larger',
      name_zh: '变大胶囊',
      polarity: 'neutral',
      sfx: 'powerup_1',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '巨型糖梅 1.4x (10s，到期自动还原)',
      action: { type: 'scale_temp', scaleMultiplier: 1.4, durationMs: 10000 },
      aura: 'golden',
      auraDurationMs: 10000,
      particlePreset: 'stars',
    }),
    33: defEffect({
      id: 33,
      key: 'one_makes_you_small',
      name_en: 'One makes you small',
      name_zh: '变小胶囊',
      polarity: 'neutral',
      sfx: 'pill_gulp',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '迷你糖梅 0.68x (10s，到期自动还原)',
      action: { type: 'scale_temp', scaleMultiplier: 0.68, durationMs: 10000 },
      aura: 'holy',
      auraDurationMs: 10000,
      particlePreset: 'stars',
    }),
    34: defEffect({
      id: 34,
      key: 'infested_excl',
      name_en: 'Infested!',
      name_zh: '大量滋生！',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '蓝蜘蛛小队出动！+2¢ 经验+8',
      reward: { coins: 2, xp: 8 },
      action: { type: 'aura', aura: 'pretty_fly', durationMs: 7000 },
      aura: 'pretty_fly',
      auraDurationMs: 7000,
      particlePreset: 'confetti',
    }),
    35: defEffect({
      id: 35,
      key: 'infested_quest',
      name_en: 'Infested?',
      name_zh: '大量滋生？',
      polarity: 'positive',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '蜘蛛蹦迪派对！+2¢ 心情+10',
      reward: { coins: 2, mood: 10 },
      action: { type: 'aura', aura: 'pretty_fly', durationMs: 7000 },
      aura: 'pretty_fly',
      auraDurationMs: 7000,
      particlePreset: 'confetti',
    }),
    36: defEffect({
      id: 36,
      key: 'power_pill',
      name_en: 'Power Pill!',
      name_zh: '大力丸！',
      polarity: 'positive',
      sfx: 'powerup_1',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '吃豆人无敌冲撞！活力+15',
      reward: { vitality: 15 },
      action: { type: 'chariot_dash', skill: 'bounce', durationMs: 2200 },
      aura: 'golden',
      auraDurationMs: 8000,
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
      feedbackText: '8-Bit 复古像素滤镜 8s！',
      action: { type: 'filter_temp', filter: 'retro_pixel', durationMs: 8000 },
      aura: 'retro_pixel',
      auraDurationMs: 8000,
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
      feedbackText: '3 只好友苍蝇绕圈贴贴！心情+20',
      reward: { mood: 20, xp: 10 },
      action: { type: 'aura', aura: 'pretty_fly', durationMs: 10000 },
      aura: 'pretty_fly',
      auraDurationMs: 10000,
      particlePreset: 'hearts',
    }),
    39: defEffect({
      id: 39,
      key: 'x_lax',
      name_en: 'X-Lax',
      name_zh: '泻药',
      polarity: 'negative',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      feedbackText: '滑溜溜加速窜逃 6s！',
      action: { type: 'speed_temp', speedMultiplier: 1.3, durationMs: 6000 },
      aura: 'toxic_gas',
      auraDurationMs: 6000,
      particlePreset: 'green_gas',
    }),
    40: defEffect({
      id: 40,
      key: 'somethings_wrong',
      name_en: "Something's wrong...",
      name_zh: '哪里不对…',
      polarity: 'positive',
      sfx: 'fart',
      horseSfx: 'fart_mega',
      feedbackText: '脚下冒出黑泥减速阵！大坐演出',
      reward: { xp: 10 },
      action: { type: 'pill_skill', skill: 'slam' },
      aura: 'dark_eclipse',
      auraDurationMs: 6000,
      particlePreset: 'shadow_burst',
    }),
    41: defEffect({
      id: 41,
      key: 'im_drowsy',
      name_en: "I'm Drowsy...",
      name_zh: '好困…',
      polarity: 'neutral',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '慢悠悠打盹 0.55x (9s) · 活力+10',
      reward: { vitality: 10 },
      action: { type: 'speed_temp', speedMultiplier: 0.55, durationMs: 9000 },
      aura: 'moon',
      auraDurationMs: 9000,
      particlePreset: 'stars',
    }),
    42: defEffect({
      id: 42,
      key: 'im_excited',
      name_en: "I'm Excited!!!",
      name_zh: '好兴奋！！！',
      polarity: 'neutral',
      sfx: 'thumbs_up',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '高速蹦迪模式 1.6x (9s)！心情+15',
      reward: { mood: 15 },
      action: { type: 'speed_temp', speedMultiplier: 1.6, durationMs: 9000 },
      aura: 'dark_lightning',
      auraDurationMs: 9000,
      particlePreset: 'confetti',
    }),
    43: defEffect({
      id: 43,
      key: 'gulp',
      name_en: 'Gulp!',
      name_zh: '咕噜！',
      polarity: 'positive',
      sfx: 'pill_gulp',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '一口闷掉饰品！饱腹+30 +2¢',
      reward: { fullness: 30, coins: 2 },
      action: { type: 'expression', expressionId: 'happy_giggle', durationMs: 2200 },
      aura: 'golden',
      auraDurationMs: 5000,
      particlePreset: 'hearts',
    }),
    44: defEffect({
      id: 44,
      key: 'horf',
      name_en: 'Horf!',
      name_zh: '呕！',
      polarity: 'neutral',
      sfx: 'pill_vomit',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '呕！喷出彩虹易爆弹演出！',
      action: { type: 'pill_skill', skill: 'slam' },
      aura: 'toxic_gas',
      auraDurationMs: 4000,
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
      feedbackText: '七彩彩虹无敌闪耀 10s！心情+25',
      reward: { vitality: 20, mood: 25 },
      action: { type: 'aura', aura: 'rainbow_sunshine', durationMs: 10000 },
      aura: 'rainbow_sunshine',
      auraDurationMs: 10000,
      particlePreset: 'star_shower',
    }),
    46: defEffect({
      id: 46,
      key: 'vurp',
      name_en: 'Vurp!',
      name_zh: '嗝！',
      polarity: 'positive',
      sfx: 'pill_gulp',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '打了个饱嗝吐出 +3¢！饱腹+15',
      reward: { fullness: 15, coins: 3 },
      action: { type: 'expression', expressionId: 'happy_tilt', durationMs: 2200 },
      aura: 'holy',
      auraDurationMs: 5000,
      particlePreset: 'confetti',
    }),
    47: defEffect({
      id: 47,
      key: 'shot_speed_down',
      name_en: 'Shot Speed Down',
      name_zh: '弹速下降',
      polarity: 'negative',
      sfx: 'thumbs_down',
      horseSfx: 'thumbs_down_amplified',
      feedbackText: '眼泪慢吞吞飘在空中 5s',
      action: { type: 'expression', expressionId: 'sleepy_chill', durationMs: 2000 },
      aura: 'moon',
      auraDurationMs: 5000,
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
      feedbackText: '嗖嗖超音速弹幕！经验+10',
      reward: { xp: 10 },
      action: { type: 'pill_skill', skill: 'bounce', durationMs: 1800 },
      aura: 'golden',
      auraDurationMs: 6000,
      particlePreset: 'stars',
    }),
    49: defEffect({
      id: 49,
      key: 'experimental_pill',
      name_en: 'Experimental Pill',
      name_zh: '实验性胶囊',
      polarity: 'neutral',
      sfx: 'moms_random_pill',
      horseSfx: 'thumbs_up_amplified',
      feedbackText: '随机实验成功！+2¢ 幸运+1 经验+10',
      reward: { coins: 2, dailyLuck: 1, xp: 10 },
      action: { type: 'scale_temp', scaleMultiplier: 1.2, durationMs: 8000 },
      aura: 'rainbow_sunshine',
      auraDurationMs: 8000,
      particlePreset: 'confetti',
    }),
  });

  function getPillEffect(effectId) {
    const id = Number(effectId);
    if (!Number.isSafeInteger(id) || id < PILL_EFFECT_MIN_ID || id > PILL_EFFECT_MAX_ID) return null;
    return PILL_EFFECT_TABLE[id] || null;
  }

  /**
   * 药丸外观抽取纯函数：金药丸约 5%、大药丸约 8%、常规 13 色均匀瓜分剩余 87%。
   * @param {() => number} [random=Math.random]
   * @param {{ goldWeight?: number, horseWeight?: number }} [options]
   */
  function drawPillAppearance(random = Math.random, options = null) {
    const rand = typeof random === 'function' ? random : Math.random;
    const goldWeight =
      options && typeof options.goldWeight === 'number' && Number.isFinite(options.goldWeight)
        ? Math.min(1, Math.max(0, options.goldWeight))
        : GOLD_PILL_WEIGHT;
    const horseWeight =
      options && typeof options.horseWeight === 'number' && Number.isFinite(options.horseWeight)
        ? Math.min(1 - goldWeight, Math.max(0, options.horseWeight))
        : HORSE_PILL_WEIGHT;

    const r = clamp01(rand());
    if (r < goldWeight) {
      return {
        colorId: GOLD_PILL_COLOR_ID,
        tier: 'gold',
        isGold: true,
        isHorse: false,
        visualColorId: GOLD_PILL_COLOR_ID,
        roll: r,
      };
    }
    if (r < goldWeight + horseWeight) {
      const sub = horseWeight > 0 ? (r - goldWeight) / horseWeight : 0;
      const visualColorId = 1 + Math.min(REGULAR_PILL_COLOR_COUNT - 1, Math.floor(sub * REGULAR_PILL_COLOR_COUNT));
      return {
        colorId: HORSE_PILL_COLOR_ID,
        tier: 'horse',
        isGold: false,
        isHorse: true,
        visualColorId,
        roll: r,
      };
    }
    const regularSpan = Math.max(1e-6, 1 - goldWeight - horseWeight);
    const sub = (r - (goldWeight + horseWeight)) / regularSpan;
    const regularColorId = 1 + Math.min(REGULAR_PILL_COLOR_COUNT - 1, Math.floor(sub * REGULAR_PILL_COLOR_COUNT));
    return {
      colorId: regularColorId,
      tier: 'regular',
      isGold: false,
      isHorse: false,
      visualColorId: regularColorId,
      roll: r,
    };
  }

  /**
   * 均匀随机抽取 0..49 药丸效果 ID。
   * @param {() => number} [random=Math.random]
   * @returns {number}
   */
  function drawPillEffectId(random = Math.random) {
    const rand = typeof random === 'function' ? random : Math.random;
    const r = clamp01(rand());
    return Math.min(PILL_EFFECT_MAX_ID, Math.floor(r * TOTAL_PILL_EFFECT_COUNT));
  }

  /**
   * 金药丸连续吞服存活纯函数：默认 80% 留场可再吃、20% 吃完消失，单颗硬上限 10 次防死循环。
   * @param {{ usesSoFar?: number, random?: () => number, surviveRate?: number, maxUses?: number }} [options]
   */
  function evaluateGoldPillSwallow(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const usesSoFar =
      typeof opts.usesSoFar === 'number' && Number.isFinite(opts.usesSoFar) && opts.usesSoFar >= 0
        ? Math.floor(opts.usesSoFar)
        : 0;
    const surviveRate =
      typeof opts.surviveRate === 'number' && Number.isFinite(opts.surviveRate)
        ? Math.min(1, Math.max(0, opts.surviveRate))
        : GOLD_PILL_SURVIVE_RATE;
    const maxUses =
      typeof opts.maxUses === 'number' && Number.isFinite(opts.maxUses) && opts.maxUses >= 1
        ? Math.floor(opts.maxUses)
        : GOLD_PILL_MAX_USES;
    const rand = typeof opts.random === 'function' ? opts.random : Math.random;

    const usesAfter = usesSoFar + 1;
    if (usesAfter >= maxUses) {
      return {
        survives: false,
        consumed: true,
        capped: true,
        usesAfter,
        remainingMax: 0,
        roll: -1,
      };
    }

    const r = clamp01(rand());
    const survives = r < surviveRate;
    return {
      survives,
      consumed: !survives,
      capped: false,
      usesAfter,
      remainingMax: survives ? maxUses - usesAfter : 0,
      roll: r,
    };
  }

  /**
   * 大药丸（colorId = 15）强化纯函数：
   *   - 数值类奖励 2×；
   *   - 视觉缩放/移速/气场时长与强度更夸张；
   *   - 音效切为 amplified / fart_mega；
   *   - 全链路保留 fromPill: true。
   * @param {object} baseEffect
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
        next.durationMs = Math.round(next.durationMs * 1.5);
      }
      if (next.type === 'scale_temp' && typeof next.scaleMultiplier === 'number') {
        if (next.scaleMultiplier >= 1) {
          next.scaleMultiplier = Number(Math.min(1.85, 1 + (next.scaleMultiplier - 1) * 1.5).toFixed(3));
        } else {
          next.scaleMultiplier = Number(Math.max(0.45, 1 - (1 - next.scaleMultiplier) * 1.4).toFixed(3));
        }
      }
      if (next.type === 'speed_temp' && typeof next.speedMultiplier === 'number') {
        if (next.speedMultiplier >= 1) {
          next.speedMultiplier = Number(Math.min(2.0, 1 + (next.speedMultiplier - 1) * 1.35).toFixed(3));
        } else {
          next.speedMultiplier = Number(Math.max(0.4, 1 - (1 - next.speedMultiplier) * 1.3).toFixed(3));
        }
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

    return Object.freeze({
      id: baseEffect.id,
      key: baseEffect.key,
      name_en: baseEffect.name_en,
      name_zh: baseEffect.name_zh,
      polarity: baseEffect.polarity,
      sfx: enhancedSfx,
      baseSfx: baseEffect.sfx,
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
   * 生成金药丸（#14）或批量药丸连发（如 Batch 5 的 XIV-节制？）的不重复随机效果队列：
   *   - 默认随机生成 3..5 个互不重复的药丸效果（id ∈ [0, 49]），单轮间隔默认 850ms；
   *   - 队列每一项均携带 fromPill: true、stepNumber / totalSteps / progressLabel（如 "(1/4)"）与 delayMs。
   * @param {{ colorId?: number, count?: number | null, minCount?: number, maxCount?: number, intervalMs?: number, random?: () => number, effectIds?: number[] | null }} [options]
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

      // 无放回采样，确保单轮连发内各效果 100% 不重复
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
        collectColorId: colorId,
        collectEffectId: effectId,
        isGold,
        isHorse,
        fromPill: true,
        polarity: finalEffect.polarity,
        name_en: finalEffect.name_en,
        name_zh: finalEffect.name_zh,
        sfx: finalEffect.sfx,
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
   * 可复用的药丸自动连发队列调度器（金药丸 #14 与后续 Batch 5 XIV-节制？共用）：
   *   - 第 1 个效果立即触发，其余按 intervalMs（默认 850ms）依次触发；
   *   - 新一轮 start() 或 cancel()/destroy() 自动清理全部未触发定时器，杜绝定时器泄漏与交错乱序。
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
          /* 隔离单步异常，不影响后续清理 */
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

      // 第 1 个效果立刻触发
      fireStep(0);

      // 其余效果按固定间隔依次排程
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
   * 满币/满状态时始终可吞服并返回合法点亮图鉴 ID，绝不阻断。
   * @param {{ colorId: number, effectId?: number | null, burstCount?: number | null, burstEffectIds?: number[] | null, burstIntervalMs?: number, minCount?: number, maxCount?: number, random?: () => number }} input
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
        collectColorId: GOLD_PILL_COLOR_ID,
        collectEffectId: first.effectId,
        isGold: true,
        isHorse: false,
        fromPill: true,
        polarity: first.polarity,
        name_en: first.name_en,
        name_zh: first.name_zh,
        sfx: first.sfx,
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
      resolvedEffectId = drawPillEffectId(rand);
    }

    const baseEffect = getPillEffect(resolvedEffectId);
    if (!baseEffect) return null;

    const finalEffect = isHorse ? applyHorsePillEnhancement(baseEffect) : baseEffect;

    return {
      ok: true,
      colorId,
      effectId: resolvedEffectId,
      collectColorId: colorId,
      collectEffectId: resolvedEffectId,
      isGold: false,
      isHorse,
      fromPill: true,
      polarity: finalEffect.polarity,
      name_en: finalEffect.name_en,
      name_zh: finalEffect.name_zh,
      sfx: finalEffect.sfx,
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

  /**
   * 药丸临时状态/视觉特效管理器：
   *   - 统一托管临时缩放、移速倍率、复古滤镜、气场、定身与摇晃；
   *   - 支持同类覆盖刷新，update(dtMs) 到期 100% 自动复原，reset() 立即清场，绝不污染持久配置。
   */
  class PillTempEffectController {
    constructor() {
      this.reset();
    }

    reset() {
      this._scaleMultiplier = 1;
      this._scaleRemainingMs = 0;
      this._speedMultiplier = 1;
      this._speedRemainingMs = 0;
      this._filter = null;
      this._filterRemainingMs = 0;
      this._aura = null;
      this._auraIntensity = 1;
      this._auraRemainingMs = 0;
      this._frozen = false;
      this._freezeRemainingMs = 0;
      this._wobble = false;
      this._wobbleRemainingMs = 0;
    }

    applyTempScale(multiplier, durationMs = 10000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(1.85, Math.max(0.45, multiplier))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10000;
      this._scaleMultiplier = m;
      this._scaleRemainingMs = dur;
    }

    applyTempSpeed(multiplier, durationMs = 8000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(2.0, Math.max(0.4, multiplier))
          : 1;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._speedMultiplier = m;
      this._speedRemainingMs = dur;
    }

    applyTempFilter(filterName, durationMs = 8000) {
      if (typeof filterName !== 'string' || filterName.trim().length === 0) return;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._filter = filterName.trim();
      this._filterRemainingMs = dur;
    }

    applyTempAura(auraName, durationMs = 8000, intensity = 1) {
      if (typeof auraName !== 'string' || auraName.trim().length === 0) return;
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 8000;
      this._aura = auraName.trim();
      this._auraIntensity =
        typeof intensity === 'number' && Number.isFinite(intensity) && intensity > 0 ? Math.min(2.5, intensity) : 1;
      this._auraRemainingMs = dur;
    }

    applyTempFreeze(durationMs = 3000) {
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 3000;
      this._frozen = true;
      this._freezeRemainingMs = dur;
    }

    applyTempWobble(durationMs = 6000) {
      const dur = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 6000;
      this._wobble = true;
      this._wobbleRemainingMs = dur;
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
        } else if (act.type === 'speed_temp') {
          this.applyTempSpeed(act.speedMultiplier, act.durationMs);
        } else if (act.type === 'filter_temp') {
          this.applyTempFilter(act.filter, act.durationMs);
        } else if (act.type === 'freeze_temp') {
          this.applyTempFreeze(act.durationMs);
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
      if (this._speedRemainingMs > 0) {
        this._speedRemainingMs -= dtMs;
        if (this._speedRemainingMs <= 0) {
          this._speedRemainingMs = 0;
          this._speedMultiplier = 1;
        }
      }
      if (this._filterRemainingMs > 0) {
        this._filterRemainingMs -= dtMs;
        if (this._filterRemainingMs <= 0) {
          this._filterRemainingMs = 0;
          this._filter = null;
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
    }

    getState() {
      return {
        scaleMultiplier: this._scaleMultiplier,
        scaleRemainingMs: this._scaleRemainingMs,
        speedMultiplier: this._speedMultiplier,
        speedRemainingMs: this._speedRemainingMs,
        filter: this._filter,
        filterRemainingMs: this._filterRemainingMs,
        aura: this._aura,
        auraIntensity: this._auraIntensity,
        auraRemainingMs: this._auraRemainingMs,
        frozen: this._frozen,
        freezeRemainingMs: this._freezeRemainingMs,
        wobble: this._wobble,
        wobbleRemainingMs: this._wobbleRemainingMs,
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
    PILL_EFFECT_TABLE,
    getPillEffect,
    drawPillAppearance,
    drawPillEffectId,
    evaluateGoldPillSwallow,
    buildGoldPillBurstQueue,
    applyHorsePillEnhancement,
    resolvePillConsumption,
    PillBurstRunner,
    PillTempEffectController,
  };
});
