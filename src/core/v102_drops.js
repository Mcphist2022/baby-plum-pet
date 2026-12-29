/**
 * 糖梅宝宝桌宠 · v1.0.2 全局单掉落互斥轮盘判定引擎（Batch 3 重构版）
 *
 * 单一职责：
 *   - 严格贯彻「单动作最多只掉 1 件东西」铁律：每个合法动作仅掷 1 次 r ∈ [0, 1)，划分严格不重叠区间；
 *   - 彻底移除拖拽（dragging）掉落触发权；系统态、轻提醒、被炸弹飞、卡牌衍生演出严禁参与掉落；
 *   - 三大招式（slam / spin / bounce）：单次掷骰区间（dailyLuck = 0 基准）
 *       金硬币 3%×mult | 幸运硬币 5%×mult | 卡牌 10%×mult | 药丸 10%×mult | 红笑脸炸弹固定 10% | 普通箱子 10% | 金箱子 10%
 *       合计特殊项 58%，剩余 42% 为未命中/只掉普通硬币兜底区间；高幸运叠加时安全钳制确保兜底 >= 0 且总和严格 100%；
 *     命中且通过守卫时，同时置 suppressNormalCoin = true 抑制该动作普通硬币掉落；
 *   - 6 种待机自主动作（idle_action）：同款正面区间（不含红笑脸炸弹，合计 48%，兜底 52%）；
 *   - 喂食开心（happy）：100% 专属 50% 卡牌 / 50% 药丸区间（不受幸运加成，绝不掉硬币/炸弹）；
 *   - 拦截不顺延：落入任一区间但因 disabled / 并发上限 / 守卫 / 缺素材被拦截时，直接按未掉落结算，绝不顺延给其他物品；
 *   - 并发上限：金硬币 <= 1、超级即爆炸弹 <= 1、桌面卡牌 <= 3；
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

  const MAX_WHEEL_LUCK = 11;
  const MAX_DAILY_LUCK = MAX_WHEEL_LUCK;
  const LUCK_MULTIPLIER_PER_POINT = 0.05;
  const GOLDEN_PENNY_DISAPPEAR_RATE = 0.08;
  const GOLDEN_PENNY_OFFLINE_MAX_COINS = 30;
  const GOLDEN_PENNY_STREAK_REACT_THRESHOLD = 10;
  const CHEST_NORMAL_RATE = 0.1;
  const CHEST_GOLDEN_RATE = 0.1;
  const CHEST_TOTAL_SHARE = 0.2;

  function roundRate(v) {
    return Math.round(v * 1e6) / 1e6;
  }

  const SKILL_ACTIONS = Object.freeze(['slam', 'spin', 'bounce']);
  const IDLE_DROP_ACTIONS = Object.freeze(['idle_action']);
  const HAPPY_DROP_ACTIONS = Object.freeze(['happy']);
  const ALL_DROP_ACTIONS = Object.freeze([
    'slam',
    'spin',
    'bounce',
    'happy',
    'idle_action',
  ]);
  const SYSTEM_EXCLUDED_ACTIONS = Object.freeze([
    'dragging',
    'intro',
    'spare',
    'spared',
    'summon',
    'defeated',
    'hidden',
    'leaving',
    'quitting',
    'bounce_knockback',
    'reminder',
    'card_effect',
    'pill_effect',
    'chest_effect',
  ]);

  const SKILL_ACTION_SET = new Set(SKILL_ACTIONS);
  const ALL_ACTION_SET = new Set(ALL_DROP_ACTIONS);

  const SKILL_WHEEL_ORDER = Object.freeze([
    'golden_penny',
    'lucky_penny',
    'card',
    'pill',
    'mega_troll_bomb',
    'chest_normal',
    'chest_golden',
  ]);
  // 挂机 100% 稀有掉落池（6 项加权归一化，无轮空、无普通硬币、无红笑脸炸弹）：
  //   - 基础权重合计 100：card 22 / pill 22 / chest_normal 22 / chest_golden 15 / lucky_penny 11 / golden_penny 8；
  //   - 高稀有 3 项（chest_golden / lucky_penny / golden_penny）乘有效轮盘幸运倍率 1 + effectiveLuck * 0.05，
  //     其余 3 项保持 1.0x，按可用候选总权重重新归一化为 100%（noneRate = 0）。
  const IDLE_RARE_BASE_WEIGHTS = Object.freeze({
    card: 22,
    pill: 22,
    chest_normal: 22,
    chest_golden: 15,
    lucky_penny: 11,
    golden_penny: 8,
  });
  const IDLE_HIGH_RARE_KINDS = Object.freeze(['chest_golden', 'lucky_penny', 'golden_penny']);
  const IDLE_HIGH_RARE_SET = new Set(IDLE_HIGH_RARE_KINDS);
  const IDLE_WHEEL_ORDER = Object.freeze([
    'card',
    'pill',
    'chest_normal',
    'chest_golden',
    'lucky_penny',
    'golden_penny',
  ]);
  // 喂食开心（happy）：无“只掉金币”兜底区间，严格保持原卡牌 50% / 药丸 50% 不变
  const HAPPY_WHEEL_SLOTS = Object.freeze([
    Object.freeze({ id: 'card', weight: 0.5 }),
    Object.freeze({ id: 'pill', weight: 0.5 }),
  ]);

  // 招式与待机互斥轮盘（Batch 6B 调优）：
  //   - 金硬币 3%、幸运硬币 5%、招式红笑脸炸弹 10% 保持原值不变；
  //   - 卡牌 10%、药丸 10%、普通箱子 10%、金箱子 10% 全部上调至 10%，新增份额全部且仅从剩余「未命中 / 只掉金币」兜底区间扣除；
  //   - dailyLuck = 0 时：招式特殊项合计 58% + 兜底 42% = 100%；待机特殊项合计 48% + 兜底 52% = 100%。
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
    card: Object.freeze({
      id: 'card',
      enabled: true,
      scope: 'all_actions',
      baseRate: 0.1,
      luckAffected: true,
      maxActive: 3,
    }),
    pill: Object.freeze({
      id: 'pill',
      enabled: true,
      scope: 'all_actions',
      baseRate: 0.1,
      luckAffected: true,
      maxActive: 3,
    }),
    mega_troll_bomb: Object.freeze({
      id: 'mega_troll_bomb',
      enabled: true,
      scope: 'skills',
      baseRate: 0.1,
      luckAffected: false,
      maxActive: 1,
    }),
    chest_normal: Object.freeze({
      id: 'chest_normal',
      enabled: true,
      scope: 'all_actions',
      baseRate: CHEST_NORMAL_RATE, // 0.10 (10%)
      luckAffected: false,
      maxActive: 2,
    }),
    chest_golden: Object.freeze({
      id: 'chest_golden',
      enabled: true,
      scope: 'all_actions',
      baseRate: CHEST_GOLDEN_RATE, // 0.10 (10%)
      luckAffected: false,
      maxActive: 2,
    }),
  });

  function clampDailyLuck(dailyLuck) {
    if (typeof dailyLuck !== 'number' || !Number.isFinite(dailyLuck)) return 0;
    return Math.min(MAX_WHEEL_LUCK, Math.max(0, Math.floor(dailyLuck)));
  }

  const clampWheelLuck = clampDailyLuck;

  /**
   * 正面稀有掉率倍率：1 + clamp(effectiveLuck, 0, 11) * 0.05（满 +11 为 1.55x）。
   * @param {number} effectiveLuck
   * @returns {number}
   */
  function computeLuckMultiplier(effectiveLuck) {
    return 1 + clampWheelLuck(effectiveLuck) * LUCK_MULTIPLIER_PER_POINT;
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
   * 计算指定掉落物的实际单次掷骰区间宽度。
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
   * 构建挂机 100% 稀有掉落池区间（自动过滤 disabled / 缺素材 / 满并发上限项并重归一化至 100%）。
   * @param {number} [effectiveLuck=0]
   * @param {object} [dropTable=DEFAULT_DROP_TABLE]
   * @param {{ activeCounts?: object, availableAssets?: object } | null} [filterOptions=null]
   * @returns {Array<{ kind: string, start: number, end: number, rate: number }>}
   */
  function buildIdleRareWheelIntervals(
    effectiveLuck = 0,
    dropTable = DEFAULT_DROP_TABLE,
    filterOptions = null
  ) {
    const table = dropTable && typeof dropTable === 'object' ? dropTable : DEFAULT_DROP_TABLE;
    const opts = filterOptions && typeof filterOptions === 'object' ? filterOptions : null;
    const activeCounts =
      opts && opts.activeCounts && typeof opts.activeCounts === 'object' ? opts.activeCounts : null;
    const availableAssets =
      opts && opts.availableAssets && typeof opts.availableAssets === 'object' ? opts.availableAssets : null;
    const mult = computeLuckMultiplier(effectiveLuck);

    const eligible = [];
    let totalWeight = 0;
    for (let i = 0; i < IDLE_WHEEL_ORDER.length; i += 1) {
      const kind = IDLE_WHEEL_ORDER[i];
      const entry = table[kind];
      if (!entry || !entry.enabled) continue;
      if (availableAssets && availableAssets[kind] === false) continue;
      if (activeCounts && entry.maxActive !== null) {
        const active = Number.isFinite(activeCounts[kind]) ? activeCounts[kind] : 0;
        if (active >= entry.maxActive) continue;
      }
      const baseWeight = IDLE_RARE_BASE_WEIGHTS[kind] || 0;
      if (baseWeight <= 0) continue;
      const weight = IDLE_HIGH_RARE_SET.has(kind) ? baseWeight * mult : baseWeight;
      eligible.push({ kind, weight });
      totalWeight += weight;
    }

    if (eligible.length === 0 || totalWeight <= 0) {
      return [];
    }

    const intervals = [];
    let cursor = 0;
    for (let i = 0; i < eligible.length; i += 1) {
      const item = eligible[i];
      const isLast = i === eligible.length - 1;
      const next = isLast ? 1 : roundRate(Math.min(1, cursor + item.weight / totalWeight));
      const rate = roundRate(Math.max(0, next - cursor));
      intervals.push({ kind: item.kind, start: cursor, end: next, rate });
      cursor = next;
    }
    return intervals;
  }

  /**
   * 构建指定动作的严格不重叠互斥轮盘区间：
   *   - happy：固定 50% 卡牌 / 50% 药丸；
   *   - idle_action：6 项加权归一化稀有池（无轮空、无普通硬币、无红笑脸炸弹）；
   *   - slam / spin / bounce：保持原互斥轮盘结构（不含守卫裁剪，确保被拦截项绝不顺延污染邻近掉率）。
   * @param {string} action
   * @param {number} [effectiveLuck=0]
   * @param {object} [dropTable=DEFAULT_DROP_TABLE]
   * @param {{ activeCounts?: object, availableAssets?: object } | null} [filterOptions=null]
   * @returns {Array<{ kind: string, start: number, end: number, rate: number }>}
   */
  function buildActionWheelIntervals(
    action,
    effectiveLuck = 0,
    dropTable = DEFAULT_DROP_TABLE,
    filterOptions = null
  ) {
    if (typeof action !== 'string' || !ALL_ACTION_SET.has(action)) return [];
    const intervals = [];
    let cursor = 0;

    if (action === 'happy') {
      for (let i = 0; i < HAPPY_WHEEL_SLOTS.length; i += 1) {
        const slot = HAPPY_WHEEL_SLOTS[i];
        const next = Math.min(1, cursor + slot.weight);
        intervals.push({ kind: slot.id, start: cursor, end: next, rate: next - cursor });
        cursor = next;
      }
      return intervals;
    }

    if (action === 'idle_action') {
      return buildIdleRareWheelIntervals(effectiveLuck, dropTable, filterOptions);
    }

    const order = SKILL_ACTION_SET.has(action) ? SKILL_WHEEL_ORDER : IDLE_WHEEL_ORDER;
    for (let i = 0; i < order.length; i += 1) {
      if (cursor >= 1) break;
      const kind = order[i];
      const rate = computeDropRate(kind, effectiveLuck, dropTable);
      if (rate <= 0) continue;
      const next = roundRate(Math.min(1, cursor + rate));
      if (next > cursor) {
        intervals.push({ kind, start: cursor, end: next, rate: roundRate(next - cursor) });
        cursor = next;
      }
    }
    return intervals;
  }

  /**
   * 计算完整互斥轮盘分布（含隐式 none 区间），保证全部权重总和严格为 1.0（100%）。
   * @param {string} action
   * @param {number} [effectiveLuck=0]
   * @param {object} [dropTable=DEFAULT_DROP_TABLE]
   * @param {{ activeCounts?: object, availableAssets?: object } | null} [filterOptions=null]
   * @returns {{ action: string, slots: Array<{ kind: string, start: number, end: number, rate: number }>, noneRate: number, totalRate: number }}
   */
  function computeWheelDistribution(
    action,
    effectiveLuck = 0,
    dropTable = DEFAULT_DROP_TABLE,
    filterOptions = null
  ) {
    const slots = buildActionWheelIntervals(action, effectiveLuck, dropTable, filterOptions);
    let used = 0;
    for (let i = 0; i < slots.length; i += 1) {
      used += slots[i].rate;
    }
    const clampedUsed = Math.min(1, Math.max(0, roundRate(used)));
    const noneRate = roundRate(Math.max(0, 1 - clampedUsed));
    return {
      action,
      slots,
      noneRate,
      totalRate: roundRate(clampedUsed + noneRate),
    };
  }

  const CHEST_KIND_NORMALIZED = Object.freeze({
    chest_normal: 'chest_normal',
    normal: 'chest_normal',
    chest_golden: 'chest_golden',
    golden: 'chest_golden',
    locked: 'chest_golden',
  });

  const CHEST_LOOT_TABLES = Object.freeze({
    // 普通箱子单件权重（严格总和 100%）：硬币 35%、红心 22%、钥匙 15%、卡牌 10%、药丸 10%、魂心 8%
    chest_normal: Object.freeze([
      Object.freeze({ category: 'coin', kind: 'coin', weight: 0.35 }),
      Object.freeze({ category: 'heart', kind: 'heart_red', weight: 0.22 }),
      Object.freeze({ category: 'key', kind: 'key', weight: 0.15 }),
      Object.freeze({ category: 'card', kind: 'card', weight: 0.1 }),
      Object.freeze({ category: 'pill', kind: 'pill', weight: 0.1 }),
      Object.freeze({ category: 'heart', kind: 'heart_soul', weight: 0.08 }),
    ]),
    // 金箱子单件权重（严格总和 100%）：硬币 25%、卡牌 20%、药丸 20%、钥匙 15%、红心 10%、魂心 10%
    chest_golden: Object.freeze([
      Object.freeze({ category: 'coin', kind: 'coin', weight: 0.25 }),
      Object.freeze({ category: 'card', kind: 'card', weight: 0.2 }),
      Object.freeze({ category: 'pill', kind: 'pill', weight: 0.2 }),
      Object.freeze({ category: 'key', kind: 'key', weight: 0.15 }),
      Object.freeze({ category: 'heart', kind: 'heart_red', weight: 0.1 }),
      Object.freeze({ category: 'heart', kind: 'heart_soul', weight: 0.1 }),
    ]),
  });

  function rollChestSingleDrop(chestKind, randFn) {
    const table = CHEST_LOOT_TABLES[chestKind] || CHEST_LOOT_TABLES.chest_normal;
    const r = Math.min(0.999999, Math.max(0, Number(randFn()) || 0));
    let cursor = 0;
    let picked = table[table.length - 1];
    for (let i = 0; i < table.length; i += 1) {
      cursor += table[i].weight;
      if (r < cursor) {
        picked = table[i];
        break;
      }
    }
    if (picked.category === 'coin') {
      const sub = Math.min(0.999999, Math.max(0, Number(randFn()) || 0));
      const coinKind =
        chestKind === 'chest_golden'
          ? sub < 0.1
            ? 'dime'
            : sub < 0.45
              ? 'nickel'
              : 'penny'
          : sub < 0.18
            ? 'nickel'
            : 'penny';
      return { category: 'coin', kind: coinKind, fromChest: true };
    }
    return {
      category: picked.category,
      kind: picked.kind,
      fromChest: true,
    };
  }

  /**
   * 箱子掉落结算器（预留 hasMomsKey 扩展口，供后续「妈妈的钥匙」翻倍掉落数量）。
   *   - 普通箱子：基础 1–3 件（25%/50%/25%），hasMomsKey 时翻倍上限 6 件（2–6 件）；
   *   - 金箱子：基础 2–4 件（25%/50%/25%），hasMomsKey 时 ×2（4–8 件）；
   *   - 全部产出物强制携带 fromChest: true，严防二次掉落套娃。
   * @param {'chest_normal'|'chest_golden'|'normal'|'golden'|'locked'} kind
   * @param {{ hasMomsKey?: boolean, random?: () => number }} [options]
   */
  function calcChestLoot(kind, options = null) {
    const opts = options && typeof options === 'object' ? options : {};
    const chestKind = CHEST_KIND_NORMALIZED[kind] || 'chest_normal';
    const hasMomsKey = Boolean(opts.hasMomsKey);
    const randFn = typeof opts.random === 'function' ? opts.random : Math.random;

    const countRoll = Math.min(0.999999, Math.max(0, Number(randFn()) || 0));
    const baseCount =
      chestKind === 'chest_golden'
        ? countRoll < 0.25
          ? 2
          : countRoll < 0.75
            ? 3
            : 4
        : countRoll < 0.25
          ? 1
          : countRoll < 0.75
            ? 2
            : 3;

    const lootMultiplier = hasMomsKey ? 2 : 1;
    const maxCap = chestKind === 'chest_golden' ? 8 : 6;
    const totalCount = hasMomsKey ? Math.min(maxCap, baseCount * 2) : baseCount;
    const bonusCount = Math.max(0, totalCount - baseCount);

    const drops = [];
    for (let i = 0; i < totalCount; i += 1) {
      drops.push(rollChestSingleDrop(chestKind, randFn));
    }

    return {
      chestKind,
      requiresKey: chestKind === 'chest_golden',
      keyCost: chestKind === 'chest_golden' ? 1 : 0,
      hasMomsKey,
      baseCount,
      bonusCount,
      totalCount,
      lootMultiplier,
      drops,
    };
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

  class V102DropEngine {
    constructor(options = {}) {
      this._dropTable = normalizeDropTable(options.dropTable);
      this._random = typeof options.random === 'function' ? options.random : Math.random;
    }

    getDropTable() {
      return this._dropTable;
    }

    _rand01() {
      const raw = Number(this._random());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    /**
     * 对一次宠物动作执行「单次掷骰严格互斥轮盘」判定（绝不顺延、单动作最多 1 件掉落）。
     * @param {string} action 'slam'|'spin'|'bounce'|'happy'|'idle_action'
     * @param {object} [context]
     * @param {number} [context.dailyLuck=0]
     * @param {boolean} [context.isBombKnockback=false]
     * @param {boolean} [context.fromCard=false]
     * @param {boolean} [context.isReminder=false]
     * @param {object} [context.activeCounts] { golden_penny?: number, mega_troll_bomb?: number, card?: number, pill?: number }
     * @param {object} [context.availableAssets] { golden_penny?: boolean, lucky_penny?: boolean, mega_troll_bomb?: boolean, card?: boolean, pill?: boolean }
     * @param {boolean} [context.bombAllowed=true]
     * @returns {{ drop: string | null, rolledKind: string | null, blockedReason: string | null, suppressNormalCoin: boolean, roll: number }}
     */
    rollSingleDrop(action, context = {}) {
      if (typeof action !== 'string' || !ALL_ACTION_SET.has(action)) {
        return {
          drop: null,
          rolledKind: null,
          blockedReason: 'excluded_action',
          suppressNormalCoin: false,
          roll: -1,
        };
      }
      if (
        context &&
        (context.isBombKnockback === true ||
          context.fromCard === true ||
          context.fromPill === true ||
          context.fromChest === true ||
          context.isReminder === true)
      ) {
        return {
          drop: null,
          rolledKind: null,
          blockedReason: 'excluded_action',
          suppressNormalCoin: true,
          roll: -1,
        };
      }

      const isHappy = action === 'happy';
      const rawLuck =
        context && context.effectiveLuck !== undefined ? context.effectiveLuck : context && context.dailyLuck;
      const effectiveLuck = clampWheelLuck(rawLuck);
      const activeCounts =
        context && context.activeCounts && typeof context.activeCounts === 'object'
          ? context.activeCounts
          : {};
      const availableAssets =
        context && context.availableAssets && typeof context.availableAssets === 'object'
          ? context.availableAssets
          : {};
      const bombAllowed = !context || context.bombAllowed !== false;

      if (action === 'idle_action') {
        const idleIntervals = buildIdleRareWheelIntervals(effectiveLuck, this._dropTable, {
          activeCounts,
          availableAssets,
        });
        if (idleIntervals.length === 0) {
          return {
            drop: null,
            rolledKind: null,
            reason: 'all_caps_reached',
            blockedReason: 'all_caps_reached',
            suppressNormalCoin: true,
            roll: -1,
          };
        }
        const r = this._rand01();
        let rolledKind = idleIntervals[idleIntervals.length - 1].kind;
        for (let i = 0; i < idleIntervals.length; i += 1) {
          if (r >= idleIntervals[i].start && r < idleIntervals[i].end) {
            rolledKind = idleIntervals[i].kind;
            break;
          }
        }
        return {
          drop: rolledKind,
          rolledKind,
          reason: null,
          blockedReason: null,
          suppressNormalCoin: true,
          roll: r,
        };
      }

      const intervals = buildActionWheelIntervals(action, effectiveLuck, this._dropTable);
      const r = this._rand01();

      let rolledKind = null;
      for (let i = 0; i < intervals.length; i += 1) {
        if (r >= intervals[i].start && r < intervals[i].end) {
          rolledKind = intervals[i].kind;
          break;
        }
      }

      if (!rolledKind) {
        return {
          drop: null,
          rolledKind: null,
          blockedReason: null,
          suppressNormalCoin: isHappy,
          roll: r,
        };
      }

      const entry = this._dropTable[rolledKind];
      if (!entry || !entry.enabled) {
        return {
          drop: null,
          rolledKind,
          blockedReason: 'disabled',
          suppressNormalCoin: isHappy,
          roll: r,
        };
      }

      if (rolledKind === 'mega_troll_bomb' && !bombAllowed) {
        return {
          drop: null,
          rolledKind,
          blockedReason: 'guard_blocked',
          suppressNormalCoin: isHappy,
          roll: r,
        };
      }

      if (availableAssets[rolledKind] === false) {
        return {
          drop: null,
          rolledKind,
          blockedReason: 'missing_assets',
          suppressNormalCoin: isHappy,
          roll: r,
        };
      }

      if (entry.maxActive !== null) {
        const active = Number.isFinite(activeCounts[rolledKind]) ? activeCounts[rolledKind] : 0;
        if (active >= entry.maxActive) {
          return {
            drop: null,
            rolledKind,
            blockedReason: 'cap_reached',
            suppressNormalCoin: isHappy,
            roll: r,
          };
        }
      }

      return {
        drop: rolledKind,
        rolledKind,
        blockedReason: null,
        suppressNormalCoin: true,
        roll: r,
      };
    }

    /**
     * 向后兼容包装：返回单元素或空数组（长度严格 <= 1）。
     */
    rollForAction(action, context = {}) {
      const outcome = this.rollSingleDrop(action, context);
      return outcome.drop ? [outcome.drop] : [];
    }
  }

  /**
   * 计算糖梅水平遮挡禁区半宽：currentPet.hitRadius * combinedTempScale + dropRadius + 14。
   */
  function computePetClearHalfW(options = {}) {
    if (Number.isFinite(options.petClearHalfW) && options.petClearHalfW > 0) {
      return Math.ceil(options.petClearHalfW);
    }
    const petHitRadius =
      Number.isFinite(options.petHitRadius) && options.petHitRadius > 0 ? options.petHitRadius : 44;
    const petTempScale =
      Number.isFinite(options.petTempScale) && options.petTempScale > 0 ? options.petTempScale : 1;
    const dropRadius =
      Number.isFinite(options.dropRadius) && options.dropRadius >= 0 ? options.dropRadius : 24;
    return Math.ceil(petHitRadius * petTempScale + dropRadius + 14);
  }

  /**
   * 计算全量可拾取掉落物身旁安全落点（Batch 2C）：
   *   - 强制落在糖梅左右两侧禁区之外（|landX - petX| >= petClearHalfW），严禁落在糖梅正后方或命中圆重合区；
   *   - 贴屏边时优先向 workArea 剩余空间更宽的一侧抛出；
   *   - 同次多件连掉（fanIndex / fanTotal）在左右两侧错开扇形散落且不越界。
   */
  function computeSideClearLanding(options = {}) {
    const vw =
      options.viewport && Number.isFinite(options.viewport.width) && options.viewport.width > 0
        ? options.viewport.width
        : 1280;
    const vh =
      options.viewport && Number.isFinite(options.viewport.height) && options.viewport.height > 0
        ? options.viewport.height
        : 720;
    const wa = options.workArea && typeof options.workArea === 'object' ? options.workArea : null;
    const ax = wa && Number.isFinite(wa.x) ? Math.max(0, wa.x) : 0;
    const ay = wa && Number.isFinite(wa.y) ? Math.max(0, wa.y) : 0;
    const aw = wa && Number.isFinite(wa.width) && wa.width > 0 ? wa.width : vw;
    const ah = wa && Number.isFinite(wa.height) && wa.height > 0 ? wa.height : vh;

    const margin = Number.isFinite(options.margin) && options.margin >= 0 ? options.margin : 48;
    const minX = ax + margin;
    const maxX = Math.max(minX, Math.min(vw - margin, ax + aw - margin));
    const minY = ay + margin;
    const maxY = Math.max(minY, Math.min(vh - margin, ay + ah - margin));

    const petX = Number.isFinite(options.petX)
      ? options.petX
      : Number.isFinite(options.originX)
        ? options.originX
        : (minX + maxX) / 2;
    const petY = Number.isFinite(options.petY)
      ? options.petY
      : Number.isFinite(options.originY)
        ? options.originY
        : (minY + maxY) / 2;
    const originX = Number.isFinite(options.originX) ? options.originX : petX;
    const originY = Number.isFinite(options.originY) ? options.originY : petY;

    const clearHalfW = computePetClearHalfW(options);
    const rand01 = () => {
      const r = typeof options.random === 'function' ? Number(options.random()) : Math.random();
      if (!Number.isFinite(r)) return 0.5;
      return Math.min(0.999999, Math.max(0, r));
    };

    const leftSpace = Math.max(0, petX - minX);
    const rightSpace = Math.max(0, maxX - petX);
    const canLeft = leftSpace >= clearHalfW;
    const canRight = rightSpace >= clearHalfW;

    const hasFan =
      Number.isSafeInteger(options.fanIndex) &&
      options.fanIndex >= 0 &&
      Number.isSafeInteger(options.fanTotal) &&
      options.fanTotal > 1;

    let side;
    if (canLeft && !canRight) {
      side = -1;
    } else if (canRight && !canLeft) {
      side = 1;
    } else if (!canLeft && !canRight) {
      side = rightSpace >= leftSpace ? 1 : -1;
    } else if (options.preferredSide === -1 || options.preferredSide === 1) {
      side = options.preferredSide;
    } else if (hasFan) {
      const widerFirst = rightSpace >= leftSpace ? 1 : -1;
      side = options.fanIndex % 2 === 0 ? widerFirst : -widerFirst;
    } else if (Number.isFinite(options.rawTargetX) && Math.abs(options.rawTargetX - petX) >= 4) {
      side = options.rawTargetX >= petX ? 1 : -1;
    } else {
      side = rand01() < 0.5 ? -1 : 1;
    }

    const extraMax =
      Number.isFinite(options.extraScatterX) && options.extraScatterX >= 0 ? options.extraScatterX : 46;
    const fanTier = hasFan ? Math.floor(options.fanIndex / 2) : 0;
    const fanSpreadX = hasFan ? fanTier * 30 + (options.fanIndex % 2) * 8 : rand01() * extraMax;
    const baseDist = clearHalfW + fanSpreadX;

    let landX;
    if (Number.isFinite(options.rawTargetX) && Math.abs(options.rawTargetX - petX) >= clearHalfW) {
      landX = Math.min(maxX, Math.max(minX, options.rawTargetX));
      if (Math.abs(landX - petX) < clearHalfW) {
        landX = Math.min(maxX, Math.max(minX, petX + side * baseDist));
      }
    } else {
      landX = Math.min(maxX, Math.max(minX, petX + side * baseDist));
    }

    if (Math.abs(landX - petX) < clearHalfW) {
      const altSide = -side;
      const altCan = altSide < 0 ? canLeft : canRight;
      if (altCan) {
        side = altSide;
        landX = Math.min(maxX, Math.max(minX, petX + side * baseDist));
      } else {
        side = rightSpace >= leftSpace ? 1 : -1;
        landX = side > 0 ? maxX : minX;
      }
    }

    let landY;
    if (Number.isFinite(options.rawTargetY)) {
      landY = Math.min(maxY, Math.max(minY, options.rawTargetY));
    } else if (hasFan) {
      const sideIdx = Math.floor(options.fanIndex / 2);
      const sideCount = Math.max(1, Math.ceil(options.fanTotal / 2));
      const centered = sideCount > 1 ? (sideIdx / (sideCount - 1) - 0.5) * 2 : 0;
      const fanY = centered * 52 + (options.fanIndex % 2 === 0 ? -8 : 14);
      landY = Math.min(maxY, Math.max(minY, originY + fanY));
    } else {
      const ySpread = Number.isFinite(options.ySpread) && options.ySpread >= 0 ? options.ySpread : 56;
      landY = Math.min(maxY, Math.max(minY, originY + (rand01() - 0.5) * ySpread + 8));
    }

    return {
      x: Math.round(landX),
      y: Math.round(landY),
      side,
      clearHalfW,
    };
  }

  return {
    MAX_WHEEL_LUCK,
    MAX_DAILY_LUCK,
    LUCK_MULTIPLIER_PER_POINT,
    GOLDEN_PENNY_DISAPPEAR_RATE,
    GOLDEN_PENNY_OFFLINE_MAX_COINS,
    GOLDEN_PENNY_STREAK_REACT_THRESHOLD,
    CHEST_NORMAL_RATE,
    CHEST_GOLDEN_RATE,
    CHEST_TOTAL_SHARE,
    CHEST_LOOT_TABLES,
    IDLE_RARE_BASE_WEIGHTS,
    IDLE_HIGH_RARE_KINDS,
    SKILL_ACTIONS,
    IDLE_DROP_ACTIONS,
    HAPPY_DROP_ACTIONS,
    ALL_DROP_ACTIONS,
    SYSTEM_EXCLUDED_ACTIONS,
    SKILL_WHEEL_ORDER,
    IDLE_WHEEL_ORDER,
    HAPPY_WHEEL_SLOTS,
    DEFAULT_DROP_TABLE,
    clampDailyLuck,
    clampWheelLuck,
    computeLuckMultiplier,
    normalizeDropTable,
    computeDropRate,
    buildIdleRareWheelIntervals,
    buildActionWheelIntervals,
    computeWheelDistribution,
    calcChestLoot,
    simulateGoldenPennyBurst,
    computePetClearHalfW,
    computeSideClearLanding,
    V102DropEngine,
  };
});
