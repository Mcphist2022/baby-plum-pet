'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const v102Drops = require('../src/core/v102_drops.js');
const cardEffects = require('../src/core/card_effects.js');
const pocketCatalogCore = require('../src/core/pocket_catalog.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const storageMod = require('../src/core/storage.js');
const { CardPool, pickRandomTarotCard } = require('../src/engine/card_pool.js');
const { Renderer, resolveCardBannerNewBadgeText, computeCardBannerLayout } = require('../src/engine/renderer.js');
const { EventBus } = require('../src/core/event_bus.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const basementUi = require('../src/panel/basement_ui.js');
const mainExports = require('../main.js');

const SKILLS_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));

function makeTestPocketCatalog() {
  const tarot_cards = [];
  for (let i = 1; i <= 22; i += 1) {
    tarot_cards.push({
      id: i,
      order: i,
      reversed: false,
      hud_anim: `${String(i - 1).padStart(2, '0')}_Card`,
      crop: { x: (i % 8) * 16, y: Math.floor(i / 8) * 24, w: 16, h: 24 },
      name_en: `Upright ${i}`,
      name_zh: `正位塔罗#${i}`,
      description_en: `Desc ${i}`,
      description_zh: `正位官中描述#${i}`,
    });
  }
  const reverse_tarot_cards = [];
  for (let i = 0; i < 22; i += 1) {
    const id = 56 + i;
    reverse_tarot_cards.push({
      id,
      order: i + 1,
      reversed: true,
      hud_anim: `${String(i).padStart(2, '0')}_Card`,
      crop: { x: (i % 8) * 16, y: Math.floor(i / 8) * 24, w: 16, h: 24 },
      name_en: `Reverse ${id}`,
      name_zh: `逆位塔罗#${i + 1}`,
      description_en: `Rev Desc ${id}`,
      description_zh: `逆位官中描述#${i + 1}`,
    });
  }
  const pill_colors = [];
  for (let c = 1; c <= 13; c += 1) {
    pill_colors.push({
      color_id: c,
      key: c === 1 ? 'blue-blue' : `color_${c}`,
      name_zh: c === 1 ? '蓝-蓝' : `配色#${c}`,
      pickup_crop: { x: ((c - 1) % 4) * 32, y: Math.floor((c - 1) / 4) * 32, w: 32, h: 32 },
      hud_crop: { x: ((c - 1) % 4) * 16, y: Math.floor((c - 1) / 4) * 16, w: 16, h: 16 },
    });
  }
  const pill_effects = [];
  for (let e = 0; e < 50; e += 1) {
    pill_effects.push({
      id: e,
      order: e + 1,
      name_en: `Pill Effect ${e}`,
      name_zh: `官中药丸效果#${e}`,
      description_en: '',
      description_zh: '',
      effect_class: '1+',
      polarity: 'positive',
    });
  }
  return pocketCatalogCore.buildPocketCatalogFromData({
    meta: { version: 1 },
    ace_of_spades_crop: { x: 96, y: 24, w: 16, h: 24 },
    tarot_cards,
    reverse_tarot_cards,
    pill_colors,
    pill_effects,
  });
}

function makeMockCanvas(w, h) {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    filter: 'none',
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate(rad) {
      ops.push({ type: 'rotate', rad });
    },
    scale() {},
    fillRect(x, y, rw, rh) {
      ops.push({ type: 'fillRect', x, y, rw, rh });
    },
    drawImage(_img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({ type: 'drawImage', sx, sy, sw, sh, dx, dy, dw, dh });
    },
  };
  return {
    ops,
    canvas: {
      width: w,
      height: h,
      getContext() {
        return ctx;
      },
    },
  };
}

test('Batch3-1: 全局单掉落互斥轮盘（拖拽零掉落、招式/待机互斥不顺延、命中必抑普通币、喂食 100% 进 50:50 卡牌/药丸池）', () => {
  const fullAssets = { golden_penny: true, lucky_penny: true, card: true, pill: true, mega_troll_bomb: true };

  // 1. 拖拽与系统/衍生动作绝不触发掉落
  const zeroRngEngine = new v102Drops.V102DropEngine({ random: () => 0.0001 });
  const dragRes = zeroRngEngine.rollSingleDrop('dragging', { availableAssets: fullAssets });
  assert.equal(dragRes.drop, null);
  assert.equal(dragRes.blockedReason, 'excluded_action');

  for (const flag of [{ isBombKnockback: true }, { fromCard: true }, { isReminder: true }]) {
    const res = zeroRngEngine.rollSingleDrop('slam', Object.assign({ availableAssets: fullAssets }, flag));
    assert.equal(res.drop, null);
    assert.equal(res.blockedReason, 'excluded_action');
    assert.equal(res.suppressNormalCoin, true);
  }

  // 2. 三大招式（dailyLuck = 0）互斥区间边界核验（Batch 6B 调优）：
  //    [0, 0.03) golden_penny | [0.03, 0.08) lucky_penny | [0.08, 0.18) card | [0.18, 0.28) pill | [0.28, 0.38) bomb | [0.38, 0.48) chest_normal | [0.48, 0.58) chest_golden | [0.58, 1) none
  const probe = (r, action = 'slam', extra = {}) =>
    new v102Drops.V102DropEngine({ random: () => r }).rollSingleDrop(
      action,
      Object.assign({ dailyLuck: 0, availableAssets: fullAssets }, extra)
    );

  const rGold = probe(0.01);
  assert.equal(rGold.drop, 'golden_penny');
  assert.equal(rGold.suppressNormalCoin, true);

  const rLucky = probe(0.05);
  assert.equal(rLucky.drop, 'lucky_penny');
  assert.equal(rLucky.suppressNormalCoin, true);

  const rCard = probe(0.12);
  assert.equal(rCard.drop, 'card');
  assert.equal(rCard.suppressNormalCoin, true);

  // Batch 6B 药丸区间为 [0.18, 0.28)
  const rPill = probe(0.22);
  assert.equal(rPill.drop, 'pill');
  assert.equal(rPill.rolledKind, 'pill');
  assert.equal(rPill.blockedReason, null);
  assert.equal(rPill.suppressNormalCoin, true);

  const rBomb = probe(0.32);
  assert.equal(rBomb.drop, 'mega_troll_bomb');
  assert.equal(rBomb.suppressNormalCoin, true);

  const rMiss = probe(0.65);
  assert.equal(rMiss.drop, null);
  assert.equal(rMiss.rolledKind, null);
  assert.equal(rMiss.suppressNormalCoin, false);

  // 3. 拦截不顺延：上限/缺素材/全屏守卫拦截时直接空转，不顺延给后续区间
  const rGoldCap = probe(0.01, 'spin', { activeCounts: { golden_penny: 1 } });
  assert.equal(rGoldCap.drop, null);
  assert.equal(rGoldCap.rolledKind, 'golden_penny');
  assert.equal(rGoldCap.blockedReason, 'cap_reached');

  const rCardMissing = probe(0.12, 'bounce', {
    availableAssets: Object.assign({}, fullAssets, { card: false }),
  });
  assert.equal(rCardMissing.drop, null);
  assert.equal(rCardMissing.rolledKind, 'card');
  assert.equal(rCardMissing.blockedReason, 'missing_assets');

  const rBombGuard = probe(0.32, 'slam', { bombAllowed: false });
  assert.equal(rBombGuard.drop, null);
  assert.equal(rBombGuard.rolledKind, 'mega_troll_bomb');
  assert.equal(rBombGuard.blockedReason, 'guard_blocked');

  // 4. 6 种待机自主动作（idle_action）：v1.0.3 升级为 6 项 100% 稀有池（无轮空、绝对不含红笑脸炸弹）
  const idleIntervals = v102Drops.buildActionWheelIntervals('idle_action', 0);
  assert.equal(idleIntervals.some((iv) => iv.kind === 'mega_troll_bomb'), false);
  assert.equal(probe(0.55, 'idle_action').drop, 'chest_normal');
  assert.equal(probe(0.12, 'idle_action').drop, 'card');

  // 5. 喂食开心（happy）：无兜底区间，严格保持原 50% 卡牌 / 50% 药丸不变
  const happyCard = probe(0.499, 'happy', { dailyLuck: 10 });
  assert.equal(happyCard.drop, 'card');
  assert.equal(happyCard.suppressNormalCoin, true);

  const happyPill = probe(0.501, 'happy', { dailyLuck: 10 });
  assert.equal(happyPill.drop, 'pill');
  assert.equal(happyPill.rolledKind, 'pill');
  assert.equal(happyPill.blockedReason, null);
  assert.equal(happyPill.suppressNormalCoin, true);
});

test('Batch3-2: 正位未集齐 22 张前自然掉落永不出逆位；集齐解锁与 CardPool 同屏上限/淡出/拾取全链路', () => {
  const catalog = makeTestPocketCatalog();
  const partial21 = Array.from({ length: 21 }, (_, i) => i + 1);
  const full22 = Array.from({ length: 22 }, (_, i) => i + 1);

  // 未集齐 22 张正位前，无论随机数如何，自然掉落永不出逆位
  for (let i = 0; i < 40; i += 1) {
    const picked = pickRandomTarotCard(catalog, partial21, () => i / 40);
    assert.ok(picked && picked.reversed === false && picked.id >= 1 && picked.id <= 22);
  }

  // 仅 dev trigger (forceReversed: true) 可绕过前置锁
  const devReverse = pickRandomTarotCard(catalog, [], () => 0.2, { forceReversed: true });
  assert.ok(devReverse && devReverse.reversed === true && devReverse.id >= 56 && devReverse.id <= 77);

  // 集齐第 22 张触发解锁标记
  const unlockRes = pocketCatalogCore.recordTarotCollection({ collected_tarot_ids: partial21 }, 22, false);
  assert.equal(unlockRes.isNew, true);
  assert.equal(unlockRes.reverseUnlocked, true);
  assert.equal(unlockRes.justUnlockedReverse, true);
  assert.equal(unlockRes.codex.collected_tarot_ids.length, 22);

  // 集齐后自然掉落按 50% 正位 / 50% 逆位抽取
  const natUpright = pickRandomTarotCard(catalog, full22, () => 0.25);
  assert.equal(natUpright.reversed, false);
  const natReverse = pickRandomTarotCard(catalog, full22, () => 0.75);
  assert.equal(natReverse.reversed, true);

  // CardPool 同屏上限 <= 3、落地音效、点击拾取与 25s 末 3s 闪烁淡出
  const bus = new EventBus();
  const played = [];
  const collectedEvents = [];
  bus.on('audio:play', (p) => played.push(p));
  bus.on('card:collect', (p) => collectedEvents.push(p));

  const pool = new CardPool({ eventBus: bus, random: () => 0.5 });
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };

  for (let k = 0; k < 3; k += 1) {
    const s = pool.spawnCard({
      card: catalog.tarot_cards[k],
      originX: 400 + k * 80,
      originY: 300,
      targetX: 420 + k * 80,
      targetY: 320,
      workArea,
      viewport,
      assetsAvailable: true,
    });
    assert.ok(s, `spawn card #${k + 1}`);
  }
  assert.equal(pool.getActiveCardCount(), 3);
  // 第 4 张被硬上限拦截
  assert.equal(
    pool.spawnCard({
      card: catalog.tarot_cards[3],
      originX: 500,
      originY: 300,
      workArea,
      viewport,
      assetsAvailable: true,
    }),
    null
  );

  // 推进 1.2s（36 ticks）：触发 DropSound (paper_in) 并进入 idle
  for (let step = 0; step < 30; step += 1) {
    pool.update(40, step * 40);
  }
  assert.ok(played.some((p) => p.name === 'paper_in'), 'card drop should play paper_in');
  const firstSlot = pool.getCardSlots()[0];
  assert.equal(firstSlot.phase, 'idle');

  // 点击拾取第 1 张卡牌
  const picked = pool.collectCardAt(firstSlot.x, firstSlot.y, 2000);
  assert.ok(picked && picked.cardId === 1);
  assert.equal(collectedEvents.length, 1);
  assert.equal(pool.getActiveCardCount(), 2);

  // 推进剩余卡牌至末 3s（23s）触发闪烁，再推进超过 25s 彻底自动销毁
  for (let step = 0; step < 575; step += 1) {
    pool.update(40, 2000 + step * 40);
  }
  const secondSlot = pool.getCardSlots()[1];
  assert.equal(secondSlot.active, true);
  assert.ok(secondSlot.alpha < 1, 'card should start fading in last 3s');

  for (let step = 0; step < 80; step += 1) {
    pool.update(40, 30000 + step * 40);
  }
  assert.equal(pool.getActiveCardCount(), 0);
});

test('Batch3-3: 44 张正/逆位塔罗牌全覆盖、临时缩放/光环 100% 复原、卡牌衍生动作防套娃', () => {
  // 1. 全部 44 张卡 ID（1..22 正位 + 56..77 逆位）零遗漏
  assert.equal(cardEffects.ALL_TAROT_CARD_IDS.length, 44);
  for (const id of cardEffects.ALL_TAROT_CARD_IDS) {
    const eff = cardEffects.getCardEffect(id);
    assert.ok(eff, `missing effect for card #${id}`);
    assert.equal(eff.id, id);
    assert.equal(eff.reversed, id >= 56);
    assert.ok(eff.flipSfx === 'card_flip_light' || eff.flipSfx === 'card_flip_dark');
    assert.ok(typeof eff.feedbackText === 'string' && eff.feedbackText.length > 0);
    if (eff.action && (eff.action.type === 'card_skill' || eff.action.type === 'chariot_dash')) {
      assert.equal(eff.action.fromCard, true, `card #${id} skill action must carry fromCard: true`);
    }
  }

  // 2. 临时特效控制器：叠加覆盖刷新 + 到期 100% 复原
  const ctrl = new cardEffects.PetTempEffectController();
  ctrl.applyTempScale(1.35, 10000);
  ctrl.applyTempAura('dark_eclipse', 8000);
  assert.equal(ctrl.getState().scaleMultiplier, 1.35);
  assert.equal(ctrl.getState().aura, 'dark_eclipse');

  ctrl.update(8000);
  assert.equal(ctrl.getState().aura, null);
  assert.equal(ctrl.getState().scaleMultiplier, 1.35);

  ctrl.update(2000);
  assert.equal(ctrl.getState().scaleMultiplier, 1);
  assert.equal(ctrl.getState().aura, null);

  // 3. StateMachine 卡牌衍生技能携带 fromCard: true 且抑制普通掉币；微表情不触发 idle_action
  const bus = new EventBus();
  const stateChanges = [];
  const idleActions = [];
  let spawnedNormalCoins = 0;
  bus.on('pet:state_change', (e) => stateChanges.push(e));
  bus.on('pet:idle_action', (e) => idleActions.push(e));

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_CONFIG,
    onSpawnCoin: () => {
      spawnedNormalCoins += 1;
    },
  });
  assert.equal(sm.triggerCardExpression('happy_giggle', 2000), true);
  assert.equal(idleActions.length, 0);

  assert.equal(sm.triggerCardSkill('slam', null, 1000), true);
  const slamEvt = stateChanges.find((e) => e.to === 'slam');
  assert.ok(slamEvt && slamEvt.fromCard === true);
  for (let i = 0; i < 60; i += 1) {
    sm.update(33, 1000 + i * 33);
  }
  assert.equal(spawnedNormalCoins, 0, 'card-triggered skill must NOT spawn normal coins');
});

test('Batch3-4: pocket_codex 三处同步白名单化、主进程原子收集结算与落盘持久化', () => {
  const defaultJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.default.json'), 'utf8'));
  assert.deepEqual(defaultJson.pocket_codex, storageMod.DEFAULT_POCKET_CODEX);
  assert.deepEqual(storageMod.DEFAULT_CONFIG.pocket_codex, storageMod.DEFAULT_POCKET_CODEX);

  // 非法/越界 ID 自动过滤并去重升序
  const sanitized = mainExports.sanitizeBusinessConfig({
    pocket_codex: {
      collected_tarot_ids: [22, 1, 1, 0, 23, 56, 'bad'],
      collected_reverse_tarot_ids: [77, 56, 55, 78, 1],
      collected_pill_color_ids: [15, 1, 0, 16],
      collected_pill_effect_ids: [49, 0, -1, 50],
    },
  });
  assert.deepEqual(sanitized.pocket_codex, {
    collected_tarot_ids: [1, 22],
    collected_reverse_tarot_ids: [56, 77],
    collected_pill_color_ids: [1, 15],
    collected_pill_effect_ids: [0, 49],
  });

  // 主进程原子结算 dryRun：满币状态下拾取塔罗牌仍可点亮图鉴，不抛错不溢出
  const dryRes = mainExports.handleCollectPocketCardInMain(
    { cardId: 5, reversed: false, reward: { coins: 3, keys: 1 } },
    {
      dryRun: true,
      nowMs: 1700000000000,
      config: Object.assign({}, storageMod.DEFAULT_CONFIG, {
        economy: Object.assign({}, storageMod.DEFAULT_ECONOMY, { coins: 99, keys: 99 }),
      }),
    }
  );
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.isNew, true);
  assert.deepEqual(dryRes.pocket_codex.collected_tarot_ids, [5]);
  assert.equal(dryRes.economy.coins, 99);

  // 文件适配器持久往返
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b3-storage-'));
  try {
    const adapter = storageMod.createFileAdapter(fs, path, tmpDir);
    const store = new storageMod.Storage({ adapter });
    store.update({
      pocket_codex: {
        collected_tarot_ids: [1, 7],
        collected_reverse_tarot_ids: [56],
        collected_pill_color_ids: [1],
        collected_pill_effect_ids: [0, 12],
      },
    });
    const reloaded = new storageMod.Storage({ adapter }).load();
    assert.deepEqual(reloaded.pocket_codex, {
      collected_tarot_ids: [1, 7],
      collected_reverse_tarot_ids: [56],
      collected_pill_color_ids: [1],
      collected_pill_effect_ids: [0, 12],
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch3-5: 死亡证明 / 黑桃 A（含旧 JSON 兜底）/ 全蓝药丸查表、确定性药丸配色与 68 核心降级零抛错', () => {
  // 1. 死亡证明查表（按 ID & 名称）
  const fallbackItemCat = itemCatalogCore.createFallbackCatalog();
  const dcMeta = itemCatalogCore.getDeathCertificateSpriteMeta(fallbackItemCat);
  assert.equal(dcMeta.id, itemCatalogCore.DEATH_CERTIFICATE_ITEM_ID);
  assert.ok(Number.isFinite(dcMeta.atlas_x) && Number.isFinite(dcMeta.atlas_y));
  assert.ok(dcMeta.width > 0 && dcMeta.height > 0);
  const builtWithDc = itemCatalogCore.buildCatalogFromData({
    schema_version: 2,
    items: [
      {
        id: 628,
        name_en: 'Death Certificate',
        name_zh: '死亡证明',
        atlas_x: 320,
        atlas_y: 640,
        width: 32,
        height: 32,
      },
    ],
  });
  const dcFromBuilt = itemCatalogCore.getDeathCertificateSpriteMeta(builtWithDc);
  assert.equal(dcFromBuilt.id, 628);
  assert.equal(dcFromBuilt.atlas_x, 320);
  assert.equal(dcFromBuilt.atlas_y, 640);

  // 2. 黑桃 A 支持旧 pocket_catalog.json（缺 ace_of_spades_crop 字段）时从 ui_cardfronts.anm2 兜底解析
  const legacyCatalog = pocketCatalogCore.buildPocketCatalogFromData(
    {
      tarot_cards: [{ id: 1, name_en: 'The Fool', name_zh: '0-愚者', crop: { x: 0, y: 0, w: 16, h: 24 } }],
    },
    {
      uiCardfrontsAnm2:
        '<AnimatedActor><Animations><Animation Name="36_AceOfSpades"><LayerAnimations><LayerAnimation><Frame XCrop="96" YCrop="24" Width="16" Height="24" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>',
    }
  );
  assert.deepEqual(legacyCatalog.ace_of_spades_crop, { x: 96, y: 24, w: 16, h: 24 });

  // 3. 药丸效果确定性配色严格限定 0..12（13 种普通胶囊，绝不混入金/大药丸）
  for (let id = 0; id < 50; id += 1) {
    const idx1 = pocketCatalogCore.getDeterministicPillColorIndexForEffect(id, 13);
    const idx2 = pocketCatalogCore.getDeterministicPillColorIndexForEffect(id, 13);
    assert.equal(idx1, idx2);
    assert.ok(idx1 >= 0 && idx1 <= 12);
  }

  // 4. 68 核心态零素材降级绘制（三入口图标、卡牌 22 格、药丸外形 15 格含 #14/#15、药丸效果 50 格）零抛错
  const cat = makeTestPocketCatalog();
  for (const kind of ['items', 'cards', 'pills']) {
    const { canvas } = makeMockCanvas(40, 36);
    const r = basementUi.drawCodexHubEntryIcon(canvas, kind, {
      images: {},
      disabled: kind !== 'items',
    });
    assert.equal(r.ok, true);
  }
  const tarotCanvas = makeMockCanvas(288, 168);
  const tarotDraw = basementUi.drawTarotCodexGridPage(tarotCanvas.canvas, {
    cards: cat.tarot_cards,
    collectedIds: [1, 2],
    reversed: false,
    images: {},
  });
  assert.equal(tarotDraw.rendered, 22);

  const pillAppCanvas = makeMockCanvas(288, 150);
  const pillAppSlots = basementUi.buildPillAppearanceSlots(cat.pill_colors);
  assert.equal(pillAppSlots.length, 15);
  assert.equal(pillAppSlots[13].color_id, 14);
  assert.equal(pillAppSlots[14].color_id, 15);
  const pillAppDraw = basementUi.drawPillAppearanceGrid(pillAppCanvas.canvas, {
    slots: pillAppSlots,
    collectedColorIds: [1],
    images: {},
  });
  assert.equal(pillAppDraw.rendered, 15);

  const pillEffCanvas = makeMockCanvas(288, 160);
  const page1 = basementUi.paginateCodexItems(cat.pill_effects, 1);
  const page2 = basementUi.paginateCodexItems(cat.pill_effects, 2);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.items.length, 45);
  assert.equal(page2.items.length, 5);
  const pillEffDraw = basementUi.drawPillEffectsGridPage(pillEffCanvas.canvas, {
    effects: page1.items,
    pillColors: cat.pill_colors,
    collectedEffectIds: [0],
    images: {},
  });
  assert.equal(pillEffDraw.rendered, 45);

  // 5. 面板静态结构契约核验：6 导航顺序固定、地下室移除图鉴入口、独立图鉴三入口齐全
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  assert.equal(panelHtml.includes('id="btn-open-codex"'), false, 'basement entry must NOT contain codex button');
  assert.equal(panelHtml.includes('id="tab-codex"'), true);
  assert.equal(panelHtml.includes('id="btn-codex-entry-items"'), true);
  assert.equal(panelHtml.includes('id="btn-codex-entry-cards"'), true);
  assert.equal(panelHtml.includes('id="btn-codex-entry-pills"'), true);
  assert.equal(panelHtml.includes('id="codex-stage-cards"'), true);
  assert.equal(panelHtml.includes('id="codex-stage-pills"'), true);
});

test('Batch3.1: 桌面卡牌翻牌羊皮纸横幅精简为单行（仅卡面+官中名+首次纯红新！）与字库回退', () => {
  // 1. CardPool.showBanner 仅保留单行核心字段，严禁残留 descriptionZh / feedbackText
  const pool = new CardPool({ random: () => 0.5 });
  pool.showBanner({
    cardId: 71,
    reversed: true,
    nameZh: 'XV-恶魔？',
    descriptionZh: '不应出现在桌面横幅',
    feedbackText: '强暗红闪电演出 6s',
    crop: { x: 0, y: 0, w: 16, h: 24 },
    isNew: true,
  });
  const banner = pool.getBannerState();
  assert.ok(banner && banner.active === true);
  assert.equal(banner.nameZh, 'XV-恶魔？');
  assert.equal(banner.isNew, true);
  assert.equal('descriptionZh' in banner, false, 'desktop banner must not carry descriptionZh');
  assert.equal('feedbackText' in banner, false, 'desktop banner must not carry feedbackText');

  // 2. 字库校验：「新」+ 全角「！」存在返回「新！」；缺全角「！」优雅回退半角「新!」
  const fullBmFont = {
    hasGlyph: (ch) => ch === '新' || ch === '！',
    measureText: (str) => ({ width: str.length * 10, height: 14, lineHeight: 14 }),
  };
  const noFullBangBmFont = {
    hasGlyph: (ch) => ch === '新',
    measureText: (str) => ({ width: str.length * 10, height: 14, lineHeight: 14 }),
  };
  assert.equal(resolveCardBannerNewBadgeText(fullBmFont), '新！');
  assert.equal(resolveCardBannerNewBadgeText(noFullBangBmFont), '新!');

  // 3. 单行紧凑自适应布局与绘制验证：首次新卡独立纯红 #FF0000 绘制「新！」、重复卡不绘制、无 [新] 与描述行
  const layoutNew = computeCardBannerLayout({ cardId: 1, nameZh: '0-愚者', isNew: true }, fullBmFont, true);
  const layoutDup = computeCardBannerLayout({ cardId: 1, nameZh: '0-愚者', isNew: false }, fullBmFont, true);
  assert.equal(layoutNew.boxH, 52);
  assert.equal(layoutNew.badgeColor, '#FF0000');
  assert.equal(layoutNew.badgeStr, '新！');
  assert.equal(layoutDup.badgeStr, '');
  assert.ok(layoutNew.boxW > layoutDup.boxW, 'new card banner width should expand cleanly for 新！ badge');

  function renderBannerAndCaptureTexts(isNew, reversed, bmFontImpl) {
    const drawnTexts = [];
    let rotated = false;
    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      filter: 'none',
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate(r) {
        if (Math.abs(r - Math.PI) < 1e-6) rotated = true;
      },
      scale() {},
      beginPath() {},
      arc() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
    };
    const canvas = { width: 800, height: 600, style: {}, getContext: () => ctx };
    const renderer = new Renderer(canvas);
    const bmfontMock = {
      hasGlyph: bmFontImpl.hasGlyph,
      measureText: bmFontImpl.measureText,
      drawText(_c, text, tx, ty, opts) {
        drawnTexts.push({ text, tx, ty, color: opts && opts.color });
      },
    };
    const fakeImg = { complete: true, naturalWidth: 256, naturalHeight: 256 };
    renderer.render(
      {
        viewport: { width: 800, height: 600 },
        workArea: { x: 0, y: 0, width: 800, height: 600 },
        pet: { x: 400, y: 300, scale: 2, visible: false },
        cardBanner: {
          active: true,
          cardId: reversed ? 71 : 1,
          reversed,
          nameZh: reversed ? 'XV-恶魔？' : '0-愚者',
          crop: { x: 0, y: 0, w: 16, h: 24 },
          isNew,
          alpha: 1,
        },
        assets: {
          bmfont: bmfontMock,
          cardImages: { uiCardfronts: fakeImg },
        },
      },
      { isVisible: () => false, render() {} }
    );
    return { drawnTexts, rotated };
  }

  // 新卡（逆位）：2 段绘制（卡名 + 纯红「新！」），无方括号，逆位 180° 旋转
  const revNew = renderBannerAndCaptureTexts(true, true, fullBmFont);
  assert.equal(revNew.rotated, true);
  assert.equal(revNew.drawnTexts.length, 2);
  assert.equal(revNew.drawnTexts[0].text, 'XV-恶魔？');
  assert.equal(revNew.drawnTexts[1].text, '新！');
  assert.equal(revNew.drawnTexts[1].color, '#FF0000');
  assert.ok(revNew.drawnTexts[1].tx > revNew.drawnTexts[0].tx, '新！ must sit to the right of card name');
  assert.equal(revNew.drawnTexts[0].ty, revNew.drawnTexts[1].ty, '新！ must vertically align with card name');
  assert.equal(revNew.drawnTexts.some((t) => t.text.includes('[新]')), false);

  // 重复卡（正位）：仅 1 段绘制（卡名），绝不绘制「新！」
  const upDup = renderBannerAndCaptureTexts(false, false, fullBmFont);
  assert.equal(upDup.rotated, false);
  assert.equal(upDup.drawnTexts.length, 1);
  assert.equal(upDup.drawnTexts[0].text, '0-愚者');
});

test('Batch3.2: 正位「XIII-死神」(#14) 触发原版 Death 哭脸亡语演出与复活、fromCard:true 零二次掉落及非法态安全跳过', () => {
  // 1. 卡牌效果表映射核验
  const deathCard = cardEffects.getCardEffect(14);
  assert.ok(deathCard && deathCard.key === 'death' && deathCard.reversed === false);
  assert.deepEqual(deathCard.action, { type: 'card_death', fromCard: true });

  // 2. 驱动完整 Death 52 帧 -> 隐藏 3s -> Descend 37 帧复活回 idle，确认音效/泪弹/烟雾触发且零硬币/二次掉落
  const bus = new EventBus();
  const stateChanges = [];
  const audioPlayed = [];
  const hideEvents = [];
  const reviveEvents = [];
  let spawnedBullets = 0;
  let spawnedSplashes = 0;
  let spawnedSmokes = 0;
  let spawnedCoins = 0;
  bus.on('pet:state_change', (e) => stateChanges.push(e));
  bus.on('audio:play', (e) => audioPlayed.push(e));
  bus.on('pet:hide', (e) => hideEvents.push(e));
  bus.on('pet:revive', (e) => reviveEvents.push(e));

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_CONFIG,
    onSpawnBullet: () => {
      spawnedBullets += 1;
    },
    onSpawnStain: () => {
      spawnedSplashes += 1;
    },
    onSpawnSmoke: () => {
      spawnedSmokes += 1;
    },
    onSpawnCoin: () => {
      spawnedCoins += 1;
    },
  });

  // 触发前确认：拖拽态安全跳过
  bus.emit('pet:drag_start', { x: 200, y: 200, timestamp: 100 });
  assert.equal(sm.getState(), 'dragging');
  assert.equal(sm.triggerCardDeath(150), false, 'dragging state must safely skip card death');
  bus.emit('pet:drag_end', { x: 200, y: 200, timestamp: 200 });
  assert.equal(sm.getState(), 'idle');

  // 正常 idle 态触发 XIII-死神 亡语演出
  assert.equal(sm.triggerCardDeath(1000), true);
  assert.equal(sm.getState(), 'hidden');
  assert.equal(sm.getAnimationState().name, 'Death');
  const enterHidden = stateChanges.find((e) => e.to === 'hidden');
  assert.ok(enterHidden && enterHidden.fromCard === true, 'card death must carry fromCard: true');

  // 已在 Death / hidden 态再次触发必须安全跳过，不卡死不重置
  assert.equal(sm.triggerCardDeath(1050), false, 'already dying/hidden must safely skip');

  // 推进全过程：52 帧 Death (~1.74s) + 3s 隐藏 + 37 帧 Descend (~1.24s) ≈ 6.5s
  let now = 1000;
  for (let i = 0; i < 220; i += 1) {
    now += 33;
    sm.update(33, now);
  }
  assert.equal(sm.getState(), 'idle', 'must revive back to idle cleanly');
  assert.equal(sm.isPetVisible(), true);
  assert.ok(spawnedBullets > 0, 'Death @51 should emit red tear burst');
  assert.ok(spawnedSplashes > 0, 'Death @51 should emit blood puddle splash');
  assert.ok(spawnedSmokes > 0, 'Death @51 should emit pixel smoke');
  assert.ok(audioPlayed.some((a) => a.name === 'defeat_splat'), 'Death @0 should play defeat_splat sfx');
  assert.ok(audioPlayed.some((a) => a.name === 'defeat'), 'Death @51 should play defeat sfx');
  assert.equal(hideEvents.length, 1);
  assert.equal(reviveEvents.length, 1);
  assert.equal(spawnedCoins, 0, 'card Death sequence must NEVER spawn coins');

  // 3. 溜溜笛饶恕态安全跳过
  bus.emit('flute:collapse', { timestamp: now + 100 });
  assert.equal(sm.getState(), 'spared');
  assert.equal(sm.triggerCardDeath(now + 150), false, 'spared state must safely skip card death');
});
