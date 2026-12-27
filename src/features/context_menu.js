/**
 * 糖梅宝宝桌宠 · 动作指令与菜单控制器（M4 实现 + M5 扩展 4 皮肤/4 体型/自定义定时/招式触发）
 *
 * 单一职责：
 *   - 构建只读状态描述符（皮肤、1x/1.5x/2x/3x 体型、静音、定时、放过它/召回）。
 *   - 将来自独立控制面板、系统托盘或原生菜单的操作指令统一转换为 event_bus 消息。
 *
 * 禁止：
 *   - features/ 禁止直接操作 Canvas 或调用 main.js（也不得直接 require Electron），只能订阅 / 发布 event_bus.js。
 *   - 不直接改渲染器、不直接写配置文件、不直接退出进程。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.ContextMenu = api.ContextMenu;
    root.BabyPlum.VALID_SCALES = api.VALID_SCALES;
    root.BabyPlum.VALID_SKINS = api.VALID_SKINS;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VALID_SCALES = Object.freeze([1, 1.5, 2, 3]);
  const VALID_SKINS = Object.freeze(['classic', 'delirium', 'fruity', 'delirium_fruity']);
  const VALID_POMODORO_MODES = new Set(['test', '25m', '45m']);
  const VALID_SKILLS = new Set(['slam', 'spin', 'bounce']);

  function defaultNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class ContextMenu {
    /**
     * @param {object} options
     * @param {{ emit: Function }} options.eventBus
     * @param {() => number} [options.now]
     */
    constructor(options = {}) {
      const { eventBus, now = defaultNow } = options;
      if (!eventBus || typeof eventBus.emit !== 'function') {
        throw new TypeError('ContextMenu requires an eventBus with emit()');
      }
      this._eventBus = eventBus;
      this._now = typeof now === 'function' ? now : defaultNow;
    }

    /**
     * 构建菜单/面板所需的状态描述符（纯数据，不含任何 Electron/DOM 耦合）。
     */
    buildMenuDescriptor(state = {}) {
      const safeScale = VALID_SCALES.includes(state.scale) ? state.scale : 2;
      const safeSkin = VALID_SKINS.includes(state.skin) ? state.skin : 'classic';
      const safeMuted = typeof state.muted === 'boolean' ? state.muted : false;
      const pomo = state.pomodoroStatus && typeof state.pomodoroStatus === 'object' ? state.pomodoroStatus : {};
      return {
        scale: safeScale,
        skin: safeSkin,
        muted: safeMuted,
        isSpared: Boolean(state.isSpared),
        pomodoroRunning: Boolean(pomo.running),
        pomodoroMode: typeof pomo.mode === 'string' ? pomo.mode : null,
        pomodoroRemainingText: typeof pomo.formatted === 'string' ? pomo.formatted : '',
      };
    }

    /**
     * 将控制面板 / 托盘 / 原生菜单返回的操作指令转为 event_bus 广播。
     * @param {string} action
     * @param {*} [value]
     * @param {number} [timestamp]
     * @returns {boolean} 是否为已识别的合法动作
     */
    dispatchAction(action, value = null, timestamp = this._now()) {
      const ts = Number.isFinite(timestamp) ? timestamp : this._now();

      switch (action) {
        case 'scale:set': {
          const nextScale = Number(value);
          if (!VALID_SCALES.includes(nextScale)) return false;
          this._eventBus.emit('scale:change', { scale: nextScale, timestamp: ts });
          this._eventBus.emit('config:change_request', {
            patch: { scale: nextScale },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'skin:set': {
          if (typeof value !== 'string' || !VALID_SKINS.includes(value)) return false;
          this._eventBus.emit('skin:change', { skin: value, timestamp: ts });
          this._eventBus.emit('config:change_request', {
            patch: { skin: value },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'skill:trigger': {
          if (typeof value !== 'string' || !VALID_SKILLS.has(value)) return false;
          this._eventBus.emit('skill:trigger', { skill: value, timestamp: ts });
          return true;
        }

        case 'mute:set': {
          const muted = Boolean(value);
          this._eventBus.emit('config:change_request', {
            patch: { muted },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'volume:set': {
          const vol = Number(value);
          if (!Number.isFinite(vol)) return false;
          const clamped = Math.min(10, Math.max(0, Math.round(vol)));
          this._eventBus.emit('config:change_request', {
            patch: { sfx_volume: clamped },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'tears:set': {
          const tearsEnabled = Boolean(value);
          this._eventBus.emit('config:change_request', {
            patch: { tears_enabled: tearsEnabled },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'coin-drop:set': {
          const coinDropEnabled = Boolean(value);
          this._eventBus.emit('config:change_request', {
            patch: { coin_drop_enabled: coinDropEnabled },
            immediate: true,
            timestamp: ts,
          });
          return true;
        }

        case 'reminder:startupFluteEnabled': {
          this._eventBus.emit('reminder:config_sync', {
            key: 'startupFluteEnabled',
            value: Boolean(value),
            timestamp: ts,
          });
          return true;
        }

        case 'reminder:hourlyChimeEnabled': {
          this._eventBus.emit('reminder:config_sync', {
            key: 'hourlyChimeEnabled',
            value: Boolean(value),
            timestamp: ts,
          });
          return true;
        }

        case 'reminder:sedentaryReminderEnabled': {
          this._eventBus.emit('reminder:config_sync', {
            key: 'sedentaryReminderEnabled',
            value: Boolean(value),
            timestamp: ts,
          });
          return true;
        }

        case 'pomodoro:start': {
          if (typeof value !== 'string' || !VALID_POMODORO_MODES.has(value)) return false;
          this._eventBus.emit('pomodoro:start', { mode: value, timestamp: ts });
          return true;
        }

        case 'pomodoro:start-custom': {
          const minutes = Number(value);
          if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 180) return false;
          this._eventBus.emit('pomodoro:start', { mode: 'custom', minutes, timestamp: ts });
          return true;
        }

        case 'pomodoro:cancel':
          this._eventBus.emit('pomodoro:cancel', { timestamp: ts });
          return true;

        case 'flute:collapse':
          this._eventBus.emit('flute:collapse', { timestamp: ts });
          return true;

        case 'flute:summon':
          this._eventBus.emit('flute:summon', { reason: 'menu', timestamp: ts });
          return true;

        case 'hud:toggle': {
          const payload = { timestamp: ts };
          if (typeof value === 'boolean') payload.visible = value;
          this._eventBus.emit('hud:toggle', payload);
          return true;
        }

        case 'reset-position':
          this._eventBus.emit('tray:reset_position', { timestamp: ts });
          return true;

        case 'quit':
          this._eventBus.emit('app:quit_request', { timestamp: ts });
          return true;

        default:
          return false;
      }
    }
  }

  return {
    ContextMenu,
    VALID_SCALES,
    VALID_SKINS,
  };
});
