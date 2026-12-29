/**
 * 糖梅宝宝桌宠 · 配置读写模块（M0）
 *
 * 职责：
 *   - 读取/保存配置，强制写入 schema_version: 1。
 *   - 以默认配置为 Schema 进行深合并：缺失字段补默认值，类型不符回退默认值，未知字段丢弃。
 *   - 配置文件缺失或 JSON 损坏时静默回退默认配置，绝不抛错阻断启动。
 *   - 通过注入 adapter 适配不同持久化介质（内存 / localStorage / config.json 文件）。
 *
 * 禁止：
 *   - 不直接依赖 Electron、DOM 或具体文件路径；不包含任何业务规则（如招式数值）。
 *
 * 运行环境：
 *   - Node.js：`const storage = require('./storage.js')`
 *   - 浏览器：`window.BabyPlum.Storage`
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.Storage = api.Storage;
    root.BabyPlum.storage = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_VERSION = 1;
  const DEEP_POCKETS_ITEM_ID = 416;
  const DEFAULT_PANEL_SIZE = 'small';
  const VALID_PANEL_SIZES = Object.freeze(['small', 'medium', 'large']);

  const DEFAULT_ECONOMY = Object.freeze({
    coins: 0,
    keys: 0,
    has_deep_pockets: false,
    xp: 0,
    level: 1,
    vitality: 80,
    fullness: 80,
    mood: 80,
    luck: 0,
    daily_luck: 0,
    daily_luck_date: '',
    last_checkin_date: '',
    checkin_streak: 0,
    total_coins_earned: 0,
    last_care_ts: 0,
  });

  const DEFAULT_BASEMENT = Object.freeze({
    collected_item_ids: Object.freeze([]),
    shop_unlocked_date: '',
    shop_date: '',
    shop_slots: Object.freeze([]),
    shop_restock_count: 0,
    shop_restock_broken: false,
    shop_restock_last_ts: 0,
    shop_restock_drops: Object.freeze([]),
    shop_pending_half_price: false,
    shopkeeper_variant: 0,
    free_treasure_open: false,
    treasure_last_open_ts: 0,
    quick_refresh_last_ts: 0,
    treasure_room: null,
    dice_room: null,
    last_dice_result: null,
  });

  const DEFAULT_POCKET_CODEX = Object.freeze({
    collected_tarot_ids: Object.freeze([]),
    collected_reverse_tarot_ids: Object.freeze([]),
    collected_pill_color_ids: Object.freeze([]),
    collected_pill_effect_ids: Object.freeze([]),
  });

  const DEFAULT_CONFIG = Object.freeze({
    schema_version: SCHEMA_VERSION,
    scale: 2,
    panel_size: DEFAULT_PANEL_SIZE,
    muted: false,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: null,
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: Object.freeze([]),
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });

  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function isPlainObject(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
  }

  function deepClone(value) {
    if (Array.isArray(value)) return value.map(deepClone);
    if (isPlainObject(value)) {
      const output = {};
      for (const key of Object.keys(value)) {
        if (UNSAFE_KEYS.has(key)) continue;
        output[key] = deepClone(value[key]);
      }
      return output;
    }
    return value;
  }

  /**
   * 按 defaults 的结构合并 incoming：
   *   - plain object 递归合并；
   *   - 数组 / 基本类型仅在类型匹配时采用 incoming，否则保留 defaults；
   *   - defaults 中值为 null 的字段视为“可空对象”：仅接受 null 或普通对象，其余类型回退 null；
   *   - defaults 中不存在的键一律丢弃（defaults 即 Schema）。
   * @param {object} defaults
   * @param {object} incoming
   * @returns {object}
   */
  function mergeWithDefaults(defaults, incoming) {
    const base = isPlainObject(defaults) ? defaults : {};
    const source = isPlainObject(incoming) ? incoming : {};
    const result = {};

    for (const key of Object.keys(base)) {
      const fallback = base[key];
      const hasIncoming = Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined;
      const value = hasIncoming ? source[key] : undefined;

      if (isPlainObject(fallback)) {
        result[key] = mergeWithDefaults(fallback, isPlainObject(value) ? value : {});
      } else if (Array.isArray(fallback)) {
        result[key] = Array.isArray(value) ? deepClone(value) : deepClone(fallback);
      } else if (fallback === null) {
        result[key] = hasIncoming && (value === null || isPlainObject(value)) ? deepClone(value) : null;
      } else if (typeof fallback === 'number') {
        result[key] = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
      } else if (typeof fallback === 'string') {
        result[key] = typeof value === 'string' ? value : fallback;
      } else if (typeof fallback === 'boolean') {
        result[key] = typeof value === 'boolean' ? value : fallback;
      } else {
        result[key] = hasIncoming ? deepClone(value) : deepClone(fallback);
      }
    }
    return result;
  }

  /**
   * 归一化任意输入（对象 / JSON 字符串 / 损坏数据）为合法的 V1 配置。
   * @param {*} raw
   * @param {object} [defaults]
   * @returns {object}
   */
  function normalizeConfig(raw, defaults = DEFAULT_CONFIG) {
    let source = raw;

    if (typeof raw === 'string') {
      try {
        source = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch (_error) {
        source = null;
      }
    }

    const merged = mergeWithDefaults(defaults, isPlainObject(source) ? source : {});
    if (
      Object.prototype.hasOwnProperty.call(merged, 'panel_size') &&
      !VALID_PANEL_SIZES.includes(merged.panel_size)
    ) {
      merged.panel_size = DEFAULT_PANEL_SIZE;
    }
    if (
      isPlainObject(merged.basement) &&
      Array.isArray(merged.basement.collected_item_ids) &&
      merged.basement.collected_item_ids.some((id) => Number(id) === DEEP_POCKETS_ITEM_ID) &&
      isPlainObject(merged.economy) &&
      typeof merged.economy.has_deep_pockets === 'boolean'
    ) {
      merged.economy.has_deep_pockets = true;
    }
    merged.schema_version = SCHEMA_VERSION;
    return merged;
  }

  /**
   * 判断非空 Schema 默认值描述的类型是否与补丁值兼容。
   */
  function isCompatibleValue(schemaValue, value) {
    if (Array.isArray(schemaValue)) return Array.isArray(value);
    if (typeof schemaValue === 'number') return typeof value === 'number' && Number.isFinite(value);
    if (typeof schemaValue === 'string') return typeof value === 'string';
    if (typeof schemaValue === 'boolean') return typeof value === 'boolean';
    return true;
  }

  /**
   * 合并“可空对象”（Schema 默认值为 null，如 position）的补丁：保留当前对象中未修改的键，
   * 新对象可从 null 创建；危险键（__proto__ / constructor / prototype）一律跳过。
   */
  function mergeNullableObject(currentValue, patchValue) {
    const result = isPlainObject(currentValue) ? deepClone(currentValue) : {};
    for (const key of Object.keys(patchValue)) {
      if (UNSAFE_KEYS.has(key)) continue;
      const value = patchValue[key];
      if (value === undefined) continue;
      if (isPlainObject(value) && isPlainObject(result[key])) {
        result[key] = mergeNullableObject(result[key], value);
      } else {
        result[key] = deepClone(value);
      }
    }
    return result;
  }

  /**
   * 将补丁合并到当前配置（用于 update）：
   *   - Schema 之外的键一律忽略（纵深防御，不进入中间结果）；
   *   - 补丁中类型不合法的字段直接忽略，保留当前值（不会把已有合法值重置为默认值）；
   *   - 普通对象递归合并；显式 null 仅允许清空 Schema 中可空（默认 null）的字段；
   *   - 可空对象与补丁对象受控合并，支持从 null 创建与局部更新；
   *   - 结果随后仍会经过默认值归一化与未知字段裁剪。
   * @param {object} current
   * @param {object} patch
   * @param {object} schema
   * @returns {object}
   */
  function applyPatch(current, patch, schema) {
    const base = isPlainObject(current) ? current : {};
    const source = isPlainObject(patch) ? patch : {};
    const result = deepClone(base);

    for (const key of Object.keys(source)) {
      if (UNSAFE_KEYS.has(key)) continue;
      if (!isPlainObject(schema) || !Object.prototype.hasOwnProperty.call(schema, key)) continue;

      const value = source[key];
      if (value === undefined) continue;

      const schemaValue = schema[key];
      const currentValue = result[key];

      if (schemaValue === null) {
        if (value === null) {
          result[key] = null;
        } else if (isPlainObject(value)) {
          result[key] = mergeNullableObject(currentValue, value);
        }
        continue;
      }

      if (value === null) continue;

      if (isPlainObject(schemaValue)) {
        if (!isPlainObject(value)) continue;
        result[key] = applyPatch(isPlainObject(currentValue) ? currentValue : {}, value, schemaValue);
        continue;
      }

      if (!isCompatibleValue(schemaValue, value)) continue;
      if (key === 'panel_size' && !VALID_PANEL_SIZES.includes(value)) continue;
      result[key] = deepClone(value);
    }
    return result;
  }

  /**
   * 内存适配器（测试 / 临时模式）。
   * @param {Object<string, string>} [initialData]
   */
  function createMemoryAdapter(initialData = {}) {
    const store = new Map(Object.entries(initialData));
    return {
      read(key) {
        return store.has(key) ? store.get(key) : null;
      },
      write(key, value) {
        store.set(key, String(value));
      },
      remove(key) {
        store.delete(key);
      },
    };
  }

  /**
   * Web Storage（localStorage）适配器，适用于渲染进程。
   * @param {Storage} webStorage
   * @param {string} [prefix]
   */
  function createWebStorageAdapter(webStorage, prefix = 'baby_plum_pet.') {
    if (
      !webStorage ||
      typeof webStorage.getItem !== 'function' ||
      typeof webStorage.setItem !== 'function' ||
      typeof webStorage.removeItem !== 'function'
    ) {
      throw new TypeError('storage: webStorage adapter requires getItem/setItem/removeItem');
    }
    return {
      read(key) {
        return webStorage.getItem(prefix + key);
      },
      write(key, value) {
        webStorage.setItem(prefix + key, String(value));
      },
      remove(key) {
        webStorage.removeItem(prefix + key);
      },
    };
  }

  /**
   * 文件适配器（仅 Node.js / Electron 主进程使用）：原子写入 config.json。
   * @param {object} fs   Node fs 模块
   * @param {object} path Node path 模块
   * @param {string} baseDir 配置目录（Electron 下通常为 app.getPath('userData')）
   */
  function createFileAdapter(fs, path, baseDir) {
    if (
      !fs ||
      typeof fs.readFileSync !== 'function' ||
      typeof fs.writeFileSync !== 'function' ||
      typeof fs.mkdirSync !== 'function' ||
      typeof fs.renameSync !== 'function'
    ) {
      throw new TypeError('storage: file adapter requires an fs module');
    }
    if (!path || typeof path.join !== 'function' || typeof path.dirname !== 'function') {
      throw new TypeError('storage: file adapter requires a path module');
    }
    if (typeof baseDir !== 'string' || baseDir.length === 0) {
      throw new TypeError('storage: file adapter requires a non-empty baseDir');
    }

    const resolvePath = (key) => path.join(baseDir, key);

    return {
      read(key) {
        try {
          return fs.readFileSync(resolvePath(key), 'utf8');
        } catch (error) {
          if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
          throw error;
        }
      },
      write(key, value) {
        const filePath = resolvePath(key);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tempPath = `${filePath}.tmp`;
        try {
          fs.writeFileSync(tempPath, String(value), 'utf8');
          fs.renameSync(tempPath, filePath);
        } catch (error) {
          // 写入或替换失败时清理残留临时文件，避免污染配置目录。
          try {
            if (typeof fs.unlinkSync === 'function') fs.unlinkSync(tempPath);
          } catch (_cleanupError) {
            /* 忽略清理失败，保留原始错误 */
          }
          throw error;
        }
      },
      remove(key) {
        try {
          fs.unlinkSync(resolvePath(key));
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error;
        }
      },
    };
  }

  class Storage {
    /**
     * @param {object} options
     * @param {{ read: (key: string) => (string|null), write: (key: string, value: string) => void, remove?: (key: string) => void }} options.adapter
     * @param {object} [options.defaults] 默认配置（同时作为 Schema）
     * @param {string} [options.key] 适配器内的存储键 / 文件名
     */
    constructor(options = {}) {
      const { adapter, defaults = DEFAULT_CONFIG, key = 'config.json' } = options;

      if (
        !adapter ||
        typeof adapter.read !== 'function' ||
        typeof adapter.write !== 'function'
      ) {
        throw new TypeError('Storage requires an adapter with read(key) and write(key, value)');
      }
      if (typeof key !== 'string' || key.length === 0) {
        throw new TypeError('Storage key must be a non-empty string');
      }
      if (!isPlainObject(defaults)) {
        throw new TypeError('Storage defaults must be a plain object');
      }

      this.adapter = adapter;
      this.key = key;
      this.defaults = normalizeConfig(defaults, defaults);
    }

    /**
     * 读取配置：损坏 / 缺失 / 读取异常时回退默认配置。
     * @returns {object}
     */
    load() {
      let raw = null;
      try {
        raw = this.adapter.read(this.key);
      } catch (_error) {
        raw = null;
      }
      return normalizeConfig(raw, this.defaults);
    }

    /**
     * 归一化并保存配置，返回实际落盘的对象。
     * 写入失败会向调用方抛出（由主进程决定重试或提示），不会静默丢配置。
     * @param {object} config
     * @returns {object}
     */
    save(config) {
      const normalized = normalizeConfig(config, this.defaults);
      this.adapter.write(this.key, `${JSON.stringify(normalized, null, 2)}\n`);
      return normalized;
    }

    /**
     * 读取 → 浅合并补丁（嵌套对象递归合并）→ 保存。
     * @param {object} patch
     * @returns {object}
     */
    update(patch) {
      const current = this.load();
      const patched = applyPatch(current, patch, this.defaults);
      return this.save(patched);
    }

    /**
     * 恢复默认配置并保存。
     * @returns {object}
     */
    reset() {
      return this.save(deepClone(this.defaults));
    }

    getDefaults() {
      return deepClone(this.defaults);
    }
  }

  return {
    SCHEMA_VERSION,
    DEFAULT_PANEL_SIZE,
    VALID_PANEL_SIZES,
    DEFAULT_ECONOMY,
    DEFAULT_BASEMENT,
    DEFAULT_POCKET_CODEX,
    DEFAULT_CONFIG,
    Storage,
    deepClone,
    mergeWithDefaults,
    normalizeConfig,
    createMemoryAdapter,
    createWebStorageAdapter,
    createFileAdapter,
  };
});
