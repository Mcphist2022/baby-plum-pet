/**
 * 糖梅宝宝桌宠 · 固定对象池弹幕、落地水花与地面血泊引擎（M3 原版双轨渲染版）
 *
 * 单一职责：
 *   - 固定容量预分配三大对象池，运行期零新建对象：
 *       1. 泪弹池（max_bullets 默认 180，满额按 oldest 原地复用）；
 *       2. 地面红血泊池（max_stains 默认 24，fade_ms 默认 3000ms 线性淡出）；
 *       3. 落地/撞边红泪水花池（max_splashes 默认 48，splash_duration_ms 默认 200ms 短促爆开消散）。
 *   - 物理更新（单帧 dt 上限 <= 50ms）：
 *       · 支持独立尺寸 radius、原版档位名 tearAnim、伪 2.5D 高度 z / vz / gravity 抛物线下坠；
 *       · 支持可选角速度 angularVelRad / angularDecay（默认 0，直线招式不受影响）；
 *       · 复用或回收槽位时调用 resetBulletSlot() 彻底清零全部字段，杜绝脏参数残留；
 *       · z <= 0 落地或撞击屏幕可视边界回收时，在落点触发有界水花动画。
 *   - 泪弹实际入池时经 event_bus 广播冻结事件 bullet:spawn。
 *
 * 禁止：
 *   - 禁止操作 Canvas / DOM；禁止参与鼠标命中 / 穿透判定；禁止绕过硬上限熔断阀。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.BulletPool = api.BulletPool;
    root.BabyPlum.DEFAULT_BULLET_POOL_CONFIG = api.DEFAULT_BULLET_POOL_CONFIG;
    root.BabyPlum.normalizeBulletPoolConfig = api.normalizeBulletPoolConfig;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const VALID_COLOR_THEMES = Object.freeze(['red', 'white', 'purple']);
  const DEFAULT_HOMING_TURN_RATE_RAD = 4.2;
  const SPOON_BENDER_TINT = '#9b4dca';
  const SOY_MILK_TINT = '#f5f2e6';
  const FRUIT_CAKE_COLORS = Object.freeze([
    '#ff4d8d',
    '#33d6ff',
    '#ffd23f',
    '#70e000',
    '#b05cff',
    '#ff7b29',
  ]);
  const FRUIT_CAKE_EFFECTS = Object.freeze(['homing', 'bounce', 'split', 'scale', 'speed']);
  const DEFAULT_TEAR_MODS = Object.freeze({
    spoonBender: false,
    rubberCement: false,
    parasite: false,
    fruitCake: false,
    soyMilk: false,
  });

  function normalizeTearMods(raw) {
    if (!raw || typeof raw !== 'object') return DEFAULT_TEAR_MODS;
    return Object.freeze({
      spoonBender: Boolean(raw.spoonBender),
      rubberCement: Boolean(raw.rubberCement),
      parasite: Boolean(raw.parasite),
      fruitCake: Boolean(raw.fruitCake),
      soyMilk: Boolean(raw.soyMilk),
    });
  }

  function normalizeColorTheme(theme) {
    return typeof theme === 'string' && VALID_COLOR_THEMES.includes(theme) ? theme : 'red';
  }

  const DEFAULT_BULLET_POOL_CONFIG = Object.freeze({
    max_bullets: 180,
    recycle_policy: 'oldest',
    bullet_radius_px: 12.5,
    max_stains: 24,
    max_splashes: 48,
    max_smokes: 32,
    splash_duration_ms: 200,
    default_height_px: 28,
    default_gravity_px_s2: 180,
    max_lifetime_ms: 6000,
    offscreen_margin_px: 48,
    water_stain: Object.freeze({
      enabled: true,
      fade_ms: 3000,
      radius_px: 10,
    }),
  });

  function positiveNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function positiveInt(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  }

  function nonNegativeNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  function normalizeBulletPoolConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawStain = src.water_stain && typeof src.water_stain === 'object' ? src.water_stain : {};
    return Object.freeze({
      max_bullets: positiveInt(src.max_bullets, DEFAULT_BULLET_POOL_CONFIG.max_bullets),
      recycle_policy: src.recycle_policy === 'oldest' ? 'oldest' : DEFAULT_BULLET_POOL_CONFIG.recycle_policy,
      bullet_radius_px: positiveNumber(src.bullet_radius_px, DEFAULT_BULLET_POOL_CONFIG.bullet_radius_px),
      max_stains: positiveInt(src.max_stains, DEFAULT_BULLET_POOL_CONFIG.max_stains),
      max_splashes: positiveInt(src.max_splashes, DEFAULT_BULLET_POOL_CONFIG.max_splashes),
      max_smokes: positiveInt(src.max_smokes, DEFAULT_BULLET_POOL_CONFIG.max_smokes),
      splash_duration_ms: positiveNumber(
        src.splash_duration_ms,
        DEFAULT_BULLET_POOL_CONFIG.splash_duration_ms
      ),
      default_height_px: nonNegativeNumber(
        src.default_height_px,
        DEFAULT_BULLET_POOL_CONFIG.default_height_px
      ),
      default_gravity_px_s2: nonNegativeNumber(
        src.default_gravity_px_s2,
        DEFAULT_BULLET_POOL_CONFIG.default_gravity_px_s2
      ),
      max_lifetime_ms: positiveNumber(src.max_lifetime_ms, DEFAULT_BULLET_POOL_CONFIG.max_lifetime_ms),
      offscreen_margin_px: nonNegativeNumber(
        src.offscreen_margin_px,
        DEFAULT_BULLET_POOL_CONFIG.offscreen_margin_px
      ),
      water_stain: Object.freeze({
        enabled:
          typeof rawStain.enabled === 'boolean'
            ? rawStain.enabled
            : DEFAULT_BULLET_POOL_CONFIG.water_stain.enabled,
        fade_ms: positiveNumber(rawStain.fade_ms, DEFAULT_BULLET_POOL_CONFIG.water_stain.fade_ms),
        radius_px: positiveNumber(rawStain.radius_px, DEFAULT_BULLET_POOL_CONFIG.water_stain.radius_px),
      }),
    });
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function pickPoofAnimByRadius(radius) {
    if (radius >= 15) return 'Poof';
    if (radius <= 9.5) return 'Poof_Tiny';
    return 'Poof_Small';
  }

  function createBulletSlot() {
    return {
      active: false,
      seq: 0,
      type: 'tear',
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      z: 0,
      vz: 0,
      gravity: 0,
      angularVelRad: 0,
      angularDecay: 0,
      radius: DEFAULT_BULLET_POOL_CONFIG.bullet_radius_px,
      tearAnim: '',
      color: '#df1f38',
      colorTheme: 'red',
      source: '',
      ageMs: 0,
      maxLifetimeMs: DEFAULT_BULLET_POOL_CONFIG.max_lifetime_ms,
      homing: false,
      homingTurnRateRad: DEFAULT_HOMING_TURN_RATE_RAD,
      bouncesLeft: 0,
      splitOnDestroy: false,
      isSplitChild: false,
      tintColor: null,
      visualScale: 1,
      smokeBurstColor: null,
      fromPill: false,
    };
  }

  function createStainSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      radius: DEFAULT_BULLET_POOL_CONFIG.water_stain.radius_px,
      animName: 'BigBlood01',
      color: '#a20a0c',
      colorTheme: 'red',
      ageMs: 0,
      fadeMs: DEFAULT_BULLET_POOL_CONFIG.water_stain.fade_ms,
      alpha: 0,
      seed: 0,
    };
  }

  function createSplashSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      radius: DEFAULT_BULLET_POOL_CONFIG.bullet_radius_px,
      poofAnim: 'Poof_Small',
      color: '#df1f38',
      colorTheme: 'red',
      ageMs: 0,
      durationMs: DEFAULT_BULLET_POOL_CONFIG.splash_duration_ms,
      progress: 0,
      seed: 0,
    };
  }

  function createSmokeSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      size: 10,
      color: '#e2e8f0',
      ageMs: 0,
      durationMs: 650,
      alpha: 0,
    };
  }

  /**
   * 彻底重置泪弹槽位全部字段，严禁任何上一颗泪弹的 radius/z/vz/gravity/angularVelRad/tearAnim 残留。
   */
  function resetBulletSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.type = 'tear';
    slot.x = 0;
    slot.y = 0;
    slot.vx = 0;
    slot.vy = 0;
    slot.z = 0;
    slot.vz = 0;
    slot.gravity = 0;
    slot.angularVelRad = 0;
    slot.angularDecay = 0;
    slot.radius = DEFAULT_BULLET_POOL_CONFIG.bullet_radius_px;
    slot.tearAnim = '';
    slot.color = '#df1f38';
    slot.colorTheme = 'red';
    slot.source = '';
    slot.ageMs = 0;
    slot.maxLifetimeMs = DEFAULT_BULLET_POOL_CONFIG.max_lifetime_ms;
    slot.homing = false;
    slot.homingTurnRateRad = DEFAULT_HOMING_TURN_RATE_RAD;
    slot.bouncesLeft = 0;
    slot.splitOnDestroy = false;
    slot.isSplitChild = false;
    slot.tintColor = null;
    slot.visualScale = 1;
    slot.smokeBurstColor = null;
    slot.fromPill = false;
  }

  class BulletPool {
    constructor(options = {}) {
      const {
        eventBus = null,
        config = null,
        now = defaultNow,
        rng = null,
        random = Math.random,
        tearMods = null,
      } = options;

      this._eventBus = eventBus && typeof eventBus.emit === 'function' ? eventBus : null;
      this._config = normalizeBulletPoolConfig(config);
      this._now = typeof now === 'function' ? now : defaultNow;
      this._random = typeof rng === 'function' ? rng : typeof random === 'function' ? random : Math.random;
      this._tearMods = normalizeTearMods(tearMods);

      this._maxBullets = this._config.max_bullets;
      this._maxStains = this._config.max_stains;
      this._maxSplashes = this._config.max_splashes;
      this._maxSmokes = this._config.max_smokes;

      this._bullets = new Array(this._maxBullets);
      for (let i = 0; i < this._maxBullets; i += 1) {
        this._bullets[i] = createBulletSlot();
      }

      this._stains = new Array(this._maxStains);
      for (let i = 0; i < this._maxStains; i += 1) {
        this._stains[i] = createStainSlot();
      }

      this._splashes = new Array(this._maxSplashes);
      for (let i = 0; i < this._maxSplashes; i += 1) {
        this._splashes[i] = createSplashSlot();
      }

      this._smokes = new Array(this._maxSmokes);
      for (let i = 0; i < this._maxSmokes; i += 1) {
        this._smokes[i] = createSmokeSlot();
      }

      this._activeBulletCount = 0;
      this._activeStainCount = 0;
      this._activeSplashCount = 0;
      this._activeSmokeCount = 0;
      this._bulletSeq = 0;
      this._stainSeq = 0;
      this._splashSeq = 0;
      this._smokeSeq = 0;
      this._recycledBulletCount = 0;
      this._recycledStainCount = 0;
      this._recycledSplashCount = 0;
    }

    getConfig() {
      return this._config;
    }

    setTearMods(mods) {
      this._tearMods = normalizeTearMods(mods);
      return this._tearMods;
    }

    getTearMods() {
      return this._tearMods;
    }

    _rand01() {
      const v = this._random();
      if (!Number.isFinite(v)) return 0.5;
      return Math.min(0.999999, Math.max(0, v));
    }

    getMaxBullets() {
      return this._maxBullets;
    }

    getMaxSplashes() {
      return this._maxSplashes;
    }

    getActiveBulletCount() {
      return this._activeBulletCount;
    }

    getActiveStainCount() {
      return this._activeStainCount;
    }

    getActiveSplashCount() {
      return this._activeSplashCount;
    }

    getActiveSmokeCount() {
      return this._activeSmokeCount;
    }

    getRecycledBulletCount() {
      return this._recycledBulletCount;
    }

    getRecycledSplashCount() {
      return this._recycledSplashCount;
    }

    getBulletSlots() {
      return this._bullets;
    }

    getStainSlots() {
      return this._stains;
    }

    getSplashSlots() {
      return this._splashes;
    }

    getSmokeSlots() {
      return this._smokes;
    }

    /**
     * 在原位生成一团短暂消散的像素风烟雾粒子特效（供击破彩蛋 Death@51 使用，零 GC 有界对象池）。
     * @param {{ x: number, y: number, count?: number, durationMs?: number }} spec
     */
    spawnSmokeBurst(spec) {
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.x) || !Number.isFinite(spec.y)) {
        return 0;
      }
      const count = Math.min(this._maxSmokes, positiveInt(spec.count, 14));
      const baseDuration = positiveNumber(spec.durationMs, 650);
      const customColors =
        Array.isArray(spec.colors) && spec.colors.length > 0
          ? spec.colors.filter((c) => typeof c === 'string' && c.trim().length > 0)
          : null;
      const customColor = typeof spec.color === 'string' && spec.color.trim().length > 0 ? spec.color.trim() : null;
      const palette =
        customColors && customColors.length > 0
          ? customColors
          : customColor
            ? [customColor]
            : ['#f8fafc', '#e2e8f0', '#cbd5e1', '#94a3b8'];
      let spawned = 0;

      for (let k = 0; k < count; k += 1) {
        let targetSlot = null;
        let oldestSlot = null;
        for (let i = 0; i < this._maxSmokes; i += 1) {
          const slot = this._smokes[i];
          if (!slot.active) {
            targetSlot = slot;
            break;
          }
          if (!oldestSlot || slot.seq < oldestSlot.seq) {
            oldestSlot = slot;
          }
        }
        let reused = false;
        if (!targetSlot) {
          targetSlot = oldestSlot;
          reused = true;
        }
        if (!targetSlot) break;

        this._smokeSeq += 1;
        const angle = (k * Math.PI * 2) / count + ((this._smokeSeq % 5) - 2) * 0.12;
        const speed = 38 + (k % 4) * 24;
        targetSlot.active = true;
        targetSlot.seq = this._smokeSeq;
        targetSlot.x = spec.x + Math.cos(angle) * 6;
        targetSlot.y = spec.y + Math.sin(angle) * 4;
        targetSlot.vx = Math.cos(angle) * speed;
        targetSlot.vy = Math.sin(angle) * speed * 0.7 - 36;
        targetSlot.size = 10 + (k % 3) * 5;
        targetSlot.color = palette[k % palette.length];
        targetSlot.ageMs = 0;
        targetSlot.durationMs = baseDuration * (0.75 + (k % 3) * 0.15);
        targetSlot.alpha = 1;

        if (!reused) {
          this._activeSmokeCount += 1;
        }
        spawned += 1;
      }
      return spawned;
    }

    spawnBullet(spec) {
      if (!spec || typeof spec !== 'object') return null;
      if (
        !Number.isFinite(spec.x) ||
        !Number.isFinite(spec.y) ||
        !Number.isFinite(spec.vx) ||
        !Number.isFinite(spec.vy)
      ) {
        return null;
      }

      let targetSlot = null;
      let oldestSlot = null;

      for (let i = 0; i < this._maxBullets; i += 1) {
        const slot = this._bullets[i];
        if (!slot.active) {
          targetSlot = slot;
          break;
        }
        if (!oldestSlot || slot.seq < oldestSlot.seq) {
          oldestSlot = slot;
        }
      }

      let reusedOldest = false;
      if (!targetSlot) {
        targetSlot = oldestSlot;
        reusedOldest = true;
        this._recycledBulletCount += 1;
      }

      // 彻底重置全部槽位字段，严禁任何旧字段脏污染
      resetBulletSlot(targetSlot);

      const isSplitChild = Boolean(spec.isSplitChild);
      let vx = spec.vx;
      let vy = spec.vy;
      let z =
        typeof spec.z === 'number' && Number.isFinite(spec.z) && spec.z >= 0
          ? spec.z
          : this._config.default_height_px;
      let vz = typeof spec.vz === 'number' && Number.isFinite(spec.vz) ? spec.vz : 0;
      let gravity =
        typeof spec.gravity === 'number' && Number.isFinite(spec.gravity) && spec.gravity >= 0
          ? spec.gravity
          : this._config.default_gravity_px_s2;
      let radius = positiveNumber(spec.radius, this._config.bullet_radius_px);
      let maxLifetimeMs = positiveNumber(spec.maxLifetimeMs, this._config.max_lifetime_ms);
      let homing = Boolean(spec.homing);
      const homingTurnRateRad = positiveNumber(spec.homingTurnRateRad, DEFAULT_HOMING_TURN_RATE_RAD);
      let bouncesLeft =
        typeof spec.bouncesLeft === 'number' && Number.isSafeInteger(spec.bouncesLeft) && spec.bouncesLeft > 0
          ? spec.bouncesLeft
          : 0;
      let splitOnDestroy = !isSplitChild && Boolean(spec.splitOnDestroy);
      let tintColor =
        typeof spec.tintColor === 'string' && spec.tintColor.trim().length > 0 ? spec.tintColor.trim() : null;
      let visualScale = positiveNumber(spec.visualScale, 1);

      // 主泪弹自动叠加当前激活的 5 件交互泪弹修饰器（子泪弹 / skipTearMods 不重复触发）
      if (!isSplitChild && !spec.skipTearMods) {
        const mods = this._tearMods;
        if (mods.spoonBender) {
          homing = true;
          if (!tintColor) tintColor = SPOON_BENDER_TINT;
        }
        if (mods.rubberCement) {
          bouncesLeft = Math.max(bouncesLeft, 3);
        }
        if (mods.parasite) {
          splitOnDestroy = true;
        }
        if (mods.soyMilk) {
          radius = Math.max(3, Math.round(radius * 0.56 * 10) / 10);
          visualScale *= 0.62;
          const scatterRad = ((this._rand01() * 2 - 1) * 6 * Math.PI) / 180;
          const cosS = Math.cos(scatterRad);
          const sinS = Math.sin(scatterRad);
          const nextVx = (vx * cosS - vy * sinS) * 1.15;
          const nextVy = (vx * sinS + vy * cosS) * 1.15;
          vx = nextVx;
          vy = nextVy;
          if (!tintColor) tintColor = SOY_MILK_TINT;
        }
        if (mods.fruitCake) {
          const colorIdx = Math.min(
            FRUIT_CAKE_COLORS.length - 1,
            Math.floor(this._rand01() * FRUIT_CAKE_COLORS.length)
          );
          tintColor = FRUIT_CAKE_COLORS[colorIdx];

          const effectCount = this._rand01() < 0.5 ? 1 : 2;
          const firstIdx = Math.min(
            FRUIT_CAKE_EFFECTS.length - 1,
            Math.floor(this._rand01() * FRUIT_CAKE_EFFECTS.length)
          );
          const pickedIndices = [firstIdx];
          if (effectCount === 2) {
            const offset = 1 + Math.floor(this._rand01() * (FRUIT_CAKE_EFFECTS.length - 1));
            pickedIndices.push((firstIdx + offset) % FRUIT_CAKE_EFFECTS.length);
          }

          for (let eIdx = 0; eIdx < pickedIndices.length; eIdx += 1) {
            const eff = FRUIT_CAKE_EFFECTS[pickedIndices[eIdx]];
            if (eff === 'homing') {
              homing = true;
            } else if (eff === 'bounce') {
              bouncesLeft = Math.max(bouncesLeft, 2);
            } else if (eff === 'split') {
              splitOnDestroy = true;
            } else if (eff === 'scale') {
              const scaleFactor = this._rand01() < 0.5 ? 0.75 : 1.28;
              visualScale *= scaleFactor;
            } else if (eff === 'speed') {
              vx *= 1.25;
              vy *= 1.25;
            }
          }
        }
      }

      // 橡胶胶水 / 弹墙泪弹反重力截杀：压低重力为 0 并保证足够寿命，确保真实飞抵四边完成弹跳
      if (bouncesLeft > 0) {
        gravity = 0;
        vz = 0;
        z = Math.max(18, z);
        maxLifetimeMs = Math.max(maxLifetimeMs, 4500);
      }

      this._bulletSeq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._bulletSeq;
      targetSlot.type = typeof spec.type === 'string' && spec.type.length > 0 ? spec.type : 'tear';
      targetSlot.x = spec.x;
      targetSlot.y = spec.y;
      targetSlot.vx = vx;
      targetSlot.vy = vy;
      targetSlot.z = z;
      targetSlot.vz = vz;
      targetSlot.gravity = gravity;
      targetSlot.angularVelRad =
        typeof spec.angularVelRad === 'number' && Number.isFinite(spec.angularVelRad)
          ? spec.angularVelRad
          : 0;
      targetSlot.angularDecay =
        typeof spec.angularDecay === 'number' && Number.isFinite(spec.angularDecay) && spec.angularDecay >= 0
          ? spec.angularDecay
          : 0;
      targetSlot.radius = radius;
      targetSlot.tearAnim = typeof spec.tearAnim === 'string' ? spec.tearAnim : '';
      targetSlot.color = typeof spec.color === 'string' && spec.color.length > 0 ? spec.color : '#df1f38';
      targetSlot.colorTheme = normalizeColorTheme(spec.colorTheme);
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.ageMs = 0;
      targetSlot.maxLifetimeMs = maxLifetimeMs;
      targetSlot.homing = homing;
      targetSlot.homingTurnRateRad = homingTurnRateRad;
      targetSlot.bouncesLeft = bouncesLeft;
      targetSlot.splitOnDestroy = splitOnDestroy;
      targetSlot.isSplitChild = isSplitChild;
      targetSlot.tintColor = tintColor;
      targetSlot.visualScale = visualScale;
      targetSlot.smokeBurstColor =
        typeof spec.smokeBurstColor === 'string' && spec.smokeBurstColor.length > 0 ? spec.smokeBurstColor : null;
      targetSlot.fromPill = Boolean(spec.fromPill);

      if (!reusedOldest) {
        this._activeBulletCount += 1;
      }

      if (this._eventBus) {
        this._eventBus.emit('bullet:spawn', {
          type: targetSlot.type,
          x: targetSlot.x,
          y: targetSlot.y,
          vx: targetSlot.vx,
          vy: targetSlot.vy,
          radius: targetSlot.radius,
          source: targetSlot.source,
          timestamp: Number.isFinite(spec.timestamp) ? spec.timestamp : this._now(),
        });
      }

      return targetSlot;
    }

    spawnSplash(spec) {
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.x) || !Number.isFinite(spec.y)) {
        return null;
      }

      let targetSlot = null;
      let oldestSlot = null;

      for (let i = 0; i < this._maxSplashes; i += 1) {
        const slot = this._splashes[i];
        if (!slot.active) {
          targetSlot = slot;
          break;
        }
        if (!oldestSlot || slot.seq < oldestSlot.seq) {
          oldestSlot = slot;
        }
      }

      let reusedOldest = false;
      if (!targetSlot) {
        targetSlot = oldestSlot;
        reusedOldest = true;
        this._recycledSplashCount += 1;
      }

      const radius = positiveNumber(spec.radius, this._config.bullet_radius_px);
      this._splashSeq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._splashSeq;
      targetSlot.x = spec.x;
      targetSlot.y = spec.y;
      targetSlot.radius = radius;
      targetSlot.poofAnim =
        typeof spec.poofAnim === 'string' && spec.poofAnim.length > 0
          ? spec.poofAnim
          : pickPoofAnimByRadius(radius);
      targetSlot.color = typeof spec.color === 'string' && spec.color.length > 0 ? spec.color : '#df1f38';
      targetSlot.colorTheme = normalizeColorTheme(spec.colorTheme);
      targetSlot.ageMs = 0;
      targetSlot.durationMs = positiveNumber(spec.durationMs, this._config.splash_duration_ms);
      targetSlot.progress = 0;
      targetSlot.seed = (this._splashSeq * 2.399963) % (Math.PI * 2);

      if (!reusedOldest) {
        this._activeSplashCount += 1;
      }

      return targetSlot;
    }

    spawnStain(spec) {
      if (!this._config.water_stain.enabled) return null;
      if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.x) || !Number.isFinite(spec.y)) {
        return null;
      }

      let targetSlot = null;
      let oldestSlot = null;

      for (let i = 0; i < this._maxStains; i += 1) {
        const slot = this._stains[i];
        if (!slot.active) {
          targetSlot = slot;
          break;
        }
        if (!oldestSlot || slot.seq < oldestSlot.seq) {
          oldestSlot = slot;
        }
      }

      let reusedOldest = false;
      if (!targetSlot) {
        targetSlot = oldestSlot;
        reusedOldest = true;
        this._recycledStainCount += 1;
      }

      this._stainSeq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._stainSeq;
      targetSlot.x = spec.x;
      targetSlot.y = spec.y;
      targetSlot.radius = positiveNumber(spec.radius, this._config.water_stain.radius_px);
      targetSlot.animName =
        typeof spec.animName === 'string' && spec.animName.length > 0 ? spec.animName : 'BigBlood01';
      targetSlot.color = typeof spec.color === 'string' && spec.color.length > 0 ? spec.color : '#a20a0c';
      targetSlot.colorTheme = normalizeColorTheme(spec.colorTheme);
      targetSlot.ageMs = 0;
      targetSlot.fadeMs = positiveNumber(
        Number.isFinite(spec.fadeMs) ? spec.fadeMs : spec.durationMs,
        this._config.water_stain.fade_ms
      );
      targetSlot.alpha = 1;
      targetSlot.seed = (this._stainSeq * 1.618034) % (Math.PI * 2);

      if (!reusedOldest) {
        this._activeStainCount += 1;
      }

      return targetSlot;
    }

    _emitSplitChildren(splitDesc) {
      if (!splitDesc) return;
      const baseSpeed = Math.hypot(splitDesc.vx, splitDesc.vy);
      const baseAngle = baseSpeed > 1e-3 ? Math.atan2(splitDesc.vy, splitDesc.vx) : 0;
      const childSpeed = baseSpeed > 1e-3 ? baseSpeed * 0.78 : 150;
      const childRadius = Math.max(3, Math.round(splitDesc.radius * 0.72 * 10) / 10);
      const childVisualScale = Math.max(0.25, splitDesc.visualScale * 0.72);
      const childBounces = splitDesc.childBounces > 0 ? 1 : 0;
      const childGravity = childBounces > 0 ? 0 : Math.max(120, splitDesc.gravity || this._config.default_gravity_px_s2);
      const childVz = childBounces > 0 ? 0 : 42;
      const childZ = childBounces > 0 ? Math.max(18, splitDesc.z) : Math.max(12, splitDesc.z || 16);
      const nx = splitDesc.nx || 0;
      const ny = splitDesc.ny || 0;

      const offsets = [Math.PI / 2, -Math.PI / 2];
      for (let k = 0; k < 2; k += 1) {
        const angle = baseAngle + offsets[k];
        let cvx = Math.cos(angle) * childSpeed;
        let cvy = Math.sin(angle) * childSpeed;

        // 撞墙分裂确保法向分量朝向屏幕内侧，防止子泪弹出生即贴边秒死
        if (nx !== 0 && cvx * nx < childSpeed * 0.25) {
          cvx = nx * Math.max(Math.abs(cvx), childSpeed * 0.35);
        }
        if (ny !== 0 && cvy * ny < childSpeed * 0.25) {
          cvy = ny * Math.max(Math.abs(cvy), childSpeed * 0.35);
        }
        const len = Math.hypot(cvx, cvy);
        if (len > 1e-6) {
          cvx = (cvx / len) * childSpeed;
          cvy = (cvy / len) * childSpeed;
        }

        this.spawnBullet({
          type: 'tear',
          x: splitDesc.x,
          y: splitDesc.y,
          vx: cvx,
          vy: cvy,
          z: childZ,
          vz: childVz,
          gravity: childGravity,
          radius: childRadius,
          visualScale: childVisualScale,
          tearAnim: splitDesc.tearAnim,
          color: splitDesc.color,
          colorTheme: splitDesc.colorTheme,
          tintColor: splitDesc.tintColor,
          homing: splitDesc.homing,
          homingTurnRateRad: splitDesc.homingTurnRateRad,
          bouncesLeft: childBounces,
          splitOnDestroy: false,
          isSplitChild: true,
          skipTearMods: true,
          source: splitDesc.source ? `${splitDesc.source}:split` : 'split',
        });
      }
    }

    update(dtMs, viewport = null, cursorPos = null) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;

      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;
      const hasBounds =
        viewport &&
        Number.isFinite(viewport.width) &&
        viewport.width > 0 &&
        Number.isFinite(viewport.height) &&
        viewport.height > 0;
      const hasCursor = Boolean(
        cursorPos &&
          typeof cursorPos === 'object' &&
          Number.isFinite(cursorPos.x) &&
          Number.isFinite(cursorPos.y)
      );

      // 1. 先推进既有水花（确保本帧新落地/撞边产生的水花完整从第 0 帧 progress=0 渲染）
      if (this._activeSplashCount > 0) {
        for (let i = 0; i < this._maxSplashes; i += 1) {
          const sp = this._splashes[i];
          if (!sp.active) continue;

          sp.ageMs += safeDtMs;
          if (sp.ageMs >= sp.durationMs) {
            sp.active = false;
            sp.progress = 1;
            this._activeSplashCount -= 1;
          } else {
            sp.progress = Math.min(1, sp.ageMs / sp.durationMs);
          }
        }
      }

      // 2. 更新活跃泪弹（弯勺追踪转向 + 水平位移 + 伪 2.5D 重力落地分裂/水花 + 橡胶弹墙/寄生虫分裂 + 超时回收）
      const pendingSplits = [];
      if (this._activeBulletCount > 0) {
        for (let i = 0; i < this._maxBullets; i += 1) {
          const b = this._bullets[i];
          if (!b.active) continue;

          if (b.angularVelRad !== 0) {
            const dTheta = b.angularVelRad * dtSec;
            const cos = Math.cos(dTheta);
            const sin = Math.sin(dTheta);
            const nextVx = b.vx * cos - b.vy * sin;
            const nextVy = b.vx * sin + b.vy * cos;
            b.vx = nextVx;
            b.vy = nextVy;
            if (b.angularDecay > 0) {
              b.angularVelRad *= Math.exp(-b.angularDecay * dtSec);
            }
          }

          // #3 弯勺魔术：平滑弧线追踪当前光标（保持速度标量不变，严禁除零 NaN）
          if (b.homing && hasCursor) {
            const speed = Math.hypot(b.vx, b.vy);
            const dx = cursorPos.x - b.x;
            const dy = cursorPos.y - (b.y - b.z);
            const dist = Math.hypot(dx, dy);
            if (speed > 1e-6 && dist > 1e-3 && Number.isFinite(speed) && Number.isFinite(dist)) {
              const curAngle = Math.atan2(b.vy, b.vx);
              const targetAngle = Math.atan2(dy, dx);
              let diff = targetAngle - curAngle;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              const maxTurn = Math.max(0, b.homingTurnRateRad) * dtSec;
              const stepAngle = Math.max(-maxTurn, Math.min(maxTurn, diff));
              const nextAngle = curAngle + stepAngle;
              b.vx = Math.cos(nextAngle) * speed;
              b.vy = Math.sin(nextAngle) * speed;
            }
          }

          b.x += b.vx * dtSec;
          b.y += b.vy * dtSec;
          b.ageMs += safeDtMs;

          // 伪 2.5D 抛物线落地判定
          if (b.gravity > 0) {
            b.vz -= b.gravity * dtSec;
            b.z += b.vz * dtSec;
            if (b.z <= 0) {
              const landX = b.x;
              const landY = b.y;
              const landRadius = b.radius;
              const landColor = b.tintColor || b.color;
              const landTheme = b.colorTheme;
              const landSmokeColor = b.smokeBurstColor;
              const inView =
                !hasBounds || (landX >= 0 && landX <= viewport.width && landY >= 0 && landY <= viewport.height);

              if (b.splitOnDestroy && !b.isSplitChild && inView) {
                pendingSplits.push({
                  x: landX,
                  y: landY,
                  z: 16,
                  vx: b.vx,
                  vy: b.vy,
                  nx: 0,
                  ny: 0,
                  radius: b.radius,
                  visualScale: b.visualScale,
                  tearAnim: b.tearAnim,
                  color: b.color,
                  colorTheme: b.colorTheme,
                  tintColor: b.tintColor,
                  homing: b.homing,
                  homingTurnRateRad: b.homingTurnRateRad,
                  childBounces: b.bouncesLeft > 0 ? 1 : 0,
                  gravity: b.gravity,
                  source: b.source,
                });
              }

              resetBulletSlot(b);
              this._activeBulletCount -= 1;

              if (inView) {
                this.spawnSplash({ x: landX, y: landY, radius: landRadius, color: landColor, colorTheme: landTheme });
                if (landSmokeColor) {
                  this.spawnSmokeBurst({ x: landX, y: landY, count: 10, color: landSmokeColor, durationMs: 700 });
                }
              }
              continue;
            }
          }

          // 撞击屏幕四边判定（橡胶胶水弹墙 + 寄生虫首次撞墙分裂 + 普通回收水花）
          if (hasBounds) {
            const hitLeft = b.x <= 0;
            const hitRight = b.x >= viewport.width;
            const hitTop = b.y - b.z <= 0;
            const hitBottom = b.y >= viewport.height;
            const hitWall = hitLeft || hitRight || hitTop || hitBottom;

            if (hitWall) {
              const origVx = b.vx;
              const origVy = b.vy;
              const nx = (hitLeft ? 1 : 0) + (hitRight ? -1 : 0);
              const ny = (hitTop ? 1 : 0) + (hitBottom ? -1 : 0);
              const clampedX = hitLeft
                ? 2
                : hitRight
                ? Math.max(2, viewport.width - 2)
                : Math.min(viewport.width - 2, Math.max(2, b.x));
              const minTopY = Math.min(viewport.height - 2, Math.max(2, b.z + 2));
              const clampedY = hitTop
                ? minTopY
                : hitBottom
                ? Math.max(minTopY, viewport.height - 2)
                : Math.min(viewport.height - 2, Math.max(minTopY, b.y));
              const sx = Math.min(viewport.width - 4, Math.max(4, b.x));
              const sy = Math.min(viewport.height - 4, Math.max(4, b.y - b.z));

              if (b.bouncesLeft > 0) {
                const bouncesBefore = b.bouncesLeft;
                if (hitLeft) b.vx = Math.abs(b.vx) || 40;
                if (hitRight) b.vx = -(Math.abs(b.vx) || 40);
                if (hitTop) b.vy = Math.abs(b.vy) || 40;
                if (hitBottom) b.vy = -(Math.abs(b.vy) || 40);
                b.x = clampedX;
                b.y = clampedY;
                b.bouncesLeft -= 1;

                this.spawnSplash({
                  x: sx,
                  y: sy,
                  radius: Math.max(4, b.radius * 0.72),
                  color: b.tintColor || b.color,
                  colorTheme: b.colorTheme,
                });

                if (b.splitOnDestroy && !b.isSplitChild) {
                  b.splitOnDestroy = false;
                  pendingSplits.push({
                    x: clampedX,
                    y: clampedY,
                    z: Math.max(18, b.z),
                    vx: origVx,
                    vy: origVy,
                    nx,
                    ny,
                    radius: b.radius,
                    visualScale: b.visualScale,
                    tearAnim: b.tearAnim,
                    color: b.color,
                    colorTheme: b.colorTheme,
                    tintColor: b.tintColor,
                    homing: b.homing,
                    homingTurnRateRad: b.homingTurnRateRad,
                    childBounces: bouncesBefore > 0 ? 1 : 0,
                    gravity: b.gravity,
                    source: b.source,
                  });
                }
                continue;
              }

              const sr = b.radius;
              const sc = b.tintColor || b.color;
              const st = b.colorTheme;
              if (b.splitOnDestroy && !b.isSplitChild) {
                pendingSplits.push({
                  x: clampedX,
                  y: clampedY,
                  z: Math.max(12, b.z),
                  vx: origVx,
                  vy: origVy,
                  nx,
                  ny,
                  radius: b.radius,
                  visualScale: b.visualScale,
                  tearAnim: b.tearAnim,
                  color: b.color,
                  colorTheme: b.colorTheme,
                  tintColor: b.tintColor,
                  homing: b.homing,
                  homingTurnRateRad: b.homingTurnRateRad,
                  childBounces: 0,
                  gravity: b.gravity,
                  source: b.source,
                });
              }

              resetBulletSlot(b);
              this._activeBulletCount -= 1;
              this.spawnSplash({ x: sx, y: sy, radius: sr, color: sc, colorTheme: st });
              continue;
            }
          }

          if (b.ageMs >= b.maxLifetimeMs) {
            resetBulletSlot(b);
            this._activeBulletCount -= 1;
          }
        }
      }

      // 统一在遍历结束后生成寄生虫子泪弹，严禁遍历途中复用槽位覆盖当前更新项
      for (let sIdx = 0; sIdx < pendingSplits.length; sIdx += 1) {
        this._emitSplitChildren(pendingSplits[sIdx]);
      }

      // 3. 更新地面红血泊 3000ms 线性淡出
      if (this._activeStainCount > 0) {
        for (let i = 0; i < this._maxStains; i += 1) {
          const s = this._stains[i];
          if (!s.active) continue;

          s.ageMs += safeDtMs;
          if (s.ageMs >= s.fadeMs) {
            s.active = false;
            s.alpha = 0;
            this._activeStainCount -= 1;
          } else {
            s.alpha = Math.max(0, 1 - s.ageMs / s.fadeMs);
          }
        }
      }

      // 4. 更新像素烟雾粒子特效
      if (this._activeSmokeCount > 0) {
        for (let i = 0; i < this._maxSmokes; i += 1) {
          const sm = this._smokes[i];
          if (!sm.active) continue;

          sm.ageMs += safeDtMs;
          if (sm.ageMs >= sm.durationMs) {
            sm.active = false;
            sm.alpha = 0;
            this._activeSmokeCount -= 1;
          } else {
            sm.x += sm.vx * dtSec;
            sm.y += sm.vy * dtSec;
            sm.vx *= Math.exp(-2.8 * dtSec);
            sm.vy *= Math.exp(-2.2 * dtSec);
            sm.alpha = Math.max(0, 1 - sm.ageMs / sm.durationMs);
          }
        }
      }
    }

    /**
     * 瞬时清空在场全部泪弹、落地水花与脚下渍（供「泪弹特效」开关关闭时即时清屏，保留非泪弹烟雾）。
     */
    clearTears() {
      for (let i = 0; i < this._maxBullets; i += 1) {
        resetBulletSlot(this._bullets[i]);
      }
      for (let i = 0; i < this._maxSplashes; i += 1) {
        this._splashes[i].active = false;
        this._splashes[i].progress = 0;
        this._splashes[i].colorTheme = 'red';
      }
      for (let i = 0; i < this._maxStains; i += 1) {
        this._stains[i].active = false;
        this._stains[i].alpha = 0;
        this._stains[i].colorTheme = 'red';
      }
      this._activeBulletCount = 0;
      this._activeSplashCount = 0;
      this._activeStainCount = 0;
    }

    clear() {
      this.clearTears();
      for (let i = 0; i < this._maxSmokes; i += 1) {
        this._smokes[i].active = false;
        this._smokes[i].alpha = 0;
      }
      this._activeSmokeCount = 0;
    }
  }

  return {
    BulletPool,
    DEFAULT_BULLET_POOL_CONFIG,
    DEFAULT_HOMING_TURN_RATE_RAD,
    DEFAULT_TEAR_MODS,
    SPOON_BENDER_TINT,
    SOY_MILK_TINT,
    FRUIT_CAKE_COLORS,
    normalizeBulletPoolConfig,
    normalizeTearMods,
    normalizeColorTheme,
    VALID_COLOR_THEMES,
    MAX_STEP_DT_MS,
  };
});
