/**
 * 糖梅宝宝桌宠 · 桌面实体硬币固定对象池与飘字引擎（M5.1）
 *
 * 单一职责：
 *   - 固定预分配硬币对象池（硬上限默认 12 枚，满池按 oldest 原地淘汰复用，运行期零新建对象）
 *     与拾取浮动文字池（上限 16 条）。
 *   - 支持铜币（penny +1¢）/ 镍币（nickel +5¢）/ 银币（dime +10¢）原版 30 FPS 生命周期：
 *       Appear（33 帧，DropSound@23 触发 penny_drop 音效，抛物线落到 workArea 夹紧落点）
 *       → Idle（30 帧循环闪光，存活 15 秒，末 3 秒闪烁淡出）
 *       → 点击拾取（Collect 14 帧 + 播放 penny_pickup + 飘字 + 广播 coin:collect）。
 *   - 支持台球反弹高面额概率滚动（含 luck 幸运值温和正向加成）与确定性 RNG 注入。
 *   - 进入溜溜笛收起态或退出程序时支持 clear() 立即清场。
 *
 * 禁止：
 *   - 禁止操作 Canvas / DOM / Electron / fs；禁止直接修改持久化余额（须经主进程账本）。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    let v102Drops = null;
    try {
      v102Drops = require('../core/v102_drops.js');
    } catch (_err) {
      v102Drops = null;
    }
    module.exports = factory(v102Drops);
  } else {
    const api = factory(root.BabyPlum ? root.BabyPlum.v102Drops : null);
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.CoinPool = api.CoinPool;
    root.BabyPlum.DEFAULT_COINS_CONFIG = api.DEFAULT_COINS_CONFIG;
    root.BabyPlum.normalizeCoinsConfig = api.normalizeCoinsConfig;
    root.BabyPlum.rollBounceCoinKind = api.rollBounceCoinKind;
    root.BabyPlum.GOLDEN_PENNY_STREAK_REACT_THRESHOLD = api.GOLDEN_PENNY_STREAK_REACT_THRESHOLD;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (v102Drops) {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const COIN_FPS = 30;
  const APPEAR_TICKS = 33;
  const DROP_SOUND_TICK = 23;
  const IDLE_TICKS = 30;
  const COLLECT_TICKS = 14;
  const CLICKABLE_APPEAR_TICK = 7;
  const GOLDEN_LIFETIME_MS = 12000;
  const GOLDEN_BLINK_LAST_MS = 2000;
  const GOLDEN_DISAPPEAR_RATE = 0.08;
  const GOLDEN_PENNY_STREAK_REACT_THRESHOLD = 10;
  const GOLDEN_TELEPORT_MARGIN_PX = 48;
  const GOLDEN_TELEPORT_MIN_DIST_PX = 120;
  const GOLDEN_OFFLINE_MAX_COINS = 30;
  const GOLDEN_COLLECT_FX_MS = 380;
  const GOLDEN_APPEAR_FLASH_MS = 340;
  const GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS = 100;
  const MAX_COIN_FX = 16;
  const POOL_STORAGE_CAPACITY = 36;
  const VACUUM_SFX_MIN_INTERVAL_MS = 45;
  const VACUUM_DEFAULT_STAGGER_MS = 52;
  const VACUUM_DEFAULT_DURATION_MS = 380;

  const DEFAULT_COINS_CONFIG = Object.freeze({
    max_coins: 12,
    recycle_policy: 'oldest',
    lifetime_ms: 15000,
    blink_last_ms: 3000,
    blink_interval_ms: 120,
    scatter_min_px: 48,
    scatter_max_px: 96,
    hit_radius_px: 22,
    coin_scale: 2,
    float_duration_ms: 950,
    float_rise_px: 34,
    bounce_max_drops: 2,
    bounce_rates: Object.freeze({
      nickel: 0.14,
      dime: 0.04,
      luck_nickel_per_point: 0.012,
      luck_dime_per_point: 0.005,
      max_nickel_rate: 0.30,
      max_dime_rate: 0.14,
    }),
    values: Object.freeze({
      penny: 1,
      nickel: 5,
      dime: 10,
      golden: 1,
      lucky: 1,
    }),
  });

  const FLOAT_COLORS = Object.freeze({
    penny: '#fde047',
    nickel: '#38bdf8',
    dime: '#f8fafc',
    golden: '#facc15',
    lucky: '#4ade80',
    timer: '#4ade80',
  });

  function positiveNum(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
  }

  function nonNegativeNum(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback;
  }

  function positiveInt(val, fallback) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.floor(val) : fallback;
  }

  function normalizeCoinsConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawRates = src.bounce_rates && typeof src.bounce_rates === 'object' ? src.bounce_rates : {};
    const rawVals = src.values && typeof src.values === 'object' ? src.values : {};

    const scatterMin = positiveNum(src.scatter_min_px, DEFAULT_COINS_CONFIG.scatter_min_px);
    const scatterMax = Math.max(scatterMin, positiveNum(src.scatter_max_px, DEFAULT_COINS_CONFIG.scatter_max_px));

    return Object.freeze({
      max_coins: positiveInt(src.max_coins, DEFAULT_COINS_CONFIG.max_coins),
      recycle_policy: src.recycle_policy === 'oldest' ? 'oldest' : 'oldest',
      lifetime_ms: positiveNum(src.lifetime_ms, DEFAULT_COINS_CONFIG.lifetime_ms),
      blink_last_ms: nonNegativeNum(src.blink_last_ms, DEFAULT_COINS_CONFIG.blink_last_ms),
      blink_interval_ms: positiveNum(src.blink_interval_ms, DEFAULT_COINS_CONFIG.blink_interval_ms),
      scatter_min_px: scatterMin,
      scatter_max_px: scatterMax,
      hit_radius_px: positiveNum(src.hit_radius_px, DEFAULT_COINS_CONFIG.hit_radius_px),
      coin_scale: positiveNum(src.coin_scale, DEFAULT_COINS_CONFIG.coin_scale),
      float_duration_ms: positiveNum(src.float_duration_ms, DEFAULT_COINS_CONFIG.float_duration_ms),
      float_rise_px: positiveNum(src.float_rise_px, DEFAULT_COINS_CONFIG.float_rise_px),
      bounce_max_drops: positiveInt(src.bounce_max_drops, DEFAULT_COINS_CONFIG.bounce_max_drops),
      bounce_rates: Object.freeze({
        nickel: nonNegativeNum(rawRates.nickel, DEFAULT_COINS_CONFIG.bounce_rates.nickel),
        dime: nonNegativeNum(rawRates.dime, DEFAULT_COINS_CONFIG.bounce_rates.dime),
        luck_nickel_per_point: nonNegativeNum(
          rawRates.luck_nickel_per_point,
          DEFAULT_COINS_CONFIG.bounce_rates.luck_nickel_per_point
        ),
        luck_dime_per_point: nonNegativeNum(
          rawRates.luck_dime_per_point,
          DEFAULT_COINS_CONFIG.bounce_rates.luck_dime_per_point
        ),
        max_nickel_rate: nonNegativeNum(
          rawRates.max_nickel_rate,
          DEFAULT_COINS_CONFIG.bounce_rates.max_nickel_rate
        ),
        max_dime_rate: nonNegativeNum(rawRates.max_dime_rate, DEFAULT_COINS_CONFIG.bounce_rates.max_dime_rate),
      }),
      values: Object.freeze({
        penny: positiveInt(rawVals.penny, DEFAULT_COINS_CONFIG.values.penny),
        nickel: positiveInt(rawVals.nickel, DEFAULT_COINS_CONFIG.values.nickel),
        dime: positiveInt(rawVals.dime, DEFAULT_COINS_CONFIG.values.dime),
        golden: positiveInt(rawVals.golden, DEFAULT_COINS_CONFIG.values.golden),
        lucky: positiveInt(rawVals.lucky, DEFAULT_COINS_CONFIG.values.lucky),
      }),
    });
  }

  /**
   * 按配置概率与当前幸运值滚动台球反弹掉落硬币类型（支持确定性 RNG 注入）。
   */
  function rollBounceCoinKind(luck = 0, rawConfig = null, randomFn = Math.random) {
    const cfg = normalizeCoinsConfig(rawConfig);
    const rates = cfg.bounce_rates;
    const safeLuck = typeof luck === 'number' && Number.isFinite(luck) && luck > 0 ? luck : 0;

    const dimeRate = Math.min(rates.max_dime_rate, rates.dime + safeLuck * rates.luck_dime_per_point);
    const nickelRate = Math.min(rates.max_nickel_rate, rates.nickel + safeLuck * rates.luck_nickel_per_point);

    const rawRoll = typeof randomFn === 'function' ? randomFn() : Math.random();
    const r = Number.isFinite(rawRoll) ? Math.min(0.999999, Math.max(0, rawRoll)) : 0.5;

    if (r < dimeRate) return 'dime';
    if (r < dimeRate + nickelRate) return 'nickel';
    return 'penny';
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function createCoinSlot() {
    return {
      active: false,
      seq: 0,
      kind: 'penny',
      value: 1,
      source: '',
      phase: 'appear', // 'appear' | 'idle' | 'collect'
      startX: 0,
      startY: 0,
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      hitRadius: DEFAULT_COINS_CONFIG.hit_radius_px,
      scale: DEFAULT_COINS_CONFIG.coin_scale,
      animTick: 0,
      dropSoundPlayed: false,
      dropSoundDelayMs: 0,
      dropSoundElapsedMs: 0,
      landedAgeMs: 0,
      lifetimeMs: DEFAULT_COINS_CONFIG.lifetime_ms,
      blinkLastMs: DEFAULT_COINS_CONFIG.blink_last_ms,
      workArea: null,
      viewport: null,
      alpha: 1,
      blinkHidden: false,
      collected: false,
      hovered: false,
      fromCard: false,
      fromChest: false,
      goldenRespawnCount: 0,
      streakReacted: false,
      autoVacuum: false,
      muteDropSfx: false,
      vacuumBatchId: 0,
      vacuumStartX: 0,
      vacuumStartY: 0,
      vacuumTargetX: 0,
      vacuumTargetY: 0,
      vacuumDelayMs: 0,
      vacuumElapsedMs: 0,
      vacuumDurationMs: VACUUM_DEFAULT_DURATION_MS,
      baseScale: DEFAULT_COINS_CONFIG.coin_scale,
    };
  }

  function resetCoinSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.kind = 'penny';
    slot.value = 1;
    slot.source = '';
    slot.phase = 'appear';
    slot.startX = 0;
    slot.startY = 0;
    slot.targetX = 0;
    slot.targetY = 0;
    slot.x = 0;
    slot.y = 0;
    slot.hitRadius = DEFAULT_COINS_CONFIG.hit_radius_px;
    slot.scale = DEFAULT_COINS_CONFIG.coin_scale;
    slot.animTick = 0;
    slot.dropSoundPlayed = false;
    slot.dropSoundDelayMs = 0;
    slot.dropSoundElapsedMs = 0;
    slot.landedAgeMs = 0;
    slot.lifetimeMs = DEFAULT_COINS_CONFIG.lifetime_ms;
    slot.blinkLastMs = DEFAULT_COINS_CONFIG.blink_last_ms;
    slot.workArea = null;
    slot.viewport = null;
    slot.alpha = 1;
    slot.blinkHidden = false;
    slot.collected = false;
    slot.hovered = false;
    slot.fromCard = false;
    slot.fromChest = false;
    slot.goldenRespawnCount = 0;
    slot.streakReacted = false;
    slot.autoVacuum = false;
    slot.muteDropSfx = false;
    slot.vacuumBatchId = 0;
    slot.vacuumStartX = 0;
    slot.vacuumStartY = 0;
    slot.vacuumTargetX = 0;
    slot.vacuumTargetY = 0;
    slot.vacuumDelayMs = 0;
    slot.vacuumElapsedMs = 0;
    slot.vacuumDurationMs = VACUUM_DEFAULT_DURATION_MS;
    slot.baseScale = DEFAULT_COINS_CONFIG.coin_scale;
  }

  function createFloatSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      startY: 0,
      text: '',
      color: '#fde047',
      large: false,
      ageMs: 0,
      durationMs: DEFAULT_COINS_CONFIG.float_duration_ms,
      alpha: 0,
    };
  }

  function createCoinFxSlot() {
    return {
      active: false,
      seq: 0,
      type: 'collect_burst', // 'collect_burst' | 'appear_flash'
      kind: 'golden',
      x: 0,
      y: 0,
      scale: DEFAULT_COINS_CONFIG.coin_scale,
      ageMs: 0,
      durationMs: GOLDEN_COLLECT_FX_MS,
      animTick: 0,
      alpha: 1,
      seed: 0,
      sparklesOnly: false,
    };
  }

  function resetCoinFxSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.type = 'collect_burst';
    slot.kind = 'golden';
    slot.x = 0;
    slot.y = 0;
    slot.scale = DEFAULT_COINS_CONFIG.coin_scale;
    slot.ageMs = 0;
    slot.durationMs = GOLDEN_COLLECT_FX_MS;
    slot.animTick = 0;
    slot.alpha = 0;
    slot.seed = 0;
    slot.sparklesOnly = false;
  }

  function clampToWorkArea(x, y, workArea, viewport, margin) {
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;

    const ax = workArea && Number.isFinite(workArea.x) ? Math.max(0, workArea.x) : 0;
    const ay = workArea && Number.isFinite(workArea.y) ? Math.max(0, workArea.y) : 0;
    const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
    const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : vh;

    const minX = ax + margin;
    const maxX = Math.max(minX, Math.min(vw - margin, ax + aw - margin));
    const minY = ay + margin;
    const maxY = Math.max(minY, Math.min(vh - margin, ay + ah - margin));

    return {
      x: Math.round(Math.min(maxX, Math.max(minX, x))),
      y: Math.round(Math.min(maxY, Math.max(minY, y))),
      minX,
      maxX,
      minY,
      maxY,
    };
  }

  function pickGoldenTeleportPoint(prevX, prevY, workArea, viewport, rand01Fn) {
    const bounds = clampToWorkArea(prevX, prevY, workArea, viewport, GOLDEN_TELEPORT_MARGIN_PX);
    const spanX = Math.max(0, bounds.maxX - bounds.minX);
    const spanY = Math.max(0, bounds.maxY - bounds.minY);
    let best = null;
    let bestDist = -1;

    for (let attempt = 0; attempt < 16; attempt += 1) {
      const cx = Math.round(bounds.minX + rand01Fn() * spanX);
      const cy = Math.round(bounds.minY + rand01Fn() * spanY);
      const dist = Math.hypot(cx - prevX, cy - prevY);
      if (dist >= GOLDEN_TELEPORT_MIN_DIST_PX) {
        return { x: cx, y: cy };
      }
      if (dist > bestDist) {
        bestDist = dist;
        best = { x: cx, y: cy };
      }
    }

    // 极窄视口兜底：比较四角，取距离上次位置最远的安全点
    const corners = [
      { x: Math.round(bounds.minX), y: Math.round(bounds.minY) },
      { x: Math.round(bounds.maxX), y: Math.round(bounds.minY) },
      { x: Math.round(bounds.minX), y: Math.round(bounds.maxY) },
      { x: Math.round(bounds.maxX), y: Math.round(bounds.maxY) },
    ];
    for (let i = 0; i < corners.length; i += 1) {
      const dist = Math.hypot(corners[i].x - prevX, corners[i].y - prevY);
      if (dist > bestDist) {
        bestDist = dist;
        best = corners[i];
      }
    }
    return best || { x: bounds.x, y: bounds.y };
  }

  class CoinPool {
    constructor(options = {}) {
      const { eventBus = null, config = null, now = defaultNow, random = Math.random } = options;

      this._eventBus = eventBus && typeof eventBus.emit === 'function' ? eventBus : null;
      this._config = normalizeCoinsConfig(config);
      this._now = typeof now === 'function' ? now : defaultNow;
      this._random = typeof random === 'function' ? random : Math.random;

      this._maxCoins = this._config.max_coins;
      this._poolCapacity = Math.max(POOL_STORAGE_CAPACITY, this._maxCoins);
      this._maxFloats = 16;
      this._maxCoinFx = MAX_COIN_FX;

      this._coins = new Array(this._poolCapacity);
      for (let i = 0; i < this._poolCapacity; i += 1) {
        this._coins[i] = createCoinSlot();
      }

      this._floats = new Array(this._maxFloats);
      for (let i = 0; i < this._maxFloats; i += 1) {
        this._floats[i] = createFloatSlot();
      }

      this._coinFx = new Array(this._maxCoinFx);
      for (let i = 0; i < this._maxCoinFx; i += 1) {
        this._coinFx[i] = createCoinFxSlot();
      }

      this._activeCoinCount = 0;
      this._activeFloatCount = 0;
      this._activeCoinFxCount = 0;
      this._coinSeq = 0;
      this._floatSeq = 0;
      this._coinFxSeq = 0;
      this._recycledCount = 0;
      this._vacuumBatchSeq = 0;
      this._lastVacuumSfxMs = -Infinity;
      this._vacuumBatches = new Map();
      this._preVacuumSettled = new Map();
    }

    _rand01() {
      const v = this._random();
      if (!Number.isFinite(v)) return 0.5;
      return Math.min(0.999999, Math.max(0, v));
    }

    getConfig() {
      return this._config;
    }

    getMaxCoins() {
      return this._maxCoins;
    }

    getPoolCapacity() {
      return this._poolCapacity;
    }

    getActiveCoinCount() {
      return this._activeCoinCount;
    }

    getAutoVacuumCoinCount() {
      let count = 0;
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const c = this._coins[i];
        if (c.active && c.autoVacuum) count += 1;
      }
      return count;
    }

    getActiveCountByKind(kind) {
      let count = 0;
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const c = this._coins[i];
        if (c.active && !c.collected && !c.autoVacuum && c.phase !== 'collect' && c.phase !== 'vacuum' && c.kind === kind) {
          count += 1;
        }
      }
      return count;
    }

    getRecycledCount() {
      return this._recycledCount;
    }

    getCoinSlots() {
      return this._coins;
    }

    getFloatSlots() {
      return this._floats;
    }

    getCoinFxSlots() {
      return this._coinFx;
    }

    getActiveCoinFxCount() {
      return this._activeCoinFxCount;
    }

    _spawnCoinFx(spec) {
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.x) || !Number.isFinite(spec.y)) {
        return null;
      }
      let target = null;
      let oldest = null;
      for (let i = 0; i < this._maxCoinFx; i += 1) {
        const s = this._coinFx[i];
        if (!s.active) {
          target = s;
          break;
        }
        if (!oldest || s.seq < oldest.seq) oldest = s;
      }
      const reused = !target;
      if (!target) target = oldest;

      resetCoinFxSlot(target);
      this._coinFxSeq += 1;
      target.active = true;
      target.seq = this._coinFxSeq;
      target.type = spec.type === 'appear_flash' ? 'appear_flash' : 'collect_burst';
      target.kind = typeof spec.kind === 'string' ? spec.kind : 'golden';
      target.x = spec.x;
      target.y = spec.y;
      target.scale = Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : this._config.coin_scale;
      target.ageMs = 0;
      target.durationMs = positiveNum(
        spec.durationMs,
        target.type === 'appear_flash' ? GOLDEN_APPEAR_FLASH_MS : GOLDEN_COLLECT_FX_MS
      );
      target.animTick = 0;
      target.alpha = 1;
      target.seed = Number.isFinite(spec.seed) ? spec.seed : this._rand01() * Math.PI * 2;
      target.sparklesOnly = Boolean(spec.sparklesOnly);

      if (!reused) {
        this._activeCoinFxCount += 1;
      }
      return target;
    }

    spawnFloatingText(spec) {
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.x) || !Number.isFinite(spec.y)) {
        return null;
      }
      const text = typeof spec.text === 'string' && spec.text.length > 0 ? spec.text : '';
      if (!text) return null;

      let target = null;
      let oldest = null;
      for (let i = 0; i < this._maxFloats; i += 1) {
        const slot = this._floats[i];
        if (!slot.active) {
          target = slot;
          break;
        }
        if (!oldest || slot.seq < oldest.seq) oldest = slot;
      }

      let reused = false;
      if (!target) {
        target = oldest;
        reused = true;
      }

      this._floatSeq += 1;
      target.active = true;
      target.seq = this._floatSeq;
      target.x = spec.x;
      target.y = spec.y;
      target.startY = spec.y;
      target.text = text;
      target.color = typeof spec.color === 'string' && spec.color.length > 0 ? spec.color : FLOAT_COLORS.penny;
      target.large = Boolean(spec.large);
      target.ageMs = 0;
      target.durationMs = positiveNum(spec.durationMs, this._config.float_duration_ms);
      target.alpha = 1;

      if (!reused) {
        this._activeFloatCount += 1;
      }
      return target;
    }

    /**
     * 解析一次产币规格的面额与类型（供桌面掉币与自动入账共用同一概率与面额口径）。
     * @param {object} spec
     * @returns {{ kind: 'penny' | 'nickel' | 'dime', value: number }}
     */
    resolveCoinSpec(spec) {
      const src = spec && typeof spec === 'object' ? spec : {};
      let kind = 'penny';
      if (
        src.kind === 'penny' ||
        src.kind === 'nickel' ||
        src.kind === 'dime' ||
        src.kind === 'golden' ||
        src.kind === 'lucky'
      ) {
        kind = src.kind;
      } else if (src.allowHighTier) {
        kind = rollBounceCoinKind(src.luck || 0, this._config, this._random);
      }
      const value = this._config.values[kind] || 1;
      return { kind, value };
    }

    /**
     * 在宠物身旁抛物弹跳掉落一枚实体硬币（满池时淘汰最老 1 枚，落点严格夹紧在 workArea 内）。
     */
    spawnCoin(spec) {
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.originX) || !Number.isFinite(spec.originY)) {
        return null;
      }

      const resolved = this.resolveCoinSpec(spec);
      const kind = resolved.kind;
      const value = resolved.value;

      // 同屏活跃金硬币严格 <= 1
      if (kind === 'golden' && this.getActiveCountByKind('golden') >= 1) {
        return null;
      }

      const isAutoVacuum = Boolean(spec.autoVacuum);
      const margin = kind === 'golden' ? GOLDEN_TELEPORT_MARGIN_PX : this._config.hit_radius_px + 12;
      const clampedStart = clampToWorkArea(spec.originX, spec.originY, spec.workArea, spec.viewport, margin);

      let clampedTarget;
      const useSideClear =
        !isAutoVacuum &&
        !spec.skipSideClearance &&
        v102Drops &&
        typeof v102Drops.computeSideClearLanding === 'function' &&
        (!Number.isFinite(spec.targetX) || spec.enforceSideClearance === true);
      if (useSideClear) {
        const landing = v102Drops.computeSideClearLanding({
          petX: Number.isFinite(spec.petX) ? spec.petX : spec.originX,
          petY: Number.isFinite(spec.petY) ? spec.petY : spec.originY,
          originX: spec.originX,
          originY: spec.originY,
          rawTargetX: Number.isFinite(spec.targetX) ? spec.targetX : undefined,
          rawTargetY: Number.isFinite(spec.targetY) ? spec.targetY : undefined,
          petHitRadius: spec.petHitRadius,
          petTempScale: spec.petTempScale,
          petClearHalfW: spec.petClearHalfW,
          dropRadius: this._config.hit_radius_px,
          margin,
          extraScatterX: Math.max(24, this._config.scatter_max_px - this._config.scatter_min_px),
          ySpread: 56,
          fanIndex: spec.fanIndex,
          fanTotal: spec.fanTotal,
          preferredSide: spec.preferredSide,
          workArea: spec.workArea,
          viewport: spec.viewport,
          random: () => this._rand01(),
        });
        clampedTarget = { x: landing.x, y: landing.y };
      } else {
        const angle = this._rand01() * Math.PI * 2;
        const dist =
          this._config.scatter_min_px + this._rand01() * (this._config.scatter_max_px - this._config.scatter_min_px);
        const rawTargetX = Number.isFinite(spec.targetX) ? spec.targetX : spec.originX + Math.cos(angle) * dist;
        const rawTargetY = Number.isFinite(spec.targetY) ? spec.targetY : spec.originY + Math.sin(angle) * dist * 0.72;
        clampedTarget = clampToWorkArea(rawTargetX, rawTargetY, spec.workArea, spec.viewport, margin);
      }

      let targetSlot = null;
      let oldestSlot = null;

      if (isAutoVacuum) {
        // 优先使用扩展槽位（12..35），再使用常规池中的空闲槽位，绝不挤占正常桌面硬币
        for (let i = this._maxCoins; i < this._poolCapacity; i += 1) {
          const slot = this._coins[i];
          if (!slot.active) {
            targetSlot = slot;
            break;
          }
          if (slot.autoVacuum && (!oldestSlot || slot.seq < oldestSlot.seq)) {
            oldestSlot = slot;
          }
        }
        if (!targetSlot) {
          for (let i = 0; i < this._maxCoins; i += 1) {
            const slot = this._coins[i];
            if (!slot.active) {
              targetSlot = slot;
              break;
            }
            if (slot.autoVacuum && (!oldestSlot || slot.seq < oldestSlot.seq)) {
              oldestSlot = slot;
            }
          }
        }
      } else {
        // 常规掉落严格守 12 枚上限（仅在 0.._maxCoins-1 内分配与淘汰，不计 autoVacuum 槽位）
        for (let i = 0; i < this._maxCoins; i += 1) {
          const slot = this._coins[i];
          if (!slot.active) {
            targetSlot = slot;
            break;
          }
          if (!slot.autoVacuum && (!oldestSlot || slot.seq < oldestSlot.seq)) {
            oldestSlot = slot;
          }
        }
      }

      let reusedOldest = false;
      let evictedAutoVacuum = null;
      if (!targetSlot) {
        if (!oldestSlot) return null;
        targetSlot = oldestSlot;
        reusedOldest = true;
        this._recycledCount += 1;
        if (targetSlot.active && targetSlot.autoVacuum && targetSlot.vacuumBatchId > 0) {
          evictedAutoVacuum = {
            batchId: targetSlot.vacuumBatchId,
            kind: targetSlot.kind || 'penny',
            value: Number.isFinite(targetSlot.value) && targetSlot.value > 0 ? Math.floor(targetSlot.value) : 1,
          };
        }
      }

      resetCoinSlot(targetSlot);
      this._coinSeq += 1;

      targetSlot.active = true;
      targetSlot.seq = this._coinSeq;
      targetSlot.kind = kind;
      targetSlot.value = value;
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.phase = 'appear';
      targetSlot.startX = clampedStart.x;
      targetSlot.startY = clampedStart.y;
      targetSlot.targetX = clampedTarget.x;
      targetSlot.targetY = clampedTarget.y;
      targetSlot.x = clampedStart.x;
      targetSlot.y = clampedStart.y;
      targetSlot.hitRadius = this._config.hit_radius_px;
      targetSlot.scale = this._config.coin_scale;
      targetSlot.baseScale = this._config.coin_scale;
      targetSlot.animTick = 0;
      targetSlot.dropSoundPlayed = false;
      targetSlot.muteDropSfx = Boolean(spec.muteDropSfx);
      targetSlot.landedAgeMs = 0;
      targetSlot.lifetimeMs = isAutoVacuum
        ? Math.max(20000, this._config.lifetime_ms)
        : kind === 'golden'
          ? GOLDEN_LIFETIME_MS
          : this._config.lifetime_ms;
      targetSlot.blinkLastMs = kind === 'golden' ? GOLDEN_BLINK_LAST_MS : this._config.blink_last_ms;
      targetSlot.workArea = spec.workArea ? Object.assign({}, spec.workArea) : null;
      targetSlot.viewport = spec.viewport ? Object.assign({}, spec.viewport) : null;
      targetSlot.alpha = 1;
      targetSlot.blinkHidden = false;
      targetSlot.collected = false;
      targetSlot.hovered = false;
      targetSlot.fromCard = Boolean(spec.fromCard || isAutoVacuum);
      targetSlot.fromChest = Boolean(spec.fromChest);
      targetSlot.autoVacuum = isAutoVacuum;
      targetSlot.vacuumBatchId =
        Number.isSafeInteger(Number(spec.vacuumBatchId)) && Number(spec.vacuumBatchId) > 0
          ? Number(spec.vacuumBatchId)
          : 0;

      if (!reusedOldest) {
        this._activeCoinCount += 1;
      }

      const spawnTs = Number.isFinite(spec.timestamp) ? spec.timestamp : this._now();
      if (evictedAutoVacuum) {
        this._settleVacuumBatchCoin(
          evictedAutoVacuum.batchId,
          evictedAutoVacuum.kind,
          evictedAutoVacuum.value,
          spawnTs
        );
      }

      if (this._eventBus) {
        this._eventBus.emit('coin:spawn', {
          kind: targetSlot.kind,
          value: targetSlot.value,
          x: targetSlot.targetX,
          y: targetSlot.targetY,
          source: targetSlot.source,
          fromCard: targetSlot.fromCard,
          fromChest: targetSlot.fromChest,
          timestamp: spawnTs,
        });
      }

      return targetSlot;
    }

    _isSlotCollectible(slot) {
      if (!slot || !slot.active || slot.collected) return false;
      if (slot.autoVacuum || slot.phase === 'vacuum') return false;
      if (slot.phase === 'collect') return false;
      if (slot.phase === 'appear' && slot.animTick < CLICKABLE_APPEAR_TICK) return false;
      return true;
    }

    /**
     * 启动指定批次（或全部 autoVacuum 演出硬币）的错峰加速吸回阶段（phase = 'vacuum'）。
     * @param {{ batchId?: number, targetX?: number, targetY?: number, staggerMs?: number, durationMs?: number, onComplete?: (summary: object) => void }} [options]
     */
    startVacuum(options = {}) {
      const opts = options && typeof options === 'object' ? options : {};
      const filterBatchId =
        Number.isSafeInteger(Number(opts.batchId)) && Number(opts.batchId) > 0 ? Number(opts.batchId) : 0;
      const staggerMs =
        typeof opts.staggerMs === 'number' && Number.isFinite(opts.staggerMs) && opts.staggerMs >= 0
          ? opts.staggerMs
          : VACUUM_DEFAULT_STAGGER_MS;
      const durationMs =
        typeof opts.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs > 0
          ? opts.durationMs
          : VACUUM_DEFAULT_DURATION_MS;
      const tx = Number.isFinite(opts.targetX) ? opts.targetX : 0;
      const ty = Number.isFinite(opts.targetY) ? opts.targetY : 0;

      const targets = [];
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!slot || !slot.active || !slot.autoVacuum || slot.phase === 'collect' || slot.phase === 'vacuum') continue;
        if (filterBatchId > 0 && slot.vacuumBatchId !== filterBatchId) continue;
        targets.push(slot);
      }

      const preSettled = filterBatchId > 0 ? this._preVacuumSettled.get(filterBatchId) || null : null;
      if (filterBatchId > 0 && preSettled) {
        this._preVacuumSettled.delete(filterBatchId);
      }

      if (targets.length === 0) {
        if (preSettled && preSettled.coins > 0) {
          const summary = {
            batchId: filterBatchId,
            totalCoins: preSettled.coins,
            totalValue: preSettled.value,
            timestamp: this._now(),
          };
          if (this._eventBus) {
            this._eventBus.emit('coin:vacuum_complete', summary);
          }
          if (typeof opts.onComplete === 'function') {
            try {
              opts.onComplete(summary);
            } catch (_err) {
              /* 隔离回调异常 */
            }
          }
          return { started: true, batchId: filterBatchId, count: preSettled.coins, totalDurationMs: 0 };
        }
        return { started: false, batchId: filterBatchId, count: 0, totalDurationMs: 0 };
      }

      const activeBatchId = filterBatchId > 0 ? filterBatchId : ++this._vacuumBatchSeq;
      for (let i = 0; i < targets.length; i += 1) {
        const c = targets[i];
        c.phase = 'vacuum';
        c.vacuumBatchId = activeBatchId;
        c.vacuumStartX = c.x;
        c.vacuumStartY = c.y;
        c.vacuumTargetX = tx;
        c.vacuumTargetY = ty;
        c.vacuumDelayMs = Math.round(i * staggerMs);
        c.vacuumElapsedMs = 0;
        c.vacuumDurationMs = durationMs;
        c.blinkHidden = false;
        c.alpha = 1;
      }

      const preCoins = preSettled ? preSettled.coins : 0;
      const preValue = preSettled ? preSettled.value : 0;
      this._vacuumBatches.set(activeBatchId, {
        batchId: activeBatchId,
        totalCoins: targets.length + preCoins,
        absorbedCoins: preCoins,
        totalValue: preValue,
        onComplete: typeof opts.onComplete === 'function' ? opts.onComplete : null,
      });

      const totalDurationMs = Math.round((targets.length - 1) * staggerMs + durationMs);
      return { started: true, batchId: activeBatchId, count: targets.length + preCoins, totalDurationMs };
    }

    /**
     * 结算单枚 autoVacuum 硬币（正常吸回完成、满 36 槽被动淘汰或重入主动结清均共用此逻辑，严防 _vacuumBatches 泄漏）。
     */
    _settleVacuumBatchCoin(batchId, coinKind, coinValue, now) {
      if (!Number.isSafeInteger(batchId) || batchId <= 0) return false;
      const safeVal = Number.isFinite(coinValue) && coinValue > 0 ? Math.floor(coinValue) : 1;
      const batch = this._vacuumBatches.get(batchId);
      if (!batch) {
        const prev = this._preVacuumSettled.get(batchId) || { coins: 0, value: 0 };
        prev.coins += 1;
        prev.value += safeVal;
        this._preVacuumSettled.set(batchId, prev);
        return true;
      }

      batch.absorbedCoins += 1;
      batch.totalValue += safeVal;
      const remaining = Math.max(0, batch.totalCoins - batch.absorbedCoins);
      if (this._eventBus) {
        this._eventBus.emit('coin:vacuum_absorbed', {
          batchId,
          kind: coinKind || 'penny',
          value: safeVal,
          absorbedCoins: batch.absorbedCoins,
          totalCoins: batch.totalCoins,
          remaining,
          timestamp: now,
        });
      }
      if (batch.absorbedCoins >= batch.totalCoins) {
        this._vacuumBatches.delete(batchId);
        const summary = {
          batchId,
          totalCoins: batch.absorbedCoins,
          totalValue: batch.totalValue,
          timestamp: now,
        };
        if (this._eventBus) {
          this._eventBus.emit('coin:vacuum_complete', summary);
        }
        if (typeof batch.onComplete === 'function') {
          try {
            batch.onComplete(summary);
          } catch (_err) {
            /* 隔离回调异常 */
          }
        }
      }
      return true;
    }

    /**
     * 立即结清指定（或全部）挂起的 autoVacuum 批次，释放占用槽位并保证全额结算与零 _vacuumBatches 泄漏。
     * @param {number} [batchId=0] 0 表示结清全部挂起 autoVacuum 批次
     * @param {{ now?: number }} [options]
     */
    flushVacuumBatch(batchId = 0, options = null) {
      const filterBatchId = Number.isSafeInteger(Number(batchId)) && Number(batchId) > 0 ? Number(batchId) : 0;
      const now = options && Number.isFinite(options.now) ? options.now : this._now();
      const pendingByBatch = new Map();

      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!slot || !slot.active || !slot.autoVacuum) continue;
        if (filterBatchId > 0 && slot.vacuumBatchId !== filterBatchId) continue;
        const bid = slot.vacuumBatchId;
        const kind = slot.kind || 'penny';
        const val = Number.isFinite(slot.value) && slot.value > 0 ? Math.floor(slot.value) : 1;
        resetCoinSlot(slot);
        this._activeCoinCount = Math.max(0, this._activeCoinCount - 1);
        if (bid > 0) {
          if (this._vacuumBatches.has(bid)) {
            this._settleVacuumBatchCoin(bid, kind, val, now);
          } else {
            const agg = pendingByBatch.get(bid) || { coins: 0, value: 0 };
            agg.coins += 1;
            agg.value += val;
            pendingByBatch.set(bid, agg);
          }
        }
      }

      const preKeys = filterBatchId > 0 ? [filterBatchId] : Array.from(this._preVacuumSettled.keys());
      for (let i = 0; i < preKeys.length; i += 1) {
        const bid = preKeys[i];
        const pre = this._preVacuumSettled.get(bid);
        if (!pre) continue;
        this._preVacuumSettled.delete(bid);
        const agg = pendingByBatch.get(bid) || { coins: 0, value: 0 };
        agg.coins += pre.coins;
        agg.value += pre.value;
        pendingByBatch.set(bid, agg);
      }

      const activeBatchIds = filterBatchId > 0 ? [filterBatchId] : Array.from(this._vacuumBatches.keys());
      for (let i = 0; i < activeBatchIds.length; i += 1) {
        const bid = activeBatchIds[i];
        const batch = this._vacuumBatches.get(bid);
        if (!batch) continue;
        this._vacuumBatches.delete(bid);
        const summary = {
          batchId: bid,
          totalCoins: Math.max(batch.absorbedCoins, batch.totalCoins),
          totalValue: Math.max(batch.totalValue, batch.totalCoins),
          timestamp: now,
        };
        if (this._eventBus) {
          this._eventBus.emit('coin:vacuum_complete', summary);
        }
        if (typeof batch.onComplete === 'function') {
          try {
            batch.onComplete(summary);
          } catch (_err) {
            /* 隔离回调异常 */
          }
        }
      }

      let unstartedCoins = 0;
      let unstartedValue = 0;
      for (const agg of pendingByBatch.values()) {
        unstartedCoins += agg.coins;
        unstartedValue += agg.value;
      }
      return {
        flushed: unstartedCoins > 0 || activeBatchIds.length > 0,
        batchId: filterBatchId,
        unstartedCoins,
        unstartedValue,
      };
    }

    getActiveVacuumBatchCount() {
      return this._vacuumBatches.size;
    }

    /**
     * 分配一个新的倒隐者演出批次 ID。
     */
    nextVacuumBatchId() {
      this._vacuumBatchSeq += 1;
      return this._vacuumBatchSeq;
    }

    /**
     * 返回全部当前可捕获点击的硬币目标圆（数量严格 <= max_coins；autoVacuum 演出硬币绝不进入）。
     */
    getHitTargets() {
      const targets = [];
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!this._isSlotCollectible(slot)) continue;
        targets.push({
          x: slot.x,
          y: slot.y - 4,
          hitRadius: slot.hitRadius,
          kind: 'coin',
          seq: slot.seq,
        });
      }
      return targets;
    }

    /**
     * 更新全部桌面硬币的悬停态（严禁改动 hitTest / getHitTargets 几何判定）。
     */
    updateHover(mouse) {
      const hasMouse = Boolean(mouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y));
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!this._isSlotCollectible(slot) || !hasMouse) {
          slot.hovered = false;
          continue;
        }
        slot.hovered = Math.hypot(mouse.x - slot.x, mouse.y - (slot.y - 4)) <= slot.hitRadius;
      }
    }

    /**
     * 命中测试：在给定逻辑坐标下寻找最近/最新的可拾取硬币。
     */
    hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      let best = null;
      let bestDist = Infinity;
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!this._isSlotCollectible(slot)) continue;
        const dist = Math.hypot(x - slot.x, y - (slot.y - 4));
        if (dist <= slot.hitRadius) {
          if (!best || dist < bestDist || (Math.abs(dist - bestDist) < 1e-3 && slot.seq > best.seq)) {
            best = slot;
            bestDist = dist;
          }
        }
      }
      return best;
    }

    /**
     * 拾取坐标命中的硬币：
     *   - 普通硬币 / 幸运硬币：进入 collect 演出、播放对应拾取音效并广播 coin:collect；
     *   - 金硬币：+1¢ + 播放 penny_pickup，随后按 8% 概率彻底消失 / 92% 概率在工作区安全内框闪现重生（距上次 >= 120px）。
     * @returns {{ kind: string, value: number, x: number, y: number, disappeared?: boolean, teleportedTo?: { x: number, y: number } } | null}
     */
    collectCoinAt(x, y, timestamp = this._now(), options = null) {
      const slot = this.hitTest(x, y);
      if (!slot) return null;

      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const hitX = slot.x;
      const hitY = slot.y;

      if (slot.kind === 'golden') {
        const disappearRoll = this._rand01();
        const disappeared = disappearRoll < GOLDEN_DISAPPEAR_RATE;
        let teleportedTo = null;
        let streakTriggered = false;

        if (disappeared) {
          slot.collected = true;
          slot.phase = 'collect';
          slot.animTick = 0;
          slot.blinkHidden = false;
          slot.alpha = 1;
          this._spawnCoinFx({
            type: 'collect_burst',
            kind: 'golden',
            x: hitX,
            y: hitY,
            scale: slot.scale,
            durationMs: GOLDEN_COLLECT_FX_MS,
            sparklesOnly: true,
          });
        } else {
          const wa = (options && options.workArea) || slot.workArea;
          const vp = (options && options.viewport) || slot.viewport;
          teleportedTo = pickGoldenTeleportPoint(hitX, hitY, wa, vp, () => this._rand01());

          slot.goldenRespawnCount = (Number.isFinite(slot.goldenRespawnCount) ? slot.goldenRespawnCount : 0) + 1;
          if (!slot.streakReacted && slot.goldenRespawnCount > GOLDEN_PENNY_STREAK_REACT_THRESHOLD) {
            slot.streakReacted = true;
            streakTriggered = true;
          }

          // 旧位置：非交互瞬态 Collect 收集动画 + 金色星芒粒子散开（~380ms 自动销毁）
          this._spawnCoinFx({
            type: 'collect_burst',
            kind: 'golden',
            x: hitX,
            y: hitY,
            scale: slot.scale,
            durationMs: GOLDEN_COLLECT_FX_MS,
            sparklesOnly: false,
          });

          // 新位置：十字星芒出现闪光 + 完整播放原版 Appear 弹跳落定动画 + 错开 ~100ms 的 penny_drop 落地音效
          this._spawnCoinFx({
            type: 'appear_flash',
            kind: 'golden',
            x: teleportedTo.x,
            y: teleportedTo.y,
            scale: slot.scale,
            durationMs: GOLDEN_APPEAR_FLASH_MS,
          });

          slot.collected = false;
          slot.phase = 'appear';
          slot.startX = teleportedTo.x;
          slot.startY = teleportedTo.y;
          slot.targetX = teleportedTo.x;
          slot.targetY = teleportedTo.y;
          slot.x = teleportedTo.x;
          slot.y = teleportedTo.y;
          slot.animTick = CLICKABLE_APPEAR_TICK;
          slot.dropSoundPlayed = false;
          slot.dropSoundDelayMs = GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS;
          slot.dropSoundElapsedMs = 0;
          slot.landedAgeMs = 0;
          slot.blinkHidden = false;
          slot.alpha = 1;
        }

        const result = {
          kind: 'golden',
          value: slot.value,
          x: hitX,
          y: hitY,
          disappeared,
          teleportedTo,
          respawnCount: slot.goldenRespawnCount,
          streakReacted: Boolean(slot.streakReacted),
          streakTriggered,
        };

        if (this._eventBus) {
          this._eventBus.emit('audio:play', { name: 'penny_pickup', timestamp: ts });
          this._eventBus.emit('coin:collect', Object.assign({}, result, { timestamp: ts }));
          if (streakTriggered) {
            this._eventBus.emit('coin:golden_streak_react', {
              respawnCount: slot.goldenRespawnCount,
              threshold: GOLDEN_PENNY_STREAK_REACT_THRESHOLD,
              x: hitX,
              y: hitY,
              teleportedTo,
              timestamp: ts,
            });
          }
        }
        return result;
      }

      slot.collected = true;
      slot.hovered = false;
      slot.phase = 'collect';
      slot.animTick = 0;
      slot.blinkHidden = false;
      slot.alpha = 1;

      const result = {
        kind: slot.kind,
        value: slot.value,
        x: hitX,
        y: hitY,
      };
      const pickupSfx = slot.kind === 'lucky' ? 'pickup_lucky' : 'penny_pickup';

      if (this._eventBus) {
        this._eventBus.emit('audio:play', { name: pickupSfx, timestamp: ts });
        this._eventBus.emit('coin:collect', {
          kind: slot.kind,
          value: slot.value,
          x: hitX,
          y: hitY,
          timestamp: ts,
        });
      }

      return result;
    }

    /**
     * 一键吸干桌面上全部存活可拾取硬币（供逆位 IX - 隐者？收银机清场演出使用，携带 fromCard: true 防套娃）。
     */
    collectAllActiveCoins(timestamp = this._now()) {
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const collected = [];
      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!slot || !slot.active || slot.collected || slot.autoVacuum || slot.phase === 'collect' || slot.phase === 'vacuum') continue;
        slot.collected = true;
        slot.hovered = false;
        slot.phase = 'collect';
        slot.animTick = 0;
        slot.blinkHidden = false;
        slot.alpha = 1;
        collected.push({
          kind: slot.kind,
          value: slot.value,
          x: slot.x,
          y: slot.y,
          fromCard: true,
        });
      }
      if (collected.length > 0 && this._eventBus) {
        this._eventBus.emit('audio:play', { name: 'penny_pickup', timestamp: ts });
      }
      return collected;
    }

    update(dtMs, now = this._now(), extra = null) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;

      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const tickDelta = (safeDtMs / 1000) * COIN_FPS;
      const vacuumTarget =
        extra && extra.vacuumTarget && Number.isFinite(extra.vacuumTarget.x) && Number.isFinite(extra.vacuumTarget.y)
          ? extra.vacuumTarget
          : null;

      // 1. 推进硬币动画、vacuum 吸回与超时回收
      if (this._activeCoinCount > 0) {
        for (let i = 0; i < this._poolCapacity; i += 1) {
          const c = this._coins[i];
          if (!c.active) continue;

          if (c.phase === 'appear') {
            c.animTick += tickDelta;
            const moveT = Math.min(1, Math.max(0, c.animTick / DROP_SOUND_TICK));
            const ease = 1 - (1 - moveT) * (1 - moveT);
            c.x = c.startX + (c.targetX - c.startX) * ease;
            c.y = c.startY + (c.targetY - c.startY) * ease;

            if (!c.dropSoundPlayed) {
              if (c.dropSoundDelayMs > 0) {
                c.dropSoundElapsedMs += safeDtMs;
                if (c.dropSoundElapsedMs >= c.dropSoundDelayMs) {
                  c.dropSoundPlayed = true;
                  if (!c.muteDropSfx && this._eventBus) {
                    this._eventBus.emit('audio:play', { name: 'penny_drop', timestamp: now });
                  }
                }
              } else if (c.animTick >= DROP_SOUND_TICK) {
                c.dropSoundPlayed = true;
                if (!c.muteDropSfx && this._eventBus) {
                  this._eventBus.emit('audio:play', { name: 'penny_drop', timestamp: now });
                }
              }
            }

            if (c.animTick >= APPEAR_TICKS) {
              c.phase = 'idle';
              c.x = c.targetX;
              c.y = c.targetY;
              c.animTick = 0;
              c.dropSoundDelayMs = 0;
              c.dropSoundElapsedMs = 0;
              c.landedAgeMs = 0;
            }
          } else if (c.phase === 'idle') {
            c.animTick = (c.animTick + tickDelta) % IDLE_TICKS;
            c.landedAgeMs += safeDtMs;

            const remainingMs = c.lifetimeMs - c.landedAgeMs;
            if (remainingMs <= 0) {
              resetCoinSlot(c);
              this._activeCoinCount -= 1;
              continue;
            }

            const blinkWindowMs = Number.isFinite(c.blinkLastMs) ? c.blinkLastMs : this._config.blink_last_ms;
            if (!c.autoVacuum && remainingMs <= blinkWindowMs) {
              const blinkIdx = Math.floor(remainingMs / this._config.blink_interval_ms);
              c.blinkHidden = blinkIdx % 2 === 1;
              c.alpha = Math.min(1, Math.max(0.25, remainingMs / Math.max(1, blinkWindowMs)));
            } else {
              c.blinkHidden = false;
              c.alpha = 1;
            }
          } else if (c.phase === 'vacuum') {
            c.animTick = (c.animTick + tickDelta) % IDLE_TICKS;
            c.vacuumElapsedMs += safeDtMs;
            const tx = vacuumTarget ? vacuumTarget.x : c.vacuumTargetX;
            const ty = vacuumTarget ? vacuumTarget.y : c.vacuumTargetY;
            c.vacuumTargetX = tx;
            c.vacuumTargetY = ty;

            if (c.vacuumElapsedMs >= c.vacuumDelayMs) {
              const localElapsed = c.vacuumElapsedMs - c.vacuumDelayMs;
              const t = Math.min(1, Math.max(0, localElapsed / Math.max(1, c.vacuumDurationMs)));
              const ease = t * t * t;
              c.x = c.vacuumStartX + (tx - c.vacuumStartX) * ease;
              c.y = c.vacuumStartY + (ty - c.vacuumStartY) * ease;
              c.scale = (c.baseScale || this._config.coin_scale) * (1 - 0.35 * ease);
              c.alpha = t > 0.85 ? Math.max(0.15, 1 - (t - 0.85) / 0.15) : 1;

              if (t >= 1) {
                const batchId = c.vacuumBatchId;
                const coinKind = c.kind;
                const coinValue = Number.isFinite(c.value) && c.value > 0 ? Math.floor(c.value) : 1;
                resetCoinSlot(c);
                this._activeCoinCount = Math.max(0, this._activeCoinCount - 1);

                // 按 45–60ms 节拍密集触发 penny_pickup，并微调并发音量防爆音
                if (this._eventBus && now - this._lastVacuumSfxMs >= VACUUM_SFX_MIN_INTERVAL_MS) {
                  this._lastVacuumSfxMs = now;
                  this._eventBus.emit('audio:play', {
                    name: 'penny_pickup',
                    volumeScale: 0.52,
                    timestamp: now,
                  });
                }

                this._settleVacuumBatchCoin(batchId, coinKind, coinValue, now);
              }
            }
          } else if (c.phase === 'collect') {
            c.animTick += tickDelta;
            c.alpha = Math.max(0, 1 - c.animTick / COLLECT_TICKS);
            if (c.animTick >= COLLECT_TICKS) {
              resetCoinSlot(c);
              this._activeCoinCount -= 1;
            }
          }
        }
      }

      // 2. 推进拾取飘字
      if (this._activeFloatCount > 0) {
        for (let i = 0; i < this._maxFloats; i += 1) {
          const fl = this._floats[i];
          if (!fl.active) continue;
          fl.ageMs += safeDtMs;
          if (fl.ageMs >= fl.durationMs) {
            fl.active = false;
            fl.alpha = 0;
            this._activeFloatCount -= 1;
          } else {
            const p = fl.ageMs / fl.durationMs;
            fl.y = fl.startY - p * this._config.float_rise_px;
            fl.alpha = p < 0.65 ? 1 : Math.max(0, 1 - (p - 0.65) / 0.35);
          }
        }
      }

      // 3. 推进硬币瞬态特效（金硬币旧位 Collect 星芒 + 新位 Appear 十字星闪）
      if (this._activeCoinFxCount > 0) {
        for (let i = 0; i < this._maxCoinFx; i += 1) {
          const fx = this._coinFx[i];
          if (!fx.active) continue;
          fx.ageMs += safeDtMs;
          fx.animTick += tickDelta;
          if (fx.ageMs >= fx.durationMs) {
            resetCoinFxSlot(fx);
            this._activeCoinFxCount = Math.max(0, this._activeCoinFxCount - 1);
          } else {
            fx.alpha = Math.max(0, 1 - fx.ageMs / fx.durationMs);
          }
        }
      }
    }

    /**
     * 遍历当前桌面全部未拾取的活跃硬币（跳过已进入 collect 动画的硬币防重复入账），
     * 按总面额汇总后立即清空桌面硬币池（不播音效、不生飘字），用于热切关闭桌面掉币时的零吞币兜底。
     * 若存在活跃金硬币，按真实 8% 终止循环（硬上限 30 枚）折算剩余收益。
     * @returns {{ count: number, totalValue: number, goldenCount: number, luckyCount: number, goldenBurstCoins: number, byKind: { penny: number, nickel: number, dime: number } }}
     */
    drainUncollectedCoins() {
      let count = 0;
      let totalValue = 0;
      let goldenCount = 0;
      let luckyCount = 0;
      let goldenBurstCoins = 0;
      const byKind = { penny: 0, nickel: 0, dime: 0 };

      for (let i = 0; i < this._poolCapacity; i += 1) {
        const slot = this._coins[i];
        if (!slot.active || slot.collected || slot.autoVacuum || slot.phase === 'collect' || slot.phase === 'vacuum') continue;
        count += 1;
        if (slot.kind === 'golden') {
          let burst = 0;
          while (burst < GOLDEN_OFFLINE_MAX_COINS) {
            burst += 1;
            if (this._rand01() < GOLDEN_DISAPPEAR_RATE) break;
          }
          goldenCount += 1;
          goldenBurstCoins += burst;
          totalValue += burst;
        } else if (slot.kind === 'lucky') {
          luckyCount += 1;
          totalValue += 1;
        } else {
          const val = Number.isFinite(slot.value) && slot.value > 0 ? Math.floor(slot.value) : 1;
          totalValue += val;
          if (slot.kind === 'dime' || slot.kind === 'nickel' || slot.kind === 'penny') {
            byKind[slot.kind] += 1;
          }
        }
      }

      this.clear();
      return { count, totalValue, goldenCount, luckyCount, goldenBurstCoins, byKind };
    }

    clear() {
      for (let i = 0; i < this._poolCapacity; i += 1) {
        resetCoinSlot(this._coins[i]);
      }
      for (let i = 0; i < this._maxFloats; i += 1) {
        this._floats[i].active = false;
        this._floats[i].alpha = 0;
      }
      for (let i = 0; i < this._maxCoinFx; i += 1) {
        resetCoinFxSlot(this._coinFx[i]);
      }
      this._vacuumBatches.clear();
      this._preVacuumSettled.clear();
      this._activeCoinCount = 0;
      this._activeFloatCount = 0;
      this._activeCoinFxCount = 0;
    }
  }

  return {
    CoinPool,
    DEFAULT_COINS_CONFIG,
    normalizeCoinsConfig,
    rollBounceCoinKind,
    APPEAR_TICKS,
    DROP_SOUND_TICK,
    COLLECT_TICKS,
    GOLDEN_LIFETIME_MS,
    GOLDEN_BLINK_LAST_MS,
    GOLDEN_DISAPPEAR_RATE,
    GOLDEN_PENNY_STREAK_REACT_THRESHOLD,
    GOLDEN_TELEPORT_MARGIN_PX,
    GOLDEN_TELEPORT_MIN_DIST_PX,
    GOLDEN_OFFLINE_MAX_COINS,
    GOLDEN_COLLECT_FX_MS,
    GOLDEN_APPEAR_FLASH_MS,
    GOLDEN_TELEPORT_DROP_SOUND_DELAY_MS,
    POOL_STORAGE_CAPACITY,
    VACUUM_SFX_MIN_INTERVAL_MS,
    VACUUM_DEFAULT_STAGGER_MS,
    VACUUM_DEFAULT_DURATION_MS,
  };
});
