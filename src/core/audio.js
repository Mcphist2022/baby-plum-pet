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
    root.BabyPlum.DEFAULT_SFX_VOLUME = api.DEFAULT_SFX_VOLUME;
    root.BabyPlum.MIN_SFX_VOLUME = api.MIN_SFX_VOLUME;
    root.BabyPlum.MAX_SFX_VOLUME = api.MAX_SFX_VOLUME;
    root.BabyPlum.IDLE_WARMUP_THRESHOLD_MS = api.IDLE_WARMUP_THRESHOLD_MS;
    root.BabyPlum.SILENT_WARMUP_DURATION_MS = api.SILENT_WARMUP_DURATION_MS;
    root.BabyPlum.PENDING_RESUME_EXPIRE_MS = api.PENDING_RESUME_EXPIRE_MS;
    root.BabyPlum.WARMUP_COOLDOWN_MS = api.WARMUP_COOLDOWN_MS;
    root.BabyPlum.MAX_CONSECUTIVE_RESUME_FAILURES = api.MAX_CONSECUTIVE_RESUME_FAILURES;
    root.BabyPlum.DEFAULT_SLOT_GAINS = api.DEFAULT_SLOT_GAINS;
    root.BabyPlum.DEFAULT_SLOT_FALLBACKS = api.DEFAULT_SLOT_FALLBACKS;
    root.BabyPlum.DEFAULT_SLOT_VARIANTS = api.DEFAULT_SLOT_VARIANTS;
    root.BabyPlum.DEFAULT_SLOT_ALIASES = api.DEFAULT_SLOT_ALIASES;
    root.BabyPlum.normalizeSfxVolume = api.normalizeSfxVolume;
    root.BabyPlum.computeSfxGain = api.computeSfxGain;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SFX_VOLUME = 3;
  const MIN_SFX_VOLUME = 0;
  const MAX_SFX_VOLUME = 10;
  const IDLE_WARMUP_THRESHOLD_MS = 30000;
  const SILENT_WARMUP_DURATION_MS = 25;
  const PENDING_RESUME_EXPIRE_MS = 500;
  const WARMUP_COOLDOWN_MS = 5000;
  const MAX_CONSECUTIVE_RESUME_FAILURES = 2;

  /**
   * 全部 19 个 v1.0.2 扩展音效槽位的默认增益平衡表：
   *   - pickup_lucky 原版音频响度略轻于 pickup_penny_02，给予 1.25x 适度提亮保持清晰平衡；
   *   - bomb_explosion_0 / bomb_explosion_1 为经 sounds.xml 核实的原版 SOUND_BOSS1_EXPLOSIONS（id=182），
   *     给予 1.0x 基准增益并由 BombPool 温和缩放至 0.72，保留原版厚重爆破听感且不爆麦；
   *   - thumbs_up_amplified / thumbs_down_amplified / fart_mega 为大药丸强化音效，适度压制峰值防爆音；
   *   - 其余槽位明确登记基准增益，确保全链路零漏注册。
   */
  const DEFAULT_SLOT_GAINS = Object.freeze({
    pickup_lucky: 1.25,
    bomb_fuse_fizzle: 1.0,
    bomb_explosion_0: 1.0,
    bomb_explosion_1: 1.0,
    devil_card: 1.0,
    thumbs_up: 1.0,
    thumbs_down: 1.0,
    fart: 1.0,
    pill_gulp: 1.0,
    pill_vomit: 1.0,
    moms_random_pill: 1.0,
    card_flip_light: 1.0,
    card_flip_dark: 1.0,
    card_holy: 0.92,
    card_unholy: 0.92,
    pill_drop: 1.0,
    thumbs_up_amplified: 0.95,
    thumbs_down_amplified: 0.95,
    fart_mega: 0.85,
    defeat_splat: 1.0,
    defeat_0: 0.95,
    defeat_2: 0.95,
    heart_drop: 0.95,
    heart_red_pickup: 1.0,
    heart_soul_pickup: 0.92,
    key_drop: 1.0,
    key_pickup: 1.0,
    chest_drop: 1.15,
    chest_open: 1.0,
    pill_derp_0: 1.0,
    pill_derp_1: 1.0,
    pill_derp: 1.0,
    pill_teleport_1: 0.95,
    pill_teleport_2: 0.95,
    pill_teleport: 0.95,
    pill_battery_charge: 0.95,
    pill_powerup_spewer: 0.95,
    pill_powerup_spewer_amp: 0.9,
    baby_hurt_1: 0.95,
    baby_hurt_2: 0.95,
    baby_hurt: 0.95,
    meat_impact: 0.92,
    blood_bank_touched: 0.95,
    card_superholy: 0.92,
    card_choir: 0.92,
    card_death_mix: 0.92,
    black_heart_burst: 0.95,
    mom_evil_laugh: 0.92,
    red_lightning_burst: 0.92,
    rock_crumble: 0.95,
    bone_snap: 0.95,
    eden_glitch: 0.92,
  });

  /**
   * 逻辑槽位别名映射（零磁盘重复文件，复用到已导入的目标槽位，保留独立增益配置）：
   *   - heart_soul_pickup 直接复用 v102/sfx/card_holy.wav（SoundId 54 feedback/holy!.wav）。
   */
  const DEFAULT_SLOT_ALIASES = Object.freeze({
    heart_soul_pickup: 'card_holy',
  });

  /**
   * 同语义多变体随机轮播映射：播放逻辑槽位时在已加载的变体之间随机抽取其一；
   * 若扩展变体均未导入（如老用户 68 核心态），无缝回退至主槽位及 DEFAULT_SLOT_FALLBACKS。
   */
  const DEFAULT_SLOT_VARIANTS = Object.freeze({
    defeat: Object.freeze(['defeat_0', 'defeat_2']),
    pill_derp: Object.freeze(['pill_derp_0', 'pill_derp_1']),
    pill_teleport: Object.freeze(['pill_teleport_1', 'pill_teleport_2']),
    baby_hurt: Object.freeze(['baby_hurt_1', 'baby_hurt_2']),
  });

  /**
   * 扩展音效降级兜底映射：当扩展音效尚未导入或尚未解码就绪时，自动回退播放核心已有音效，避免有画无声。
   */
  const DEFAULT_SLOT_FALLBACKS = Object.freeze({
    pickup_lucky: Object.freeze(['penny_pickup']),
    bomb_explosion_0: Object.freeze(['bomb_explosion_1', 'explosion_strong1']),
    bomb_explosion_1: Object.freeze(['bomb_explosion_0', 'explosion_strong1']),
    card_flip_light: Object.freeze(['paper_in', 'book_page_turn']),
    card_flip_dark: Object.freeze(['devil_card', 'paper_out', 'book_page_turn']),
    card_holy: Object.freeze(['powerup_1', 'card_flip_light', 'paper_in']),
    card_unholy: Object.freeze(['devil_card', 'card_flip_dark', 'paper_out']),
    pill_drop: Object.freeze(['penny_drop']),
    thumbs_up_amplified: Object.freeze(['thumbs_up']),
    thumbs_down_amplified: Object.freeze(['thumbs_down']),
    fart_mega: Object.freeze(['fart']),
    defeat_splat: Object.freeze(['slam', 'bounce']),
    defeat_0: Object.freeze(['defeat_2', 'defeat', 'explosion_strong1', 'slam']),
    defeat_2: Object.freeze(['defeat_0', 'defeat', 'explosion_strong1', 'slam']),
    defeat: Object.freeze(['defeat_0', 'defeat_2', 'explosion_strong1', 'slam']),
    heart_drop: Object.freeze(['pill_drop', 'penny_drop']),
    heart_red_pickup: Object.freeze(['powerup_1', 'penny_pickup']),
    heart_soul_pickup: Object.freeze(['card_holy', 'powerup_1', 'paper_in']),
    key_drop: Object.freeze(['penny_drop']),
    key_pickup: Object.freeze(['penny_pickup', 'powerup_1']),
    chest_drop: Object.freeze(['penny_drop', 'key_drop']),
    chest_open: Object.freeze(['unlock', 'powerup_1']),
    pill_derp_0: Object.freeze(['pill_derp_1', 'beep']),
    pill_derp_1: Object.freeze(['pill_derp_0', 'beep']),
    pill_derp: Object.freeze(['pill_derp_0', 'pill_derp_1', 'beep']),
    pill_teleport_1: Object.freeze(['pill_teleport_2', 'smoke_01']),
    pill_teleport_2: Object.freeze(['pill_teleport_1', 'smoke_01']),
    pill_teleport: Object.freeze(['pill_teleport_1', 'pill_teleport_2', 'smoke_01']),
    pill_battery_charge: Object.freeze(['powerup_1', 'thumbs_up']),
    pill_powerup_spewer: Object.freeze(['powerup_1', 'thumbs_up']),
    pill_powerup_spewer_amp: Object.freeze(['pill_powerup_spewer', 'powerup_1', 'thumbs_up_amplified']),
    baby_hurt_1: Object.freeze(['baby_hurt_2', 'thumbs_down', 'defeat_splat']),
    baby_hurt_2: Object.freeze(['baby_hurt_1', 'thumbs_down', 'defeat_splat']),
    baby_hurt: Object.freeze(['baby_hurt_1', 'baby_hurt_2', 'thumbs_down', 'defeat_splat']),
    meat_impact: Object.freeze(['defeat_splat', 'slam']),
    blood_bank_touched: Object.freeze(['penny_drop', 'thumbs_down']),
    card_superholy: Object.freeze(['card_holy', 'powerup_1']),
    card_choir: Object.freeze(['card_holy', 'powerup_1']),
    card_death_mix: Object.freeze(['card_unholy', 'devil_card']),
    black_heart_burst: Object.freeze(['card_unholy', 'devil_card']),
    mom_evil_laugh: Object.freeze(['card_unholy', 'devil_card']),
    red_lightning_burst: Object.freeze(['card_unholy', 'devil_card']),
    rock_crumble: Object.freeze(['explosion_strong1', 'slam']),
    bone_snap: Object.freeze(['card_unholy', 'defeat_splat']),
    eden_glitch: Object.freeze(['d6_roll', 'card_unholy']),
  });

  function normalizeSfxVolume(value, fallback = DEFAULT_SFX_VOLUME) {
    const safeFallback =
      typeof fallback === 'number' && Number.isFinite(fallback)
        ? Math.min(MAX_SFX_VOLUME, Math.max(MIN_SFX_VOLUME, Math.round(fallback)))
        : DEFAULT_SFX_VOLUME;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return safeFallback;
    }
    return Math.min(MAX_SFX_VOLUME, Math.max(MIN_SFX_VOLUME, Math.round(value)));
  }

  /**
   * 柔和响度曲线：muted 或 0 档输出 0，其余档位按 (vol/10)^1.25 * 0.95（保留 3 位小数）压制原版 0 dBFS WAV。
   * @param {number} sfxVolume 0~10
   * @param {boolean} [muted=false]
   * @returns {number}
   */
  function computeSfxGain(sfxVolume, muted = false) {
    const vol = normalizeSfxVolume(sfxVolume, DEFAULT_SFX_VOLUME);
    if (Boolean(muted) || vol === 0) return 0;
    return Number((Math.pow(vol / 10, 1.25) * 0.95).toFixed(3));
  }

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
     * @param {boolean} [options.muted=false]
     * @param {number} [options.sfxVolume=3] 0~10 整数音效音量档位
     * @param {number} [options.volume] sfxVolume 别名
     */
    constructor(options = {}) {
      const {
        basePath = 'assets/sfx/',
        audioFactory = null,
        audioContextFactory = null,
        muted = false,
        sfxVolume,
        volume,
        slotGains = null,
        randomFn = null,
        now = null,
      } = options;

      this.basePath = basePath.endsWith('/') ? basePath : `${basePath}/`;
      this._audioFactory = typeof audioFactory === 'function' ? audioFactory : defaultAudioFactory;
      this._audioContextFactory =
        typeof audioContextFactory === 'function' ? audioContextFactory : defaultAudioContextFactory;
      this._randomFn = typeof randomFn === 'function' ? randomFn : Math.random;
      this._now = typeof now === 'function' ? now : () => Date.now();
      this._muted = Boolean(muted);
      const rawVolume = sfxVolume !== undefined ? sfxVolume : volume;
      this._sfxVolume = normalizeSfxVolume(rawVolume, DEFAULT_SFX_VOLUME);
      this._slotGains = Object.assign({}, DEFAULT_SLOT_GAINS, slotGains && typeof slotGains === 'object' ? slotGains : null);
      /** @type {Map<string, string>} */
      this._files = new Map();
      /** @type {Map<string, object>} */
      this._cache = new Map();
      /** @type {Map<string, number>} */
      this._playCounts = new Map();
      this._lastPlayedSlot = null;

      // Web Audio 低延迟预解码缓存、活跃节点追踪与首声恢复状态
      this._audioCtx = null;
      this._masterGain = null;
      /** @type {Map<string, ArrayBuffer>} */
      this._rawBuffers = new Map();
      /** @type {Map<string, any>} */
      this._decodedBuffers = new Map();
      /** @type {Set<any>} */
      this._activeSources = new Set();
      /** @type {Set<{ cancelled: boolean }>} */
      this._pendingResumePlays = new Set();
      this._lastSoundAtMs = 0;
      this._lastWarmupAtMs = 0;
      this._consecutiveResumeFailures = 0;
      this._rebuildingCtxPromise = null;
      this._ctxStateChangeHandler = null;
      this._ctxBound = null;
    }

    _detachContextStateListener(ctx) {
      if (!ctx || this._ctxBound !== ctx || !this._ctxStateChangeHandler) return;
      try {
        if (typeof ctx.removeEventListener === 'function') {
          ctx.removeEventListener('statechange', this._ctxStateChangeHandler);
        } else if (ctx.onstatechange === this._ctxStateChangeHandler) {
          ctx.onstatechange = null;
        }
      } catch (_error) {
        /* 静默兜底 */
      }
      this._ctxBound = null;
      this._ctxStateChangeHandler = null;
    }

    _attachContextStateListener(ctx) {
      this._detachContextStateListener(this._ctxBound);
      if (!ctx) return;
      const handler = () => {
        if (ctx !== this._audioCtx) return;
        if (ctx.state === 'running') {
          this._consecutiveResumeFailures = 0;
        } else if (ctx.state === 'closed') {
          const p = this._rebuildAudioContext('statechange-closed');
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      };
      try {
        if (typeof ctx.addEventListener === 'function') {
          ctx.addEventListener('statechange', handler);
          this._ctxBound = ctx;
          this._ctxStateChangeHandler = handler;
        } else if ('onstatechange' in ctx) {
          ctx.onstatechange = handler;
          this._ctxBound = ctx;
          this._ctxStateChangeHandler = handler;
        }
      } catch (_error) {
        /* 静默兜底 */
      }
    }

    _createAndBindAudioContext() {
      try {
        const ctx = this._audioContextFactory();
        if (!ctx || typeof ctx.createBufferSource !== 'function') return null;
        this._audioCtx = ctx;
        this._masterGain = null;
        if (typeof ctx.createGain === 'function' && ctx.destination) {
          const gain = ctx.createGain();
          gain.gain.value = this.getGain();
          gain.connect(ctx.destination);
          this._masterGain = gain;
        }
        this._attachContextStateListener(ctx);
        return this._audioCtx;
      } catch (_error) {
        return null;
      }
    }

    _rebuildAudioContext(_reason = 'rebuild') {
      if (this._rebuildingCtxPromise) return this._rebuildingCtxPromise;
      const promise = (async () => {
        const oldCtx = this._audioCtx;
        for (const token of this._pendingResumePlays) {
          token.cancelled = true;
        }
        this._pendingResumePlays.clear();

        for (const source of Array.from(this._activeSources)) {
          try {
            if (typeof source.stop === 'function') source.stop(0);
          } catch (_error) {
            /* 静默兜底 */
          }
          this._activeSources.delete(source);
        }

        this._detachContextStateListener(oldCtx);
        this._audioCtx = null;
        this._masterGain = null;
        this._decodedBuffers.clear();
        this._consecutiveResumeFailures = 0;

        if (oldCtx && oldCtx.state !== 'closed' && typeof oldCtx.close === 'function') {
          try {
            const closeRet = oldCtx.close();
            if (closeRet && typeof closeRet.then === 'function') {
              await closeRet.catch(() => {});
            }
          } catch (_error) {
            /* 旧上下文关闭失败静默兜底 */
          }
        }

        const nextCtx = this._createAndBindAudioContext();
        if (!nextCtx) return false;

        if (this._rawBuffers.size > 0) {
          const entries = Array.from(this._rawBuffers.entries());
          await Promise.all(
            entries.map(([name, ab]) => this._decodeBufferSafe(name, ab))
          );
        }
        return true;
      })().finally(() => {
        if (this._rebuildingCtxPromise === promise) {
          this._rebuildingCtxPromise = null;
        }
      });

      this._rebuildingCtxPromise = promise;
      return promise;
    }

    _recordResumeFailure(reason) {
      this._consecutiveResumeFailures += 1;
      if (this._consecutiveResumeFailures >= MAX_CONSECUTIVE_RESUME_FAILURES) {
        const p = this._rebuildAudioContext(reason || 'resume-failed');
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    }

    _ensureAudioContext() {
      if (this._audioCtx) {
        if (this._audioCtx.state === 'closed') {
          const p = this._rebuildAudioContext('ensure-closed');
          if (p && typeof p.catch === 'function') p.catch(() => {});
          return this._audioCtx && this._audioCtx.state !== 'closed' ? this._audioCtx : null;
        }
        return this._audioCtx;
      }
      return this._createAndBindAudioContext();
    }

    _applyOutputGain() {
      const gain = this.getGain();
      if (this._masterGain && this._masterGain.gain) {
        try {
          this._masterGain.gain.value = gain;
        } catch (_error) {
          /* 忽略 */
        }
      }
      for (const instance of this._cache.values()) {
        try {
          if (instance && typeof instance === 'object' && 'volume' in instance) {
            instance.volume = gain;
          }
        } catch (_error) {
          /* 部分 mock 实例只读或无 volume 属性时忽略 */
        }
      }
      return gain;
    }

    _trySilentWarmup(ctx, forceWarmup = false) {
      if (!ctx || ctx !== this._audioCtx || ctx.state !== 'running') return false;
      const nowMs = this._now();
      if (this._lastWarmupAtMs > 0 && nowMs - this._lastWarmupAtMs < WARMUP_COOLDOWN_MS) {
        return false;
      }
      const idleExceeded =
        this._lastSoundAtMs <= 0 || nowMs - this._lastSoundAtMs >= IDLE_WARMUP_THRESHOLD_MS;
      if (!forceWarmup && !idleExceeded) {
        return false;
      }
      if (typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') {
        return false;
      }
      try {
        const sampleRate =
          Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
        const frameCount = Math.max(1, Math.round((sampleRate * SILENT_WARMUP_DURATION_MS) / 1000));
        const silentBuffer = ctx.createBuffer(1, frameCount, sampleRate);
        const source = ctx.createBufferSource();
        source.buffer = silentBuffer;
        const target = ctx.destination || this._masterGain;
        if (target && typeof source.connect === 'function') {
          source.connect(target);
        }
        source.start(0);
        this._lastWarmupAtMs = nowMs;
        return true;
      } catch (_error) {
        return false;
      }
    }

    /**
     * 首次用户交互或系统唤醒时解锁 AudioContext，并在长闲置或 forceWarmup 时发送极短零采样静音预热。
     * 预热自带防抖冷却，且严禁污染 _playCounts 与 _lastPlayedSlot。
     * @param {{ forceWarmup?: boolean } | null} [options]
     */
    unlock(options = null) {
      const forceWarmup = Boolean(options && typeof options === 'object' && options.forceWarmup === true);
      const ctx =
        this._audioCtx ||
        (this._rawBuffers.size > 0 || this._decodedBuffers.size > 0 ? this._ensureAudioContext() : null);
      if (ctx && ctx.state === 'closed') {
        const p = this._rebuildAudioContext('unlock-closed');
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return false;
      }
      if (!ctx || typeof ctx.resume !== 'function') return false;
      try {
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
          const res = ctx.resume();
          if (res && typeof res.then === 'function') {
            res.then(
              () => {
                if (ctx !== this._audioCtx) return;
                this._consecutiveResumeFailures = 0;
                if (ctx.state === 'running') {
                  this._trySilentWarmup(ctx, forceWarmup);
                }
              },
              () => {
                if (ctx !== this._audioCtx) return;
                this._recordResumeFailure('unlock-resume-rejected');
              }
            );
          } else if (ctx.state === 'running') {
            this._consecutiveResumeFailures = 0;
            this._trySilentWarmup(ctx, forceWarmup);
          }
          return true;
        }
        if (ctx.state === 'running') {
          this._trySilentWarmup(ctx, forceWarmup);
        }
        return true;
      } catch (_error) {
        this._recordResumeFailure('unlock-resume-threw');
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
        if (!name) continue;
        // 热重载若某槽位变为空，清理旧缓存避免残留失效状态
        if (!entry || typeof entry !== 'object') {
          this._cache.delete(name);
          this._decodedBuffers.delete(name);
          this._rawBuffers.delete(name);
          this._files.delete(name);
          continue;
        }
        if (typeof entry.url === 'string' && entry.url.length > 0) {
          this.register(name, entry.url);
        }
        if (entry.dataBase64) {
          const ab = toArrayBuffer(entry.dataBase64);
          if (ab && ab.byteLength > 0) {
            // 热导入覆盖同名路径时强制失效旧缓存与旧解码缓冲，确保立刻使用新导入的 .wav
            this._cache.delete(name);
            this._decodedBuffers.delete(name);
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
      if (this._files.has(name) || this._decodedBuffers.has(name) || this._rawBuffers.has(name)) {
        return true;
      }
      const aliasTarget = DEFAULT_SLOT_ALIASES[name];
      if (aliasTarget && aliasTarget !== name) {
        return (
          this._files.has(aliasTarget) ||
          this._decodedBuffers.has(aliasTarget) ||
          this._rawBuffers.has(aliasTarget)
        );
      }
      return false;
    }

    getSlotGain(name) {
      if (typeof name !== 'string' || name.length === 0) return 1;
      const g = this._slotGains && this._slotGains[name];
      return typeof g === 'number' && Number.isFinite(g) && g >= 0 ? Math.min(2, g) : 1;
    }

    getPlayCount(name) {
      return this._playCounts.get(name) || 0;
    }

    getDecodedSlotInfo(name) {
      const buf = this._decodedBuffers.get(name) || null;
      const durationSec = buf && typeof buf.duration === 'number' && Number.isFinite(buf.duration) ? buf.duration : 0;
      return {
        hasFile: this._files.has(name),
        hasRawBuffer: this._rawBuffers.has(name),
        decoded: Boolean(buf && durationSec > 0),
        durationSec: Number(durationSec.toFixed(4)),
        slotGain: this.getSlotGain(name),
      };
    }

    getDecodedSlotStats(slotNames = null) {
      const names = Array.isArray(slotNames)
        ? slotNames
        : Array.from(new Set([...this._files.keys(), ...this._rawBuffers.keys(), ...this._decodedBuffers.keys()]));
      const out = {};
      for (let i = 0; i < names.length; i += 1) {
        out[names[i]] = this.getDecodedSlotInfo(names[i]);
      }
      return out;
    }

    isMuted() {
      return this._muted;
    }

    getVolume() {
      return this._sfxVolume;
    }

    getGain() {
      return computeSfxGain(this._sfxVolume, this._muted);
    }

    /**
     * 独立于 sfxVolume 控制静音开关（静音时不改写 sfxVolume 数值）。
     * @param {boolean} muted
     * @returns {boolean}
     */
    setMuted(muted) {
      const next = Boolean(muted);
      if (next && !this._muted) this.stopAll();
      this._muted = next;
      this._applyOutputGain();
      return this._muted;
    }

    /**
     * 设置 0~10 整数音效音量档位（独立于 muted 状态）。
     * @param {number} volume
     * @returns {number}
     */
    setVolume(volume) {
      const next = normalizeSfxVolume(volume, this._sfxVolume);
      const prevGain = this.getGain();
      this._sfxVolume = next;
      const nextGain = this.getGain();
      if (nextGain === 0 && prevGain > 0) {
        this.stopAll();
      }
      this._applyOutputGain();
      return this._sfxVolume;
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
        try {
          if ('volume' in instance) instance.volume = this.getGain();
        } catch (_volErr) {
          /* 忽略只读 volume */
        }
        this._cache.set(name, instance);
        return true;
      } catch (_error) {
        return false;
      }
    }

    _startDecodedSource(ctx, buffer, name, volumeScale = 1, gainSlotName = name) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const target = this._masterGain || ctx.destination;
      const baseScale =
        typeof volumeScale === 'number' && Number.isFinite(volumeScale)
          ? Math.min(2, Math.max(0, volumeScale))
          : 1;
      const combinedScale = Math.min(2, Math.max(0, baseScale * this.getSlotGain(gainSlotName)));
      if (
        Math.abs(combinedScale - 1) > 1e-4 &&
        target &&
        typeof ctx.createGain === 'function' &&
        typeof source.connect === 'function'
      ) {
        const localGain = ctx.createGain();
        if (localGain && localGain.gain) {
          localGain.gain.value = combinedScale;
        }
        source.connect(localGain);
        localGain.connect(target);
      } else if (target && typeof source.connect === 'function') {
        source.connect(target);
      }
      this._activeSources.add(source);
      source.onended = () => {
        this._activeSources.delete(source);
      };
      source.start(0);
      this._playCounts.set(name, (this._playCounts.get(name) || 0) + 1);
      this._lastPlayedSlot = name;
      this._lastSoundAtMs = this._now();
      return true;
    }

    _playDecodedBuffer(name, volumeScale = 1, gainSlotName = name) {
      const buffer = this._decodedBuffers.get(name);
      const ctx = this._audioCtx;
      if (!buffer || !ctx || typeof ctx.createBufferSource !== 'function') return false;

      if (ctx.state === 'closed') {
        const p = this._rebuildAudioContext('play-closed');
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return false;
      }

      try {
        if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
          if (typeof ctx.resume !== 'function') return false;
          const queuedAtMs = this._now();
          const res = ctx.resume();
          // 若底层实现已在 resume() 内同步切换至 running，立即起播保持同步语义；
          // 否则（真实 Chromium/Electron 异步唤醒）严格等待 resume() 结算后再起播并应用过期窗口。
          if (ctx.state === 'running') {
            if (res && typeof res.catch === 'function') res.catch(() => {});
            this._consecutiveResumeFailures = 0;
            return this._startDecodedSource(ctx, buffer, name, volumeScale, gainSlotName);
          }
          if (res && typeof res.then === 'function') {
            const token = { cancelled: false };
            this._pendingResumePlays.add(token);
            res.then(
              () => {
                this._pendingResumePlays.delete(token);
                if (ctx !== this._audioCtx) return;
                this._consecutiveResumeFailures = 0;
                if (token.cancelled || this._muted || this.getGain() <= 0) return;
                if (ctx.state !== 'running') return;
                if (this._now() - queuedAtMs > PENDING_RESUME_EXPIRE_MS) return;
                const liveBuf = this._decodedBuffers.get(name) || buffer;
                if (!liveBuf) return;
                try {
                  this._startDecodedSource(ctx, liveBuf, name, volumeScale, gainSlotName);
                } catch (_startErr) {
                  /* 静默兜底 */
                }
              },
              () => {
                this._pendingResumePlays.delete(token);
                if (ctx !== this._audioCtx) return;
                this._recordResumeFailure('play-resume-rejected');
              }
            );
            return true;
          }
          return false;
        }

        return this._startDecodedSource(ctx, buffer, name, volumeScale, gainSlotName);
      } catch (_error) {
        return false;
      }
    }

    _collectFallbackSlots(name, options = null) {
      const candidates = [];
      const seen = new Set([name]);
      const push = (slot) => {
        if (typeof slot === 'string' && slot.length > 0 && !seen.has(slot)) {
          seen.add(slot);
          candidates.push(slot);
        }
      };
      if (options && typeof options === 'object') {
        if (typeof options.fallback === 'string') {
          push(options.fallback);
        } else if (Array.isArray(options.fallback)) {
          for (let i = 0; i < options.fallback.length; i += 1) push(options.fallback[i]);
        }
      }
      const defaults = DEFAULT_SLOT_FALLBACKS[name];
      if (Array.isArray(defaults)) {
        for (let i = 0; i < defaults.length; i += 1) push(defaults[i]);
      }
      return candidates;
    }

    _playHtmlFallback(name, effectiveGain) {
      if (!this._files.has(name)) return false;
      try {
        let instance = this._cache.get(name);
        if (!instance) {
          if (!this.preload(name)) return false;
          instance = this._cache.get(name);
        }
        if (!instance || typeof instance.play !== 'function') return false;

        try {
          if ('volume' in instance) instance.volume = effectiveGain;
        } catch (_volErr) {
          /* 忽略只读 volume */
        }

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
        this._playCounts.set(name, (this._playCounts.get(name) || 0) + 1);
        this._lastPlayedSlot = name;
        this._lastSoundAtMs = this._now();
        return true;
      } catch (_error) {
        return false;
      }
    }

    getLastPlayedSlot() {
      return this._lastPlayedSlot;
    }

    _rand01() {
      const raw = Number(this._randomFn());
      if (!Number.isFinite(raw)) return 0;
      return Math.min(0.999999, Math.max(0, raw));
    }

    /**
     * 播放音效。加载 / 播放路径的任何同步失败都静默返回 false，绝不抛出异常。
     * 若主槽位注册了变体组（如 defeat -> defeat_0 / defeat_2），优先在可用变体中随机轮播；
     * 若主槽位尚未解码就绪或缺失，自动按 DEFAULT_SLOT_FALLBACKS / options.fallback 回退到可用槽位。
     * 成功调用实例的 play() 即返回 true；其返回的 rejected Promise 会在内部吞掉。
     * @param {string} name
     * @param {{ volumeScale?: number, fallback?: string | string[] }} [options]
     * @returns {boolean} 是否成功发起播放
     */
    play(name, options = null) {
      const gain = this.getGain();
      const volumeScale =
        options && typeof options === 'object' && typeof options.volumeScale === 'number' && Number.isFinite(options.volumeScale)
          ? Math.min(2, Math.max(0, options.volumeScale))
          : 1;
      if (this._muted || gain <= 0 || volumeScale <= 0) return false;

      // 0. 变体组随机轮播（如 defeat 在已加载的 defeat_0 / defeat_2 之间随机二选一）
      const variants = DEFAULT_SLOT_VARIANTS[name];
      if (Array.isArray(variants) && variants.length > 0) {
        const decodedVariants = variants.filter((v) => this._decodedBuffers.has(v));
        const fileVariants = variants.filter((v) => this._files.has(v));
        const pool = decodedVariants.length > 0 ? decodedVariants : fileVariants;
        if (pool.length > 0) {
          const startIdx = Math.floor(this._rand01() * pool.length);
          for (let offset = 0; offset < pool.length; offset += 1) {
            const candidate = pool[(startIdx + offset) % pool.length];
            const candGain = Math.min(1, Math.max(0, gain * volumeScale * this.getSlotGain(candidate)));
            if (candGain <= 0) continue;
            if (this._decodedBuffers.has(candidate) && this._playDecodedBuffer(candidate, volumeScale)) {
              return true;
            }
            if (this._playHtmlFallback(candidate, candGain)) {
              return true;
            }
          }
        }
      }

      const slotGain = this.getSlotGain(name);
      const effectiveGain = Math.min(1, Math.max(0, gain * volumeScale * slotGain));
      if (effectiveGain <= 0) return false;

      // 1. 主槽位已预解码 Web Audio Buffer -> 零延迟播放
      if (this._decodedBuffers.has(name)) {
        if (this._playDecodedBuffer(name, volumeScale, name)) return true;
      }

      // 1.5 逻辑别名路由（零磁盘重复文件，保留独立槽位增益，如 heart_soul_pickup -> card_holy）
      const aliasTarget = DEFAULT_SLOT_ALIASES[name];
      if (aliasTarget && aliasTarget !== name) {
        if (this._decodedBuffers.has(aliasTarget)) {
          if (this._playDecodedBuffer(aliasTarget, volumeScale, name)) return true;
        }
        if (this._playHtmlFallback(aliasTarget, effectiveGain)) {
          return true;
        }
      }

      const fallbacks = this._collectFallbackSlots(name, options);

      // 2. 若已启用 Web Audio 且主槽位尚未解码就绪，优先回退到已解码的核心兜底槽位（如 pickup_lucky -> penny_pickup）
      if (this._audioCtx && fallbacks.length > 0) {
        for (let i = 0; i < fallbacks.length; i += 1) {
          const fb = fallbacks[i];
          if (this._decodedBuffers.has(fb) && this._playDecodedBuffer(fb, volumeScale)) {
            return true;
          }
        }
      }

      // 3. 回退主槽位 HTMLAudioElement / 注入工厂
      if (this._playHtmlFallback(name, effectiveGain)) {
        return true;
      }

      // 4. 依次尝试降级兜底槽位（Web Audio -> HTMLAudio）
      for (let i = 0; i < fallbacks.length; i += 1) {
        const fb = fallbacks[i];
        const fbGain = Math.min(1, Math.max(0, gain * volumeScale * this.getSlotGain(fb)));
        if (fbGain <= 0) continue;
        if (this._decodedBuffers.has(fb) && this._playDecodedBuffer(fb, volumeScale)) {
          return true;
        }
        if (this._playHtmlFallback(fb, fbGain)) {
          return true;
        }
      }

      return false;
    }

    /**
     * 停止全部已缓存音效与活跃 Web Audio 节点并复位进度；逐个兜底，绝不抛错。
     */
    stopAll() {
      for (const token of this._pendingResumePlays) {
        token.cancelled = true;
      }
      this._pendingResumePlays.clear();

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

  return {
    DEFAULT_SFX_VOLUME,
    MIN_SFX_VOLUME,
    MAX_SFX_VOLUME,
    IDLE_WARMUP_THRESHOLD_MS,
    SILENT_WARMUP_DURATION_MS,
    PENDING_RESUME_EXPIRE_MS,
    WARMUP_COOLDOWN_MS,
    MAX_CONSECUTIVE_RESUME_FAILURES,
    DEFAULT_SLOT_GAINS,
    DEFAULT_SLOT_FALLBACKS,
    DEFAULT_SLOT_VARIANTS,
    DEFAULT_SLOT_ALIASES,
    normalizeSfxVolume,
    computeSfxGain,
    AudioManager,
    audio,
  };
});
