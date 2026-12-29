/**
 * 糖梅宝宝桌宠 · 桌面塔罗牌实体池、点击翻牌羊皮纸横幅与粒子演出引擎（v1.0.2 Batch 3）
 *
 * 单一职责：
 *   - 预分配固定卡牌池（同屏上限 <= 3，绝不越界），驱动原版 30 FPS .anm2 生命周期：
 *       Appear（35 帧，DropSound@26 播放柔和 paper_in/paper_out，抛物线落至 workArea 安全内框）
 *       → Idle（存活 25000ms，末 3000ms 闪烁淡出防幽灵残留，周期叠加 Sparkle 星光）
 *       → 左键点击拾取（Collect 16 帧 + 触发翻牌横幅 3200ms + 粒子爆散 + 广播 card:collect）。
 *   - 严格实现正/逆位解锁抽取门控：
 *       · 未集齐全部 22 张正位塔罗牌前，自然掉落仅抽取正位（1..22）；
 *       · 集齐全部 22 张正位后，自动解锁逆位掉落（自然掉落 50% 正位 / 50% 逆位）；
 *       · 调试触发（forceReversed: true/false）仅在隔离 dev trigger 下绕过前置锁。
 *   - 管理宠物上方以撒风格羊皮纸双行翻牌展示条（3.2s 自动淡出）与非交互卡牌特效粒子池（上限 36）。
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
    const api = factory(root.BabyPlum ? root.BabyPlum.v102Drops : null);
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.CardPool = api.CardPool;
    root.BabyPlum.CARD_POOL_DEFAULTS = api.CARD_POOL_DEFAULTS;
    root.BabyPlum.pickRandomTarotCard = api.pickRandomTarotCard;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (v102Drops) {
  'use strict';

  const MAX_STEP_DT_MS = 50;
  const CARD_FPS = 30;
  const MAX_CARDS = 3;
  const APPEAR_TICKS = 35;
  const DROP_SOUND_TICK = 26;
  const COLLECT_TICKS = 16;
  const CLICKABLE_APPEAR_TICK = 7;
  const CARD_LIFETIME_MS = 25000;
  const CARD_BLINK_LAST_MS = 3000;
  const CARD_BLINK_INTERVAL_MS = 120;
  const CARD_HIT_RADIUS_PX = 24;
  const CARD_SCALE = 2;
  const CARD_WORK_AREA_MARGIN_PX = 48;
  const CARD_SCATTER_MIN_PX = 56;
  const CARD_SCATTER_MAX_PX = 112;
  const CARD_BANNER_DURATION_MS = 3200;
  const CARD_DROP_SFX_VOLUME_SCALE = 0.65;
  const MAX_CARD_PARTICLES = 36;

  const CARD_POOL_DEFAULTS = Object.freeze({
    maxCards: MAX_CARDS,
    lifetimeMs: CARD_LIFETIME_MS,
    blinkLastMs: CARD_BLINK_LAST_MS,
    hitRadiusPx: CARD_HIT_RADIUS_PX,
    scale: CARD_SCALE,
    workAreaMarginPx: CARD_WORK_AREA_MARGIN_PX,
    bannerDurationMs: CARD_BANNER_DURATION_MS,
  });

  const PARTICLE_PALETTES = Object.freeze({
    stars: Object.freeze(['#fef08a', '#facc15', '#ffffff']),
    white_stars: Object.freeze(['#ffffff', '#f8fafc', '#e2e8f0']),
    star_shower: Object.freeze(['#fef08a', '#fde047', '#93c5fd', '#ffffff']),
    stardust_ring: Object.freeze(['#fef08a', '#fde047', '#f59e0b', '#e0f2fe', '#ffffff']),
    coin_shower: Object.freeze(['#facc15', '#fde047', '#f59e0b', '#fef08a']),
    confetti: Object.freeze(['#f43f5e', '#facc15', '#38bdf8', '#4ade80', '#c084fc']),
    hearts: Object.freeze(['#ef4444', '#fb7185', '#fda4af']),
    shadow_burst: Object.freeze(['#7f1d1d', '#581c87', '#3b0764', '#1f2937']),
    scatter: Object.freeze(['#e2e8f0', '#cbd5e1', '#facc15', '#c084fc']),
    vomit_rainbow: Object.freeze(['#4ade80', '#a3e635', '#facc15', '#38bdf8', '#f472b6']),
    dark_lightning: Object.freeze(['#ef4444', '#dc2626', '#fef08a', '#7c2d12']),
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
      x: Math.round(Math.min(maxX, Math.max(minX, x))),
      y: Math.round(Math.min(maxY, Math.max(minY, y))),
    };
  }

  /**
   * 依据收集进度与模式抽取一张塔罗牌：
   *   - forceReversed === false：仅抽正位（1..22）；
   *   - forceReversed === true：仅抽逆位（56..77，仅 dev trigger 使用）；
   *   - 自然掉落（forceReversed === undefined）：未集齐 22 张正位前绝不抽取逆位；集齐后按 50% 正 / 50% 逆抽取。
   */
  function pickRandomTarotCard(catalog, collectedUprightIds = [], randomFn = Math.random, options = null) {
    if (!catalog || !catalog.ready) return null;
    const upright = Array.isArray(catalog.tarot_cards) ? catalog.tarot_cards : [];
    const reverse = Array.isArray(catalog.reverse_tarot_cards) ? catalog.reverse_tarot_cards : [];
    if (upright.length === 0) return null;

    const rand01 = () => {
      const raw = typeof randomFn === 'function' ? Number(randomFn()) : Math.random();
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    };

    const opts = options && typeof options === 'object' ? options : {};
    let drawReverse = false;
    if (opts.forceReversed === true) {
      drawReverse = reverse.length > 0;
    } else if (opts.forceReversed === false) {
      drawReverse = false;
    } else {
      const uniqueUpright = new Set(
        Array.isArray(collectedUprightIds)
          ? collectedUprightIds.filter((id) => Number.isSafeInteger(Number(id)) && Number(id) >= 1 && Number(id) <= 22)
          : []
      );
      const unlocked = uniqueUpright.size >= 22 && reverse.length > 0;
      if (unlocked) {
        drawReverse = rand01() >= 0.5;
      }
    }

    const pool = drawReverse ? reverse : upright;
    if (pool.length === 0) return null;
    const idx = Math.min(pool.length - 1, Math.floor(rand01() * pool.length));
    return pool[idx];
  }

  function createCardSlot() {
    return {
      active: false,
      seq: 0,
      cardId: 1,
      order: 1,
      reversed: false,
      nameZh: '',
      nameEn: '',
      descriptionZh: '',
      crop: null,
      source: '',
      fromChest: false,
      phase: 'appear', // 'appear' | 'idle' | 'collect'
      startX: 0,
      startY: 0,
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      hitRadius: CARD_HIT_RADIUS_PX,
      scale: CARD_SCALE,
      animTick: 0,
      sparkleTick: 0,
      dropSoundPlayed: false,
      landedAgeMs: 0,
      lifetimeMs: CARD_LIFETIME_MS,
      blinkLastMs: CARD_BLINK_LAST_MS,
      alpha: 1,
      blinkHidden: false,
      collected: false,
      hovered: false,
    };
  }

  function resetCardSlot(slot) {
    slot.active = false;
    slot.seq = 0;
    slot.cardId = 1;
    slot.order = 1;
    slot.reversed = false;
    slot.nameZh = '';
    slot.nameEn = '';
    slot.descriptionZh = '';
    slot.crop = null;
    slot.source = '';
    slot.fromChest = false;
    slot.phase = 'appear';
    slot.startX = 0;
    slot.startY = 0;
    slot.targetX = 0;
    slot.targetY = 0;
    slot.x = 0;
    slot.y = 0;
    slot.hitRadius = CARD_HIT_RADIUS_PX;
    slot.scale = CARD_SCALE;
    slot.animTick = 0;
    slot.sparkleTick = 0;
    slot.dropSoundPlayed = false;
    slot.landedAgeMs = 0;
    slot.lifetimeMs = CARD_LIFETIME_MS;
    slot.blinkLastMs = CARD_BLINK_LAST_MS;
    slot.alpha = 1;
    slot.blinkHidden = false;
    slot.collected = false;
    slot.hovered = false;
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
      shape: 'star', // 'star' | 'rect' | 'bolt'
      ageMs: 0,
      durationMs: 900,
      alpha: 0,
    };
  }

  class CardPool {
    constructor(options = {}) {
      this._eventBus = options.eventBus && typeof options.eventBus.emit === 'function' ? options.eventBus : null;
      this._now = typeof options.now === 'function' ? options.now : defaultNow;
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._maxCards =
        typeof options.maxCards === 'number' && Number.isFinite(options.maxCards) && options.maxCards >= 1
          ? Math.floor(options.maxCards)
          : MAX_CARDS;
      this._lifetimeMs =
        typeof options.lifetimeMs === 'number' && Number.isFinite(options.lifetimeMs) && options.lifetimeMs > 0
          ? options.lifetimeMs
          : CARD_LIFETIME_MS;

      this._cards = new Array(this._maxCards);
      for (let i = 0; i < this._maxCards; i += 1) {
        this._cards[i] = createCardSlot();
      }

      this._particles = new Array(MAX_CARD_PARTICLES);
      for (let i = 0; i < MAX_CARD_PARTICLES; i += 1) {
        this._particles[i] = createParticleSlot();
      }

      this._activeCardCount = 0;
      this._activeParticleCount = 0;
      this._seq = 0;

      this._banner = {
        active: false,
        cardId: 0,
        reversed: false,
        nameZh: '',
        progressLabel: '',
        crop: null,
        isNew: false,
        elapsedMs: 0,
        durationMs: CARD_BANNER_DURATION_MS,
        alpha: 0,
      };
    }

    _rand01() {
      const raw = Number(this._random());
      if (!Number.isFinite(raw)) return 0.5;
      return Math.min(0.999999, Math.max(0, raw));
    }

    _syncActiveCardCount() {
      let count = 0;
      for (let i = 0; i < this._maxCards; i += 1) {
        if (this._cards[i].active && !this._cards[i].collected && this._cards[i].phase !== 'collect') {
          count += 1;
        }
      }
      this._activeCardCount = count;
      return count;
    }

    getMaxCards() {
      return this._maxCards;
    }

    getActiveCardCount() {
      return this._syncActiveCardCount();
    }

    getCardSlots() {
      return this._cards;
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
     * 在宠物身旁掉落一张塔罗牌（同屏上限 <= 3，68 核心态缺失素材静默跳过）。
     */
    spawnCard(spec) {
      if (!spec || typeof spec !== 'object') return null;
      if (spec.assetsAvailable === false) return null;
      if (!spec.card || typeof spec.card !== 'object') return null;
      if (!Number.isFinite(spec.originX) || !Number.isFinite(spec.originY)) return null;
      if (this._syncActiveCardCount() >= this._maxCards) return null;

      let targetSlot = null;
      for (let i = 0; i < this._maxCards; i += 1) {
        if (!this._cards[i].active) {
          targetSlot = this._cards[i];
          break;
        }
      }
      if (!targetSlot) return null;

      const clampedStart = clampToWorkArea(spec.originX, spec.originY, spec.workArea, spec.viewport, CARD_WORK_AREA_MARGIN_PX);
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
          dropRadius: CARD_HIT_RADIUS_PX,
          margin: CARD_WORK_AREA_MARGIN_PX,
          extraScatterX: CARD_SCATTER_MAX_PX - CARD_SCATTER_MIN_PX,
          ySpread: 58,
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
        const dist = CARD_SCATTER_MIN_PX + this._rand01() * (CARD_SCATTER_MAX_PX - CARD_SCATTER_MIN_PX);
        const rawTargetX = Number.isFinite(spec.targetX) ? spec.targetX : spec.originX + Math.cos(angle) * dist;
        const rawTargetY = Number.isFinite(spec.targetY) ? spec.targetY : spec.originY + Math.sin(angle) * dist * 0.72;
        clampedTarget = clampToWorkArea(rawTargetX, rawTargetY, spec.workArea, spec.viewport, CARD_WORK_AREA_MARGIN_PX);
      }

      const card = spec.card;
      resetCardSlot(targetSlot);
      this._seq += 1;
      targetSlot.active = true;
      targetSlot.seq = this._seq;
      targetSlot.cardId = Number(card.id);
      targetSlot.order = Number(card.order) || 1;
      targetSlot.reversed = Boolean(card.reversed);
      targetSlot.nameZh = typeof card.name_zh === 'string' && card.name_zh ? card.name_zh : card.name_en || `Card #${card.id}`;
      targetSlot.nameEn = typeof card.name_en === 'string' ? card.name_en : '';
      targetSlot.descriptionZh = typeof card.description_zh === 'string' ? card.description_zh : '';
      targetSlot.crop = card.crop ? Object.assign({}, card.crop) : null;
      targetSlot.source = typeof spec.source === 'string' ? spec.source : '';
      targetSlot.fromChest = Boolean(spec.fromChest);
      targetSlot.phase = 'appear';
      targetSlot.startX = clampedStart.x;
      targetSlot.startY = clampedStart.y;
      targetSlot.targetX = clampedTarget.x;
      targetSlot.targetY = clampedTarget.y;
      targetSlot.x = clampedStart.x;
      targetSlot.y = clampedStart.y;
      targetSlot.hitRadius = CARD_HIT_RADIUS_PX;
      targetSlot.scale = CARD_SCALE;
      targetSlot.animTick = 0;
      targetSlot.sparkleTick = 0;
      targetSlot.dropSoundPlayed = false;
      targetSlot.landedAgeMs = 0;
      targetSlot.lifetimeMs = this._lifetimeMs;
      targetSlot.blinkLastMs = CARD_BLINK_LAST_MS;
      targetSlot.alpha = 1;
      targetSlot.blinkHidden = false;
      targetSlot.collected = false;
      targetSlot.hovered = false;

      this._syncActiveCardCount();

      if (this._eventBus) {
        this._eventBus.emit('card:spawn', {
          cardId: targetSlot.cardId,
          reversed: targetSlot.reversed,
          x: targetSlot.targetX,
          y: targetSlot.targetY,
          source: targetSlot.source,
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
      for (let i = 0; i < this._maxCards; i += 1) {
        const slot = this._cards[i];
        if (!this._isSlotCollectible(slot)) continue;
        targets.push({
          x: slot.x,
          y: slot.y - 6,
          hitRadius: slot.hitRadius,
          kind: 'card',
          seq: slot.seq,
        });
      }
      return targets;
    }

    updateHover(mouse) {
      const hasMouse = Boolean(mouse && mouse.inside && Number.isFinite(mouse.x) && Number.isFinite(mouse.y));
      for (let i = 0; i < this._maxCards; i += 1) {
        const slot = this._cards[i];
        if (!this._isSlotCollectible(slot) || !hasMouse) {
          slot.hovered = false;
          continue;
        }
        slot.hovered = Math.hypot(mouse.x - slot.x, mouse.y - (slot.y - 6)) <= slot.hitRadius;
      }
    }

    hitTest(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      let best = null;
      let bestDist = Infinity;
      for (let i = 0; i < this._maxCards; i += 1) {
        const slot = this._cards[i];
        if (!this._isSlotCollectible(slot)) continue;
        const dist = Math.hypot(x - slot.x, y - (slot.y - 6));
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
      this._banner.cardId = Number(info.cardId) || 0;
      this._banner.reversed = Boolean(info.reversed);
      this._banner.nameZh = typeof info.nameZh === 'string' ? info.nameZh : '';
      this._banner.progressLabel = typeof info.progressLabel === 'string' ? info.progressLabel.trim() : '';
      this._banner.crop = info.crop ? Object.assign({}, info.crop) : null;
      this._banner.isNew = Boolean(info.isNew);
      this._banner.elapsedMs = 0;
      this._banner.durationMs =
        typeof info.durationMs === 'number' && Number.isFinite(info.durationMs) && info.durationMs > 0
          ? info.durationMs
          : CARD_BANNER_DURATION_MS;
      this._banner.alpha = 0.08;
    }

    spawnParticles(preset, x, y, count = 14) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const palette = PARTICLE_PALETTES[preset] || PARTICLE_PALETTES.stars;
      const safeCount = Math.min(20, Math.max(4, Math.floor(count)));
      const shape = preset === 'dark_lightning' ? 'bolt' : preset === 'confetti' || preset === 'vomit_rainbow' ? 'rect' : 'star';

      for (let k = 0; k < safeCount; k += 1) {
        let target = null;
        let oldest = null;
        for (let i = 0; i < MAX_CARD_PARTICLES; i += 1) {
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
        const isStardustRing = preset === 'stardust_ring';
        const ang =
          preset === 'vomit_rainbow'
            ? -Math.PI * 0.25 + (this._rand01() - 0.5) * 1.1
            : isStardustRing
            ? (k * Math.PI * 2) / safeCount + (this._rand01() - 0.5) * 0.12
            : this._rand01() * Math.PI * 2;
        const speed = isStardustRing
          ? 24 + this._rand01() * 18
          : preset === 'star_shower'
            ? 45 + this._rand01() * 110
            : preset === 'scatter'
            ? 90 + this._rand01() * 140
            : 55 + this._rand01() * 115;

        target.active = true;
        target.seq = this._seq;
        target.x = isStardustRing ? x + Math.cos(ang) * 8 : x + (this._rand01() - 0.5) * 16;
        target.y = isStardustRing ? y + Math.sin(ang) * 8 : y + (this._rand01() - 0.5) * 16;
        target.vx = Math.cos(ang) * speed;
        target.vy = isStardustRing
          ? Math.sin(ang) * speed
          : Math.sin(ang) * speed - (preset === 'confetti' || preset === 'vomit_rainbow' ? 40 : 15);
        target.gravity = isStardustRing
          ? 8
          : preset === 'confetti' || preset === 'vomit_rainbow'
            ? 160
            : preset === 'star_shower'
              ? 75
              : 40;
        target.size = isStardustRing ? 3 + Math.floor(this._rand01() * 3) : 3 + Math.floor(this._rand01() * 4);
        target.color = palette[Math.floor(this._rand01() * palette.length)];
        target.shape = shape;
        target.ageMs = 0;
        target.durationMs = isStardustRing
          ? 1150 + Math.floor(this._rand01() * 450)
          : 750 + Math.floor(this._rand01() * 550);
        target.alpha = 1;

        if (!reused) {
          this._activeParticleCount += 1;
        }
      }
    }

    /**
     * 左键点击桌面卡牌拾取并翻转。
     */
    collectCardAt(x, y, timestamp = this._now()) {
      const slot = this.hitTest(x, y);
      if (!slot) return null;

      const ts = Number.isFinite(timestamp) ? timestamp : this._now();
      const result = {
        cardId: slot.cardId,
        order: slot.order,
        reversed: slot.reversed,
        nameZh: slot.nameZh,
        nameEn: slot.nameEn,
        descriptionZh: slot.descriptionZh,
        crop: slot.crop ? Object.assign({}, slot.crop) : null,
        x: slot.x,
        y: slot.y,
      };

      slot.collected = true;
      slot.hovered = false;
      slot.phase = 'collect';
      slot.animTick = 0;
      slot.blinkHidden = false;
      slot.alpha = 1;
      this._syncActiveCardCount();

      this.spawnParticles(slot.reversed ? 'shadow_burst' : 'stars', result.x, result.y - 6, 12);

      if (this._eventBus) {
        this._eventBus.emit('card:collect', Object.assign({}, result, { timestamp: ts }));
      }
      return result;
    }

    update(dtMs, now = this._now()) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      const safeDtMs = Math.min(MAX_STEP_DT_MS, dtMs);
      const dtSec = safeDtMs / 1000;
      const tickDelta = dtSec * CARD_FPS;

      for (let i = 0; i < this._maxCards; i += 1) {
        const slot = this._cards[i];
        if (!slot.active) continue;

        if (slot.phase === 'appear') {
          const prevTick = slot.animTick;
          slot.animTick += tickDelta;
          const moveT = Math.min(1, slot.animTick / DROP_SOUND_TICK);
          const ease = 1 - (1 - moveT) * (1 - moveT);
          slot.x = slot.startX + (slot.targetX - slot.startX) * ease;
          slot.y = slot.startY + (slot.targetY - slot.startY) * ease;

          if (!slot.dropSoundPlayed && prevTick < DROP_SOUND_TICK && slot.animTick >= DROP_SOUND_TICK) {
            slot.dropSoundPlayed = true;
            if (this._eventBus) {
              this._eventBus.emit('audio:play', {
                name: slot.reversed ? 'paper_out' : 'paper_in',
                volumeScale: CARD_DROP_SFX_VOLUME_SCALE,
                timestamp: now,
              });
            }
          }

          if (slot.animTick >= APPEAR_TICKS) {
            slot.phase = 'idle';
            slot.animTick = 0;
            slot.x = slot.targetX;
            slot.y = slot.targetY;
            slot.landedAgeMs = 0;
          }
          continue;
        }

        if (slot.phase === 'idle') {
          slot.landedAgeMs += safeDtMs;
          slot.sparkleTick = (slot.sparkleTick + tickDelta) % 90;
          const remaining = slot.lifetimeMs - slot.landedAgeMs;
          if (remaining <= 0) {
            resetCardSlot(slot);
            continue;
          }
          if (remaining <= slot.blinkLastMs) {
            const frac = Math.max(0, remaining / Math.max(1, slot.blinkLastMs));
            slot.alpha = Math.max(0.15, frac);
            slot.blinkHidden = Math.floor(remaining / CARD_BLINK_INTERVAL_MS) % 2 === 1;
          } else {
            slot.alpha = 1;
            slot.blinkHidden = false;
          }
          continue;
        }

        if (slot.phase === 'collect') {
          slot.animTick += tickDelta;
          if (slot.animTick >= COLLECT_TICKS) {
            resetCardSlot(slot);
          }
        }
      }

      this._syncActiveCardCount();

      // 推进翻牌羊皮纸展示条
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

      // 推进粒子演出池
      if (this._activeParticleCount > 0) {
        let alive = 0;
        for (let i = 0; i < MAX_CARD_PARTICLES; i += 1) {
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

    clear() {
      for (let i = 0; i < this._maxCards; i += 1) {
        resetCardSlot(this._cards[i]);
      }
      this._activeCardCount = 0;
      for (let i = 0; i < MAX_CARD_PARTICLES; i += 1) {
        this._particles[i].active = false;
        this._particles[i].alpha = 0;
      }
      this._activeParticleCount = 0;
      this._banner.active = false;
      this._banner.alpha = 0;
    }
  }

  return {
    CardPool,
    CARD_POOL_DEFAULTS,
    pickRandomTarotCard,
  };
});
