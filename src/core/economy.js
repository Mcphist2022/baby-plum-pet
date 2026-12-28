/**
 * 糖梅宝宝桌宠 · 以撒金币与养成账本纯函数核心（M5.1）
 *
 * 单一职责：
 *   - 定义经济与养成账本的合法归一化、自然日签到防重、金币入账与补给扣费校验、
 *     离线温和衰减（保底 30，绝不扣金币不锁招式）、等级称号换算、有效幸运值与定时发币规则。
 *   - 由主进程 main.js 经 storage.js 驱动唯一事实源并原子落盘，同时可供面板只读展示与单测确定性校验。
 *
 * 禁止：
 *   - 禁止直接操作磁盘、Electron、DOM 或 Canvas。
 *   - 禁止允许余额为负或跳过合法性校验。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.economy = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_COIN_CAP = 99;
  const DEEP_POCKETS_COIN_CAP = 999;
  const DEFAULT_KEY_CAP = 99;
  const DEEP_POCKETS_ITEM_ID = 416;
  const DEFAULT_CHECKIN_KEYS = 3;

  const DEFAULT_ECONOMY_STATE = Object.freeze({
    coins: 0,
    keys: 0,
    has_deep_pockets: false,
    xp: 0,
    level: 1,
    vitality: 80,
    fullness: 80,
    mood: 80,
    luck: 0,
    daily_luck: 0,
    daily_luck_date: '',
    last_checkin_date: '',
    checkin_streak: 0,
    total_coins_earned: 0,
    last_care_ts: 0,
  });

  const DEFAULT_ECONOMY_CONFIG = Object.freeze({
    stat_min: 0,
    stat_max: 100,
    offline_decay_floor: 30,
    offline_decay_per_hour: Object.freeze({
      vitality: 1.5,
      fullness: 2.5,
      mood: 2.0,
    }),
    xp_per_level_base: 50,
    xp_per_level_step: 25,
    pickup_xp: 2,
    checkin_base_coins: 10,
    checkin_streak_bonus_coins: 2,
    checkin_max_streak_bonus: 14,
    checkin_keys: DEFAULT_CHECKIN_KEYS,
    checkin_xp: 20,
    timer_rewards: Object.freeze({
      test: 1,
      '25m': 15,
      '45m': 30,
      custom_per_min: 0.6,
    }),
    supplies: Object.freeze([
      Object.freeze({
        id: 'heart_candy',
        name: '红心软糖',
        cost: 5,
        desc: '饱腹 +25 · 心情 +15 · 经验 +12',
        effects: Object.freeze({ vitality: 5, fullness: 25, mood: 15, luck: 0, xp: 12 }),
      }),
      Object.freeze({
        id: 'soul_soda',
        name: '魂心冰饮',
        cost: 8,
        desc: '活力 +28 · 心情 +12 · 幸运 +1 · 经验 +18',
        effects: Object.freeze({ vitality: 28, fullness: 8, mood: 12, luck: 1, xp: 18 }),
      }),
    ]),
  });

  const LEVEL_TITLE_TIERS = Object.freeze([
    Object.freeze({ minLevel: 1, maxLevel: 2, title: '小小以撒' }),
    Object.freeze({ minLevel: 3, maxLevel: 5, title: '小小伯大尼' }),
    Object.freeze({ minLevel: 6, maxLevel: 9, title: '小小拉撒路' }),
    Object.freeze({ minLevel: 10, maxLevel: 14, title: '小小参孙' }),
    Object.freeze({ minLevel: 15, maxLevel: 24, title: '小小？？？' }),
    Object.freeze({ minLevel: 25, maxLevel: 39, title: '小小游魂' }),
    Object.freeze({ minLevel: 40, maxLevel: 59, title: '小小店长' }),
    Object.freeze({ minLevel: 60, maxLevel: 79, title: '小小亚伯仑' }),
    Object.freeze({ minLevel: 80, maxLevel: 98, title: '小小AZ' }),
    Object.freeze({ minLevel: 99, maxLevel: 99, title: '糖梅宝宝' }),
  ]);

  const LEVEL_TITLES = Object.freeze(LEVEL_TITLE_TIERS.map((tier) => tier.title));

  const MAX_STORED_LUCK = 10;
  const MAX_DAILY_LUCK = 10;
  const MAX_EFFECTIVE_LUCK = 25;

  /**
   * 获取当前口袋硬币上限：常规 99，解锁「深口袋」后为 999。
   * @param {{ has_deep_pockets?: boolean } | null | undefined} economy
   * @returns {number}
   */
  function getCoinCap(economy) {
    return Boolean(economy && economy.has_deep_pockets) ? DEEP_POCKETS_COIN_CAP : DEFAULT_COIN_CAP;
  }

  /**
   * 以撒原版计数补零格式化：
   *   - 上限 99（普通硬币 & 钥匙）：封顶 99，2 位补零（00~99）；
   *   - 上限 999（深口袋硬币）：封顶 999，3 位补零（000~999）。
   * @param {number} value
   * @param {number} [cap=99]
   * @returns {string}
   */
  function formatPickupCount(value, cap = DEFAULT_COIN_CAP) {
    const safeCap =
      typeof cap === 'number' && Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : DEFAULT_COIN_CAP;
    const digits = safeCap >= 100 ? String(safeCap).length : 2;
    const safeVal = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
    const clamped = Math.min(safeCap, Math.max(0, safeVal));
    return String(clamped).padStart(digits, '0');
  }

  function nonNegativeInt(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.floor(val) : fallback;
  }

  function nonNegativeNum(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback;
  }

  function positiveNum(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
  }

  function clampStat(val, minVal, maxVal) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return minVal;
    return Math.round(Math.min(maxVal, Math.max(minVal, val)));
  }

  function normalizeEconomyConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawDecay =
      src.offline_decay_per_hour && typeof src.offline_decay_per_hour === 'object'
        ? src.offline_decay_per_hour
        : {};
    const rawTimer = src.timer_rewards && typeof src.timer_rewards === 'object' ? src.timer_rewards : {};

    let supplies = DEFAULT_ECONOMY_CONFIG.supplies;
    if (Array.isArray(src.supplies) && src.supplies.length > 0) {
      const normalizedSupplies = [];
      for (let i = 0; i < src.supplies.length; i += 1) {
        const s = src.supplies[i];
        if (!s || typeof s !== 'object' || typeof s.id !== 'string' || s.id.length === 0) continue;
        const eff = s.effects && typeof s.effects === 'object' ? s.effects : {};
        normalizedSupplies.push(
          Object.freeze({
            id: s.id,
            name: typeof s.name === 'string' && s.name.length > 0 ? s.name : s.id,
            cost: Math.max(1, nonNegativeInt(s.cost, 5)),
            desc: typeof s.desc === 'string' ? s.desc : '',
            effects: Object.freeze({
              vitality: nonNegativeInt(eff.vitality, 0),
              fullness: nonNegativeInt(eff.fullness, 0),
              mood: nonNegativeInt(eff.mood, 0),
              luck: nonNegativeInt(eff.luck, 0),
              xp: nonNegativeInt(eff.xp, 0),
            }),
          })
        );
      }
      if (normalizedSupplies.length > 0) supplies = Object.freeze(normalizedSupplies);
    }

    return Object.freeze({
      stat_min: nonNegativeInt(src.stat_min, DEFAULT_ECONOMY_CONFIG.stat_min),
      stat_max: Math.max(10, nonNegativeInt(src.stat_max, DEFAULT_ECONOMY_CONFIG.stat_max)),
      offline_decay_floor: clampStat(
        typeof src.offline_decay_floor === 'number'
          ? src.offline_decay_floor
          : DEFAULT_ECONOMY_CONFIG.offline_decay_floor,
        0,
        100
      ),
      offline_decay_per_hour: Object.freeze({
        vitality: nonNegativeNum(rawDecay.vitality, DEFAULT_ECONOMY_CONFIG.offline_decay_per_hour.vitality),
        fullness: nonNegativeNum(rawDecay.fullness, DEFAULT_ECONOMY_CONFIG.offline_decay_per_hour.fullness),
        mood: nonNegativeNum(rawDecay.mood, DEFAULT_ECONOMY_CONFIG.offline_decay_per_hour.mood),
      }),
      xp_per_level_base: positiveNum(src.xp_per_level_base, DEFAULT_ECONOMY_CONFIG.xp_per_level_base),
      xp_per_level_step: nonNegativeNum(src.xp_per_level_step, DEFAULT_ECONOMY_CONFIG.xp_per_level_step),
      pickup_xp: nonNegativeInt(src.pickup_xp, DEFAULT_ECONOMY_CONFIG.pickup_xp),
      checkin_base_coins: Math.max(1, nonNegativeInt(src.checkin_base_coins, DEFAULT_ECONOMY_CONFIG.checkin_base_coins)),
      checkin_streak_bonus_coins: nonNegativeInt(
        src.checkin_streak_bonus_coins,
        DEFAULT_ECONOMY_CONFIG.checkin_streak_bonus_coins
      ),
      checkin_max_streak_bonus: nonNegativeInt(
        src.checkin_max_streak_bonus,
        DEFAULT_ECONOMY_CONFIG.checkin_max_streak_bonus
      ),
      checkin_keys: nonNegativeInt(src.checkin_keys, DEFAULT_ECONOMY_CONFIG.checkin_keys),
      checkin_xp: nonNegativeInt(src.checkin_xp, DEFAULT_ECONOMY_CONFIG.checkin_xp),
      timer_rewards: Object.freeze({
        test: nonNegativeInt(rawTimer.test, DEFAULT_ECONOMY_CONFIG.timer_rewards.test),
        '25m': nonNegativeInt(rawTimer['25m'], DEFAULT_ECONOMY_CONFIG.timer_rewards['25m']),
        '45m': nonNegativeInt(rawTimer['45m'], DEFAULT_ECONOMY_CONFIG.timer_rewards['45m']),
        custom_per_min: positiveNum(rawTimer.custom_per_min, DEFAULT_ECONOMY_CONFIG.timer_rewards.custom_per_min),
      }),
      supplies,
    });
  }

  function getLevelTitle(level) {
    const safeLevel =
      typeof level === 'number' && Number.isFinite(level)
        ? Math.min(99, Math.max(1, Math.floor(level)))
        : 1;
    for (let i = 0; i < LEVEL_TITLE_TIERS.length; i += 1) {
      const tier = LEVEL_TITLE_TIERS[i];
      if (safeLevel >= tier.minLevel && safeLevel <= tier.maxLevel) {
        return tier.title;
      }
    }
    return LEVEL_TITLE_TIERS[LEVEL_TITLE_TIERS.length - 1].title;
  }

  function computeLevelProgress(xp, rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const totalXp = nonNegativeInt(xp, 0);
    let level = 1;
    let remaining = totalXp;
    let need = cfg.xp_per_level_base;

    while (remaining >= need && level < 99) {
      remaining -= need;
      level += 1;
      need = cfg.xp_per_level_base + (level - 1) * cfg.xp_per_level_step;
    }

    return {
      level,
      title: getLevelTitle(level),
      currentLevelXp: remaining,
      nextLevelXp: need,
      progressRatio: need > 0 ? Math.min(1, remaining / need) : 1,
    };
  }

  function sanitizeEconomyState(raw, rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const src = raw && typeof raw === 'object' ? raw : {};
    const xp = nonNegativeInt(src.xp, DEFAULT_ECONOMY_STATE.xp);
    const progress = computeLevelProgress(xp, cfg);
    const hasDeepPockets = Boolean(src.has_deep_pockets);
    const coinCap = hasDeepPockets ? DEEP_POCKETS_COIN_CAP : DEFAULT_COIN_CAP;
    const rawCoins = nonNegativeInt(src.coins, DEFAULT_ECONOMY_STATE.coins);
    const coins = Math.min(coinCap, rawCoins);
    const keys = Math.min(DEFAULT_KEY_CAP, nonNegativeInt(src.keys, DEFAULT_ECONOMY_STATE.keys));
    const totalEarned = Math.max(rawCoins, nonNegativeInt(src.total_coins_earned, DEFAULT_ECONOMY_STATE.total_coins_earned));
    const dateStr =
      typeof src.last_checkin_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.last_checkin_date)
        ? src.last_checkin_date
        : '';
    const dailyLuckDateStr =
      typeof src.daily_luck_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.daily_luck_date)
        ? src.daily_luck_date
        : '';
    const dailyLuck = clampStat(
      typeof src.daily_luck === 'number' && Number.isFinite(src.daily_luck)
        ? src.daily_luck
        : DEFAULT_ECONOMY_STATE.daily_luck,
      0,
      MAX_DAILY_LUCK
    );

    return {
      coins,
      keys,
      has_deep_pockets: hasDeepPockets,
      xp,
      level: progress.level,
      vitality: clampStat(
        typeof src.vitality === 'number' && Number.isFinite(src.vitality)
          ? src.vitality
          : DEFAULT_ECONOMY_STATE.vitality,
        cfg.stat_min,
        cfg.stat_max
      ),
      fullness: clampStat(
        typeof src.fullness === 'number' && Number.isFinite(src.fullness)
          ? src.fullness
          : DEFAULT_ECONOMY_STATE.fullness,
        cfg.stat_min,
        cfg.stat_max
      ),
      mood: clampStat(
        typeof src.mood === 'number' && Number.isFinite(src.mood) ? src.mood : DEFAULT_ECONOMY_STATE.mood,
        cfg.stat_min,
        cfg.stat_max
      ),
      luck: clampStat(
        typeof src.luck === 'number' && Number.isFinite(src.luck) ? src.luck : DEFAULT_ECONOMY_STATE.luck,
        0,
        MAX_STORED_LUCK
      ),
      daily_luck: dailyLuck,
      daily_luck_date: dailyLuckDateStr,
      last_checkin_date: dateStr,
      checkin_streak: dateStr ? nonNegativeInt(src.checkin_streak, 0) : 0,
      total_coins_earned: totalEarned,
      last_care_ts: nonNegativeInt(src.last_care_ts, 0),
    };
  }

  /**
   * 计算本地自然日 YYYY-MM-DD（使用本地时区，避免 UTC 跨午夜错位）。
   */
  function getLocalDateKey(nowMs = Date.now()) {
    const d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getYesterdayDateKey(nowMs = Date.now()) {
    const d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const yest = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    const y = yest.getFullYear();
    const m = String(yest.getMonth() + 1).padStart(2, '0');
    const day = String(yest.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /**
   * 校验当日幸运值是否跨自然日：若 daily_luck_date 非今日则自动归零并更新 daily_luck_date。
   */
  function resetDailyLuckIfNeeded(economy, nowMs = Date.now(), rawConfig = null) {
    const cur = sanitizeEconomyState(economy, rawConfig);
    const today = getLocalDateKey(nowMs);
    if (cur.daily_luck_date === today) {
      return cur;
    }
    if (cur.daily_luck === 0 && cur.daily_luck_date === '') {
      return cur;
    }
    return Object.assign({}, cur, {
      daily_luck: 0,
      daily_luck_date: today,
    });
  }

  /**
   * 获取指定本地自然日下生效的当日幸运值（0 ~ 10，跨日自动视作 0）。
   */
  function getEffectiveDailyLuck(economy, nowMs = Date.now()) {
    const cur = sanitizeEconomyState(economy);
    const today = getLocalDateKey(nowMs);
    if (cur.daily_luck_date !== today) return 0;
    return clampStat(cur.daily_luck, 0, MAX_DAILY_LUCK);
  }

  /**
   * 有效幸运值：基础幸运值 + 当日幸运值（0~10）+ 高心情温和加成 + 等级温和加成（永不为负）。
   */
  function computeEffectiveLuck(economy, nowMs = Date.now()) {
    const e = sanitizeEconomyState(economy);
    const dailyLuck = getEffectiveDailyLuck(e, nowMs);
    const moodBonus = e.mood >= 80 ? 1 : 0;
    const levelBonus = Math.floor(Math.max(0, e.level - 1) / 2);
    return Math.min(MAX_EFFECTIVE_LUCK, Math.max(0, e.luck + dailyLuck + moodBonus + levelBonus));
  }

  /**
   * 离线柔和衰减（零惩罚不逼肝）：
   *   - 仅当 last_care_ts > 0 且经过正向时间时温和降低活力/饱腹/心情；
   *   - 严格保底在 offline_decay_floor（默认 30），绝不饿死、绝不扣金币、绝不降级、绝不锁招式。
   */
  function applyOfflineDecay(economy, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const safeNow = nonNegativeInt(nowMs, Date.now());
    const cur = resetDailyLuckIfNeeded(economy, safeNow, cfg);

    if (cur.last_care_ts <= 0 || safeNow <= cur.last_care_ts) {
      return Object.assign({}, cur, {
        last_care_ts: cur.last_care_ts > 0 ? cur.last_care_ts : safeNow,
      });
    }

    const elapsedHours = (safeNow - cur.last_care_ts) / 3600000;
    if (elapsedHours < 0.05) {
      return cur;
    }

    const floor = cfg.offline_decay_floor;
    const decayField = (value, ratePerHour) => {
      if (value <= floor) return value;
      const decayed = value - elapsedHours * ratePerHour;
      return Math.round(Math.max(floor, decayed));
    };

    return Object.assign({}, cur, {
      vitality: decayField(cur.vitality, cfg.offline_decay_per_hour.vitality),
      fullness: decayField(cur.fullness, cfg.offline_decay_per_hour.fullness),
      mood: decayField(cur.mood, cfg.offline_decay_per_hour.mood),
      last_care_ts: safeNow,
    });
  }

  /**
   * 按本地自然日执行每日签到（同日防重复刷币/刷钥匙，连续签到递增小额奖励，额外固定赠送 +3 钥匙）。
   */
  function performDailyCheckin(economy, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const safeNow = nonNegativeInt(nowMs, Date.now());
    const cur = applyOfflineDecay(economy, safeNow, cfg);
    const today = getLocalDateKey(safeNow);

    if (cur.last_checkin_date === today) {
      return {
        ok: false,
        reason: 'already_checked_in',
        rewardCoins: 0,
        keysAdded: 0,
        keys: cur.keys,
        streak: cur.checkin_streak,
        economy: cur,
        message: '今天已经签过到啦，明天再来领币吧',
      };
    }

    const yesterday = getYesterdayDateKey(safeNow);
    const nextStreak = cur.last_checkin_date === yesterday ? cur.checkin_streak + 1 : 1;
    const bonus = Math.min(cfg.checkin_max_streak_bonus, (nextStreak - 1) * cfg.checkin_streak_bonus_coins);
    const rewardCoins = cfg.checkin_base_coins + bonus;
    const nextXp = cur.xp + cfg.checkin_xp;
    const progress = computeLevelProgress(nextXp, cfg);

    const coinCap = getCoinCap(cur);
    const nextKeys = Math.min(DEFAULT_KEY_CAP, cur.keys + cfg.checkin_keys);
    const keysAdded = nextKeys - cur.keys;
    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        coins: Math.min(coinCap, cur.coins + rewardCoins),
        keys: nextKeys,
        total_coins_earned: cur.total_coins_earned + rewardCoins,
        xp: nextXp,
        level: progress.level,
        mood: clampStat(cur.mood + 10, cfg.stat_min, cfg.stat_max),
        last_checkin_date: today,
        checkin_streak: nextStreak,
        last_care_ts: safeNow,
      }),
      cfg
    );

    const keyMsg = keysAdded > 0 ? `、+${keysAdded} 钥匙` : '（钥匙已达上限）';
    return {
      ok: true,
      reason: 'checked_in',
      rewardCoins,
      keysAdded,
      keys: nextEconomy.keys,
      streak: nextStreak,
      economy: nextEconomy,
      message: `签到成功！连签 ${nextStreak} 天，获得 +${rewardCoins}¢${keyMsg}`,
    };
  }

  /**
   * 消费金币购买养成补给（余额不足严格拦截，绝不扣为负数）。
   */
  function applyCareSupply(economy, supplyId, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const safeNow = nonNegativeInt(nowMs, Date.now());
    const cur = applyOfflineDecay(economy, safeNow, cfg);

    const supply = cfg.supplies.find((item) => item.id === supplyId);
    if (!supply) {
      return {
        ok: false,
        reason: 'unknown_supply',
        economy: cur,
        message: '未找到该补给品',
      };
    }

    if (cur.coins < supply.cost) {
      return {
        ok: false,
        reason: 'insufficient_coins',
        cost: supply.cost,
        economy: cur,
        message: `金币不足（需要 ${supply.cost}¢，当前 ${cur.coins}¢）`,
      };
    }

    const eff = supply.effects;
    const nextXp = cur.xp + (eff.xp || 0);
    const progress = computeLevelProgress(nextXp, cfg);

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        coins: cur.coins - supply.cost,
        xp: nextXp,
        level: progress.level,
        vitality: clampStat(cur.vitality + (eff.vitality || 0), cfg.stat_min, cfg.stat_max),
        fullness: clampStat(cur.fullness + (eff.fullness || 0), cfg.stat_min, cfg.stat_max),
        mood: clampStat(cur.mood + (eff.mood || 0), cfg.stat_min, cfg.stat_max),
        luck: clampStat(cur.luck + (eff.luck || 0), 0, MAX_STORED_LUCK),
        last_care_ts: safeNow,
      }),
      cfg
    );

    return {
      ok: true,
      reason: 'supply_applied',
      supply,
      spentCoins: supply.cost,
      economy: nextEconomy,
      message: `已投喂「${supply.name}」(-${supply.cost}¢)`,
    };
  }

  /**
   * 免费投喂桌面特殊掉落物（红心软糖 / 魂心冰饮）：不扣金币、饱食/心情满值时照常允许喂食并播放演出。
   */
  function applyFreeCareSupply(economy, supplyId, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const safeNow = nonNegativeInt(nowMs, Date.now());
    const cur = applyOfflineDecay(economy, safeNow, cfg);

    const supply = cfg.supplies.find((item) => item.id === supplyId);
    if (!supply) {
      return {
        ok: false,
        reason: 'unknown_supply',
        economy: cur,
        message: '未找到该补给品',
      };
    }

    const eff = supply.effects;
    const nextXp = cur.xp + (eff.xp || 0);
    const progress = computeLevelProgress(nextXp, cfg);

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        xp: nextXp,
        level: progress.level,
        vitality: clampStat(cur.vitality + (eff.vitality || 0), cfg.stat_min, cfg.stat_max),
        fullness: clampStat(cur.fullness + (eff.fullness || 0), cfg.stat_min, cfg.stat_max),
        mood: clampStat(cur.mood + (eff.mood || 0), cfg.stat_min, cfg.stat_max),
        luck: clampStat(cur.luck + (eff.luck || 0), 0, MAX_STORED_LUCK),
        last_care_ts: safeNow,
      }),
      cfg
    );

    return {
      ok: true,
      reason: 'free_supply_applied',
      supply,
      spentCoins: 0,
      economy: nextEconomy,
      message: `已喂食「${supply.name}」`,
    };
  }

  /**
   * 增加金币（仅允许正整数入账，用于拾取硬币或定时完成发币）。
   */
  function addCoins(economy, amount, options = {}) {
    const cfg = normalizeEconomyConfig(options.config);
    const safeNow = nonNegativeInt(options.nowMs, Date.now());
    const cur = sanitizeEconomyState(economy, cfg);

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return { ok: false, added: 0, economy: cur };
    }

    const added = Math.floor(amount);
    if (added <= 0) return { ok: false, added: 0, economy: cur };

    const xpGain = nonNegativeInt(options.xpGain, 0);
    const moodGain = nonNegativeInt(options.moodGain, 0);
    const nextXp = cur.xp + xpGain;
    const progress = computeLevelProgress(nextXp, cfg);
    const coinCap = getCoinCap(cur);
    const nextCoins = Math.min(coinCap, cur.coins + added);

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        coins: nextCoins,
        total_coins_earned: cur.total_coins_earned + added,
        xp: nextXp,
        level: progress.level,
        mood: clampStat(cur.mood + moodGain, cfg.stat_min, cfg.stat_max),
        last_care_ts: safeNow,
      }),
      cfg
    );

    return { ok: true, added, pocketAdded: nextCoins - cur.coins, coinCap, economy: nextEconomy };
  }

  /**
   * 原子扣减金币（余额不足或非法数量严格拦截，绝不允许余额为负）。
   */
  function spendCoins(economy, amount, options = {}) {
    const cfg = normalizeEconomyConfig(options.config);
    const safeNow = nonNegativeInt(options.nowMs, Date.now());
    const cur = sanitizeEconomyState(economy, cfg);

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return { ok: false, reason: 'invalid_amount', spent: 0, coins: cur.coins, economy: cur };
    }

    const cost = Math.floor(amount);
    if (cost <= 0) {
      return { ok: false, reason: 'invalid_amount', spent: 0, coins: cur.coins, economy: cur };
    }

    if (cur.coins < cost) {
      return {
        ok: false,
        reason: 'insufficient_coins',
        spent: 0,
        cost,
        coins: cur.coins,
        economy: cur,
      };
    }

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        coins: cur.coins - cost,
        last_care_ts: safeNow,
      }),
      cfg
    );

    return { ok: true, reason: 'spent', spent: cost, coins: nextEconomy.coins, economy: nextEconomy };
  }

  /**
   * 增加钥匙（仅允许正整数入账，严格遵守 99 上限）。
   */
  function addKeys(economy, amount, options = {}) {
    const cfg = normalizeEconomyConfig(options.config);
    const safeNow = nonNegativeInt(options.nowMs, Date.now());
    const cur = sanitizeEconomyState(economy, cfg);

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return { ok: false, added: 0, pocketAdded: 0, keysAdded: 0, keys: cur.keys, economy: cur };
    }

    const added = Math.floor(amount);
    if (added <= 0) {
      return { ok: false, added: 0, pocketAdded: 0, keysAdded: 0, keys: cur.keys, economy: cur };
    }

    const nextKeys = Math.min(DEFAULT_KEY_CAP, cur.keys + added);
    const pocketAdded = nextKeys - cur.keys;
    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        keys: nextKeys,
        last_care_ts: safeNow,
      }),
      cfg
    );

    return {
      ok: true,
      added,
      pocketAdded,
      keysAdded: pocketAdded,
      keys: nextEconomy.keys,
      keyCap: DEFAULT_KEY_CAP,
      economy: nextEconomy,
    };
  }

  /**
   * 原子扣减钥匙（数量不足或非法数量严格拦截，绝不允许钥匙为负）。
   */
  function spendKeys(economy, amount, options = {}) {
    const cfg = normalizeEconomyConfig(options.config);
    const safeNow = nonNegativeInt(options.nowMs, Date.now());
    const cur = sanitizeEconomyState(economy, cfg);

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return { ok: false, reason: 'invalid_amount', spent: 0, keys: cur.keys, economy: cur };
    }

    const cost = Math.floor(amount);
    if (cost <= 0) {
      return { ok: false, reason: 'invalid_amount', spent: 0, keys: cur.keys, economy: cur };
    }

    if (cur.keys < cost) {
      return {
        ok: false,
        reason: 'insufficient_keys',
        spent: 0,
        cost,
        keys: cur.keys,
        economy: cur,
      };
    }

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        keys: cur.keys - cost,
        last_care_ts: safeNow,
      }),
      cfg
    );

    return { ok: true, reason: 'spent', spent: cost, keys: nextEconomy.keys, economy: nextEconomy };
  }

  /**
   * 联动 #416 深口袋：当已收集道具包含 #416 时自动开启 has_deep_pockets = true（硬币上限 99 -> 999）。
   */
  function syncDeepPockets(economy, collectedItemIds, rawConfig = null) {
    const has416 =
      Array.isArray(collectedItemIds) && collectedItemIds.some((id) => Number(id) === DEEP_POCKETS_ITEM_ID);
    const src = economy && typeof economy === 'object' ? economy : {};
    if (has416 && !src.has_deep_pockets) {
      return sanitizeEconomyState(Object.assign({}, src, { has_deep_pockets: true }), rawConfig);
    }
    return sanitizeEconomyState(src, rawConfig);
  }

  /**
   * 定时正常归零发币核算（取消时不调用；自定义按每分钟 0.6¢ 向上取整）。
   */
  function computeTimerRewardCoins(mode, minutes = null, rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const rewards = cfg.timer_rewards;
    if (mode === 'test') return rewards.test;
    if (mode === '25m') return rewards['25m'];
    if (mode === '45m') return rewards['45m'];
    if (mode === 'custom') {
      const m = Number(minutes);
      if (!Number.isSafeInteger(m) || m < 1 || m > 180) return 0;
      return Math.max(1, Math.ceil(m * rewards.custom_per_min));
    }
    return 0;
  }

  /**
   * 幸运硬币结算（方案 A）：
   *   - 每次入账 +count¢（满币上限时依然增加当日幸运值至 +10 上限，不溢币）；
   *   - 跨自然日先自动清零再累加，更新 daily_luck_date。
   */
  function addLuckyPennyReward(economy, options = {}) {
    const cfg = normalizeEconomyConfig(options.config);
    const safeNow = nonNegativeInt(options.nowMs, Date.now());
    const cur = resetDailyLuckIfNeeded(economy, safeNow, cfg);
    const count =
      typeof options.count === 'number' && Number.isFinite(options.count) && options.count >= 1
        ? Math.min(24, Math.floor(options.count))
        : 1;
    const today = getLocalDateKey(safeNow);
    const xpGain = nonNegativeInt(options.xpGain, count * cfg.pickup_xp);
    const moodGain = nonNegativeInt(options.moodGain, Math.min(12, count));
    const nextXp = cur.xp + xpGain;
    const progress = computeLevelProgress(nextXp, cfg);
    const coinCap = getCoinCap(cur);
    const nextCoins = Math.min(coinCap, cur.coins + count);
    const dailyLuckBefore = cur.daily_luck;
    const dailyLuckAfter = Math.min(MAX_DAILY_LUCK, dailyLuckBefore + count);
    const dailyLuckAdded = dailyLuckAfter - dailyLuckBefore;

    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        coins: nextCoins,
        total_coins_earned: cur.total_coins_earned + count,
        xp: nextXp,
        level: progress.level,
        mood: clampStat(cur.mood + moodGain, cfg.stat_min, cfg.stat_max),
        daily_luck: dailyLuckAfter,
        daily_luck_date: today,
        last_care_ts: safeNow,
      }),
      cfg
    );

    return {
      ok: true,
      count,
      added: count,
      pocketAdded: nextCoins - cur.coins,
      coinCap,
      dailyLuckBefore,
      dailyLuckAfter,
      dailyLuckAdded,
      dailyLuckMaxed: dailyLuckBefore >= MAX_DAILY_LUCK,
      economy: nextEconomy,
    };
  }

  /**
   * 消耗糖梅状态值（活力 / 饱食度 / 心情，供逆位「VI - 恋人？」等以状态换道具效果使用）。
   * 各字段单次扣减严格夹紧在 [0, 50]，结果安全夹紧在 [stat_min, stat_max]，绝不为负。
   */
  function applyStatusCost(economy, cost = null, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const cur = resetDailyLuckIfNeeded(economy, nowMs, cfg);
    const c = cost && typeof cost === 'object' ? cost : {};
    const clampCost = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return Math.min(50, Math.round(n));
    };
    const vitCost = clampCost(c.vitality);
    const fullCost = clampCost(c.fullness);
    const moodCost = clampCost(c.mood);
    const safeNow = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
    const nextVitality = clampStat(cur.vitality - vitCost, cfg.stat_min, cfg.stat_max);
    const nextFullness = clampStat(cur.fullness - fullCost, cfg.stat_min, cfg.stat_max);
    const nextMood = clampStat(cur.mood - moodCost, cfg.stat_min, cfg.stat_max);
    const nextEconomy = sanitizeEconomyState(
      Object.assign({}, cur, {
        vitality: nextVitality,
        fullness: nextFullness,
        mood: nextMood,
        last_care_ts: safeNow,
      }),
      cfg
    );
    return {
      ok: true,
      costApplied: {
        vitality: Math.max(0, cur.vitality - nextEconomy.vitality),
        fullness: Math.max(0, cur.fullness - nextEconomy.fullness),
        mood: Math.max(0, cur.mood - nextEconomy.mood),
      },
      economy: nextEconomy,
    };
  }

  function buildEconomyView(economy, nowMs = Date.now(), rawConfig = null) {
    const cfg = normalizeEconomyConfig(rawConfig);
    const e = resetDailyLuckIfNeeded(economy, nowMs, cfg);
    const progress = computeLevelProgress(e.xp, cfg);
    const today = getLocalDateKey(nowMs);
    const yesterday = getYesterdayDateKey(nowMs);
    const effectiveLuck = computeEffectiveLuck(e, nowMs);
    const previewStreak = e.last_checkin_date === yesterday ? e.checkin_streak + 1 : 1;
    const previewBonus = Math.min(cfg.checkin_max_streak_bonus, (previewStreak - 1) * cfg.checkin_streak_bonus_coins);
    const nextCheckinReward = cfg.checkin_base_coins + previewBonus;
    return Object.assign({}, e, {
      coinCap: getCoinCap(e),
      keyCap: DEFAULT_KEY_CAP,
      maxDailyLuck: MAX_DAILY_LUCK,
      title: progress.title,
      currentLevelXp: progress.currentLevelXp,
      nextLevelXp: progress.nextLevelXp,
      xpProgressRatio: progress.progressRatio,
      effectiveLuck,
      checkedInToday: e.last_checkin_date === today,
      nextCheckinReward,
      nextCheckinKeys: cfg.checkin_keys,
      supplies: cfg.supplies,
    });
  }

  return {
    DEFAULT_COIN_CAP,
    DEEP_POCKETS_COIN_CAP,
    DEFAULT_KEY_CAP,
    DEEP_POCKETS_ITEM_ID,
    DEFAULT_CHECKIN_KEYS,
    MAX_DAILY_LUCK,
    DEFAULT_ECONOMY_STATE,
    DEFAULT_ECONOMY_CONFIG,
    LEVEL_TITLES,
    LEVEL_TITLE_TIERS,
    getLevelTitle,
    getCoinCap,
    formatPickupCount,
    normalizeEconomyConfig,
    sanitizeEconomyState,
    getLocalDateKey,
    getYesterdayDateKey,
    resetDailyLuckIfNeeded,
    getEffectiveDailyLuck,
    computeLevelProgress,
    computeEffectiveLuck,
    applyOfflineDecay,
    performDailyCheckin,
    applyCareSupply,
    applyFreeCareSupply,
    applyStatusCost,
    addCoins,
    addLuckyPennyReward,
    spendCoins,
    addKeys,
    spendKeys,
    syncDeepPockets,
    computeTimerRewardCoins,
    buildEconomyView,
  };
});
