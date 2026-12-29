/**
 * 糖梅宝宝桌宠 · 地下室纯逻辑核心引擎（M5.2-A）
 *
 * 单一职责：
 *   - 商店（1 钥匙解锁 → 当天常开、3×2 六格货架、格 0 兼容特色位、格 1-4 不重样 721 全池、
 *     格 5 固定 5¢ 钥匙、补货机 5¢ 重随与递增炸机率 0%/0%/15%/30%/50%、跨自然日重锁与修复）。
 *   - 宝箱房（1 钥匙或免钥匙开锁 → 盲视问号隐藏态落盘 → 点击翻开揭晓并入库图鉴 → 退出回锁门态）。
 *   - 骰子房（2 钥匙双锁开锁 → 展示 1–6 点骰面地板 → 点击触发原版风格 1–6 点特效 → 退出回双锁态）。
 *   - 721 道具收集册查询（去重有序 collected_item_ids、按收集态/品质筛选与进度统计）及 #416 深口袋联动。
 *   - 所有随机与时间均支持通过 options.rng / options.now 确定性注入，绝不直接操作磁盘、Electron 或 DOM。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    const economyCore = require('./economy.js');
    const itemCatalog = require('./item_catalog.js');
    module.exports = factory(economyCore, itemCatalog);
  } else {
    const economyCore = root.BabyPlum && root.BabyPlum.economy;
    const itemCatalog = root.BabyPlum && root.BabyPlum.itemCatalog;
    const api = factory(economyCore, itemCatalog);
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.basement = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (economyCore, itemCatalog) {
  'use strict';

  const DEEP_POCKETS_ITEM_ID = itemCatalog ? itemCatalog.DEEP_POCKETS_ITEM_ID : 416;
  const EXCLUDED_POOL_ITEM_IDS =
    itemCatalog && Array.isArray(itemCatalog.EXCLUDED_POOL_ITEM_IDS)
      ? itemCatalog.EXCLUDED_POOL_ITEM_IDS
      : Object.freeze([515]);
  const EXCLUDED_POOL_SET = new Set(EXCLUDED_POOL_ITEM_IDS);
  const SHOP_OPEN_KEY_COST = 1;
  const TREASURE_OPEN_KEY_COST = 1;
  const DICE_OPEN_KEY_COST = 2;

  const SHOP_SLOT_COUNT = 6;
  const SHOP_FEATURED_SLOT_INDEX = 0;
  const SHOP_KEY_SLOT_INDEX = 5;
  const SHOP_ITEM_PRICE = 15;
  const SHOP_HALF_PRICE = 7;
  const SHOP_KEY_PRICE = 5;
  const SHOP_RESTOCK_MIN_COST = 1;
  const SHOP_RESTOCK_MAX_COST = 5;
  const SHOP_RESTOCK_COST = SHOP_RESTOCK_MAX_COST;
  const SHOPKEEPER_VARIANT_COUNT = 12;
  const TREASURE_COOLDOWN_MS = 3 * 60 * 1000;
  const SHOP_RESTOCK_REFRESH_MS = 3 * 60 * 1000;
  const QUICK_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

  const SHOP_RESTOCK_BREAK_RATES = Object.freeze([0, 0, 0.15, 0.3, 0.5]);
  const SHOP_RESTOCK_DROP_TIERS = Object.freeze({
    A: Object.freeze({ id: 'A', label: '2~5枚铜币', weight: 1 }),
    B: Object.freeze({ id: 'B', label: '1枚铜币+1枚镍币', weight: 1 }),
    C: Object.freeze({ id: 'C', label: '2枚银币', weight: 1 }),
  });
  const SHOP_DROP_COIN_VALUES = Object.freeze({
    penny: 1,
    nickel: 5,
    dime: 10,
  });
  // 商店 278×256 地面安全散落锚点（避开 6 件商品位与左上角「入口」按钮，围绕补货机残骸与地板边缘分布）
  const SHOP_DROP_SCATTER_ANCHORS = Object.freeze([
    Object.freeze({ x: 20, y: 78 }),
    Object.freeze({ x: 76, y: 62 }),
    Object.freeze({ x: 124, y: 102 }),
    Object.freeze({ x: 12, y: 118 }),
    Object.freeze({ x: 234, y: 108 }),
  ]);
  const DEEP_POCKETS_FEATURED_WEIGHT = 8;
  const UNCOLLECTED_ITEM_WEIGHT = 5;
  const COLLECTED_ITEM_WEIGHT = 1;
  const TREASURE_QUALITY_WEIGHTS = Object.freeze({
    0: 0.8,
    1: 1.0,
    2: 1.4,
    3: 1.6,
    4: 1.2,
  });

  const DICE_FACE_META = Object.freeze({
    1: Object.freeze({
      pips: 1,
      title: '1 点 · 货架半价重随',
      preview: '免费重随商店全架 5 件道具并全场半价（7¢）',
      sfx: 'book_page_turn',
    }),
    2: Object.freeze({
      pips: 2,
      title: '2 点 · 拾取物化财',
      preview: '立即获得 +2 钥匙与 +10¢（遵守 99 / 999 上限）',
      sfx: 'penny_pickup',
    }),
    3: Object.freeze({
      pips: 3,
      title: '3 点 · 修复与高品保底',
      preview: '修复补货机、免费刷新商店，格 0 保底未收集 Q3/Q4 兼容道具',
      sfx: 'menu_note_appear',
    }),
    4: Object.freeze({
      pips: 4,
      title: '4 点 · 随机图鉴空投',
      preview: '直接赠送 1 件未收集的随机道具入库图鉴',
      sfx: 'flute',
    }),
    5: Object.freeze({
      pips: 5,
      title: '5 点 · 遗忘重开',
      preview: '修复并重置补货机计数，赠送 1 次免钥匙宝箱房开启资格',
      sfx: 'paper_in',
    }),
    6: Object.freeze({
      pips: 6,
      title: '6 点 · 终极六点大重随',
      preview: '赠送 1 件未收集 Q3/Q4 高品道具，并修复补货机+刷新半价商店',
      sfx: 'flute',
    }),
  });

  const DEFAULT_BASEMENT_STATE = Object.freeze({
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

  function isPlainObject(val) {
    return Object.prototype.toString.call(val) === '[object Object]';
  }

  function resolveNowMs(options) {
    if (options && typeof options.now === 'function') {
      const val = options.now();
      if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.floor(val);
    }
    if (options && typeof options.now === 'number' && Number.isFinite(options.now) && options.now >= 0) {
      return Math.floor(options.now);
    }
    if (options && typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs >= 0) {
      return Math.floor(options.nowMs);
    }
    return Date.now();
  }

  function createSafeRng(options) {
    const rawRng = options && typeof options.rng === 'function' ? options.rng : Math.random;
    return () => {
      const v = Number(rawRng());
      if (!Number.isFinite(v)) return 0;
      if (v <= 0) return 0;
      if (v >= 1) return 1 - 1e-12;
      return v;
    };
  }

  function sanitizeDateString(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  }

  function sanitizeCollectedIds(rawIds) {
    if (!Array.isArray(rawIds)) return [];
    const set = new Set();
    for (let i = 0; i < rawIds.length; i += 1) {
      const num = Number(rawIds[i]);
      if (Number.isSafeInteger(num) && num > 0 && !EXCLUDED_POOL_SET.has(num)) {
        set.add(num);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }

  function appendCollectedId(collectedIds, itemId) {
    const list = sanitizeCollectedIds(collectedIds);
    const numericId = Number(itemId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0 || EXCLUDED_POOL_SET.has(numericId)) {
      return { ids: list, isNew: false };
    }
    if (list.includes(numericId)) {
      return { ids: list, isNew: false };
    }
    const next = list.concat(numericId).sort((a, b) => a - b);
    return { ids: next, isNew: true };
  }

  function sanitizeShopkeeperVariant(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const floored = Math.floor(num);
    if (floored < 0 || floored >= SHOPKEEPER_VARIANT_COUNT) {
      return ((floored % SHOPKEEPER_VARIANT_COUNT) + SHOPKEEPER_VARIANT_COUNT) % SHOPKEEPER_VARIANT_COUNT;
    }
    return floored;
  }

  function pickShopkeeperVariant(rng) {
    return Math.min(SHOPKEEPER_VARIANT_COUNT - 1, Math.max(0, Math.floor(rng() * SHOPKEEPER_VARIANT_COUNT)));
  }

  function sanitizeShopSlot(rawSlot, expectedIndex) {
    if (!isPlainObject(rawSlot)) return null;
    const isKeySlot = expectedIndex === SHOP_KEY_SLOT_INDEX || rawSlot.kind === 'key';
    if (isKeySlot) {
      return {
        index: SHOP_KEY_SLOT_INDEX,
        kind: 'key',
        featured: false,
        empty: false,
        itemId: null,
        price:
          typeof rawSlot.price === 'number' && Number.isFinite(rawSlot.price) && rawSlot.price > 0
            ? Math.floor(rawSlot.price)
            : SHOP_KEY_PRICE,
        originalPrice: SHOP_KEY_PRICE,
        discounted: false,
        sold: Boolean(rawSlot.sold),
      };
    }

    // 槽 0 允许在特殊池全部收集完毕后直接置空（empty: true, itemId: null, sold: false）
    if (expectedIndex === SHOP_FEATURED_SLOT_INDEX && (rawSlot.empty === true || rawSlot.itemId === null)) {
      return {
        index: SHOP_FEATURED_SLOT_INDEX,
        kind: 'item',
        featured: true,
        empty: true,
        itemId: null,
        price: 0,
        originalPrice: SHOP_ITEM_PRICE,
        discounted: false,
        sold: false,
      };
    }

    const itemId = Number(rawSlot.itemId);
    if (!Number.isSafeInteger(itemId) || itemId <= 0) return null;
    const price =
      typeof rawSlot.price === 'number' && Number.isFinite(rawSlot.price) && rawSlot.price > 0
        ? Math.floor(rawSlot.price)
        : SHOP_ITEM_PRICE;
    const originalPrice =
      typeof rawSlot.originalPrice === 'number' && Number.isFinite(rawSlot.originalPrice) && rawSlot.originalPrice > 0
        ? Math.floor(rawSlot.originalPrice)
        : SHOP_ITEM_PRICE;
    return {
      index: expectedIndex,
      kind: 'item',
      featured: expectedIndex === SHOP_FEATURED_SLOT_INDEX,
      empty: false,
      itemId,
      price,
      originalPrice,
      discounted: Boolean(rawSlot.discounted || price < originalPrice),
      sold: Boolean(rawSlot.sold),
    };
  }

  function sanitizeShopSlots(rawSlots) {
    if (!Array.isArray(rawSlots) || rawSlots.length !== SHOP_SLOT_COUNT) return [];
    const normalized = [];
    const seenItems = new Set();
    for (let i = 0; i < SHOP_SLOT_COUNT; i += 1) {
      const slot = sanitizeShopSlot(rawSlots[i], i);
      if (!slot) return [];
      if (i < SHOP_KEY_SLOT_INDEX) {
        if (slot.kind !== 'item') return [];
        if (slot.empty && i === SHOP_FEATURED_SLOT_INDEX) {
          normalized.push(slot);
          continue;
        }
        if (slot.empty || !Number.isSafeInteger(slot.itemId) || seenItems.has(slot.itemId)) return [];
        seenItems.add(slot.itemId);
      } else if (slot.kind !== 'key') {
        return [];
      }
      normalized.push(slot);
    }
    return normalized;
  }

  function sanitizeTreasureRoom(raw) {
    if (!isPlainObject(raw) || raw.unlocked !== true) return null;
    const itemId = Number(raw.itemId);
    if (!Number.isSafeInteger(itemId) || itemId <= 0) return null;
    const claimed = Boolean(raw.claimed);
    const revealed = claimed ? true : Boolean(raw.revealed);
    return {
      unlocked: true,
      itemId,
      revealed,
      claimed,
    };
  }

  function sanitizeDiceRoom(raw) {
    if (!isPlainObject(raw) || raw.unlocked !== true) return null;
    const pips = Number(raw.pips);
    if (!Number.isSafeInteger(pips) || pips < 1 || pips > 6) return null;
    return {
      unlocked: true,
      pips,
      triggered: Boolean(raw.triggered),
    };
  }

  function sanitizeLastDiceResult(raw) {
    if (!isPlainObject(raw)) return null;
    const pips = Number(raw.pips);
    if (!Number.isSafeInteger(pips) || pips < 1 || pips > 6) return null;
    const meta = DICE_FACE_META[pips];
    const grantedItemId = Number.isSafeInteger(Number(raw.grantedItemId)) && Number(raw.grantedItemId) > 0
      ? Number(raw.grantedItemId)
      : null;
    return {
      pips,
      title: typeof raw.title === 'string' && raw.title.length > 0 ? raw.title : meta.title,
      summary: typeof raw.summary === 'string' ? raw.summary : meta.preview,
      sfx: typeof raw.sfx === 'string' && raw.sfx.length > 0 ? raw.sfx : meta.sfx,
      grantedItemId,
      grantedItemNameZh: typeof raw.grantedItemNameZh === 'string' ? raw.grantedItemNameZh : null,
      deltaCoins: Number.isFinite(raw.deltaCoins) ? Math.floor(raw.deltaCoins) : 0,
      deltaKeys: Number.isFinite(raw.deltaKeys) ? Math.floor(raw.deltaKeys) : 0,
      freeTreasureGranted: Boolean(raw.freeTreasureGranted),
      shopRefreshed: Boolean(raw.shopRefreshed),
      shopHalfPrice: Boolean(raw.shopHalfPrice),
      restockRepaired: Boolean(raw.restockRepaired),
      timestamp: Number.isFinite(raw.timestamp) && raw.timestamp >= 0 ? Math.floor(raw.timestamp) : 0,
    };
  }

  function sanitizeShopRestockDrops(rawDrops) {
    if (!Array.isArray(rawDrops)) return [];
    const out = [];
    const seen = new Set();
    for (let i = 0; i < rawDrops.length && out.length < 8; i += 1) {
      const d = rawDrops[i];
      if (!isPlainObject(d)) continue;
      const kind = d.kind === 'dime' || d.kind === 'nickel' ? d.kind : d.kind === 'penny' ? 'penny' : null;
      if (!kind) continue;
      const id = typeof d.id === 'string' && d.id.trim().length > 0 ? d.id.trim().slice(0, 32) : `drop-${i}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const value = SHOP_DROP_COIN_VALUES[kind];
      const anchor = SHOP_DROP_SCATTER_ANCHORS[out.length % SHOP_DROP_SCATTER_ANCHORS.length];
      const x = Number.isFinite(d.x) ? Math.min(246, Math.max(4, Math.round(d.x))) : anchor.x;
      const y = Number.isFinite(d.y) ? Math.min(224, Math.max(54, Math.round(d.y))) : anchor.y;
      out.push({
        id,
        kind,
        value,
        x,
        y,
        collected: Boolean(d.collected),
      });
    }
    return out;
  }

  function rollRestockExplosionDrops(rng, options = {}) {
    const customWeights = options && isPlainObject(options.dropTierWeights) ? options.dropTierWeights : null;
    const tierEntries = ['A', 'B', 'C'].map((tierId) => {
      const w =
        customWeights && typeof customWeights[tierId] === 'number' && Number.isFinite(customWeights[tierId])
          ? Math.max(0, customWeights[tierId])
          : SHOP_RESTOCK_DROP_TIERS[tierId].weight;
      return { item: tierId, weight: w };
    });
    const tier = pickWeighted(tierEntries, rng) || 'A';

    const kinds = [];
    if (tier === 'A') {
      const count = 2 + Math.floor(rng() * 4); // 2~5 枚铜币
      for (let i = 0; i < count; i += 1) kinds.push('penny');
    } else if (tier === 'B') {
      kinds.push('penny', 'nickel');
    } else {
      kinds.push('dime', 'dime');
    }

    const drops = kinds.map((kind, idx) => {
      const anchor = SHOP_DROP_SCATTER_ANCHORS[idx % SHOP_DROP_SCATTER_ANCHORS.length];
      const jx = Math.round((rng() - 0.5) * 8);
      const jy = Math.round((rng() - 0.5) * 6);
      return {
        id: `drop-${idx}`,
        kind,
        value: SHOP_DROP_COIN_VALUES[kind],
        x: Math.min(246, Math.max(4, anchor.x + jx)),
        y: Math.min(224, Math.max(54, anchor.y + jy)),
        collected: false,
      };
    });

    return { tier, drops };
  }

  function sanitizeBasementState(raw) {
    const src = isPlainObject(raw) ? raw : {};
    const restockCount =
      typeof src.shop_restock_count === 'number' && Number.isFinite(src.shop_restock_count) && src.shop_restock_count >= 0
        ? Math.floor(src.shop_restock_count)
        : 0;
    const restockLastTs =
      typeof src.shop_restock_last_ts === 'number' && Number.isFinite(src.shop_restock_last_ts) && src.shop_restock_last_ts >= 0
        ? Math.floor(src.shop_restock_last_ts)
        : 0;
    const treasureLastOpenTs =
      typeof src.treasure_last_open_ts === 'number' && Number.isFinite(src.treasure_last_open_ts) && src.treasure_last_open_ts >= 0
        ? Math.floor(src.treasure_last_open_ts)
        : 0;
    const quickRefreshLastTs =
      typeof src.quick_refresh_last_ts === 'number' &&
      Number.isFinite(src.quick_refresh_last_ts) &&
      src.quick_refresh_last_ts >= 0
        ? Math.floor(src.quick_refresh_last_ts)
        : 0;
    return {
      collected_item_ids: sanitizeCollectedIds(src.collected_item_ids),
      shop_unlocked_date: sanitizeDateString(src.shop_unlocked_date),
      shop_date: sanitizeDateString(src.shop_date),
      shop_slots: sanitizeShopSlots(src.shop_slots),
      shop_restock_count: restockCount,
      shop_restock_broken: Boolean(src.shop_restock_broken),
      shop_restock_last_ts: restockLastTs,
      shop_restock_drops: sanitizeShopRestockDrops(src.shop_restock_drops),
      shop_pending_half_price: Boolean(src.shop_pending_half_price),
      shopkeeper_variant: sanitizeShopkeeperVariant(src.shopkeeper_variant),
      free_treasure_open: Boolean(src.free_treasure_open),
      treasure_last_open_ts: treasureLastOpenTs,
      quick_refresh_last_ts: quickRefreshLastTs,
      treasure_room: sanitizeTreasureRoom(src.treasure_room),
      dice_room: sanitizeDiceRoom(src.dice_room),
      last_dice_result: sanitizeLastDiceResult(src.last_dice_result),
    };
  }

  function getRestockBreakChance(restockCount) {
    const safeCount =
      typeof restockCount === 'number' && Number.isFinite(restockCount) && restockCount >= 0
        ? Math.floor(restockCount)
        : 0;
    const idx = Math.min(SHOP_RESTOCK_BREAK_RATES.length - 1, safeCount);
    return SHOP_RESTOCK_BREAK_RATES[idx];
  }

  function pickWeighted(entries, rng) {
    let totalWeight = 0;
    const valid = [];
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (e && e.item && typeof e.weight === 'number' && Number.isFinite(e.weight) && e.weight > 0) {
        valid.push(e);
        totalWeight += e.weight;
      }
    }
    if (valid.length === 0 || totalWeight <= 0) return null;
    let roll = rng() * totalWeight;
    for (let i = 0; i < valid.length; i += 1) {
      roll -= valid[i].weight;
      if (roll < 0) return valid[i].item;
    }
    return valid[valid.length - 1].item;
  }

  function ensureCatalog(catalog) {
    if (catalog && Array.isArray(catalog.items) && catalog.items.length > 0 && catalog.byId instanceof Map) {
      return catalog;
    }
    return itemCatalog.createFallbackCatalog();
  }

  function syncEconomyWithCollection(economy, collectedItemIds, options = {}) {
    const ecoConfig = options && options.economyConfig ? options.economyConfig : null;
    if (typeof economyCore.syncDeepPockets === 'function') {
      return economyCore.syncDeepPockets(economy, collectedItemIds, ecoConfig);
    }
    const sanitized = economyCore.sanitizeEconomyState(economy, ecoConfig);
    if (Array.isArray(collectedItemIds) && collectedItemIds.includes(DEEP_POCKETS_ITEM_ID) && !sanitized.has_deep_pockets) {
      return economyCore.sanitizeEconomyState(Object.assign({}, sanitized, { has_deep_pockets: true }), ecoConfig);
    }
    return sanitized;
  }

  function getTreasureCooldownRemainingMs(basement, nowMs) {
    const cur = sanitizeBasementState(basement);
    if (cur.treasure_room && cur.treasure_room.unlocked && !cur.treasure_room.claimed) {
      return 0;
    }
    if (!cur.treasure_last_open_ts || cur.treasure_last_open_ts <= 0) {
      return 0;
    }
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
    if (safeNow < cur.treasure_last_open_ts) {
      return 0;
    }
    const elapsed = safeNow - cur.treasure_last_open_ts;
    if (elapsed >= TREASURE_COOLDOWN_MS) {
      return 0;
    }
    return TREASURE_COOLDOWN_MS - elapsed;
  }

  function getShopRestockCooldownRemainingMs(basement, nowMs) {
    const cur = sanitizeBasementState(basement);
    if (!cur.shop_restock_broken || !cur.shop_restock_last_ts || cur.shop_restock_last_ts <= 0) {
      return 0;
    }
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
    if (safeNow < cur.shop_restock_last_ts) {
      return 0;
    }
    const elapsed = safeNow - cur.shop_restock_last_ts;
    if (elapsed >= SHOP_RESTOCK_REFRESH_MS) {
      return 0;
    }
    return SHOP_RESTOCK_REFRESH_MS - elapsed;
  }

  function getQuickRefreshCooldownRemainingMs(basement, nowMs) {
    const cur = sanitizeBasementState(basement);
    if (!cur.quick_refresh_last_ts || cur.quick_refresh_last_ts <= 0) {
      return 0;
    }
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
    if (safeNow < cur.quick_refresh_last_ts) {
      return 0;
    }
    const elapsed = safeNow - cur.quick_refresh_last_ts;
    if (elapsed >= QUICK_REFRESH_COOLDOWN_MS) {
      return 0;
    }
    return QUICK_REFRESH_COOLDOWN_MS - elapsed;
  }

  /**
   * 一键立即刷新补货机（清除炸毁残骸、补货计数、冷却时间戳与残留掉落物）与宝箱房冷却。
   * 带 10 分钟（600000ms）持久化冷却（quick_refresh_last_ts），重开桌宠不重置剩余冷却。
   */
  function forceRefreshCooldowns(basementInput, options = {}) {
    const nowMs = resolveNowMs(options);
    const { basement: cur } = refreshBasementForDate(basementInput, { nowMs });
    const remainingMs = getQuickRefreshCooldownRemainingMs(cur, nowMs);
    if (remainingMs > 0) {
      const remainMin = Math.max(1, Math.ceil(remainingMs / 60000));
      return {
        ok: false,
        reason: 'cooldown',
        remainingMs,
        cooldownMs: QUICK_REFRESH_COOLDOWN_MS,
        basement: cur,
        message: `一键刷新冷却中（剩余 ${remainMin} 分钟，每 10 分钟可用 1 次）`,
      };
    }
    const next = Object.assign({}, cur, {
      shop_restock_broken: false,
      shop_restock_count: 0,
      shop_restock_last_ts: 0,
      shop_restock_drops: [],
      treasure_last_open_ts: 0,
      quick_refresh_last_ts: nowMs,
    });
    return {
      ok: true,
      reason: 'cooldowns_refreshed',
      cooldownMs: QUICK_REFRESH_COOLDOWN_MS,
      remainingMs: QUICK_REFRESH_COOLDOWN_MS,
      basement: next,
      message: '已刷新补货机与宝箱房（冷却 10 分钟）',
    };
  }

  /**
   * 跨自然日自愈 & 补货机 3 分钟自动刷新恢复：
   *   - 商店仅当天常开，跨自然日自动恢复锁定、清空旧货架、自动修复炸毁的补货机并归零补货计数。
   *   - 只要距 shop_restock_last_ts 已满 3 分钟（180000ms），无论补货机当前是否已炸毁，
   *     均自动重置为一台全新的完好补货机（broken=false, count=0, last_ts=0, drops=[]）。
   *   - 不影响已收集图鉴、未领取宝箱房、未触发骰子房与免钥匙宝箱资格。
   */
  function refreshBasementForDate(basement, options = {}) {
    const cur = sanitizeBasementState(basement);
    const nowMs = resolveNowMs(options);
    const today = economyCore.getLocalDateKey(nowMs);

    const shopDateStale = Boolean(cur.shop_date && cur.shop_date !== today);
    const unlockStale = Boolean(cur.shop_unlocked_date && cur.shop_unlocked_date !== today);
    const crossedDay = Boolean(shopDateStale || unlockStale);

    let next = cur;
    if (crossedDay) {
      next = Object.assign({}, next, {
        shop_unlocked_date: cur.shop_unlocked_date === today ? today : '',
        shop_date: shopDateStale ? '' : cur.shop_date,
        shop_slots: shopDateStale || unlockStale ? [] : cur.shop_slots,
        shop_restock_count: 0,
        shop_restock_broken: false,
        shop_restock_last_ts: 0,
        shop_restock_drops: [],
        shop_pending_half_price: shopDateStale ? false : cur.shop_pending_half_price,
      });
    }

    const restockRefreshed = Boolean(
      next.shop_restock_last_ts > 0 &&
        nowMs >= next.shop_restock_last_ts &&
        nowMs - next.shop_restock_last_ts >= SHOP_RESTOCK_REFRESH_MS
    );
    if (restockRefreshed) {
      next = Object.assign({}, next, {
        shop_restock_broken: false,
        shop_restock_count: 0,
        shop_restock_last_ts: 0,
        shop_restock_drops: [],
      });
    }

    return { basement: next, today, crossedDay, restockRefreshed };
  }

  /**
   * 槽 0 专属抽取：严格仅从 SPECIAL_ITEM_POOL 中抽取尚未收集的道具；
   * 若特殊池内全部道具已收集完毕，直接返回 null（槽 0 置空），严禁塞入普通池道具替代！
   */
  function pickSpecialSlotItem(catalog, collectedSet, rng, options = {}) {
    const specialItems = Array.isArray(catalog.specialItemPool)
      ? catalog.specialItemPool
      : catalog.items.filter((it) => itemCatalog.SPECIAL_ITEM_POOL.includes(it.id));

    const uncollectedSpecial = specialItems.filter((it) => !collectedSet.has(it.id));
    if (uncollectedSpecial.length === 0) {
      return null;
    }

    if (options.guaranteeFeaturedQ34) {
      const highQualitySpecial = uncollectedSpecial.filter((it) => it.quality >= 3);
      if (highQualitySpecial.length > 0) {
        return pickWeighted(
          highQualitySpecial.map((item) => ({ item, weight: 1 })),
          rng
        );
      }
    }

    return pickWeighted(
      uncollectedSpecial.map((item) => ({
        item,
        weight: item.id === DEEP_POCKETS_ITEM_ID ? DEEP_POCKETS_FEATURED_WEIGHT : 1,
      })),
      rng
    );
  }

  /**
   * 生成商店六格货架（独立特殊池与普通池彻底分离）：
   *   - 槽 0（中排左 · 特殊道具位）：只从 SPECIAL_ITEM_POOL 抽取尚未收集项；全部收集后直接置空（empty: true, itemId: null, sold: false）
   *   - 槽 1–4（下排 4 格 · 随机普通道具）：只从 NORMAL_ITEM_POOL 不重样随机抽取（未收集加权）
   *   - 槽 5（中排右 · 固定钥匙位）：固定 5¢ 钥匙
   */
  function generateShopSlots(catalogInput, collectedIds, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const rng = createSafeRng(options);
    const collectedSet = new Set(sanitizeCollectedIds(collectedIds));
    const halfPrice = Boolean(options.halfPrice);
    const itemPrice = halfPrice ? SHOP_HALF_PRICE : SHOP_ITEM_PRICE;

    const usedIds = new Set();
    const slots = [];

    // 槽 0：独立特殊池位（特殊池买空则直接置空，严禁普通池替代）
    const slot0Item = pickSpecialSlotItem(catalog, collectedSet, rng, {
      guaranteeFeaturedQ34: Boolean(options.guaranteeFeaturedQ34),
    });
    if (slot0Item) {
      usedIds.add(slot0Item.id);
      slots.push({
        index: SHOP_FEATURED_SLOT_INDEX,
        kind: 'item',
        featured: true,
        empty: false,
        itemId: slot0Item.id,
        price: itemPrice,
        originalPrice: SHOP_ITEM_PRICE,
        discounted: halfPrice,
        sold: false,
      });
    } else {
      slots.push({
        index: SHOP_FEATURED_SLOT_INDEX,
        kind: 'item',
        featured: true,
        empty: true,
        itemId: null,
        price: 0,
        originalPrice: SHOP_ITEM_PRICE,
        discounted: false,
        sold: false,
      });
    }

    // 槽 1–4：严格只从 NORMAL_ITEM_POOL 随机抽取 4 件（同架不重、未收集优先、剔除 EXCLUDED_POOL_ITEM_IDS）
    const normalPool = (
      Array.isArray(catalog.normalItemPool)
        ? catalog.normalItemPool
        : catalog.items.filter((it) => !itemCatalog.SPECIAL_ITEM_POOL.includes(it.id))
    ).filter((it) => !EXCLUDED_POOL_SET.has(it.id));

    for (let idx = 1; idx < SHOP_KEY_SLOT_INDEX; idx += 1) {
      const candidates = normalPool.filter((it) => !usedIds.has(it.id));
      const picked = pickWeighted(
        candidates.map((item) => ({
          item,
          weight: collectedSet.has(item.id) ? COLLECTED_ITEM_WEIGHT : UNCOLLECTED_ITEM_WEIGHT,
        })),
        rng
      );
      if (!picked) break;
      usedIds.add(picked.id);
      slots.push({
        index: idx,
        kind: 'item',
        featured: false,
        empty: false,
        itemId: picked.id,
        price: itemPrice,
        originalPrice: SHOP_ITEM_PRICE,
        discounted: halfPrice,
        sold: false,
      });
    }

    // 槽 5：中排右固定钥匙（5¢）
    slots.push({
      index: SHOP_KEY_SLOT_INDEX,
      kind: 'key',
      featured: false,
      empty: false,
      itemId: null,
      price: SHOP_KEY_PRICE,
      originalPrice: SHOP_KEY_PRICE,
      discounted: false,
      sold: false,
    });

    return slots;
  }

  /**
   * 商店开门（1 钥匙解锁 → 当天常开，再次进入 0 钥匙消耗）。
   */
  function openShop(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const { basement: curBasement, today } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (curBasement.shop_unlocked_date === today) {
      let nextBasement = curBasement;
      if (curBasement.shop_slots.length !== SHOP_SLOT_COUNT) {
        const rng = createSafeRng(options);
        const slots = generateShopSlots(catalog, curBasement.collected_item_ids, {
          rng,
          halfPrice: curBasement.shop_pending_half_price,
        });
        nextBasement = Object.assign({}, curBasement, {
          shop_date: today,
          shop_slots: slots,
          shop_pending_half_price: false,
          shopkeeper_variant: pickShopkeeperVariant(rng),
        });
      }
      return {
        ok: true,
        reason: 'shop_already_open',
        alreadyOpen: true,
        keysSpent: 0,
        economy: curEconomy,
        basement: nextBasement,
        message: '商店今日已敞开，可自由进出',
      };
    }

    const spendRes = economyCore.spendKeys(curEconomy, SHOP_OPEN_KEY_COST, {
      nowMs,
      config: options.economyConfig,
    });
    if (!spendRes.ok) {
      return {
        ok: false,
        reason: 'insufficient_keys',
        alreadyOpen: false,
        keysSpent: 0,
        cost: SHOP_OPEN_KEY_COST,
        economy: curEconomy,
        basement: curBasement,
        message: `钥匙不足（开启商店需要 ${SHOP_OPEN_KEY_COST} 把钥匙，当前 ${curEconomy.keys} 把）`,
      };
    }

    const rng = createSafeRng(options);
    const reuseTodayShelf = curBasement.shop_date === today && curBasement.shop_slots.length === SHOP_SLOT_COUNT;
    const slots = reuseTodayShelf
      ? curBasement.shop_slots
      : generateShopSlots(catalog, curBasement.collected_item_ids, {
          rng,
          halfPrice: curBasement.shop_pending_half_price,
        });

    const nextBasement = Object.assign({}, curBasement, {
      shop_unlocked_date: today,
      shop_date: today,
      shop_slots: slots,
      shop_pending_half_price: false,
      shopkeeper_variant: reuseTodayShelf ? curBasement.shopkeeper_variant : pickShopkeeperVariant(rng),
    });

    return {
      ok: true,
      reason: 'shop_opened',
      alreadyOpen: false,
      keysSpent: SHOP_OPEN_KEY_COST,
      economy: spendRes.economy,
      basement: nextBasement,
      message: '消耗 1 把钥匙，商店今日已敞开！',
    };
  }

  /**
   * 购买商店货架指定槽位（0–4 为道具，5 为固定 5¢ 钥匙）。
   */
  function buyShopSlot(economyInput, basementInput, catalogInput, slotIndex, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const { basement: curBasement, today } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (curBasement.shop_unlocked_date !== today) {
      return {
        ok: false,
        reason: 'shop_locked',
        economy: curEconomy,
        basement: curBasement,
        message: '请先花费 1 把钥匙打开商店门',
      };
    }

    const idx = Number(slotIndex);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= SHOP_SLOT_COUNT || !curBasement.shop_slots[idx]) {
      return {
        ok: false,
        reason: 'invalid_slot',
        economy: curEconomy,
        basement: curBasement,
        message: '无效的商店货架槽位',
      };
    }

    const slot = curBasement.shop_slots[idx];
    if (slot.empty || (slot.kind === 'item' && slot.itemId === null)) {
      return {
        ok: false,
        reason: 'slot_empty',
        slotIndex: idx,
        economy: curEconomy,
        basement: curBasement,
        message: '该货架位置已空',
      };
    }
    if (slot.sold) {
      return {
        ok: false,
        reason: 'already_sold',
        slotIndex: idx,
        economy: curEconomy,
        basement: curBasement,
        message: '该货架商品已售罄',
      };
    }

    if (slot.kind === 'key') {
      if (curEconomy.keys >= economyCore.DEFAULT_KEY_CAP) {
        return {
          ok: false,
          reason: 'key_cap_reached',
          slotIndex: idx,
          kind: 'key',
          economy: curEconomy,
          basement: curBasement,
          message: `钥匙已达上限（${economyCore.DEFAULT_KEY_CAP}），无需购买`,
        };
      }
      const payRes = economyCore.spendCoins(curEconomy, slot.price, {
        nowMs,
        config: options.economyConfig,
      });
      if (!payRes.ok) {
        return {
          ok: false,
          reason: 'insufficient_coins',
          slotIndex: idx,
          kind: 'key',
          cost: slot.price,
          economy: curEconomy,
          basement: curBasement,
          message: `金币不足（需要 ${slot.price}¢，当前 ${curEconomy.coins}¢）`,
        };
      }
      const keyRes = economyCore.addKeys(payRes.economy, 1, {
        nowMs,
        config: options.economyConfig,
      });
      const nextSlots = curBasement.shop_slots.map((s, i) => (i === idx ? Object.assign({}, s, { sold: true }) : s));
      const nextBasement = Object.assign({}, curBasement, { shop_slots: nextSlots });
      return {
        ok: true,
        reason: 'bought_key',
        slotIndex: idx,
        kind: 'key',
        spentCoins: slot.price,
        keysAdded: keyRes.pocketAdded,
        economy: keyRes.economy,
        basement: nextBasement,
        message: `花费 ${slot.price}¢ 购得 1 把钥匙`,
      };
    }

    const payRes = economyCore.spendCoins(curEconomy, slot.price, {
      nowMs,
      config: options.economyConfig,
    });
    if (!payRes.ok) {
      return {
        ok: false,
        reason: 'insufficient_coins',
        slotIndex: idx,
        kind: 'item',
        itemId: slot.itemId,
        cost: slot.price,
        economy: curEconomy,
        basement: curBasement,
        message: `金币不足（需要 ${slot.price}¢，当前 ${curEconomy.coins}¢）`,
      };
    }

    const { ids: nextCollected, isNew } = appendCollectedId(curBasement.collected_item_ids, slot.itemId);
    const nextSlots = curBasement.shop_slots.map((s, i) => (i === idx ? Object.assign({}, s, { sold: true }) : s));
    const nextBasement = Object.assign({}, curBasement, {
      collected_item_ids: nextCollected,
      shop_slots: nextSlots,
    });

    const deepPocketsUnlocked = !payRes.economy.has_deep_pockets && slot.itemId === DEEP_POCKETS_ITEM_ID;
    const nextEconomy = syncEconomyWithCollection(payRes.economy, nextCollected, options);
    const item = itemCatalog.getItemById(catalog, slot.itemId);
    const itemName = item ? item.name_zh : `#${slot.itemId}`;

    return {
      ok: true,
      reason: 'bought_item',
      slotIndex: idx,
      kind: 'item',
      itemId: slot.itemId,
      item,
      isNewCollectible: isNew,
      deepPocketsUnlocked,
      spentCoins: slot.price,
      economy: nextEconomy,
      basement: nextBasement,
      message: deepPocketsUnlocked
        ? `购入「${itemName}」(-${slot.price}¢)，硬币上限解锁至 999！`
        : `购入「${itemName}」(-${slot.price}¢)`,
    };
  }

  /**
   * 商店补货机：
   *   - 每次点击随机扣除 1–5¢（金币为 0 时拦截；金币 1–4¢ 时扣除 1 到当前余量之间的随机值）；
   *   - 按原有递增概率判定炸机（0%/0%/15%/30%/50%）；
   *   - 刷新货架并在未炸时随机刷新商店店长雕像索引（shopkeeper_variant: 0..11）。
   */
  function restockShop(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const rng = createSafeRng(options);
    const { basement: curBasement, today } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (curBasement.shop_unlocked_date !== today) {
      return {
        ok: false,
        reason: 'shop_locked',
        economy: curEconomy,
        basement: curBasement,
        message: '商店尚未开门，无法使用补货机',
      };
    }

    if (curBasement.shop_restock_broken) {
      return {
        ok: false,
        reason: 'restock_broken',
        economy: curEconomy,
        basement: curBasement,
        message: '补货机已炸毁（次日自动修复，或通过骰子房 3/5/6 点修复）',
      };
    }

    if (curEconomy.coins < SHOP_RESTOCK_MIN_COST) {
      return {
        ok: false,
        reason: 'insufficient_coins',
        cost: SHOP_RESTOCK_MIN_COST,
        economy: curEconomy,
        basement: curBasement,
        message: '金币不足（补货至少需要 1¢）',
      };
    }

    const maxAffordable = Math.min(SHOP_RESTOCK_MAX_COST, curEconomy.coins);
    const restockCost = Math.min(
      maxAffordable,
      Math.max(SHOP_RESTOCK_MIN_COST, Math.floor(rng() * maxAffordable) + 1)
    );

    const payRes = economyCore.spendCoins(curEconomy, restockCost, {
      nowMs,
      config: options.economyConfig,
    });
    if (!payRes.ok) {
      return {
        ok: false,
        reason: 'insufficient_coins',
        cost: restockCost,
        economy: curEconomy,
        basement: curBasement,
        message: `金币不足（需要 ${restockCost}¢，当前 ${curEconomy.coins}¢）`,
      };
    }

    const breakChance = getRestockBreakChance(curBasement.shop_restock_count);
    const nextRestockCount = curBasement.shop_restock_count + 1;
    const slots = generateShopSlots(catalog, curBasement.collected_item_ids, {
      rng,
      halfPrice: false,
    });
    const exploded = breakChance > 0 && rng() < breakChance;
    const nextShopkeeperVariant = exploded
      ? curBasement.shopkeeper_variant
      : pickShopkeeperVariant(rng);
    const rolledExplosion = exploded ? rollRestockExplosionDrops(rng, options) : null;

    const nextBasement = Object.assign({}, curBasement, {
      shop_date: today,
      shop_slots: slots,
      shop_restock_count: nextRestockCount,
      shop_restock_broken: exploded,
      shop_restock_last_ts: nowMs,
      shop_restock_drops: rolledExplosion ? rolledExplosion.drops : curBasement.shop_restock_drops,
      shop_pending_half_price: false,
      shopkeeper_variant: nextShopkeeperVariant,
    });

    return {
      ok: true,
      reason: exploded ? 'restocked_and_broken' : 'restocked',
      spentCoins: restockCost,
      restockCount: nextRestockCount,
      breakChance,
      exploded,
      dropTier: rolledExplosion ? rolledExplosion.tier : null,
      explosionDrops: rolledExplosion ? rolledExplosion.drops : [],
      shopkeeperVariant: nextShopkeeperVariant,
      economy: payRes.economy,
      basement: nextBasement,
      message: exploded
        ? `花费 ${restockCost}¢ 补货，补货机炸毁了！`
        : `花费 ${restockCost}¢ 补货成功`,
    };
  }

  /**
   * 拾取商店补货机炸毁后散落在地的硬币（支持单枚 dropId 或一键拾取 dropId='all'/null）。
   * 严格走 economyCore.addCoins 上限（has_deep_pockets ? 999 : 99）与 total_coins_earned 累计；
   * 若当前硬币已达上限则拦截返回 { ok: false, reason: 'coin_cap_reached' }，保留地上硬币不吞币。
   */
  function collectShopRestockDrop(economyInput, basementInput, dropId = null, options = {}) {
    const nowMs = resolveNowMs(options);
    const { basement: curBasement } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    const activeDrops = curBasement.shop_restock_drops.filter((d) => !d.collected);
    if (activeDrops.length === 0) {
      return {
        ok: false,
        reason: 'no_drops',
        added: 0,
        pocketAdded: 0,
        collectedCount: 0,
        economy: curEconomy,
        basement: curBasement,
        message: '地上没有可拾取的硬币',
      };
    }

    const collectAll = dropId === null || dropId === undefined || dropId === '' || dropId === 'all';
    const targets = collectAll ? activeDrops : activeDrops.filter((d) => d.id === String(dropId));
    if (targets.length === 0) {
      return {
        ok: false,
        reason: 'drop_not_found',
        added: 0,
        pocketAdded: 0,
        collectedCount: 0,
        economy: curEconomy,
        basement: curBasement,
        message: '该枚硬币已被拾取',
      };
    }

    const coinCap =
      typeof economyCore.getCoinCap === 'function'
        ? economyCore.getCoinCap(curEconomy)
        : curEconomy.has_deep_pockets
        ? 999
        : 99;
    if (curEconomy.coins >= coinCap) {
      return {
        ok: false,
        reason: 'coin_cap_reached',
        coinCap,
        added: 0,
        pocketAdded: 0,
        collectedCount: 0,
        economy: curEconomy,
        basement: curBasement,
        message: `硬币已达上限（${coinCap}¢）`,
      };
    }

    const totalValue = targets.reduce((sum, d) => sum + d.value, 0);
    const addRes = economyCore.addCoins(curEconomy, totalValue, {
      nowMs,
      config: options.economyConfig,
    });
    if (!addRes.ok) {
      return {
        ok: false,
        reason: 'add_coins_failed',
        added: 0,
        pocketAdded: 0,
        collectedCount: 0,
        economy: curEconomy,
        basement: curBasement,
        message: '拾取硬币失败',
      };
    }

    const pickedIdSet = new Set(targets.map((d) => d.id));
    const nextDrops = curBasement.shop_restock_drops.map((d) =>
      pickedIdSet.has(d.id) ? Object.assign({}, d, { collected: true }) : d
    );
    const nextBasement = Object.assign({}, curBasement, {
      shop_restock_drops: nextDrops,
    });

    return {
      ok: true,
      reason: collectAll ? 'collected_all_drops' : 'collected_drop',
      added: addRes.added,
      pocketAdded: addRes.pocketAdded,
      coinCap: addRes.coinCap,
      collectedCount: targets.length,
      collectedIds: Array.from(pickedIdSet),
      remainingCount: nextDrops.filter((d) => !d.collected).length,
      economy: addRes.economy,
      basement: nextBasement,
      message: `拾取硬币 +${addRes.pocketAdded}¢`,
    };
  }

  function pickTreasureItem(catalog, collectedSet, rng) {
    const pool = catalog.items.filter((item) => !EXCLUDED_POOL_SET.has(item.id));
    return pickWeighted(
      pool.map((item) => {
        const qualityWeight = TREASURE_QUALITY_WEIGHTS[item.quality] || 1;
        const collectWeight = collectedSet.has(item.id) ? COLLECTED_ITEM_WEIGHT : UNCOLLECTED_ITEM_WEIGHT;
        return { item, weight: qualityWeight * collectWeight };
      }),
      rng
    );
  }

  /**
   * 宝箱房第 1 步：插钥匙开锁（1 钥匙，若有免钥匙资格则消耗 0 钥匙并清零），
   * 预先定好底座道具并以盲视问号隐藏态落盘（绝不提前写入已收集图鉴）。
   */
  function openTreasureRoom(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const rng = createSafeRng(options);
    const { basement: curBasement } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (curBasement.treasure_room && curBasement.treasure_room.unlocked && !curBasement.treasure_room.claimed) {
      return {
        ok: true,
        reason: 'treasure_already_open',
        keysSpent: 0,
        freeOpenUsed: false,
        economy: curEconomy,
        basement: curBasement,
        message: '宝箱房门已打开，点击底座问号揭晓道具吧',
      };
    }

    const cooldownRemainingMs = getTreasureCooldownRemainingMs(curBasement, nowMs);
    if (cooldownRemainingMs > 0) {
      const remainMin = Math.max(1, Math.ceil(cooldownRemainingMs / 60000));
      return {
        ok: false,
        reason: 'cooldown',
        remainingMs: cooldownRemainingMs,
        keysSpent: 0,
        freeOpenUsed: false,
        economy: curEconomy,
        basement: curBasement,
        message: `宝箱房冷却中（剩余 ${remainMin} 分钟）`,
      };
    }

    let nextEconomy = curEconomy;
    let keysSpent = 0;
    let freeOpenUsed = false;
    let nextFreeFlag = curBasement.free_treasure_open;

    if (curBasement.free_treasure_open) {
      freeOpenUsed = true;
      nextFreeFlag = false;
    } else {
      const spendRes = economyCore.spendKeys(curEconomy, TREASURE_OPEN_KEY_COST, {
        nowMs,
        config: options.economyConfig,
      });
      if (!spendRes.ok) {
        return {
          ok: false,
          reason: 'insufficient_keys',
          cost: TREASURE_OPEN_KEY_COST,
          keysSpent: 0,
          freeOpenUsed: false,
          economy: curEconomy,
          basement: curBasement,
          message: `钥匙不足（开启宝箱房需要 ${TREASURE_OPEN_KEY_COST} 把钥匙，当前 ${curEconomy.keys} 把）`,
        };
      }
      nextEconomy = spendRes.economy;
      keysSpent = TREASURE_OPEN_KEY_COST;
    }

    const collectedSet = new Set(curBasement.collected_item_ids);
    const picked = pickTreasureItem(catalog, collectedSet, rng);
    if (!picked) {
      return {
        ok: false,
        reason: 'empty_catalog',
        keysSpent: 0,
        freeOpenUsed: false,
        economy: curEconomy,
        basement: curBasement,
        message: '道具目录为空，无法生成宝箱道具',
      };
    }

    const nextBasement = Object.assign({}, curBasement, {
      free_treasure_open: nextFreeFlag,
      treasure_last_open_ts: nowMs,
      treasure_room: {
        unlocked: true,
        itemId: picked.id,
        revealed: false,
        claimed: false,
      },
    });

    return {
      ok: true,
      reason: 'treasure_opened',
      keysSpent,
      freeOpenUsed,
      economy: nextEconomy,
      basement: nextBasement,
      message: freeOpenUsed
        ? '使用免钥匙资格推开宝箱房！底座上是神秘问号道具…'
        : '消耗 1 把钥匙推开宝箱房！底座上是神秘问号道具…',
    };
  }

  /**
   * 宝箱房第 2 步：点击底座问号揭晓并领取道具，记入已收集图鉴并联动 #416 深口袋。
   */
  function revealAndClaimTreasure(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const { basement: curBasement } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (!curBasement.treasure_room || !curBasement.treasure_room.unlocked) {
      return {
        ok: false,
        reason: 'treasure_locked',
        economy: curEconomy,
        basement: curBasement,
        message: '请先插钥匙开启宝箱房门',
      };
    }

    if (curBasement.treasure_room.claimed) {
      return {
        ok: false,
        reason: 'treasure_already_claimed',
        itemId: curBasement.treasure_room.itemId,
        item: itemCatalog.getItemById(catalog, curBasement.treasure_room.itemId),
        economy: curEconomy,
        basement: curBasement,
        message: '该底座道具已领取',
      };
    }

    const itemId = curBasement.treasure_room.itemId;
    const item = itemCatalog.getItemById(catalog, itemId);
    const { ids: nextCollected, isNew } = appendCollectedId(curBasement.collected_item_ids, itemId);
    const deepPocketsUnlocked = !curEconomy.has_deep_pockets && itemId === DEEP_POCKETS_ITEM_ID;
    const nextEconomy = syncEconomyWithCollection(curEconomy, nextCollected, options);

    const nextBasement = Object.assign({}, curBasement, {
      collected_item_ids: nextCollected,
      treasure_last_open_ts: nowMs,
      treasure_room: {
        unlocked: true,
        itemId,
        revealed: true,
        claimed: true,
      },
    });

    const itemName = item ? item.name_zh : `#${itemId}`;
    return {
      ok: true,
      reason: 'treasure_claimed',
      itemId,
      item,
      isNewCollectible: isNew,
      deepPocketsUnlocked,
      economy: nextEconomy,
      basement: nextBasement,
      message: deepPocketsUnlocked
        ? `揭晓宝箱获得「${itemName}」，硬币上限解锁至 999！`
        : `揭晓宝箱获得「${itemName}」`,
    };
  }

  /**
   * 离开宝箱房：已领取后恢复锁门待开启态（未领取默认保留房间避免浪费钥匙，除非传 force: true）。
   */
  function closeTreasureRoom(basementInput, options = {}) {
    const curBasement = sanitizeBasementState(basementInput);
    if (!curBasement.treasure_room) {
      return {
        ok: true,
        closed: false,
        reason: 'treasure_already_closed',
        basement: curBasement,
      };
    }
    if (!curBasement.treasure_room.claimed && !(options && options.force)) {
      return {
        ok: true,
        closed: false,
        keptOpen: true,
        reason: 'treasure_unclaimed_kept_open',
        basement: curBasement,
      };
    }
    return {
      ok: true,
      closed: true,
      reason: 'treasure_closed',
      basement: Object.assign({}, curBasement, { treasure_room: null }),
    };
  }

  /**
   * 骰子房第 1 步：消耗 2 把钥匙解锁双锁大门，随机生成地板点数 1–6。
   */
  function openDiceRoom(economyInput, basementInput, catalogInput, options = {}) {
    ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const rng = createSafeRng(options);
    const { basement: curBasement } = refreshBasementForDate(basementInput, { nowMs });
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (curBasement.dice_room && curBasement.dice_room.unlocked && !curBasement.dice_room.triggered) {
      return {
        ok: true,
        reason: 'dice_already_open',
        keysSpent: 0,
        pips: curBasement.dice_room.pips,
        economy: curEconomy,
        basement: curBasement,
        message: `骰子房已开启（地板点数：${curBasement.dice_room.pips} 点），点击骰面触发特效`,
      };
    }

    const spendRes = economyCore.spendKeys(curEconomy, DICE_OPEN_KEY_COST, {
      nowMs,
      config: options.economyConfig,
    });
    if (!spendRes.ok) {
      return {
        ok: false,
        reason: 'insufficient_keys',
        cost: DICE_OPEN_KEY_COST,
        keysSpent: 0,
        economy: curEconomy,
        basement: curBasement,
        message: `钥匙不足（双锁骰子房需要 ${DICE_OPEN_KEY_COST} 把钥匙，当前 ${curEconomy.keys} 把）`,
      };
    }

    const forcedPips = options && Number.isSafeInteger(options.forcePips) ? options.forcePips : null;
    const pips =
      forcedPips !== null && forcedPips >= 1 && forcedPips <= 6
        ? forcedPips
        : Math.min(6, Math.max(1, Math.floor(rng() * 6) + 1));

    const nextBasement = Object.assign({}, curBasement, {
      dice_room: {
        unlocked: true,
        pips,
        triggered: false,
      },
    });

    return {
      ok: true,
      reason: 'dice_opened',
      keysSpent: DICE_OPEN_KEY_COST,
      pips,
      economy: spendRes.economy,
      basement: nextBasement,
      message: `消耗 2 把钥匙打开双锁骰子房！地板显示 ${pips} 点`,
    };
  }

  function pickDiceGiftItem(catalog, collectedSet, rng, highQualityOnly) {
    const allItems = catalog.items.filter((it) => !EXCLUDED_POOL_SET.has(it.id));
    const tiers = highQualityOnly
      ? [
          allItems.filter((it) => it.quality >= 3 && !collectedSet.has(it.id)),
          allItems.filter((it) => !collectedSet.has(it.id)),
          allItems.filter((it) => it.quality >= 3),
          allItems,
        ]
      : [allItems.filter((it) => !collectedSet.has(it.id)), allItems];

    for (let i = 0; i < tiers.length; i += 1) {
      if (tiers[i].length > 0) {
        return pickWeighted(
          tiers[i].map((item) => ({ item, weight: 1 })),
          rng
        );
      }
    }
    return null;
  }

  /**
   * 骰子房第 2 步：点击地板骰面触发当前 1–6 点对应的原版风格特效。
   */
  function triggerDiceRoom(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const rng = createSafeRng(options);
    const { basement: curBasement, today } = refreshBasementForDate(basementInput, { nowMs });
    let nextEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    if (!curBasement.dice_room || !curBasement.dice_room.unlocked) {
      return {
        ok: false,
        reason: 'dice_locked',
        economy: nextEconomy,
        basement: curBasement,
        message: '请先消耗 2 把钥匙打开骰子房',
      };
    }

    if (curBasement.dice_room.triggered) {
      return {
        ok: false,
        reason: 'dice_already_triggered',
        pips: curBasement.dice_room.pips,
        result: curBasement.last_dice_result,
        economy: nextEconomy,
        basement: curBasement,
        message: '本次骰子房特效已触发',
      };
    }

    const pips = curBasement.dice_room.pips;
    const meta = DICE_FACE_META[pips];
    let nextBasement = Object.assign({}, curBasement);
    let grantedItem = null;
    let deltaCoins = 0;
    let deltaKeys = 0;
    let freeTreasureGranted = false;
    let shopRefreshed = false;
    let shopHalfPrice = false;
    let restockRepaired = false;
    let summary = meta.preview;

    if (pips === 1) {
      const slots = generateShopSlots(catalog, nextBasement.collected_item_ids, {
        rng,
        halfPrice: true,
      });
      const shopOpenToday = nextBasement.shop_unlocked_date === today;
      nextBasement = Object.assign({}, nextBasement, {
        shop_date: today,
        shop_slots: slots,
        shop_pending_half_price: !shopOpenToday,
      });
      shopRefreshed = true;
      shopHalfPrice = true;
      summary = shopOpenToday
        ? '商店免费重随全架 5 件道具且全场半价（7¢）！'
        : '已为今日首架商店免费预随全架 5 件半价道具（7¢）！';
    } else if (pips === 2) {
      const keyRes = economyCore.addKeys(nextEconomy, 2, { nowMs, config: options.economyConfig });
      const coinRes = economyCore.addCoins(keyRes.economy, 10, { nowMs, config: options.economyConfig });
      deltaKeys = keyRes.pocketAdded;
      deltaCoins = coinRes.pocketAdded;
      nextEconomy = coinRes.economy;
      summary = `拾取物化财！获得 +${deltaKeys} 钥匙与 +${deltaCoins}¢`;
    } else if (pips === 3) {
      const slots = generateShopSlots(catalog, nextBasement.collected_item_ids, {
        rng,
        halfPrice: false,
        guaranteeFeaturedQ34: true,
      });
      nextBasement = Object.assign({}, nextBasement, {
        shop_date: today,
        shop_slots: slots,
        shop_restock_broken: false,
      });
      restockRepaired = true;
      shopRefreshed = true;
      const featuredItem =
        slots[0] && !slots[0].empty && slots[0].itemId !== null
          ? itemCatalog.getItemById(catalog, slots[0].itemId)
          : null;
      summary = featuredItem
        ? `补货机已修复并免费刷新商店，格 0 保底高品道具「${featuredItem.name_zh}」(Q${featuredItem.quality})！`
        : '补货机已修复并免费刷新商店！';
    } else if (pips === 4) {
      const collectedSet = new Set(nextBasement.collected_item_ids);
      grantedItem = pickDiceGiftItem(catalog, collectedSet, rng, false);
      if (grantedItem) {
        const { ids: nextCollected } = appendCollectedId(nextBasement.collected_item_ids, grantedItem.id);
        nextBasement = Object.assign({}, nextBasement, { collected_item_ids: nextCollected });
        nextEconomy = syncEconomyWithCollection(nextEconomy, nextCollected, options);
        summary = `随机空投道具「${grantedItem.name_zh}」(#${grantedItem.id}, Q${grantedItem.quality}) 已入库图鉴！`;
      }
    } else if (pips === 5) {
      nextBasement = Object.assign({}, nextBasement, {
        shop_restock_broken: false,
        shop_restock_count: 0,
        shop_restock_last_ts: 0,
        free_treasure_open: true,
      });
      restockRepaired = true;
      freeTreasureGranted = true;
      summary = '遗忘重开！补货机已修复并清零计数，获得 1 次免钥匙宝箱房开启资格！';
    } else if (pips === 6) {
      const collectedSet = new Set(nextBasement.collected_item_ids);
      grantedItem = pickDiceGiftItem(catalog, collectedSet, rng, true);
      let nextCollected = nextBasement.collected_item_ids;
      if (grantedItem) {
        nextCollected = appendCollectedId(nextCollected, grantedItem.id).ids;
        nextEconomy = syncEconomyWithCollection(nextEconomy, nextCollected, options);
      }
      const slots = generateShopSlots(catalog, nextCollected, {
        rng,
        halfPrice: true,
      });
      const shopOpenToday = nextBasement.shop_unlocked_date === today;
      nextBasement = Object.assign({}, nextBasement, {
        collected_item_ids: nextCollected,
        shop_date: today,
        shop_slots: slots,
        shop_restock_broken: false,
        shop_pending_half_price: !shopOpenToday,
      });
      restockRepaired = true;
      shopRefreshed = true;
      shopHalfPrice = true;
      summary = grantedItem
        ? `终极 6 点！赠送高品道具「${grantedItem.name_zh}」(Q${grantedItem.quality}) 入库，并修复补货机+刷新半价商店！`
        : '终极 6 点！补货机已修复并刷新半价商店！';
    }

    const result = {
      pips,
      title: meta.title,
      summary,
      sfx: meta.sfx,
      grantedItemId: grantedItem ? grantedItem.id : null,
      grantedItemNameZh: grantedItem ? grantedItem.name_zh : null,
      deltaCoins,
      deltaKeys,
      freeTreasureGranted,
      shopRefreshed,
      shopHalfPrice,
      restockRepaired,
      timestamp: nowMs,
    };

    nextBasement = Object.assign({}, nextBasement, {
      dice_room: {
        unlocked: true,
        pips,
        triggered: true,
      },
      last_dice_result: result,
    });

    return {
      ok: true,
      reason: 'dice_triggered',
      pips,
      result,
      grantedItem,
      economy: nextEconomy,
      basement: nextBasement,
      message: summary,
    };
  }

  /**
   * 离开骰子房：已触发后恢复双锁待开启态（未触发默认保留房间避免浪费 2 把钥匙，除非传 force: true）。
   */
  function closeDiceRoom(basementInput, options = {}) {
    const curBasement = sanitizeBasementState(basementInput);
    if (!curBasement.dice_room) {
      return {
        ok: true,
        closed: false,
        reason: 'dice_already_closed',
        basement: curBasement,
      };
    }
    if (!curBasement.dice_room.triggered && !(options && options.force)) {
      return {
        ok: true,
        closed: false,
        keptOpen: true,
        reason: 'dice_untriggered_kept_open',
        basement: curBasement,
      };
    }
    return {
      ok: true,
      closed: true,
      reason: 'dice_closed',
      basement: Object.assign({}, curBasement, { dice_room: null }),
    };
  }

  /**
   * 721 道具收集册查询：支持按 all / collected / uncollected 与品质 Q0–Q4 筛选并返回完整进度统计。
   */
  function queryCollection(catalogInput, basementInput, filters = {}) {
    const catalog = ensureCatalog(catalogInput);
    const basement = sanitizeBasementState(basementInput);
    const collectedSet = new Set(basement.collected_item_ids);

    const status =
      filters && (filters.status === 'collected' || filters.status === 'uncollected') ? filters.status : 'all';
    const hasQualityFilter =
      filters &&
      filters.quality !== undefined &&
      filters.quality !== null &&
      filters.quality !== 'all' &&
      Number.isSafeInteger(Number(filters.quality)) &&
      Number(filters.quality) >= 0 &&
      Number(filters.quality) <= 4;
    const qualityFilter = hasQualityFilter ? Number(filters.quality) : null;
    const featuredOnly = Boolean(filters && filters.featuredOnly);
    const search =
      filters && typeof filters.search === 'string' && filters.search.trim().length > 0
        ? filters.search.trim().toLowerCase()
        : '';

    const byQuality = {
      0: { total: 0, collected: 0 },
      1: { total: 0, collected: 0 },
      2: { total: 0, collected: 0 },
      3: { total: 0, collected: 0 },
      4: { total: 0, collected: 0 },
    };

    let collectedCount = 0;
    let featuredTotal = 0;
    let featuredCollected = 0;
    const filteredItems = [];

    for (let i = 0; i < catalog.items.length; i += 1) {
      const item = catalog.items[i];
      const isCollected = collectedSet.has(item.id);
      if (isCollected) collectedCount += 1;
      byQuality[item.quality].total += 1;
      if (isCollected) byQuality[item.quality].collected += 1;
      if (item.featured_compatible) {
        featuredTotal += 1;
        if (isCollected) featuredCollected += 1;
      }

      if (status === 'collected' && !isCollected) continue;
      if (status === 'uncollected' && isCollected) continue;
      if (qualityFilter !== null && item.quality !== qualityFilter) continue;
      if (featuredOnly && !item.featured_compatible) continue;
      if (search) {
        const hay = `${item.id} #${item.id} ${item.name_zh} ${item.name_en}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      filteredItems.push(Object.assign({}, item, { collected: isCollected }));
    }

    const total = catalog.items.length;
    return {
      items: filteredItems,
      stats: {
        total,
        collected: collectedCount,
        uncollected: Math.max(0, total - collectedCount),
        ratio: total > 0 ? collectedCount / total : 0,
        featuredTotal,
        featuredCollected,
        byQuality,
      },
    };
  }

  /**
   * 构造面向控制面板与 IPC 的只读地下室视图（盲视宝箱翻开前严禁泄露 itemId / item 详情）。
   */
  function buildBasementView(basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const nowMs = resolveNowMs(options);
    const { basement, today } = refreshBasementForDate(basementInput, { nowMs });
    const collectedSet = new Set(basement.collected_item_ids);
    const shopUnlockedToday = basement.shop_unlocked_date === today;

    const slotsView = shopUnlockedToday
      ? basement.shop_slots.map((slot) => {
          if (slot.kind === 'key') {
            return Object.assign({}, slot, { empty: false, item: null });
          }
          if (slot.empty || slot.itemId === null) {
            return Object.assign({}, slot, { empty: true, itemId: null, item: null });
          }
          const item = itemCatalog.getItemById(catalog, slot.itemId);
          return Object.assign({}, slot, {
            empty: false,
            item: item ? Object.assign({}, item, { collected: collectedSet.has(item.id) }) : null,
          });
        })
      : [];

    let treasureView = null;
    if (basement.treasure_room && basement.treasure_room.unlocked) {
      if (basement.treasure_room.revealed) {
        const item = itemCatalog.getItemById(catalog, basement.treasure_room.itemId);
        treasureView = {
          unlocked: true,
          revealed: true,
          claimed: Boolean(basement.treasure_room.claimed),
          itemId: basement.treasure_room.itemId,
          item: item ? Object.assign({}, item, { collected: collectedSet.has(item.id) }) : null,
        };
      } else {
        // 盲视诅咒问号阶段：绝不向前端剧透真实道具 ID 或名称
        treasureView = {
          unlocked: true,
          revealed: false,
          claimed: false,
          itemId: null,
          item: null,
        };
      }
    }

    let diceView = null;
    if (basement.dice_room && basement.dice_room.unlocked) {
      const meta = DICE_FACE_META[basement.dice_room.pips];
      diceView = {
        unlocked: true,
        pips: basement.dice_room.pips,
        triggered: Boolean(basement.dice_room.triggered),
        title: meta.title,
        preview: meta.preview,
      };
    }

    const collection = queryCollection(catalog, basement, { status: 'all' });
    const treasureCooldownRemainingMs = getTreasureCooldownRemainingMs(basement, nowMs);
    const restockRefreshRemainingMs = getShopRestockCooldownRemainingMs(basement, nowMs);
    const quickRefreshCooldownRemainingMs = getQuickRefreshCooldownRemainingMs(basement, nowMs);

    return {
      today,
      collected_item_ids: basement.collected_item_ids.slice(),
      collectionStats: collection.stats,
      quickRefresh: {
        cooldownMs: QUICK_REFRESH_COOLDOWN_MS,
        cooldownRemainingMs: quickRefreshCooldownRemainingMs,
        lastRefreshTs: basement.quick_refresh_last_ts,
      },
      shop: {
        unlockedToday: shopUnlockedToday,
        openKeyCost: SHOP_OPEN_KEY_COST,
        slots: slotsView,
        restockCost: SHOP_RESTOCK_COST,
        restockMinCost: SHOP_RESTOCK_MIN_COST,
        restockMaxCost: SHOP_RESTOCK_MAX_COST,
        restockCount: basement.shop_restock_count,
        restockBroken: basement.shop_restock_broken,
        restockLastTs: basement.shop_restock_last_ts,
        restockRefreshMs: SHOP_RESTOCK_REFRESH_MS,
        restockRefreshRemainingMs,
        restockDrops: basement.shop_restock_drops
          .filter((d) => !d.collected)
          .map((d) => Object.assign({}, d)),
        nextRestockBreakChance: getRestockBreakChance(basement.shop_restock_count),
        pendingHalfPrice: basement.shop_pending_half_price,
        shopkeeperVariant: basement.shopkeeper_variant,
      },
      treasure: {
        openKeyCost: basement.free_treasure_open ? 0 : TREASURE_OPEN_KEY_COST,
        freeOpenAvailable: basement.free_treasure_open,
        cooldownMs: TREASURE_COOLDOWN_MS,
        cooldownRemainingMs: treasureCooldownRemainingMs,
        lastOpenTs: basement.treasure_last_open_ts,
        mysteryGiftSprite:
          itemCatalog && typeof itemCatalog.getMysteryGiftSpriteMeta === 'function'
            ? itemCatalog.getMysteryGiftSpriteMeta(catalog)
            : null,
        room: treasureView,
      },
      dice: {
        openKeyCost: DICE_OPEN_KEY_COST,
        room: diceView,
        lastResult: basement.last_dice_result ? Object.assign({}, basement.last_dice_result) : null,
      },
    };
  }

  /**
   * XVII - 星星专属：从当前尚未收集的道具差集中随机点亮 1 件道具（去重排序、同步深口袋上限）；
   * 已全图鉴时不做任何道具/硬币/钥匙/数值兜底改动，直接返回 allCollected: true。
   */
  function unlockRandomUncollectedItem(economyInput, basementInput, catalogInput, options = {}) {
    const catalog = ensureCatalog(catalogInput);
    const rng = createSafeRng(options);
    const curBasement = sanitizeBasementState(basementInput);
    const curEconomy = syncEconomyWithCollection(economyInput, curBasement.collected_item_ids, options);

    const collectedSet = new Set(curBasement.collected_item_ids);
    const uncollected = [];
    for (let i = 0; i < catalog.items.length; i += 1) {
      const item = catalog.items[i];
      if (!item || !Number.isSafeInteger(item.id) || collectedSet.has(item.id)) continue;
      uncollected.push(item);
    }

    if (uncollected.length === 0) {
      return {
        ok: true,
        unlocked: false,
        allCollected: true,
        item: null,
        deepPocketsUnlocked: false,
        collectedCount: collectedSet.size,
        totalCount: catalog.items.length,
        economy: curEconomy,
        basement: curBasement,
      };
    }

    const picked = uncollected[Math.min(uncollected.length - 1, Math.floor(rng() * uncollected.length))];
    const { ids: nextCollected } = appendCollectedId(curBasement.collected_item_ids, picked.id);
    const deepPocketsUnlocked = !curEconomy.has_deep_pockets && picked.id === DEEP_POCKETS_ITEM_ID;
    const nextEconomy = syncEconomyWithCollection(curEconomy, nextCollected, options);
    const nextBasement = Object.assign({}, curBasement, {
      collected_item_ids: nextCollected,
    });

    const nameZh = picked.name_zh || picked.name_en || `#${picked.id}`;
    const nameEn = picked.name_en || '';
    const itemPayload = {
      id: picked.id,
      nameZh,
      nameEn,
      name_zh: nameZh,
      name_en: nameEn,
      quality: picked.quality,
      iconPath: picked.local_path || null,
      atlasX: picked.atlas_x,
      atlasY: picked.atlas_y,
      atlas_x: picked.atlas_x,
      atlas_y: picked.atlas_y,
      width: picked.width || 32,
      height: picked.height || 32,
    };

    return {
      ok: true,
      unlocked: true,
      allCollected: false,
      item: itemPayload,
      deepPocketsUnlocked,
      collectedCount: nextCollected.length,
      totalCount: catalog.items.length,
      economy: nextEconomy,
      basement: nextBasement,
    };
  }

  /**
   * 逆位 IX - 隐者？专属：从已收集道具中随机移除 minCount..maxCount 件（默认 1..2 件），
   * 严格排除 excludeIds（默认保护 #416 深口袋防止 999 钱包上限突降丢币）；
   * 仅剩 1 件可删时删 1 件；0 件可删时安全无改动返回 removedCount: 0。
   */
  function removeRandomCollectedItems(basementInput, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const catalog = ensureCatalog(opts.catalog);
    const rng = createSafeRng(opts);
    const curBasement = sanitizeBasementState(basementInput);

    const minCount =
      Number.isSafeInteger(Number(opts.minCount)) && Number(opts.minCount) >= 1
        ? Number(opts.minCount)
        : 1;
    const maxCount =
      Number.isSafeInteger(Number(opts.maxCount)) && Number(opts.maxCount) >= minCount
        ? Number(opts.maxCount)
        : Math.max(minCount, 2);

    const rawExclude = Array.isArray(opts.excludeIds) ? opts.excludeIds : [DEEP_POCKETS_ITEM_ID];
    const excludeSet = new Set();
    for (let i = 0; i < rawExclude.length; i += 1) {
      const id = Number(rawExclude[i]);
      if (Number.isSafeInteger(id) && id > 0) excludeSet.add(id);
    }
    // 无论调用方传入何值，始终强制保护 #416 深口袋除非显式允许
    if (opts.allowRemoveDeepPockets !== true) {
      excludeSet.add(DEEP_POCKETS_ITEM_ID);
    }

    const removable = curBasement.collected_item_ids.filter((id) => !excludeSet.has(id));
    if (removable.length === 0) {
      return {
        ok: true,
        removedCount: 0,
        removedIds: [],
        removedItems: [],
        remainingCount: curBasement.collected_item_ids.length,
        basement: curBasement,
      };
    }

    const span = maxCount - minCount + 1;
    const desiredCount = minCount + Math.min(span - 1, Math.floor(rng() * span));
    const targetCount = Math.min(removable.length, Math.max(1, desiredCount));

    const pool = removable.slice();
    const removedIds = [];
    for (let i = 0; i < targetCount && pool.length > 0; i += 1) {
      const idx = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
      removedIds.push(pool[idx]);
      pool.splice(idx, 1);
    }

    const removedSet = new Set(removedIds);
    const nextCollected = curBasement.collected_item_ids.filter((id) => !removedSet.has(id));
    const nextBasement = Object.assign({}, curBasement, {
      collected_item_ids: nextCollected,
    });

    const removedItems = removedIds.map((id) => {
      const item = itemCatalog.getItemById(catalog, id);
      if (item) {
        const nameZh = item.name_zh || item.name_en || `#${item.id}`;
        const nameEn = item.name_en || '';
        return {
          id: item.id,
          nameZh,
          nameEn,
          name_zh: nameZh,
          name_en: nameEn,
          quality: item.quality,
          iconPath: item.local_path || null,
          atlasX: item.atlas_x,
          atlasY: item.atlas_y,
          atlas_x: item.atlas_x,
          atlas_y: item.atlas_y,
          width: item.width || 32,
          height: item.height || 32,
        };
      }
      return {
        id,
        nameZh: `#${id}`,
        nameEn: `#${id}`,
        name_zh: `#${id}`,
        name_en: `#${id}`,
        quality: 0,
        iconPath: null,
        atlasX: null,
        atlasY: null,
        atlas_x: null,
        atlas_y: null,
        width: 32,
        height: 32,
      };
    });

    return {
      ok: true,
      removedCount: removedIds.length,
      removedIds,
      removedItems,
      remainingCount: nextCollected.length,
      basement: nextBasement,
    };
  }

  function getMysteryGiftSpriteMeta(catalogInput) {
    if (itemCatalog && typeof itemCatalog.getMysteryGiftSpriteMeta === 'function') {
      return itemCatalog.getMysteryGiftSpriteMeta(catalogInput);
    }
    return Object.freeze({
      id: 515,
      name_en: 'Mystery Gift',
      name_zh: '神秘礼物',
      atlas_col: 31,
      atlas_row: 15,
      atlas_x: 992,
      atlas_y: 480,
      width: 32,
      height: 32,
    });
  }

  return {
    DEEP_POCKETS_ITEM_ID,
    EXCLUDED_POOL_ITEM_IDS,
    SHOP_OPEN_KEY_COST,
    TREASURE_OPEN_KEY_COST,
    DICE_OPEN_KEY_COST,
    SHOP_SLOT_COUNT,
    SHOP_FEATURED_SLOT_INDEX,
    SHOP_KEY_SLOT_INDEX,
    SHOP_ITEM_PRICE,
    SHOP_HALF_PRICE,
    SHOP_KEY_PRICE,
    SHOP_RESTOCK_MIN_COST,
    SHOP_RESTOCK_MAX_COST,
    SHOP_RESTOCK_COST,
    SHOPKEEPER_VARIANT_COUNT,
    TREASURE_COOLDOWN_MS,
    SHOP_RESTOCK_REFRESH_MS,
    QUICK_REFRESH_COOLDOWN_MS,
    SHOP_RESTOCK_BREAK_RATES,
    SHOP_RESTOCK_DROP_TIERS,
    SHOP_DROP_COIN_VALUES,
    SHOP_DROP_SCATTER_ANCHORS,
    DICE_FACE_META,
    DEFAULT_BASEMENT_STATE,
    sanitizeBasementState,
    getRestockBreakChance,
    getTreasureCooldownRemainingMs,
    getShopRestockCooldownRemainingMs,
    getQuickRefreshCooldownRemainingMs,
    forceRefreshCooldowns,
    refreshBasementForDate,
    generateShopSlots,
    openShop,
    buyShopSlot,
    restockShop,
    rollRestockExplosionDrops,
    collectShopRestockDrop,
    openTreasureRoom,
    revealAndClaimTreasure,
    closeTreasureRoom,
    openDiceRoom,
    triggerDiceRoom,
    closeDiceRoom,
    queryCollection,
    unlockRandomUncollectedItem,
    removeRandomCollectedItems,
    buildBasementView,
    getMysteryGiftSpriteMeta,
  };
});
