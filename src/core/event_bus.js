/**
 * 糖梅宝宝桌宠 · 轻量级发布/订阅事件总线（M0）
 *
 * 职责：
 *   - 提供 on / once / off / emit 与退订函数，作为模块间唯一的通信通道。
 *   - 对单个监听器的异常做隔离，保证一个模块出错不会拖垮其余订阅者。
 *   - 不感知任何业务事件名、DOM、Canvas 或 Electron API。
 *
 * 运行环境：
 *   - Node.js：`const { EventBus, eventBus } = require('./event_bus.js')`
 *   - 浏览器：`window.BabyPlum.EventBus` / `window.BabyPlum.eventBus`
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.EventBus = api.EventBus;
    root.BabyPlum.eventBus = api.eventBus;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  class EventBus {
    constructor() {
      /** @type {Map<string, Set<Function>>} */
      this._listeners = new Map();
    }

    _assertEvent(event) {
      if (typeof event !== 'string' || event.length === 0) {
        throw new TypeError('event_bus: event must be a non-empty string');
      }
    }

    _assertListener(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('event_bus: listener must be a function');
      }
    }

    /**
     * 订阅事件。返回退订函数，调用后等价于 off(event, listener)。
     * @param {string} event
     * @param {Function} listener
     * @returns {() => void}
     */
    on(event, listener) {
      this._assertEvent(event);
      this._assertListener(listener);

      let set = this._listeners.get(event);
      if (!set) {
        set = new Set();
        this._listeners.set(event, set);
      }
      set.add(listener);

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        this.off(event, listener);
      };
    }

    /**
     * 订阅一次；触发前自动退订。
     * @param {string} event
     * @param {Function} listener
     * @returns {() => void}
     */
    once(event, listener) {
      this._assertEvent(event);
      this._assertListener(listener);

      const wrapper = (payload) => {
        this.off(event, wrapper);
        listener(payload);
      };
      return this.on(event, wrapper);
    }

    /**
     * 退订。
     *   off(event, listener) —— 移除单个监听器
     *   off(event)           —— 移除该事件的全部监听器
     *   off()                —— 移除全部监听器
     * @param {string} [event]
     * @param {Function} [listener]
     * @returns {EventBus}
     */
    off(event, listener) {
      if (event === undefined) {
        this._listeners.clear();
        return this;
      }
      this._assertEvent(event);
      if (listener !== undefined) this._assertListener(listener);

      const set = this._listeners.get(event);
      if (!set) return this;

      if (listener === undefined) {
        this._listeners.delete(event);
        return this;
      }

      set.delete(listener);
      if (set.size === 0) this._listeners.delete(event);
      return this;
    }

    /**
     * 同步广播事件。监听器抛出的异常会被捕获并记录，不阻断其余监听器。
     * 派发期间被退订的监听器不会再被调用；派发期间新增的监听器从下一次 emit 起生效。
     * @param {string} event
     * @param {*} [payload]
     * @returns {number} 实际成功执行的监听器数量
     */
    emit(event, payload) {
      this._assertEvent(event);

      const set = this._listeners.get(event);
      if (!set || set.size === 0) return 0;

      const snapshot = Array.from(set);
      let delivered = 0;

      for (const listener of snapshot) {
        if (!set.has(listener)) continue;
        try {
          listener(payload);
          delivered += 1;
        } catch (error) {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error(`[event_bus] listener failed for "${event}":`, error);
          }
        }
      }
      return delivered;
    }

    /**
     * @param {string} event
     * @returns {number}
     */
    listenerCount(event) {
      const set = this._listeners.get(event);
      return set ? set.size : 0;
    }

    /**
     * @returns {string[]}
     */
    eventNames() {
      return Array.from(this._listeners.keys());
    }

    clear() {
      this._listeners.clear();
    }
  }

  // 渲染进程共享单例；测试与隔离场景请直接 new EventBus()。
  const eventBus = new EventBus();

  return { EventBus, eventBus };
});
