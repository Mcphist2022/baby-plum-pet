/**
 * 糖梅宝宝桌宠 · v1.0.2 统一动作掉落判定引擎（Batch 2，为 Batch 3/4 预留卡牌/药丸插槽）
 *
 * 单一职责：
 *   - 统一管理招式（slam / spin / bounce）与全动作（含 happy / 6 种待机自主动作 / dragging）掉落判定；
 *   - 强制拖拽防微刷冷却（>= 5000ms），系统态（intro / spare / summon / defeated / hidden）与被炸弹飞绝不参与掉落；
 *   - 方案 A 当日幸运值倍率公式：luckMultiplier = 1 + clamp(dailyLuck, 0, 10) * 0.05（满 +10 为 1.5x）；
 *   - 独立掷骰：金硬币 3%*mult（全动作，同屏<=1）、幸运硬币 5%*mult（全动作）、超级即爆炸弹 10% 固定（仅招式，不受幸运加成，同屏<=1）；
 *   - 预留 card（5%*mult）与 pill（5%*mult）配置位（Batch 2 置为 enabled: false）；
 *   - 提供金硬币关闭桌面掉币/热切清场时的真实 8% 终止循环折算模拟（单次硬上限 30 枚）。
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
    root.BabyPlum.v102Drops = api;
    root.BabyPlum.V102DropEngine = api.V102DropEngine;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_DAILY_LUCK = 10;
  const LUCK_MULTIPLIER_PER_POINT = 0.05;
  const DRAG_DROP_COOLDOWN_MS = 5000;
  const GOLDEN_PENNY_DISAPPEAR_RATE = 0.08;
  const GOLDEN_PENNY_OFFLINE_MAX_COINS = 30;

  const SKILL_ACTIONS = Object.freeze(['slam', 'spin', 'bounce']);
  const ALL_DROP_ACTIONS = Object.freeze([
    'slam',
    'spin',
    'bounce',
    'happy',
    'idle_action',
    'dragging',
  ]);
  const SYSTEM_EXCLUDED_ACTIONS = Object.freeze([
    'intro',
    'spare',
    'spared',
    'summon',
    'defeated',
    'hidden',
    'leaving',
    'quitting',
    'bounce_knockback',
  ]);

  const SKILL_ACTION_SET = new Set(SKILL_ACTIONS);
  const ALL_ACTION_SET = new Set(ALL_DROP_ACTIONS);

  const DEFAULT_DROP_TABLE = Object.freeze({
    golden_penny: Object.freeze({
      id: 'golden_penny',
      enabled: true,
      scope: 'all_actions',
      baseRate: 0.03,
      luckAffected: true,
      maxActive: 1,
    }),
    lucky_penny: Object.freeze({
      id: 'lucky_penny',
      enabled: true,
      scope: 'all_actions',
      baseRate: 0.05,
      luckAffected: true,
      maxActive: null,
    }),
    mega_troll_bomb: Object.freeze({
      id: 'mega_troll_bomb',
      enabled: true,
      scope: 'skills',
      baseRate: 0.1,
      luckAffected: false,
      maxActive: 1,
    }),
    card: Object.freeze({
      id: 'card',
      enabled: false,
      scope: 'all_actions',
      baseRate: 0.05,
      luckAffected: true,
      maxActive: 1,
    }),
    pill: Object.freeze({
      id: 'pill',
      enabled: false,
      scope: 'all_actions',
      baseRate: 0.05,
      luckAffected: true,
      maxActive: 1,
    }),
  });

  function clampDailyLuck(dailyLuck) {
    if (typeof dailyLuck !== 'number' || !Number.isFinite(dailyLuck)) return 0;
    return Math.min(MAX_DAILY_LUCK, Math.max(0, Math.floor(dailyLuck)));
  }

  /**
   * 方案 A 正面稀有掉率倍率：1 + clamp(dailyLuck, 0, 10) * 0.05（满 +10 为 1.5x）。
   * @param {number} dailyLuck
   * @returns {number}
   */
  function computeLuckMultiplier(dailyLuck) {
    return 1 + clampDailyLuck(dailyLuck) * LUCK_MULTIPLIER_PER_POINT;
  }

  function normalizeDropTable(overrides = null) {
    const src = overrides && typeof overrides === 'object' ? overrides : {};
    const table = {};
    const keys = Object.keys(DEFAULT_DROP_TABLE);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const base = DEFAULT_DROP_TABLE[key];
      const patch = src[key] && typeof src[key] === 'object' ? src[key] : {};
      table[key] = Object.freeze({
        id: key,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : base.enabled,
        scope: patch.scope === 'skills' || patch.scope === 'all_actions' ? patch.scope : base.scope,
        baseRate:
          typeof patch.baseRate === 'number' && Number.isFinite(patch.baseRate) && patch.baseRate >= 0
            ? Math.min(1, patch.baseRate)
            : base.baseRate,
        luckAffected: typeof patch.luckAffected === 'boolean' ? patch.luckAffected : base.luckAffected,
        maxActive:
          patch.maxActive === null
            ? null
            : typeof patch.maxActive === 'number' && Number.isFinite(patch.maxActive) && patch.maxActive >= 1
            ? Math.floor(patch.maxActive)
            : base.maxActive,
      });
    }
    return Object.freeze(table);
  }

  /**
   * 计算指定掉落物的实际单次掷骰概率。
   * @param {string} kind
   * @param {number} [dailyLuck=0]
   * @param {object} [dropTable=DEFAULT_DROP_TABLE]
   * @returns {number}
   */
  function computeDropRate(kind, dailyLuck = 0, dropTable = DEFAULT_DROP_TABLE) {
    const table = dropTable && typeof dropTable === 'object' ? dropTable : DEFAULT_DROP_TABLE;
    const entry = table[kind];
    if (!entry) return 0;
    const mult = entry.luckAffected ? computeLuckMultiplier(dailyLuck) : 1;
    return Math.min(1, Math.max(0, entry.baseRate * mult));
  }

  /**
   * 模拟金硬币连续点击折算（每次 +1¢，随后 8% 概率消失 / 92% 继续，硬上限 30 枚）。
   * 用于关闭「桌面掉币」直接入账或热切关闭时清场结算。
   * @param {() => number} [randomFn=Math.random]
   * @param {number} [maxCoins=30]
   * @param {number} [disappearRate=0.08]
   * @returns {{ coins: number, disappeared: boolean, capped: boolean }}
   */
  function simulateGoldenPennyBurst(
    randomFn = Math.random,
    maxCoins = GOLDEN_PENNY_OFFLINE_MAX_COINS,
    disappearRate = GOLDEN_PENNY_DISAPPEAR_RATE
  ) {
    const rand = typeof randomFn === 'function' ? randomFn : Math.random;
    const cap =
      typeof maxCoins === 'number' && Number.isFinite(maxCoins) && maxCoins >= 1
        ? Math.floor(maxCoins)
        : GOLDEN_PENNY_OFFLINE_MAX_COINS;
    const stopRate =
      typeof disappearRate === 'number' && Number.isFinite(disappearRate)
        ? Math.min(1, Math.max(0, disappearRate))
        : GOLDEN_PENNY_DISAPPEAR_RATE;

    let coins = 0;
    let disappeared = false;

    while (coins < cap) {
      coins += 1;
      const raw = Number(rand());
      const roll = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0.5;
      if (roll < stopRate) {
        disappeared = true;
        break;
      }
    }

    return {
      coins,
      disappeared,
      capped: !disappeared && coins >= cap,
    };
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class V102DropEngine {
    constructor(options = {}) {
      this._dropTable = normalizeDropTable(options.dropTable);
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._now = typeof options.now === 'function' ? options.now : defaultNow;
      this._dragCooldownMs =
        typeof options.dragCooldownMs === 'number' &&
        Number.isFinite(options.dragCooldownMs) &&
        options.dragCooldownMs >= 0
          ? options.dragCooldownMs
          : DRAG_DROP_COOLDOWN_MS;
      this._lastDragDropAtMs = -Infinity;
    }

    getDropTable() {
      return this._dropTable;
    }

    getLastDragDropAtMs() {
      return this._lastDragDropAtMs;
    }

    resetCooldowns() {
      this._lastDragDropAtMs = -Infinity;
    }

    _rand01() {
      const raw = Number(this._random());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    /**
     * 对一次宠物动作执行独立掉落掷骰。
     * @param {string} action 'slam'|'spin'|'bounce'|'happy'|'idle_action'|'dragging'
     * @param {object} [context]
     * @param {number} [context.dailyLuck=0]
     * @param {number} [context.nowMs]
     * @param {boolean} [context.isBombKnockback=false]
     * @param {object} [context.activeCounts] { golden_penny?: number, mega_troll_bomb?: number, ... }
     * @param {object} [context.availableAssets] { golden_penny?: boolean, lucky_penny?: boolean, mega_troll_bomb?: boolean, ... }
     * @param {boolean} [context.bombAllowed=true]
     * @returns {string[]} 本次命中的掉落项 ID 列表
     */
    rollForAction(action, context = {}) {
      if (typeof action !== 'string' || !ALL_ACTION_SET.has(action)) {
        return [];
      }
      if (context && context.isBombKnockback === true) {
        return [];
      }

      const nowMs =
        context && typeof context.nowMs === 'number' && Number.isFinite(context.nowMs)
          ? context.nowMs
          : this._now();

      // 拖拽防微刷冷却（>= 5000ms）
      if (action === 'dragging') {
        if (nowMs - this._lastDragDropAtMs < this._dragCooldownMs) {
          return [];
        }
        this._lastDragDropAtMs = nowMs;
      }

      const isSkill = SKILL_ACTION_SET.has(action);
      const dailyLuck = clampDailyLuck(context && context.dailyLuck);
      const activeCounts = context && context.activeCounts && typeof context.activeCounts === 'object'
        ? context.activeCounts
        : {};
      const availableAssets = context && context.availableAssets && typeof context.availableAssets === 'object'
        ? context.availableAssets
        : {};
      const bombAllowed = !context || context.bombAllowed !== false;

      const results = [];
      const order = ['golden_penny', 'lucky_penny', 'mega_troll_bomb', 'card', 'pill'];

      for (let i = 0; i < order.length; i += 1) {
        const key = order[i];
        const entry = this._dropTable[key];
        if (!entry || !entry.enabled) continue;

        // 动作分级校验
        if (entry.scope === 'skills' && !isSkill) continue;

        // 红笑脸炸弹额外防打扰守卫
        if (key === 'mega_troll_bomb' && !bombAllowed) continue;

        // 老用户 68 核心态缺失扩展资产时静默跳过
        if (availableAssets[key] === false) continue;

        // 并发上限守卫
        if (entry.maxActive !== null) {
          const active = Number.isFinite(activeCounts[key]) ? activeCounts[key] : 0;
          if (active >= entry.maxActive) continue;
        }

        const rate = computeDropRate(key, dailyLuck, this._dropTable);
        if (rate <= 0) continue;

        if (this._rand01() < rate) {
          results.push(key);
        }
      }

      return results;
    }
  }

  return {
    MAX_DAILY_LUCK,
    LUCK_MULTIPLIER_PER_POINT,
    DRAG_DROP_COOLDOWN_MS,
    GOLDEN_PENNY_DISAPPEAR_RATE,
    GOLDEN_PENNY_OFFLINE_MAX_COINS,
    SKILL_ACTIONS,
    ALL_DROP_ACTIONS,
    SYSTEM_EXCLUDED_ACTIONS,
    DEFAULT_DROP_TABLE,
    clampDailyLuck,
    computeLuckMultiplier,
    normalizeDropTable,
    computeDropRate,
    simulateGoldenPennyBurst,
    V102DropEngine,
  };
});
