'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const cardEffects = require('../src/core/card_effects.js');
const { EventBus } = require('../src/core/event_bus.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const { CoinPool } = require('../src/engine/coin_pool.js');
const { CardPool } = require('../src/engine/card_pool.js');
const { SpecialDropPool } = require('../src/pet/special_drop_pool.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const rendererMod = require('../src/engine/renderer.js');
const mainMod = require('../main.js');

const SKILLS_CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'skills.json'), 'utf8'));

function createRecordingCanvasContext() {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    filter: 'none',
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    save() {
      ops.push({ op: 'save' });
    },
    restore() {
      ops.push({ op: 'restore' });
    },
    setTransform() {},
    clearRect() {},
    translate(x, y) {
      ops.push({ op: 'translate', x, y });
    },
    rotate(rad) {
      ops.push({ op: 'rotate', rad });
    },
    scale(sx, sy) {
      ops.push({ op: 'scale', sx, sy });
    },
    beginPath() {
      ops.push({ op: 'beginPath' });
    },
    moveTo(x, y) {
      ops.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      ops.push({ op: 'lineTo', x, y });
    },
    arc(x, y, r) {
      ops.push({ op: 'arc', x, y, r, strokeStyle: ctx.strokeStyle, fillStyle: ctx.fillStyle });
    },
    ellipse(x, y, rx, ry) {
      ops.push({ op: 'ellipse', x, y, rx, ry, strokeStyle: ctx.strokeStyle, fillStyle: ctx.fillStyle });
    },
    fill() {
      ops.push({ op: 'fill', fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha });
    },
    stroke() {
      ops.push({ op: 'stroke', strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha });
    },
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', x, y, w, h, fillStyle: ctx.fillStyle });
    },
    strokeRect(x, y, w, h) {
      ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: ctx.strokeStyle });
    },
    fillText(text, x, y) {
      ops.push({ op: 'fillText', text: String(text), x, y, fillStyle: ctx.fillStyle });
    },
    drawImage(...args) {
      ops.push({ op: 'drawImage', args, imageSmoothingEnabled: ctx.imageSmoothingEnabled, filter: ctx.filter, globalAlpha: ctx.globalAlpha });
    },
  };
  return { ctx, ops };
}

function createFakeCanvas(ctx) {
  return {
    width: 1280,
    height: 720,
    style: {},
    getContext() {
      return ctx;
    },
  };
}

function createSimpleAnm2(animName = 'Idle', frame = null) {
  const f = Object.assign(
    {
      xCrop: 0,
      yCrop: 0,
      width: 32,
      height: 32,
      xPivot: 16,
      yPivot: 16,
      xPosition: 0,
      yPosition: 0,
      xScale: 100,
      yScale: 100,
      rotation: 0,
      alphaTint: 255,
      redTint: 255,
      greenTint: 255,
      blueTint: 255,
      redOffset: 0,
      greenOffset: 0,
      blueOffset: 0,
      visible: true,
      delay: 10,
      startTick: 0,
      endTick: 10,
    },
    frame || {}
  );
  return {
    animations: {
      [animName]: {
        name: animName,
        frameNum: 10,
        durationTicks: 10,
        loop: true,
        layers: [{ layerId: 0, visible: true, totalTicks: 10, frames: [f] }],
      },
    },
  };
}

function httpGetJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(body) });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

test('Batch5B-1: 44 张正/逆位塔罗牌 1 对 1 专属处理器全覆盖、无合并占位且彻底清除旧通用光环', () => {
  assert.equal(cardEffects.UPRIGHT_CARD_IDS.length, 22);
  assert.equal(cardEffects.REVERSE_CARD_IDS.length, 22);
  assert.equal(cardEffects.ALL_TAROT_CARD_IDS.length, 44);

  const explicitAuraSet = new Set(cardEffects.CARDS_WITH_EXPLICIT_AURA);
  const allowedAuraSet = new Set(cardEffects.ALLOWED_CARD_AURAS);
  const seenKeys = new Set();
  const seenHandlerFns = new Set();

  for (const id of cardEffects.ALL_TAROT_CARD_IDS) {
    const eff = cardEffects.getCardEffect(id);
    const handler = cardEffects.CARD_HANDLERS[id];
    const displayName = cardEffects.getCardDisplayName(id);

    assert.ok(eff, `missing effect entry for card #${id}`);
    assert.equal(typeof handler, 'function', `missing dedicated handler for card #${id}`);
    assert.ok(displayName.length > 0, `missing display name for card #${id}`);
    assert.equal(eff.handlerId, eff.key, `card #${id} handlerId should match key`);
    assert.ok(!seenKeys.has(eff.key), `duplicate card key ${eff.key}`);
    assert.ok(!seenHandlerFns.has(handler), `card #${id} must not share placeholder handler function`);
    seenKeys.add(eff.key);
    seenHandlerFns.add(handler);

    if (explicitAuraSet.has(id)) {
      assert.ok(allowedAuraSet.has(eff.aura), `card #${id} explicit aura must be in ALLOWED_CARD_AURAS`);
      assert.equal(cardEffects.isCardAuraExplicitlyAllowed(id, eff.aura), true);
    } else {
      assert.equal(eff.aura, null, `card #${id} (${displayName}) must NOT have generic aura`);
      assert.equal(cardEffects.isCardAuraExplicitlyAllowed(id, 'golden'), false);
    }

    // 逐张真跑处理器（包含所有延迟子步骤）并校验无未授权光环、全部衍生带 fromCard: true
    const calls = [];
    const scheduled = [];
    const ctx = {
      rng: () => 0.25,
      teleport: (mode) => calls.push({ fn: 'teleport', mode }),
      playSfx: (name, opts) => calls.push({ fn: 'playSfx', name, opts }),
      spawnParticles: (preset, count) => calls.push({ fn: 'spawnParticles', preset, count }),
      spawnSmoke: (count) => calls.push({ fn: 'spawnSmoke', count }),
      spawnBloodStain: () => calls.push({ fn: 'spawnBloodStain' }),
      triggerExpression: (expr, ms) => calls.push({ fn: 'triggerExpression', expr, ms }),
      playIntroDescend: () => calls.push({ fn: 'playIntroDescend' }),
      triggerSkill: (skill, opts) => {
        assert.equal(opts && opts.fromCard, true, `card #${id} triggerSkill must pass fromCard: true`);
        calls.push({ fn: 'triggerSkill', skill, opts });
      },
      triggerDeath: () => calls.push({ fn: 'triggerDeath' }),
      spawnBomb: () => calls.push({ fn: 'spawnBomb' }),
      spawnSpecialDrop: (kind, opts) => {
        assert.equal(opts && opts.fromCard, true, `card #${id} spawnSpecialDrop must pass fromCard: true`);
        calls.push({ fn: 'spawnSpecialDrop', kind, opts });
        return true;
      },
      spawnCoin: (kind, opts) => {
        assert.equal(opts && opts.fromCard, true, `card #${id} spawnCoin must pass fromCard: true`);
        calls.push({ fn: 'spawnCoin', kind, opts });
        return true;
      },
      collectAllDesktopCoins: () => {
        calls.push({ fn: 'collectAllDesktopCoins' });
        return 0;
      },
      fireTears: (spec) => {
        assert.equal(spec && spec.fromCard, true, `card #${id} fireTears must pass fromCard: true`);
        calls.push({ fn: 'fireTears', spec });
      },
      applyTempEffect: (patch) => {
        if (patch && patch.aura) {
          assert.ok(
            explicitAuraSet.has(id) && allowedAuraSet.has(patch.aura),
            `card #${id} illegally applied aura ${patch.aura}`
          );
        }
        calls.push({ fn: 'applyTempEffect', patch });
      },
      schedule: (delayMs, fn) => {
        scheduled.push({ delayMs, fn });
      },
      startPerimeterFlight: (ms) => calls.push({ fn: 'startPerimeterFlight', ms }),
      getSkyExitHeightPx: () => 560,
      startCardLeap: (spec) => {
        assert.equal(spec && spec.fromCard, true, `card #${id} startCardLeap must pass fromCard: true`);
        calls.push({ fn: 'startCardLeap', spec });
      },
      spawnShockwave: (spec) => {
        assert.equal(spec && spec.fromCard, true, `card #${id} spawnShockwave must pass fromCard: true`);
        calls.push({ fn: 'spawnShockwave', spec });
      },
      triggerPillBurst: (count, intervalMs) => calls.push({ fn: 'triggerPillBurst', count, intervalMs }),
      unlockRandomItem: () => calls.push({ fn: 'unlockRandomItem' }),
      grantBonusLuck: (amt) => calls.push({ fn: 'grantBonusLuck', amt }),
      grantFallbackKey: (amt) => calls.push({ fn: 'grantFallbackKey', amt }),
    };

    const outcome = cardEffects.executeCardEffect(id, ctx);
    assert.equal(outcome.ok, true, `card #${id} execution failed`);
    assert.equal(outcome.fromCard, true, `card #${id} outcome must carry fromCard: true`);
    for (const step of scheduled) {
      step.fn();
    }
    assert.ok(calls.length > 0, `card #${id} (${displayName}) must perform at least one real effect action`);
  }

  // 校验渲染层彻底不绘制任何 Batch 3 旧通用光环（golden / holy / devil / blood_rage / moon / dark_eclipse / shadow_flash / void_rift / shield_ring / stone）
  const legacyRemovedAuras = [
    'golden',
    'holy',
    'devil',
    'blood_rage',
    'moon',
    'dark_eclipse',
    'shadow_flash',
    'void_rift',
    'shield_ring',
    'stone',
  ];
  for (const legacy of legacyRemovedAuras) {
    const { ctx, ops } = createRecordingCanvasContext();
    const renderer = new rendererMod.Renderer(createFakeCanvas(ctx));
    renderer._drawPetTempAura({ x: 400, y: 300, scale: 2, visible: true, cardAura: legacy, tempAura: legacy });
    const drewShape = ops.some((o) => o.op === 'arc' || o.op === 'stroke' || o.op === 'fill');
    assert.equal(drewShape, false, `legacy generic card aura "${legacy}" must NOT draw any ring`);
  }

  // 校验 9 张明确要求光环的专属卡牌均能绘制各自专属效果
  for (const allowed of cardEffects.ALLOWED_CARD_AURAS) {
    const { ctx, ops } = createRecordingCanvasContext();
    const renderer = new rendererMod.Renderer(createFakeCanvas(ctx));
    renderer._drawPetTempAura({ x: 400, y: 300, scale: 2, visible: true, cardAura: allowed });
    const drewShape = ops.some((o) => o.op === 'stroke' || o.op === 'fill');
    assert.equal(drewShape, true, `explicit card aura "${allowed}" should render visual effect`);
  }
});

test('Batch5B-2: XVII-星星未全图鉴调用 POCKET_UNLOCK_RANDOM_ITEM 并在头顶正上方不重叠展示羊皮纸、已全图鉴仅播星光零兜底', () => {
  const starEff = cardEffects.getCardEffect(18);
  assert.equal(starEff.key, 'the_stars');
  assert.equal(starEff.reward, null, 'XVII-星星 must have null static reward (no fallback when all collected)');
  assert.equal(starEff.aura, null, 'XVII-星星 must not draw generic aura ring');

  // 1. 处理器行为：瞬移左上角 + 金色星光 + 调用 unlockRandomItem
  const actions = [];
  cardEffects.executeCardEffect(18, {
    teleport: (mode) => actions.push(['teleport', mode]),
    spawnParticles: (preset, count) => actions.push(['particles', preset, count]),
    unlockRandomItem: () => actions.push(['unlockRandomItem']),
  });
  assert.deepEqual(actions, [
    ['teleport', 'top_left'],
    ['particles', 'star_shower', 20],
    ['unlockRandomItem'],
  ]);

  // 2. 主进程 IPC：未全图鉴随机解锁 1 件道具；已全图鉴零兜底、零数值改动
  const fallbackCatalog = itemCatalogCore.createFallbackCatalog();
  const allItemIds = fallbackCatalog.items.map((it) => it.id);
  assert.ok(allItemIds.length >= 2);
  const keptCollected = allItemIds.slice(0, allItemIds.length - 1);
  const missingId = allItemIds[allItemIds.length - 1];
  const partialCfg = {
    economy: { coins: 10, keys: 1, daily_luck: 0 },
    basement: { collected_item_ids: keptCollected },
  };
  const unlockedRes = mainMod.handleUnlockRandomItemInMain({
    config: partialCfg,
    catalog: fallbackCatalog,
    dryRun: true,
    rng: () => 0.1,
  });
  assert.equal(unlockedRes.ok, true);
  assert.equal(unlockedRes.unlocked, true);
  assert.equal(unlockedRes.allCollected, false);
  assert.equal(unlockedRes.item.id, missingId);
  assert.ok(typeof unlockedRes.item.nameZh === 'string' && unlockedRes.item.nameZh.length > 0);

  const fullCfg = {
    economy: { coins: 10, keys: 1, daily_luck: 0 },
    basement: { collected_item_ids: allItemIds },
  };
  const fullRes = mainMod.handleUnlockRandomItemInMain({
    config: fullCfg,
    catalog: fallbackCatalog,
    dryRun: true,
  });
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.unlocked, false);
  assert.equal(fullRes.allCollected, true);
  assert.equal(fullRes.item, null);
  assert.equal(fullRes.economy.coins, 10);
  assert.equal(fullRes.economy.keys, 1);

  // 3. 渲染验证：糖梅在左上角宝箱房位时，翻牌横幅与「+ [道具图标] [官中名]」羊皮纸同时绘制且垂直不重叠
  const { ctx, ops } = createRecordingCanvasContext();
  const renderer = new rendererMod.Renderer(createFakeCanvas(ctx));
  const viewport = { width: 1280, height: 720 };
  const workArea = { x: 0, y: 0, width: 1280, height: 680 };
  const pet = { x: 180, y: 185, groundX: 180, groundY: 230, scale: 2, hitRadius: 44, visible: true };
  renderer.render({
    pet,
    viewport,
    workArea,
    assets: {},
    cardBanner: {
      active: true,
      cardId: 18,
      reversed: false,
      nameZh: 'XVII - 星星',
      progressLabel: '[18/44]',
      isNew: false,
      alpha: 1,
    },
    reminderHint: {
      active: true,
      type: 'item_unlock',
      text: '+ 内眼',
      itemIcon: { id: 2, nameZh: '内眼', prefix: '+', atlasX: 32, atlasY: 0, width: 32, height: 32 },
      alpha: 1,
    },
  });
  const cardBannerTexts = ops.filter((o) => o.op === 'fillText' && o.text.includes('XVII - 星星'));
  const itemUnlockTexts = ops.filter((o) => o.op === 'fillText' && o.text.includes('内眼'));
  assert.equal(cardBannerTexts.length, 1);
  assert.equal(itemUnlockTexts.length, 1);
  assert.ok(
    Math.abs(cardBannerTexts[0].y - itemUnlockTexts[0].y) >= 34,
    `card banner (y=${cardBannerTexts[0].y}) and item unlock parchment (y=${itemUnlockTexts[0].y}) must not overlap`
  );
  // 糖梅在极顶边缘（y=60）时，自动避让至主横幅正下方依然零重叠
  const topEdge = createRecordingCanvasContext();
  const topRenderer = new rendererMod.Renderer(createFakeCanvas(topEdge.ctx));
  topRenderer.render({
    pet: { x: 180, y: 60, groundX: 180, groundY: 105, scale: 2, hitRadius: 44, visible: true },
    viewport,
    workArea,
    assets: {},
    cardBanner: { active: true, cardId: 18, reversed: false, nameZh: 'XVII - 星星', isNew: false, alpha: 1 },
    reminderHint: {
      active: true,
      type: 'item_unlock',
      text: '+ 内眼',
      itemIcon: { id: 2, nameZh: '内眼', prefix: '+', atlasX: 32, atlasY: 0, width: 32, height: 32 },
      alpha: 1,
    },
  });
  const topCardText = topEdge.ops.find((o) => o.op === 'fillText' && o.text.includes('XVII - 星星'));
  const topItemText = topEdge.ops.find((o) => o.op === 'fillText' && o.text.includes('内眼'));
  assert.ok(topCardText && topItemText);
  assert.ok(Math.abs(topCardText.y - topItemText.y) >= 34, 'top-edge fallback must prevent banner overlap');
});

test('Batch5B-3: PetTempEffectController 全通道自动复原 + reset() 清场 + StateMachine 切牌复位 + 逆位隐者清场防套娃', () => {
  const ctrl = new cardEffects.PetTempEffectController();
  ctrl.applyPatch({
    scaleMultiplier: 1.4,
    scaleDurationMs: 2000,
    scaleXMultiplier: 0.82,
    scaleXDurationMs: 2000,
    aura: 'strength_aura',
    auraDurationMs: 2000,
    filter: 'blood_rage',
    filterDurationMs: 2000,
    alpha: 0.45,
    alphaDurationMs: 2000,
    flipY: true,
    flipYDurationMs: 2000,
    speedMultiplier: 2.4,
    speedDurationMs: 2000,
    frozen: true,
    frozenDurationMs: 2000,
    hidden: true,
    hiddenDurationMs: 1000,
    groundShadowWarning: true,
    groundShadowWarningDurationMs: 1000,
    hoverLiftPx: 18,
    hoverLiftDurationMs: 2000,
    shakeIntensity: 6,
    shakeDurationMs: 1000,
    spinSpeedRadS: Math.PI * 2,
    spinDurationMs: 1000,
    repelMouse: true,
    repelMouseDurationMs: 2000,
    trailPreset: 'red_smoke',
    trailDurationMs: 2000,
    hopCount: 2,
    hopHeightPx: 20,
    hopDurationMs: 1000,
  });

  const mid = ctrl.getState();
  assert.equal(mid.scaleMultiplier, 1.4);
  assert.equal(mid.scaleXMultiplier, 0.82);
  assert.equal(mid.aura, 'strength_aura');
  assert.equal(mid.filter, 'blood_rage');
  assert.equal(mid.alpha, 0.45);
  assert.equal(mid.flipY, true);
  assert.equal(mid.speedMultiplier, 2.4);
  assert.equal(mid.frozen, true);
  assert.equal(mid.hidden, true);
  assert.equal(mid.groundShadowWarning, true);
  assert.equal(mid.repelMouse, true);
  assert.equal(mid.trailPreset, 'red_smoke');

  // 到期 100% 自动复原
  ctrl.update(2500);
  const expired = ctrl.getState();
  assert.equal(expired.scaleMultiplier, 1);
  assert.equal(expired.scaleXMultiplier, 1);
  assert.equal(expired.aura, null);
  assert.equal(expired.filter, null);
  assert.equal(expired.alpha, 1);
  assert.equal(expired.flipY, false);
  assert.equal(expired.speedMultiplier, 1);
  assert.equal(expired.frozen, false);
  assert.equal(expired.hidden, false);
  assert.equal(expired.groundShadowWarning, false);
  assert.equal(expired.hoverLiftPx, 0);
  assert.equal(expired.shakeIntensity, 0);
  assert.equal(expired.spinRotationRad, 0);
  assert.equal(expired.repelMouse, false);
  assert.equal(expired.trailPreset, null);

  // reset() 原子即时清场
  ctrl.applyPatch({ flipY: true, filter: 'crimson_mist', alpha: 0.45, scaleMultiplier: 0.55, speedMultiplier: 2.0 });
  ctrl.reset();
  const afterReset = ctrl.getState();
  assert.equal(afterReset.flipY, false);
  assert.equal(afterReset.filter, null);
  assert.equal(afterReset.alpha, 1);
  assert.equal(afterReset.scaleMultiplier, 1);
  assert.equal(afterReset.speedMultiplier, 1);

  // PetStateMachine.resetCardTransientState 从死神隐藏/招式态安全复原回 idle 可见态
  const bus = new EventBus();
  const sm = new PetStateMachine({ eventBus: bus, skillsConfig: SKILLS_CONFIG });
  assert.equal(sm.triggerCardDeath(1000), true);
  assert.equal(sm.getState(), 'hidden');
  assert.equal(sm.resetCardTransientState(1500), true);
  assert.equal(sm.getState(), 'idle');
  assert.equal(sm.isPetVisible(), true);

  // 逆位 IX - 隐者？：桌面有硬币时一键吸干；无硬币时吐 2 枚 fromCard: true 硬币
  const coinPool = new CoinPool({ eventBus: bus });
  coinPool.spawnCoin({ kind: 'penny', originX: 300, originY: 300, fromCard: true });
  coinPool.spawnCoin({ kind: 'nickel', originX: 340, originY: 300, fromCard: true });
  const collected = coinPool.collectAllActiveCoins(2000);
  assert.equal(collected.length, 2);
  assert.ok(collected.every((c) => c.fromCard === true));
  const hermitWithCoins = cardEffects.executeCardEffect(65, {
    collectAllDesktopCoins: () => 2,
    spawnCoin: () => {
      throw new Error('should not spawn fallback coins when desktop coins were swept');
    },
    spawnParticles: () => {},
  });
  assert.equal(hermitWithCoins.collectedCount, 2);

  let fallbackSpawned = 0;
  cardEffects.executeCardEffect(65, {
    collectAllDesktopCoins: () => 0,
    spawnCoin: (_k, opts) => {
      assert.equal(opts.fromCard, true);
      fallbackSpawned += 1;
    },
  });
  assert.equal(fallbackSpawned, 2);
});

test('Batch5B-4: 桌面 6 类拾取物（卡牌/药丸/红心/魂心/钥匙/硬币）悬停无圆环、统一 -2px 微抬 + 1.06× 微放大且不改 hitTest', () => {
  assert.equal(rendererMod.PICKUP_HOVER_LIFT_Y, -2);
  assert.equal(rendererMod.PICKUP_HOVER_SCALE, 1.06);

  const fakeImg = { complete: true, naturalWidth: 128, naturalHeight: 128 };
  const dummyAnm2 = createSimpleAnm2('Idle');

  function captureHoverDiff(drawFn, makeSlot) {
    const idleRec = createRecordingCanvasContext();
    const idleRenderer = new rendererMod.Renderer(createFakeCanvas(idleRec.ctx));
    drawFn(idleRenderer, makeSlot(false));

    const hovRec = createRecordingCanvasContext();
    const hovRenderer = new rendererMod.Renderer(createFakeCanvas(hovRec.ctx));
    drawFn(hovRenderer, makeSlot(true));

    // 1. 严禁绘制悬停提示圆环（无任何 stroke 调用）
    const hoverStrokes = hovRec.ops.filter((o) => o.op === 'stroke');
    assert.equal(hoverStrokes.length, 0, 'hovered pickup must NOT draw any ring/stroke');

    // 2. 校验垂直微抬 -2px 与 1.06× 缩放，且保持 imageSmoothingEnabled === false
    const idleDraw = idleRec.ops.find((o) => o.op === 'drawImage');
    const hovDraw = hovRec.ops.find((o) => o.op === 'drawImage');
    assert.ok(idleDraw && hovDraw, 'pickup sprite should draw');
    assert.equal(hovDraw.imageSmoothingEnabled, false);

    const idleTranslate = idleRec.ops.find((o) => o.op === 'translate');
    const hovTranslate = hovRec.ops.find((o) => o.op === 'translate');
    assert.equal(hovTranslate.y - idleTranslate.y, -2, 'hovered pickup must lift by -2px');

    const idleScale = idleRec.ops.find((o) => o.op === 'scale');
    const hovScale = hovRec.ops.find((o) => o.op === 'scale');
    assert.ok(
      Math.abs(hovScale.sx / idleScale.sx - 1.06) < 1e-6 && Math.abs(hovScale.sy / idleScale.sy - 1.06) < 1e-6,
      `hovered pickup scale ratio must be 1.06x (got ${hovScale.sx / idleScale.sx})`
    );
  }

  // 1. 卡牌
  captureHoverDiff(
    (r, slot) => r._drawCards([slot], { cardImages: { pickup: fakeImg }, cardAnm2: { upright: dummyAnm2, reverse: dummyAnm2 } }),
    (hovered) => ({ active: true, x: 200, y: 200, scale: 2, phase: 'idle', animTick: 0, alpha: 1, reversed: false, hovered })
  );

  // 2. 药丸（普通色，无金药丸光晕干扰）
  captureHoverDiff(
    (r, slot) => r._drawPills([slot], { pillImages: { pickup: fakeImg } }),
    (hovered) => ({
      active: true,
      x: 220,
      y: 200,
      scale: 2,
      visualScale: 1,
      phase: 'idle',
      alpha: 1,
      isGold: false,
      isHorse: false,
      pickupCrop: { x: 0, y: 0, w: 32, h: 32 },
      hovered,
    })
  );

  // 3. 红心、4. 魂心、5. 钥匙
  for (const dropKind of ['heart_red', 'heart_soul', 'key']) {
    captureHoverDiff(
      (r, slot) =>
        r._drawSpecialDrops([slot], {
          pickupImages: { heart: fakeImg, key: fakeImg },
          pickupAnm2: { [dropKind]: dummyAnm2 },
        }),
      (hovered) => ({
        active: true,
        kind: dropKind,
        x: 240,
        y: 200,
        scale: 2,
        phase: 'idle',
        animName: 'Idle',
        animTick: 0,
        alpha: 1,
        hovered,
      })
    );
  }

  // 6. 硬币（.anm2 原版路径 + CoinPool.updateHover 不改 hitTest/getHitTargets）
  captureHoverDiff(
    (r, slot) =>
      r._drawCoins([slot], {
        coinImages: { penny: fakeImg },
        coinAnm2: { penny: dummyAnm2 },
      }),
    (hovered) => ({
      active: true,
      kind: 'penny',
      x: 260,
      y: 200,
      scale: 2,
      phase: 'idle',
      animTick: 0,
      alpha: 1,
      hovered,
    })
  );

  const coinPool = new CoinPool();
  const coin = coinPool.spawnCoin({ kind: 'penny', originX: 300, originY: 300, targetX: 300, targetY: 300 });
  coin.phase = 'idle';
  coin.x = 300;
  coin.y = 300;
  coinPool.updateHover({ inside: true, x: 300, y: 296 });
  assert.equal(coin.hovered, true);
  assert.equal(coinPool.hitTest(300, 296), coin);
  assert.equal(coinPool.getHitTargets().length, 1);
  coinPool.updateHover({ inside: true, x: 500, y: 500 });
  assert.equal(coin.hovered, false);
});

test('Batch5B-5: 开发态 card_showcase / showcase_stop HTTP 调试口双保险门控、参数校验、自动完结与定时器清零', async () => {
  const sentPayloads = [];
  const logs = [];
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        sentPayloads.push({ channel, payload });
      },
    },
  };

  // 可控伪定时器，零等待验证完整 44 步推进与定时器清理
  let nextTimerId = 1;
  const activeTimers = new Map();
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => {
    activeTimers.delete(id);
  };

  // 1. 正式打包态（isPackaged: true）严格 403 零放行、零定时器
  const prodController = mainMod.createDevCardShowcaseController();
  const prodRes = prodController.start(
    { intervalMs: 5000, start: 1 },
    {
      isPackaged: true,
      env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
      mainWindow: fakeWindow,
      spared: false,
      isQuitting: false,
      setTimeoutFn: fakeSetTimeout,
      clearTimeoutFn: fakeClearTimeout,
      log: () => {},
    }
  );
  assert.equal(prodRes.ok, false);
  assert.equal(prodRes.blocked, true);
  assert.equal(prodRes.statusCode, 403);
  assert.equal(prodRes.reason, 'dev_triggers_disabled');
  assert.equal(activeTimers.size, 0);

  // 2. HTTP 服务器端到端验证（开发态双保险开启）
  const controller = mainMod.createDevCardShowcaseController();
  const server = mainMod.createDevTriggerHttpServer({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWindow,
    spared: false,
    isQuitting: false,
    showcaseController: controller,
    setTimeoutFn: fakeSetTimeout,
    clearTimeoutFn: fakeClearTimeout,
    log: (line) => logs.push(String(line)),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    // 非法参数拒绝（400）
    const badInterval = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=500&start=1');
    assert.equal(badInterval.statusCode, 400);
    assert.equal(badInterval.body.reason, 'invalid_interval_ms');

    const badStart = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=5000&start=45');
    assert.equal(badStart.statusCode, 400);
    assert.equal(badStart.body.reason, 'invalid_start_index');

    // 从逆位第 23 张起播（cardId=56, 0 - 愚者？）
    const startRev = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=5000&start=23');
    assert.equal(startRev.statusCode, 200);
    assert.equal(startRev.body.ok, true);
    assert.equal(startRev.body.currentStep, 23);
    assert.equal(startRev.body.currentCardId, 56);
    assert.equal(startRev.body.progressLabel, '[23/44]');
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].payload.kind, 'card_showcase_step');
    assert.equal(sentPayloads[0].payload.cardId, 56);
    assert.equal(sentPayloads[0].payload.progressLabel, '[23/44]');
    assert.ok(logs.some((l) => l.includes('[23/44] cardId=56 0 - 愚者？')));
    assert.equal(activeTimers.size, 1);

    // 推进至第 44 张后自动停止且定时器归零
    let guard = 0;
    while (activeTimers.size > 0 && guard < 30) {
      guard += 1;
      const [tid, entry] = activeTimers.entries().next().value;
      activeTimers.delete(tid);
      assert.equal(entry.ms, 5000);
      entry.fn();
    }
    assert.equal(controller.isRunning(), false);
    assert.equal(activeTimers.size, 0);
    assert.equal(sentPayloads.length, 22); // 23..44 共 22 张逆位卡
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.cardId, 77);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.progressLabel, '[44/44]');

    // 启动全量 1..44 巡演并中途一键 showcase_stop 叫停
    sentPayloads.length = 0;
    const startAll = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=5000&start=1');
    assert.equal(startAll.statusCode, 200);
    assert.equal(startAll.body.currentCardId, 1);
    assert.equal(controller.isRunning(), true);
    assert.equal(activeTimers.size, 1);

    const stopRes = await httpGetJson(port, '/dev/trigger?type=showcase_stop');
    assert.equal(stopRes.statusCode, 200);
    assert.equal(stopRes.body.ok, true);
    assert.equal(stopRes.body.stopped, true);
    assert.equal(stopRes.body.wasRunning, true);
    assert.equal(controller.isRunning(), false);
    assert.equal(activeTimers.size, 0);
    assert.equal(sentPayloads[sentPayloads.length - 1].payload.kind, 'card_showcase_stop');

    // 验证羊皮纸横幅支持双标号展示（[14/44] XIII - 死神）
    const cardPool = new CardPool();
    cardPool.showBanner({ cardId: 14, reversed: false, nameZh: 'XIII - 死神', progressLabel: '[14/44]', isNew: false });
    const banner = cardPool.getBannerState();
    const layout = rendererMod.computeCardBannerLayout(banner, null, false);
    assert.equal(layout.titleStr, '[14/44] XIII - 死神');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Batch5B-6: II-女祭司(#3) 四段冲天砸地与 II-女祭司？(#58) 三连抛物追踩时间轴、冲击波渲染及中途清场零残留', () => {
  // ===== 1. 正位 II - 女祭司 (cardId=3) 4 段重砸时间轴 =====
  {
    const ctrl = new cardEffects.PetTempEffectController();
    const timers = [];
    const sfxLog = [];
    const shockwaves = [];
    let stains = 0;
    let smokes = 0;
    let tearRings = 0;

    const res = cardEffects.executeCardEffect(3, {
      getSkyExitHeightPx: () => 560,
      applyTempEffect: (patch) => ctrl.applyPatch(patch),
      schedule: (delayMs, fn) => timers.push({ delayMs, fn, fired: false }),
      playSfx: (name) => sfxLog.push(name),
      spawnShockwave: (spec) => {
        assert.equal(spec.fromCard, true);
        shockwaves.push(spec);
      },
      spawnSmoke: (n) => {
        smokes += n;
      },
      spawnParticles: () => {},
      fireTears: (spec) => {
        assert.equal(spec.fromCard, true);
        tearRings += 1;
      },
      spawnBloodStain: () => {
        stains += 1;
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.aura, null);

    // 按精确时间戳驱动 0 -> 1400ms
    const stepTo = (fromMs, toMs) => {
      const due = timers.filter((t) => !t.fired && t.delayMs > fromMs && t.delayMs <= toMs).sort((a, b) => a.delayMs - b.delayMs);
      let cur = fromMs;
      for (const t of due) {
        if (t.delayMs > cur) ctrl.update(t.delayMs - cur);
        cur = t.delayMs;
        t.fired = true;
        t.fn();
      }
      if (toMs > cur) ctrl.update(toMs - cur);
    };

    // 第 1 段（0–120ms）：原地蓄力下蹲（1.25 × 0.72）
    const s1 = ctrl.getState();
    assert.equal(s1.scaleXMultiplier, 1.25);
    assert.equal(s1.scaleYMultiplier, 0.72);
    assert.equal(s1.hidden, false);

    // 第 2 段（120–480ms）：纵向拉伸（0.75 × 1.35）垂直冲出画外 + 地面预警阴影
    stepTo(0, 300);
    const s2 = ctrl.getState();
    assert.equal(s2.scaleXMultiplier, 0.75);
    assert.equal(s2.scaleYMultiplier, 1.35);
    assert.ok(s2.hoverLiftPx > 350, `expected soaring liftPx > 350 at 300ms, got ${s2.hoverLiftPx}`);
    assert.equal(s2.groundShadowWarning, true);

    // 第 3 段（480–850ms）：隐于高空画外 + 地面预警阴影由小变大脉冲
    stepTo(300, 660);
    const s3 = ctrl.getState();
    assert.equal(s3.hidden, true);
    assert.equal(s3.groundShadowWarning, true);
    assert.ok(s3.groundShadowPulseScale > 1.0, 'warning shadow should expand and pulse during lock phase');

    // 第 4 段坠落（850–1020ms）：显形并以 0.80×1.35 重力加速砸下
    stepTo(660, 935);
    const s4Fall = ctrl.getState();
    assert.equal(s4Fall.hidden, false);
    assert.equal(s4Fall.scaleXMultiplier, 0.8);
    assert.equal(s4Fall.scaleYMultiplier, 1.35);
    assert.ok(s4Fall.hoverLiftPx > 0 && s4Fall.hoverLiftPx < 560);

    // 触地瞬间（1020ms）：1.55×0.52 拍扁 + slam 音 + 大冲击波 + 血泊 + 烟雾 + 红泪环
    stepTo(935, 1020);
    const s4Hit = ctrl.getState();
    assert.ok(Math.abs(s4Hit.scaleXMultiplier - 1.55) < 1e-6);
    assert.ok(Math.abs(s4Hit.scaleYMultiplier - 0.52) < 1e-6);
    assert.equal(s4Hit.groundShadowWarning, false);
    assert.ok(sfxLog.includes('slam'));
    assert.equal(shockwaves.length, 1);
    assert.equal(shockwaves[0].size, 'large');
    assert.equal(stains, 1);
    assert.equal(tearRings, 1);
    assert.ok(smokes >= 14);

    // 300ms 后（1320ms）弹性回弹至 1.0，到期完全复原
    stepTo(1020, 1400);
    const sEnd = ctrl.getState();
    assert.equal(sEnd.scaleXMultiplier, 1);
    assert.equal(sEnd.scaleYMultiplier, 1);
    assert.equal(sEnd.hoverLiftPx, 0);
    assert.equal(sEnd.hidden, false);
    assert.equal(sEnd.frozen, false);
  }

  // ===== 2. 逆位 II - 女祭司？ (cardId=58) "咚！咚！——砰！！" 三连追踩 + 中途清场 =====
  {
    const ctrl = new cardEffects.PetTempEffectController();
    const timers = [];
    const leaps = [];
    const shockwaves = [];
    const sfxLog = [];

    const res = cardEffects.executeCardEffect(58, {
      applyTempEffect: (patch) => ctrl.applyPatch(patch),
      schedule: (delayMs, fn) => timers.push({ delayMs, fn, fired: false }),
      startCardLeap: (spec) => {
        assert.equal(spec.fromCard, true);
        leaps.push(spec);
      },
      spawnShockwave: (spec) => {
        assert.equal(spec.fromCard, true);
        shockwaves.push(spec);
      },
      playSfx: (name) => sfxLog.push(name),
      fireTears: (spec) => assert.equal(spec.fromCard, true),
      spawnSmoke: () => {},
      spawnParticles: () => {},
      spawnBloodStain: () => {},
    });
    assert.equal(res.ok, true);
    assert.equal(res.aura, null);

    const stepTo = (fromMs, toMs) => {
      const due = timers.filter((t) => !t.fired && t.delayMs > fromMs && t.delayMs <= toMs).sort((a, b) => a.delayMs - b.delayMs);
      let cur = fromMs;
      for (const t of due) {
        if (t.delayMs > cur) ctrl.update(t.delayMs - cur);
        cur = t.delayMs;
        t.fired = true;
        t.fn();
      }
      if (toMs > cur) ctrl.update(toMs - cur);
    };

    // 第 1 踩最高点（90 + 190 = 280ms）接近 110px，左前跨步
    stepTo(0, 280);
    assert.equal(leaps.length, 1);
    assert.ok(leaps[0].dx < -40 && leaps[0].dx >= -65);
    assert.ok(Math.abs(ctrl.getState().hoverLiftPx - 110) < 2);

    // 第 1 踩触地（470ms）：1.35×0.65 + small 冲击波 + slam
    stepTo(280, 470);
    assert.ok(Math.abs(ctrl.getState().scaleXMultiplier - 1.35) < 1e-6);
    assert.ok(Math.abs(ctrl.getState().scaleYMultiplier - 0.65) < 1e-6);
    assert.equal(shockwaves[0].size, 'small');

    // 第 2 踩最高点（760 + 200 = 960ms）接近 135px，右前追踩
    stepTo(470, 960);
    assert.equal(leaps.length, 2);
    assert.ok(leaps[1].dx > 80);
    assert.ok(Math.abs(ctrl.getState().hoverLiftPx - 135) < 2);

    // 第 2 踩触地（1160ms）：1.40×0.60 + medium 冲击波
    stepTo(960, 1160);
    assert.ok(Math.abs(ctrl.getState().scaleXMultiplier - 1.4) < 1e-6);
    assert.ok(Math.abs(ctrl.getState().scaleYMultiplier - 0.6) < 1e-6);
    assert.equal(shockwaves[1].size, 'medium');

    // 第 3 踩顶点停顿（1870..2010ms，停顿 140ms 在 210px 高空）
    stepTo(1160, 1940);
    assert.equal(leaps.length, 3);
    assert.equal(leaps[2].targetMode, 'center_or_mouse');
    assert.equal(ctrl.getState().hoverLiftPx, 210);
    assert.equal(ctrl.getState().groundShadowWarning, true);

    // 第 3 踩终结触地（2150ms）：1.58×0.50 + large 冲击波 + 3 次 slam
    stepTo(1940, 2150);
    assert.ok(Math.abs(ctrl.getState().scaleXMultiplier - 1.58) < 1e-6);
    assert.ok(Math.abs(ctrl.getState().scaleYMultiplier - 0.5) < 1e-6);
    assert.equal(shockwaves.length, 3);
    assert.equal(shockwaves[2].size, 'large');
    assert.equal(sfxLog.filter((s) => s === 'slam').length, 3);

    // 回弹收尾（2550ms）100% 复原
    stepTo(2150, 2550);
    const doneState = ctrl.getState();
    assert.equal(doneState.scaleXMultiplier, 1);
    assert.equal(doneState.scaleYMultiplier, 1);
    assert.equal(doneState.hoverLiftPx, 0);
    assert.equal(doneState.frozen, false);

    // 验证中途急停/切牌清场：取消全部待执行定时器 + ctrl.reset() 零残留
    const cancelCtrl = new cardEffects.PetTempEffectController();
    const pending = new Set();
    cardEffects.executeCardEffect(58, {
      applyTempEffect: (p) => cancelCtrl.applyPatch(p),
      schedule: (delayMs, fn) => {
        const token = { delayMs, fn };
        pending.add(token);
        return token;
      },
      startCardLeap: () => {},
      spawnShockwave: () => {},
      playSfx: () => {},
      fireTears: () => {},
      spawnSmoke: () => {},
      spawnParticles: () => {},
      spawnBloodStain: () => {},
    });
    assert.ok(pending.size >= 10, 'card #58 must register all multi-stage timers via ctx.schedule');
    pending.clear();
    cancelCtrl.reset();
    const cleared = cancelCtrl.getState();
    assert.equal(cleared.scaleXMultiplier, 1);
    assert.equal(cleared.scaleYMultiplier, 1);
    assert.equal(cleared.hoverLiftPx, 0);
    assert.equal(cleared.frozen, false);
    assert.equal(cleared.groundShadowWarning, false);
  }

  // ===== 3. Renderer 冲击波纹与预警阴影绘制核验 =====
  {
    const { ctx, ops } = createRecordingCanvasContext();
    const renderer = new rendererMod.Renderer(createFakeCanvas(ctx));
    renderer.render({
      pet: {
        x: 400,
        y: 300,
        groundX: 400,
        groundY: 340,
        scale: 2,
        visible: false,
        tempGroundShadowWarning: true,
        tempGroundShadowPulseScale: 1.25,
      },
      viewport: { width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
      assets: {},
      fx: {
        cardShockwaves: [{ x: 400, y: 340, size: 'large', color: '#dc2626', ageMs: 60, durationMs: 480 }],
      },
    });
    // 预警阴影（外圈 + 内核）与大冲击波三层环均应渲染
    const strokes = ops.filter((o) => o.op === 'stroke');
    assert.ok(strokes.length >= 3, 'large shockwave should draw concentric rings');
  }
});
