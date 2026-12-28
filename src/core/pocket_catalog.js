/**
 * 糖梅宝宝桌宠 · v1.0.2 口袋图鉴（塔罗牌正/逆位 + 13 色药丸 + 50 药丸效果）只读加载器
 *
 * 单一职责：
 *   - 只读解析外置资产 `v102/pocket/pocket_catalog.json`，输出不可变图鉴结构供主进程与面板/桌面实体消费。
 *   - 当老用户（仅含 68 项核心素材、尚未补全 v1.0.2 扩展素材）启动时，缺失或损坏文件一律优雅返回 `null`
 *     （`loadPocketCatalogStatus` 返回 `{ ready: false, catalog: null }`），严禁抛错或阻塞启动。
 *
 * 禁止：
 *   - 禁止操作 Electron、DOM、Canvas 或读取除 `pocket_catalog.json` 外的任何二进制文件。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.pocketCatalog = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const POCKET_CATALOG_REL_PATH = 'v102/pocket/pocket_catalog.json';

  function normalizeCrop(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const w = Number(raw.w);
    const h = Number(raw.h);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return null;
    }
    return Object.freeze({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
  }

  function normalizeCard(raw, idx, reversed) {
    if (!raw || typeof raw !== 'object') return null;
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const nameEn = typeof raw.name_en === 'string' && raw.name_en.trim().length > 0 ? raw.name_en : `Card #${id}`;
    const nameZh = typeof raw.name_zh === 'string' && raw.name_zh.trim().length > 0 ? raw.name_zh : nameEn;
    return Object.freeze({
      id,
      order: Number.isSafeInteger(raw.order) && raw.order > 0 ? raw.order : idx + 1,
      reversed: Boolean(reversed),
      hud_anim: typeof raw.hud_anim === 'string' ? raw.hud_anim : '',
      crop: normalizeCrop(raw.crop),
      name_en: nameEn,
      name_zh: nameZh,
      description_en: typeof raw.description_en === 'string' ? raw.description_en : '',
      description_zh: typeof raw.description_zh === 'string' ? raw.description_zh : '',
    });
  }

  function normalizePillColor(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const colorId = Number.isSafeInteger(raw.color_id) && raw.color_id > 0 ? raw.color_id : idx + 1;
    return Object.freeze({
      color_id: colorId,
      key: typeof raw.key === 'string' && raw.key.length > 0 ? raw.key : `pill_${colorId}`,
      name_zh: typeof raw.name_zh === 'string' && raw.name_zh.length > 0 ? raw.name_zh : `药丸 #${colorId}`,
      pickup_crop: normalizeCrop(raw.pickup_crop),
      hud_crop: normalizeCrop(raw.hud_crop),
    });
  }

  function normalizePillEffect(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const id = Number(raw.id);
    if (!Number.isSafeInteger(id) || id < 0) return null;
    const nameEn = typeof raw.name_en === 'string' && raw.name_en.trim().length > 0 ? raw.name_en : `Pill #${id}`;
    const nameZh = typeof raw.name_zh === 'string' && raw.name_zh.trim().length > 0 ? raw.name_zh : nameEn;
    const polarity =
      raw.polarity === 'positive' || raw.polarity === 'negative' || raw.polarity === 'neutral'
        ? raw.polarity
        : 'neutral';
    return Object.freeze({
      id,
      order: Number.isSafeInteger(raw.order) && raw.order > 0 ? raw.order : idx + 1,
      name_en: nameEn,
      name_zh: nameZh,
      description_en: typeof raw.description_en === 'string' ? raw.description_en : '',
      description_zh: typeof raw.description_zh === 'string' ? raw.description_zh : '',
      effect_class: typeof raw.effect_class === 'string' ? raw.effect_class : '',
      polarity,
    });
  }

  function buildPocketCatalogFromData(rawData, meta = {}) {
    if (!rawData || typeof rawData !== 'object') return null;
    const rawTarot = Array.isArray(rawData.tarot_cards) ? rawData.tarot_cards : [];
    const rawReverse = Array.isArray(rawData.reverse_tarot_cards) ? rawData.reverse_tarot_cards : [];
    const rawColors = Array.isArray(rawData.pill_colors) ? rawData.pill_colors : [];
    const rawEffects = Array.isArray(rawData.pill_effects) ? rawData.pill_effects : [];

    const tarotCards = rawTarot.map((c, i) => normalizeCard(c, i, false)).filter(Boolean);
    const reverseTarotCards = rawReverse.map((c, i) => normalizeCard(c, i, true)).filter(Boolean);
    const pillColors = rawColors.map((c, i) => normalizePillColor(c, i)).filter(Boolean);
    const pillEffects = rawEffects.map((e, i) => normalizePillEffect(e, i)).filter(Boolean);

    if (tarotCards.length === 0 && reverseTarotCards.length === 0 && pillEffects.length === 0) {
      return null;
    }

    const tarotById = new Map(tarotCards.map((c) => [c.id, c]));
    const reverseTarotById = new Map(reverseTarotCards.map((c) => [c.id, c]));
    const pillColorById = new Map(pillColors.map((c) => [c.color_id, c]));
    const pillEffectById = new Map(pillEffects.map((e) => [e.id, e]));

    return Object.freeze({
      ready: true,
      catalogPath: typeof meta.catalogPath === 'string' ? meta.catalogPath : null,
      meta: Object.freeze({
        version: rawData.meta && Number.isFinite(rawData.meta.version) ? Math.floor(rawData.meta.version) : 1,
        tarot_count: tarotCards.length,
        reverse_tarot_count: reverseTarotCards.length,
        pill_color_count: pillColors.length,
        pill_effect_count: pillEffects.length,
      }),
      tarot_cards: Object.freeze(tarotCards),
      reverse_tarot_cards: Object.freeze(reverseTarotCards),
      pill_colors: Object.freeze(pillColors),
      pill_effects: Object.freeze(pillEffects),
      tarotById,
      reverseTarotById,
      pillColorById,
      pillEffectById,
    });
  }

  /**
   * 加载 v1.0.2 口袋图鉴；文件缺失或解析异常时静默返回 null（严禁抛错）。
   * @param {{ catalogPath?: string | null, rawAssetResolver?: (relPath: string) => string | null, assetPathOptions?: object, userDataDir?: string | null, resourcesPath?: string | null, appRootDir?: string | null }} [options]
   */
  function loadPocketCatalog(options = null) {
    if (typeof require !== 'function') return null;
    try {
      const fs = require('node:fs');
      const path = require('node:path');
      const opts = options && typeof options === 'object' ? options : {};

      let catalogPath = null;
      if (typeof opts.catalogPath === 'string' && opts.catalogPath.trim().length > 0) {
        catalogPath = path.resolve(opts.catalogPath.trim());
      } else if (typeof opts.rawAssetResolver === 'function') {
        const resolved = opts.rawAssetResolver(POCKET_CATALOG_REL_PATH);
        catalogPath = typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : null;
      } else if (
        (opts.assetPathOptions && typeof opts.assetPathOptions === 'object') ||
        typeof opts.userDataDir === 'string' ||
        typeof opts.resourcesPath === 'string'
      ) {
        const assetPaths = require('./asset_paths.js');
        const resolveOpts = Object.assign(
          {
            userDataDir: opts.userDataDir || null,
            resourcesPath: opts.resourcesPath || null,
            appRootDir: opts.appRootDir || path.resolve(__dirname, '..', '..'),
          },
          opts.assetPathOptions && typeof opts.assetPathOptions === 'object' ? opts.assetPathOptions : {}
        );
        catalogPath = assetPaths.resolveRawAssetPath(POCKET_CATALOG_REL_PATH, resolveOpts);
      }

      if (!catalogPath || !fs.existsSync(catalogPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      return buildPocketCatalogFromData(parsed, { catalogPath });
    } catch (_err) {
      return null;
    }
  }

  function loadPocketCatalogStatus(options = null) {
    const catalog = loadPocketCatalog(options);
    return { ready: Boolean(catalog), catalog };
  }

  return {
    POCKET_CATALOG_REL_PATH,
    buildPocketCatalogFromData,
    loadPocketCatalog,
    loadPocketCatalogStatus,
  };
});
