/**
 * 糖梅宝宝桌宠 · 启动溜溜笛 / 整点报时 / 随机久坐提醒 / 拖拽叫声纯逻辑核心（v1.0.1-A）
 *
 * 职责：
 *   - 提供主进程与渲染进程共享的无副作用纯逻辑与状态机，便于单元测试与双端复用：
 *     1) 开机自启动错峰判断（仅打包态 + --autostart 延迟 2500ms）；
 *     2) 整点报时（YYYY-MM-DD HH 本地时间去重 + 启动 60s 防误触 + resume 防休眠补报）；
 *     3) 久坐轻提醒（120~180 分钟随机阈值 + 系统空闲 >= 300s / resume / 锁屏 / 解锁清零重抽）；
 *     4) 启动溜溜笛每进程仅 1 次判定 + 静音/饶恕/全屏暂停静默跳过守卫；
 *     5) 拖拽进入瞬间溜溜笛柔和叫声（0.75 倍音量 + 1200ms 冷却防抖）；
 *     6) 头顶 4000ms 羊皮纸风像素短提示平滑淡入淡出透明度曲线。
 *
 * 禁止：
 *   - 不直接依赖 Electron / DOM / 文件系统。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.reminders = api;
    root.BabyPlum.ReminderScheduler = api.ReminderScheduler;
    root.BabyPlum.DragSoundController = api.DragSoundController;
    root.BabyPlum.AUTOSTART_SHOW_DELAY_MS = api.AUTOSTART_SHOW_DELAY_MS;
    root.BabyPlum.HOURLY_CHECK_INTERVAL_MS = api.HOURLY_CHECK_INTERVAL_MS;
    root.BabyPlum.STARTUP_HOURLY_GRACE_MS = api.STARTUP_HOURLY_GRACE_MS;
    root.BabyPlum.SEDENTARY_MIN_SEC = api.SEDENTARY_MIN_SEC;
    root.BabyPlum.SEDENTARY_MAX_SEC = api.SEDENTARY_MAX_SEC;
    root.BabyPlum.SEDENTARY_IDLE_RESET_SEC = api.SEDENTARY_IDLE_RESET_SEC;
    root.BabyPlum.REMINDER_HINT_DURATION_MS = api.REMINDER_HINT_DURATION_MS;
    root.BabyPlum.DRAG_SFX_COOLDOWN_MS = api.DRAG_SFX_COOLDOWN_MS;
    root.BabyPlum.DRAG_SFX_VOLUME_SCALE = api.DRAG_SFX_VOLUME_SCALE;
    root.BabyPlum.formatLocalHourKey = api.formatLocalHourKey;
    root.BabyPlum.formatHourLabel = api.formatHourLabel;
    root.BabyPlum.drawSedentaryThresholdSec = api.drawSedentaryThresholdSec;
    root.BabyPlum.shouldDelayAutoStartShow = api.shouldDelayAutoStartShow;
    root.BabyPlum.shouldPlayStartupFlute = api.shouldPlayStartupFlute;
    root.BabyPlum.shouldSkipReminderPresentation = api.shouldSkipReminderPresentation;
    root.BabyPlum.computeReminderHintAlpha = api.computeReminderHintAlpha;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const AUTOSTART_SHOW_DELAY_MS = 2500;
  const HOURLY_CHECK_INTERVAL_MS = 15000;
  const STARTUP_HOURLY_GRACE_MS = 60000;
  const SEDENTARY_MIN_SEC = 120 * 60; // 7200s (120 min)
  const SEDENTARY_MAX_SEC = 180 * 60; // 10800s (180 min)
  const SEDENTARY_IDLE_RESET_SEC = 300; // 5 min idle
  const REMINDER_HINT_DURATION_MS = 4000;
  const REMINDER_HINT_FADE_IN_MS = 220;
  const REMINDER_HINT_FADE_OUT_MS = 800;
  const DRAG_SFX_COOLDOWN_MS = 1200;
  const DRAG_SFX_VOLUME_SCALE = 0.75;
  const MAX_TICK_STEP_SEC = 60;

  function pad2(n) {
    return String(Math.max(0, Math.floor(n))).padStart(2, '0');
  }

  function toDate(dateOrMs) {
    if (dateOrMs instanceof Date) return dateOrMs;
    if (typeof dateOrMs === 'number' && Number.isFinite(dateOrMs)) return new Date(dateOrMs);
    return new Date();
  }

  /**
   * 格式化本地时间整点去重键：YYYY-MM-DD HH
   * @param {Date|number} [dateOrMs]
   * @returns {string}
   */
  function formatLocalHourKey(dateOrMs) {
    const d = toDate(dateOrMs);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}`;
  }

  /**
   * 格式化整点轻提示文案：HH:00
   * @param {Date|number} [dateOrMs]
   * @returns {string}
   */
  function formatHourLabel(dateOrMs) {
    const d = toDate(dateOrMs);
    return `${pad2(d.getHours())}:00`;
  }

  /**
   * 在 120~180 分钟（7200~10800 秒）间随机抽取久坐提醒阈值。
   * @param {() => number} [random=Math.random]
   * @returns {number}
   */
  function drawSedentaryThresholdSec(random = Math.random) {
    const raw = typeof random === 'function' ? Number(random()) : Math.random();
    const clamped = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0.5;
    const span = SEDENTARY_MAX_SEC - SEDENTARY_MIN_SEC;
    return Math.round(SEDENTARY_MIN_SEC + clamped * span);
  }

  /**
   * 仅当打包态且命令行参数包含 --autostart 时延迟 2500ms 入场。
   * @param {{ isPackaged?: boolean, argv?: string[] }} options
   * @returns {boolean}
   */
  function shouldDelayAutoStartShow(options = {}) {
    if (!options || !options.isPackaged) return false;
    const argv = Array.isArray(options.argv) ? options.argv : [];
    return argv.some((arg) => typeof arg === 'string' && arg.trim() === '--autostart');
  }

  /**
   * 判断启动溜溜笛是否允许触发（同一进程仅 1 次，静音/饶恕/测试禁用时跳过；兼容合并后的 autoStart 开关）。
   */
  function shouldPlayStartupFlute(ctx = {}) {
    if (!ctx || typeof ctx !== 'object') return false;
    const enabled =
      typeof ctx.startupFluteEnabled === 'boolean'
        ? ctx.startupFluteEnabled
        : typeof ctx.autoStart === 'boolean'
          ? ctx.autoStart
          : false;
    if (enabled !== true) return false;
    if (ctx.muted === true) return false;
    if (ctx.isSpared === true) return false;
    if (ctx.isPetVisible === false) return false;
    if (ctx.alreadyPlayed === true) return false;
    if (ctx.disableStartupSfx === true) return false;
    return true;
  }

  /**
   * 渲染层判断整点/久坐轻提醒是否需要静默跳过：
   * 全局静音、饶恕隐藏态、不可交互态或既有防遮挡全屏暂停态均直接静默跳过。
   */
  function shouldSkipReminderPresentation(ctx = {}) {
    if (!ctx || typeof ctx !== 'object') return true;
    if (ctx.muted === true) return true;
    if (ctx.isSpared === true) return true;
    if (ctx.isPetInteractive === false) return true;
    if (ctx.isPetVisible === false) return true;
    if (ctx.fullscreenPaused === true) return true;
    if (ctx.documentHidden === true) return true;
    return false;
  }

  /**
   * 计算 4000ms 头顶羊皮纸轻提示的平滑淡入/淡出透明度（0~1）。
   */
  function computeReminderHintAlpha(elapsedMs, durationMs = REMINDER_HINT_DURATION_MS) {
    if (!Number.isFinite(elapsedMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
    if (elapsedMs < 0 || elapsedMs >= durationMs) return 0;
    if (elapsedMs < REMINDER_HINT_FADE_IN_MS) {
      return Math.min(1, Math.max(0, elapsedMs / REMINDER_HINT_FADE_IN_MS));
    }
    const remaining = durationMs - elapsedMs;
    if (remaining < REMINDER_HINT_FADE_OUT_MS) {
      return Math.min(1, Math.max(0, remaining / REMINDER_HINT_FADE_OUT_MS));
    }
    return 1;
  }

  /**
   * 主进程整点报时与随机久坐调度器（纯时钟/空闲态注入，零 Electron 硬耦合）。
   */
  class ReminderScheduler {
    constructor(options = {}) {
      this._now = typeof options.now === 'function' ? options.now : () => Date.now();
      this._random = typeof options.random === 'function' ? options.random : Math.random;
      this._getSystemIdleTime =
        typeof options.getSystemIdleTime === 'function' ? options.getSystemIdleTime : () => 0;
      this._getConfig =
        typeof options.getConfig === 'function'
          ? options.getConfig
          : () => ({ hourlyChimeEnabled: true, sedentaryReminderEnabled: true });
      this._onHourly = typeof options.onHourly === 'function' ? options.onHourly : null;
      this._onSedentary = typeof options.onSedentary === 'function' ? options.onSedentary : null;

      const startMs = Number.isFinite(options.processStartedAtMs)
        ? options.processStartedAtMs
        : this._now();
      this._processStartedAtMs = startMs;
      this._lastTickMs = startMs;
      this._lastHourlyKey = null;
      this._sedentaryActiveSec = 0;
      this._sedentaryThresholdSec = drawSedentaryThresholdSec(this._random);
    }

    resetSedentary(_reason = 'reset') {
      this._sedentaryActiveSec = 0;
      this._sedentaryThresholdSec = drawSedentaryThresholdSec(this._random);
      return this._sedentaryThresholdSec;
    }

    /**
     * 休眠唤醒：同步刷新当前小时去重键防止补报过期整点，同时清零久坐活跃累计并重抽。
     */
    handleSystemResume(nowMs = this._now()) {
      const ts = Number.isFinite(nowMs) ? nowMs : this._now();
      this._lastHourlyKey = formatLocalHourKey(ts);
      this._lastTickMs = ts;
      this.resetSedentary('resume');
      return this.getState();
    }

    /**
     * 锁屏 / 解锁：清零久坐活跃累计并重抽随机阈值。
     */
    handleScreenLockOrUnlock(reason = 'lock-screen', nowMs = this._now()) {
      const ts = Number.isFinite(nowMs) ? nowMs : this._now();
      this._lastTickMs = ts;
      this.resetSedentary(reason);
      return this.getState();
    }

    tick(nowMs = this._now()) {
      const ts = Number.isFinite(nowMs) ? nowMs : this._now();
      const rawStepSec = (ts - this._lastTickMs) / 1000;
      const stepSec = Number.isFinite(rawStepSec) && rawStepSec > 0 ? Math.min(MAX_TICK_STEP_SEC, rawStepSec) : 0;
      this._lastTickMs = ts;

      const cfg = this._getConfig() || {};
      const hourlyEnabled = cfg.hourlyChimeEnabled !== false;
      const sedentaryEnabled = cfg.sedentaryReminderEnabled !== false;

      let hourlyFired = false;
      let sedentaryFired = false;
      let idleReset = false;

      // 1. 整点报时校验：minutes === 0、当前 YYYY-MM-DD HH 未触发过、且距启动 >= 60s
      const localDate = new Date(ts);
      const hourKey = formatLocalHourKey(localDate);
      if (
        hourlyEnabled &&
        localDate.getMinutes() === 0 &&
        ts - this._processStartedAtMs >= STARTUP_HOURLY_GRACE_MS &&
        this._lastHourlyKey !== hourKey
      ) {
        this._lastHourlyKey = hourKey;
        hourlyFired = true;
        if (this._onHourly) {
          this._onHourly({
            type: 'hourly',
            hourKey,
            label: formatHourLabel(localDate),
            timestamp: ts,
          });
        }
      }

      // 2. 随机久坐校验：系统空闲 >= 300s 自动清零重抽；连续活跃达到 120~180min 阈值派发并重抽
      let idleSec = 0;
      try {
        const rawIdle = Number(this._getSystemIdleTime());
        if (Number.isFinite(rawIdle) && rawIdle >= 0) {
          idleSec = rawIdle;
        }
      } catch (_error) {
        idleSec = 0;
      }

      if (idleSec >= SEDENTARY_IDLE_RESET_SEC) {
        this.resetSedentary('system-idle');
        idleReset = true;
      } else if (!sedentaryEnabled) {
        this._sedentaryActiveSec = 0;
      } else if (stepSec > 0) {
        this._sedentaryActiveSec += stepSec;
        if (this._sedentaryActiveSec >= this._sedentaryThresholdSec) {
          const activeSec = Math.round(this._sedentaryActiveSec);
          const thresholdSec = this._sedentaryThresholdSec;
          this.resetSedentary('triggered');
          sedentaryFired = true;
          if (this._onSedentary) {
            this._onSedentary({
              type: 'sedentary',
              label: '动一动~',
              activeSeconds: activeSec,
              thresholdSeconds: thresholdSec,
              timestamp: ts,
            });
          }
        }
      }

      return {
        hourlyFired,
        sedentaryFired,
        idleReset,
        activeSeconds: this._sedentaryActiveSec,
        thresholdSeconds: this._sedentaryThresholdSec,
        lastHourlyKey: this._lastHourlyKey,
      };
    }

    getState() {
      return {
        processStartedAtMs: this._processStartedAtMs,
        lastHourlyKey: this._lastHourlyKey,
        sedentaryActiveSec: this._sedentaryActiveSec,
        sedentaryThresholdSec: this._sedentaryThresholdSec,
        lastTickMs: this._lastTickMs,
      };
    }
  }

  /**
   * 拖拽叫声防抖控制器：仅在进入拖拽态瞬间触发，柔和系数 0.75 + 1200ms 冷却防叠音。
   */
  class DragSoundController {
    constructor(options = {}) {
      this._cooldownMs =
        Number.isFinite(options.cooldownMs) && options.cooldownMs >= 0
          ? options.cooldownMs
          : DRAG_SFX_COOLDOWN_MS;
      this._volumeScale =
        Number.isFinite(options.volumeScale) && options.volumeScale > 0 && options.volumeScale <= 1
          ? options.volumeScale
          : DRAG_SFX_VOLUME_SCALE;
      this._sfxName = typeof options.sfxName === 'string' && options.sfxName.length > 0 ? options.sfxName : 'flute';
      this._now =
        typeof options.now === 'function'
          ? options.now
          : () =>
              typeof performance !== 'undefined' && typeof performance.now === 'function'
                ? performance.now()
                : Date.now();
      this._lastPlayedAt = null;
      this._playedCount = 0;
    }

    tryPlay({ muted = false, playSfx = null, nowMs = this._now() } = {}) {
      if (muted === true) {
        return { played: false, reason: 'muted', volumeScale: this._volumeScale };
      }
      const ts = Number.isFinite(nowMs) ? nowMs : this._now();
      if (this._lastPlayedAt !== null && ts - this._lastPlayedAt < this._cooldownMs) {
        return { played: false, reason: 'cooldown', volumeScale: this._volumeScale };
      }
      let ok = false;
      if (typeof playSfx === 'function') {
        ok = Boolean(playSfx(this._sfxName, { volumeScale: this._volumeScale }));
      }
      if (ok) {
        this._lastPlayedAt = ts;
        this._playedCount += 1;
        return { played: true, reason: 'played', volumeScale: this._volumeScale };
      }
      return { played: false, reason: 'play_failed', volumeScale: this._volumeScale };
    }

    getStatus() {
      return {
        cooldownMs: this._cooldownMs,
        volumeScale: this._volumeScale,
        sfxName: this._sfxName,
        lastPlayedAt: this._lastPlayedAt,
        playedCount: this._playedCount,
      };
    }
  }

  return {
    AUTOSTART_SHOW_DELAY_MS,
    HOURLY_CHECK_INTERVAL_MS,
    STARTUP_HOURLY_GRACE_MS,
    SEDENTARY_MIN_SEC,
    SEDENTARY_MAX_SEC,
    SEDENTARY_IDLE_RESET_SEC,
    REMINDER_HINT_DURATION_MS,
    REMINDER_HINT_FADE_IN_MS,
    REMINDER_HINT_FADE_OUT_MS,
    DRAG_SFX_COOLDOWN_MS,
    DRAG_SFX_VOLUME_SCALE,
    formatLocalHourKey,
    formatHourLabel,
    drawSedentaryThresholdSec,
    shouldDelayAutoStartShow,
    shouldPlayStartupFlute,
    shouldSkipReminderPresentation,
    computeReminderHintAlpha,
    ReminderScheduler,
    DragSoundController,
  };
});
