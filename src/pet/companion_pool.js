/**
 * 糖梅宝宝桌宠 · 可复用临时伴随物与箱子实体池（v1.0.2 Batch 6A）
 *
 * 单一职责：
 *   - 预分配固定对象池（上限 24），统一驱动 7 类临时伴随物与箱子实体生命周期：
 *       · fly_orbital ：漂亮黑苍蝇（003.033_fly orbital.anm2，绕糖梅公转 12s，叠加上限 3）
 *       · attack_fly  ：友好蓝苍蝇（003.043_attack fly.anm2，欢快环绕飞舞 8s）
 *       · blue_spider ：友好蓝蜘蛛（003.073_blue spider.anm2，实时亮蓝染色，主动小步追随鼠标并在光标附近散落待命 5s）
 *       · poop        ：标准棕色便便（grid_poop.anm2 + effect_poopspawn.png，Appear 20f -> State5 滞留淡出）
 *       · bomb_to_key ：炸弹变钥匙（004.000_bomb.anm2 虚晃脉冲 -> 化烟回调生成 1 把地面钥匙）
 *       · chest_normal：普通箱子（005.050_chest.anm2，点击直接开启，按 calcChestLoot 掉落并强制 fromChest:true）
 *       · chest_golden：金箱子/锁箱（005.060_locked chest.anm2，需消耗 1 把地下室钥匙，不足则抖动提示，开启后旁侧掉落并强制 fromChest:true）
 *   - 全部实体强制携带来源标记（fromPill / fromCard / fromChest）并在到期 / 清场时 100% 回收，零泄漏；
 *   - 仅可点击箱子（chest_normal / chest_golden 在 appear/idle 态）暴露给 getHitTargets / updateHover / hitTest，
 *     其余纯演出伴随物保持鼠标穿透，严禁阻断桌面穿透态。
 *
 * 禁止：
 *   - 禁止操作 Canvas / DOM / Electron / fs；禁止直接修改持久化存档。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../core/v102_drops.js'));
  } else {
    root.BabyPlum = root.BabyPlum || {};
    const api = factory(root.BabyPlum.v102Drops || null);
    root.BabyPlum.CompanionPool = api.CompanionPool;
    root.BabyPlum.COMPANION_KINDS = api.COMPANION_KINDS;
    root.BabyPlum.COMPANION_META = api.COMPANION_META;
    root.BabyPlum.COMPANION_POOL_DEFAULTS = api.COMPANION_POOL_DEFAULTS;
    root.BabyPlum.isValidCompanionKind = api.isValidCompanionKind;
    root.BabyPlum.isChestCompanionKind = api.isChestCompanionKind;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (v102Drops) {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const ANM2_FPS = 30;
  const POOL_CAPACITY = 24;
  const CHEST_LIFETIME_MS = 25000;
  const CHEST_BLINK_LAST_MS = 3000;
  const CHEST_BLINK_INTERVAL_MS = 120;
  const CHEST_APPEAR_TICKS = 22;
  const CHEST_DROP_SOUND_TICK = 10;
  const CHEST_CLICKABLE_APPEAR_TICK = 6;
  const CHEST_OPEN_TICKS = 20;
  const CHEST_OPENED_HOLD_MS = 1200;
  const CHEST_SHAKE_DURATION_MS = 420;
  const CHEST_SHAKE_AMPLITUDE_PX = 6;
  const CHEST_HIT_RADIUS_PX = 34;
  // 与 renderer.js 中 64x64 箱子绘制矩形 [-32, -56, 64, 64] 的真实视觉中心 (x, y - 24) 精确对齐
  const CHEST_HIT_CENTER_OFFSET_Y = 24;
  const CHEST_RING_STAGGER_MS = 85;
  const GOLDEN_CHEST_OPEN_SFX_DELAY_MS = 70;
  const WORK_AREA_MARGIN_PX = 58;
  const CHEST_SCATTER_MIN_PX = 64;
  const CHEST_SCATTER_MAX_PX = 124;
  const FLY_ORBIT_ELLIPSE_Y_RATIO = 0.5;
  const CHEST_FRICTION_RATE = 4.8;
  const CHEST_STOP_SPEED_PX_S = 6;
  const CHEST_WALL_RESTITUTION = 0.6;
  const CHEST_PAIR_RESTITUTION = 0.55;
  const CHEST_MAX_SPEED_PX_S = 880;
  const CHEST_COLLISION_RADIUS_PX = 28;
  const CHEST_BUMP_SFX_COOLDOWN_MS = 250;
  const CHEST_BUMP_SFX_VOLUME_SCALE = 0.42;

  const COMPANION_KINDS = Object.freeze([
    'fly_orbital',
    'attack_fly',
    'blue_spider',
    'poop',
    'bomb_to_key',
    'chest_normal',
    'chest_golden',
  ]);

  const CHEST_KIND_SET = new Set(['chest_normal', 'chest_golden']);

  const COMPANION_META = Object.freeze({
    fly_orbital: Object.freeze({
      kind: 'fly_orbital',
      labelZh: '漂亮苍蝇',
      interactive: false,
      defaultDurationMs: 12000,
      fadeOutMs: 600,
      maxNaturalActive: 3,
      orbitRadiusPx: 54,
      orbitSpeedRadPerSec: 3.1,
      scale: 2,
      anm2Key: 'attack_fly',
      spriteSheet: 'attackFlySheet',
      tintDark: true,
      crop: Object.freeze({ x: 0, y: 0, w: 32, h: 32 }),
    }),
    attack_fly: Object.freeze({
      kind: 'attack_fly',
      labelZh: '友好蓝苍蝇',
      interactive: false,
      defaultDurationMs: 8000,
      fadeOutMs: 600,
      maxNaturalActive: 6,
      orbitRadiusPx: 66,
      orbitSpeedRadPerSec: 4.2,
      scale: 2,
      anm2Key: 'attack_fly',
      spriteSheet: 'attackFlySheet',
      crop: Object.freeze({ x: 0, y: 0, w: 32, h: 32 }),
    }),
    blue_spider: Object.freeze({
      kind: 'blue_spider',
      labelZh: '友好蓝蜘蛛',
      interactive: false,
      defaultDurationMs: 5000,
      fadeOutMs: 500,
      maxNaturalActive: 6,
      speedPxPerSec: 155,
      scale: 1.5,
      anm2Key: 'blue_spider',
      spriteSheet: 'spiderSheet',
      tintBlue: true,
      tintStyle: 'bright_blue_ally',
      crop: Object.freeze({ x: 0, y: 0, w: 32, h: 16 }),
    }),
    poop: Object.freeze({
      kind: 'poop',
      labelZh: '棕色便便',
      interactive: false,
      defaultDurationMs: 6500,
      appearTicks: 20,
      fadeOutMs: 900,
      maxNaturalActive: 6,
      scale: 2,
      anm2Key: 'grid_poop',
      spriteSheet: 'gridPoopSheet',
      spawnSheet: 'poopSpawnSheet',
      crop: Object.freeze({ x: 128, y: 0, w: 32, h: 32 }),
    }),
    bomb_to_key: Object.freeze({
      kind: 'bomb_to_key',
      labelZh: '炸弹变钥匙',
      interactive: false,
      defaultDurationMs: 900,
      fadeOutMs: 120,
      maxNaturalActive: 3,
      scale: 2,
      anm2Key: 'pickup_bomb',
      spriteSheet: 'bombPickup',
      crop: Object.freeze({ x: 0, y: 0, w: 32, h: 32 }),
    }),
    chest_normal: Object.freeze({
      kind: 'chest_normal',
      labelZh: '普通箱子',
      interactive: true,
      requiresKey: false,
      keyCost: 0,
      defaultDurationMs: CHEST_LIFETIME_MS,
      appearTicks: CHEST_APPEAR_TICKS,
      openTicks: CHEST_OPEN_TICKS,
      dropSoundTick: CHEST_DROP_SOUND_TICK,
      openedHoldMs: CHEST_OPENED_HOLD_MS,
      maxNaturalActive: 2,
      scale: 2,
      anm2Key: 'chest_normal',
      spriteSheet: 'pickupChests',
      closedCrop: Object.freeze({ x: 0, y: 48, w: 32, h: 32 }),
      openedCrop: Object.freeze({ x: 32, y: 48, w: 32, h: 32 }),
      dropSfx: 'chest_drop',
      openSfx: 'chest_open',
      fallbackColor: '#a16207',
    }),
    chest_golden: Object.freeze({
      kind: 'chest_golden',
      labelZh: '金箱子',
      interactive: true,
      requiresKey: true,
      keyCost: 1,
      defaultDurationMs: CHEST_LIFETIME_MS,
      appearTicks: CHEST_APPEAR_TICKS,
      openTicks: CHEST_OPEN_TICKS,
      dropSoundTick: CHEST_DROP_SOUND_TICK,
      openedHoldMs: CHEST_OPENED_HOLD_MS,
      maxNaturalActive: 2,
      scale: 2,
      anm2Key: 'chest_golden',
      spriteSheet: 'pickupChests',
      closedCrop: Object.freeze({ x: 0, y: 80, w: 32, h: 32 }),
      openedCrop: Object.freeze({ x: 32, y: 80, w: 32, h: 32 }),
      dropSfx: 'chest_drop',
      unlockSfx: 'unlock',
      openSfx: 'chest_open',
      lockedSfx: 'beep',
      fallbackColor: '#eab308',
    }),
  });

  const COMPANION_POOL_DEFAULTS = Object.freeze({
    fps: ANM2_FPS,
    capacity: POOL_CAPACITY,
    chestLifetimeMs: CHEST_LIFETIME_MS,
    chestBlinkLastMs: CHEST_BLINK_LAST_MS,
    chestBlinkIntervalMs: CHEST_BLINK_INTERVAL_MS,
    goldenChestOpenSfxDelayMs: GOLDEN_CHEST_OPEN_SFX_DELAY_MS,
    chestAppearTicks: CHEST_APPEAR_TICKS,
    chestOpenTicks: CHEST_OPEN_TICKS,
    chestOpenedHoldMs: CHEST_OPENED_HOLD_MS,
    chestShakeDurationMs: CHEST_SHAKE_DURATION_MS,
    chestShakeAmplitudePx: CHEST_SHAKE_AMPLITUDE_PX,
    chestHitRadiusPx: CHEST_HIT_RADIUS_PX,
    chestHitCenterOffsetY: CHEST_HIT_CENTER_OFFSET_Y,
    chestDropSoundTick: CHEST_DROP_SOUND_TICK,
    chestRingStaggerMs: CHEST_RING_STAGGER_MS,
    flyOrbitEllipseYRatio: FLY_ORBIT_ELLIPSE_Y_RATIO,
    chestWallRestitution: CHEST_WALL_RESTITUTION,
    chestFrictionRate: CHEST_FRICTION_RATE,
    chestBumpSfxCooldownMs: CHEST_BUMP_SFX_COOLDOWN_MS,
    chestCollisionRadiusPx: CHEST_COLLISION_RADIUS_PX,
  });

  function isValidCompanionKind(kind) {
    return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(COMPANION_META, kind);
  }

  function isChestCompanionKind(kind) {
    return typeof kind === 'string' && CHEST_KIND_SET.has(kind);
  }

  function clamp(val, min, max) {
    if (!Number.isFinite(val)) return min;
    return Math.min(max, Math.max(min, val));
  }

  function resolveBounds(workArea, viewport) {
    if (
      workArea &&
      Number.isFinite(workArea.x) &&
      Number.isFinite(workArea.y) &&
      Number.isFinite(workArea.width) &&
      Number.isFinite(workArea.height) &&
      workArea.width > 0 &&
      workArea.height > 0
    ) {
      return {
        left: workArea.x + WORK_AREA_MARGIN_PX,
        right: Math.max(workArea.x + WORK_AREA_MARGIN_PX, workArea.x + workArea.width - WORK_AREA_MARGIN_PX),
        top: workArea.y + WORK_AREA_MARGIN_PX,
        bottom: Math.max(workArea.y + WORK_AREA_MARGIN_PX, workArea.y + workArea.height - WORK_AREA_MARGIN_PX),
      };
    }
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
    return {
      left: WORK_AREA_MARGIN_PX,
      right: Math.max(WORK_AREA_MARGIN_PX, vw - WORK_AREA_MARGIN_PX),
      top: WORK_AREA_MARGIN_PX,
      bottom: Math.max(WORK_AREA_MARGIN_PX, vh - WORK_AREA_MARGIN_PX),
    };
  }

  function createEmptySlot(slotId) {
    return {
      id: slotId,
      active: false,
      kind: '',
      labelZh: '',
      interactive: false,
      phase: 'idle', // 'appear' | 'idle' | 'opening' | 'opened' | 'morphing'
      x: 0,
      y: 0,
      originX: 0,
      originY: 0,
      vx: 0,
      vy: 0,
      orbitAngle: 0,
      orbitRadius: 54,
      orbitSpeed: 3.0,
      effectiveOrbitRx: 54,
      effectiveOrbitRy: 27,
      depthLayer: 'back',
      depthScale: 1,
      followOffsetX: 0,
      followOffsetY: 0,
      followSpeedPxPerSec: 155,
      scurryPhase: 0,
      behavior: 'orbit', // 'orbit' | 'follow_cursor' | 'static'
      scale: 2,
      alpha: 1,
      blinkVisible: true,
      hovered: false,
      hoverScale: 1,
      hoverOffsetY: 0,
      shakeRemainingMs: 0,
      shakeOffsetX: 0,
      animName: 'Idle',
      animTick: 0,
      appearTicks: CHEST_APPEAR_TICKS,
      openTicks: CHEST_OPEN_TICKS,
      dropSoundTick: CHEST_DROP_SOUND_TICK,
      startDelayMs: 0,
      dropSoundPlayed: false,
      morphTriggered: false,
      ageMs: 0,
      lifetimeMs: CHEST_LIFETIME_MS,
      openedAgeMs: 0,
      openedHoldMs: CHEST_OPENED_HOLD_MS,
      fadeOutMs: 600,
      source: 'action',
      fromPill: false,
      fromCard: false,
      fromChest: false,
      tintBlue: false,
      tintDark: false,
      pendingOpenSfx: '',
      pendingOpenSfxDelayMs: 0,
      hitRadius: CHEST_HIT_RADIUS_PX,
      spawnedAt: 0,
      openingLock: false,
    };
  }

  function resetSlot(slot) {
    slot.active = false;
    slot.kind = '';
    slot.labelZh = '';
    slot.interactive = false;
    slot.phase = 'idle';
    slot.x = 0;
    slot.y = 0;
    slot.originX = 0;
    slot.originY = 0;
    slot.vx = 0;
    slot.vy = 0;
    slot.orbitAngle = 0;
    slot.orbitRadius = 54;
    slot.orbitSpeed = 3.0;
    slot.effectiveOrbitRx = 54;
    slot.effectiveOrbitRy = 27;
    slot.depthLayer = 'back';
    slot.depthScale = 1;
    slot.followOffsetX = 0;
    slot.followOffsetY = 0;
    slot.followSpeedPxPerSec = 155;
    slot.scurryPhase = 0;
    slot.behavior = 'orbit';
    slot.scale = 2;
    slot.alpha = 1;
    slot.blinkVisible = true;
    slot.hovered = false;
    slot.hoverScale = 1;
    slot.hoverOffsetY = 0;
    slot.shakeRemainingMs = 0;
    slot.shakeOffsetX = 0;
    slot.animName = 'Idle';
    slot.animTick = 0;
    slot.appearTicks = CHEST_APPEAR_TICKS;
    slot.openTicks = CHEST_OPEN_TICKS;
    slot.dropSoundTick = CHEST_DROP_SOUND_TICK;
    slot.startDelayMs = 0;
    slot.dropSoundPlayed = false;
    slot.morphTriggered = false;
    slot.ageMs = 0;
    slot.lifetimeMs = CHEST_LIFETIME_MS;
    slot.openedAgeMs = 0;
    slot.openedHoldMs = CHEST_OPENED_HOLD_MS;
    slot.fadeOutMs = 600;
    slot.source = 'action';
    slot.fromPill = false;
    slot.fromCard = false;
    slot.fromChest = false;
    slot.tintBlue = false;
    slot.tintDark = false;
    slot.pendingOpenSfx = '';
    slot.pendingOpenSfxDelayMs = 0;
    slot.hitRadius = CHEST_HIT_RADIUS_PX;
    slot.spawnedAt = 0;
    slot.openingLock = false;
  }

  class CompanionPool {
    constructor(options = {}) {
      this._eventBus = options.eventBus || null;
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._capacity =
        typeof options.capacity === 'number' && Number.isFinite(options.capacity) && options.capacity >= 1
          ? Math.floor(options.capacity)
          : POOL_CAPACITY;
      this._onMorphToKey = typeof options.onMorphToKey === 'function' ? options.onMorphToKey : null;
      this._onChestOpen = typeof options.onChestOpen === 'function' ? options.onChestOpen : null;
      this._onChestLocked = typeof options.onChestLocked === 'function' ? options.onChestLocked : null;
      this._calcChestLoot =
        typeof options.calcChestLoot === 'function'
          ? options.calcChestLoot
          : v102Drops && typeof v102Drops.calcChestLoot === 'function'
            ? v102Drops.calcChestLoot
            : null;
      this._chestAnm2Timing = {
        chest_normal: {
          appearTicks: CHEST_APPEAR_TICKS,
          openTicks: CHEST_OPEN_TICKS,
          dropSoundTick: CHEST_DROP_SOUND_TICK,
          dropSoundSource: 'fallback_keyframe',
        },
        chest_golden: {
          appearTicks: CHEST_APPEAR_TICKS,
          openTicks: CHEST_OPEN_TICKS,
          dropSoundTick: CHEST_DROP_SOUND_TICK,
          dropSoundSource: 'fallback_keyframe',
        },
      };
      if (options.chestAnm2 && typeof options.chestAnm2 === 'object') {
        this.setChestAnm2(options.chestAnm2);
      }
      this._slots = [];
      for (let i = 0; i < this._capacity; i += 1) {
        this._slots.push(createEmptySlot(`comp_${i + 1}`));
      }
      this._nextSpawnSeq = 0;
      this._lastChestBumpSfxAt = -Infinity;
    }

    /**
     * 从已解析的 005.050_chest.anm2 / 005.060_locked chest.anm2 提取 Appear / Open 帧数与 DropSound 触发帧；
     * 若 .anm2 缺失或未声明 DropSound <Trigger>，显式回退到 Appear 砸地关键帧，严禁静默跳过 chest_drop。
     */
    setChestAnm2(anm2Map = null) {
      if (!anm2Map || typeof anm2Map !== 'object') return this._chestAnm2Timing;
      const resolveTiming = (anm2Data) => {
        let appearTicks = CHEST_APPEAR_TICKS;
        let openTicks = CHEST_OPEN_TICKS;
        let dropSoundTick = CHEST_DROP_SOUND_TICK;
        let dropSoundSource = 'fallback_keyframe';
        if (anm2Data && anm2Data.animations && typeof anm2Data.animations === 'object') {
          const appearAnim = anm2Data.animations.Appear || null;
          const openAnim = anm2Data.animations.Open || null;
          if (appearAnim && Number.isFinite(appearAnim.durationTicks) && appearAnim.durationTicks > 0) {
            appearTicks = Math.round(appearAnim.durationTicks);
          }
          if (openAnim && Number.isFinite(openAnim.durationTicks) && openAnim.durationTicks > 0) {
            openTicks = Math.round(openAnim.durationTicks);
          }
          if (appearAnim && Array.isArray(appearAnim.triggers) && appearAnim.triggers.length > 0) {
            const dropTrig = appearAnim.triggers.find(
              (t) =>
                t &&
                (String(t.eventName || '').toLowerCase() === 'dropsound' || Number(t.eventId) === 0) &&
                Number.isFinite(t.atFrame)
            );
            if (dropTrig) {
              dropSoundTick = clamp(Math.floor(dropTrig.atFrame), 0, Math.max(0, appearTicks - 1));
              dropSoundSource = 'anm2_trigger';
            }
          }
        }
        return { appearTicks, openTicks, dropSoundTick, dropSoundSource };
      };
      if (anm2Map.chest_normal) {
        this._chestAnm2Timing.chest_normal = resolveTiming(anm2Map.chest_normal);
      }
      if (anm2Map.chest_golden) {
        this._chestAnm2Timing.chest_golden = resolveTiming(anm2Map.chest_golden);
      }
      return this._chestAnm2Timing;
    }

    getChestTiming(kind) {
      return (this._chestAnm2Timing && this._chestAnm2Timing[kind]) || {
        appearTicks: CHEST_APPEAR_TICKS,
        openTicks: CHEST_OPEN_TICKS,
        dropSoundTick: CHEST_DROP_SOUND_TICK,
        dropSoundSource: 'fallback_keyframe',
      };
    }

    _rand01() {
      const r = Number(this._random());
      if (!Number.isFinite(r)) return 0.5;
      return Math.min(0.999999, Math.max(0, r));
    }

    _emitAudio(name, volumeScale = 1.0) {
      if (!name || !this._eventBus || typeof this._eventBus.emit !== 'function') return;
      this._eventBus.emit('audio:play', { name, volumeScale });
    }

    _emitChestBumpSfx(nowMs = Date.now()) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (ts - this._lastChestBumpSfxAt < CHEST_BUMP_SFX_COOLDOWN_MS) return false;
      this._lastChestBumpSfxAt = ts;
      this._emitAudio('chest_drop', CHEST_BUMP_SFX_VOLUME_SCALE);
      return true;
    }

    _isChestMovable(slot) {
      if (!slot || !slot.active || !isChestCompanionKind(slot.kind)) return false;
      if (slot.phase === 'opening' || slot.phase === 'opened') return false;
      if (slot.phase === 'idle') return true;
      if (slot.phase === 'appear') {
        const dropTick = Number.isFinite(slot.dropSoundTick) ? slot.dropSoundTick : CHEST_DROP_SOUND_TICK;
        return slot.startDelayMs <= 0 && slot.animTick >= dropTick;
      }
      return false;
    }

    _clampChestVelocity(slot) {
      const spd = Math.hypot(slot.vx, slot.vy);
      if (spd > CHEST_MAX_SPEED_PX_S && spd > 0) {
        const ratio = CHEST_MAX_SPEED_PX_S / spd;
        slot.vx *= ratio;
        slot.vy *= ratio;
      }
    }

    _resolveChestToChestCollisions(bounds, nowMs) {
      const movable = [];
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._isChestMovable(this._slots[i])) {
          movable.push(this._slots[i]);
        }
      }
      if (movable.length < 2) return 0;

      const minDist = CHEST_COLLISION_RADIUS_PX * 2;
      let collisions = 0;
      for (let i = 0; i < movable.length; i += 1) {
        const a = movable[i];
        for (let j = i + 1; j < movable.length; j += 1) {
          const b = movable[j];
          const acy = a.y - CHEST_HIT_CENTER_OFFSET_Y;
          const bcy = b.y - CHEST_HIT_CENTER_OFFSET_Y;
          const dx = b.x - a.x;
          const dy = bcy - acy;
          const dist = Math.hypot(dx, dy);
          if (dist >= minDist) continue;

          collisions += 1;
          let nx;
          let ny;
          if (dist > 0.001) {
            nx = dx / dist;
            ny = dy / dist;
          } else {
            const fallbackAng = ((i + 1) * 1.7 + j * 2.3) % (Math.PI * 2);
            nx = Math.cos(fallbackAng);
            ny = Math.sin(fallbackAng);
          }

          const overlap = (minDist - dist) * 0.5;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
          if (bounds) {
            a.x = clamp(a.x, bounds.left, bounds.right);
            a.y = clamp(a.y, bounds.top, bounds.bottom);
            b.x = clamp(b.x, bounds.left, bounds.right);
            b.y = clamp(b.y, bounds.top, bounds.bottom);
          }

          const relVn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (relVn < 0) {
            const impulse = (-(1 + CHEST_PAIR_RESTITUTION) * relVn) * 0.5;
            a.vx -= impulse * nx;
            a.vy -= impulse * ny;
            b.vx += impulse * nx;
            b.vy += impulse * ny;
            this._clampChestVelocity(a);
            this._clampChestVelocity(b);
            if (-relVn >= 45) {
              this._emitChestBumpSfx(nowMs);
            }
          }
        }
      }
      return collisions;
    }

    /**
     * 红笑脸炸弹爆炸对箱子施加按距离衰减的径向击飞冲量（绝不误触开箱）。
     */
    applyBlastImpulse(bx, by, blastRadius = 220, options = null) {
      if (!Number.isFinite(bx) || !Number.isFinite(by)) return 0;
      const opts = options && typeof options === 'object' ? options : {};
      const maxR = Math.max(80, Number.isFinite(blastRadius) && blastRadius > 0 ? blastRadius : 220);
      const strength = Number.isFinite(opts.strength) && opts.strength > 0 ? opts.strength : 680;
      const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
      let affected = 0;

      for (let i = 0; i < this._slots.length; i += 1) {
        const slot = this._slots[i];
        if (!this._isChestMovable(slot)) continue;
        const cx = slot.x;
        const cy = slot.y - CHEST_HIT_CENTER_OFFSET_Y;
        const dx = cx - bx;
        const dy = cy - by;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) continue;

        let nx;
        let ny;
        if (dist > 0.5) {
          nx = dx / dist;
          ny = dy / dist;
        } else {
          const ang = (i * 1.9 + 0.4) % (Math.PI * 2);
          nx = Math.cos(ang);
          ny = Math.sin(ang);
        }
        const falloff = Math.max(0.25, 1 - dist / maxR);
        const speedAdd = strength * falloff;
        slot.vx += nx * speedAdd;
        slot.vy += ny * speedAdd;
        this._clampChestVelocity(slot);
        affected += 1;
      }

      if (affected > 0) {
        this._emitChestBumpSfx(nowMs);
      }
      return affected;
    }

    /**
     * 糖梅大坐触地瞬间对近身箱子施加一圈震开冲量（绝不误触开箱）。
     */
    applySlamShockwave(sx, sy, shockRadius = 160, options = null) {
      const opts = options && typeof options === 'object' ? options : {};
      return this.applyBlastImpulse(sx, sy, shockRadius, {
        strength: Number.isFinite(opts.strength) && opts.strength > 0 ? opts.strength : 420,
        nowMs: opts.nowMs,
      });
    }

    /**
     * 糖梅运动撞击箱子（仅 bounce 强击飞 / spin 中推 / dragging 柔性推开；idle 严格不误推，绝不误触开箱）。
     */
    resolvePetChestCollisions(petSpec = null) {
      if (!petSpec || typeof petSpec !== 'object') return 0;
      const state = typeof petSpec.state === 'string' ? petSpec.state : '';
      if (state !== 'bounce' && state !== 'spin' && state !== 'dragging') return 0;
      if (!Number.isFinite(petSpec.x) || !Number.isFinite(petSpec.y)) return 0;

      const petVx = Number.isFinite(petSpec.vx) ? petSpec.vx : 0;
      const petVy = Number.isFinite(petSpec.vy) ? petSpec.vy : 0;
      const petSpeed = Math.hypot(petVx, petVy);
      const petRadius = Number.isFinite(petSpec.radius) && petSpec.radius > 0 ? petSpec.radius : 36;
      const nowMs = Number.isFinite(petSpec.nowMs) ? petSpec.nowMs : Date.now();
      const bounds =
        petSpec.workArea || petSpec.viewport ? resolveBounds(petSpec.workArea, petSpec.viewport) : null;

      let velTransfer;
      let minPushSpeed;
      let maxPushSpeed;
      let sepFactor;
      if (state === 'bounce') {
        velTransfer = 1.15;
        minPushSpeed = 360;
        maxPushSpeed = CHEST_MAX_SPEED_PX_S;
        sepFactor = 1.0;
      } else if (state === 'spin') {
        velTransfer = 0.8;
        minPushSpeed = 220;
        maxPushSpeed = 540;
        sepFactor = 0.9;
      } else {
        // dragging：柔性推开
        velTransfer = 0.42;
        minPushSpeed = 90;
        maxPushSpeed = 250;
        sepFactor = 0.78;
      }

      const minDist = petRadius + CHEST_COLLISION_RADIUS_PX;
      let hits = 0;

      for (let i = 0; i < this._slots.length; i += 1) {
        const slot = this._slots[i];
        if (!this._isChestMovable(slot)) continue;
        const cx = slot.x;
        const cy = slot.y - CHEST_HIT_CENTER_OFFSET_Y;
        const dx = cx - petSpec.x;
        const dy = cy - petSpec.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= minDist) continue;

        let nx;
        let ny;
        if (dist > 0.5) {
          nx = dx / dist;
          ny = dy / dist;
        } else if (petSpeed > 1) {
          nx = petVx / petSpeed;
          ny = petVy / petSpeed;
        } else {
          nx = 1;
          ny = 0;
        }

        const overlap = minDist - dist;
        slot.x += nx * overlap * sepFactor;
        slot.y += ny * overlap * sepFactor;
        if (bounds) {
          slot.x = clamp(slot.x, bounds.left, bounds.right);
          slot.y = clamp(slot.y, bounds.top, bounds.bottom);
        }

        const approach = Math.max(0, petVx * nx + petVy * ny);
        const rawPush = Math.max(minPushSpeed, approach * velTransfer + petSpeed * 0.22);
        const clampedPush = Math.min(maxPushSpeed, rawPush);
        slot.vx = slot.vx * 0.25 + nx * clampedPush;
        slot.vy = slot.vy * 0.25 + ny * clampedPush;
        this._clampChestVelocity(slot);
        hits += 1;
      }

      if (hits > 0) {
        this._emitChestBumpSfx(nowMs);
      }
      return hits;
    }

    getCapacity() {
      return this._capacity;
    }

    getSlots() {
      return this._slots;
    }

    getActiveSlots() {
      return this._slots.filter((s) => s.active);
    }

    getActiveCount() {
      let n = 0;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._slots[i].active) n += 1;
      }
      return n;
    }

    getActiveCountByKind(kind) {
      let n = 0;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._slots[i].active && this._slots[i].kind === kind) n += 1;
      }
      return n;
    }

    getActiveChestCount() {
      let n = 0;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._slots[i].active && isChestCompanionKind(this._slots[i].kind)) n += 1;
      }
      return n;
    }

    /**
     * 生成一个临时伴随物或箱子实体（全量携带 fromPill / fromCard / fromChest 来源标记）。
     */
    spawn(spec = {}) {
      const kind = typeof spec.kind === 'string' ? spec.kind : '';
      if (!isValidCompanionKind(kind)) return null;
      const meta = COMPANION_META[kind];

      const bypassKindCap = Boolean(spec.bypassKindCap || spec.fromCard === true);
      if (!bypassKindCap && Number.isFinite(meta.maxNaturalActive)) {
        if (this.getActiveCountByKind(kind) >= meta.maxNaturalActive) {
          return null;
        }
      }

      let slot = null;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (!this._slots[i].active) {
          slot = this._slots[i];
          break;
        }
      }
      if (!slot) return null;

      resetSlot(slot);
      this._nextSpawnSeq += 1;

      const bounds = resolveBounds(spec.workArea, spec.viewport);
      const originX = Number.isFinite(spec.originX) ? spec.originX : (bounds.left + bounds.right) / 2;
      const originY = Number.isFinite(spec.originY) ? spec.originY : (bounds.top + bounds.bottom) / 2;

      let targetX = Number.isFinite(spec.targetX) ? spec.targetX : originX;
      let targetY = Number.isFinite(spec.targetY) ? spec.targetY : originY;

      if (isChestCompanionKind(kind)) {
        const useSideClear =
          !spec.skipSideClearance &&
          v102Drops &&
          typeof v102Drops.computeSideClearLanding === 'function' &&
          (!Number.isFinite(spec.targetX) || spec.enforceSideClearance === true);
        if (useSideClear) {
          const landing = v102Drops.computeSideClearLanding({
            petX: Number.isFinite(spec.petX) ? spec.petX : originX,
            petY: Number.isFinite(spec.petY) ? spec.petY : originY,
            originX,
            originY,
            rawTargetX: Number.isFinite(spec.targetX) ? spec.targetX : undefined,
            rawTargetY: Number.isFinite(spec.targetY) ? spec.targetY : undefined,
            petHitRadius: spec.petHitRadius,
            petTempScale: spec.petTempScale,
            petClearHalfW: spec.petClearHalfW,
            dropRadius: CHEST_HIT_RADIUS_PX,
            margin: WORK_AREA_MARGIN_PX,
            extraScatterX: 44,
            ySpread: 64,
            fanIndex: spec.fanIndex,
            fanTotal: spec.fanTotal,
            preferredSide: spec.preferredSide,
            workArea: spec.workArea,
            viewport: spec.viewport,
            random: () => this._rand01(),
          });
          targetX = landing.x;
          targetY = landing.y;
        } else if (!Number.isFinite(spec.targetX) || !Number.isFinite(spec.targetY)) {
          const angle = Number.isFinite(spec.angle) ? spec.angle : this._rand01() * Math.PI * 2;
          const dist = Number.isFinite(spec.distance)
            ? spec.distance
            : CHEST_SCATTER_MIN_PX + this._rand01() * (CHEST_SCATTER_MAX_PX - CHEST_SCATTER_MIN_PX);
          targetX = clamp(originX + Math.cos(angle) * dist, bounds.left, bounds.right);
          targetY = clamp(originY + Math.sin(angle) * dist * 0.72 + 12, bounds.top, bounds.bottom);
        } else {
          targetX = clamp(targetX, bounds.left, bounds.right);
          targetY = clamp(targetY, bounds.top, bounds.bottom);
        }
      } else if (!Number.isFinite(spec.targetX) || !Number.isFinite(spec.targetY)) {
        if (kind === 'poop' || kind === 'bomb_to_key') {
          const ox = Number.isFinite(spec.offsetX) ? spec.offsetX : (this._rand01() - 0.5) * 44;
          const oy = Number.isFinite(spec.offsetY) ? spec.offsetY : 16 + this._rand01() * 14;
          targetX = clamp(originX + ox, bounds.left, bounds.right);
          targetY = clamp(originY + oy, bounds.top, bounds.bottom);
        } else {
          targetX = originX;
          targetY = originY;
        }
      } else {
        targetX = clamp(targetX, bounds.left, bounds.right);
        targetY = clamp(targetY, bounds.top, bounds.bottom);
      }

      const orbitAngle = Number.isFinite(spec.orbitAngle)
        ? spec.orbitAngle
        : this._rand01() * Math.PI * 2;
      const orbitRadius = Number.isFinite(spec.orbitRadius)
        ? spec.orbitRadius
        : meta.orbitRadiusPx || 54;
      const orbitSpeed = Number.isFinite(spec.orbitSpeed)
        ? spec.orbitSpeed
        : meta.orbitSpeedRadPerSec || 3.0;

      slot.active = true;
      slot.kind = kind;
      slot.labelZh = meta.labelZh;
      slot.interactive = Boolean(meta.interactive);
      slot.originX = originX;
      slot.originY = originY;
      slot.x = targetX;
      slot.y = targetY;
      slot.orbitAngle = orbitAngle;
      slot.orbitRadius = orbitRadius;
      slot.orbitSpeed = orbitSpeed;
      slot.scale = Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : meta.scale || 2;
      slot.alpha = 1;
      slot.blinkVisible = true;
      slot.ageMs = 0;
      slot.lifetimeMs =
        Number.isFinite(spec.durationMs) && spec.durationMs > 0
          ? spec.durationMs
          : meta.defaultDurationMs;
      slot.fadeOutMs = Number.isFinite(meta.fadeOutMs) ? meta.fadeOutMs : 600;
      slot.openedHoldMs = Number.isFinite(meta.openedHoldMs) ? meta.openedHoldMs : CHEST_OPENED_HOLD_MS;
      slot.source = typeof spec.source === 'string' && spec.source ? spec.source : 'action';
      slot.fromPill = Boolean(spec.fromPill);
      slot.fromCard = Boolean(spec.fromCard);
      slot.fromChest = Boolean(spec.fromChest);
      slot.tintBlue = Boolean(meta.tintBlue);
      slot.tintDark = Boolean(meta.tintDark);
      slot.pendingOpenSfx = '';
      slot.pendingOpenSfxDelayMs = 0;
      slot.spawnedAt = Number.isFinite(spec.timestamp) ? spec.timestamp : Date.now();
      slot.hitRadius = CHEST_HIT_RADIUS_PX;

      if (isChestCompanionKind(kind)) {
        const timing = this.getChestTiming(kind);
        slot.phase = 'appear';
        slot.animName = 'Appear';
        slot.animTick = 0;
        slot.appearTicks = timing.appearTicks;
        slot.openTicks = timing.openTicks;
        slot.dropSoundTick = timing.dropSoundTick;
        slot.startDelayMs = Number.isFinite(spec.startDelayMs) && spec.startDelayMs > 0 ? spec.startDelayMs : 0;
        slot.behavior = 'static';
      } else if (kind === 'poop') {
        slot.phase = 'appear';
        slot.animName = 'Appear';
        slot.animTick = 0;
        slot.behavior = 'static';
      } else if (kind === 'bomb_to_key') {
        slot.phase = 'morphing';
        slot.animName = 'Pulse';
        slot.animTick = 0;
        slot.behavior = 'static';
      } else if (kind === 'blue_spider') {
        slot.phase = 'idle';
        slot.animName = 'Walk';
        slot.animTick = 0;
        slot.behavior = 'follow_cursor';
        const seq = Number.isFinite(this._spiderSpawnSeq) ? this._spiderSpawnSeq : 0;
        this._spiderSpawnSeq = seq + 1;
        const spreadAngle = Number.isFinite(spec.orbitAngle)
          ? spec.orbitAngle
          : seq * 2.399963229728653 + this._rand01() * 0.35;
        const followRadius = 24 + (seq % 4) * 9 + this._rand01() * 6;
        slot.followOffsetX = Math.cos(spreadAngle) * followRadius;
        slot.followOffsetY = Math.sin(spreadAngle) * followRadius * 0.72;
        slot.followSpeedPxPerSec =
          Number.isFinite(spec.speed) && spec.speed > 0 ? spec.speed : meta.speedPxPerSec || 155;
        slot.scurryPhase = (seq * 1.37) % (Math.PI * 2);
        slot.vx = 0;
        slot.vy = 0;
        if (!Number.isFinite(spec.targetX) || !Number.isFinite(spec.targetY)) {
          slot.x = originX + Math.cos(spreadAngle) * 18;
          slot.y = originY + Math.sin(spreadAngle) * 12;
          if (bounds) {
            slot.x = clamp(slot.x, bounds.left, bounds.right);
            slot.y = clamp(slot.y, bounds.top, bounds.bottom);
          }
        }
      } else {
        // fly_orbital / attack_fly（2.5D 椭圆轨道：ry = rx * 0.50，sin < 0 为后层缩小 ~0.90×，sin >= 0 为前层放大 ~1.08×）
        slot.phase = 'idle';
        slot.animName = 'Idle';
        slot.animTick = 0;
        slot.behavior = 'orbit';
        const initOrbitScale =
          Number.isFinite(spec.orbitScale) && spec.orbitScale > 0 ? spec.orbitScale : 1;
        const rx = orbitRadius * initOrbitScale;
        const ry = rx * FLY_ORBIT_ELLIPSE_Y_RATIO;
        const sinA = Math.sin(orbitAngle);
        slot.effectiveOrbitRx = rx;
        slot.effectiveOrbitRy = ry;
        slot.depthLayer = sinA < 0 ? 'back' : 'front';
        slot.depthScale = sinA < 0 ? 1 + 0.1 * sinA : 1 + 0.08 * sinA;
        slot.x = originX + Math.cos(orbitAngle) * rx;
        slot.y = originY + sinA * ry;
      }

      return slot;
    }

    /**
     * 便捷方法：在糖梅左右两侧呈错开扇形生成 N 个箱子（供 VIII - 正义？ 生成 2-4 个金箱子等调用，绝不落进糖梅正后方）。
     */
    spawnChestRing(kind, count, options = {}) {
      if (!isChestCompanionKind(kind)) return [];
      const n = Math.max(1, Math.min(6, Math.floor(Number(count) || 1)));
      const staggerMs =
        Number.isFinite(options.staggerMs) && options.staggerMs >= 0
          ? options.staggerMs
          : CHEST_RING_STAGGER_MS;
      const spawned = [];
      for (let i = 0; i < n; i += 1) {
        const slot = this.spawn(
          Object.assign({}, options, {
            kind,
            fanIndex: i,
            fanTotal: n,
            startDelayMs: i * staggerMs,
            bypassKindCap: true,
          })
        );
        if (slot) spawned.push(slot);
      }
      return spawned;
    }

    /**
     * 推进全部伴随物与箱子的物理、动画与到期 100% 回收。
     * @param {number} dtMs
     * @param {number} [nowMs]
     * @param {{ x?: number, y?: number, cursorPos?: { x: number, y: number, inside?: boolean } }} [petPos]
     * @param {object} [workArea]
     * @param {object} [viewport]
     * @param {{ x: number, y: number, inside?: boolean } | null} [cursorPos]
     */
    update(dtMs, nowMs = Date.now(), petPos = null, workArea = null, viewport = null, cursorPos = null) {
      const safeDt = clamp(Number.isFinite(dtMs) ? dtMs : 0, 0, MAX_STEP_DT_MS);
      if (safeDt <= 0) return;
      const dtSec = safeDt / 1000;
      const tickDelta = (safeDt * ANM2_FPS) / 1000;
      const bounds = workArea || viewport ? resolveBounds(workArea, viewport) : null;
      const rawCursor = cursorPos || (petPos && petPos.cursorPos ? petPos.cursorPos : null);
      const hasValidCursor = Boolean(
        rawCursor &&
        rawCursor.inside !== false &&
        Number.isFinite(rawCursor.x) &&
        Number.isFinite(rawCursor.y)
      );
      const petOrbitScale =
        petPos && Number.isFinite(petPos.orbitScale) && petPos.orbitScale > 0
          ? petPos.orbitScale
          : petPos && Number.isFinite(petPos.scale) && petPos.scale > 0
            ? (petPos.scale / 2) *
              (Number.isFinite(petPos.tempScaleMultiplier) && petPos.tempScaleMultiplier > 0
                ? petPos.tempScaleMultiplier
                : 1)
            : 1;

      for (let i = 0; i < this._slots.length; i += 1) {
        const slot = this._slots[i];
        if (!slot.active) continue;
        const meta = COMPANION_META[slot.kind];
        if (!meta) {
          resetSlot(slot);
          continue;
        }

        // P2-3: 金箱子等待 spendBasementKey IPC 往返期间暂停 ageMs 累加，避免在 25s 边缘白扣钥匙
        if (!slot.openingLock) {
          slot.ageMs += safeDt;
        }

        // 抖动反馈衰减（金箱子钥匙不足抖动）
        if (slot.shakeRemainingMs > 0) {
          slot.shakeRemainingMs = Math.max(0, slot.shakeRemainingMs - safeDt);
          if (slot.shakeRemainingMs > 0) {
            const progress = 1 - slot.shakeRemainingMs / CHEST_SHAKE_DURATION_MS;
            const decay = 1 - progress;
            slot.shakeOffsetX = Math.sin(progress * Math.PI * 6) * CHEST_SHAKE_AMPLITUDE_PX * decay;
          } else {
            slot.shakeOffsetX = 0;
          }
        }

        // 0. 延迟开箱音效推进（金箱子先播 unlock，延迟 70ms 再播 chest_open，避免同帧发糊）
        if (slot.pendingOpenSfx) {
          slot.pendingOpenSfxDelayMs = Math.max(0, slot.pendingOpenSfxDelayMs - safeDt);
          if (slot.pendingOpenSfxDelayMs <= 0) {
            const delayedSfx = slot.pendingOpenSfx;
            slot.pendingOpenSfx = '';
            slot.pendingOpenSfxDelayMs = 0;
            this._emitAudio(delayedSfx, 1.0);
          }
        }

        // 1. 箱子实体状态机 + 物理滑行/指数阻尼/四边弹性反弹（opening/opened 立即冻结速度，绝不误触开箱）
        if (isChestCompanionKind(slot.kind)) {
          if (slot.phase === 'appear') {
            if (slot.startDelayMs > 0) {
              slot.startDelayMs = Math.max(0, slot.startDelayMs - safeDt);
              slot.blinkVisible = false;
              continue;
            }
            slot.blinkVisible = true;
            slot.animTick += tickDelta;
            const dropTick = Number.isFinite(slot.dropSoundTick) ? slot.dropSoundTick : meta.dropSoundTick;
            const appearTicks = Number.isFinite(slot.appearTicks) && slot.appearTicks > 0 ? slot.appearTicks : meta.appearTicks;
            if (!slot.dropSoundPlayed && slot.animTick >= dropTick) {
              slot.dropSoundPlayed = true;
              this._emitAudio(meta.dropSfx, 1.0);
            }
            if (slot.animTick >= appearTicks) {
              if (!slot.dropSoundPlayed) {
                slot.dropSoundPlayed = true;
                this._emitAudio(meta.dropSfx, 1.0);
              }
              slot.phase = 'idle';
              slot.animName = 'Idle';
              slot.animTick = 0;
            }
          } else if (slot.phase === 'idle') {
            slot.animTick = (slot.animTick + tickDelta) % 2;
            const remaining = slot.lifetimeMs - slot.ageMs;
            if (!slot.openingLock && remaining <= 0) {
              resetSlot(slot);
              continue;
            }
            if (remaining <= CHEST_BLINK_LAST_MS) {
              const step = Math.floor(remaining / CHEST_BLINK_INTERVAL_MS);
              slot.blinkVisible = step % 2 === 0;
              slot.alpha = clamp(remaining / CHEST_BLINK_LAST_MS, 0.2, 1);
            } else {
              slot.blinkVisible = true;
              slot.alpha = 1;
            }
          } else if (slot.phase === 'opening') {
            slot.vx = 0;
            slot.vy = 0;
            slot.animTick += tickDelta;
            slot.blinkVisible = true;
            slot.alpha = 1;
            const openTicks = Number.isFinite(slot.openTicks) && slot.openTicks > 0 ? slot.openTicks : meta.openTicks;
            if (slot.animTick >= openTicks) {
              slot.phase = 'opened';
              slot.animName = 'Opened';
              slot.animTick = 0;
              slot.openedAgeMs = 0;
            }
          } else if (slot.phase === 'opened') {
            slot.vx = 0;
            slot.vy = 0;
            slot.openedAgeMs += safeDt;
            slot.animTick = (slot.animTick + tickDelta) % 2;
            const remain = slot.openedHoldMs - slot.openedAgeMs;
            if (remain <= 0) {
              resetSlot(slot);
              continue;
            }
            slot.alpha = clamp(remain / Math.min(500, slot.openedHoldMs), 0, 1);
          }

          if (this._isChestMovable(slot)) {
            const spd = Math.hypot(slot.vx, slot.vy);
            if (spd > 0.01) {
              slot.x += slot.vx * dtSec;
              slot.y += slot.vy * dtSec;
              const damp = Math.exp(-CHEST_FRICTION_RATE * dtSec);
              slot.vx *= damp;
              slot.vy *= damp;
              if (bounds) {
                let hitWall = false;
                if (slot.x < bounds.left) {
                  slot.x = bounds.left;
                  slot.vx = Math.abs(slot.vx) * CHEST_WALL_RESTITUTION;
                  hitWall = true;
                } else if (slot.x > bounds.right) {
                  slot.x = bounds.right;
                  slot.vx = -Math.abs(slot.vx) * CHEST_WALL_RESTITUTION;
                  hitWall = true;
                }
                if (slot.y < bounds.top) {
                  slot.y = bounds.top;
                  slot.vy = Math.abs(slot.vy) * CHEST_WALL_RESTITUTION;
                  hitWall = true;
                } else if (slot.y > bounds.bottom) {
                  slot.y = bounds.bottom;
                  slot.vy = -Math.abs(slot.vy) * CHEST_WALL_RESTITUTION;
                  hitWall = true;
                }
                if (hitWall && spd >= 35) {
                  this._emitChestBumpSfx(nowMs);
                }
              }
              if (Math.hypot(slot.vx, slot.vy) < CHEST_STOP_SPEED_PX_S) {
                slot.vx = 0;
                slot.vy = 0;
              }
            }
          }
          continue;
        }

        // 2. 炸弹变钥匙（虚晃后化烟回调生成 1 把地面钥匙，随后 100% 回收）
        if (slot.kind === 'bomb_to_key') {
          slot.animTick += tickDelta;
          if (slot.ageMs >= slot.lifetimeMs) {
            if (!slot.morphTriggered) {
              slot.morphTriggered = true;
              const morphPayload = {
                id: slot.id,
                x: slot.x,
                y: slot.y,
                source: slot.source,
                fromPill: slot.fromPill,
                fromCard: slot.fromCard,
                fromChest: slot.fromChest,
                timestamp: nowMs,
              };
              if (this._onMorphToKey) {
                this._onMorphToKey(morphPayload);
              }
              if (this._eventBus && typeof this._eventBus.emit === 'function') {
                this._eventBus.emit('companion:bomb_to_key', morphPayload);
              }
            }
            resetSlot(slot);
          }
          continue;
        }

        // 3. 棕色便便（Appear 20f -> State5 静置 -> 末段淡出 100% 回收）
        if (slot.kind === 'poop') {
          if (slot.phase === 'appear') {
            slot.animTick += tickDelta;
            if (slot.animTick >= (meta.appearTicks || 20)) {
              slot.phase = 'idle';
              slot.animName = 'State5';
              slot.animTick = 0;
            }
          } else {
            slot.animTick = (slot.animTick + tickDelta) % 5;
          }
          const remain = slot.lifetimeMs - slot.ageMs;
          if (remain <= 0) {
            resetSlot(slot);
            continue;
          }
          slot.alpha = remain <= slot.fadeOutMs ? clamp(remain / slot.fadeOutMs, 0, 1) : 1;
          continue;
        }

        // 4. 环绕苍蝇 / 友好蓝苍蝇 / 友好蓝蜘蛛
        const centerX = petPos && Number.isFinite(petPos.x) ? petPos.x : slot.originX;
        const centerY = petPos && Number.isFinite(petPos.y) ? petPos.y : slot.originY;

        if (slot.kind === 'fly_orbital' || slot.kind === 'attack_fly') {
          slot.animTick = (slot.animTick + tickDelta) % 2;
          slot.orbitAngle += slot.orbitSpeed * dtSec;
          const rx = slot.orbitRadius * petOrbitScale;
          const ry = rx * FLY_ORBIT_ELLIPSE_Y_RATIO;
          const sinA = Math.sin(slot.orbitAngle);
          const cosA = Math.cos(slot.orbitAngle);
          const bob = slot.kind === 'attack_fly' ? Math.sin(slot.ageMs * 0.012) * 8 : -6;
          slot.effectiveOrbitRx = rx;
          slot.effectiveOrbitRy = ry;
          slot.depthLayer = sinA < 0 ? 'back' : 'front';
          slot.depthScale = sinA < 0 ? 1 + 0.1 * sinA : 1 + 0.08 * sinA;
          slot.x = centerX + rx * cosA;
          slot.y = centerY + ry * sinA + bob;
        } else if (slot.kind === 'blue_spider') {
          // 取消绕糖梅公转：主动朝鼠标光标小步追随并在光标附近错开散落待命；无有效鼠标坐标时安全回退到糖梅附近
          const anchorX = hasValidCursor ? rawCursor.x : centerX;
          const anchorY = hasValidCursor ? rawCursor.y : centerY;
          let targetX = anchorX + (Number.isFinite(slot.followOffsetX) ? slot.followOffsetX : 0);
          let targetY = anchorY + (Number.isFinite(slot.followOffsetY) ? slot.followOffsetY : 0);
          if (bounds) {
            targetX = clamp(targetX, bounds.left, bounds.right);
            targetY = clamp(targetY, bounds.top, bounds.bottom);
          }
          const dx = targetX - slot.x;
          const dy = targetY - slot.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 4) {
            slot.animTick = (slot.animTick + tickDelta * 1.15) % 5;
            const pulse = 0.74 + 0.44 * Math.abs(Math.sin(slot.ageMs * 0.015 + slot.scurryPhase));
            const baseSpeed = Number.isFinite(slot.followSpeedPxPerSec) && slot.followSpeedPxPerSec > 0
              ? slot.followSpeedPxPerSec
              : 155;
            const speed = Math.min(baseSpeed * 1.7, Math.max(76, dist * 2.5)) * pulse;
            const step = Math.min(dist, speed * dtSec);
            const ux = dx / dist;
            const uy = dy / dist;
            const lateralWobble =
              dist > 14 ? Math.sin(slot.ageMs * 0.022 + slot.scurryPhase) * 12 * dtSec : 0;
            const nextX = slot.x + ux * step - uy * lateralWobble;
            const nextY = slot.y + uy * step + ux * lateralWobble;
            slot.vx = dtSec > 0 ? (nextX - slot.x) / dtSec : 0;
            slot.vy = dtSec > 0 ? (nextY - slot.y) / dtSec : 0;
            slot.x = nextX;
            slot.y = nextY;
          } else {
            slot.animTick = (slot.animTick + tickDelta * 0.22) % 5;
            slot.vx = 0;
            slot.vy = 0;
          }
          if (bounds) {
            slot.x = clamp(slot.x, bounds.left, bounds.right);
            slot.y = clamp(slot.y, bounds.top, bounds.bottom);
          }
        }

        const remain = slot.lifetimeMs - slot.ageMs;
        if (remain <= 0) {
          resetSlot(slot);
          continue;
        }
        slot.alpha = remain <= slot.fadeOutMs ? clamp(remain / slot.fadeOutMs, 0, 1) : 1;
      }

      // 轻量箱-箱弹性分离，防止多箱子滑行叠成一团
      this._resolveChestToChestCollisions(bounds, nowMs);
    }

    _isChestClickable(slot) {
      if (!slot || !slot.active || !slot.interactive || !isChestCompanionKind(slot.kind)) return false;
      if (slot.openingLock) return false;
      if (slot.phase === 'idle') return true;
      if (slot.phase === 'appear' && slot.startDelayMs <= 0 && slot.animTick >= CHEST_CLICKABLE_APPEAR_TICK) {
        return true;
      }
      return false;
    }

    hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      for (let i = this._slots.length - 1; i >= 0; i -= 1) {
        const slot = this._slots[i];
        if (!this._isChestClickable(slot)) continue;
        const cx = slot.x;
        const cy = slot.y - CHEST_HIT_CENTER_OFFSET_Y;
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= slot.hitRadius * slot.hitRadius) {
          return slot;
        }
      }
      return null;
    }

    getHitTargets() {
      const targets = [];
      for (let i = 0; i < this._slots.length; i += 1) {
        const slot = this._slots[i];
        if (!this._isChestClickable(slot)) continue;
        // 严格输出 hitRadius（与 PassThroughController.evaluate 字段契约完全咬合）
        targets.push({
          id: slot.id,
          kind: 'chest',
          chestKind: slot.kind,
          x: slot.x,
          y: slot.y - CHEST_HIT_CENTER_OFFSET_Y,
          hitRadius: slot.hitRadius,
          radius: slot.hitRadius,
        });
      }
      return targets;
    }

    updateHover(mouse) {
      const hasMouse = Boolean(
        mouse && mouse.inside !== false && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)
      );
      const hit = hasMouse ? this.hitTest(mouse.x, mouse.y) : null;
      for (let i = 0; i < this._slots.length; i += 1) {
        const slot = this._slots[i];
        if (!slot.active || !slot.interactive) {
          slot.hovered = false;
          slot.hoverScale = 1;
          slot.hoverOffsetY = 0;
          continue;
        }
        const isHovered = Boolean(hit && hit.id === slot.id);
        slot.hovered = isHovered;
        slot.hoverScale = isHovered ? 1.06 : 1;
        slot.hoverOffsetY = isHovered ? -2 : 0;
      }
      return hit;
    }

    triggerLockedShake(slot) {
      if (!slot || !slot.active) return;
      const meta = COMPANION_META[slot.kind];
      slot.shakeRemainingMs = CHEST_SHAKE_DURATION_MS;
      slot.shakeOffsetX = CHEST_SHAKE_AMPLITUDE_PX;
      this._emitAudio((meta && meta.lockedSfx) || 'beep', 0.85);
      const lockedPayload = {
        id: slot.id,
        kind: slot.kind,
        x: slot.x,
        y: slot.y,
        reason: 'insufficient_keys',
      };
      if (this._onChestLocked) {
        this._onChestLocked(lockedPayload);
      }
      if (this._eventBus && typeof this._eventBus.emit === 'function') {
        this._eventBus.emit('chest:locked', lockedPayload);
      }
    }

    /**
     * 完成一次箱子开启（内部状态切入 opening、播音效、结算 calcChestLoot 并通知消费方）。
     */
    _finalizeChestOpen(slot, options = {}) {
      const meta = COMPANION_META[slot.kind];
      const hasMomsKey = Boolean(options.hasMomsKey);
      slot.openingLock = false;
      slot.phase = 'opening';
      slot.vx = 0;
      slot.vy = 0;
      slot.animName = 'Open';
      slot.animTick = 0;
      slot.hovered = false;
      slot.hoverScale = 1;
      slot.hoverOffsetY = 0;
      slot.blinkVisible = true;
      slot.alpha = 1;

      if (meta.requiresKey && meta.unlockSfx) {
        this._emitAudio(meta.unlockSfx, 1.0);
        slot.pendingOpenSfx = meta.openSfx || '';
        slot.pendingOpenSfxDelayMs = GOLDEN_CHEST_OPEN_SFX_DELAY_MS;
      } else {
        slot.pendingOpenSfx = '';
        slot.pendingOpenSfxDelayMs = 0;
        this._emitAudio(meta.openSfx, 1.0);
      }

      const loot = this._calcChestLoot
        ? this._calcChestLoot(slot.kind, { hasMomsKey, random: this._random })
        : {
            chestKind: slot.kind,
            requiresKey: Boolean(meta.requiresKey),
            keyCost: meta.keyCost || 0,
            hasMomsKey,
            baseCount: 1,
            bonusCount: 0,
            totalCount: 1,
            lootMultiplier: 1,
            drops: [{ category: 'coin', kind: 'penny', fromChest: true }],
          };

      const result = {
        ok: true,
        id: slot.id,
        kind: slot.kind,
        chestKind: slot.kind,
        x: slot.x,
        y: slot.y,
        keySpent: meta.requiresKey ? 1 : 0,
        hasMomsKey,
        loot,
        fromChest: true,
        sourceFromCard: slot.fromCard,
        sourceFromPill: slot.fromPill,
      };

      if (this._onChestOpen) {
        this._onChestOpen(result);
      }
      if (this._eventBus && typeof this._eventBus.emit === 'function') {
        this._eventBus.emit('chest:open', result);
      }
      return result;
    }

    /**
     * 点击坐标尝试开启箱子（支持同步检查 consumeKey() 或异步 Promise 返回）。
     *   - 普通箱子：直接开启，不扣钥匙；
     *   - 金箱子：必须消耗 1 把地下室钥匙，不足时触发抖动提示且不开启。
     * @param {number} x
     * @param {number} y
     * @param {{
     *   availableKeys?: number,
     *   consumeKey?: () => boolean | { ok?: boolean } | Promise<boolean | { ok?: boolean }>,
     *   hasMomsKey?: boolean,
     * }} [options]
     */
    interactChestAt(x, y, options = {}) {
      const slot = this.hitTest(x, y);
      if (!slot) return null;
      const meta = COMPANION_META[slot.kind];
      if (!meta || !isChestCompanionKind(slot.kind)) return null;

      // 普通箱子：直接开启
      if (!meta.requiresKey) {
        return this._finalizeChestOpen(slot, options);
      }

      // 金箱子：若调用方直接传入同步 consumeKey 或 availableKeys
      if (typeof options.consumeKey === 'function') {
        slot.openingLock = true;
        const consumed = options.consumeKey();
        if (consumed && typeof consumed.then === 'function') {
          return consumed
            .then((res) => {
              slot.openingLock = false;
              const ok = res === true || Boolean(res && res.ok);
              if (!slot.active) return { ok: false, reason: 'expired', kind: slot.kind };
              if (!ok) {
                this.triggerLockedShake(slot);
                return {
                  ok: false,
                  reason: (res && res.reason) || 'insufficient_keys',
                  id: slot.id,
                  kind: slot.kind,
                  x: slot.x,
                  y: slot.y,
                  keys: res && Number.isFinite(res.keys) ? res.keys : undefined,
                };
              }
              const opened = this._finalizeChestOpen(slot, options);
              if (res && typeof res === 'object' && 'keys' in res) {
                opened.remainingKeys = res.keys;
              }
              return opened;
            })
            .catch(() => {
              slot.openingLock = false;
              if (slot.active) this.triggerLockedShake(slot);
              return { ok: false, reason: 'insufficient_keys', id: slot.id, kind: slot.kind, x: slot.x, y: slot.y };
            });
        }
        slot.openingLock = false;
        const ok = consumed === true || Boolean(consumed && consumed.ok);
        if (!ok) {
          this.triggerLockedShake(slot);
          return { ok: false, reason: 'insufficient_keys', id: slot.id, kind: slot.kind, x: slot.x, y: slot.y };
        }
        return this._finalizeChestOpen(slot, options);
      }

      const availableKeys = Number.isFinite(options.availableKeys) ? Math.floor(options.availableKeys) : 0;
      if (availableKeys < (meta.keyCost || 1)) {
        this.triggerLockedShake(slot);
        return { ok: false, reason: 'insufficient_keys', id: slot.id, kind: slot.kind, x: slot.x, y: slot.y };
      }
      return this._finalizeChestOpen(slot, options);
    }

    clearFromPill() {
      let cleared = 0;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._slots[i].active && this._slots[i].fromPill) {
          resetSlot(this._slots[i]);
          cleared += 1;
        }
      }
      return cleared;
    }

    clearTransientNonInteractive() {
      let cleared = 0;
      for (let i = 0; i < this._slots.length; i += 1) {
        if (this._slots[i].active && !this._slots[i].interactive) {
          resetSlot(this._slots[i]);
          cleared += 1;
        }
      }
      return cleared;
    }

    clear() {
      for (let i = 0; i < this._slots.length; i += 1) {
        resetSlot(this._slots[i]);
      }
    }
  }

  return {
    CompanionPool,
    COMPANION_KINDS,
    COMPANION_META,
    COMPANION_POOL_DEFAULTS,
    isValidCompanionKind,
    isChestCompanionKind,
  };
});
