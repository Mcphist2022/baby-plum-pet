/**
 * 糖梅宝宝桌宠 · 可复用桌面特殊掉落物池（红心 / 魂心 / 地下室钥匙）（v1.0.2 Batch 5A 原版 .anm2 精修）
 *
 * 单一职责：
 *   - 预分配固定特殊掉落物池（同屏上限 <= 6，绝不越界），驱动 3 种原版地面拾取物的 30 FPS .anm2 生命周期：
 *       · heart_red：红心（005.011_heart.anm2 + pickup_001_heart.png [0,0,32,32]）
 *       · heart_soul：魂心（005.013_heart (soul).anm2 + pickup_001_heart.png [0,32,32,32]）
 *       · key：地下室钥匙（005.031_key.anm2 + pickup_003_key.png [0,0,16,32] + Effect 层）
 *   - 选好糖梅周围合理落点后，原地直接回放原版 .anm2 `Appear`（30 FPS，33 帧 ≈ 1.1s，Loop=false）：
 *       · 严格在跨越 `DropSound` 触发帧 `AtFrame=25`（≈ 0.833s）瞬间播掉落音（heart_drop / key_drop），严禁 @0 抢跑；
 *       · `Appear` 播完无缝切入 `Idle` 循环（红心/魂心 15 帧心跳脉动，钥匙 42 帧 body + Effect 扫光）；
 *       · 点击命中 0ms 瞬间播拾取音（heart_red_pickup / heart_soul_pickup / key_pickup，绝不播放 unlock）并切入 `Collect`（12 帧）；
 *   - 复用 25s 超时机制（末 3s 闪烁淡出并回收），接入 getHitTargets / updateHover / hitTest 实现动态鼠标穿透；
 *   - 强制透传来源标记（fromCard / fromPill），确保点击喂食或拾取钥匙绝不二次触发自然掉落套娃。
 *
 * 禁止：
 *   - 禁止操作 Canvas / DOM / Electron / fs；禁止直接修改持久化存档。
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
    root.BabyPlum = root.BabyPlum || {};
    const api = factory(root.BabyPlum.v102Drops || null);
    root.BabyPlum.SpecialDropPool = api.SpecialDropPool;
    root.BabyPlum.SPECIAL_DROP_KINDS = api.SPECIAL_DROP_KINDS;
    root.BabyPlum.SPECIAL_DROP_META = api.SPECIAL_DROP_META;
    root.BabyPlum.SPECIAL_DROP_POOL_DEFAULTS = api.SPECIAL_DROP_POOL_DEFAULTS;
    root.BabyPlum.isValidSpecialDropKind = api.isValidSpecialDropKind;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (v102Drops) {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const ANM2_FPS = 30;
  const MAX_SPECIAL_DROPS = 6;
  const DROP_LIFETIME_MS = 25000;
  const DROP_BLINK_LAST_MS = 3000;
  const DROP_BLINK_INTERVAL_MS = 120;
  const APPEAR_TICKS = 33;
  const DROP_SOUND_TICK = 25;
  const CLICKABLE_APPEAR_TICK = 7;
  const HEART_IDLE_TICKS = 15;
  const KEY_IDLE_TICKS = 42;
  const COLLECT_TICKS = 12;
  const DROP_SCALE = 2;
  const DROP_HIT_RADIUS_PX = 30;
  const DROP_HIT_CENTER_OFFSET_Y = 12;
  const DROP_WORK_AREA_MARGIN_PX = 56;
  const DROP_SCATTER_MIN_PX = 56;
  const DROP_SCATTER_MAX_PX = 108;
  const DROP_SFX_VOLUME_SCALE = 1.0;

  const SPECIAL_DROP_KINDS = Object.freeze(['heart_red', 'heart_soul', 'key']);

  const SPECIAL_DROP_META = Object.freeze({
    heart_red: Object.freeze({
      kind: 'heart_red',
      labelZh: '红心软糖',
      action: 'feed',
      supplyId: 'heart_candy',
      anm2Key: 'heart_red',
      spriteSheet: 'pickupHeart',
      crop: Object.freeze({ x: 0, y: 0, w: 32, h: 32 }),
      appearTicks: APPEAR_TICKS,
      idleTicks: HEART_IDLE_TICKS,
      collectTicks: COLLECT_TICKS,
      dropSoundTick: DROP_SOUND_TICK,
      fallbackColor: '#dc2626',
      hoverColor: '#fb7185',
      dropSfx: 'heart_drop',
      pickupSfx: 'heart_red_pickup',
      particlePreset: 'hearts',
    }),
    heart_soul: Object.freeze({
      kind: 'heart_soul',
      labelZh: '魂心冰饮',
      action: 'feed',
      supplyId: 'soul_soda',
      anm2Key: 'heart_soul',
      spriteSheet: 'pickupHeart',
      crop: Object.freeze({ x: 0, y: 32, w: 32, h: 32 }),
      appearTicks: APPEAR_TICKS,
      idleTicks: HEART_IDLE_TICKS,
      collectTicks: COLLECT_TICKS,
      dropSoundTick: DROP_SOUND_TICK,
      fallbackColor: '#38bdf8',
      hoverColor: '#7dd3fc',
      dropSfx: 'heart_drop',
      pickupSfx: 'heart_soul_pickup',
      particlePreset: 'stars',
    }),
    key: Object.freeze({
      kind: 'key',
      labelZh: '地下室钥匙',
      action: 'grant_key',
      supplyId: null,
      anm2Key: 'key',
      spriteSheet: 'pickupKey',
      crop: Object.freeze({ x: 0, y: 0, w: 16, h: 32 }),
      appearTicks: APPEAR_TICKS,
      idleTicks: KEY_IDLE_TICKS,
      collectTicks: COLLECT_TICKS,
      dropSoundTick: DROP_SOUND_TICK,
      fallbackColor: '#cbd5e1',
      hoverColor: '#fde047',
      dropSfx: 'key_drop',
      pickupSfx: 'key_pickup',
      particlePreset: 'stars',
    }),
  });

  const SPECIAL_DROP_POOL_DEFAULTS = Object.freeze({
    fps: ANM2_FPS,
    maxDrops: MAX_SPECIAL_DROPS,
    lifetimeMs: DROP_LIFETIME_MS,
    blinkLastMs: DROP_BLINK_LAST_MS,
    blinkIntervalMs: DROP_BLINK_INTERVAL_MS,
    appearTicks: APPEAR_TICKS,
    dropSoundTick: DROP_SOUND_TICK,
    clickableAppearTick: CLICKABLE_APPEAR_TICK,
    heartIdleTicks: HEART_IDLE_TICKS,
    keyIdleTicks: KEY_IDLE_TICKS,
    collectTicks: COLLECT_TICKS,
    hitRadiusPx: DROP_HIT_RADIUS_PX,
    hitCenterOffsetY: DROP_HIT_CENTER_OFFSET_Y,
    scale: DROP_SCALE,
    workAreaMarginPx: DROP_WORK_AREA_MARGIN_PX,
  });

  function isValidSpecialDropKind(kind) {
    return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(SPECIAL_DROP_META, kind);
  }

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
      x: Math.round(Math.min(maxX, Math.max(minX, x))),
      y: Math.round(Math.min(maxY, Math.max(minY, y))),
    };
  }

  function createDropSlot() {
    return {
      active: false,
      seq: 0,
      kind: 'heart_red',
      labelZh: '',
      action: 'feed',
      supplyId: null,
      anm2Key: 'heart_red',
      spriteSheet: 'pickupHeart',
      crop: null,
      fallbackColor: '#dc2626',
      hoverColor: '#fb7185',
      dropSfx: 'heart_drop',
      pickupSfx: 'heart_red_pickup',
      particlePreset: 'hearts',
      source: '',
      fromCard: true,
      fromPill: false,
      fromChest: false,
      phase: 'appear', // 'appear' | 'idle' | 'collect'
      animName: 'Appear', // 'Appear' | 'Idle' | 'Collect'
      animTick: 0,
      appearTicks: APPEAR_TICKS,
      idleTicks: HEART_IDLE_TICKS,
      collectTicks: COLLECT_TICKS,
      dropSoundTick: DROP_SOUND_TICK,
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      hitRadius: DROP_HIT_RADIUS_PX,
      scale: DROP_SCALE,
      dropSoundPlayed: false,
      landedAgeMs: 0,
      lifetimeMs: DROP_LIFETIME_MS,
      blinkLastMs: DROP_BLINK_LAST_MS,
      alpha: 1,
      blinkHidden: false,
      collected: false,
      hovered: false,
    };
  }

  function resetDropSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.kind = 'heart_red';
    slot.labelZh = '';
    slot.action = 'feed';
    slot.supplyId = null;
    slot.anm2Key = 'heart_red';
    slot.spriteSheet = 'pickupHeart';
    slot.crop = null;
    slot.fallbackColor = '#dc2626';
    slot.hoverColor = '#fb7185';
    slot.dropSfx = 'heart_drop';
    slot.pickupSfx = 'heart_red_pickup';
    slot.particlePreset = 'hearts';
    slot.source = '';
    slot.fromCard = true;
    slot.fromPill = false;
    slot.fromChest = false;
    slot.phase = 'appear';
    slot.animName = 'Appear';
    slot.animTick = 0;
    slot.appearTicks = APPEAR_TICKS;
    slot.idleTicks = HEART_IDLE_TICKS;
    slot.collectTicks = COLLECT_TICKS;
    slot.dropSoundTick = DROP_SOUND_TICK;
    slot.targetX = 0;
    slot.targetY = 0;
    slot.x = 0;
    slot.y = 0;
    slot.hitRadius = DROP_HIT_RADIUS_PX;
    slot.scale = DROP_SCALE;
    slot.dropSoundPlayed = false;
    slot.landedAgeMs = 0;
    slot.lifetimeMs = DROP_LIFETIME_MS;
    slot.blinkLastMs = DROP_BLINK_LAST_MS;
    slot.alpha = 1;
    slot.blinkHidden = false;
    slot.collected = false;
    slot.hovered = false;
  }

  class SpecialDropPool {
    constructor(options = {}) {
      this._eventBus = options.eventBus || null;
      this._randomFn = typeof options.randomFn === 'function' ? options.randomFn : Math.random;
      this._now = typeof options.now === 'function' ? options.now : defaultNow;
      this._maxDrops =
        typeof options.maxDrops === 'number' && Number.isFinite(options.maxDrops) && options.maxDrops >= 1
          ? Math.min(12, Math.floor(options.maxDrops))
          : MAX_SPECIAL_DROPS;
      this._lifetimeMs =
        typeof options.lifetimeMs === 'number' && Number.isFinite(options.lifetimeMs) && options.lifetimeMs >= 4000
          ? Math.floor(options.lifetimeMs)
          : DROP_LIFETIME_MS;
      this._blinkLastMs =
        typeof options.blinkLastMs === 'number' && Number.isFinite(options.blinkLastMs) && options.blinkLastMs >= 500
          ? Math.min(this._lifetimeMs, Math.floor(options.blinkLastMs))
          : DROP_BLINK_LAST_MS;

      this._seq = 0;
      this._activeCount = 0;
      this._drops = [];
      for (let i = 0; i < this._maxDrops; i += 1) {
        this._drops.push(createDropSlot());
      }
    }

    _rand01() {
      const raw = Number(this._randomFn());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    _syncActiveCount() {
      let count = 0;
      for (let i = 0; i < this._maxDrops; i += 1) {
        if (this._drops[i].active && !this._drops[i].collected && this._drops[i].phase !== 'collect') {
          count += 1;
        }
      }
      this._activeCount = count;
      return count;
    }

    getMaxDrops() {
      return this._maxDrops;
    }

    getActiveDropCount() {
      return this._syncActiveCount();
    }

    getDropSlots() {
      return this._drops;
    }

    /**
     * 在糖梅周围选好合理落点后，原地生成 1 个桌面原版拾取物（heart_red / heart_soul / key），
     * 从 Appear 动画第 0 帧开始播放（严禁在 0ms 抢跑播掉落音，必在跨越 AtFrame=25 时触发）。
     */
    spawnDrop(spec) {
      if (!spec || typeof spec !== 'object') return null;
      if (!isValidSpecialDropKind(spec.kind)) return null;
      if (!Number.isFinite(spec.originX) || !Number.isFinite(spec.originY)) return null;
      if (this._syncActiveCount() >= this._maxDrops) return null;

      let targetSlot = null;
      for (let i = 0; i < this._maxDrops; i += 1) {
        if (!this._drops[i].active) {
          targetSlot = this._drops[i];
          break;
        }
      }
      if (!targetSlot) return null;

      const meta = SPECIAL_DROP_META[spec.kind];
      let clampedTarget;
      const useSideClear =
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
          dropRadius: DROP_HIT_RADIUS_PX,
          margin: DROP_WORK_AREA_MARGIN_PX,
          extraScatterX: DROP_SCATTER_MAX_PX - DROP_SCATTER_MIN_PX,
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
        const dist = DROP_SCATTER_MIN_PX + this._rand01() * (DROP_SCATTER_MAX_PX - DROP_SCATTER_MIN_PX);
        const rawTargetX = Number.isFinite(spec.targetX) ? spec.targetX : spec.originX + Math.cos(angle) * dist;
        const rawTargetY = Number.isFinite(spec.targetY) ? spec.targetY : spec.originY + Math.sin(angle) * dist * 0.72;
        clampedTarget = clampToWorkArea(rawTargetX, rawTargetY, spec.workArea, spec.viewport, DROP_WORK_AREA_MARGIN_PX);
      }

      const hasExplicitPill = spec.fromPill === true;
      const hasExplicitCard = spec.fromCard === true;
      const hasExplicitChest = spec.fromChest === true;
      const fromPill = hasExplicitPill;
      const fromChest = hasExplicitChest;
      const fromCard = hasExplicitCard || (!hasExplicitPill && !hasExplicitChest && spec.fromCard !== false);

      resetDropSlot(targetSlot);
      this._seq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._seq;
      targetSlot.kind = meta.kind;
      targetSlot.labelZh = meta.labelZh;
      targetSlot.action = meta.action;
      targetSlot.supplyId = meta.supplyId;
      targetSlot.anm2Key = meta.anm2Key;
      targetSlot.spriteSheet = meta.spriteSheet;
      targetSlot.crop = Object.assign({}, meta.crop);
      targetSlot.fallbackColor = meta.fallbackColor;
      targetSlot.hoverColor = meta.hoverColor;
      targetSlot.dropSfx = meta.dropSfx;
      targetSlot.pickupSfx = meta.pickupSfx;
      targetSlot.particlePreset = meta.particlePreset;
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.fromCard = fromCard;
      targetSlot.fromPill = fromPill;
      targetSlot.fromChest = fromChest;
      targetSlot.phase = 'appear';
      targetSlot.animName = 'Appear';
      targetSlot.animTick = 0;
      targetSlot.appearTicks = meta.appearTicks;
      targetSlot.idleTicks = meta.idleTicks;
      targetSlot.collectTicks = meta.collectTicks;
      targetSlot.dropSoundTick = meta.dropSoundTick;
      // 选定落点后原地直接回放原版 .anm2 Appear 垂直下落弹跳动画（彻底弃用斜抛物线）
      targetSlot.targetX = clampedTarget.x;
      targetSlot.targetY = clampedTarget.y;
      targetSlot.x = clampedTarget.x;
      targetSlot.y = clampedTarget.y;
      targetSlot.hitRadius = DROP_HIT_RADIUS_PX;
      targetSlot.scale = DROP_SCALE;
      targetSlot.dropSoundPlayed = false;
      targetSlot.landedAgeMs = 0;
      targetSlot.lifetimeMs = this._lifetimeMs;
      targetSlot.blinkLastMs = this._blinkLastMs;
      targetSlot.alpha = 1;
      targetSlot.blinkHidden = false;
      targetSlot.collected = false;
      targetSlot.hovered = false;

      this._syncActiveCount();

      if (this._eventBus) {
        this._eventBus.emit('special_drop:spawn', {
          kind: targetSlot.kind,
          labelZh: targetSlot.labelZh,
          action: targetSlot.action,
          supplyId: targetSlot.supplyId,
          x: targetSlot.targetX,
          y: targetSlot.targetY,
          source: targetSlot.source,
          fromCard: targetSlot.fromCard,
          fromPill: targetSlot.fromPill,
          fromChest: targetSlot.fromChest,
          timestamp: Number.isFinite(spec.timestamp) ? spec.timestamp : this._now(),
        });
      }

      return targetSlot;
    }

    _isSlotCollectible(slot) {
      if (!slot || !slot.active || slot.collected) return false;
      if (slot.phase === 'collect') return false;
      if (slot.phase === 'appear' && slot.animTick < CLICKABLE_APPEAR_TICK) return false;
      return true;
    }

    getHitTargets() {
      const targets = [];
      for (let i = 0; i < this._maxDrops; i += 1) {
        const slot = this._drops[i];
        if (!this._isSlotCollectible(slot)) continue;
        targets.push({
          x: slot.x,
          y: slot.y - DROP_HIT_CENTER_OFFSET_Y,
          hitRadius: slot.hitRadius,
          kind: 'special_drop',
          dropKind: slot.kind,
          seq: slot.seq,
        });
      }
      return targets;
    }

    updateHover(mouse) {
      const hasMouse = Boolean(mouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y));
      for (let i = 0; i < this._maxDrops; i += 1) {
        const slot = this._drops[i];
        if (!this._isSlotCollectible(slot) || !hasMouse) {
          slot.hovered = false;
          continue;
        }
        slot.hovered = Math.hypot(mouse.x - slot.x, mouse.y - (slot.y - DROP_HIT_CENTER_OFFSET_Y)) <= slot.hitRadius;
      }
    }

    hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      let best = null;
      let bestDist = Infinity;
      for (let i = 0; i < this._maxDrops; i += 1) {
        const slot = this._drops[i];
        if (!this._isSlotCollectible(slot)) continue;
        const dist = Math.hypot(x - slot.x, y - (slot.y - DROP_HIT_CENTER_OFFSET_Y));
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
     * 左键点击拾取指定坐标处的特殊掉落物：
     *   - 0ms 瞬间立刻播放对应拾取音（heart_red_pickup / heart_soul_pickup / key_pickup）；
     *   - 转为原版 .anm2 Collect 态并立刻从命中目标集清除。
     */
    collectDropAt(x, y, timestamp = this._now()) {
      const slot = this.hitTest(x, y);
      if (!slot) return null;
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      slot.collected = true;
      slot.hovered = false;
      slot.phase = 'collect';
      slot.animName = 'Collect';
      slot.animTick = 0;
      slot.alpha = 1;
      slot.blinkHidden = false;
      this._syncActiveCount();

      if (this._eventBus && slot.pickupSfx) {
        this._eventBus.emit('audio:play', {
          name: slot.pickupSfx,
          volumeScale: 1.0,
          timestamp: ts,
        });
      }

      const outcome = {
        seq: slot.seq,
        kind: slot.kind,
        labelZh: slot.labelZh,
        action: slot.action,
        supplyId: slot.supplyId,
        pickupSfx: slot.pickupSfx,
        pickupSfxEmitted: Boolean(this._eventBus && slot.pickupSfx),
        particlePreset: slot.particlePreset,
        x: slot.x,
        y: slot.y,
        source: slot.source,
        fromCard: slot.fromCard,
        fromPill: slot.fromPill,
        fromChest: slot.fromChest,
        fromSpecialDrop: true,
        timestamp: ts,
      };

      if (this._eventBus) {
        this._eventBus.emit('special_drop:collect', outcome);
      }
      return outcome;
    }

    update(dtMs, now = this._now()) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const tickDelta = (safeDtMs * ANM2_FPS) / 1000;

      for (let i = 0; i < this._maxDrops; i += 1) {
        const slot = this._drops[i];
        if (!slot.active) continue;

        if (slot.phase === 'appear') {
          const prevTick = slot.animTick;
          slot.animTick += tickDelta;
          const dropTick = Number.isFinite(slot.dropSoundTick) ? slot.dropSoundTick : DROP_SOUND_TICK;

          // 严格帧对齐：仅在跨越 DropSound AtFrame=25（≈ 0.833s）瞬间播掉落音，严禁 @0 抢跑
          if (!slot.dropSoundPlayed && prevTick < dropTick && slot.animTick >= dropTick) {
            slot.dropSoundPlayed = true;
            if (this._eventBus && slot.dropSfx) {
              this._eventBus.emit('audio:play', {
                name: slot.dropSfx,
                volumeScale: DROP_SFX_VOLUME_SCALE,
                timestamp: now,
              });
            }
          }

          const appearTicks = Number.isFinite(slot.appearTicks) && slot.appearTicks > 0 ? slot.appearTicks : APPEAR_TICKS;
          if (slot.animTick >= appearTicks) {
            const overflowTicks = slot.animTick - appearTicks;
            const idleTicks = Number.isFinite(slot.idleTicks) && slot.idleTicks > 0 ? slot.idleTicks : HEART_IDLE_TICKS;
            slot.phase = 'idle';
            slot.animName = 'Idle';
            slot.animTick = overflowTicks % idleTicks;
            slot.landedAgeMs = 0;
          }
          continue;
        }

        if (slot.phase === 'idle') {
          const idleTicks = Number.isFinite(slot.idleTicks) && slot.idleTicks > 0 ? slot.idleTicks : HEART_IDLE_TICKS;
          slot.animTick = (slot.animTick + tickDelta) % idleTicks;
          slot.landedAgeMs += safeDtMs;
          const remaining = slot.lifetimeMs - slot.landedAgeMs;
          if (remaining <= 0) {
            resetDropSlot(slot);
            continue;
          }
          if (remaining <= slot.blinkLastMs) {
            const frac = Math.max(0, remaining / Math.max(1, slot.blinkLastMs));
            slot.alpha = Math.max(0.15, frac);
            slot.blinkHidden = Math.floor(remaining / DROP_BLINK_INTERVAL_MS) % 2 === 1;
          } else {
            slot.alpha = 1;
            slot.blinkHidden = false;
          }
          continue;
        }

        if (slot.phase === 'collect') {
          slot.animTick += tickDelta;
          const collectTicks = Number.isFinite(slot.collectTicks) && slot.collectTicks > 0 ? slot.collectTicks : COLLECT_TICKS;
          if (slot.animTick >= collectTicks) {
            resetDropSlot(slot);
          }
        }
      }

      this._syncActiveCount();
    }

    clearFromPill() {
      let cleared = 0;
      for (let i = 0; i < this._maxDrops; i += 1) {
        if (this._drops[i].active && this._drops[i].fromPill) {
          resetDropSlot(this._drops[i]);
          cleared += 1;
        }
      }
      this._syncActiveCount();
      return cleared;
    }

    clear() {
      for (let i = 0; i < this._maxDrops; i += 1) {
        resetDropSlot(this._drops[i]);
      }
      this._activeCount = 0;
    }
  }

  return {
    SpecialDropPool,
    SPECIAL_DROP_KINDS,
    SPECIAL_DROP_META,
    SPECIAL_DROP_POOL_DEFAULTS,
    isValidSpecialDropKind,
  };
});
