/**
 * 糖梅宝宝桌宠 · 桌面药丸实体池、抛物线落地弹跳、金药丸连吃与羊皮纸单行横幅引擎（v1.0.2 Batch 4B）
 *
 * 单一职责：
 *   - 预分配固定药丸池（同屏上限 <= 3，绝不越界），覆盖全部 15 种外形：
 *       · 1..13 常规药丸（pickup_007_pill.png 对应 pickup_crop）
 *       · #14 金药丸（自带金色呼吸高光；点击吞服走 evaluateGoldPillSwallow 80% 留场 / 硬上限 10 次，留场原地小跳并刷新 25s 超时）
 *       · #15 大药丸（Horse Pill，视觉放大 1.35× 突出辨识度）
 *   - 掉落抛物线落地弹跳 + 触地播放 pill_drop（plop.wav），复用 25s 超时机制（末 3s 闪烁淡出回收），严防幽灵残留或卡鼠标穿透；
 *   - 点击吞服调用 pill_effects.js 结算常规 / 金 / 大药丸效果（全链路携带 fromPill: true），管理单行羊皮纸横幅（[HUD 图标] [官中药丸效果名] + 首次纯红「新！」）及非交互粒子池。
 *
 * 禁止：
 *   - 禁止操作 Canvas / DOM / Electron / fs；禁止直接修改持久化存档。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    const pillEffectsMod = require('../core/pill_effects.js');
    let v102Drops = null;
    try {
      v102Drops = require('../core/v102_drops.js');
    } catch (_err) {
      v102Drops = null;
    }
    module.exports = factory(pillEffectsMod, v102Drops);
  } else {
    root.BabyPlum = root.BabyPlum || {};
    const api = factory(root.BabyPlum.pillEffects || null, root.BabyPlum.v102Drops || null);
    root.BabyPlum.PillPool = api.PillPool;
    root.BabyPlum.PILL_POOL_DEFAULTS = api.PILL_POOL_DEFAULTS;
    root.BabyPlum.resolvePillAppearanceMeta = api.resolvePillAppearanceMeta;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (pillEffectsDep, v102Drops) {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const MAX_PILLS = 3;
  const PILL_LIFETIME_MS = 25000;
  const PILL_BLINK_LAST_MS = 3000;
  const PILL_BLINK_INTERVAL_MS = 120;
  const PILL_APPEAR_DURATION_MS = 560;
  const PILL_DROP_SOUND_MS = 360;
  const PILL_CLICKABLE_APPEAR_MS = 140;
  const PILL_HOP_DURATION_MS = 320;
  const PILL_COLLECT_DURATION_MS = 240;
  const PILL_BASE_SCALE = 2;
  const HORSE_PILL_VISUAL_SCALE = 1.35;
  const PILL_HIT_RADIUS_PX = 32;
  const HORSE_PILL_HIT_RADIUS_PX = 42;
  const PILL_HIT_CENTER_OFFSET_Y = 10;
  const PILL_WORK_AREA_MARGIN_PX = 56;
  const PILL_SCATTER_MIN_PX = 54;
  const PILL_SCATTER_MAX_PX = 108;
  const PILL_BANNER_DURATION_MS = 3200;
  const PILL_DROP_SFX_VOLUME_SCALE = 0.85;
  const MAX_PILL_PARTICLES = 36;
  const GOLD_PILL_COLOR_ID = 14;
  const HORSE_PILL_COLOR_ID = 15;

  const PILL_POOL_DEFAULTS = Object.freeze({
    maxPills: MAX_PILLS,
    lifetimeMs: PILL_LIFETIME_MS,
    blinkLastMs: PILL_BLINK_LAST_MS,
    hitRadiusPx: PILL_HIT_RADIUS_PX,
    horseHitRadiusPx: HORSE_PILL_HIT_RADIUS_PX,
    hitCenterOffsetY: PILL_HIT_CENTER_OFFSET_Y,
    scale: PILL_BASE_SCALE,
    horseVisualScale: HORSE_PILL_VISUAL_SCALE,
    workAreaMarginPx: PILL_WORK_AREA_MARGIN_PX,
    bannerDurationMs: PILL_BANNER_DURATION_MS,
  });

  const PARTICLE_PALETTES = Object.freeze({
    stars: Object.freeze(['#fef08a', '#facc15', '#ffffff']),
    star_shower: Object.freeze(['#fef08a', '#fde047', '#93c5fd', '#ffffff']),
    confetti: Object.freeze(['#f43f5e', '#facc15', '#38bdf8', '#4ade80', '#c084fc']),
    hearts: Object.freeze(['#ef4444', '#fb7185', '#fda4af']),
    shadow_burst: Object.freeze(['#7f1d1d', '#581c87', '#3b0764', '#1f2937']),
    scatter: Object.freeze(['#e2e8f0', '#cbd5e1', '#facc15', '#c084fc']),
    vomit_rainbow: Object.freeze(['#4ade80', '#a3e635', '#facc15', '#38bdf8', '#f472b6']),
    green_gas: Object.freeze(['#4ade80', '#86efac', '#22c55e', '#bef264']),
    dark_lightning: Object.freeze(['#ef4444', '#dc2626', '#fef08a', '#7c2d12']),
  });

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function cloneCrop(crop) {
    if (!crop || typeof crop !== 'object') return null;
    const x = Number(crop.x);
    const y = Number(crop.y);
    const w = Number(crop.w);
    const h = Number(crop.h);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return null;
    }
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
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

  /**
   * 解析指定 colorId（1..15）在 pocket_catalog 中的完整外形元数据。
   */
  function resolvePillAppearanceMeta(colorId, catalog = null, pillColorOverride = null) {
    const cid = Number.isSafeInteger(Number(colorId)) ? Math.min(15, Math.max(1, Number(colorId))) : 1;
    let found = null;
    if (pillColorOverride && typeof pillColorOverride === 'object') {
      found = pillColorOverride;
    } else if (catalog && typeof catalog === 'object') {
      if (catalog.pillColorById && typeof catalog.pillColorById.get === 'function') {
        found = catalog.pillColorById.get(cid) || null;
      } else if (Array.isArray(catalog.pill_colors)) {
        found = catalog.pill_colors.find((p) => p && Number(p.color_id) === cid) || null;
      }
    }

    const isGold = cid === GOLD_PILL_COLOR_ID || Boolean(found && found.is_gold);
    const isHorse = cid === HORSE_PILL_COLOR_ID || Boolean(found && found.is_horse);
    const fallbackName = isGold ? '金药丸' : isHorse ? '大药丸' : `药丸 #${cid}`;

    return {
      colorId: cid,
      key: found && typeof found.key === 'string' && found.key ? found.key : isGold ? 'gold-gold' : isHorse ? 'horse-pill' : `pill_${cid}`,
      nameZh: found && typeof found.name_zh === 'string' && found.name_zh ? found.name_zh : fallbackName,
      isGold,
      isHorse,
      visualScale: isHorse ? HORSE_PILL_VISUAL_SCALE : 1.0,
      pickupCrop: cloneCrop(found && found.pickup_crop),
      hudCrop: cloneCrop(found && found.hud_crop),
    };
  }

  function createPillSlot() {
    return {
      active: false,
      seq: 0,
      colorId: 1,
      key: '',
      nameZh: '',
      isGold: false,
      isHorse: false,
      visualScale: 1.0,
      effectId: null,
      pickupCrop: null,
      hudCrop: null,
      source: '',
      fromChest: false,
      fromPill: false,
      excludeEffectIds: null,
      phase: 'appear', // 'appear' | 'idle' | 'hop' | 'collect'
      startX: 0,
      startY: 0,
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      zOffset: 0,
      squashX: 1,
      squashY: 1,
      hitRadius: PILL_HIT_RADIUS_PX,
      scale: PILL_BASE_SCALE,
      phaseElapsedMs: 0,
      dropSoundPlayed: false,
      landedAgeMs: 0,
      lifetimeMs: PILL_LIFETIME_MS,
      blinkLastMs: PILL_BLINK_LAST_MS,
      alpha: 1,
      blinkHidden: false,
      collected: false,
      hovered: false,
      goldUses: 0,
      goldGlowPhase: 0,
    };
  }

  function resetPillSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.colorId = 1;
    slot.key = '';
    slot.nameZh = '';
    slot.isGold = false;
    slot.isHorse = false;
    slot.visualScale = 1.0;
    slot.effectId = null;
    slot.pickupCrop = null;
    slot.hudCrop = null;
    slot.source = '';
    slot.fromChest = false;
    slot.fromPill = false;
    slot.excludeEffectIds = null;
    slot.phase = 'appear';
    slot.startX = 0;
    slot.startY = 0;
    slot.targetX = 0;
    slot.targetY = 0;
    slot.x = 0;
    slot.y = 0;
    slot.zOffset = 0;
    slot.squashX = 1;
    slot.squashY = 1;
    slot.hitRadius = PILL_HIT_RADIUS_PX;
    slot.scale = PILL_BASE_SCALE;
    slot.phaseElapsedMs = 0;
    slot.dropSoundPlayed = false;
    slot.landedAgeMs = 0;
    slot.lifetimeMs = PILL_LIFETIME_MS;
    slot.blinkLastMs = PILL_BLINK_LAST_MS;
    slot.alpha = 1;
    slot.blinkHidden = false;
    slot.collected = false;
    slot.hovered = false;
    slot.goldUses = 0;
    slot.goldGlowPhase = 0;
  }

  function createParticleSlot() {
    return {
      active: false,
      seq: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      gravity: 0,
      size: 4,
      color: '#facc15',
      shape: 'star',
      ageMs: 0,
      durationMs: 900,
      alpha: 0,
    };
  }

  class PillPool {
    constructor(options = {}) {
      this._eventBus = options.eventBus && typeof options.eventBus.emit === 'function' ? options.eventBus : null;
      this._pillEffects = options.pillEffects || pillEffectsDep || null;
      this._now = typeof options.now === 'function' ? options.now : defaultNow;
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._maxPills =
        typeof options.maxPills === 'number' && Number.isFinite(options.maxPills) && options.maxPills >= 1
          ? Math.floor(options.maxPills)
          : MAX_PILLS;
      this._lifetimeMs =
        typeof options.lifetimeMs === 'number' && Number.isFinite(options.lifetimeMs) && options.lifetimeMs > 0
          ? options.lifetimeMs
          : PILL_LIFETIME_MS;

      this._pills = new Array(this._maxPills);
      for (let i = 0; i < this._maxPills; i += 1) {
        this._pills[i] = createPillSlot();
      }

      this._particles = new Array(MAX_PILL_PARTICLES);
      for (let i = 0; i < MAX_PILL_PARTICLES; i += 1) {
        this._particles[i] = createParticleSlot();
      }

      this._activePillCount = 0;
      this._activeParticleCount = 0;
      this._seq = 0;

      this._banner = {
        active: false,
        colorId: 1,
        effectId: 0,
        nameZh: '',
        progressLabel: '',
        polarity: 'neutral',
        isGold: false,
        isHorse: false,
        hudCrop: null,
        pickupCrop: null,
        isNew: false,
        elapsedMs: 0,
        durationMs: PILL_BANNER_DURATION_MS,
        alpha: 0,
      };
    }

    _rand01() {
      const raw = Number(this._random());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    _syncActivePillCount() {
      let count = 0;
      for (let i = 0; i < this._maxPills; i += 1) {
        if (this._pills[i].active && !this._pills[i].collected && this._pills[i].phase !== 'collect') {
          count += 1;
        }
      }
      this._activePillCount = count;
      return count;
    }

    getMaxPills() {
      return this._maxPills;
    }

    getActivePillCount() {
      return this._syncActivePillCount();
    }

    getPillSlots() {
      return this._pills;
    }

    getParticleSlots() {
      return this._particles;
    }

    getActiveParticleCount() {
      return this._activeParticleCount;
    }

    getBannerState() {
      return this._banner.active ? Object.assign({}, this._banner) : null;
    }

    hideBanner() {
      this._banner.active = false;
      this._banner.alpha = 0;
    }

    /**
     * 在宠物附近掉落 1 颗药丸（支持 1..13 常规、#14 金药丸、#15 大药丸；同屏上限 <= 3；68 核心缺素材静默跳过）。
     */
    spawnPill(spec) {
      if (!spec || typeof spec !== 'object') return null;
      if (spec.assetsAvailable === false) return null;
      if (!Number.isFinite(spec.originX) || !Number.isFinite(spec.originY)) return null;
      if (this._syncActivePillCount() >= this._maxPills) return null;

      let targetSlot = null;
      for (let i = 0; i < this._maxPills; i += 1) {
        if (!this._pills[i].active) {
          targetSlot = this._pills[i];
          break;
        }
      }
      if (!targetSlot) return null;

      let chosenColorId = null;
      if (Number.isSafeInteger(Number(spec.colorId)) && Number(spec.colorId) >= 1 && Number(spec.colorId) <= 15) {
        chosenColorId = Number(spec.colorId);
      } else if (
        spec.pillColor &&
        typeof spec.pillColor === 'object' &&
        Number.isSafeInteger(Number(spec.pillColor.color_id))
      ) {
        chosenColorId = Number(spec.pillColor.color_id);
      } else if (this._pillEffects && typeof this._pillEffects.drawPillAppearance === 'function') {
        const drawn = this._pillEffects.drawPillAppearance(() => this._rand01());
        chosenColorId = drawn ? drawn.colorId : 1;
      } else {
        chosenColorId = 1 + Math.floor(this._rand01() * 13);
      }

      const meta = resolvePillAppearanceMeta(chosenColorId, spec.catalog || null, spec.pillColor || null);

      const pillDropRadius = meta.isHorse ? HORSE_PILL_HIT_RADIUS_PX : PILL_HIT_RADIUS_PX;
      const clampedStart = clampToWorkArea(spec.originX, spec.originY, spec.workArea, spec.viewport, PILL_WORK_AREA_MARGIN_PX);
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
          dropRadius: pillDropRadius,
          margin: PILL_WORK_AREA_MARGIN_PX,
          extraScatterX: PILL_SCATTER_MAX_PX - PILL_SCATTER_MIN_PX,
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
        const dist = PILL_SCATTER_MIN_PX + this._rand01() * (PILL_SCATTER_MAX_PX - PILL_SCATTER_MIN_PX);
        const rawTargetX = Number.isFinite(spec.targetX) ? spec.targetX : spec.originX + Math.cos(angle) * dist;
        const rawTargetY = Number.isFinite(spec.targetY) ? spec.targetY : spec.originY + Math.sin(angle) * dist * 0.72;
        clampedTarget = clampToWorkArea(rawTargetX, rawTargetY, spec.workArea, spec.viewport, PILL_WORK_AREA_MARGIN_PX);
      }

      let fixedEffectId = null;
      const excludeEffectIds =
        Array.isArray(spec.excludeEffectIds) && spec.excludeEffectIds.length > 0
          ? spec.excludeEffectIds.map((v) => Number(v)).filter((v) => Number.isSafeInteger(v) && v >= 0 && v <= 49)
          : null;
      if (
        spec.effectId !== null &&
        spec.effectId !== undefined &&
        Number.isSafeInteger(Number(spec.effectId)) &&
        Number(spec.effectId) >= 0 &&
        Number(spec.effectId) <= 49
      ) {
        fixedEffectId = Number(spec.effectId);
      } else if (
        excludeEffectIds &&
        excludeEffectIds.length > 0 &&
        !meta.isGold &&
        this._pillEffects &&
        typeof this._pillEffects.drawPillEffectId === 'function'
      ) {
        fixedEffectId = this._pillEffects.drawPillEffectId(() => this._rand01(), excludeEffectIds);
      }

      resetPillSlot(targetSlot);
      this._seq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._seq;
      targetSlot.colorId = meta.colorId;
      targetSlot.key = meta.key;
      targetSlot.nameZh = meta.nameZh;
      targetSlot.isGold = meta.isGold;
      targetSlot.isHorse = meta.isHorse;
      targetSlot.visualScale = meta.visualScale;
      targetSlot.effectId = fixedEffectId;
      targetSlot.pickupCrop = meta.pickupCrop;
      targetSlot.hudCrop = meta.hudCrop;
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.fromChest = Boolean(spec.fromChest);
      targetSlot.fromPill = Boolean(spec.fromPill);
      targetSlot.excludeEffectIds = excludeEffectIds;
      targetSlot.phase = 'appear';
      targetSlot.startX = clampedStart.x;
      targetSlot.startY = clampedStart.y;
      targetSlot.targetX = clampedTarget.x;
      targetSlot.targetY = clampedTarget.y;
      targetSlot.x = clampedStart.x;
      targetSlot.y = clampedStart.y;
      targetSlot.zOffset = 0;
      targetSlot.squashX = 1;
      targetSlot.squashY = 1;
      targetSlot.hitRadius = meta.isHorse ? HORSE_PILL_HIT_RADIUS_PX : PILL_HIT_RADIUS_PX;
      targetSlot.scale = PILL_BASE_SCALE;
      targetSlot.phaseElapsedMs = 0;
      targetSlot.dropSoundPlayed = false;
      targetSlot.landedAgeMs = 0;
      targetSlot.lifetimeMs = this._lifetimeMs;
      targetSlot.blinkLastMs = PILL_BLINK_LAST_MS;
      targetSlot.alpha = 1;
      targetSlot.blinkHidden = false;
      targetSlot.collected = false;
      targetSlot.hovered = false;
      targetSlot.goldUses = 0;
      targetSlot.goldGlowPhase = 0;

      this._syncActivePillCount();

      if (this._eventBus) {
        this._eventBus.emit('pill:spawn', {
          colorId: targetSlot.colorId,
          isGold: targetSlot.isGold,
          isHorse: targetSlot.isHorse,
          visualScale: targetSlot.visualScale,
          x: targetSlot.targetX,
          y: targetSlot.targetY,
          source: targetSlot.source,
          fromChest: targetSlot.fromChest,
          fromPill: targetSlot.fromPill,
          timestamp: Number.isFinite(spec.timestamp) ? spec.timestamp : this._now(),
        });
      }

      return targetSlot;
    }

    _isSlotSwallowable(slot) {
      if (!slot || !slot.active || slot.collected) return false;
      if (slot.phase === 'collect') return false;
      if (slot.phase === 'appear' && slot.phaseElapsedMs < PILL_CLICKABLE_APPEAR_MS) return false;
      return true;
    }

    getHitTargets() {
      const targets = [];
      for (let i = 0; i < this._maxPills; i += 1) {
        const slot = this._pills[i];
        if (!this._isSlotSwallowable(slot)) continue;
        targets.push({
          x: slot.x,
          y: slot.y - PILL_HIT_CENTER_OFFSET_Y - slot.zOffset * 0.5,
          hitRadius: slot.hitRadius,
          kind: 'pill',
          seq: slot.seq,
        });
      }
      return targets;
    }

    updateHover(mouse) {
      const hasMouse = Boolean(mouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y));
      for (let i = 0; i < this._maxPills; i += 1) {
        const slot = this._pills[i];
        if (!this._isSlotSwallowable(slot) || !hasMouse) {
          slot.hovered = false;
          continue;
        }
        slot.hovered =
          Math.hypot(mouse.x - slot.x, mouse.y - (slot.y - PILL_HIT_CENTER_OFFSET_Y - slot.zOffset * 0.5)) <=
          slot.hitRadius;
      }
    }

    hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      let best = null;
      let bestDist = Infinity;
      for (let i = 0; i < this._maxPills; i += 1) {
        const slot = this._pills[i];
        if (!this._isSlotSwallowable(slot)) continue;
        const dist = Math.hypot(x - slot.x, y - (slot.y - PILL_HIT_CENTER_OFFSET_Y - slot.zOffset * 0.5));
        if (dist <= slot.hitRadius) {
          if (!best || dist < bestDist || (Math.abs(dist - bestDist) < 1e-3 && slot.seq > best.seq)) {
            best = slot;
            bestDist = dist;
          }
        }
      }
      return best;
    }

    showBanner(info) {
      if (!info || typeof info !== 'object') return;
      this._banner.active = true;
      this._banner.colorId = Number(info.colorId) || 1;
      this._banner.effectId = Number.isSafeInteger(Number(info.effectId)) ? Number(info.effectId) : 0;
      this._banner.nameZh = typeof info.nameZh === 'string' ? info.nameZh : '';
      let progressLabel = '';
      if (typeof info.progressLabel === 'string' && info.progressLabel.trim().length > 0) {
        progressLabel = info.progressLabel.trim();
      } else if (
        Number.isSafeInteger(Number(info.stepNumber)) &&
        Number.isSafeInteger(Number(info.totalSteps)) &&
        Number(info.totalSteps) > 1
      ) {
        progressLabel = `(${Number(info.stepNumber)}/${Number(info.totalSteps)})`;
      }
      this._banner.progressLabel = progressLabel;
      this._banner.polarity =
        info.polarity === 'positive' || info.polarity === 'negative' || info.polarity === 'neutral'
          ? info.polarity
          : 'neutral';
      this._banner.isGold = Boolean(info.isGold);
      this._banner.isHorse = Boolean(info.isHorse);
      this._banner.hudCrop = cloneCrop(info.hudCrop);
      this._banner.pickupCrop = cloneCrop(info.pickupCrop);
      this._banner.isNew = Boolean(info.isNew);
      this._banner.elapsedMs = 0;
      this._banner.durationMs =
        typeof info.durationMs === 'number' && Number.isFinite(info.durationMs) && info.durationMs > 0
          ? info.durationMs
          : PILL_BANNER_DURATION_MS;
      this._banner.alpha = 0.08;
    }

    spawnParticles(preset, x, y, count = 14) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const palette = PARTICLE_PALETTES[preset] || PARTICLE_PALETTES.stars;
      const safeCount = Math.min(20, Math.max(4, Math.floor(count)));
      const shape =
        preset === 'dark_lightning'
          ? 'bolt'
          : preset === 'confetti' || preset === 'vomit_rainbow' || preset === 'green_gas'
          ? 'rect'
          : 'star';

      for (let k = 0; k < safeCount; k += 1) {
        let target = null;
        let oldest = null;
        for (let i = 0; i < MAX_PILL_PARTICLES; i += 1) {
          const p = this._particles[i];
          if (!p.active) {
            target = p;
            break;
          }
          if (!oldest || p.seq < oldest.seq) oldest = p;
        }
        const reused = !target;
        if (!target) target = oldest;

        this._seq += 1;
        const ang =
          preset === 'vomit_rainbow'
            ? -Math.PI * 0.25 + (this._rand01() - 0.5) * 1.1
            : this._rand01() * Math.PI * 2;
        const speed =
          preset === 'green_gas'
            ? 28 + this._rand01() * 68
            : preset === 'star_shower'
            ? 45 + this._rand01() * 110
            : preset === 'scatter'
            ? 90 + this._rand01() * 140
            : 55 + this._rand01() * 115;

        target.active = true;
        target.seq = this._seq;
        target.x = x + (this._rand01() - 0.5) * 16;
        target.y = y + (this._rand01() - 0.5) * 16;
        target.vx = Math.cos(ang) * speed;
        target.vy =
          Math.sin(ang) * speed -
          (preset === 'confetti' || preset === 'vomit_rainbow' ? 40 : preset === 'green_gas' ? 28 : 15);
        target.gravity =
          preset === 'confetti' || preset === 'vomit_rainbow'
            ? 160
            : preset === 'green_gas'
            ? -18
            : preset === 'star_shower'
            ? 75
            : 40;
        target.size = 3 + Math.floor(this._rand01() * 4);
        target.color = palette[Math.floor(this._rand01() * palette.length)];
        target.shape = shape;
        target.ageMs = 0;
        target.durationMs = 750 + Math.floor(this._rand01() * 550);
        target.alpha = 1;

        if (!reused) {
          this._activeParticleCount += 1;
        }
      }
    }

    /**
     * 左键点击桌面药丸吞服：
     *   - 调用 pill_effects.js 结算常规 / 金药丸（一键 3–5 效果自动连发队列）/ 大药丸强化（全链路 fromPill: true）；
     *   - 任何药丸（含金药丸 #14）点击 1 次均立刻吞服消失并移出鼠标命中池。
     */
    swallowPillAt(x, y, timestamp = this._now(), options = null) {
      const opts = options && typeof options === 'object' ? options : {};
      const slot = opts.slot && opts.slot.active && !opts.slot.collected ? opts.slot : this.hitTest(x, y);
      if (!slot) return null;

      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const randFn = typeof opts.random === 'function' ? opts.random : () => this._rand01();
      const forcedEffectId =
        opts.effectId !== null && opts.effectId !== undefined
          ? Number(opts.effectId)
          : slot.isGold
          ? null
          : slot.effectId;

      let resolved = null;
      if (this._pillEffects && typeof this._pillEffects.resolvePillConsumption === 'function') {
        resolved = this._pillEffects.resolvePillConsumption({
          colorId: slot.colorId,
          effectId: forcedEffectId,
          burstCount: opts.burstCount,
          burstEffectIds: opts.burstEffectIds,
          burstIntervalMs: opts.burstIntervalMs,
          minCount: opts.minCount,
          maxCount: opts.maxCount,
          random: randFn,
        });
      }
      if (!resolved || !resolved.ok) return null;

      const px = slot.x;
      const py = slot.y;

      slot.collected = true;
      slot.hovered = false;
      slot.phase = 'collect';
      slot.phaseElapsedMs = 0;
      slot.blinkHidden = false;
      slot.alpha = 1;
      this._syncActivePillCount();

      this.spawnParticles(resolved.particlePreset || 'stars', px, py - PILL_HIT_CENTER_OFFSET_Y, slot.isHorse || slot.isGold ? 18 : 12);

      const outcome = {
        ok: true,
        colorId: slot.colorId,
        effectId: resolved.effectId,
        collectColorId: resolved.collectColorId,
        collectEffectId: resolved.collectEffectId,
        pillNameZh: slot.nameZh,
        nameZh: resolved.name_zh,
        nameEn: resolved.name_en,
        polarity: resolved.polarity,
        isGold: slot.isGold,
        isHorse: slot.isHorse,
        visualScale: slot.visualScale,
        survived: false,
        consumed: true,
        burstQueue: Array.isArray(resolved.burstQueue) ? resolved.burstQueue : null,
        burstCount: Number.isSafeInteger(resolved.burstCount) ? resolved.burstCount : 1,
        burstIntervalMs: Number.isFinite(resolved.burstIntervalMs) ? resolved.burstIntervalMs : 850,
        hudCrop: cloneCrop(slot.hudCrop),
        pickupCrop: cloneCrop(slot.pickupCrop),
        x: px,
        y: py,
        fromPill: true,
        resolved,
      };

      if (this._eventBus) {
        this._eventBus.emit('pill:swallow', Object.assign({}, outcome, { timestamp: ts }));
      }
      return outcome;
    }

    collectPillAt(x, y, timestamp = this._now(), options = null) {
      return this.swallowPillAt(x, y, timestamp, options);
    }

    update(dtMs, now = this._now()) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;

      for (let i = 0; i < this._maxPills; i += 1) {
        const slot = this._pills[i];
        if (!slot.active) continue;

        if (slot.isGold) {
          slot.goldGlowPhase = (slot.goldGlowPhase + dtSec * 3.8) % (Math.PI * 2);
        }

        if (slot.phase === 'appear') {
          const prevMs = slot.phaseElapsedMs;
          slot.phaseElapsedMs += safeDtMs;
          const moveT = Math.min(1, slot.phaseElapsedMs / PILL_DROP_SOUND_MS);
          const ease = 1 - (1 - moveT) * (1 - moveT);
          slot.x = slot.startX + (slot.targetX - slot.startX) * ease;
          slot.y = slot.startY + (slot.targetY - slot.startY) * ease;

          // 第一段高抛物线（0..360ms），第二段落地回弹小跳（360..560ms）
          if (slot.phaseElapsedMs <= PILL_DROP_SOUND_MS) {
            slot.zOffset = Math.sin(moveT * Math.PI) * 34;
            slot.squashX = 1;
            slot.squashY = 1;
          } else {
            const bounceT = Math.min(
              1,
              (slot.phaseElapsedMs - PILL_DROP_SOUND_MS) / Math.max(1, PILL_APPEAR_DURATION_MS - PILL_DROP_SOUND_MS)
            );
            slot.zOffset = Math.sin(bounceT * Math.PI) * 11;
            const impact = bounceT < 0.25 ? 1 - bounceT / 0.25 : 0;
            slot.squashX = 1 + 0.16 * impact;
            slot.squashY = 1 - 0.16 * impact;
          }

          if (!slot.dropSoundPlayed && prevMs < PILL_DROP_SOUND_MS && slot.phaseElapsedMs >= PILL_DROP_SOUND_MS) {
            slot.dropSoundPlayed = true;
            if (this._eventBus) {
              this._eventBus.emit('audio:play', {
                name: 'pill_drop',
                volumeScale: PILL_DROP_SFX_VOLUME_SCALE,
                timestamp: now,
              });
            }
          }

          if (slot.phaseElapsedMs >= PILL_APPEAR_DURATION_MS) {
            slot.phase = 'idle';
            slot.phaseElapsedMs = 0;
            slot.x = slot.targetX;
            slot.y = slot.targetY;
            slot.zOffset = 0;
            slot.squashX = 1;
            slot.squashY = 1;
            slot.landedAgeMs = 0;
          }
          continue;
        }

        if (slot.phase === 'hop') {
          slot.phaseElapsedMs += safeDtMs;
          const hopT = Math.min(1, slot.phaseElapsedMs / PILL_HOP_DURATION_MS);
          slot.zOffset = Math.sin(hopT * Math.PI) * 20;
          slot.squashX = hopT > 0.85 ? 1 + (1 - hopT) * 0.9 : 1;
          slot.squashY = hopT > 0.85 ? 1 - (1 - hopT) * 0.9 : 1;
          if (slot.phaseElapsedMs >= PILL_HOP_DURATION_MS) {
            slot.phase = 'idle';
            slot.phaseElapsedMs = 0;
            slot.zOffset = 0;
            slot.squashX = 1;
            slot.squashY = 1;
            slot.landedAgeMs = 0;
          }
          continue;
        }

        if (slot.phase === 'idle') {
          slot.landedAgeMs += safeDtMs;
          slot.zOffset = 0;
          slot.squashX = 1;
          slot.squashY = 1;
          const remaining = slot.lifetimeMs - slot.landedAgeMs;
          if (remaining <= 0) {
            resetPillSlot(slot);
            continue;
          }
          if (remaining <= slot.blinkLastMs) {
            const frac = Math.max(0, remaining / Math.max(1, slot.blinkLastMs));
            slot.alpha = Math.max(0.15, frac);
            slot.blinkHidden = Math.floor(remaining / PILL_BLINK_INTERVAL_MS) % 2 === 1;
          } else {
            slot.alpha = 1;
            slot.blinkHidden = false;
          }
          continue;
        }

        if (slot.phase === 'collect') {
          slot.phaseElapsedMs += safeDtMs;
          const t = Math.min(1, slot.phaseElapsedMs / PILL_COLLECT_DURATION_MS);
          slot.zOffset = t * 18;
          slot.alpha = Math.max(0, 1 - t);
          slot.squashX = 1 - t * 0.45;
          slot.squashY = 1 + t * 0.35;
          if (slot.phaseElapsedMs >= PILL_COLLECT_DURATION_MS) {
            resetPillSlot(slot);
          }
        }
      }

      this._syncActivePillCount();

      // 推进药丸羊皮纸单行横幅淡入淡出
      if (this._banner.active) {
        this._banner.elapsedMs += safeDtMs;
        if (this._banner.elapsedMs >= this._banner.durationMs) {
          this._banner.active = false;
          this._banner.alpha = 0;
        } else {
          const el = this._banner.elapsedMs;
          const dur = this._banner.durationMs;
          if (el < 180) {
            this._banner.alpha = Math.min(1, el / 180);
          } else if (dur - el < 450) {
            this._banner.alpha = Math.max(0, (dur - el) / 450);
          } else {
            this._banner.alpha = 1;
          }
        }
      }

      // 推进药丸粒子池
      if (this._activeParticleCount > 0) {
        let alive = 0;
        for (let i = 0; i < MAX_PILL_PARTICLES; i += 1) {
          const p = this._particles[i];
          if (!p.active) continue;
          p.ageMs += safeDtMs;
          if (p.ageMs >= p.durationMs) {
            p.active = false;
            p.alpha = 0;
            continue;
          }
          p.vy += p.gravity * dtSec;
          p.x += p.vx * dtSec;
          p.y += p.vy * dtSec;
          p.alpha = Math.max(0, 1 - p.ageMs / p.durationMs);
          alive += 1;
        }
        this._activeParticleCount = alive;
      }
    }

    clearFromPill() {
      let cleared = 0;
      for (let i = 0; i < this._maxPills; i += 1) {
        if (this._pills[i].active && this._pills[i].fromPill) {
          resetPillSlot(this._pills[i]);
          cleared += 1;
        }
      }
      this._syncActivePillCount();
      return cleared;
    }

    clear() {
      for (let i = 0; i < this._maxPills; i += 1) {
        resetPillSlot(this._pills[i]);
      }
      this._activePillCount = 0;
      for (let i = 0; i < MAX_PILL_PARTICLES; i += 1) {
        this._particles[i].active = false;
        this._particles[i].alpha = 0;
      }
      this._activeParticleCount = 0;
      this._banner.active = false;
      this._banner.alpha = 0;
    }
  }

  return {
    PillPool,
    PILL_POOL_DEFAULTS,
    resolvePillAppearanceMeta,
  };
});
