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

  // 1. 首次签到：原金币/经验/心情/连签奖励完整保留 + 额外 +3 钥匙
  const c1 = economyCore.performDailyCheckin(DEFAULT_ECONOMY, day1, SKILLS_FILE.economy);
  assert.equal(c1.ok, true);
  assert.equal(c1.rewardCoins, 10);
  assert.equal(c1.keysAdded, 3);
  assert.equal(c1.keys, 3);
  assert.equal(c1.economy.keys, 3);
  assert.equal(c1.economy.coins, 10);
  assert.equal(c1.economy.xp, 20);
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

test('M5.2-A2 721 真实道具目录加载、兼容特色池强制白名单与零 raw 安全降级', () => {
  // 1. 真实底库加载（assets/raw/items/items_catalog.json）
  const realCatalog = itemCatalogCore.loadItemCatalog(ROOT);
  assert.equal(realCatalog.source, 'file');
  assert.equal(realCatalog.totalCount, 721);
  assert.equal(itemCatalogCore.getAllItems(realCatalog).length, 721);

  const featuredIds = itemCatalogCore.getFeaturedCompatibleIds(realCatalog);
  const plannedCount = realCatalog.items.filter((it) => it.interactive_tier === 'planned_interactive').length;
  assert.equal(plannedCount, 62);
  // #416 深口袋本身为 collectible_only，强制并入兼容特色池后共 63 件
  assert.equal(featuredIds.length, 63);

  // 精确核验 4 件白名单特色道具 + #1 悲伤洋葱
  const parasite = itemCatalogCore.getItemById(realCatalog, 104);
  const brimstone = itemCatalogCore.getItemById(realCatalog, 118);
  const deepPockets = itemCatalogCore.getItemById(realCatalog, 416);
  const fruitCake = itemCatalogCore.getItemById(realCatalog, 418);
  assert.equal(parasite.name_zh, '寄生虫');
  assert.equal(parasite.name_en, 'The Parasite');
  assert.equal(parasite.quality, 3);
  assert.equal(parasite.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(104), true);

  assert.equal(brimstone.name_zh, '硫磺火');
  assert.equal(brimstone.name_en, 'Brimstone');
  assert.equal(brimstone.quality, 4);
  assert.equal(brimstone.interactive_tier, 'planned_interactive');
  assert.equal(featuredIds.includes(118), true);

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
  assert.equal(summary.totalItems, 721);
  assert.equal(summary.featuredCompatibleCount, 63);
  assert.equal(summary.whitelistItems.length, 4);

  // 2. 零 raw 安全降级（缺失目录 / 损坏 JSON 均零报错回退 >= 8 条兜底目录）
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-no-raw-'));
  try {
    const fallback1 = itemCatalogCore.loadItemCatalog(emptyDir);
    assert.equal(fallback1.source, 'fallback');
    assert.ok(fallback1.totalCount >= 8);
    for (const reqId of [1, 104, 118, 416, 418]) {
      assert.ok(itemCatalogCore.getItemById(fallback1, reqId), `fallback missing #${reqId}`);
    }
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

  // 3. 校验 6 格货架硬规则：格 0 属兼容池、格 0-4 互不重复、格 5 为 5¢ 钥匙
  assert.equal(base.shop_slots.length, 6);
  assert.equal(base.shop_slots[0].featured, true);
  assert.equal(catalog.featuredCompatibleSet.has(base.shop_slots[0].itemId), true);
  assert.equal(base.shop_slots[0].price, 15);
  const shelfIds = base.shop_slots.slice(0, 5).map((s) => s.itemId);
  assert.equal(new Set(shelfIds).size, 5, 'slots 0-4 must have 5 distinct item IDs');
  assert.equal(base.shop_slots[5].kind, 'key');
  assert.equal(base.shop_slots[5].price, 5);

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

  // 6. 补货机炸机概率曲线：第 1/2 次 0%（即使 rng=0 也不炸），第 3 次 15%，第 4 次 30%，第 5+ 次 50%
  assert.equal(basementCore.getRestockBreakChance(0), 0);
  assert.equal(basementCore.getRestockBreakChance(1), 0);
  assert.equal(basementCore.getRestockBreakChance(2), 0.15);
  assert.equal(basementCore.getRestockBreakChance(3), 0.3);
  assert.equal(basementCore.getRestockBreakChance(4), 0.5);
  assert.equal(basementCore.getRestockBreakChance(10), 0.5);

  eco = economyCore.addCoins(buy416.economy, 100).economy;
  base = buy416.basement;

  // 第 1 次与第 2 次补货：rng 恒返回 0（极端低值）仍 0% 炸机，且右下角钥匙补齐
  const r1 = basementCore.restockShop(eco, base, catalog, { now: day1, rng: () => 0 });
  assert.equal(r1.ok, true);
  assert.equal(r1.exploded, false);
  assert.equal(r1.basement.shop_restock_count, 1);
  assert.equal(r1.basement.shop_restock_broken, false);
  assert.equal(r1.basement.shop_slots[5].sold, false);

  const r2 = basementCore.restockShop(r1.economy, r1.basement, catalog, { now: day1, rng: () => 0 });
  assert.equal(r2.ok, true);
  assert.equal(r2.exploded, false);
  assert.equal(r2.basement.shop_restock_count, 2);

  // 第 3 次补货：rng=0.05 (< 0.15) 必然炸机，炸机后继续补货被拦截
  const r3 = basementCore.restockShop(r2.economy, r2.basement, catalog, {
    now: day1,
    rng: makeDeterministicRng([0.5, 0.5, 0.5, 0.5, 0.5, 0.05]),
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.exploded, true);
  assert.equal(r3.basement.shop_restock_broken, true);
  assert.equal(basementCore.restockShop(r3.economy, r3.basement, catalog, { now: day1 }).reason, 'restock_broken');

  // 7. 跨自然日：自动重锁商店、清空旧货架、自动修复炸毁的补货机并归零补货计数
  const nextDayView = basementCore.buildBasementView(r3.basement, catalog, { now: day2 });
  assert.equal(nextDayView.shop.unlockedToday, false);
  assert.equal(nextDayView.shop.restockBroken, false);
  assert.equal(nextDayView.shop.restockCount, 0);
  assert.equal(nextDayView.shop.slots.length, 0);
  assert.equal(basementCore.buyShopSlot(r3.economy, r3.basement, catalog, 0, { now: day2 }).reason, 'shop_locked');

  // 8. 兼容池全部收集后，格 0 安全回落至 721 未收集池
  const allFeaturedCollected = catalog.featuredCompatibleIds.slice();
  const fallbackSlots = basementCore.generateShopSlots(catalog, allFeaturedCollected, { rng: () => 0.1 });
  assert.equal(fallbackSlots.length, 6);
  assert.equal(allFeaturedCollected.includes(fallbackSlots[0].itemId), false, 'slot 0 should fall back to uncollected 721 pool');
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

  // 第 2 步：点击问号翻开领取
  const claimRes = basementCore.revealAndClaimTreasure(openRes.economy, openRes.basement, catalog, { now: day1 });
  assert.equal(claimRes.ok, true);
  assert.equal(claimRes.itemId, secretId);
  assert.ok(claimRes.item && claimRes.item.id === secretId);
  assert.equal(claimRes.basement.treasure_room.revealed, true);
  assert.equal(claimRes.basement.treasure_room.claimed, true);
  assert.equal(claimRes.basement.collected_item_ids.includes(secretId), true);
  assert.equal(
    basementCore.revealAndClaimTreasure(claimRes.economy, claimRes.basement, catalog, { now: day1 }).reason,
    'treasure_already_claimed'
  );

  // 关闭宝箱房恢复锁门态
  const closeRes = basementCore.closeTreasureRoom(claimRes.basement);
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.closed, true);
  assert.equal(closeRes.basement.treasure_room, null);

  // 免费开启资格（free_treasure_open = true）：0 钥匙开启并清零标记
  const freeBase = Object.assign({}, closeRes.basement, { free_treasure_open: true });
  const freeOpen = basementCore.openTreasureRoom(
    economyCore.sanitizeEconomyState({ keys: 0 }),
    freeBase,
    catalog,
    { now: day1, rng: () => 0.4 }
  );
  assert.equal(freeOpen.ok, true);
  assert.equal(freeOpen.keysSpent, 0);
  assert.equal(freeOpen.freeOpenUsed, true);
  assert.equal(freeOpen.basement.free_treasure_open, false);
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

test('M5.2-A6 721 收集册筛选统计、老存档无缝迁移（零丢失 + #416 联动）与主进程/Preload IPC 契约校验', () => {
  const catalog = itemCatalogCore.loadItemCatalog(ROOT);
  const baseWithItems = basementCore.sanitizeBasementState({
    collected_item_ids: [418, 104, 118, 104, 416],
  });
  assert.deepEqual(baseWithItems.collected_item_ids, [104, 118, 416, 418]);

  const allQ = basementCore.queryCollection(catalog, baseWithItems, { status: 'all' });
  assert.equal(allQ.stats.total, 721);
  assert.equal(allQ.stats.collected, 4);
  assert.equal(allQ.stats.uncollected, 717);
  assert.equal(allQ.stats.featuredTotal, 63);
  assert.equal(allQ.stats.featuredCollected, 4);

  const collectedOnly = basementCore.queryCollection(catalog, baseWithItems, { status: 'collected' });
  assert.deepEqual(collectedOnly.items.map((i) => i.id), [104, 118, 416, 418]);

  const q4Collected = basementCore.queryCollection(catalog, baseWithItems, { status: 'collected', quality: 4 });
  assert.deepEqual(q4Collected.items.map((i) => i.id), [118]);

  const uncollectedQ4 = basementCore.queryCollection(catalog, baseWithItems, { status: 'uncollected', quality: 4 });
  assert.equal(uncollectedQ4.items.length, allQ.stats.byQuality[4].total - 1);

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
