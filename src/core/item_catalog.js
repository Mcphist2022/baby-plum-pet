/**
 * 糖梅宝宝桌宠 · 720 可收集道具目录加载器与兼容特色池构建器（M5.2-A / M5.2-C）
 *
 * 单一职责：
 *   - 只读解析 assets/raw/items/items_catalog.json（721 条原始元数据，剔除 #515 神秘礼物后为 720 件可收集道具），
 *     严禁触碰任何 PNG/WAV 二进制资产。
 *   - 将 #515 神秘礼物（Mystery Gift）移出商店/宝箱/骰子抽池与可收集图鉴，并保留只读 getMysteryGiftSpriteMeta()
 *     供宝箱房底座裁切原图。
 *   - 无 assets/raw/ 或目录缺失/损坏时，安全降级为内置最小兜底目录（10 条道具，含 #3/#104/#221/#416/#418），
 *     确保零素材仓库零报错、全量单测稳定通过。
 *   - 构建「兼容特色池（featuredCompatiblePool）」：自动收录全部 interactive_tier === 'planned_interactive'
 *     道具，并强制并入 5 件核心兼容白名单（#416 深口袋、#3 弯勺魔术、#221 橡胶胶水、#104 寄生虫、#418 水果蛋糕）。
 *
 * 禁止：
 *   - 禁止操作 Electron、DOM、Canvas 或读取除 items_catalog.json 外的任何二进制文件。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.itemCatalog = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEEP_POCKETS_ITEM_ID = 416;
  // #515 神秘礼物专用于宝箱房未揭晓底座图标，彻底移出商店/宝箱/骰子抽池与图鉴可收集总数
  const MYSTERY_GIFT_ITEM_ID = 515;
  const DEATH_CERTIFICATE_ITEM_ID = 628;
  const EXCLUDED_POOL_ITEM_IDS = Object.freeze([MYSTERY_GIFT_ITEM_ID]);
  const EXCLUDED_POOL_SET = new Set(EXCLUDED_POOL_ITEM_IDS);
  const DEFAULT_MYSTERY_GIFT_SPRITE_META = Object.freeze({
    id: MYSTERY_GIFT_ITEM_ID,
    name_en: 'Mystery Gift',
    name_zh: '神秘礼物',
    atlas_col: 31,
    atlas_row: 15,
    atlas_x: 992,
    atlas_y: 480,
    width: 32,
    height: 32,
  });
  const DEFAULT_DEATH_CERTIFICATE_SPRITE_META = Object.freeze({
    id: DEATH_CERTIFICATE_ITEM_ID,
    name_en: 'Death Certificate',
    name_zh: '死亡证明',
    atlas_col: 13,
    atlas_row: 19,
    atlas_x: 416,
    atlas_y: 608,
    width: 32,
    height: 32,
  });
  // 独立特殊道具池（商店槽 0 专属，含深口袋 + 5 件核心泪弹交互道具）
  const SPECIAL_ITEM_POOL = Object.freeze([416, 3, 221, 104, 418, 330]);
  // 5 件核心泪弹交互道具 ID（供图鉴「兼容」栏、开关持久化与主窗泪弹引擎共用统一真相源）
  const INTERACTIVE_TEAR_ITEM_IDS = Object.freeze([3, 221, 104, 418, 330]);
  const FEATURED_COMPATIBLE_WHITELIST = SPECIAL_ITEM_POOL;
  const CATALOG_RELATIVE_PATH = 'assets/raw/items/items_catalog.json';

  const FALLBACK_ITEMS = Object.freeze([
    Object.freeze({
      id: 1,
      type: 'passive',
      quality: 3,
      name_en: 'The Sad Onion',
      name_zh: '悲伤洋葱',
      description_en: 'Tears up',
      description_zh: '射速上升',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'rapid',
      core_special: false,
      atlas_col: 0,
      atlas_row: 0,
      atlas_x: 0,
      atlas_y: 0,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 2,
      type: 'passive',
      quality: 2,
      name_en: 'The Inner Eye',
      name_zh: '内眼',
      description_en: 'Triple shot',
      description_zh: '三向射击',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'multi',
      core_special: false,
      atlas_col: 1,
      atlas_row: 0,
      atlas_x: 32,
      atlas_y: 0,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 3,
      type: 'passive',
      quality: 3,
      name_en: 'Spoon Bender',
      name_zh: '弯勺魔术',
      description_en: 'Homing shots',
      description_zh: '追踪泪弹',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'homing',
      core_special: false,
      atlas_col: 2,
      atlas_row: 0,
      atlas_x: 64,
      atlas_y: 0,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 36,
      type: 'active',
      quality: 0,
      name_en: 'The Poop',
      name_zh: '大便',
      description_en: 'Plop!',
      description_zh: '噗！',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'meme',
      core_special: true,
      atlas_col: 3,
      atlas_row: 1,
      atlas_x: 96,
      atlas_y: 32,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 104,
      type: 'passive',
      quality: 3,
      name_en: 'The Parasite',
      name_zh: '寄生虫',
      description_en: 'Split shot',
      description_zh: '分裂射击',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'split',
      core_special: false,
      atlas_col: 5,
      atlas_row: 3,
      atlas_x: 160,
      atlas_y: 96,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 118,
      type: 'passive',
      quality: 4,
      name_en: 'Brimstone',
      name_zh: '硫磺火',
      description_en: 'Blood laser barrage',
      description_zh: '鲜血激光柱',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'beam',
      core_special: false,
      atlas_col: 19,
      atlas_row: 3,
      atlas_x: 608,
      atlas_y: 96,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 153,
      type: 'passive',
      quality: 3,
      name_en: 'Mutant Spider',
      name_zh: '变异蜘蛛',
      description_en: 'Quad shot',
      description_zh: '四向射击',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'multi',
      core_special: false,
      atlas_col: 22,
      atlas_row: 4,
      atlas_x: 704,
      atlas_y: 128,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 221,
      type: 'passive',
      quality: 3,
      name_en: 'Rubber Cement',
      name_zh: '橡胶胶水',
      description_en: 'Bouncing tears',
      description_zh: '弹跳泪弹',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'bounce',
      core_special: false,
      atlas_col: 26,
      atlas_row: 6,
      atlas_x: 832,
      atlas_y: 192,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 330,
      type: 'passive',
      quality: 2,
      name_en: 'Soy Milk',
      name_zh: '豆奶',
      description_en: 'DMG down + tears way up',
      description_zh: '伤害大幅下降，射速极速上升',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'rapid',
      core_special: false,
      atlas_col: 6,
      atlas_row: 10,
      atlas_x: 192,
      atlas_y: 320,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 416,
      type: 'passive',
      quality: 2,
      name_en: 'Deep Pockets',
      name_zh: '深口袋',
      description_en: 'More money!',
      description_zh: '更多金钱！',
      interactive_tier: 'collectible_only',
      synergy_tag: null,
      core_special: false,
      atlas_col: 28,
      atlas_row: 12,
      atlas_x: 896,
      atlas_y: 384,
      width: 32,
      height: 32,
      local_path: null,
    }),
    Object.freeze({
      id: 418,
      type: 'passive',
      quality: 2,
      name_en: 'Fruit Cake',
      name_zh: '水果蛋糕',
      description_en: 'Rainbow effects!',
      description_zh: '彩虹效果！',
      interactive_tier: 'planned_interactive',
      synergy_tag: 'status',
      core_special: false,
      atlas_col: 30,
      atlas_row: 12,
      atlas_x: 960,
      atlas_y: 384,
      width: 32,
      height: 32,
      local_path: null,
    }),
  ]);

  const WHITELIST_SET = new Set(SPECIAL_ITEM_POOL);
  const SPECIAL_POOL_SET = WHITELIST_SET;

  function toPositiveInt(value) {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isSafeInteger(num) || num <= 0) return null;
    return num;
  }

  function clampQuality(value) {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return 1;
    return Math.min(4, Math.max(0, Math.round(num)));
  }

  function normalizeType(value) {
    if (value === 'active' || value === 'familiar' || value === 'passive') return value;
    return 'passive';
  }

  function normalizeTier(value) {
    return value === 'planned_interactive' ? 'planned_interactive' : 'collectible_only';
  }

  function normalizeItemRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = toPositiveInt(raw.id);
    if (id === null) return null;

    const interactiveTier = normalizeTier(raw.interactive_tier);
    const featuredCompatible = interactiveTier === 'planned_interactive' || WHITELIST_SET.has(id);
    const nameEn = typeof raw.name_en === 'string' && raw.name_en.trim().length > 0 ? raw.name_en : `Item #${id}`;
    const nameZh = typeof raw.name_zh === 'string' && raw.name_zh.trim().length > 0 ? raw.name_zh : nameEn;
    const descEn = typeof raw.description_en === 'string' ? raw.description_en : '';
    const descZh = typeof raw.description_zh === 'string' ? raw.description_zh : descEn;

    return Object.freeze({
      id,
      type: normalizeType(raw.type),
      quality: clampQuality(raw.quality),
      name_en: nameEn,
      name_zh: nameZh,
      description_en: descEn,
      description_zh: descZh,
      interactive_tier: interactiveTier,
      synergy_tag: typeof raw.synergy_tag === 'string' && raw.synergy_tag.length > 0 ? raw.synergy_tag : null,
      core_special: Boolean(raw.core_special),
      is_special_pool: SPECIAL_POOL_SET.has(id),
      featured_compatible: featuredCompatible,
      atlas_col: Number.isFinite(raw.atlas_col) ? Math.max(0, Math.floor(raw.atlas_col)) : 0,
      atlas_row: Number.isFinite(raw.atlas_row) ? Math.max(0, Math.floor(raw.atlas_row)) : 0,
      atlas_x: Number.isFinite(raw.atlas_x) ? Math.max(0, Math.floor(raw.atlas_x)) : 0,
      atlas_y: Number.isFinite(raw.atlas_y) ? Math.max(0, Math.floor(raw.atlas_y)) : 0,
      width: Number.isFinite(raw.width) && raw.width > 0 ? Math.floor(raw.width) : 32,
      height: Number.isFinite(raw.height) && raw.height > 0 ? Math.floor(raw.height) : 32,
      local_path: typeof raw.local_path === 'string' && raw.local_path.length > 0 ? raw.local_path : null,
    });
  }

  function normalizeAtlasMeta(rawAtlas) {
    if (!rawAtlas || typeof rawAtlas !== 'object') return null;
    const width = Number.isFinite(rawAtlas.width) && rawAtlas.width > 0 ? Math.floor(rawAtlas.width) : 0;
    const height = Number.isFinite(rawAtlas.height) && rawAtlas.height > 0 ? Math.floor(rawAtlas.height) : 0;
    if (width <= 0 || height <= 0) return null;
    return Object.freeze({
      local_path:
        typeof rawAtlas.local_path === 'string' && rawAtlas.local_path.length > 0
          ? rawAtlas.local_path
          : 'assets/raw/items/items_atlas.png',
      width,
      height,
      grid_cols: Number.isFinite(rawAtlas.grid_cols) && rawAtlas.grid_cols > 0 ? Math.floor(rawAtlas.grid_cols) : 32,
      grid_rows: Number.isFinite(rawAtlas.grid_rows) && rawAtlas.grid_rows > 0 ? Math.floor(rawAtlas.grid_rows) : 23,
      tile_width: Number.isFinite(rawAtlas.tile_width) && rawAtlas.tile_width > 0 ? Math.floor(rawAtlas.tile_width) : 32,
      tile_height: Number.isFinite(rawAtlas.tile_height) && rawAtlas.tile_height > 0 ? Math.floor(rawAtlas.tile_height) : 32,
    });
  }

  /**
   * 由已解析的 JSON 数据构建标准化不可变目录对象。
   * @param {object|Array} rawData
   * @param {{ source?: 'file' | 'fallback', catalogPath?: string | null }} [meta]
   */
  function buildCatalogFromData(rawData, meta = {}) {
    const rawItems = Array.isArray(rawData)
      ? rawData
      : rawData && typeof rawData === 'object' && Array.isArray(rawData.items)
      ? rawData.items
      : [];

    const byId = new Map();
    let mysteryGiftSprite = null;
    let deathCertificateSprite = null;
    for (let i = 0; i < rawItems.length; i += 1) {
      const normalized = normalizeItemRecord(rawItems[i]);
      if (!normalized) continue;
      if (normalized.id === MYSTERY_GIFT_ITEM_ID && !mysteryGiftSprite) {
        mysteryGiftSprite = Object.freeze({
          id: normalized.id,
          name_en: normalized.name_en,
          name_zh: normalized.name_zh,
          atlas_col: normalized.atlas_col,
          atlas_row: normalized.atlas_row,
          atlas_x: normalized.atlas_x,
          atlas_y: normalized.atlas_y,
          width: normalized.width,
          height: normalized.height,
        });
      }
      if (
        !deathCertificateSprite &&
        (normalized.id === DEATH_CERTIFICATE_ITEM_ID ||
          normalized.name_en.toLowerCase() === 'death certificate')
      ) {
        deathCertificateSprite = Object.freeze({
          id: normalized.id,
          name_en: normalized.name_en,
          name_zh: normalized.name_zh,
          atlas_col: normalized.atlas_col,
          atlas_row: normalized.atlas_row,
          atlas_x: normalized.atlas_x,
          atlas_y: normalized.atlas_y,
          width: normalized.width,
          height: normalized.height,
        });
      }
      if (EXCLUDED_POOL_SET.has(normalized.id)) continue;
      if (!byId.has(normalized.id)) {
        byId.set(normalized.id, normalized);
      }
    }
    if (!mysteryGiftSprite) {
      mysteryGiftSprite = DEFAULT_MYSTERY_GIFT_SPRITE_META;
    }
    if (!deathCertificateSprite) {
      deathCertificateSprite = DEFAULT_DEATH_CERTIFICATE_SPRITE_META;
    }

    const items = Array.from(byId.values()).sort((a, b) => a.id - b.id);
    const featuredSet = new Set();
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].interactive_tier === 'planned_interactive') {
        featuredSet.add(items[i].id);
      }
    }
    for (let i = 0; i < FEATURED_COMPATIBLE_WHITELIST.length; i += 1) {
      const wid = FEATURED_COMPATIBLE_WHITELIST[i];
      if (byId.has(wid)) {
        featuredSet.add(wid);
      }
    }

    const featuredCompatibleIds = Array.from(featuredSet).sort((a, b) => a - b);
    const featuredCompatiblePool = featuredCompatibleIds.map((id) => byId.get(id)).filter(Boolean);

    // 严格分离两个商品池：SPECIAL_ITEM_POOL（特殊池）与 NORMAL_ITEM_POOL（普通池 = 全目录剔除特殊池）
    const specialItemIds = SPECIAL_ITEM_POOL.filter((id) => byId.has(id));
    const specialItemSet = new Set(specialItemIds);
    const specialItemPool = specialItemIds.map((id) => byId.get(id)).filter(Boolean);
    const normalItemPool = items.filter((item) => !specialItemSet.has(item.id));
    const normalItemIds = normalItemPool.map((item) => item.id);
    const normalItemSet = new Set(normalItemIds);

    const schemaVersion =
      rawData && typeof rawData === 'object' && Number.isFinite(rawData.schema_version)
        ? Math.floor(rawData.schema_version)
        : 2;

    return Object.freeze({
      source: meta.source === 'file' ? 'file' : 'fallback',
      catalogPath: typeof meta.catalogPath === 'string' ? meta.catalogPath : null,
      schemaVersion,
      atlas: rawData && typeof rawData === 'object' ? normalizeAtlasMeta(rawData.atlas) : null,
      totalCount: items.length,
      items: Object.freeze(items),
      byId,
      excludedItemIds: EXCLUDED_POOL_ITEM_IDS,
      excludedItemSet: EXCLUDED_POOL_SET,
      mysteryGiftSprite,
      deathCertificateSprite,
      specialItemIds: Object.freeze(specialItemIds),
      specialItemSet,
      specialItemPool: Object.freeze(specialItemPool),
      normalItemIds: Object.freeze(normalItemIds),
      normalItemSet,
      normalItemPool: Object.freeze(normalItemPool),
      SPECIAL_ITEM_POOL: Object.freeze(specialItemPool),
      NORMAL_ITEM_POOL: Object.freeze(normalItemPool),
      featuredCompatibleIds: Object.freeze(featuredCompatibleIds),
      featuredCompatibleSet: featuredSet,
      featuredCompatiblePool: Object.freeze(featuredCompatiblePool),
    });
  }

  function createFallbackCatalog() {
    return buildCatalogFromData(
      { schema_version: 2, items: FALLBACK_ITEMS, atlas: null },
      { source: 'fallback', catalogPath: null }
    );
  }

  /**
   * 加载 721 道具目录（优先命中三级外置解析器/显式 catalogPath，无 assets/raw/ 或解析异常时安全降级为内置最小兜底目录）。
   * @param {string | { catalogPath?: string | null, rawAssetResolver?: (relPath: string) => string | null, assetPathOptions?: object, userDataDir?: string | null, resourcesPath?: string | null, appRootDir?: string | null, baseDir?: string | null }} [baseDirOrOptions]
   * @param {{ catalogPath?: string | null, rawAssetResolver?: (relPath: string) => string | null, assetPathOptions?: object, userDataDir?: string | null, resourcesPath?: string | null, appRootDir?: string | null }} [extraOptions]
   */
  function loadItemCatalog(baseDirOrOptions, extraOptions) {
    if (typeof require !== 'function') {
      return createFallbackCatalog();
    }

    try {
      const fs = require('node:fs');
      const path = require('node:path');
      const opts =
        baseDirOrOptions && typeof baseDirOrOptions === 'object'
          ? baseDirOrOptions
          : extraOptions && typeof extraOptions === 'object'
          ? extraOptions
          : {};
      const baseDirInput =
        typeof baseDirOrOptions === 'string'
          ? baseDirOrOptions
          : typeof opts.baseDir === 'string'
          ? opts.baseDir
          : typeof opts.appRootDir === 'string'
          ? opts.appRootDir
          : null;
      const rootDir =
        typeof baseDirInput === 'string' && baseDirInput.trim().length > 0
          ? path.resolve(baseDirInput)
          : path.resolve(__dirname, '..', '..');

      let catalogPath = null;
      if (typeof opts.catalogPath === 'string' && opts.catalogPath.trim().length > 0) {
        catalogPath = path.resolve(opts.catalogPath.trim());
      } else if (typeof opts.rawAssetResolver === 'function') {
        const resolved = opts.rawAssetResolver('items/items_catalog.json');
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
            appRootDir: rootDir,
          },
          opts.assetPathOptions && typeof opts.assetPathOptions === 'object' ? opts.assetPathOptions : {}
        );
        catalogPath = assetPaths.resolveRawAssetPath('items/items_catalog.json', resolveOpts);
      } else {
        catalogPath = path.join(rootDir, 'assets', 'raw', 'items', 'items_catalog.json');
      }

      if (!catalogPath || !fs.existsSync(catalogPath)) {
        return createFallbackCatalog();
      }
      const rawText = fs.readFileSync(catalogPath, 'utf8');
      const parsed = JSON.parse(rawText);
      const rawList = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray(parsed.items)
        ? parsed.items
        : null;
      if (!rawList || rawList.length === 0) {
        return createFallbackCatalog();
      }

      const catalog = buildCatalogFromData(parsed, { source: 'file', catalogPath });
      return catalog.totalCount > 0 ? catalog : createFallbackCatalog();
    } catch (_error) {
      return createFallbackCatalog();
    }
  }

  function getItemById(catalog, id) {
    if (!catalog || !(catalog.byId instanceof Map)) return null;
    const numericId = toPositiveInt(id);
    if (numericId === null) return null;
    return catalog.byId.get(numericId) || null;
  }

  function getAllItems(catalog) {
    if (!catalog || !Array.isArray(catalog.items)) return [];
    return catalog.items.slice();
  }

  function getFeaturedCompatibleIds(catalog) {
    if (!catalog || !Array.isArray(catalog.featuredCompatibleIds)) return [];
    return catalog.featuredCompatibleIds.slice();
  }

  function getSpecialItemIds(catalog) {
    if (!catalog || !Array.isArray(catalog.specialItemIds)) return [];
    return catalog.specialItemIds.slice();
  }

  function getNormalItemIds(catalog) {
    if (!catalog || !Array.isArray(catalog.normalItemIds)) return [];
    return catalog.normalItemIds.slice();
  }

  function getSpecialItemPool(catalog) {
    if (!catalog || !Array.isArray(catalog.specialItemPool)) return [];
    return catalog.specialItemPool.slice();
  }

  function getNormalItemPool(catalog) {
    if (!catalog || !Array.isArray(catalog.normalItemPool)) return [];
    return catalog.normalItemPool.slice();
  }

  function getMysteryGiftSpriteMeta(catalog) {
    const src =
      catalog && catalog.mysteryGiftSprite && typeof catalog.mysteryGiftSprite === 'object'
        ? catalog.mysteryGiftSprite
        : DEFAULT_MYSTERY_GIFT_SPRITE_META;
    return Object.freeze({
      id: src.id,
      name_en: src.name_en,
      name_zh: src.name_zh,
      atlas_col: src.atlas_col,
      atlas_row: src.atlas_row,
      atlas_x: src.atlas_x,
      atlas_y: src.atlas_y,
      width: src.width,
      height: src.height,
    });
  }

  function getDeathCertificateSpriteMeta(catalog) {
    const src =
      catalog && catalog.deathCertificateSprite && typeof catalog.deathCertificateSprite === 'object'
        ? catalog.deathCertificateSprite
        : DEFAULT_DEATH_CERTIFICATE_SPRITE_META;
    return Object.freeze({
      id: src.id,
      name_en: src.name_en,
      name_zh: src.name_zh,
      atlas_col: src.atlas_col,
      atlas_row: src.atlas_row,
      atlas_x: src.atlas_x,
      atlas_y: src.atlas_y,
      width: src.width,
      height: src.height,
    });
  }

  function getCatalogSummary(catalog) {
    const items = getAllItems(catalog);
    const featuredIds = getFeaturedCompatibleIds(catalog);
    const byQuality = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
    const byType = { passive: 0, active: 0, familiar: 0 };
    let plannedInteractiveCount = 0;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      byQuality[item.quality] = (byQuality[item.quality] || 0) + 1;
      byType[item.type] = (byType[item.type] || 0) + 1;
      if (item.interactive_tier === 'planned_interactive') {
        plannedInteractiveCount += 1;
      }
    }

    const whitelistItems = FEATURED_COMPATIBLE_WHITELIST.map((id) => getItemById(catalog, id))
      .filter(Boolean)
      .map((item) => ({
        id: item.id,
        name_zh: item.name_zh,
        name_en: item.name_en,
        quality: item.quality,
        interactive_tier: item.interactive_tier,
        featured_compatible: item.featured_compatible,
      }));

    return {
      source: catalog && catalog.source === 'file' ? 'file' : 'fallback',
      schemaVersion: catalog && Number.isFinite(catalog.schemaVersion) ? catalog.schemaVersion : 2,
      totalItems: items.length,
      excludedItemIds: EXCLUDED_POOL_ITEM_IDS.slice(),
      mysteryGiftSprite: getMysteryGiftSpriteMeta(catalog),
      deathCertificateSprite: getDeathCertificateSpriteMeta(catalog),
      plannedInteractiveCount,
      featuredCompatibleCount: featuredIds.length,
      featuredCompatibleIds: featuredIds,
      byQuality,
      byType,
      atlas: catalog && catalog.atlas ? Object.assign({}, catalog.atlas) : null,
      whitelistItems,
    };
  }

  return {
    DEEP_POCKETS_ITEM_ID,
    MYSTERY_GIFT_ITEM_ID,
    DEATH_CERTIFICATE_ITEM_ID,
    EXCLUDED_POOL_ITEM_IDS,
    DEFAULT_MYSTERY_GIFT_SPRITE_META,
    DEFAULT_DEATH_CERTIFICATE_SPRITE_META,
    SPECIAL_ITEM_POOL,
    INTERACTIVE_TEAR_ITEM_IDS,
    FEATURED_COMPATIBLE_WHITELIST,
    CATALOG_RELATIVE_PATH,
    FALLBACK_ITEMS,
    buildCatalogFromData,
    createFallbackCatalog,
    loadItemCatalog,
    getItemById,
    getAllItems,
    getSpecialItemIds,
    getNormalItemIds,
    getSpecialItemPool,
    getNormalItemPool,
    getMysteryGiftSpriteMeta,
    getDeathCertificateSpriteMeta,
    getFeaturedCompatibleIds,
    getCatalogSummary,
  };
});
