/**
 * 糖梅宝宝桌宠 · 定时弹幕提醒模块（M4 实现 + M5 自定义分钟数校验与跨窗口倒计时同步）
 *
 * 单一职责：
 *   - 提供 10 秒（测试用）/ 25 分钟 / 45 分钟 / 自定义分钟数（1～180 整数）/ 取消 计时流程。
 *   - 倒计时自然归零时经 event_bus 广播冻结事件 pomodoro:finish；取消时仅停止计时，不广播 pomodoro:finish。
 *   - 提供只读剩余倒计时查询（含 endsAtEpochMs 便于独立控制面板每秒实时跳动）供 F9 HUD 与控制面板展示。
 *
 * 禁止：
 *   - features/ 禁止直接操作 Canvas 或调用 main.js（也不得直接 require Electron），只能订阅 / 发布 event_bus.js。
 *   - 不直接实例化 BulletPool / Renderer，不硬编码基础档位时长与弹幕参数。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.Pomodoro = api.Pomodoro;
    root.BabyPlum.DEFAULT_POMODORO_CONFIG = api.DEFAULT_POMODORO_CONFIG;
    root.BabyPlum.MIN_CUSTOM_MINUTES = api.MIN_CUSTOM_MINUTES;
    root.BabyPlum.MAX_CUSTOM_MINUTES = api.MAX_CUSTOM_MINUTES;
    root.BabyPlum.validateCustomMinutes = api.validateCustomMinutes;
    root.BabyPlum.normalizePomodoroConfig = api.normalizePomodoroConfig;
    root.BabyPlum.formatRemainingTime = api.formatRemainingTime;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MIN_CUSTOM_MINUTES = 1;
  const MAX_CUSTOM_MINUTES = 180;

  const DEFAULT_POMODORO_CONFIG = Object.freeze({
    modes: Object.freeze({
      test: 10000,
      '25m': 1500000,
      '45m': 2700000,
    }),
    alert_bounce_ms: 3000,
    alert_follow_slam: true,
  });

  function positiveOrFallback(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function normalizePomodoroConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawModes = src.modes && typeof src.modes === 'object' ? src.modes : {};
    return Object.freeze({
      modes: Object.freeze({
        test: positiveOrFallback(rawModes.test, DEFAULT_POMODORO_CONFIG.modes.test),
        '25m': positiveOrFallback(rawModes['25m'], DEFAULT_POMODORO_CONFIG.modes['25m']),
        '45m': positiveOrFallback(rawModes['45m'], DEFAULT_POMODORO_CONFIG.modes['45m']),
      }),
      alert_bounce_ms: positiveOrFallback(src.alert_bounce_ms, DEFAULT_POMODORO_CONFIG.alert_bounce_ms),
      alert_follow_slam:
        typeof src.alert_follow_slam === 'boolean'
          ? src.alert_follow_slam
          : DEFAULT_POMODORO_CONFIG.alert_follow_slam,
    });
  }

  /**
   * 校验自定义定时分钟数（严格 1..180 正整数）。
   * @param {*} rawValue
   * @returns {{ valid: boolean, minutes: number | null, durationMs: number | null, error: string }}
   */
  function validateCustomMinutes(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      return { valid: false, minutes: null, durationMs: null, error: '请输入 1～180 之间的整数分钟数' };
    }
    if (typeof rawValue === 'boolean') {
      return { valid: false, minutes: null, durationMs: null, error: '请输入有效整数分钟数' };
    }
    const str = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
    if (!/^\d+$/.test(str)) {
      return { valid: false, minutes: null, durationMs: null, error: '仅支持 1～180 的正整数分钟' };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < MIN_CUSTOM_MINUTES || num > MAX_CUSTOM_MINUTES) {
      return {
        valid: false,
        minutes: null,
        durationMs: null,
        error: `分钟数需在 ${MIN_CUSTOM_MINUTES}～${MAX_CUSTOM_MINUTES} 之间`,
      };
    }
    return {
      valid: true,
      minutes: num,
      durationMs: num * 60 * 1000,
      error: '',
    };
  }

  function formatRemainingTime(ms) {
    const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const totalSec = Math.ceil(safeMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class Pomodoro {
    /**
     * @param {object} options
     * @param {{ on: Function, emit: Function }} options.eventBus
     * @param {object} [options.config] data/skills.json 的 pomodoro 段
     * @param {() => number} [options.now]
     * @param {(fn: Function, delay: number) => any} [options.setTimer]
     * @param {(id: any) => void} [options.clearTimer]
     */
    constructor(options = {}) {
      const {
        eventBus,
        config = null,
        now = defaultNow,
        setTimer = (fn, delay) => setTimeout(fn, delay),
        clearTimer = (id) => clearTimeout(id),
      } = options;

      if (!eventBus || typeof eventBus.on !== 'function' || typeof eventBus.emit !== 'function') {
        throw new TypeError('Pomodoro requires an eventBus with on() and emit()');
      }

      this._eventBus = eventBus;
      this._config = normalizePomodoroConfig(config);
      this._now = typeof now === 'function' ? now : defaultNow;
      this._setTimer = setTimer;
      this._clearTimer = clearTimer;

      this._timerId = null;
      this._running = false;
      this._mode = null;
      this._customMinutes = null;
      this._durationMs = 0;
      this._startedAt = 0;
      this._endsAt = 0;

      /** @type {Array<() => void>} */
      this._unsubscribers = [];
      this._bindEvents();
    }

    _bindEvents() {
      const bus = this._eventBus;
      this._unsubscribers.push(
        bus.on('pomodoro:start', (payload) => {
          const mode = payload && typeof payload.mode === 'string' ? payload.mode : '';
          if (mode === 'custom') {
            this.startCustom(payload ? payload.minutes : null);
          } else {
            this.start(mode);
          }
        }),
        bus.on('pomodoro:cancel', () => {
          this.cancel();
        })
      );
    }

    getConfig() {
      return this._config;
    }

    isRunning() {
      return this._running;
    }

    getMode() {
      return this._mode;
    }

    _launchTimer(mode, durationMs, customMinutes) {
      this.cancel();

      const startedAt = this._now();
      this._running = true;
      this._mode = mode;
      this._customMinutes = customMinutes;
      this._durationMs = durationMs;
      this._startedAt = startedAt;
      this._endsAt = startedAt + durationMs;

      this._timerId = this._setTimer(() => {
        const finishedMode = this._mode;
        const finishedDuration = this._durationMs;
        const finishedMinutes = this._customMinutes;
        this._timerId = null;
        this._running = false;
        this._mode = null;
        this._customMinutes = null;
        this._durationMs = 0;
        this._startedAt = 0;
        this._endsAt = 0;

        const finishPayload = {
          mode: finishedMode,
          duration_ms: finishedDuration,
          timestamp: this._now(),
        };
        if (finishedMinutes !== null) {
          finishPayload.minutes = finishedMinutes;
        }
        this._eventBus.emit('pomodoro:finish', finishPayload);
      }, durationMs);

      return true;
    }

    /**
     * 启动指定预设档位定时（'test' | '25m' | '45m'）。若已有运行中的计时器会自动覆盖替换。
     * @param {string} mode
     * @returns {boolean}
     */
    start(mode) {
      if (typeof mode !== 'string' || !Object.prototype.hasOwnProperty.call(this._config.modes, mode)) {
        return false;
      }
      return this._launchTimer(mode, this._config.modes[mode], null);
    }

    /**
     * 启动自定义分钟数定时（1..180 整数校验）。
     * @param {number|string} minutes
     * @returns {boolean}
     */
    startCustom(minutes) {
      const check = validateCustomMinutes(minutes);
      if (!check.valid) return false;
      return this._launchTimer('custom', check.durationMs, check.minutes);
    }

    /**
     * 取消当前定时，不广播 pomodoro:finish。
     * @returns {boolean}
     */
    cancel() {
      const wasRunning = this._running;
      if (this._timerId !== null) {
        this._clearTimer(this._timerId);
        this._timerId = null;
      }
      this._running = false;
      this._mode = null;
      this._customMinutes = null;
      this._durationMs = 0;
      this._startedAt = 0;
      this._endsAt = 0;
      return wasRunning;
    }

    /**
     * 查询当前定时只读状态（供 F9 HUD 与独立控制面板实时跳动展示）。
     * @param {number} [now]
     */
    getStatus(now = this._now()) {
      if (!this._running) {
        return {
          running: false,
          mode: null,
          customMinutes: null,
          durationMs: 0,
          remainingMs: 0,
          formatted: '',
          endsAtEpochMs: null,
        };
      }
      const remainingMs = Math.max(0, this._endsAt - (Number.isFinite(now) ? now : this._now()));
      return {
        running: true,
        mode: this._mode,
        customMinutes: this._customMinutes,
        durationMs: this._durationMs,
        remainingMs,
        formatted: formatRemainingTime(remainingMs),
        endsAtEpochMs: Date.now() + remainingMs,
      };
    }

    destroy() {
      this.cancel();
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
    Pomodoro,
    DEFAULT_POMODORO_CONFIG,
    MIN_CUSTOM_MINUTES,
    MAX_CUSTOM_MINUTES,
    validateCustomMinutes,
    normalizePomodoroConfig,
    formatRemainingTime,
  };
});
