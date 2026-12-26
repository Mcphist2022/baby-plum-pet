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
  }

  class BulletPool {
    constructor(options = {}) {
      const { eventBus = null, config = null, now = defaultNow } = options;

      this._eventBus = eventBus && typeof eventBus.emit === 'function' ? eventBus : null;
      this._config = normalizeBulletPoolConfig(config);
      this._now = typeof now === 'function' ? now : defaultNow;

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
      const palette = ['#f8fafc', '#e2e8f0', '#cbd5e1', '#94a3b8'];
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

      this._bulletSeq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._bulletSeq;
      targetSlot.type = typeof spec.type === 'string' && spec.type.length > 0 ? spec.type : 'tear';
      targetSlot.x = spec.x;
      targetSlot.y = spec.y;
      targetSlot.vx = spec.vx;
      targetSlot.vy = spec.vy;
      targetSlot.z =
        typeof spec.z === 'number' && Number.isFinite(spec.z) && spec.z >= 0
          ? spec.z
          : this._config.default_height_px;
      targetSlot.vz = typeof spec.vz === 'number' && Number.isFinite(spec.vz) ? spec.vz : 0;
      targetSlot.gravity =
        typeof spec.gravity === 'number' && Number.isFinite(spec.gravity) && spec.gravity >= 0
          ? spec.gravity
          : this._config.default_gravity_px_s2;
      targetSlot.angularVelRad =
        typeof spec.angularVelRad === 'number' && Number.isFinite(spec.angularVelRad)
          ? spec.angularVelRad
          : 0;
      targetSlot.angularDecay =
        typeof spec.angularDecay === 'number' && Number.isFinite(spec.angularDecay) && spec.angularDecay >= 0
          ? spec.angularDecay
          : 0;
      targetSlot.radius = positiveNumber(spec.radius, this._config.bullet_radius_px);
      targetSlot.tearAnim = typeof spec.tearAnim === 'string' ? spec.tearAnim : '';
      targetSlot.color = typeof spec.color === 'string' && spec.color.length > 0 ? spec.color : '#df1f38';
      targetSlot.colorTheme = normalizeColorTheme(spec.colorTheme);
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.ageMs = 0;
      targetSlot.maxLifetimeMs = positiveNumber(spec.maxLifetimeMs, this._config.max_lifetime_ms);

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
      targetSlot.fadeMs = positiveNumber(spec.fadeMs, this._config.water_stain.fade_ms);
      targetSlot.alpha = 1;
      targetSlot.seed = (this._stainSeq * 1.618034) % (Math.PI * 2);

      if (!reusedOldest) {
        this._activeStainCount += 1;
      }

      return targetSlot;
    }

    update(dtMs, viewport = null) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;

      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;
      const hasBounds =
        viewport &&
        Number.isFinite(viewport.width) &&
        viewport.width > 0 &&
        Number.isFinite(viewport.height) &&
        viewport.height > 0;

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

      // 2. 更新活跃泪弹（水平位移 + 伪 2.5D 重力下坠落地水花 + 撞屏边水花回收 + 超时回收）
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
              const landColor = b.color;
              const landTheme = b.colorTheme;
              resetBulletSlot(b);
              this._activeBulletCount -= 1;

              if (!hasBounds || (landX >= 0 && landX <= viewport.width && landY >= 0 && landY <= viewport.height)) {
                this.spawnSplash({ x: landX, y: landY, radius: landRadius, color: landColor, colorTheme: landTheme });
              }
              continue;
            }
          }

          // 撞击屏幕边界回收并在边缘落点触发水花
          if (hasBounds) {
            const hitWall = b.x <= 0 || b.x >= viewport.width || b.y - b.z <= 0 || b.y >= viewport.height;
            if (hitWall) {
              const sx = Math.min(viewport.width - 4, Math.max(4, b.x));
              const sy = Math.min(viewport.height - 4, Math.max(4, b.y - b.z));
              const sr = b.radius;
              const sc = b.color;
              const st = b.colorTheme;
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
    normalizeBulletPoolConfig,
    normalizeColorTheme,
    VALID_COLOR_THEMES,
    MAX_STEP_DT_MS,
  };
});
