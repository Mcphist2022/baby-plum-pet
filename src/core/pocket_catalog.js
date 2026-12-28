/**
 * 糖梅宝宝桌宠 · v1.0.2 口袋图鉴（塔罗牌正/逆位 + 13 色药丸 + 50 药丸效果 + 黑桃 A 图标 + 收集册净化）只读加载器
 *
 * 单一职责：
 *   - 只读解析外置资产 `v102/pocket/pocket_catalog.json`，输出不可变图鉴结构供主进程与面板/桌面实体消费。
 *   - 兼容老版 `pocket_catalog.json` 尚未写入 `ace_of_spades_crop` 的情况，允许按同目录或传入的 `ui_cardfronts.anm2` 兜底解析。
 *   - 当老用户（仅含 68 项核心素材、尚未补全 v1.0.2 扩展素材）启动时，缺失或损坏文件一律优雅返回 `null`
 *     （`loadPocketCatalogStatus` 返回 `{ ready: false, catalog: null }`），严禁抛错或阻塞启动。
 *   - 统一导出 `sanitizePocketCodex`、`isReverseTarotUnlocked`、`serializePocketCatalog` 与确定性药丸效果配色哈希。
 *
 * 禁止：
 *   - 禁止操作 Electron、DOM、Canvas 或读取除 `pocket_catalog.json` / `ui_cardfronts.anm2` 外的任何二进制文件。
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
  const CARD_FRONTS_ANM2_REL_PATH = 'v102/pocket/ui_cardfronts.anm2';

  const TAROT_UPRIGHT_MIN_ID = 1;
  const TAROT_UPRIGHT_MAX_ID = 22;
  const TAROT_REVERSE_MIN_ID = 56;
  const TAROT_REVERSE_MAX_ID = 77;
  const PILL_COLOR_MIN_ID = 1;
  const PILL_COLOR_MAX_ID = 15;
  const PILL_EFFECT_MIN_ID = 0;
  const PILL_EFFECT_MAX_ID = 49;
  const TOTAL_UPRIGHT_TAROT_COUNT = 22;
  const TOTAL_REVERSE_TAROT_COUNT = 22;
  const TOTAL_TAROT_COUNT = 44;
  const TOTAL_PILL_COLOR_COUNT = 15;
  const TOTAL_PILL_EFFECT_COUNT = 50;

  const DEFAULT_ACE_OF_SPADES_CROP = Object.freeze({ x: 96, y: 24, w: 16, h: 24 });

  const DEFAULT_POCKET_CODEX = Object.freeze({
    collected_tarot_ids: Object.freeze([]),
    collected_reverse_tarot_ids: Object.freeze([]),
    collected_pill_color_ids: Object.freeze([]),
    collected_pill_effect_ids: Object.freeze([]),
  });

  function normalizeCrop(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const w = Number(raw.w);
    const h = Number(raw.h);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    ) {
      return null;
    }
    return Object.freeze({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
  }

  /**
   * 轻量解析 ui_cardfronts.anm2 中黑桃 A（36_AceOfSpades）的裁切框（零 DOM 依赖）。
   */
  function parseAceOfSpadesCropFromAnm2(anm2Text) {
    if (typeof anm2Text !== 'string' || anm2Text.length === 0) return null;
    const animRe = /<Animation\b([^>]*)>([\s\S]*?)<\/Animation>/gi;
    let am;
    while ((am = animRe.exec(anm2Text)) !== null) {
      const nameMatch = /\bName="([^"]+)"/i.exec(am[1]);
      const animName = nameMatch ? nameMatch[1].trim().toLowerCase() : '';
      if (animName !== '36_aceofspades' && !animName.includes('aceofspades')) continue;
      const frameMatch = /<Frame\b([^>]*?)\/?>/gi;
      let fm;
      while ((fm = frameMatch.exec(am[2])) !== null) {
        const attrs = fm[1];
        if (/\bVisible="false"/i.test(attrs)) continue;
        const readAttr = (k) => {
          const m = new RegExp(`\\b${k}="([^"]+)"`, 'i').exec(attrs);
          return m ? Number(m[1]) : NaN;
        };
        const w = readAttr('Width');
        const h = readAttr('Height');
        const x = readAttr('XCrop');
        const y = readAttr('YCrop');
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          return Object.freeze({
            x: Number.isFinite(x) ? Math.round(x) : 0,
            y: Number.isFinite(y) ? Math.round(y) : 0,
            w: Math.round(w),
            h: Math.round(h),
          });
        }
      }
    }
    return null;
  }

  function sanitizeIntIdArray(raw, minId, maxId) {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
      const id = typeof raw[i] === 'number' ? raw[i] : Number(raw[i]);
      if (!Number.isSafeInteger(id) || id < minId || id > maxId) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    out.sort((a, b) => a - b);
    return out;
  }

  function sanitizePocketCodex(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      collected_tarot_ids: sanitizeIntIdArray(
        src.collected_tarot_ids,
        TAROT_UPRIGHT_MIN_ID,
        TAROT_UPRIGHT_MAX_ID
      ),
      collected_reverse_tarot_ids: sanitizeIntIdArray(
        src.collected_reverse_tarot_ids,
        TAROT_REVERSE_MIN_ID,
        TAROT_REVERSE_MAX_ID
      ),
      collected_pill_color_ids: sanitizeIntIdArray(
        src.collected_pill_color_ids,
        PILL_COLOR_MIN_ID,
        PILL_COLOR_MAX_ID
      ),
      collected_pill_effect_ids: sanitizeIntIdArray(
        src.collected_pill_effect_ids,
        PILL_EFFECT_MIN_ID,
        PILL_EFFECT_MAX_ID
      ),
    };
  }

  /**
   * 判定是否已集齐全部 22 张正位塔罗牌（ID 1..22），用于解锁逆位自然掉落与逆位图鉴。
   */
  function isReverseTarotUnlocked(codexOrIds) {
    const ids = Array.isArray(codexOrIds)
      ? sanitizeIntIdArray(codexOrIds, TAROT_UPRIGHT_MIN_ID, TAROT_UPRIGHT_MAX_ID)
      : codexOrIds && typeof codexOrIds === 'object'
      ? sanitizeIntIdArray(codexOrIds.collected_tarot_ids, TAROT_UPRIGHT_MIN_ID, TAROT_UPRIGHT_MAX_ID)
      : [];
    return ids.length >= TOTAL_UPRIGHT_TAROT_COUNT;
  }

  /**
   * 记录单张塔罗牌收集状态（不可变返回新对象 + 是否新收录 + 是否首次触发逆位解锁）。
   */
  function recordTarotCollection(codex, cardId, reversed) {
    const cur = sanitizePocketCodex(codex);
    const id = Number(cardId);
    const wasUnlocked = isReverseTarotUnlocked(cur);

    if (reversed || (id >= TAROT_REVERSE_MIN_ID && id <= TAROT_REVERSE_MAX_ID)) {
      if (!Number.isSafeInteger(id) || id < TAROT_REVERSE_MIN_ID || id > TAROT_REVERSE_MAX_ID) {
        return { codex: cur, isNew: false, reverseUnlocked: wasUnlocked, justUnlockedReverse: false };
      }
      const already = cur.collected_reverse_tarot_ids.includes(id);
      const nextReverse = already
        ? cur.collected_reverse_tarot_ids
        : cur.collected_reverse_tarot_ids.concat(id).sort((a, b) => a - b);
      return {
        codex: Object.assign({}, cur, { collected_reverse_tarot_ids: nextReverse }),
        isNew: !already,
        reverseUnlocked: wasUnlocked,
        justUnlockedReverse: false,
      };
    }

    if (!Number.isSafeInteger(id) || id < TAROT_UPRIGHT_MIN_ID || id > TAROT_UPRIGHT_MAX_ID) {
      return { codex: cur, isNew: false, reverseUnlocked: wasUnlocked, justUnlockedReverse: false };
    }
    const already = cur.collected_tarot_ids.includes(id);
    const nextUpright = already
      ? cur.collected_tarot_ids
      : cur.collected_tarot_ids.concat(id).sort((a, b) => a - b);
    const nextCodex = Object.assign({}, cur, { collected_tarot_ids: nextUpright });
    const nowUnlocked = isReverseTarotUnlocked(nextCodex);
    return {
      codex: nextCodex,
      isNew: !already,
      reverseUnlocked: nowUnlocked,
      justUnlockedReverse: !wasUnlocked && nowUnlocked,
    };
  }

  /**
   * 记录单颗药丸（外形 colorId ∈ [1, 15] + 效果 effectId ∈ [0, 49]）收集状态（不可变返回新对象 + 是否新收录）。
   */
  function recordPillCollection(codex, colorId, effectId) {
    const cur = sanitizePocketCodex(codex);
    const cId = Number(colorId);
    const eId = Number(effectId);
    if (!Number.isSafeInteger(cId) || cId < PILL_COLOR_MIN_ID || cId > PILL_COLOR_MAX_ID) {
      return { ok: false, reason: 'out_of_range_color_id', codex: cur, isNewColor: false, isNewEffect: false };
    }
    if (!Number.isSafeInteger(eId) || eId < PILL_EFFECT_MIN_ID || eId > PILL_EFFECT_MAX_ID) {
      return { ok: false, reason: 'out_of_range_effect_id', codex: cur, isNewColor: false, isNewEffect: false };
    }
    const hadColor = cur.collected_pill_color_ids.includes(cId);
    const hadEffect = cur.collected_pill_effect_ids.includes(eId);
    const nextColors = hadColor
      ? cur.collected_pill_color_ids
      : cur.collected_pill_color_ids.concat(cId).sort((a, b) => a - b);
    const nextEffects = hadEffect
      ? cur.collected_pill_effect_ids
      : cur.collected_pill_effect_ids.concat(eId).sort((a, b) => a - b);
    return {
      ok: true,
      codex: Object.assign({}, cur, {
        collected_pill_color_ids: nextColors,
        collected_pill_effect_ids: nextEffects,
      }),
      isNewColor: !hadColor,
      isNewEffect: !hadEffect,
    };
  }

  /**
   * 药丸「效果」页 50 格确定性配色映射：严格只从 13 种普通胶囊配色（color_id 1..13，下标 0..12）选取，
   * 绝不混入金药丸 (#14) 或大药丸 (#15)，翻页完全稳定不乱跳。
   */
  function getDeterministicPillColorIndexForEffect(effectId, colorCount = 13) {
    const safeCount = Number.isSafeInteger(colorCount) && colorCount > 0 ? Math.min(13, colorCount) : 13;
    const n = Number.isFinite(Number(effectId)) ? Math.floor(Number(effectId)) : 0;
    const h = Math.imul((n + 17) ^ 0x9e3779b1, 2654435761) >>> 0;
    return h % safeCount;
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
      is_gold: Boolean(raw.is_gold || colorId === 14),
      is_horse: Boolean(raw.is_horse || colorId === 15),
      spritesheet:
        typeof raw.spritesheet === 'string' && raw.spritesheet.length > 0
          ? raw.spritesheet
          : 'v102/pocket/pickup_007_pill.png',
      hud_spritesheet:
        typeof raw.hud_spritesheet === 'string' && raw.hud_spritesheet.length > 0
          ? raw.hud_spritesheet
          : 'v102/pocket/ui_cardspills.png',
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

    let aceOfSpadesCrop =
      normalizeCrop(rawData.ace_of_spades_crop) ||
      normalizeCrop(rawData.icons && rawData.icons.ace_of_spades && rawData.icons.ace_of_spades.crop) ||
      null;
    if (!aceOfSpadesCrop && typeof meta.uiCardfrontsAnm2 === 'string' && meta.uiCardfrontsAnm2.length > 0) {
      aceOfSpadesCrop = parseAceOfSpadesCropFromAnm2(meta.uiCardfrontsAnm2);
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
      ace_of_spades_crop: aceOfSpadesCrop,
      icons: Object.freeze({
        ace_of_spades: Object.freeze({
          anim:
            (rawData.icons && rawData.icons.ace_of_spades && rawData.icons.ace_of_spades.anim) ||
            '36_AceOfSpades',
          crop: aceOfSpadesCrop,
        }),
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
   * 序列化为可跨 IPC 结构化克隆传输的纯 JSON 对象（不含 Map）。
   */
  function serializePocketCatalog(catalog) {
    if (!catalog || !catalog.ready) {
      return { ready: false, catalog: null };
    }
    return {
      ready: true,
      meta: Object.assign({}, catalog.meta),
      ace_of_spades_crop: catalog.ace_of_spades_crop ? Object.assign({}, catalog.ace_of_spades_crop) : null,
      tarot_cards: catalog.tarot_cards.map((c) => Object.assign({}, c, { crop: c.crop ? Object.assign({}, c.crop) : null })),
      reverse_tarot_cards: catalog.reverse_tarot_cards.map((c) =>
        Object.assign({}, c, { crop: c.crop ? Object.assign({}, c.crop) : null })
      ),
      pill_colors: catalog.pill_colors.map((p) =>
        Object.assign({}, p, {
          pickup_crop: p.pickup_crop ? Object.assign({}, p.pickup_crop) : null,
          hud_crop: p.hud_crop ? Object.assign({}, p.hud_crop) : null,
        })
      ),
      pill_effects: catalog.pill_effects.map((e) => Object.assign({}, e)),
    };
  }

  /**
   * 加载 v1.0.2 口袋图鉴；文件缺失或解析异常时静默返回 null（严禁抛错）。
   */
  function loadPocketCatalog(options = null) {
    if (typeof require !== 'function') return null;
    try {
      const fs = require('node:fs');
      const path = require('node:path');
      const opts = options && typeof options === 'object' ? options : {};

      let catalogPath = null;
      let anm2Path = null;
      if (typeof opts.catalogPath === 'string' && opts.catalogPath.trim().length > 0) {
        catalogPath = path.resolve(opts.catalogPath.trim());
        anm2Path = path.join(path.dirname(catalogPath), 'ui_cardfronts.anm2');
      } else if (typeof opts.rawAssetResolver === 'function') {
        const resolved = opts.rawAssetResolver(POCKET_CATALOG_REL_PATH);
        catalogPath = typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : null;
        const resolvedAnm2 = opts.rawAssetResolver(CARD_FRONTS_ANM2_REL_PATH);
        anm2Path = typeof resolvedAnm2 === 'string' && resolvedAnm2.trim().length > 0 ? resolvedAnm2 : null;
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
        anm2Path = assetPaths.resolveRawAssetPath(CARD_FRONTS_ANM2_REL_PATH, resolveOpts);
      }

      if (!catalogPath || !fs.existsSync(catalogPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      let uiCardfrontsAnm2 = '';
      if (!parsed.ace_of_spades_crop && anm2Path && fs.existsSync(anm2Path)) {
        try {
          uiCardfrontsAnm2 = fs.readFileSync(anm2Path, 'utf8');
        } catch (_err) {
          uiCardfrontsAnm2 = '';
        }
      }
      return buildPocketCatalogFromData(parsed, { catalogPath, uiCardfrontsAnm2 });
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
    CARD_FRONTS_ANM2_REL_PATH,
    TAROT_UPRIGHT_MIN_ID,
    TAROT_UPRIGHT_MAX_ID,
    TAROT_REVERSE_MIN_ID,
    TAROT_REVERSE_MAX_ID,
    PILL_COLOR_MIN_ID,
    PILL_COLOR_MAX_ID,
    PILL_EFFECT_MIN_ID,
    PILL_EFFECT_MAX_ID,
    TOTAL_UPRIGHT_TAROT_COUNT,
    TOTAL_REVERSE_TAROT_COUNT,
    TOTAL_TAROT_COUNT,
    TOTAL_PILL_COLOR_COUNT,
    TOTAL_PILL_EFFECT_COUNT,
    DEFAULT_ACE_OF_SPADES_CROP,
    DEFAULT_POCKET_CODEX,
    parseAceOfSpadesCropFromAnm2,
    sanitizePocketCodex,
    isReverseTarotUnlocked,
    recordTarotCollection,
    recordPillCollection,
    getDeterministicPillColorIndexForEffect,
    buildPocketCatalogFromData,
    serializePocketCatalog,
    loadPocketCatalog,
    loadPocketCatalogStatus,
  };
});
