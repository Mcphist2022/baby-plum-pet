/**
 * 糖梅宝宝桌宠 · 超级即爆炸弹（Mega Troll Bomb，红笑脸）引擎（v1.0.2 Batch 2）
 *
 * 单一职责：
 *   - 管理同屏最多 1 颗红笑脸炸弹、爆炸特效与地面焦痕（3000ms 线性淡出清理）；
 *   - 倒计时约 2600ms 期间以平滑转向持续追踪全局光标（紧追不舍但遛得掉），随剩余时间加快红白闪烁与微膨胀；
 *   - 全屏视频/游戏、静音、饶恕态、隐藏或不可交互时严格拦截生成，倒计时中途切入时立即静默销毁不炸响；
 *   - 引爆瞬间判定与糖梅宝宝中心距离（<= 110px * petScale），命中触发回调弹飞（不扣状态、不套娃）；
 *   - 绝对鼠标穿透：不提供任何命中区，绝不拦截用户点击。
 *
 * 禁止：
 *   - 严禁注册任何鼠标命中圆；禁止操作 Canvas / DOM / Electron / fs。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.BombPool = api.BombPool;
    root.BabyPlum.BOMB_DEFAULTS = api.BOMB_DEFAULTS;
    root.BabyPlum.BOMB_EXPLOSION_SFX_SLOTS = api.BOMB_EXPLOSION_SFX_SLOTS;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const BOMB_FPS = 30;
  const MAX_BOMBS = 1;
  const MAX_CARD_BOMBS = 3;
  const MAX_EXPLOSIONS = 4;
  const MAX_CRATERS = 6;
  const BOMB_FUSE_MS = 2600;
  const BOMB_CHASE_SPEED_PX_S = 220;
  const BOMB_TURN_RATE_PER_SEC = 5.5;
  const BOMB_EXPLOSION_DURATION_MS = 650;
  const BOMB_CRATER_FADE_MS = 3000;
  const BOMB_BLAST_BASE_RADIUS_PX = 110;
  const BOMB_EXPLOSION_VOLUME_SCALE = 0.72;
  const BOMB_FUSE_VOLUME_SCALE = 0.65;
  const BOMB_EXPLOSION_SFX_SLOTS = Object.freeze(['bomb_explosion_0', 'bomb_explosion_1']);
  const BOMB_WORK_AREA_MARGIN_PX = 36;
  const BOMB_SCALE = 2;

  const BOMB_DEFAULTS = Object.freeze({
    maxBombs: MAX_BOMBS,
    maxCardBombs: MAX_CARD_BOMBS,
    fuseMs: BOMB_FUSE_MS,
    chaseSpeedPxS: BOMB_CHASE_SPEED_PX_S,
    turnRatePerSec: BOMB_TURN_RATE_PER_SEC,
    explosionDurationMs: BOMB_EXPLOSION_DURATION_MS,
    craterFadeMs: BOMB_CRATER_FADE_MS,
    blastBaseRadiusPx: BOMB_BLAST_BASE_RADIUS_PX,
    explosionVolumeScale: BOMB_EXPLOSION_VOLUME_SCALE,
    fuseVolumeScale: BOMB_FUSE_VOLUME_SCALE,
    workAreaMarginPx: BOMB_WORK_AREA_MARGIN_PX,
    scale: BOMB_SCALE,
  });

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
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
      x: Math.min(maxX, Math.max(minX, x)),
      y: Math.min(maxY, Math.max(minY, y)),
    };
  }

  function createBombSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      scale: BOMB_SCALE,
      elapsedMs: 0,
      fuseMs: BOMB_FUSE_MS,
      animTick: 0,
      flashRatio: 0,
      pulseScale: 1,
      facingFlipX: false,
      ignoreMuteGuard: false,
    };
  }

  function resetBombSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.x = 0;
    slot.y = 0;
    slot.vx = 0;
    slot.vy = 0;
    slot.scale = BOMB_SCALE;
    slot.elapsedMs = 0;
    slot.fuseMs = BOMB_FUSE_MS;
    slot.ignoreMuteGuard = false;
    slot.animTick = 0;
    slot.flashRatio = 0;
    slot.pulseScale = 1;
    slot.facingFlipX = false;
  }

  function createExplosionSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      scale: BOMB_SCALE,
      ageMs: 0,
      durationMs: BOMB_EXPLOSION_DURATION_MS,
      animTick: 0,
    };
  }

  function createCraterSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      scale: BOMB_SCALE,
      ageMs: 0,
      fadeMs: BOMB_CRATER_FADE_MS,
      alpha: 1,
    };
  }

  class BombPool {
    constructor(options = {}) {
      this._eventBus = options.eventBus && typeof options.eventBus.emit === 'function' ? options.eventBus : null;
      this._now = typeof options.now === 'function' ? options.now : defaultNow;
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._onHitPet = typeof options.onHitPet === 'function' ? options.onHitPet : null;
      this._fuseMs =
        typeof options.fuseMs === 'number' && Number.isFinite(options.fuseMs) && options.fuseMs > 0
          ? options.fuseMs
          : BOMB_FUSE_MS;
      this._chaseSpeedPxS =
        typeof options.chaseSpeedPxS === 'number' &&
        Number.isFinite(options.chaseSpeedPxS) &&
        options.chaseSpeedPxS > 0
          ? options.chaseSpeedPxS
          : BOMB_CHASE_SPEED_PX_S;
      this._turnRatePerSec =
        typeof options.turnRatePerSec === 'number' &&
        Number.isFinite(options.turnRatePerSec) &&
        options.turnRatePerSec > 0
          ? options.turnRatePerSec
          : BOMB_TURN_RATE_PER_SEC;
      this._craterFadeMs =
        typeof options.craterFadeMs === 'number' &&
        Number.isFinite(options.craterFadeMs) &&
        options.craterFadeMs > 0
          ? options.craterFadeMs
          : BOMB_CRATER_FADE_MS;
      this._blastBaseRadiusPx =
        typeof options.blastBaseRadiusPx === 'number' &&
        Number.isFinite(options.blastBaseRadiusPx) &&
        options.blastBaseRadiusPx > 0
          ? options.blastBaseRadiusPx
          : BOMB_BLAST_BASE_RADIUS_PX;

      this._bombs = new Array(MAX_CARD_BOMBS);
      for (let i = 0; i < MAX_CARD_BOMBS; i += 1) this._bombs[i] = createBombSlot();

      this._explosions = new Array(MAX_EXPLOSIONS);
      for (let i = 0; i < MAX_EXPLOSIONS; i += 1) this._explosions[i] = createExplosionSlot();

      this._craters = new Array(MAX_CRATERS);
      for (let i = 0; i < MAX_CRATERS; i += 1) this._craters[i] = createCraterSlot();

      this._activeBombCount = 0;
      this._activeExplosionCount = 0;
      this._activeCraterCount = 0;
      this._seq = 0;
    }

    _rand01() {
      const raw = Number(this._random());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    _syncActiveBombCount() {
      let count = 0;
      for (let i = 0; i < this._bombs.length; i += 1) {
        if (this._bombs[i].active) count += 1;
      }
      this._activeBombCount = count;
      return count;
    }

    getActiveBombCount() {
      return this._syncActiveBombCount();
    }

    getActiveExplosionCount() {
      return this._activeExplosionCount;
    }

    getActiveCraterCount() {
      return this._activeCraterCount;
    }

    getBombSlots() {
      return this._bombs;
    }

    getExplosionSlots() {
      return this._explosions;
    }

    getCraterSlots() {
      return this._craters;
    }

    /**
     * 生成一颗红笑脸超级即爆炸弹（自然掉落同屏严格 <= 1，塔罗牌 XVI-塔 fromCard 支持同屏最多 3 颗；防打扰守卫或缺失扩展素材时静默跳过）。
     */
    spawnBomb(spec) {
      if (!spec || typeof spec !== 'object') return null;
      if (spec.guardBlocked === true) return null;
      if (spec.assetsAvailable === false) return null;
      const requestedMax =
        spec.fromCard === true
          ? Number.isSafeInteger(spec.maxActive) && spec.maxActive >= 1
            ? Math.min(MAX_CARD_BOMBS, spec.maxActive)
            : MAX_CARD_BOMBS
          : MAX_BOMBS;
      if (this._syncActiveBombCount() >= requestedMax) return null;
      if (!Number.isFinite(spec.originX) || !Number.isFinite(spec.originY)) return null;

      let slot = null;
      for (let i = 0; i < this._bombs.length; i += 1) {
        if (!this._bombs[i].active) {
          slot = this._bombs[i];
          break;
        }
      }
      if (!slot) return null;

      const angle = this._rand01() * Math.PI * 2;
      const offsetDist = 42 + this._rand01() * 24;
      const rawX = Number.isFinite(spec.x) ? spec.x : spec.originX + Math.cos(angle) * offsetDist;
      const rawY = Number.isFinite(spec.y) ? spec.y : spec.originY + Math.sin(angle) * offsetDist * 0.7;
      const clamped = clampToWorkArea(rawX, rawY, spec.workArea, spec.viewport, BOMB_WORK_AREA_MARGIN_PX);

      resetBombSlot(slot);
      this._seq += 1;
      slot.active = true;
      slot.seq = this._seq;
      slot.x = clamped.x;
      slot.y = clamped.y;
      slot.vx = Math.cos(angle) * 40;
      slot.vy = Math.sin(angle) * 40;
      slot.scale = Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : BOMB_SCALE;
      slot.elapsedMs = 0;
      slot.fuseMs =
        typeof spec.fuseMs === 'number' && Number.isFinite(spec.fuseMs) && spec.fuseMs > 0
          ? spec.fuseMs
          : this._fuseMs;
      slot.animTick = 0;
      slot.flashRatio = 0;
      slot.pulseScale = 1;
      slot.facingFlipX = false;
      slot.ignoreMuteGuard = Boolean(spec.ignoreMuteGuard);

      this._syncActiveBombCount();
      const ts = Number.isFinite(spec.timestamp) ? spec.timestamp : this._now();

      if (this._eventBus) {
        this._eventBus.emit('audio:play', {
          name: 'bomb_fuse_fizzle',
          volumeScale: BOMB_FUSE_VOLUME_SCALE,
          timestamp: ts,
        });
        this._eventBus.emit('bomb:spawn', {
          x: slot.x,
          y: slot.y,
          fuseMs: slot.fuseMs,
          timestamp: ts,
        });
      }

      return slot;
    }

    /**
     * 立即静默销毁倒计时中的炸弹（切入全屏/静音/饶恕/隐藏态时调用，绝不炸响、不留焦痕）。
     */
    cancelActiveBombs() {
      let cancelled = 0;
      for (let i = 0; i < this._bombs.length; i += 1) {
        if (this._bombs[i].active) {
          resetBombSlot(this._bombs[i]);
          cancelled += 1;
        }
      }
      this._activeBombCount = 0;
      return cancelled;
    }

    _spawnExplosion(x, y, scale) {
      let target = null;
      let oldest = null;
      for (let i = 0; i < MAX_EXPLOSIONS; i += 1) {
        const s = this._explosions[i];
        if (!s.active) {
          target = s;
          break;
        }
        if (!oldest || s.seq < oldest.seq) oldest = s;
      }
      const reused = !target;
      if (!target) target = oldest;
      this._seq += 1;
      target.active = true;
      target.seq = this._seq;
      target.x = x;
      target.y = y;
      target.scale = scale;
      target.ageMs = 0;
      target.durationMs = BOMB_EXPLOSION_DURATION_MS;
      target.animTick = 0;
      if (!reused) this._activeExplosionCount += 1;
      return target;
    }

    _spawnCrater(x, y, scale) {
      let target = null;
      let oldest = null;
      for (let i = 0; i < MAX_CRATERS; i += 1) {
        const s = this._craters[i];
        if (!s.active) {
          target = s;
          break;
        }
        if (!oldest || s.seq < oldest.seq) oldest = s;
      }
      const reused = !target;
      if (!target) target = oldest;
      this._seq += 1;
      target.active = true;
      target.seq = this._seq;
      target.x = x;
      target.y = y;
      target.scale = scale;
      target.ageMs = 0;
      target.fadeMs = this._craterFadeMs;
      target.alpha = 1;
      if (!reused) this._activeCraterCount += 1;
      return target;
    }

    _detonateBomb(slot, context, now) {
      const bx = slot.x;
      const by = slot.y;
      const bScale = slot.scale;
      resetBombSlot(slot);
      this._syncActiveBombCount();

      this._spawnExplosion(bx, by, bScale);
      this._spawnCrater(bx, by, bScale);

      const explosionSfx = BOMB_EXPLOSION_SFX_SLOTS[this._rand01() < 0.5 ? 0 : 1];
      if (this._eventBus) {
        this._eventBus.emit('audio:play', {
          name: explosionSfx,
          volumeScale: BOMB_EXPLOSION_VOLUME_SCALE,
          timestamp: now,
        });
      }

      let hitPet = false;
      const petPos = context && context.petPos;
      const petInteractive = !context || context.petInteractive !== false;
      const petScale =
        context && Number.isFinite(context.petScale) && context.petScale > 0 ? context.petScale : 2;
      const blastRadius = this._blastBaseRadiusPx * petScale;
      if (petInteractive && petPos && Number.isFinite(petPos.x) && Number.isFinite(petPos.y)) {
        const dx = petPos.x - bx;
        const dy = petPos.y - by;
        const dist = Math.hypot(dx, dy);
        if (dist <= blastRadius) {
          hitPet = true;
          const hitHandler =
            context && typeof context.onHitPet === 'function' ? context.onHitPet : this._onHitPet;
          if (hitHandler) {
            hitHandler({
              bombX: bx,
              bombY: by,
              petX: petPos.x,
              petY: petPos.y,
              dx,
              dy,
              dist,
              blastRadius,
              timestamp: now,
            });
          }
        }
      }

      if (this._eventBus) {
        this._eventBus.emit('bomb:explode', {
          x: bx,
          y: by,
          blastRadius,
          hitPet,
          timestamp: now,
        });
      }
    }

    update(dtMs, context = {}, now = this._now()) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;

      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;
      const tickDelta = dtSec * BOMB_FPS;

      // 1. 硬守卫（全屏/饶恕/隐藏/不可交互/退出）无条件销毁全部活跃炸弹；
      //    常规 guardBlocked（含静音免打扰）仅销毁自然掉落炸弹，保留显式手动调试炸弹（ignoreMuteGuard）避免次帧秒消。
      if (context && context.hardGuardBlocked === true && this._activeBombCount > 0) {
        this.cancelActiveBombs();
      } else if (context && context.guardBlocked === true && this._activeBombCount > 0) {
        let cancelled = 0;
        for (let i = 0; i < this._bombs.length; i += 1) {
          if (this._bombs[i].active && !this._bombs[i].ignoreMuteGuard) {
            resetBombSlot(this._bombs[i]);
            cancelled += 1;
          }
        }
        if (cancelled > 0) {
          this._syncActiveBombCount();
        }
      }

      // 2. 推进倒计时炸弹（追踪光标 + 闪烁微膨胀 + 到时引爆）
      if (this._activeBombCount > 0) {
        const cursorPos = context && context.cursorPos;
        const hasCursor = Boolean(cursorPos && Number.isFinite(cursorPos.x) && Number.isFinite(cursorPos.y));

        for (let i = 0; i < this._bombs.length; i += 1) {
          const b = this._bombs[i];
          if (!b.active) continue;

          b.elapsedMs += safeDtMs;
          b.animTick += tickDelta;

          if (b.elapsedMs >= b.fuseMs) {
            this._detonateBomb(b, context, now);
            continue;
          }

          // 平滑转向追踪光标（紧追不舍但遛得掉）
          if (hasCursor) {
            const dx = cursorPos.x - b.x;
            const dy = cursorPos.y - b.y;
            const dist = Math.hypot(dx, dy);
            const desiredVx = dist > 6 ? (dx / dist) * this._chaseSpeedPxS : 0;
            const desiredVy = dist > 6 ? (dy / dist) * this._chaseSpeedPxS : 0;
            const steer = 1 - Math.exp(-this._turnRatePerSec * dtSec);
            b.vx += (desiredVx - b.vx) * steer;
            b.vy += (desiredVy - b.vy) * steer;
          } else {
            // 无光标时温和阻尼
            const damp = Math.exp(-3 * dtSec);
            b.vx *= damp;
            b.vy *= damp;
          }

          const nextPos = clampToWorkArea(
            b.x + b.vx * dtSec,
            b.y + b.vy * dtSec,
            context && context.workArea,
            context && context.viewport,
            BOMB_WORK_AREA_MARGIN_PX
          );
          b.x = nextPos.x;
          b.y = nextPos.y;
          if (Math.abs(b.vx) > 8) {
            b.facingFlipX = b.vx < 0;
          }

          // 临爆加速红白闪烁与微膨胀
          const progress = Math.min(1, Math.max(0, b.elapsedMs / Math.max(1, b.fuseMs)));
          const freq = 4 + progress * progress * 18;
          const wave = Math.sin((b.elapsedMs / 1000) * Math.PI * 2 * freq);
          b.flashRatio = progress > 0.25 && wave > 0 ? Math.min(1, 0.35 + progress * 0.65) : 0;
          b.pulseScale = 1 + (progress > 0.35 ? (progress - 0.35) * 0.28 + Math.max(0, wave) * 0.08 * progress : 0);
        }
      }

      // 3. 推进爆炸动画
      if (this._activeExplosionCount > 0) {
        for (let i = 0; i < MAX_EXPLOSIONS; i += 1) {
          const ex = this._explosions[i];
          if (!ex.active) continue;
          ex.ageMs += safeDtMs;
          ex.animTick += tickDelta;
          if (ex.ageMs >= ex.durationMs) {
            ex.active = false;
            this._activeExplosionCount = Math.max(0, this._activeExplosionCount - 1);
          }
        }
      }

      // 4. 推进地面焦痕（3000ms 线性淡出并彻底清理）
      if (this._activeCraterCount > 0) {
        for (let i = 0; i < MAX_CRATERS; i += 1) {
          const cr = this._craters[i];
          if (!cr.active) continue;
          cr.ageMs += safeDtMs;
          if (cr.ageMs >= cr.fadeMs) {
            cr.active = false;
            cr.alpha = 0;
            this._activeCraterCount = Math.max(0, this._activeCraterCount - 1);
          } else {
            cr.alpha = Math.max(0, 1 - cr.ageMs / cr.fadeMs);
          }
        }
      }
    }

    clear() {
      this.cancelActiveBombs();
      for (let i = 0; i < MAX_EXPLOSIONS; i += 1) {
        this._explosions[i].active = false;
      }
      for (let i = 0; i < MAX_CRATERS; i += 1) {
        this._craters[i].active = false;
        this._craters[i].alpha = 0;
      }
      this._activeExplosionCount = 0;
      this._activeCraterCount = 0;
    }
  }

  return {
    BombPool,
    BOMB_DEFAULTS,
    BOMB_EXPLOSION_SFX_SLOTS,
  };
});
