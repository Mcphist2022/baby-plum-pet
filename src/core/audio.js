/**
 * 糖梅宝宝桌宠 · 低延迟音效模块（M0 占位升级为 M4 Web Audio + HTMLAudio 双轨低延迟实现）
 *
 * 职责：
 *   - 维护音效名 → 文件名 / 内存 AudioBuffer 映射；支持并发叠音不截断与首次交互自动 resume() 解锁音频策略。
 *   - 加载 / 播放路径永不抛错：未注册、静音、缺文件、解码失败、工厂异常、返回无效实例、play() 同步抛错均静默返回 false；
 *     一旦成功发起播放即返回 true，play() 返回的 rejected Promise 在内部吞掉，不产生未处理 Promise 拒绝。
 *   - 支持静音切换；静音时立即停止正在播放的音效并复位进度。
 *   - register / registerAll 的非法参数属于编程错误，抛 TypeError（不属于加载 / 播放路径）。
 *
 * 禁止：
 *   - 不感知招式、状态机或任何业务语义（音效名由调用方通过 data/skills.json 等配置决定）。
 *   - 不直接依赖 Electron；默认在浏览器优先使用预解码 Web Audio，缺席时回退全局 Audio。
 *
 * 运行环境：
 *   - Node.js：`const { AudioManager, audio } = require('./audio.js')`
 *   - 浏览器：`window.BabyPlum.AudioManager` / `window.BabyPlum.audio`
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.AudioManager = api.AudioManager;
    root.BabyPlum.audio = api.audio;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function defaultAudioFactory(src) {
    if (typeof Audio === 'undefined') return null;
    return new Audio(src);
  }

  function defaultAudioContextFactory() {
    const Ctor =
      typeof globalThis !== 'undefined'
        ? globalThis.AudioContext || globalThis.webkitAudioContext
        : null;
    if (typeof Ctor !== 'function') return null;
    return new Ctor();
  }

  function isDirectSrc(fileName) {
    return /^(?:https?:|file:|data:|blob:|\.?\/)/i.test(fileName);
  }

  function base64ToArrayBuffer(base64) {
    if (typeof base64 !== 'string' || base64.length === 0) return null;
    try {
      if (typeof atob === 'function') {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
      }
      if (typeof Buffer === 'function') {
        const buf = Buffer.from(base64, 'base64');
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      }
    } catch (_error) {
      return null;
    }
    return null;
  }

  function toArrayBuffer(raw) {
    if (!raw) return null;
    if (raw instanceof ArrayBuffer) return raw.slice(0);
    if (ArrayBuffer.isView(raw)) {
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    }
    if (typeof raw === 'string') {
      return base64ToArrayBuffer(raw);
    }
    return null;
  }

  class AudioManager {
    /**
     * @param {object} [options]
     * @param {string} [options.basePath='assets/sfx/'] 音效目录前缀
     * @param {(src: string) => object|null} [options.audioFactory] 音频实例工厂（需提供 play()）
     * @param {() => object|null} [options.audioContextFactory] Web Audio Context 工厂（低延迟模式）
     * @param {boolean} [options.muted=true]
     */
    constructor(options = {}) {
      const {
        basePath = 'assets/sfx/',
        audioFactory = null,
        audioContextFactory = null,
        muted = true,
      } = options;

      this.basePath = basePath.endsWith('/') ? basePath : `${basePath}/`;
      this._audioFactory = typeof audioFactory === 'function' ? audioFactory : defaultAudioFactory;
      this._audioContextFactory =
        typeof audioContextFactory === 'function' ? audioContextFactory : defaultAudioContextFactory;
      this._muted = Boolean(muted);
      /** @type {Map<string, string>} */
      this._files = new Map();
      /** @type {Map<string, object>} */
      this._cache = new Map();

      // Web Audio 低延迟预解码缓存与活跃节点追踪
      this._audioCtx = null;
      this._masterGain = null;
      /** @type {Map<string, ArrayBuffer>} */
      this._rawBuffers = new Map();
      /** @type {Map<string, any>} */
      this._decodedBuffers = new Map();
      /** @type {Set<any>} */
      this._activeSources = new Set();
    }

    _ensureAudioContext() {
      if (this._audioCtx) return this._audioCtx;
      try {
        const ctx = this._audioContextFactory();
        if (!ctx || typeof ctx.createBufferSource !== 'function') return null;
        this._audioCtx = ctx;
        if (typeof ctx.createGain === 'function' && ctx.destination) {
          const gain = ctx.createGain();
          gain.gain.value = this._muted ? 0 : 1;
          gain.connect(ctx.destination);
          this._masterGain = gain;
        }
        return this._audioCtx;
      } catch (_error) {
        return null;
      }
    }

    /**
     * 首次用户交互时尝试解锁 AudioContext（被策略拦截或无上下文时静默忽略）。
     */
    unlock() {
      const ctx = this._audioCtx || (this._rawBuffers.size > 0 || this._decodedBuffers.size > 0 ? this._ensureAudioContext() : null);
      if (!ctx || typeof ctx.resume !== 'function') return false;
      try {
        if (ctx.state === 'suspended') {
          const res = ctx.resume();
          if (res && typeof res.catch === 'function') res.catch(() => {});
        }
        return true;
      } catch (_error) {
        return false;
      }
    }

    /**
     * 注册单个音效（仅登记文件名，不触发加载）。
     * 同名音效重新注册为不同文件时，自动失效旧缓存实例。
     * @param {string} name
     * @param {string} fileName
     * @returns {AudioManager}
     */
    register(name, fileName) {
      if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError('audio: name must be a non-empty string');
      }
      if (typeof fileName !== 'string' || fileName.length === 0) {
        throw new TypeError('audio: fileName must be a non-empty string');
      }
      if (this._files.get(name) !== fileName) {
        this._cache.delete(name);
        this._decodedBuffers.delete(name);
        this._rawBuffers.delete(name);
      }
      this._files.set(name, fileName);
      return this;
    }

    /**
     * 批量注册音效。
     * @param {Object<string, string>} manifest
     * @returns {AudioManager}
     */
    registerAll(manifest) {
      if (!manifest || typeof manifest !== 'object') return this;
      for (const [name, fileName] of Object.entries(manifest)) {
        this.register(name, fileName);
      }
      return this;
    }

    /**
     * 一次性装载主进程扫描下发的音频资源包（支持缺槽位 null 静默跳过 + Web Audio 低延迟预解码）。
     * @param {Object<string, { url?: string, dataBase64?: string } | null> | null} sfxBundle
     * @returns {Promise<string[]>} 成功就绪的槽位列表
     */
    async preloadFromBundle(sfxBundle) {
      const ready = [];
      if (!sfxBundle || typeof sfxBundle !== 'object') return ready;

      const tasks = [];
      for (const [name, entry] of Object.entries(sfxBundle)) {
        if (!name || !entry || typeof entry !== 'object') continue;
        if (typeof entry.url === 'string' && entry.url.length > 0) {
          this.register(name, entry.url);
        }
        if (entry.dataBase64) {
          const ab = toArrayBuffer(entry.dataBase64);
          if (ab && ab.byteLength > 0) {
            this._rawBuffers.set(name, ab);
            tasks.push(
              this._decodeBufferSafe(name, ab).then((ok) => {
                if (ok) ready.push(name);
              })
            );
          }
        }
      }

      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
      return ready;
    }

    async _decodeBufferSafe(name, arrayBuffer) {
      const ctx = this._ensureAudioContext();
      if (!ctx || typeof ctx.decodeAudioData !== 'function') return false;
      try {
        const copy = arrayBuffer.slice(0);
        const decoded = await new Promise((resolve) => {
          let settled = false;
          const done = (val) => {
            if (settled) return;
            settled = true;
            resolve(val || null);
          };
          try {
            const ret = ctx.decodeAudioData(
              copy,
              (buf) => done(buf),
              () => done(null)
            );
            if (ret && typeof ret.then === 'function') {
              ret.then(done, () => done(null));
            }
          } catch (_err) {
            done(null);
          }
        });
        if (decoded) {
          this._decodedBuffers.set(name, decoded);
          return true;
        }
      } catch (_error) {
        /* 解码失败静默兜底 */
      }
      return false;
    }

    has(name) {
      return this._files.has(name) || this._decodedBuffers.has(name) || this._rawBuffers.has(name);
    }

    isMuted() {
      return this._muted;
    }

    /**
     * @param {boolean} muted
     * @returns {boolean}
     */
    setMuted(muted) {
      const next = Boolean(muted);
      if (next && !this._muted) this.stopAll();
      this._muted = next;
      if (this._masterGain && this._masterGain.gain) {
        try {
          this._masterGain.gain.value = next ? 0 : 1;
        } catch (_error) {
          /* 忽略 */
        }
      }
      return this._muted;
    }

    /**
     * 预创建音频实例。缺文件 / 工厂异常时静默返回 false。
     * @param {string} name
     * @returns {boolean}
     */
    preload(name) {
      if (this._decodedBuffers.has(name)) return true;
      if (!this._files.has(name)) return false;
      if (this._cache.has(name)) return true;

      const fileName = this._files.get(name);
      const src = isDirectSrc(fileName) ? fileName : `${this.basePath}${fileName}`;
      try {
        const instance = this._audioFactory(src);
        if (!instance || typeof instance.play !== 'function') return false;
        this._cache.set(name, instance);
        return true;
      } catch (_error) {
        return false;
      }
    }

    _playDecodedBuffer(name) {
      const buffer = this._decodedBuffers.get(name);
      const ctx = this._audioCtx;
      if (!buffer || !ctx || typeof ctx.createBufferSource !== 'function') return false;

      try {
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          const res = ctx.resume();
          if (res && typeof res.catch === 'function') res.catch(() => {});
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const target = this._masterGain || ctx.destination;
        if (target && typeof source.connect === 'function') {
          source.connect(target);
        }
        this._activeSources.add(source);
        source.onended = () => {
          this._activeSources.delete(source);
        };
        source.start(0);
        return true;
      } catch (_error) {
        return false;
      }
    }

    /**
     * 播放音效。加载 / 播放路径的任何同步失败都静默返回 false，绝不抛出异常。
     * 成功调用实例的 play() 即返回 true；其返回的 rejected Promise 会在内部吞掉。
     * @param {string} name
     * @returns {boolean} 是否成功发起播放
     */
    play(name) {
      if (this._muted) return false;

      // 1. 优先走预解码 Web Audio Buffer（并发叠音零延迟）
      if (this._decodedBuffers.has(name)) {
        if (this._playDecodedBuffer(name)) return true;
      }

      if (!this._files.has(name)) return false;

      // 2. 回退 HTMLAudioElement / 注入工厂
      try {
        let instance = this._cache.get(name);
        if (!instance) {
          if (!this.preload(name)) return false;
          instance = this._cache.get(name);
        }
        if (!instance || typeof instance.play !== 'function') return false;

        try {
          if (typeof instance.currentTime === 'number' && instance.currentTime > 0 && instance.paused === false) {
            instance.currentTime = 0;
          }
        } catch (_seekErr) {
          /* 部分 mock 实例只读或不支持重设进度时忽略 */
        }

        const result = instance.play();
        // 浏览器 / Electron 的 HTMLAudioElement.play() 返回 Promise；缺文件时 rejection 必须吞掉。
        if (result && typeof result.catch === 'function') {
          result.catch(() => {});
        }
        return true;
      } catch (_error) {
        return false;
      }
    }

    /**
     * 停止全部已缓存音效与活跃 Web Audio 节点并复位进度；逐个兜底，绝不抛错。
     */
    stopAll() {
      for (const source of Array.from(this._activeSources)) {
        try {
          if (typeof source.stop === 'function') source.stop(0);
        } catch (_error) {
          /* 静默兜底 */
        }
        this._activeSources.delete(source);
      }

      for (const instance of this._cache.values()) {
        try {
          if (typeof instance.pause === 'function') instance.pause();
          if ('currentTime' in instance) instance.currentTime = 0;
        } catch (_error) {
          /* 静默兜底 */
        }
      }
    }

    clear() {
      this.stopAll();
      this._cache.clear();
      this._files.clear();
      this._rawBuffers.clear();
      this._decodedBuffers.clear();
    }
  }

  // 默认单例未注册任何音效：assets/sfx/ 为空时 play() 全部静默返回 false。
  const audio = new AudioManager();

  return { AudioManager, audio };
});
