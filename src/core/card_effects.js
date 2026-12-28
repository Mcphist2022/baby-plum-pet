/**
 * 糖梅宝宝桌宠 · 44 张正/逆位塔罗牌专属效果映射与临时视觉特效状态管理器（v1.0.2 Batch 3）
 *
 * 单一职责：
 *   - 完整定义 22 张正位（id 1..22）+ 22 张逆位（id 56..77）共 44 张塔罗牌的《以撒》风格桌宠交互效果：
 *       · 经济/补给类安全微奖励（金币/钥匙/状态/幸运，主进程严格封顶不溢出）；
 *       · 整蛊/演出类临时视觉特效（临时缩放、光环/气场、月晕/夜幕反色氛围、彩带星粒、传送、安全招式等）；
 *       · 每张卡明确绑定经 sounds.xml 核真的翻牌/特效音效槽位（零未用死素材）。
 *   - 提供 PetTempEffectController 管理临时缩放与光环/滤镜特效：
 *       · 支持覆盖刷新、到期 100% 自动复原、显式 reset() 清场，绝不永久污染存档或皮肤缩放。
 *
 * 禁止：
 *   - 禁止操作 Electron / DOM / Canvas / fs；
 *   - 卡牌衍生的任何动作/炸弹必须带 fromCard: true 绝不二次进入全局掉落轮盘。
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
   * 全部 44 张正/逆位塔罗牌效果定义表（key 为数字 ID）。
   * 字段契约：
   *   - id: number (1..22 正位, 56..77 逆位)
   *   - reversed: boolean
   *   - key: string
   *   - sfx: string（主翻牌音外的特色附加音，或 null）
   *   - flipSfx: 'card_flip_light' | 'card_flip_dark'
   *   - feedbackText: string（显示在羊皮纸翻牌横幅上的简短触发效果提示）
   *   - reward: { coins?, keys?, dailyLuck?, vitality?, fullness?, mood?, xp? } | null
   *   - action: { type, ... } | null（安全桌面/桌宠临时演出动作）
   *   - particlePreset: string | null（粒子特效预设）
   */
  const CARD_EFFECT_TABLE = Object.freeze({
    // ==================== 正位 22 张（ID 1..22） ====================
    1: Object.freeze({
      id: 1,
      reversed: false,
      key: 'the_fool',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '瞬移回屏幕中央',
      reward: null,
      action: Object.freeze({ type: 'teleport_center' }),
      particlePreset: 'stars',
    }),
    2: Object.freeze({
      id: 2,
      reversed: false,
      key: 'the_magician',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '魔术紫光 8s · 经验+8',
      reward: Object.freeze({ xp: 8 }),
      action: Object.freeze({ type: 'aura', aura: 'purple_homing', durationMs: 8000 }),
      particlePreset: 'stars',
    }),
    3: Object.freeze({
      id: 3,
      reversed: false,
      key: 'the_high_priestess',
      flipSfx: 'card_flip_light',
      sfx: 'card_unholy',
      feedbackText: '妈妈注视 · 大坐演出',
      reward: null,
      action: Object.freeze({ type: 'card_skill', skill: 'slam', fromCard: true }),
      particlePreset: 'shadow_burst',
    }),
    4: Object.freeze({
      id: 4,
      reversed: false,
      key: 'the_empress',
      flipSfx: 'card_flip_light',
      sfx: 'devil_card',
      feedbackText: '怒中生力 10s · 心情+10',
      reward: Object.freeze({ mood: 10 }),
      action: Object.freeze({ type: 'aura', aura: 'blood_rage', durationMs: 10000 }),
      particlePreset: 'confetti',
    }),
    5: Object.freeze({
      id: 5,
      reversed: false,
      key: 'the_emperor',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '皇室赏赐 +3¢ +1钥匙',
      reward: Object.freeze({ coins: 3, keys: 1 }),
      action: Object.freeze({ type: 'aura', aura: 'golden', durationMs: 5000 }),
      particlePreset: 'stars',
    }),
    6: Object.freeze({
      id: 6,
      reversed: false,
      key: 'the_hierophant',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '圣洁祈祷 · 活力+20 心情+15',
      reward: Object.freeze({ vitality: 20, mood: 15 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 6000 }),
      particlePreset: 'stars',
    }),
    7: Object.freeze({
      id: 7,
      reversed: false,
      key: 'the_lovers',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '红心滋养 · 饱腹+25 心情+20',
      reward: Object.freeze({ fullness: 25, mood: 20 }),
      action: Object.freeze({ type: 'expression', expressionId: 'happy_giggle', durationMs: 2200 }),
      particlePreset: 'hearts',
    }),
    8: Object.freeze({
      id: 8,
      reversed: false,
      key: 'the_chariot',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '金身无敌冲刺！',
      reward: null,
      action: Object.freeze({
        type: 'chariot_dash',
        skill: 'bounce',
        durationMs: 2400,
        aura: 'golden',
        auraDurationMs: 5000,
        fromCard: true,
      }),
      particlePreset: 'stars',
    }),
    9: Object.freeze({
      id: 9,
      reversed: false,
      key: 'justice',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '平衡馈赠 +2¢ +1钥匙',
      reward: Object.freeze({ coins: 2, keys: 1 }),
      action: Object.freeze({ type: 'aura', aura: 'golden', durationMs: 4000 }),
      particlePreset: 'stars',
    }),
    10: Object.freeze({
      id: 10,
      reversed: false,
      key: 'the_hermit',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '瞬移随机角落发呆',
      reward: null,
      action: Object.freeze({ type: 'teleport_corner', expressionId: 'sleepy_chill', durationMs: 2800 }),
      particlePreset: 'stars',
    }),
    11: Object.freeze({
      id: 11,
      reversed: false,
      key: 'wheel_of_fortune',
      flipSfx: 'card_flip_light',
      sfx: 'd6_roll',
      feedbackText: '命运转盘 +3¢ 幸运+1',
      reward: Object.freeze({ coins: 3, dailyLuck: 1 }),
      action: Object.freeze({ type: 'card_skill', skill: 'spin', fromCard: true }),
      particlePreset: 'confetti',
    }),
    12: Object.freeze({
      id: 12,
      reversed: false,
      key: 'strength',
      flipSfx: 'card_flip_light',
      sfx: 'powerup_1',
      feedbackText: '力量巨化 1.35x (10s)',
      reward: Object.freeze({ vitality: 10 }),
      action: Object.freeze({
        type: 'scale_temp',
        scaleMultiplier: 1.35,
        durationMs: 10000,
        aura: 'blood_rage',
      }),
      particlePreset: 'stars',
    }),
    13: Object.freeze({
      id: 13,
      reversed: false,
      key: 'the_hanged_man',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '灵体漂浮 8s',
      reward: Object.freeze({ xp: 10 }),
      action: Object.freeze({ type: 'aura', aura: 'ghost', durationMs: 8000 }),
      particlePreset: 'stars',
    }),
    14: Object.freeze({
      id: 14,
      reversed: false,
      key: 'death',
      flipSfx: 'card_flip_light',
      sfx: 'card_unholy',
      feedbackText: '暗影闪现 · 装晕卖萌',
      reward: null,
      action: Object.freeze({
        type: 'shadow_dizzy',
        aura: 'shadow_flash',
        durationMs: 3600,
        expressionId: 'sleepy_chill',
      }),
      particlePreset: 'shadow_burst',
    }),
    15: Object.freeze({
      id: 15,
      reversed: false,
      key: 'temperance',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '节制献礼 +4¢ 活力+10',
      reward: Object.freeze({ coins: 4, vitality: 10 }),
      action: Object.freeze({ type: 'expression', expressionId: 'squint_smile', durationMs: 2000 }),
      particlePreset: 'hearts',
    }),
    16: Object.freeze({
      id: 16,
      reversed: false,
      key: 'the_devil',
      flipSfx: 'card_flip_light',
      sfx: 'devil_card',
      feedbackText: '恶魔红光气场 10s',
      reward: null,
      action: Object.freeze({ type: 'aura', aura: 'devil', durationMs: 10000 }),
      particlePreset: 'shadow_burst',
    }),
    17: Object.freeze({
      id: 17,
      reversed: false,
      key: 'the_tower',
      flipSfx: 'card_flip_light',
      sfx: 'card_unholy',
      feedbackText: '高塔降临！小心炸弹',
      reward: null,
      action: Object.freeze({ type: 'card_bomb', fromCard: true }),
      particlePreset: 'shadow_burst',
    }),
    18: Object.freeze({
      id: 18,
      reversed: false,
      key: 'the_stars',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '星光赐福 · 幸运+1 心情+15',
      reward: Object.freeze({ dailyLuck: 1, mood: 15 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 6000 }),
      particlePreset: 'star_shower',
    }),
    19: Object.freeze({
      id: 19,
      reversed: false,
      key: 'the_moon',
      flipSfx: 'card_flip_light',
      sfx: null,
      feedbackText: '夜间柔光月晕 10s',
      reward: null,
      action: Object.freeze({ type: 'moon_teleport', aura: 'moon', durationMs: 10000 }),
      particlePreset: 'stars',
    }),
    20: Object.freeze({
      id: 20,
      reversed: false,
      key: 'the_sun',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '圣阳普照 · 状态全回满！',
      reward: Object.freeze({ vitality: 100, fullness: 100, mood: 100 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 8000 }),
      particlePreset: 'star_shower',
    }),
    21: Object.freeze({
      id: 21,
      reversed: false,
      key: 'judgement',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '审判馈赠 +5¢ 经验+15',
      reward: Object.freeze({ coins: 5, xp: 15 }),
      action: Object.freeze({ type: 'expression', expressionId: 'happy_tilt', durationMs: 2200 }),
      particlePreset: 'stars',
    }),
    22: Object.freeze({
      id: 22,
      reversed: false,
      key: 'the_world',
      flipSfx: 'card_flip_light',
      sfx: 'card_holy',
      feedbackText: '全屏彩带星粒！+2¢ 幸运+1',
      reward: Object.freeze({ coins: 2, dailyLuck: 1 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 6000 }),
      particlePreset: 'confetti',
    }),

    // ==================== 逆位 22 张（ID 56..77） ====================
    56: Object.freeze({
      id: 56,
      reversed: true,
      key: 'the_fool_rev',
      flipSfx: 'card_flip_dark',
      sfx: null,
      feedbackText: '小彩粒震散 · 回归起点',
      reward: null,
      action: Object.freeze({ type: 'teleport_center' }),
      particlePreset: 'scatter',
    }),
    57: Object.freeze({
      id: 57,
      reversed: true,
      key: 'the_magician_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '魔术护盾光环 10s',
      reward: Object.freeze({ mood: 10 }),
      action: Object.freeze({ type: 'aura', aura: 'shield_ring', durationMs: 10000 }),
      particlePreset: 'stars',
    }),
    58: Object.freeze({
      id: 58,
      reversed: true,
      key: 'the_high_priestess_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '快跑！惊慌乱窜演出',
      reward: null,
      action: Object.freeze({ type: 'card_skill', skill: 'bounce', durationMs: 1800, fromCard: true }),
      particlePreset: 'shadow_burst',
    }),
    59: Object.freeze({
      id: 59,
      reversed: true,
      key: 'the_empress_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '爱中受护 · 活力+25',
      reward: Object.freeze({ vitality: 25 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 6000 }),
      particlePreset: 'hearts',
    }),
    60: Object.freeze({
      id: 60,
      reversed: true,
      key: 'the_emperor_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'devil_card',
      feedbackText: '险境得胜 +4¢ 经验+20',
      reward: Object.freeze({ coins: 4, xp: 20 }),
      action: Object.freeze({ type: 'card_skill', skill: 'slam', fromCard: true }),
      particlePreset: 'shadow_burst',
    }),
    61: Object.freeze({
      id: 61,
      reversed: true,
      key: 'the_hierophant_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '骨心祈祷 +1钥匙 活力+15',
      reward: Object.freeze({ keys: 1, vitality: 15, fullness: 15 }),
      action: Object.freeze({ type: 'aura', aura: 'ghost', durationMs: 6000 }),
      particlePreset: 'stars',
    }),
    62: Object.freeze({
      id: 62,
      reversed: true,
      key: 'the_lovers_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '碎心化金 +3¢',
      reward: Object.freeze({ coins: 3 }),
      action: Object.freeze({ type: 'expression', expressionId: 'shy_pout', durationMs: 2200 }),
      particlePreset: 'hearts',
    }),
    63: Object.freeze({
      id: 63,
      reversed: true,
      key: 'the_chariot_rev',
      flipSfx: 'card_flip_dark',
      sfx: null,
      feedbackText: '石化雕像固若金汤 8s',
      reward: null,
      action: Object.freeze({ type: 'aura', aura: 'stone', durationMs: 8000 }),
      particlePreset: 'scatter',
    }),
    64: Object.freeze({
      id: 64,
      reversed: true,
      key: 'justice_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '罪业宝箱 +4¢',
      reward: Object.freeze({ coins: 4 }),
      action: Object.freeze({ type: 'aura', aura: 'devil', durationMs: 5000 }),
      particlePreset: 'scatter',
    }),
    65: Object.freeze({
      id: 65,
      reversed: true,
      key: 'the_hermit_rev',
      flipSfx: 'card_flip_dark',
      sfx: null,
      feedbackText: '坦然释怀变现 +5¢',
      reward: Object.freeze({ coins: 5 }),
      action: Object.freeze({ type: 'teleport_corner', expressionId: 'peek_look', durationMs: 2200 }),
      particlePreset: 'stars',
    }),
    66: Object.freeze({
      id: 66,
      reversed: true,
      key: 'wheel_of_fortune_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'd6_roll',
      feedbackText: '宿命之骰 +2¢ 幸运+1',
      reward: Object.freeze({ coins: 2, dailyLuck: 1 }),
      action: Object.freeze({ type: 'card_skill', skill: 'spin', fromCard: true }),
      particlePreset: 'confetti',
    }),
    67: Object.freeze({
      id: 67,
      reversed: true,
      key: 'strength_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '迷你缩小 0.72x (10s)',
      reward: null,
      action: Object.freeze({
        type: 'scale_temp',
        scaleMultiplier: 0.72,
        durationMs: 10000,
        aura: 'void_rift',
      }),
      particlePreset: 'scatter',
    }),
    68: Object.freeze({
      id: 68,
      reversed: true,
      key: 'the_hanged_man_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'devil_card',
      feedbackText: '贪婪金光 +5¢ 心情+10',
      reward: Object.freeze({ coins: 5, mood: 10 }),
      action: Object.freeze({ type: 'aura', aura: 'golden', durationMs: 6000 }),
      particlePreset: 'star_shower',
    }),
    69: Object.freeze({
      id: 69,
      reversed: true,
      key: 'death_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '死而复生 · 活力+20',
      reward: Object.freeze({ vitality: 20 }),
      action: Object.freeze({ type: 'aura', aura: 'ghost', durationMs: 8000 }),
      particlePreset: 'shadow_burst',
    }),
    70: Object.freeze({
      id: 70,
      reversed: true,
      key: 'temperance_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'pill_vomit',
      feedbackText: '搞笑呕吐彩粒 · 饱腹+20',
      reward: Object.freeze({ fullness: 20 }),
      action: Object.freeze({ type: 'expression', expressionId: 'shy_pout', durationMs: 2400 }),
      particlePreset: 'vomit_rainbow',
    }),
    71: Object.freeze({
      id: 71,
      reversed: true,
      key: 'the_devil_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'devil_card',
      feedbackText: '强暗红闪电演出 6s',
      reward: null,
      action: Object.freeze({ type: 'aura', aura: 'dark_lightning', durationMs: 6000 }),
      particlePreset: 'dark_lightning',
    }),
    72: Object.freeze({
      id: 72,
      reversed: true,
      key: 'the_tower_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '碎石崩落震荡演出！',
      reward: null,
      action: Object.freeze({ type: 'card_skill', skill: 'slam', fromCard: true }),
      particlePreset: 'scatter',
    }),
    73: Object.freeze({
      id: 73,
      reversed: true,
      key: 'the_stars_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '有失有得 +1钥匙 幸运+1',
      reward: Object.freeze({ keys: 1, dailyLuck: 1 }),
      action: Object.freeze({ type: 'aura', aura: 'void_rift', durationMs: 6000 }),
      particlePreset: 'star_shower',
    }),
    74: Object.freeze({
      id: 74,
      reversed: true,
      key: 'the_moon_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '暗月记忆裂隙传送 8s',
      reward: Object.freeze({ xp: 12 }),
      action: Object.freeze({ type: 'moon_teleport', aura: 'void_rift', durationMs: 8000 }),
      particlePreset: 'shadow_burst',
    }),
    75: Object.freeze({
      id: 75,
      reversed: true,
      key: 'the_sun_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '反色夜幕氛围 10s',
      reward: null,
      action: Object.freeze({ type: 'aura', aura: 'dark_eclipse', durationMs: 10000 }),
      particlePreset: 'shadow_burst',
    }),
    76: Object.freeze({
      id: 76,
      reversed: true,
      key: 'judgement_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_holy',
      feedbackText: '救赎馈赠 +3¢ +1钥匙 心情+15',
      reward: Object.freeze({ coins: 3, keys: 1, mood: 15 }),
      action: Object.freeze({ type: 'aura', aura: 'holy', durationMs: 6000 }),
      particlePreset: 'stars',
    }),
    77: Object.freeze({
      id: 77,
      reversed: true,
      key: 'the_world_rev',
      flipSfx: 'card_flip_dark',
      sfx: 'card_unholy',
      feedbackText: '暗紫裂隙传送跳出！',
      reward: Object.freeze({ dailyLuck: 1 }),
      action: Object.freeze({ type: 'moon_teleport', aura: 'void_rift', durationMs: 8000 }),
      particlePreset: 'star_shower',
    }),
  });

  function getCardEffect(cardId) {
    const id = Number(cardId);
    if (!Number.isSafeInteger(id)) return null;
    return CARD_EFFECT_TABLE[id] || null;
  }

  /**
   * 临时桌宠视觉特效状态管理器：
   *   - 管理临时缩放倍率（scaleMultiplier，到期 100% 复原为 1.0）与临时光环/滤镜气场（aura，到期复原为 null）；
   *   - 同类覆盖刷新计时器，绝不叠加畸变、绝不写入持久化存档。
   */
  class PetTempEffectController {
    constructor() {
      this._scaleMultiplier = 1;
      this._scaleRemainingMs = 0;
      this._scaleDurationMs = 0;
      this._aura = null;
      this._auraRemainingMs = 0;
      this._auraDurationMs = 0;
    }

    applyTempScale(multiplier, durationMs = 10000) {
      const m =
        typeof multiplier === 'number' && Number.isFinite(multiplier)
          ? Math.min(1.6, Math.max(0.55, multiplier))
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

    update(dtMs) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      if (this._scaleRemainingMs > 0) {
        this._scaleRemainingMs -= dtMs;
        if (this._scaleRemainingMs <= 0) {
          this._scaleRemainingMs = 0;
          this._scaleDurationMs = 0;
          this._scaleMultiplier = 1;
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
    }

    reset() {
      this._scaleMultiplier = 1;
      this._scaleRemainingMs = 0;
      this._scaleDurationMs = 0;
      this._aura = null;
      this._auraRemainingMs = 0;
      this._auraDurationMs = 0;
    }

    getState() {
      return {
        scaleMultiplier: this._scaleMultiplier,
        scaleRemainingMs: this._scaleRemainingMs,
        scaleDurationMs: this._scaleDurationMs,
        aura: this._aura,
        auraRemainingMs: this._auraRemainingMs,
        auraDurationMs: this._auraDurationMs,
      };
    }
  }

  return {
    UPRIGHT_CARD_IDS,
    REVERSE_CARD_IDS,
    ALL_TAROT_CARD_IDS,
    CARD_EFFECT_TABLE,
    getCardEffect,
    PetTempEffectController,
  };
});
