'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const economyCore = require('../src/core/economy.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const basementCore = require('../src/core/basement.js');
const {
  Storage,
  DEFAULT_ECONOMY,
  DEFAULT_BASEMENT,
  DEFAULT_CONFIG,
  createFileAdapter,
} = require('../src/core/storage.js');

const ROOT = path.join(__dirname, '..');
const SKILLS_FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));
const CONFIG_DEFAULT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));

function makeDeterministicRng(values) {
  let cursor = 0;
  return () => {
    const val = values[cursor % values.length];
    cursor += 1;
    return val;
  };
}

test('M5.2-A1 每日签到固定追加 +3 钥匙、99 封顶、同日防重与 spendCoins/spendKeys/syncDeepPockets 原子操作', () => {
  const day1 = new Date(2026, 11, 26, 9, 0, 0).getTime();
  const day2 = new Date(2026, 11, 27, 9, 0, 0).getTime();

  // 1. 首次签到：原金币/经验/心情/连签奖励完整保留 + 额外 +3 钥匙（默认饱腹 80 >= 80 触发 +20% 经验加成：20 -> 24）
  const c1 = economyCore.performDailyCheckin(DEFAULT_ECONOMY, day1, SKILLS_FILE.economy);
  assert.equal(c1.ok, true);
  assert.equal(c1.rewardCoins, 10);
  assert.equal(c1.keysAdded, 3);
  assert.equal(c1.keys, 3);
  assert.equal(c1.economy.keys, 3);
  assert.equal(c1.economy.coins, 10);
  assert.equal(c1.economy.xp, 24);
  assert.equal(c1.streak, 1);

  // 2. 同日重复签到：拒绝且绝不重复送钥匙
  const dup = economyCore.performDailyCheckin(c1.economy, day1 + 3600 * 1000, SKILLS_FILE.economy);
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'already_checked_in');
  assert.equal(dup.keysAdded, 0);
  assert.equal(dup.keys, 3);
  assert.equal(dup.economy.keys, 3);

  // 3. 次日连签：再获 +3 钥匙（3 -> 6）
  const c2 = economyCore.performDailyCheckin(c1.economy, day2, SKILLS_FILE.economy);
  assert.equal(c2.ok, true);
  assert.equal(c2.streak, 2);
  assert.equal(c2.rewardCoins, 12);
  assert.equal(c2.keysAdded, 3);
  assert.equal(c2.keys, 6);
  assert.equal(c2.economy.keys, 6);

  // 4. 钥匙 99 上限边界：98 -> 99 (keysAdded=1)，99 -> 99 (keysAdded=0)
  const nearCap = economyCore.sanitizeEconomyState({ keys: 98, coins: 10 });
  const capRes = economyCore.performDailyCheckin(nearCap, day1, SKILLS_FILE.economy);
  assert.equal(capRes.ok, true);
  assert.equal(capRes.keysAdded, 1);
  assert.equal(capRes.keys, 99);
  assert.equal(capRes.economy.keys, 99);

  const fullCap = economyCore.sanitizeEconomyState({ keys: 99, coins: 10 });
  const fullRes = economyCore.performDailyCheckin(fullCap, day1, SKILLS_FILE.economy);
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.keysAdded, 0);
  assert.equal(fullRes.keys, 99);

  // 5. spendCoins / spendKeys 原子校验与防负数
  const wallet = economyCore.sanitizeEconomyState({ coins: 20, keys: 4 });
  assert.equal(economyCore.spendCoins(wallet, 0).ok, false);
  assert.equal(economyCore.spendCoins(wallet, -5).ok, false);
  assert.equal(economyCore.spendCoins(wallet, 25).reason, 'insufficient_coins');
  const sCoin = economyCore.spendCoins(wallet, 15);
  assert.equal(sCoin.ok, true);
  assert.equal(sCoin.spent, 15);
  assert.equal(sCoin.coins, 5);
  assert.equal(sCoin.economy.coins, 5);

  assert.equal(economyCore.spendKeys(wallet, 0).ok, false);
  assert.equal(economyCore.spendKeys(wallet, -1).ok, false);
  assert.equal(economyCore.spendKeys(wallet, 5).reason, 'insufficient_keys');
  const sKey = economyCore.spendKeys(wallet, 2);
  assert.equal(sKey.ok, true);
  assert.equal(sKey.spent, 2);
  assert.equal(sKey.keys, 2);
  assert.equal(sKey.economy.keys, 2);

  // 6. syncDeepPockets 自动同步 #416 -> has_deep_pockets = true 且硬币上限升至 999（3 位补零）
  const synced = economyCore.syncDeepPockets({ coins: 350, has_deep_pockets: false }, [1, 416]);
  assert.equal(synced.has_deep_pockets, true);
  assert.equal(synced.coins, 350);
  assert.equal(economyCore.getCoinCap(synced), 999);
  assert.equal(economyCore.formatPickupCount(synced.coins, economyCore.getCoinCap(synced)), '350');
});

test('M5.2-A2 720 可收集道具目录加载（剔除 #515 神秘礼物）、兼容特色池白名单与零 raw 安全降级', () => {
  // 1. 真实底库加载（assets/raw/items/items_catalog.json 原始 721 条，剔除 #515 神秘礼物后可收集总数为 720）
  const realCatalog = itemCatalogCore.loadItemCatalog(ROOT);
  assert.equal(realCatalog.source, 'file');
  assert.equal(realCatalog.totalCount, 720);
  assert.equal(itemCatalogCore.getAllItems(realCatalog).length, 720);

  // 核验 #515 神秘礼物已彻底移出道具池与可收集目录，同时保留只读 sprite 元数据查询
  assert.deepEqual([...itemCatalogCore.EXCLUDED_POOL_ITEM_IDS], [515]);
  assert.equal(itemCatalogCore.getItemById(realCatalog, 515), null);
  assert.equal(realCatalog.normalItemSet.has(515), false);
  assert.equal(realCatalog.specialItemSet.has(515), false);
  assert.equal(realCatalog.featuredCompatibleSet.has(515), false);

  const giftMeta = itemCatalogCore.getMysteryGiftSpriteMeta(realCatalog);
  assert.equal(giftMeta.id, 515);
  assert.equal(giftMeta.name_en, 'Mystery Gift');
  assert.equal(giftMeta.name_zh, '神秘礼物');
  assert.equal(giftMeta.atlas_col, 31);
  assert.equal(giftMeta.atlas_row, 15);
  assert.equal(giftMeta.atlas_x, 992);
  assert.equal(giftMeta.atlas_y, 480);
  assert.equal(giftMeta.width, 32);
  assert.equal(giftMeta.height, 32);

  const featuredIds = itemCatalogCore.getFeaturedCompatibleIds(realCatalog);
  const plannedCount = realCatalog.items.filter((it) => it.interactive_tier === 'planned_interactive').length;
  assert.equal(plannedCount, 61);
  // #416 深口袋本身为 collectible_only，强制并入兼容特色池后共 62 件（剔除 #515 后）
  assert.equal(featuredIds.length, 62);

  // 精确核验独立特殊池 SPECIAL_ITEM_POOL（6 件，含 #330 豆奶）与普通池 NORMAL_ITEM_POOL 彻底分离（720 - 6 = 714）
  assert.deepEqual([...itemCatalogCore.SPECIAL_ITEM_POOL], [416, 3, 221, 104, 418, 330]);
  assert.deepEqual([...itemCatalogCore.INTERACTIVE_TEAR_ITEM_IDS], [3, 221, 104, 418, 330]);
  assert.deepEqual([...itemCatalogCore.FEATURED_COMPATIBLE_WHITELIST], [416, 3, 221, 104, 418, 330]);
  assert.equal(realCatalog.specialItemIds.length, 6);
  assert.equal(realCatalog.normalItemIds.length, 714);
  for (const sid of itemCatalogCore.SPECIAL_ITEM_POOL) {
    assert.equal(realCatalog.specialItemSet.has(sid), true);
    assert.equal(realCatalog.normalItemSet.has(sid), false, `special #${sid} must NOT appear in NORMAL_ITEM_POOL`);
  }
  assert.equal(itemCatalogCore.FEATURED_COMPATIBLE_WHITELIST.includes(118), false, '#118 Brimstone must NOT be in forced whitelist');
  assert.equal(itemCatalogCore.FEATURED_COMPATIBLE_WHITELIST.includes(153), false, '#153 Mutant Spider must NOT be in forced whitelist');

  const spoonBender = itemCatalogCore.getItemById(realCatalog, 3);
  const parasite = itemCatalogCore.getItemById(realCatalog, 104);
  const brimstone = itemCatalogCore.getItemById(realCatalog, 118);
  const rubberCement = itemCatalogCore.getItemById(realCatalog, 221);
  const deepPockets = itemCatalogCore.getItemById(realCatalog, 416);
  const fruitCake = itemCatalogCore.getItemById(realCatalog, 418);

  assert.equal(spoonBender.name_zh, '弯勺魔术');
  assert.equal(spoonBender.name_en, 'Spoon Bender');
  assert.equal(spoonBender.quality, 3);
  assert.equal(spoonBender.atlas_x, 64);
  assert.equal(spoonBender.atlas_y, 0);
  assert.equal(spoonBender.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(3), true);

  assert.equal(rubberCement.name_zh, '橡胶胶水');
  assert.equal(rubberCement.name_en, 'Rubber Cement');
  assert.equal(rubberCement.quality, 3);
  assert.equal(rubberCement.atlas_x, 832);
  assert.equal(rubberCement.atlas_y, 192);
  assert.equal(rubberCement.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(221), true);

  assert.equal(parasite.name_zh, '寄生虫');
  assert.equal(parasite.name_en, 'The Parasite');
  assert.equal(parasite.quality, 3);
  assert.equal(parasite.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(104), true);

  // #118 硫磺火保留在 721 常规道具池供正常收集，但移出强制白名单
  assert.equal(brimstone.name_zh, '硫磺火');
  assert.equal(brimstone.name_en, 'Brimstone');
  assert.equal(brimstone.quality, 4);

  assert.equal(deepPockets.name_zh, '深口袋');
  assert.equal(deepPockets.name_en, 'Deep Pockets');
  assert.equal(deepPockets.quality, 2);
  assert.equal(deepPockets.interactive_tier, 'collectible_only');
  assert.equal(deepPockets.featured_compatible, true);
  assert.equal(featuredIds.includes(416), true);

  assert.equal(fruitCake.name_zh, '水果蛋糕');
  assert.equal(fruitCake.name_en, 'Fruit Cake');
  assert.equal(fruitCake.quality, 2);
  assert.equal(fruitCake.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(418), true);

  const summary = itemCatalogCore.getCatalogSummary(realCatalog);
  assert.equal(summary.totalItems, 720);
  assert.deepEqual(summary.excludedItemIds, [515]);
  assert.equal(summary.mysteryGiftSprite.id, 515);
  assert.equal(summary.mysteryGiftSprite.atlas_x, 992);
  assert.equal(summary.mysteryGiftSprite.atlas_y, 480);
  assert.equal(summary.featuredCompatibleCount, 62);
  assert.equal(summary.whitelistItems.length, 6);
  assert.deepEqual(
    summary.whitelistItems.map((it) => it.id),
    [416, 3, 221, 104, 418, 330]
  );

  // 2. 零 raw 安全降级（缺失目录 / 损坏 JSON 均零报错回退 >= 8 条兜底目录，且同步包含 6 件核心白名单与神秘礼物坐标）
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-no-raw-'));
  try {
    const fallback1 = itemCatalogCore.loadItemCatalog(emptyDir);
    assert.equal(fallback1.source, 'fallback');
    assert.ok(fallback1.totalCount >= 8);
    assert.equal(fallback1.specialItemIds.length, 6);
    assert.equal(fallback1.normalItemIds.length, fallback1.totalCount - 6);
    assert.equal(itemCatalogCore.getItemById(fallback1, 515), null);
    const fbGift = itemCatalogCore.getMysteryGiftSpriteMeta(fallback1);
    assert.equal(fbGift.id, 515);
    assert.equal(fbGift.atlas_x, 992);
    assert.equal(fbGift.atlas_y, 480);
    for (const reqId of [416, 3, 221, 104, 418, 330]) {
      assert.ok(itemCatalogCore.getItemById(fallback1, reqId), `fallback missing #${reqId}`);
      assert.equal(fallback1.normalItemSet.has(reqId), false);
    }
    assert.equal(itemCatalogCore.getItemById(fallback1, 3).atlas_x, 64);
    assert.equal(itemCatalogCore.getItemById(fallback1, 221).atlas_x, 832);
    assert.equal(itemCatalogCore.getItemById(fallback1, 221).atlas_y, 192);
    assert.equal(itemCatalogCore.getFeaturedCompatibleIds(fallback1).includes(416), true);

    const brokenPath = path.join(emptyDir, 'assets', 'raw', 'items');
    fs.mkdirSync(brokenPath, { recursive: true });
    fs.writeFileSync(path.join(brokenPath, 'items_catalog.json'), '{broken json', 'utf8');
    const fallback2 = itemCatalogCore.loadItemCatalog(emptyDir);
    assert.equal(fallback2.source, 'fallback');
    assert.ok(fallback2.totalCount >= 8);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('M5.2-A3 商店引擎：1 钥匙开锁当天常开、6 格货架规则、买钥匙上限拦、买 #416 联动深口袋、补货机炸机曲线与跨日重锁修复', () => {
  const catalog = itemCatalogCore.loadItemCatalog(ROOT);
  const day1 = new Date(2026, 11, 26, 10, 0, 0).getTime();
  const day2 = new Date(2026, 11, 27, 10, 0, 0).getTime();

  // 1. 0 钥匙拒绝开商店，未开门拒绝购买与补货
  const ecoPoor = economyCore.sanitizeEconomyState({ coins: 50, keys: 0 });
  const denyOpen = basementCore.openShop(ecoPoor, DEFAULT_BASEMENT, catalog, { now: day1 });
  assert.equal(denyOpen.ok, false);
  assert.equal(denyOpen.reason, 'insufficient_keys');
  assert.equal(basementCore.buyShopSlot(ecoPoor, DEFAULT_BASEMENT, catalog, 0, { now: day1 }).reason, 'shop_locked');
  assert.equal(basementCore.restockShop(ecoPoor, DEFAULT_BASEMENT, catalog, { now: day1 }).reason, 'shop_locked');

  // 2. 1 钥匙开门 → 当天第二次进入 0 钥匙常开
  let eco = economyCore.sanitizeEconomyState({ coins: 90, keys: 3 });
  let base = basementCore.sanitizeBasementState(DEFAULT_BASEMENT);
  const open1 = basementCore.openShop(eco, base, catalog, { now: day1, rng: makeDeterministicRng([0.2, 0.3, 0.4, 0.5, 0.6]) });
  assert.equal(open1.ok, true);
  assert.equal(open1.keysSpent, 1);
  assert.equal(open1.alreadyOpen, false);
  assert.equal(open1.economy.keys, 2);
  eco = open1.economy;
  base = open1.basement;

  const open2 = basementCore.openShop(eco, base, catalog, { now: day1 + 60000 });
  assert.equal(open2.ok, true);
  assert.equal(open2.keysSpent, 0);
  assert.equal(open2.alreadyOpen, true);
  assert.equal(open2.economy.keys, 2);

  // 3. 校验 6 格货架硬规则：槽 0 仅属 SPECIAL_ITEM_POOL、槽 1-4 仅属 NORMAL_ITEM_POOL 且互不重复、槽 5 为 5¢ 钥匙
  assert.equal(base.shop_slots.length, 6);
  assert.equal(base.shop_slots[0].featured, true);
  assert.equal(base.shop_slots[0].empty, false);
  assert.equal(catalog.specialItemSet.has(base.shop_slots[0].itemId), true);
  assert.equal(base.shop_slots[0].price, 15);
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(catalog.normalItemSet.has(base.shop_slots[i].itemId), true, `slot ${i} must belong to NORMAL_ITEM_POOL`);
    assert.equal(catalog.specialItemSet.has(base.shop_slots[i].itemId), false, `slot ${i} must NOT contain SPECIAL_ITEM_POOL item`);
  }
  const shelfIds = base.shop_slots.slice(0, 5).map((s) => s.itemId);
  assert.equal(new Set(shelfIds).size, 5, 'slots 0-4 must have 5 distinct item IDs');
  assert.equal(base.shop_slots[5].kind, 'key');
  assert.equal(base.shop_slots[5].price, 5);
  assert.ok(base.shopkeeper_variant >= 0 && base.shopkeeper_variant <= 11);

  // 4. 买右下角钥匙（5¢ -> +1 钥匙），重复购买拒售；钥匙已达 99 时拒绝扣币返回 key_cap_reached
  const buyKey = basementCore.buyShopSlot(eco, base, catalog, 5, { now: day1 });
  assert.equal(buyKey.ok, true);
  assert.equal(buyKey.economy.coins, 85);
  assert.equal(buyKey.economy.keys, 3);
  assert.equal(buyKey.basement.shop_slots[5].sold, true);
  assert.equal(basementCore.buyShopSlot(buyKey.economy, buyKey.basement, catalog, 5, { now: day1 }).reason, 'already_sold');

  const ecoFullKeys = economyCore.sanitizeEconomyState({ coins: 50, keys: 99 });
  const keyCapDeny = basementCore.buyShopSlot(ecoFullKeys, base, catalog, 5, { now: day1 });
  assert.equal(keyCapDeny.ok, false);
  assert.equal(keyCapDeny.reason, 'key_cap_reached');
  assert.equal(keyCapDeny.economy.coins, 50, 'must NOT deduct coins when keys already at 99');

  // 5. 购买 #416 深口袋立即解锁 has_deep_pockets = true（99 -> 999）
  const baseWith416 = Object.assign({}, buyKey.basement, {
    shop_slots: buyKey.basement.shop_slots.map((s, idx) =>
      idx === 0 ? Object.assign({}, s, { itemId: 416, sold: false, price: 15 }) : s
    ),
  });
  const buy416 = basementCore.buyShopSlot(buyKey.economy, baseWith416, catalog, 0, { now: day1 });
  assert.equal(buy416.ok, true);
  assert.equal(buy416.deepPocketsUnlocked, true);
  assert.equal(buy416.economy.has_deep_pockets, true);
  assert.equal(economyCore.getCoinCap(buy416.economy), 999);
  assert.equal(buy416.basement.collected_item_ids.includes(416), true);

  // 6. 补货机随机扣费 1–5¢（0¢ 拦截、1–4¢ 按余量上限随机）+ 炸机曲线 + 店长雕像索引刷新
  assert.equal(basementCore.getRestockBreakChance(0), 0);
  assert.equal(basementCore.getRestockBreakChance(1), 0);
  assert.equal(basementCore.getRestockBreakChance(2), 0.15);
  assert.equal(basementCore.getRestockBreakChance(3), 0.3);
  assert.equal(basementCore.getRestockBreakChance(4), 0.5);
  assert.equal(basementCore.getRestockBreakChance(10), 0.5);

  // 0 金币拦截
  const zeroCoinEco = economyCore.sanitizeEconomyState({ coins: 0, keys: 2 });
  assert.equal(basementCore.restockShop(zeroCoinEco, buy416.basement, catalog, { now: day1 }).reason, 'insufficient_coins');

  // 余量 3¢ 时，随机扣费必在 [1, 3] 内（rng=0.99 -> 扣 3¢）
  const lowCoinEco = economyCore.sanitizeEconomyState({ coins: 3, keys: 2 });
  const rLow = basementCore.restockShop(lowCoinEco, buy416.basement, catalog, {
    now: day1,
    rng: makeDeterministicRng([0.99, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]),
  });
  assert.equal(rLow.ok, true);
  assert.equal(rLow.spentCoins, 3);
  assert.equal(rLow.economy.coins, 0);

  eco = economyCore.addCoins(buy416.economy, 100).economy;
  base = buy416.basement;

  // 第 1 次与第 2 次补货：rng 恒返回 0（扣 1¢）仍 0% 炸机，且右下角钥匙补齐 + 刷新店长雕像
  const r1 = basementCore.restockShop(eco, base, catalog, { now: day1, rng: () => 0 });
  assert.equal(r1.ok, true);
  assert.equal(r1.spentCoins, 1);
  assert.equal(r1.exploded, false);
  assert.equal(r1.basement.shop_restock_count, 1);
  assert.equal(r1.basement.shop_restock_broken, false);
  assert.equal(r1.basement.shop_slots[5].sold, false);
  assert.ok(r1.shopkeeperVariant >= 0 && r1.shopkeeperVariant <= 11);

  const r2 = basementCore.restockShop(r1.economy, r1.basement, catalog, {
    now: day1,
    rng: makeDeterministicRng([0.85, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.spentCoins, 5);
  assert.equal(r2.exploded, false);
  assert.equal(r2.basement.shop_restock_count, 2);
  assert.equal(r2.basement.shopkeeper_variant, Math.floor(0.6 * 12));

  // 第 3 次补货：rng 序列为 [扣费, 槽0, 槽1, 槽2, 槽3, 槽4, 炸机判定=0.05 (<0.15)] -> 必然炸机
  const r3 = basementCore.restockShop(r2.economy, r2.basement, catalog, {
    now: day1,
    rng: makeDeterministicRng([0.4, 0.5, 0.5, 0.5, 0.5, 0.5, 0.05]),
  });
  assert.equal(r3.ok, true);
  assert.ok(r3.spentCoins >= 1 && r3.spentCoins <= 5);
  assert.equal(r3.exploded, true);
  assert.equal(r3.basement.shop_restock_broken, true);
  assert.equal(r3.basement.shop_restock_last_ts, day1);
  assert.equal(basementCore.restockShop(r3.economy, r3.basement, catalog, { now: day1 }).reason, 'restock_broken');

  // 6B. 补货机 3 分钟（180000ms）自动刷新恢复：未满 3 分钟保持炸毁并可查剩余倒计时，满 3 分钟无论是否炸毁均自动重置为全新完好补货机
  assert.equal(basementCore.SHOP_RESTOCK_REFRESH_MS, 3 * 60 * 1000);
  const before3m = day1 + basementCore.SHOP_RESTOCK_REFRESH_MS - 1000;
  const viewBefore3m = basementCore.buildBasementView(r3.basement, catalog, { now: before3m });
  assert.equal(viewBefore3m.shop.restockBroken, true);
  assert.equal(viewBefore3m.shop.restockCount, 3);
  assert.equal(viewBefore3m.shop.restockRefreshRemainingMs, 1000);
  assert.equal(basementCore.restockShop(r3.economy, r3.basement, catalog, { now: before3m }).reason, 'restock_broken');

  const at3m = day1 + basementCore.SHOP_RESTOCK_REFRESH_MS;
  const viewAt3m = basementCore.buildBasementView(r3.basement, catalog, { now: at3m });
  assert.equal(viewAt3m.shop.restockBroken, false);
  assert.equal(viewAt3m.shop.restockCount, 0);
  assert.equal(viewAt3m.shop.restockLastTs, 0);
  assert.equal(viewAt3m.shop.restockRefreshRemainingMs, 0);

  const reopenAt3m = basementCore.openShop(r3.economy, r3.basement, catalog, { now: at3m });
  assert.equal(reopenAt3m.ok, true);
  assert.equal(reopenAt3m.basement.shop_restock_broken, false);
  assert.equal(reopenAt3m.basement.shop_restock_count, 0);
  assert.equal(reopenAt3m.basement.shop_restock_last_ts, 0);

  const restockAfter3m = basementCore.restockShop(r3.economy, r3.basement, catalog, { now: at3m, rng: () => 0 });
  assert.equal(restockAfter3m.ok, true);
  assert.equal(restockAfter3m.exploded, false);
  assert.equal(restockAfter3m.basement.shop_restock_count, 1);
  assert.equal(restockAfter3m.basement.shop_restock_last_ts, at3m);

  // 未炸毁但已补货过的补货机，满 3 分钟后同样重置计数归零
  const intactResetView = basementCore.buildBasementView(restockAfter3m.basement, catalog, {
    now: at3m + basementCore.SHOP_RESTOCK_REFRESH_MS,
  });
  assert.equal(intactResetView.shop.restockBroken, false);
  assert.equal(intactResetView.shop.restockCount, 0);
  assert.equal(intactResetView.shop.restockLastTs, 0);

  // 6C. 补货机炸毁三档散落硬币（A: 2~5 铜币 / B: 1 铜 + 1 镍 / C: 2 银币）、单枚/一键拾取与上限拦截（99 / 999）
  assert.ok(r3.explosionDrops.length >= 2, 'exploded restock machine must spawn scattered drops');
  assert.equal(r3.basement.shop_restock_drops.length, r3.explosionDrops.length);
  assert.equal(viewBefore3m.shop.restockDrops.length, r3.explosionDrops.length);
  assert.equal(viewAt3m.shop.restockDrops.length, 0, '3m auto-refresh must clear residual drops');
  assert.equal(reopenAt3m.basement.shop_restock_drops.length, 0);

  // 显式核验三档掉落：档位 A（2~5 枚铜币，含上下边界 2 枚与 5 枚）、档位 B（1 铜 + 1 镍）、档位 C（2 银）
  const tierAMin = basementCore.rollRestockExplosionDrops(makeDeterministicRng([0.05, 0.0, 0.5, 0.5, 0.5, 0.5]));
  assert.equal(tierAMin.tier, 'A');
  assert.equal(tierAMin.drops.length, 2);
  assert.equal(tierAMin.drops.every((d) => d.kind === 'penny' && d.value === 1), true);

  const tierAMax = basementCore.rollRestockExplosionDrops(makeDeterministicRng([0.1, 0.99, 0.5, 0.5, 0.5, 0.5]));
  assert.equal(tierAMax.tier, 'A');
  assert.equal(tierAMax.drops.length, 5);
  assert.equal(tierAMax.drops.every((d) => d.kind === 'penny' && d.value === 1), true);

  const tierB = basementCore.rollRestockExplosionDrops(makeDeterministicRng([0.5, 0.5, 0.5, 0.5, 0.5]));
  assert.equal(tierB.tier, 'B');
  assert.deepEqual(
    tierB.drops.map((d) => [d.kind, d.value]),
    [
      ['penny', 1],
      ['nickel', 5],
    ]
  );

  const tierC = basementCore.rollRestockExplosionDrops(makeDeterministicRng([0.9, 0.5, 0.5, 0.5, 0.5]));
  assert.equal(tierC.tier, 'C');
  assert.deepEqual(
    tierC.drops.map((d) => [d.kind, d.value]),
    [
      ['dime', 10],
      ['dime', 10],
    ]
  );

  // 支持可配权 dropTierWeights 强制导向档位 C
  const forcedTierC = basementCore.rollRestockExplosionDrops(() => 0.1, { dropTierWeights: { A: 0, B: 0, C: 10 } });
  assert.equal(forcedTierC.tier, 'C');
  assert.equal(forcedTierC.drops.length, 2);

  // 单枚拾取 + 一键拾取 + total_coins_earned 累计
  const baseWithTierB = Object.assign({}, r3.basement, { shop_restock_drops: tierB.drops });
  const ecoStart50 = economyCore.sanitizeEconomyState({ coins: 50, total_coins_earned: 100 });
  const pickOne = basementCore.collectShopRestockDrop(ecoStart50, baseWithTierB, 'drop-0', { now: day1 + 5000 });
  assert.equal(pickOne.ok, true);
  assert.equal(pickOne.added, 1);
  assert.equal(pickOne.pocketAdded, 1);
  assert.equal(pickOne.economy.coins, 51);
  assert.equal(pickOne.economy.total_coins_earned, 101);
  assert.equal(pickOne.remainingCount, 1);

  const pickRest = basementCore.collectShopRestockDrop(pickOne.economy, pickOne.basement, 'all', { now: day1 + 6000 });
  assert.equal(pickRest.ok, true);
  assert.equal(pickRest.added, 5);
  assert.equal(pickRest.pocketAdded, 5);
  assert.equal(pickRest.economy.coins, 56);
  assert.equal(pickRest.economy.total_coins_earned, 106);
  assert.equal(pickRest.remainingCount, 0);
  assert.equal(basementCore.collectShopRestockDrop(pickRest.economy, pickRest.basement, 'all', { now: day1 + 7000 }).reason, 'no_drops');

  // 上限拦截（无深口袋 cap=99）：99¢ 满额时拦截不吞币不涨 total_coins_earned；95¢ 拾取 2×10¢ 银币钳位到 99 且累计 total_coins_earned +20
  const baseWithTierCNoDeep = Object.assign({}, r3.basement, { collected_item_ids: [], shop_restock_drops: tierC.drops });
  const ecoCap99 = economyCore.sanitizeEconomyState({ coins: 99, has_deep_pockets: false, total_coins_earned: 200 });
  const denyAt99 = basementCore.collectShopRestockDrop(ecoCap99, baseWithTierCNoDeep, 'drop-0', { now: day1 + 8000 });
  assert.equal(denyAt99.ok, false);
  assert.equal(denyAt99.reason, 'coin_cap_reached');
  assert.equal(denyAt99.economy.coins, 99);
  assert.equal(denyAt99.economy.total_coins_earned, 200);
  assert.equal(denyAt99.basement.shop_restock_drops.filter((d) => !d.collected).length, 2, 'drops must stay on floor when at coin cap');

  const ecoAt95 = economyCore.sanitizeEconomyState({ coins: 95, has_deep_pockets: false, total_coins_earned: 200 });
  const clampAt99 = basementCore.collectShopRestockDrop(ecoAt95, baseWithTierCNoDeep, 'all', { now: day1 + 9000 });
  assert.equal(clampAt99.ok, true);
  assert.equal(clampAt99.added, 20);
  assert.equal(clampAt99.pocketAdded, 4);
  assert.equal(clampAt99.economy.coins, 99);
  assert.equal(clampAt99.economy.total_coins_earned, 220);

  // 深口袋（#416，cap=999）：95¢ 拾取 2×10¢ 银币畅通入账至 115¢；999¢ 满额时同样拦截
  const baseWithTierC = Object.assign({}, r3.basement, { shop_restock_drops: tierC.drops });
  const ecoDeep95 = economyCore.sanitizeEconomyState({ coins: 95, has_deep_pockets: true, total_coins_earned: 300 });
  const deepPick = basementCore.collectShopRestockDrop(ecoDeep95, baseWithTierC, 'all', { now: day1 + 10000 });
  assert.equal(deepPick.ok, true);
  assert.equal(deepPick.economy.coins, 115);
  assert.equal(deepPick.economy.total_coins_earned, 320);

  const ecoDeep999 = economyCore.sanitizeEconomyState({ coins: 999, has_deep_pockets: true, total_coins_earned: 1500 });
  const denyAt999 = basementCore.collectShopRestockDrop(ecoDeep999, baseWithTierC, 'all', { now: day1 + 11000 });
  assert.equal(denyAt999.ok, false);
  assert.equal(denyAt999.reason, 'coin_cap_reached');
  assert.equal(denyAt999.economy.coins, 999);
  assert.equal(denyAt999.economy.total_coins_earned, 1500);

  // 7. 跨自然日：自动重锁商店、清空旧货架、自动修复炸毁的补货机并归零补货计数与散落硬币
  const nextDayView = basementCore.buildBasementView(r3.basement, catalog, { now: day2 });
  assert.equal(nextDayView.shop.unlockedToday, false);
  assert.equal(nextDayView.shop.restockBroken, false);
  assert.equal(nextDayView.shop.restockCount, 0);
  assert.equal(nextDayView.shop.restockLastTs, 0);
  assert.equal(nextDayView.shop.restockDrops.length, 0);
  assert.equal(nextDayView.shop.slots.length, 0);
  assert.equal(basementCore.buyShopSlot(r3.economy, r3.basement, catalog, 0, { now: day2 }).reason, 'shop_locked');

  // 8. 独立特殊池 5 件道具全部收集完毕后，槽 0 必须直接置空（empty: true, itemId: null, sold: false），严禁塞入普通池替代！
  const allSpecialCollected = [...itemCatalogCore.SPECIAL_ITEM_POOL];
  const emptySpecialSlots = basementCore.generateShopSlots(catalog, allSpecialCollected, { rng: () => 0.1 });
  assert.equal(emptySpecialSlots.length, 6);
  assert.equal(emptySpecialSlots[0].empty, true);
  assert.equal(emptySpecialSlots[0].itemId, null);
  assert.equal(emptySpecialSlots[0].sold, false);
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(catalog.normalItemSet.has(emptySpecialSlots[i].itemId), true);
  }
  // 购买置空槽 0 必须返回 slot_empty 且不扣币
  const baseWithEmptySlot0 = Object.assign({}, r1.basement, { shop_slots: emptySpecialSlots });
  const buyEmpty = basementCore.buyShopSlot(r1.economy, baseWithEmptySlot0, catalog, 0, { now: day1 });
  assert.equal(buyEmpty.ok, false);
  assert.equal(buyEmpty.reason, 'slot_empty');
  assert.equal(buyEmpty.economy.coins, r1.economy.coins);

  // 骰子房 3 点在特殊池集齐时同样保持槽 0 为空
  const d3EmptySpecialSlots = basementCore.generateShopSlots(catalog, allSpecialCollected, {
    rng: () => 0.2,
    guaranteeFeaturedQ34: true,
  });
  assert.equal(d3EmptySpecialSlots[0].empty, true);
  assert.equal(d3EmptySpecialSlots[0].itemId, null);
});

test('M5.2-A4 宝箱房两段式盲视流转（问号隐藏防剧透 -> 翻开领取入库 -> 关门重置）与免钥匙资格', () => {
  const catalog = itemCatalogCore.loadItemCatalog(ROOT);
  const day1 = new Date(2026, 11, 26, 12, 0, 0).getTime();

  // 0 钥匙拒绝开启
  const poor = economyCore.sanitizeEconomyState({ keys: 0 });
  assert.equal(basementCore.openTreasureRoom(poor, DEFAULT_BASEMENT, catalog, { now: day1 }).reason, 'insufficient_keys');

  // 第 1 步：1 钥匙开锁，盲视问号隐藏态落盘，绝不提前写入图鉴，buildBasementView 不泄露 itemId/item
  const eco = economyCore.sanitizeEconomyState({ keys: 2 });
  const openRes = basementCore.openTreasureRoom(eco, DEFAULT_BASEMENT, catalog, { now: day1, rng: () => 0.25 });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.keysSpent, 1);
  assert.equal(openRes.economy.keys, 1);
  assert.equal(openRes.basement.treasure_room.unlocked, true);
  assert.equal(openRes.basement.treasure_room.revealed, false);
  assert.equal(openRes.basement.treasure_room.claimed, false);
  const secretId = openRes.basement.treasure_room.itemId;
  assert.equal(openRes.basement.collected_item_ids.includes(secretId), false, 'must NOT add to collection before reveal');

  const hiddenView = basementCore.buildBasementView(openRes.basement, catalog, { now: day1 });
  assert.equal(hiddenView.treasure.room.unlocked, true);
  assert.equal(hiddenView.treasure.room.revealed, false);
  assert.equal(hiddenView.treasure.room.itemId, null, 'view must NOT spoil hidden itemId');
  assert.equal(hiddenView.treasure.room.item, null, 'view must NOT spoil hidden item');

  // 未领取前再次调用 openTreasureRoom 不重复扣钥匙
  const reopenRes = basementCore.openTreasureRoom(openRes.economy, openRes.basement, catalog, { now: day1 });
  assert.equal(reopenRes.ok, true);
  assert.equal(reopenRes.keysSpent, 0);
  assert.equal(reopenRes.economy.keys, 1);

  // 第 2 步：点击问号翻开领取（翻开领取后开始计算 30 分钟冷却）
  const claimTime = day1 + 60 * 1000;
  const claimRes = basementCore.revealAndClaimTreasure(openRes.economy, openRes.basement, catalog, { now: claimTime });
  assert.equal(claimRes.ok, true);
  assert.equal(claimRes.itemId, secretId);
  assert.ok(claimRes.item && claimRes.item.id === secretId);
  assert.equal(claimRes.basement.treasure_room.revealed, true);
  assert.equal(claimRes.basement.treasure_room.claimed, true);
  assert.equal(claimRes.basement.treasure_last_open_ts, claimTime);
  assert.equal(claimRes.basement.collected_item_ids.includes(secretId), true);
  assert.equal(
    basementCore.revealAndClaimTreasure(claimRes.economy, claimRes.basement, catalog, { now: claimTime }).reason,
    'treasure_already_claimed'
  );

  // 关闭宝箱房恢复锁门态
  const closeRes = basementCore.closeTreasureRoom(claimRes.basement);
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.closed, true);
  assert.equal(closeRes.basement.treasure_room, null);

  // 3 分钟冷却期间：尝试开宝箱房返回 { ok: false, reason: 'cooldown', remainingMs } 且绝不扣钥匙
  assert.equal(basementCore.TREASURE_COOLDOWN_MS, 3 * 60 * 1000);
  const midCooldownNow = claimTime + 60 * 1000; // 已过 1 分钟，剩余 2 分钟
  const ecoWithKeys = economyCore.sanitizeEconomyState({ keys: 3 });
  const cdDeny = basementCore.openTreasureRoom(ecoWithKeys, closeRes.basement, catalog, { now: midCooldownNow });
  assert.equal(cdDeny.ok, false);
  assert.equal(cdDeny.reason, 'cooldown');
  assert.equal(cdDeny.remainingMs, 2 * 60 * 1000);
  assert.equal(cdDeny.keysSpent, 0);
  assert.equal(cdDeny.economy.keys, 3, 'must NOT spend keys during treasure cooldown');

  const cdView = basementCore.buildBasementView(closeRes.basement, catalog, { now: midCooldownNow });
  assert.equal(cdView.treasure.cooldownRemainingMs, 2 * 60 * 1000);

  // 一键刷新：同时立刻清空补货机炸毁/残骸/掉落物与宝箱房冷却，并进入 10 分钟（600000ms）持久化冷却
  assert.equal(basementCore.SHOP_RESTOCK_REFRESH_MS, 3 * 60 * 1000, 'restock 3-minute rule must remain unchanged');
  assert.equal(basementCore.TREASURE_COOLDOWN_MS, 3 * 60 * 1000, 'treasure 3-minute rule must remain unchanged');
  assert.equal(basementCore.QUICK_REFRESH_COOLDOWN_MS, 10 * 60 * 1000, 'quick refresh cooldown must be 10 minutes');

  const bothLockedBase = Object.assign({}, closeRes.basement, {
    shop_restock_broken: true,
    shop_restock_count: 3,
    shop_restock_last_ts: claimTime,
    shop_restock_drops: [{ id: 'drop-0', kind: 'penny', value: 1, x: 20, y: 78, collected: false }],
  });
  const forced = basementCore.forceRefreshCooldowns(bothLockedBase, { now: midCooldownNow });
  assert.equal(forced.ok, true);
  assert.equal(forced.cooldownMs, 600000);
  assert.equal(forced.basement.shop_restock_broken, false);
  assert.equal(forced.basement.shop_restock_count, 0);
  assert.equal(forced.basement.shop_restock_last_ts, 0);
  assert.equal(forced.basement.shop_restock_drops.length, 0);
  assert.equal(forced.basement.treasure_last_open_ts, 0);
  assert.equal(forced.basement.quick_refresh_last_ts, midCooldownNow);
  assert.equal(basementCore.getTreasureCooldownRemainingMs(forced.basement, midCooldownNow), 0);
  assert.equal(basementCore.getShopRestockCooldownRemainingMs(forced.basement, midCooldownNow), 0);
  assert.equal(basementCore.getQuickRefreshCooldownRemainingMs(forced.basement, midCooldownNow), 600000);

  // 一键刷新 10 分钟冷却期内再次触发（2 分钟时仍在 3 分钟补货机/宝箱冷却内）：拦截返回 cooldown 且不清空补货机/宝箱冷却
  const relockedDuringQuickCd = Object.assign({}, forced.basement, {
    shop_restock_broken: true,
    shop_restock_last_ts: midCooldownNow + 5000,
    treasure_last_open_ts: midCooldownNow + 5000,
  });
  const quickCd2MinNow = midCooldownNow + 2 * 60 * 1000; // 已过 2 分钟，一键刷新剩余 8 分钟，补货机仍在 3 分钟冷却内
  const denyQuick2Min = basementCore.forceRefreshCooldowns(relockedDuringQuickCd, { now: quickCd2MinNow });
  assert.equal(denyQuick2Min.ok, false);
  assert.equal(denyQuick2Min.reason, 'cooldown');
  assert.equal(denyQuick2Min.remainingMs, 8 * 60 * 1000);
  assert.equal(denyQuick2Min.basement.shop_restock_broken, true);
  assert.equal(denyQuick2Min.basement.treasure_last_open_ts, midCooldownNow + 5000);
  assert.equal(denyQuick2Min.basement.quick_refresh_last_ts, midCooldownNow);

  // 满 4 分钟时：原 3 分钟补货机/宝箱房规则已自动解冻，而一键刷新仍剩余 6 分钟冷却（互不串扰）
  const quickCdMidNow = midCooldownNow + 4 * 60 * 1000;
  const quickCdView = basementCore.buildBasementView(relockedDuringQuickCd, catalog, { now: quickCdMidNow });
  assert.equal(quickCdView.shop.restockBroken, false, '3-minute restock auto-refresh must still work independently');
  assert.equal(quickCdView.treasure.cooldownRemainingMs, 0, '3-minute treasure cooldown must still work independently');
  assert.equal(quickCdView.quickRefresh.cooldownMs, 600000);
  assert.equal(quickCdView.quickRefresh.cooldownRemainingMs, 6 * 60 * 1000);
  assert.equal(quickCdView.quickRefresh.lastRefreshTs, midCooldownNow);

  // 9分59秒仍拦截；跨 Storage 持久化重启后剩余冷却绝不重置
  const denyAt9m59s = basementCore.forceRefreshCooldowns(relockedDuringQuickCd, {
    now: midCooldownNow + basementCore.QUICK_REFRESH_COOLDOWN_MS - 1000,
  });
  assert.equal(denyAt9m59s.ok, false);
  assert.equal(denyAt9m59s.reason, 'cooldown');
  assert.equal(denyAt9m59s.remainingMs, 1000);

  const qrTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-qr-persist-'));
  try {
    const s1 = new Storage({
      adapter: createFileAdapter(fs, path, qrTmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });
    s1.update({ basement: relockedDuringQuickCd });
    const reloadedAfterRestart = new Storage({
      adapter: createFileAdapter(fs, path, qrTmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloadedAfterRestart.basement.quick_refresh_last_ts, midCooldownNow);
    assert.equal(
      basementCore.getQuickRefreshCooldownRemainingMs(reloadedAfterRestart.basement, quickCdMidNow),
      6 * 60 * 1000
    );
  } finally {
    fs.rmSync(qrTmpDir, { recursive: true, force: true });
  }

  // 满 10 分钟（600000ms）后解冻，可再次一键刷新
  const afterQuickCdNow = midCooldownNow + basementCore.QUICK_REFRESH_COOLDOWN_MS;
  assert.equal(basementCore.getQuickRefreshCooldownRemainingMs(relockedDuringQuickCd, afterQuickCdNow), 0);
  const forcedAgain = basementCore.forceRefreshCooldowns(relockedDuringQuickCd, { now: afterQuickCdNow });
  assert.equal(forcedAgain.ok, true);
  assert.equal(forcedAgain.basement.shop_restock_broken, false);
  assert.equal(forcedAgain.basement.treasure_last_open_ts, 0);
  assert.equal(forcedAgain.basement.quick_refresh_last_ts, afterQuickCdNow);

  // 面板文案口径核验：一键刷新为 10 分钟，补货机仍保留 3 分钟
  const panelJsText = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.ok(panelJsText.includes('每 10 分钟可用 1 次'), 'panel.js must show 10-minute cooldown copy for quick refresh');
  assert.ok(panelJsText.includes('满 3 分钟自动刷新'), 'panel.js must preserve 3-minute restock copy');

  // 冷却未满（2分59秒）仍拦截，且不消耗免钥匙资格
  const freeBase = Object.assign({}, closeRes.basement, { free_treasure_open: true });
  const almostDoneDeny = basementCore.openTreasureRoom(
    economyCore.sanitizeEconomyState({ keys: 0 }),
    freeBase,
    catalog,
    { now: claimTime + basementCore.TREASURE_COOLDOWN_MS - 1000, rng: () => 0.4 }
  );
  assert.equal(almostDoneDeny.ok, false);
  assert.equal(almostDoneDeny.reason, 'cooldown');
  assert.equal(almostDoneDeny.remainingMs, 1000);
  assert.equal(almostDoneDeny.basement.free_treasure_open, true, 'must NOT consume free open during cooldown');

  // 满 3 分钟（180000ms）自动解冻：免费开启资格（free_treasure_open = true）0 钥匙开启并清零标记
  const afterCooldownNow = claimTime + basementCore.TREASURE_COOLDOWN_MS;
  const unlockedView = basementCore.buildBasementView(freeBase, catalog, { now: afterCooldownNow });
  assert.equal(unlockedView.treasure.cooldownRemainingMs, 0);

  const freeOpen = basementCore.openTreasureRoom(
    economyCore.sanitizeEconomyState({ keys: 0 }),
    freeBase,
    catalog,
    { now: afterCooldownNow, rng: () => 0.4 }
  );
  assert.equal(freeOpen.ok, true);
  assert.equal(freeOpen.keysSpent, 0);
  assert.equal(freeOpen.freeOpenUsed, true);
  assert.equal(freeOpen.basement.free_treasure_open, false);
  assert.equal(freeOpen.basement.treasure_last_open_ts, afterCooldownNow);
});

test('M5.2-A5 双锁骰子房两段式流转（2 钥匙开锁 -> 展示 1–6 点 -> 点击触发全部 1–6 点原版风格特效）', () => {
  const catalog = itemCatalogCore.loadItemCatalog(ROOT);
  const day1 = new Date(2026, 11, 26, 14, 0, 0).getTime();

  // 仅 1 把钥匙拒绝开启双锁骰子房
  assert.equal(
    basementCore.openDiceRoom(economyCore.sanitizeEconomyState({ keys: 1 }), DEFAULT_BASEMENT, catalog, { now: day1 }).reason,
    'insufficient_keys'
  );

  // 1 点：商店未开门时预随今日首架半价（7¢），开门后直接享受 7¢ 半价货架
  let eco = economyCore.sanitizeEconomyState({ coins: 40, keys: 15 });
  let base = basementCore.sanitizeBasementState(DEFAULT_BASEMENT);
  const d1Open = basementCore.openDiceRoom(eco, base, catalog, { now: day1, rng: () => 0.01 });
  assert.equal(d1Open.ok, true);
  assert.equal(d1Open.keysSpent, 2);
  assert.equal(d1Open.pips, 1);
  assert.equal(d1Open.basement.dice_room.triggered, false);

  const d1Trig = basementCore.triggerDiceRoom(d1Open.economy, d1Open.basement, catalog, { now: day1, rng: () => 0.2 });
  assert.equal(d1Trig.ok, true);
  assert.equal(d1Trig.pips, 1);
  assert.equal(d1Trig.basement.shop_pending_half_price, true);
  assert.equal(d1Trig.basement.shop_slots.slice(0, 5).every((s) => s.price === 7 && s.discounted === true), true);
  assert.equal(d1Trig.basement.last_dice_result.pips, 1);

  const openAfterD1 = basementCore.openShop(d1Trig.economy, d1Trig.basement, catalog, { now: day1 });
  assert.equal(openAfterD1.ok, true);
  assert.equal(openAfterD1.basement.shop_slots.slice(0, 5).every((s) => s.price === 7), true);
  eco = openAfterD1.economy;
  base = basementCore.closeDiceRoom(openAfterD1.basement).basement;
  assert.equal(base.dice_room, null);

  // 2 点：拾取物化财 (+2 钥匙 +10¢，严格遵守上限)
  const d2Open = basementCore.openDiceRoom(eco, base, catalog, { now: day1, rng: () => 0.25 });
  assert.equal(d2Open.pips, 2);
  const d2Trig = basementCore.triggerDiceRoom(d2Open.economy, d2Open.basement, catalog, { now: day1 });
  assert.equal(d2Trig.ok, true);
  assert.equal(d2Trig.result.deltaKeys, 2);
  assert.equal(d2Trig.result.deltaCoins, 10);
  assert.equal(d2Trig.economy.keys, d2Open.economy.keys + 2);
  assert.equal(d2Trig.economy.coins, d2Open.economy.coins + 10);

  // 3 点：修复炸毁的补货机、免费刷新商店且格 0 保底未收集 Q3/Q4 兼容道具
  const brokenBase = Object.assign({}, basementCore.closeDiceRoom(d2Trig.basement).basement, {
    shop_restock_broken: true,
    shop_restock_count: 4,
  });
  const d3Open = basementCore.openDiceRoom(d2Trig.economy, brokenBase, catalog, { now: day1, rng: () => 0.4 });
  assert.equal(d3Open.pips, 3);
  const d3Trig = basementCore.triggerDiceRoom(d3Open.economy, d3Open.basement, catalog, { now: day1, rng: () => 0.3 });
  assert.equal(d3Trig.ok, true);
  assert.equal(d3Trig.basement.shop_restock_broken, false);
  const slot0Item = itemCatalogCore.getItemById(catalog, d3Trig.basement.shop_slots[0].itemId);
  assert.ok(slot0Item && slot0Item.featured_compatible && slot0Item.quality >= 3);

  // 4 点：直接赠送 1 件未收集随机道具入库图鉴
  const d4Open = basementCore.openDiceRoom(d3Trig.economy, basementCore.closeDiceRoom(d3Trig.basement).basement, catalog, {
    now: day1,
    rng: () => 0.58,
  });
  assert.equal(d4Open.pips, 4);
  const beforeCount4 = d4Open.basement.collected_item_ids.length;
  const d4Trig = basementCore.triggerDiceRoom(d4Open.economy, d4Open.basement, catalog, { now: day1, rng: () => 0.12 });
  assert.equal(d4Trig.ok, true);
  assert.ok(d4Trig.grantedItem);
  assert.equal(d4Trig.basement.collected_item_ids.length, beforeCount4 + 1);
  assert.equal(d4Trig.basement.collected_item_ids.includes(d4Trig.grantedItem.id), true);

  // 5 点：修复并归零补货机计数 + 赋予 1 次免钥匙宝箱房开启资格
  const wornBase = Object.assign({}, basementCore.closeDiceRoom(d4Trig.basement).basement, {
    shop_restock_broken: true,
    shop_restock_count: 5,
  });
  const d5Open = basementCore.openDiceRoom(d4Trig.economy, wornBase, catalog, { now: day1, rng: () => 0.75 });
  assert.equal(d5Open.pips, 5);
  const d5Trig = basementCore.triggerDiceRoom(d5Open.economy, d5Open.basement, catalog, { now: day1 });
  assert.equal(d5Trig.ok, true);
  assert.equal(d5Trig.basement.shop_restock_broken, false);
  assert.equal(d5Trig.basement.shop_restock_count, 0);
  assert.equal(d5Trig.basement.free_treasure_open, true);

  // 6 点：赠送未收集 Q3/Q4 高品道具 + 修复补货机 + 免费刷新商店全架半价 7¢
  const brokenBefore6 = Object.assign({}, basementCore.closeDiceRoom(d5Trig.basement).basement, {
    shop_restock_broken: true,
  });
  const d6Open = basementCore.openDiceRoom(d5Trig.economy, brokenBefore6, catalog, { now: day1, rng: () => 0.95 });
  assert.equal(d6Open.pips, 6);
  const d6Trig = basementCore.triggerDiceRoom(d6Open.economy, d6Open.basement, catalog, { now: day1, rng: () => 0.35 });
  assert.equal(d6Trig.ok, true);
  assert.ok(d6Trig.grantedItem && d6Trig.grantedItem.quality >= 3);
  assert.equal(d6Trig.basement.collected_item_ids.includes(d6Trig.grantedItem.id), true);
  assert.equal(d6Trig.basement.shop_restock_broken, false);
  assert.equal(d6Trig.basement.shop_slots.slice(0, 5).every((s) => s.price === 7 && s.discounted === true), true);
  assert.equal(
    basementCore.triggerDiceRoom(d6Trig.economy, d6Trig.basement, catalog, { now: day1 }).reason,
    'dice_already_triggered'
  );
});

test('M5.2-A6 720 收集册筛选分页统计、#515 抽池彻底隔离、老存档无缝迁移与主进程/Preload IPC 契约校验', () => {
  const catalog = itemCatalogCore.loadItemCatalog(ROOT);
  const basementUi = require('../src/panel/basement_ui.js');
  // 清洗 collected_item_ids 时自动剔除排除项 #515
  const baseWithItems = basementCore.sanitizeBasementState({
    collected_item_ids: [418, 104, 118, 515, 104, 416],
  });
  assert.deepEqual(baseWithItems.collected_item_ids, [104, 118, 416, 418]);

  // 高频抽样核验：商店货架 / 宝箱房 / 骰子房（4 点与 6 点）绝不刷出 #515 神秘礼物
  const sweepDay = new Date(2026, 11, 26, 15, 0, 0).getTime();
  const richEco = economyCore.sanitizeEconomyState({ coins: 500, keys: 99 });
  for (let step = 0; step < 120; step += 1) {
    const u = (step + 0.37) / 120;
    const rng = () => u;
    const slots = basementCore.generateShopSlots(catalog, [], { rng });
    for (let i = 0; i < 5; i += 1) {
      assert.notEqual(slots[i].itemId, 515, 'shop slot must NEVER draw #515 Mystery Gift');
    }
    const tr = basementCore.openTreasureRoom(richEco, DEFAULT_BASEMENT, catalog, { now: sweepDay, rng });
    assert.equal(tr.ok, true);
    assert.notEqual(tr.basement.treasure_room.itemId, 515, 'treasure room must NEVER draw #515 Mystery Gift');

    for (const forcePips of [4, 6]) {
      const dOpen = basementCore.openDiceRoom(richEco, DEFAULT_BASEMENT, catalog, { now: sweepDay, forcePips });
      const dTrig = basementCore.triggerDiceRoom(dOpen.economy, dOpen.basement, catalog, { now: sweepDay, rng });
      assert.equal(dTrig.ok, true);
      assert.ok(dTrig.grantedItem && dTrig.grantedItem.id !== 515, `dice ${forcePips} must NEVER grant #515 Mystery Gift`);
    }
  }

  // buildBasementView 透出神秘礼物图集坐标，便于宝箱房直接裁切
  const viewWithGift = basementCore.buildBasementView(baseWithItems, catalog, { now: sweepDay });
  assert.equal(viewWithGift.collectionStats.total, 720);
  assert.equal(viewWithGift.treasure.mysteryGiftSprite.id, 515);
  assert.equal(viewWithGift.treasure.mysteryGiftSprite.atlas_x, 992);
  assert.equal(viewWithGift.treasure.mysteryGiftSprite.atlas_y, 480);

  const allQ = basementCore.queryCollection(catalog, baseWithItems, { status: 'all' });
  assert.equal(allQ.stats.total, 720);
  assert.equal(allQ.stats.collected, 4);
  assert.equal(allQ.stats.uncollected, 716);
  assert.equal(allQ.stats.featuredTotal, 62);
  assert.equal(allQ.stats.featuredCollected, 4);
  assert.equal(allQ.items.some((i) => i.id === 515), false, 'collection list must exclude #515');

  const collectedOnly = basementCore.queryCollection(catalog, baseWithItems, { status: 'collected' });
  assert.deepEqual(collectedOnly.items.map((i) => i.id), [104, 118, 416, 418]);

  const uncollectedOnly = basementCore.queryCollection(catalog, baseWithItems, { status: 'uncollected' });
  assert.equal(uncollectedOnly.items.length, 716);

  // Q0–Q4 全品质筛选准确且总和严格等于 720
  let qualitySum = 0;
  for (let q = 0; q <= 4; q += 1) {
    const qAll = basementCore.queryCollection(catalog, baseWithItems, { status: 'all', quality: q });
    assert.equal(qAll.items.length, allQ.stats.byQuality[q].total);
    assert.equal(qAll.items.every((it) => it.quality === q), true);
    qualitySum += qAll.items.length;
  }
  assert.equal(qualitySum, 720);

  const q4Collected = basementCore.queryCollection(catalog, baseWithItems, { status: 'collected', quality: 4 });
  assert.deepEqual(q4Collected.items.map((i) => i.id), [118]);

  const uncollectedQ4 = basementCore.queryCollection(catalog, baseWithItems, { status: 'uncollected', quality: 4 });
  assert.equal(uncollectedQ4.items.length, allQ.stats.byQuality[4].total - 1);

  // 图鉴分页核验：720 / 45 = 16 整页，首页与末页各 45 格，页码越界自动钳位
  const p1 = basementUi.paginateCodexItems(allQ.items, 1, 45);
  assert.equal(p1.page, 1);
  assert.equal(p1.totalPages, 16);
  assert.equal(p1.items.length, 45);
  const p16 = basementUi.paginateCodexItems(allQ.items, 16, 45);
  assert.equal(p16.page, 16);
  assert.equal(p16.items.length, 45);
  assert.equal(basementUi.paginateCodexItems(allQ.items, 99, 45).page, 16);
  assert.equal(basementUi.paginateCodexItems(allQ.items, 0, 45).page, 1);
  const pCollected = basementUi.paginateCodexItems(collectedOnly.items, 1, 45);
  assert.equal(pCollected.totalPages, 1);
  assert.equal(pCollected.items.length, 4);

  // 老版本 M5.1 config.json 无缝迁移（不含 basement 字段）+ 含 #416 自动解锁深口袋
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-m52-migrate-'));
  try {
    const legacyConfig = {
      schema_version: 1,
      scale: 3,
      muted: true,
      sfx_volume: 6,
      tears_enabled: false,
      coin_drop_enabled: false,
      position: { x: 420, y: 280 },
      skin: 'delirium',
      economy: {
        coins: 77,
        keys: 5,
        has_deep_pockets: false,
        xp: 120,
        level: 3,
        vitality: 70,
        fullness: 65,
        mood: 90,
        luck: 2,
        last_checkin_date: '2026-12-25',
        checkin_streak: 4,
        total_coins_earned: 200,
        last_care_ts: 1700000000000,
      },
    };
    fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify(legacyConfig, null, 2), 'utf8');

    const storage = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    });
    const migrated = storage.load();
    assert.equal(migrated.scale, 3);
    assert.equal(migrated.muted, true);
    assert.equal(migrated.sfx_volume, 6);
    assert.equal(migrated.tears_enabled, false);
    assert.equal(migrated.coin_drop_enabled, false);
    assert.deepEqual(migrated.position, { x: 420, y: 280 });
    assert.equal(migrated.skin, 'delirium');
    assert.equal(migrated.economy.coins, 77);
    assert.equal(migrated.economy.keys, 5);
    assert.deepEqual(migrated.basement, DEFAULT_BASEMENT);

    // 写入包含 #416 的 collected_item_ids 后，自动同步 has_deep_pockets = true 且保留 >99 硬币
    storage.update({
      economy: { coins: 320, has_deep_pockets: false },
      basement: { collected_item_ids: [416] },
    });
    const reloaded = new Storage({
      adapter: createFileAdapter(fs, path, tmpDir),
      defaults: CONFIG_DEFAULT,
      key: 'config.json',
    }).load();
    assert.equal(reloaded.economy.has_deep_pockets, true);
    assert.equal(reloaded.economy.coins, 320);
    assert.deepEqual(reloaded.basement.collected_item_ids, [416]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 主进程与 Preload IPC 契约核验（9 个核心地下室通道全部成对存在，且未破坏 M5.1 防线）
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const requiredPreloadMethods = [
    'getBasementState',
    'getItemCatalogMeta',
    'openBasementShop',
    'buyShopSlot',
    'restockBasementShop',
    'collectShopRestockDrop',
    'refreshBasementCooldowns',
    'openTreasureRoom',
    'claimTreasureItem',
    'openDiceRoom',
    'triggerDiceRoom',
  ];
  for (const method of requiredPreloadMethods) {
    assert.match(preloadJs, new RegExp(`\\b${method}\\s*\\(`), `preload.js missing ${method}()`);
  }

  const requiredChannels = [
    'baby-plum:basement-get-state',
    'baby-plum:basement-get-catalog-meta',
    'baby-plum:basement-open-shop',
    'baby-plum:basement-buy-shop-slot',
    'baby-plum:basement-restock-shop',
    'baby-plum:basement-collect-restock-drop',
    'baby-plum:basement-refresh-cooldowns',
    'baby-plum:basement-open-treasure',
    'baby-plum:basement-claim-treasure',
    'baby-plum:basement-open-dice',
    'baby-plum:basement-trigger-dice',
  ];
  for (const ch of requiredChannels) {
    assert.ok(mainJs.includes(ch), `main.js missing channel ${ch}`);
    assert.ok(preloadJs.includes(ch), `preload.js missing channel ${ch}`);
  }
  assert.deepEqual(DEFAULT_CONFIG.basement, DEFAULT_BASEMENT);
});

test('M5.2-B1 控制面板 Preload 地下室桥接契约与 5-Tab 导航顺序（地下室位于设置正上方，设置固定末栏）', () => {
  const panelPreloadJs = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  // 1. panel_preload.js 必须完整暴露全部 12 个地下室 IPC 接口与通道
  const requiredMethods = [
    'getBasementState',
    'getItemCatalogMeta',
    'openBasementShop',
    'buyShopSlot',
    'restockBasementShop',
    'collectShopRestockDrop',
    'refreshBasementCooldowns',
    'openTreasureRoom',
    'claimTreasureItem',
    'closeTreasureRoom',
    'openDiceRoom',
    'triggerDiceRoom',
    'closeDiceRoom',
    'queryBasementCollection',
  ];
  for (const method of requiredMethods) {
    assert.match(panelPreloadJs, new RegExp(`\\b${method}\\s*\\(`), `panel_preload.js missing ${method}()`);
  }

  const requiredChannels = [
    'baby-plum:basement-get-state',
    'baby-plum:basement-get-catalog-meta',
    'baby-plum:basement-open-shop',
    'baby-plum:basement-buy-shop-slot',
    'baby-plum:basement-restock-shop',
    'baby-plum:basement-collect-restock-drop',
    'baby-plum:basement-refresh-cooldowns',
    'baby-plum:basement-open-treasure',
    'baby-plum:basement-claim-treasure',
    'baby-plum:basement-close-treasure',
    'baby-plum:basement-open-dice',
    'baby-plum:basement-trigger-dice',
    'baby-plum:basement-close-dice',
    'baby-plum:basement-query-collection',
  ];
  for (const ch of requiredChannels) {
    assert.ok(panelPreloadJs.includes(ch), `panel_preload.js missing channel ${ch}`);
    assert.ok(mainJs.includes(ch), `main.js missing channel ${ch}`);
  }

  // 2. 左侧 .tab-nav 严格 6 栏且顺序固定：养成 / 换肤 / 定时 / 地下室 / 图鉴 / 设置（设置固定末栏）
  const tabOrderMatches = [...panelHtml.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabOrderMatches, ['nurture', 'skins', 'timer', 'basement', 'codex', 'settings']);

  const tabLabelMatches = [...panelHtml.matchAll(/data-tab-label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabLabelMatches, ['养成', '换肤', '定时', '地下室', '图鉴', '设置']);

  // 3. 严禁使用浏览器原生 alert / confirm，且 6 个地下室音效均接入扫描与调用；极简像素风无冗余装饰
  assert.doesNotMatch(panelJs, /\b(alert|confirm)\s*\(/, 'panel.js must NEVER call browser alert/confirm');
  for (const sfx of ['unlock', 'cash_register', 'coin_insert', 'explosion_strong1', 'smoke_01', 'powerup_1', 'd6_roll']) {
    assert.ok(mainJs.includes(`'${sfx}'`), `main.js missing basement SFX slot ${sfx}`);
    assert.ok(panelJs.includes(`'${sfx}'`), `panel.js missing basement SFX trigger ${sfx}`);
  }
  const basementHtmlSection = panelHtml.slice(panelHtml.indexOf('id="tab-basement"'), panelHtml.indexOf('id="tab-settings"'));
  assert.equal(basementHtmlSection.includes('←'), false, 'basement UI must NOT include ← arrow');
  assert.equal(basementHtmlSection.includes('特色'), false, 'basement UI must NOT include 特色 badge');
  assert.equal(basementHtmlSection.includes('悬停货架查看道具'), false, 'basement UI must NOT include permanent hint text');
  assert.equal(basementHtmlSection.includes('M5.2-C'), false, 'basement UI must NOT include M5.2-C filler text');
  assert.equal(basementHtmlSection.includes('id="shopkeeper-canvas"'), true, 'shop must render shopkeeper statue');
  assert.equal(basementHtmlSection.includes('id="bm-entry-shop-cd"'), true, 'entry shop row must have countdown canvas');
  assert.equal(basementHtmlSection.includes('id="bm-entry-treasure-cd"'), true, 'entry treasure row must have countdown canvas');
  assert.equal(basementHtmlSection.includes('id="btn-basement-quick-refresh"'), true, 'entry must have quick refresh button');
  assert.ok(
    basementHtmlSection.indexOf('class="basement-entry-list"') <
      basementHtmlSection.indexOf('id="btn-basement-quick-refresh"'),
    'quick refresh button must sit below entry list'
  );
  assert.equal(basementHtmlSection.includes('id="shop-mid-row"'), true, 'shop must have middle 2-slot row');
  assert.equal(basementHtmlSection.includes('id="shop-bot-row"'), true, 'shop must have bottom 4-slot row');
  assert.equal(basementHtmlSection.includes('restock-btn-label'), false, 'restock machine must NOT render fixed price label');
  assert.match(basementHtmlSection, /id="restock-machine-canvas"[^>]*width="64"\s+height="64"/, 'restock machine canvas should be 64x64');
  assert.match(basementHtmlSection, /id="shopkeeper-canvas"[^>]*width="72"\s+height="72"/, 'shopkeeper canvas should be 72x72');
  // Batch 3：图鉴升级为独立一级页签（#tab-codex），地下室回归纯粹房间玩法，道具图鉴完整保留单图集网格与统一「入口」返回
  assert.equal(basementHtmlSection.includes('id="btn-open-codex"'), false, 'basement entry must no longer contain legacy codex button');
  const codexHtmlSection = panelHtml.slice(panelHtml.indexOf('id="tab-codex"'), panelHtml.indexOf('id="tab-settings"'));
  assert.equal(codexHtmlSection.includes('id="codex-stage-items"'), true, 'codex tab must include items codex stage');
  assert.equal(codexHtmlSection.includes('id="btn-codex-back"'), true, 'codex must include 入口 back button');
  assert.equal(codexHtmlSection.includes('id="btn-codex-quality"'), true, 'codex must include quality cycle button');
  assert.match(codexHtmlSection, /id="codex-grid-canvas"[^>]*width="288"\s+height="160"/, 'codex canvas must be 288x160 (9x5 x 32x32)');
  assert.equal(basementHtmlSection.includes('id="btn-codex-prev"'), true, 'codex must include prev page button');
  assert.equal(basementHtmlSection.includes('id="btn-codex-next"'), true, 'codex must include next page button');
  assert.equal(basementHtmlSection.includes('id="bm-codex-detail-title"'), true, 'codex must include detail title canvas');
  assert.equal(basementHtmlSection.includes('id="bm-codex-detail-desc1"'), true, 'codex must include detail description canvas');

  // 4. 养成页每日签到副文案：+10 硬币图标 +3 钥匙图标（替代旧版「可领 +10¢」）
  assert.equal(panelJs.includes('可领 +'), false, 'checkin subtext must replace legacy 可领 +N¢ with coin+key icon row');
  assert.ok(panelHtml.includes('id="checkin-reward-row"'));
  assert.ok(panelHtml.includes('id="bm-checkin-coins"'));
  assert.ok(panelHtml.includes('id="checkin-coin-icon"'));
  assert.ok(panelHtml.includes('id="bm-checkin-keys"'));
  assert.ok(panelHtml.includes('id="checkin-key-icon"'));
  assert.match(panelJs, /drawPickupCoinIcon\(checkinCoinIconCanvas/);
  assert.match(panelJs, /drawPickupKeyIcon\(checkinKeyIconCanvas/);

  // 5. 骰子房悬停交互：diceFloorCanvas 监听 mouseenter/mouseleave 显示/隐藏当前点数效果说明
  assert.match(panelJs, /diceFloorCanvas\.addEventListener\('mouseenter'/);
  assert.match(panelJs, /diceFloorCanvas\.addEventListener\('mouseleave'/);
});

test('M5.2-B2 地下室纯羊皮纸三段式裁切表、宝箱房神秘礼物替换、单图集 Canvas 图鉴渲染与零 assets/raw 安全降级', () => {
  const basementUi = require('../src/panel/basement_ui.js');

  // 1. 商店门走与宝箱房同模板的原生钥匙锁门扇 [64,96,64,48]（严禁 grid_locks.png 或投币锁 [128,96,64,48]）；
  //    骰子房双锁门仅保留底门四层 + 两条锁链（严禁叠加 key_idle 白钥匙 [96,160,32,32]）
  assert.deepEqual(basementUi.DOOR_SPECS.shop.layers, [
    [64, 0, 64, 48],
    [0, 48, 64, 48],
    [64, 96, 64, 48],
    [0, 0, 64, 48],
  ]);
  assert.equal(basementUi.DOOR_SPECS.shop.overlay, null, 'shop door must NOT overlay grid_locks.png');
  assert.equal(JSON.stringify(basementUi.DOOR_SPECS.shop).includes('128,96'), false, 'shop door must NOT use coin lock [128,96,64,48]');
  assert.equal(JSON.stringify(basementUi.DOOR_SPECS.shop).includes('gridLocks'), false, 'shop door must NOT reference gridLocks');
  assert.deepEqual(basementUi.DOOR_SPECS.treasure.layers[2], [64, 96, 64, 48]);
  assert.deepEqual(
    basementUi.DOOR_SPECS.dice.overlay.items.map((x) => x.src),
    [
      [0, 0, 64, 48],
      [0, 48, 64, 48],
    ]
  );
  assert.equal(
    JSON.stringify(basementUi.DOOR_SPECS.dice).includes('96,160'),
    false,
    'dice door must NOT overlay key_idle [96,160,32,32]'
  );

  // 2. 补货机完好态与炸毁态裁切 + 店长雕像 12 帧网格核验
  assert.deepEqual(basementUi.RESTOCK_MACHINE_SPEC.intactMain, [0, 0, 48, 48]);
  assert.deepEqual(basementUi.RESTOCK_MACHINE_SPEC.brokenMain, [48, 48, 48, 48]);
  assert.equal(basementUi.SHOPKEEPER_SPEC.count, 12);
  assert.deepEqual(basementUi.SHOPKEEPER_SPEC.frames[0], [0, 0, 64, 64]);
  assert.deepEqual(basementUi.SHOPKEEPER_SPEC.frames[11], [192, 128, 64, 64]);
  assert.deepEqual(
    basementUi.RESTOCK_MACHINE_SPEC.slots.map((s) => s.src),
    [
      [96, 0, 16, 16],
      [128, 0, 16, 16],
      [112, 16, 16, 16],
    ]
  );

  // 3. 宝箱房未揭晓态：移除旧版红问号，改为从 items_atlas.png 裁切「神秘礼物」(#515, 992, 480, 32, 32)
  //    以与翻开后道具完全一致的 2× 整数倍（64×64）居中悬浮在石底座正上方，零 raw 时降级为像素红丝带礼盒
  assert.equal(basementUi.BLIND_QUESTION_MARK_14X16, undefined, 'legacy blind question mark matrix must be removed');
  assert.deepEqual(basementUi.DEFAULT_MYSTERY_GIFT_SPEC, {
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

  for (const bob of [-1, 0, 1]) {
    const draws = [];
    let smoothing = true;
    const mockCanvas = {
      width: 128,
      height: 116,
      getContext: () => ({
        get imageSmoothingEnabled() {
          return smoothing;
        },
        set imageSmoothingEnabled(v) {
          smoothing = v;
        },
        fillStyle: '',
        clearRect() {},
        fillRect() {},
        drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
          draws.push({ img, sx, sy, sw, sh, dx, dy, dw, dh });
        },
      }),
    };
    const fakeAltarImg = { complete: true, naturalWidth: 160, naturalHeight: 160 };
    const fakeAtlasImg = { complete: true, naturalWidth: 1024, naturalHeight: 736 };
    basementUi.drawTreasurePedestalScene(mockCanvas, {
      images: { itemAltar: fakeAltarImg, itemsAtlas: fakeAtlasImg },
      revealed: false,
      bobLogicalPx: bob,
    });
    assert.equal(smoothing, false);
    assert.equal(draws.length, 2, 'must draw stone altar + Mystery Gift sprite from itemsAtlas');
    const giftDraw = draws[1];
    assert.equal(giftDraw.img, fakeAtlasImg);
    assert.equal(giftDraw.sx, 992);
    assert.equal(giftDraw.sy, 480);
    assert.equal(giftDraw.sw, 32);
    assert.equal(giftDraw.sh, 32);
    assert.equal(giftDraw.dx, 32);
    assert.equal(giftDraw.dw, 64, 'Mystery Gift must scale 2x (64x64) matching revealed item');
    assert.equal(giftDraw.dh, 64);
    assert.equal(giftDraw.dy, 2 + bob, 'Mystery Gift must hover above stone pedestal with bobbing');
  }

  // 3B. 单图集图鉴网格渲染（有图集：已收全彩 + 未收离屏 source-in 深墨剪影 50% 透明度 + 四角像素高亮；命中测试准确）
  assert.deepEqual(basementUi.CODEX_GRID_SPEC, {
    cols: 9,
    rows: 5,
    pageSize: 45,
    cellSize: 32,
    canvasWidth: 288,
    canvasHeight: 160,
    silhouetteColor: '#3b2f2a',
    silhouetteAlpha: 0.5,
  });
  assert.equal(basementUi.getCodexCellIndexFromPoint(0, 0, 270, 150, 45), 0);
  assert.equal(basementUi.getCodexCellIndexFromPoint(269, 149, 270, 150, 45), 44);
  assert.equal(basementUi.getCodexCellIndexFromPoint(35, 35, 270, 150, 45), 10);
  assert.equal(basementUi.getCodexCellIndexFromPoint(269, 149, 270, 150, 10), -1);
  assert.equal(basementUi.getCodexCellIndexFromPoint(-1, 10, 270, 150, 45), -1);

  {
    const fakeAtlas = { complete: true, naturalWidth: 1024, naturalHeight: 736 };
    const offscreenOps = [];
    const mainDraws = [];
    const mainFillRects = [];
    const createMockOffscreen = (w, h) => ({
      width: w,
      height: h,
      complete: true,
      naturalWidth: w,
      naturalHeight: h,
      getContext: () => ({
        imageSmoothingEnabled: true,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        clearRect() {},
        drawImage(...args) {
          offscreenOps.push({ op: 'drawImage', gco: this.globalCompositeOperation, args });
        },
        fillRect(...args) {
          offscreenOps.push({ op: 'fillRect', gco: this.globalCompositeOperation, color: this.fillStyle, args });
        },
      }),
    });
    const codexCanvas = {
      width: 288,
      height: 160,
      getContext: () => ({
        imageSmoothingEnabled: true,
        globalAlpha: 1,
        fillStyle: '',
        _alphaStack: [],
        save() {
          this._alphaStack.push(this.globalAlpha);
        },
        restore() {
          this.globalAlpha = this._alphaStack.length > 0 ? this._alphaStack.pop() : 1;
        },
        clearRect() {},
        drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
          mainDraws.push({ img, sx, sy, sw, sh, dx, dy, dw, dh, alpha: this.globalAlpha });
        },
        fillRect(x, y, rw, rh) {
          mainFillRects.push({ x, y, rw, rh, color: this.fillStyle, alpha: this.globalAlpha });
        },
      }),
    };
    const samplePage = [
      { id: 1, quality: 3, atlas_x: 0, atlas_y: 0, width: 32, height: 32, collected: true },
      { id: 2, quality: 2, atlas_x: 32, atlas_y: 0, width: 32, height: 32, collected: false },
    ];
    const renderRes = basementUi.drawCodexGridPage(codexCanvas, {
      items: samplePage,
      images: { itemsAtlas: fakeAtlas },
      hoverIndex: 1,
      selectedIndex: 0,
      createOffscreenCanvas: createMockOffscreen,
    });
    assert.equal(renderRes.rendered, 2);
    assert.equal(renderRes.usedAtlas, true);
    assert.equal(renderRes.usedSilhouette, true);
    assert.equal(offscreenOps.some((o) => o.op === 'fillRect' && o.gco === 'source-in' && o.color === '#3b2f2a'), true);
    assert.equal(mainDraws.length, 2);
    assert.equal(mainDraws[0].img, fakeAtlas);
    assert.equal(mainDraws[0].alpha, 1);
    assert.notEqual(mainDraws[1].img, fakeAtlas, 'uncollected item must draw from offscreen silhouette atlas');
    assert.equal(mainDraws[1].alpha, 0.5);
    assert.equal(mainFillRects.length, 16, 'selected + hovered cell should draw 8 corner highlight rects each');
  }

  // 4. 1–6 点骰面地板精确点位与 Info 图标坐标 + 悬停效果说明核验
  assert.deepEqual(basementUi.DICE_FACE_EFFECT_HINTS, {
    1: '商店免费重随并打折',
    2: '+2 钥匙与 +10¢',
    3: '修复补货机+免费刷新商店',
    4: '随机获得 1 件未收集道具',
    5: '修复补货机+宝箱',
    6: '道具 + 修复并半价刷新',
  });
  for (let p = 1; p <= 6; p += 1) {
    assert.equal(basementUi.DICE_FLOOR_LAYOUT.faces[p].dots.length, p);
  }
  assert.deepEqual(basementUi.DICE_FLOOR_LAYOUT.faces[3].infos.length, 2);

  // 5. 零 assets/raw/ 安全降级：空贴图与破损贴图下全部 Canvas 渲染函数零抛错、关闭平滑并执行降级绘制
  function createMockCanvas(width, height) {
    const ops = { fillRect: 0, fillText: 0, drawImage: 0, smoothing: true, colors: [] };
    const ctx = {
      get imageSmoothingEnabled() {
        return ops.smoothing;
      },
      set imageSmoothingEnabled(v) {
        ops.smoothing = v;
      },
      fillStyle: '',
      globalAlpha: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      save() {},
      restore() {},
      clearRect() {},
      fillRect() {
        ops.fillRect += 1;
        ops.colors.push(this.fillStyle);
      },
      fillText() {
        ops.fillText += 1;
      },
      drawImage() {
        ops.drawImage += 1;
        throw new Error('must not call drawImage on missing/broken raw assets');
      },
    };
    return { width, height, getContext: () => ctx, ops };
  }

  const brokenImages = {
    itemsAtlas: { complete: true, naturalWidth: 0, naturalHeight: 0 },
    doorShop: null,
    doorTreasure: { complete: false, naturalWidth: 192, naturalHeight: 240 },
    doorDice: undefined,
    restockMachine: null,
    itemAltar: null,
    questionMark: null,
    diceRoomProps: null,
    hudPickups: null,
  };

  for (const roomType of ['shop', 'treasure', 'dice']) {
    const c = createMockCanvas(128, 96);
    assert.doesNotThrow(() => basementUi.drawLockedDoor(c, roomType, brokenImages));
    assert.equal(c.ops.smoothing, false);
    assert.ok(c.ops.fillRect > 0);
  }

  const itemCanvas = createMockCanvas(32, 32);
  assert.doesNotThrow(() =>
    basementUi.drawItemIcon(itemCanvas, { id: 416, name_zh: '深口袋', quality: 2, atlas_x: 896, atlas_y: 384 }, brokenImages)
  );
  assert.equal(itemCanvas.ops.smoothing, false);
  assert.ok(itemCanvas.ops.fillRect >= 2 && itemCanvas.ops.fillText === 1);

  const keyCanvas = createMockCanvas(32, 32);
  assert.doesNotThrow(() => basementUi.drawShopKeyIcon(keyCanvas, brokenImages));
  assert.equal(keyCanvas.ops.smoothing, false);
  assert.ok(keyCanvas.ops.fillRect > 0);

  const skCanvas = createMockCanvas(64, 64);
  assert.doesNotThrow(() => basementUi.drawShopkeeperStatue(skCanvas, 7, brokenImages));
  assert.equal(skCanvas.ops.smoothing, false);
  assert.ok(skCanvas.ops.fillRect > 0);

  for (const broken of [false, true]) {
    const rc = createMockCanvas(64, 64);
    assert.doesNotThrow(() => basementUi.drawRestockMachine(rc, broken, brokenImages));
    assert.equal(rc.ops.smoothing, false);
    assert.ok(rc.ops.fillRect > 0);
  }

  for (const progress of [0.1, 0.4, 0.7, 1.0]) {
    const ec = createMockCanvas(64, 64);
    assert.doesNotThrow(() => basementUi.drawRestockExplosionFrame(ec, progress, brokenImages));
    assert.equal(ec.ops.smoothing, false);
    assert.ok(ec.ops.fillRect > 0);
  }

  for (const kind of ['penny', 'nickel', 'dime']) {
    const cc = createMockCanvas(32, 16);
    assert.doesNotThrow(() => basementUi.drawShopDropCoin(cc, kind, brokenImages));
    assert.equal(cc.ops.smoothing, false);
    assert.ok(cc.ops.fillRect > 0);
  }

  for (const revealed of [false, true]) {
    const tc = createMockCanvas(128, 116);
    assert.doesNotThrow(() =>
      basementUi.drawTreasurePedestalScene(tc, {
        images: brokenImages,
        revealed,
        item: revealed ? { id: 3, name_zh: '弯勺魔术', quality: 3, atlas_x: 64, atlas_y: 0 } : null,
        bobLogicalPx: 1,
      })
    );
    assert.equal(tc.ops.smoothing, false);
    assert.equal(tc.ops.drawImage, 0);
    if (revealed) {
      assert.ok(tc.ops.fillRect >= 10 && tc.ops.fillText === 1);
    } else {
      assert.ok(tc.ops.fillRect >= 20, 'unrevealed zero-raw fallback must draw pixel gift box + pedestal');
      assert.ok(tc.ops.colors.includes('#c9241b'), 'gift box fallback must include red ribbon');
    }
  }

  // 图鉴零 assets/raw 安全降级：已收与未收均纯 Canvas 绘制像素圆角轮廓/品质点，零 drawImage、零抛错
  const codexFallbackCanvas = createMockCanvas(288, 160);
  const codexFallbackRes = basementUi.drawCodexGridPage(codexFallbackCanvas, {
    items: [
      { id: 1, quality: 3, atlas_x: 0, atlas_y: 0, collected: true },
      { id: 2, quality: 1, atlas_x: 32, atlas_y: 0, collected: false },
    ],
    images: brokenImages,
    hoverIndex: 1,
    selectedIndex: 0,
  });
  assert.equal(codexFallbackRes.rendered, 2);
  assert.equal(codexFallbackRes.usedAtlas, false);
  assert.equal(codexFallbackCanvas.ops.smoothing, false);
  assert.equal(codexFallbackCanvas.ops.drawImage, 0);
  assert.ok(codexFallbackCanvas.ops.fillRect >= 20);

  for (let p = 1; p <= 6; p += 1) {
    const dc = createMockCanvas(160, 160);
    assert.doesNotThrow(() => basementUi.drawDiceRoomFloor(dc, p, brokenImages));
    assert.equal(dc.ops.smoothing, false);
    assert.ok(dc.ops.fillRect > 5);
  }
});
