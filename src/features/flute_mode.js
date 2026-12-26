/**
 * 糖梅宝宝桌宠 · 和平饶恕 / 糖梅溜溜笛（M4 实现）
 *
 * 单一职责：
 *   - 维护“放过它”和平收起与右下角糖梅溜溜笛召唤的状态流转（active → leaving → flute_hidden → summoning → active）。
 *   - 提供纯几何计算方法 getFluteTarget(viewport, workArea)，定位右下角可视工作区内溜溜笛绘制与命中区。
 *   - 番茄钟结束（pomodoro:finish）若正处于收起态，自动触发吹笛召回（flute:summon）。
 *
 * 禁止：
 *   - features/ 禁止直接操作 Canvas 或调用 main.js（也不得直接 require Electron），只能订阅 / 发布 event_bus.js。
 *   - 不直接改写 state_machine / bullet_pool / renderer 内部状态；所有尺寸与边距均读自 data/skills.json。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.FluteMode = api.FluteMode;
    root.BabyPlum.DEFAULT_FLUTE_CONFIG = api.DEFAULT_FLUTE_CONFIG;
    root.BabyPlum.normalizeFluteConfig = api.normalizeFluteConfig;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_FLUTE_CONFIG = Object.freeze({
    icon_size_px: 48,
    margin_right_px: 24,
    margin_bottom_px: 24,
    hit_padding_px: 8,
    leave_lift_accel_px_s2: 1400,
    quit_timeout_ms: 2200,
  });

  function positiveOrFallback(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function nonNegativeOrFallback(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  function normalizeFluteConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return Object.freeze({
      icon_size_px: positiveOrFallback(src.icon_size_px, DEFAULT_FLUTE_CONFIG.icon_size_px),
      margin_right_px: nonNegativeOrFallback(src.margin_right_px, DEFAULT_FLUTE_CONFIG.margin_right_px),
      margin_bottom_px: nonNegativeOrFallback(src.margin_bottom_px, DEFAULT_FLUTE_CONFIG.margin_bottom_px),
      hit_padding_px: nonNegativeOrFallback(src.hit_padding_px, DEFAULT_FLUTE_CONFIG.hit_padding_px),
      leave_lift_accel_px_s2: positiveOrFallback(
        src.leave_lift_accel_px_s2,
        DEFAULT_FLUTE_CONFIG.leave_lift_accel_px_s2
      ),
      quit_timeout_ms: positiveOrFallback(src.quit_timeout_ms, DEFAULT_FLUTE_CONFIG.quit_timeout_ms),
    });
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class FluteMode {
    /**
     * @param {object} options
     * @param {{ on: Function, emit: Function }} options.eventBus
     * @param {object} [options.config] data/skills.json 的 flute 段
     * @param {() => number} [options.now]
     */
    constructor(options = {}) {
      const { eventBus, config = null, now = defaultNow } = options;
      if (!eventBus || typeof eventBus.on !== 'function' || typeof eventBus.emit !== 'function') {
        throw new TypeError('FluteMode requires an eventBus with on() and emit()');
      }

      this._eventBus = eventBus;
      this._config = normalizeFluteConfig(config);
      this._now = typeof now === 'function' ? now : defaultNow;

      // 'active' | 'leaving' | 'flute_hidden' | 'summoning'
      this._phase = 'active';
      /** @type {Array<() => void>} */
      this._unsubscribers = [];

      this._bindEvents();
    }

    _bindEvents() {
      const bus = this._eventBus;

      this._unsubscribers.push(
        bus.on('flute:collapse', () => {
          if (this._phase === 'leaving' || this._phase === 'flute_hidden') return;
          this._phase = 'leaving';
        }),

        bus.on('flute:summon', () => {
          if (this._phase !== 'flute_hidden' && this._phase !== 'leaving') return;
          this._phase = 'summoning';
        }),

        bus.on('pet:hide', (payload) => {
          if (payload && payload.reason === 'spared') {
            this._phase = 'flute_hidden';
          }
        }),

        bus.on('pet:state_change', (payload) => {
          if (!payload || typeof payload !== 'object') return;
          if (payload.to === 'idle' && this._phase !== 'active') {
            this._phase = 'active';
          }
        }),

        // 番茄钟到期时若正处于溜溜笛收起态或离开中，自动吹笛召回以执行满屏提醒
        bus.on('pomodoro:finish', (payload) => {
          if (this._phase === 'flute_hidden' || this._phase === 'leaving') {
            const ts = payload && Number.isFinite(payload.timestamp) ? payload.timestamp : this._now();
            this._eventBus.emit('flute:summon', {
              reason: 'pomodoro',
              timestamp: ts,
            });
          }
        })
      );
    }

    getConfig() {
      return this._config;
    }

    getPhase() {
      return this._phase;
    }

    isSpared() {
      return this._phase === 'leaving' || this._phase === 'flute_hidden';
    }

    isFluteVisible() {
      return this._phase === 'flute_hidden';
    }

    /**
     * 触发和平收起请求（通过 event_bus 解耦广播）。
     */
    requestCollapse(timestamp = this._now()) {
      if (this._phase === 'leaving' || this._phase === 'flute_hidden') return false;
      this._eventBus.emit('flute:collapse', { timestamp });
      return true;
    }

    /**
     * 点击右下角溜溜笛或外部触发召回请求。
     */
    requestSummon(reason = 'click', timestamp = this._now()) {
      if (this._phase !== 'flute_hidden' && this._phase !== 'leaving') return false;
      this._eventBus.emit('flute:summon', { reason, timestamp });
      return true;
    }

    /**
     * 计算右下角可视工作区内溜溜笛的逻辑中心、渲染尺寸与鼠标命中半径。
     * @param {{ width: number, height: number }} viewport
     * @param {{ x: number, y: number, width: number, height: number } | null} [workArea]
     * @returns {{ x: number, y: number, size: number, hitRadius: number, visible: boolean }}
     */
    getFluteTarget(viewport, workArea = null) {
      const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
      const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;

      const areaX = workArea && Number.isFinite(workArea.x) ? Math.max(0, workArea.x) : 0;
      const areaY = workArea && Number.isFinite(workArea.y) ? Math.max(0, workArea.y) : 0;
      const areaW = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
      const areaH = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : vh;

      const rightEdge = Math.min(vw, areaX + areaW);
      const bottomEdge = Math.min(vh, areaY + areaH);
      const size = this._config.icon_size_px;
      const half = size / 2;
      const hitRadius = half + this._config.hit_padding_px;

      const x = Math.max(hitRadius, Math.min(vw - hitRadius, rightEdge - this._config.margin_right_px - half));
      const y = Math.max(hitRadius, Math.min(vh - hitRadius, bottomEdge - this._config.margin_bottom_px - half));

      return {
        x: Math.round(x),
        y: Math.round(y),
        size,
        hitRadius,
        visible: this._phase === 'flute_hidden',
      };
    }

    destroy() {
      for (const unsub of this._unsubscribers) {
        try {
          unsub();
        } catch (_error) {
          /* 忽略清理异常 */
        }
      }
      this._unsubscribers = [];
    }
  }

  return {
    FluteMode,
    DEFAULT_FLUTE_CONFIG,
    normalizeFluteConfig,
  };
});
