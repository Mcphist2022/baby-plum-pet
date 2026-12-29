'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const manifest = require('../src/core/isaac_asset_manifest.js');
const { AudioManager, DEFAULT_SLOT_VARIANTS, DEFAULT_SLOT_FALLBACKS, DEFAULT_SLOT_GAINS } = require('../src/core/audio.js');
const cardEffects = require('../src/core/card_effects.js');
const pillEffects = require('../src/core/pill_effects.js');
const basement = require('../src/core/basement.js');
const { CoinPool, POOL_STORAGE_CAPACITY } = require('../src/engine/coin_pool.js');
const { EventBus } = require('../src/core/event_bus.js');
const {
  PetStateMachine,
  IDLE_ACTION_POOL_IDS,
  MICRO_EXPRESSION_IDS,
  DEFAULT_IDLE_ACTIONS_CONFIG,
  HAPPY_ANIM_CONFIG,
} = require('../src/pet/state_machine.js');
const {
  SpriteLoader,
  parseAnm2Xml,
  sampleSkinFrameFromData,
  IDLE_MICRO_EXPRESSIONS,
  DEFAULT_SKINS_MANIFEST,
} = require('../src/pet/sprite_loader.js');
const rendererMod = require('../src/engine/renderer.js');
const mainExports = require('../main.js');

const BOSS_XML = `<AnimatedActor>
  <Info Fps="30"/>
  <Content>
    <Spritesheets><Spritesheet Path="babyplum.png" Id="0"/></Spritesheets>
    <Layers><Layer Name="Body" Id="0" SpritesheetId="0"/></Layers>
  </Content>
  <Animations DefaultAnimation="Idle">
    <Animation Name="Idle" FrameNum="8" Loop="true">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XPosition="0" YPosition="-28" XPivot="32" YPivot="32" XCrop="0" YCrop="128" Width="64" Height="64" XScale="100" YScale="100" Delay="8" Visible="true"/>
      </LayerAnimation></LayerAnimations>
    </Animation>
    <Animation Name="Attack3" FrameNum="30" Loop="false">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XPosition="0" YPosition="-28" XPivot="32" YPivot="32" XCrop="128" YCrop="64" Width="64" Height="64" XScale="100" YScale="100" Delay="30" Visible="true"/>
      </LayerAnimation></LayerAnimations>
    </Animation>
    <Animation Name="Attack3Loop" FrameNum="8" Loop="true">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XPosition="0" YPosition="-28" XPivot="32" YPivot="32" XCrop="192" YCrop="64" Width="64" Height="64" XScale="100" YScale="100" Delay="8" Visible="true"/>
      </LayerAnimation></LayerAnimations>
    </Animation>
    <Animation Name="Attack3BackLoop" FrameNum="8" Loop="true">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XPosition="0" YPosition="-28" XPivot="32" YPivot="32" XCrop="256" YCrop="64" Width="64" Height="64" XScale="100" YScale="100" Delay="8" Visible="true"/>
      </LayerAnimation></LayerAnimations>
    </Animation>
    <Animation Name="Attack3End" FrameNum="18" Loop="false">
      <LayerAnimations><LayerAnimation LayerId="0" Visible="true">
        <Frame XPosition="0" YPosition="-28" XPivot="32" YPivot="32" XCrop="0" YCrop="128" Width="64" Height="64" XScale="100" YScale="100" Delay="18" Visible="true"/>
      </LayerAnimation></LayerAnimations>
    </Animation>
  </Animations>
</AnimatedActor>`;

function makeMockCanvas() {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    filter: 'none',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    setTransform() {},
    clearRect() {},
    save() {
      ops.push({ op: 'save' });
    },
    restore() {
      ops.push({ op: 'restore' });
    },
    translate(x, y) {
      ops.push({ op: 'translate', x, y });
    },
    scale(x, y) {
      ops.push({ op: 'scale', x, y });
    },
    rotate(r) {
      ops.push({ op: 'rotate', r });
    },
    beginPath() {},
    arc(x, y, r) {
      ops.push({ op: 'arc', x, y, r, fillStyle: this.fillStyle });
    },
    ellipse(x, y, rx, ry) {
      ops.push({ op: 'ellipse', x, y, rx, ry, fillStyle: this.fillStyle });
    },
    fill() {
      ops.push({ op: 'fill', fillStyle: this.fillStyle });
    },
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, alpha: this.globalAlpha });
    },
    stroke() {},
    strokeRect() {},
    fillText(text, x, y) {
      ops.push({ op: 'fillText', text, x, y, fillStyle: this.fillStyle });
    },
    drawImage(img, ...rest) {
      ops.push({ op: 'drawImage', img, args: rest, alpha: this.globalAlpha, filter: this.filter });
    },
  };
  const canvas = {
    width: 1280,
    height: 720,
    style: {},
    getContext() {
      return ctx;
    },
  };
  return { canvas, ctx, ops };
}

test('Batch2B-1: Manifest 精确 163 项、无 Rep+ 独占路径、moms_random_pill 闲置、老目录 145->163 增量检出与缺省素材优雅回退', async () => {
  // 1. 精确数量：68 核心 + 95 扩展（46 直拷 + 48 音效 + 1 重建）= 163
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_DIRECT_ASSET_MAPPINGS.length, 46);
  assert.equal(manifest.V102_SFX_ASSET_MAPPINGS.length, 48);
  assert.equal(manifest.V102_REBUILT_ASSET_TARGETS.length, 1);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
  assert.deepEqual(manifest.ALL_ACTIVE_FILES, manifest.REQUIRED_ACTIVE_FILES);

  // 2. 新增 18 项精确存在
  const newDirectTargets = [
    'v103/giantbook/giantbook_006_bookofbeast.png',
    'v103/giantbook/giantbook_003_whatanight.png',
    'v103/giantbook/giantbook_001x_morningsun.png',
    'v103/effects/effect_032_bloodstains.png',
    'v103/effects/crackthesky.png',
  ];
  const newSfxSlots = [
    'baby_hurt_1',
    'baby_hurt_2',
    'meat_impact',
    'blood_bank_touched',
    'card_superholy',
    'card_choir',
    'card_death_mix',
    'black_heart_burst',
    'mom_evil_laugh',
    'red_lightning_burst',
    'rock_crumble',
    'bone_snap',
    'eden_glitch',
  ];
  const allSet = new Set(manifest.ALL_ACTIVE_FILES);
  for (const t of newDirectTargets) {
    assert.ok(allSet.has(t), `missing new direct target ${t}`);
  }
  const sfxBySlot = new Map(manifest.V102_SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  for (const s of newSfxSlots) {
    assert.ok(sfxBySlot.has(s), `missing new sfx slot ${s}`);
    assert.ok(mainExports.V102_SFX_SLOTS.includes(s), `main V102_SFX_SLOTS missing ${s}`);
    assert.ok(typeof DEFAULT_SLOT_GAINS[s] === 'number' && DEFAULT_SLOT_GAINS[s] > 0, `audio gain missing ${s}`);
    assert.ok(Array.isArray(DEFAULT_SLOT_FALLBACKS[s]) && DEFAULT_SLOT_FALLBACKS[s].length > 0, `audio fallback missing ${s}`);
  }
  assert.deepEqual(DEFAULT_SLOT_VARIANTS.baby_hurt, ['baby_hurt_1', 'baby_hurt_2']);

  // 3. 严禁引入 Repentance+ 独占路径
  const allSources = [
    ...manifest.DIRECT_ASSET_MAPPINGS,
    ...manifest.V102_DIRECT_ASSET_MAPPINGS,
    ...manifest.SFX_ASSET_MAPPINGS,
    ...manifest.V102_SFX_ASSET_MAPPINGS,
  ].flatMap((m) => m.sources || []);
  for (const src of allSources) {
    assert.equal(/undefined_teleport|repentance\+|resources-dlc4/i.test(src), false, `forbidden Rep+ path: ${src}`);
  }

  // 4. moms_random_pill 继续保持闲置不接入任何卡牌或药丸效果
  for (const id of cardEffects.ALL_TAROT_CARD_IDS) {
    const eff = cardEffects.getCardEffect(id);
    assert.notEqual(eff.sfx, 'moms_random_pill');
    assert.notEqual(eff.flipSfx, 'moms_random_pill');
  }
  for (const id of pillEffects.ALL_PILL_EFFECT_IDS) {
    const eff = pillEffects.getPillEffect(id);
    assert.notEqual(eff.sfx, 'moms_random_pill');
    assert.notEqual(eff.horseSfx, 'moms_random_pill');
    assert.notEqual(eff.secondarySfx, 'moms_random_pill');
  }

  // 5. 老用户 145 项目录自动检出缺失 18 项扩展素材（不触发 coreMissing 红标）
  const new18Set = new Set([
    ...newDirectTargets,
    ...newSfxSlots.map((s) => `v102/sfx/${s}.wav`),
  ]);
  const legacyStatus = manifest.inspectActiveAssetsStatus((rel) => (new18Set.has(rel) ? null : `/old/${rel}`));
  assert.equal(legacyStatus.coreMissing, false);
  assert.equal(legacyStatus.extendedMissing, true);
  assert.equal(legacyStatus.missingTier, 'extended');
  assert.equal(legacyStatus.missing.length, 18);

  // 6. 老用户缺少新增 13 音效时，AudioManager 优雅回退已有槽位且绝不抛错
  const played = [];
  const mgr = new AudioManager({
    muted: false,
    sfxVolume: 5,
    audioContextFactory: () => null,
    audioFactory: (src) => ({
      src,
      volume: 1,
      paused: true,
      currentTime: 0,
      play() {
        played.push(src);
        return Promise.resolve();
      },
    }),
  });
  mgr.registerAll({
    card_holy: 'card_holy.wav',
    card_unholy: 'card_unholy.wav',
    devil_card: 'devil_card.wav',
    thumbs_down: 'thumbs_down.wav',
    slam: 'slam.wav',
    penny_drop: 'penny_drop.wav',
    d6_roll: 'd6_roll.wav',
    explosion_strong1: 'explosion_strong1.wav',
    defeat_splat: 'defeat_splat.wav',
  });
  for (const slot of ['baby_hurt', ...newSfxSlots]) {
    assert.equal(mgr.play(slot), true, `slot ${slot} must gracefully fall back when missing`);
  }
  assert.ok(played.length >= newSfxSlots.length + 1);

  // 7. 老用户缺少新增贴图时，SpriteLoader 和 Renderer 静默跳过不抛错
  const loader = new SpriteLoader({ imageLoader: async () => null });
  await loader.loadFromBundle({ images: {}, anm2: {} });
  const renderAssets = loader.getRenderAssets();
  assert.equal(renderAssets.bloodstainsImage, null);
  assert.equal(renderAssets.crackTheSkyImage, null);
  assert.equal(renderAssets.giantbookImages.book_of_beast, null);

  const { canvas } = makeMockCanvas();
  const renderer = new rendererMod.Renderer(canvas);
  assert.doesNotThrow(() => {
    renderer.render({
      viewport: { width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 720 },
      assets: renderAssets,
      pet: { x: 400, y: 300, groundX: 400, groundY: 356, scale: 2, visible: true, hurtStainAlpha: 0.9, hurtFlashAlpha: 0.5 },
      fx: {
        giantbook: { active: true, key: 'book_of_beast', elapsedMs: 300, durationMs: 1200 },
        teleportBeams: [{ groundX: 400, groundY: 356, theme: 'gold', phase: 'arrive', ageMs: 120, durationMs: 420 }],
      },
    });
  });
});

test('Batch2B-2: 卡牌细分原版音效、恶魔/女皇 Giantbook、#73/#72/逆位空 sfx 修复与 #34/#38 差异化', () => {
  // 1. 细分音效表精确校验
  const expectedCardSfx = {
    16: 'devil_card',
    71: 'red_lightning_burst',
    20: 'card_superholy',
    18: 'card_superholy',
    73: 'card_superholy',
    6: 'card_choir',
    7: 'card_choir',
    21: 'card_choir',
    14: 'card_death_mix',
    69: 'card_death_mix',
    62: 'black_heart_burst',
    3: 'mom_evil_laugh',
    58: 'mom_evil_laugh',
    15: 'blood_bank_touched',
    72: 'rock_crumble',
    61: 'bone_snap',
    66: 'eden_glitch',
    76: 'eden_glitch',
    65: 'cash_register',
    56: null,
    63: null,
  };
  for (const [idStr, expectedSfx] of Object.entries(expectedCardSfx)) {
    const id = Number(idStr);
    assert.equal(cardEffects.getCardEffect(id).sfx, expectedSfx, `card #${id} sfx mismatch`);
  }

  // 2. 修复 #73 同帧双播 Bug：handler 内部不再调用 playSfx('card_holy') 或 playSfx('card_superholy')
  const sfx73 = [];
  cardEffects.executeCardEffect(73, {
    playSfx: (name) => sfx73.push(name),
    applyTempEffect: () => {},
    spawnParticles: () => {},
    unlockRandomItem: () => {},
    spawnChests: () => {},
    spawnCoin: () => {},
    triggerExpression: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(sfx73.includes('card_holy'), false);
  assert.equal(sfx73.includes('card_superholy'), false);

  // 3. 修复 #72 t=0 重复 slam：handler 仅触发 slam 招式（第 19 帧原生播 slam），t=0 不再额外调 playSfx('slam')
  const sfx72 = [];
  const skills72 = [];
  cardEffects.executeCardEffect(72, {
    playSfx: (name) => sfx72.push(name),
    triggerSkill: (skill) => skills72.push(skill),
    applyTempEffect: () => {},
    spawnShockwave: () => {},
    spawnSmokeAt: () => {},
    spawnRockCrackAt: () => {},
    spawnSpecialDrop: () => {},
    spawnCoin: () => {},
    spawnParticles: () => {},
    triggerExpression: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.deepEqual(skills72, ['slam']);
  assert.equal(sfx72.includes('slam'), false, '#72 must not play duplicate t=0 slam');

  // 4. 修复 app.js 逆位空 sfx 误兜底 devil_card
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.equal(
    /else\s+if\s*\(\s*pickedCard\.reversed\s*\)\s*\{\s*audioManager\.play\(\s*['"]devil_card['"]/.test(appSrc),
    false,
    'app.js must NOT force devil_card fallback for reverse cards with empty sfx'
  );

  // 5. Giantbook 4 张卡牌精确触发 + 居中渲染
  const expectedGiantbooks = {
    16: 'book_of_beast',
    71: 'book_of_beast',
    4: 'what_a_night',
    59: 'morning_sun',
  };
  for (const [idStr, expectedKey] of Object.entries(expectedGiantbooks)) {
    const id = Number(idStr);
    assert.equal(cardEffects.getCardEffect(id).giantbook, expectedKey);
    const shown = [];
    cardEffects.executeCardEffect(id, {
      showGiantbook: (key, opts) => shown.push({ key, opts }),
      applyTempEffect: () => {},
      triggerSkill: () => {},
      triggerExpression: () => {},
      spawnSmoke: () => {},
      spawnParticles: () => {},
      fireTears: () => {},
      schedule: () => {},
    });
    assert.equal(shown.length, 1);
    assert.equal(shown[0].key, expectedKey);
    assert.ok(shown[0].opts.durationMs >= 1100 && shown[0].opts.durationMs <= 1300);
  }

  // 渲染 Giantbook 时调用 drawImage 居中绘制
  const { canvas, ops } = makeMockCanvas();
  const renderer = new rendererMod.Renderer(canvas);
  const fakeGiantbookImg = { complete: true, naturalWidth: 128, naturalHeight: 128 };
  renderer.render({
    viewport: { width: 1280, height: 720 },
    workArea: { x: 0, y: 0, width: 1280, height: 720 },
    assets: { giantbookImages: { book_of_beast: fakeGiantbookImg } },
    fx: { giantbook: { active: true, key: 'book_of_beast', elapsedMs: 360, durationMs: 1200 } },
  });
  assert.ok(ops.some((o) => o.op === 'drawImage' && o.img === fakeGiantbookImg), 'Giantbook must render when image is loaded');

  // 6. 拆开 #34 大量滋生！ 与 #38 好朋友一辈子！
  const log34 = { companions: [], sfx: [], smokes: 0 };
  const res34 = pillEffects.executePillEffect(34, {
    rng: () => 0.7, // 2 poops
    spawnCompanion: (kind, opts) => log34.companions.push({ kind, opts }),
    playSfx: (name) => log34.sfx.push(name),
    spawnSmoke: () => {
      log34.smokes += 1;
    },
    spawnParticles: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(res34.ok, true);
  assert.equal(log34.companions.filter((c) => c.kind === 'poop').length, 2);
  assert.equal(
    log34.companions.filter((c) => c.kind === 'blue_spider' && c.opts.behavior === 'follow_cursor').length,
    3
  );
  assert.equal(log34.companions.filter((c) => c.kind === 'attack_fly').length, 0);
  assert.ok(log34.sfx.includes('smoke_01'));
  assert.ok(log34.smokes >= 1);

  const log38 = { companions: [] };
  pillEffects.executePillEffect(38, {
    spawnCompanion: (kind, opts) => log38.companions.push({ kind, opts }),
    playSfx: () => {},
    spawnParticles: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(log38.companions.length, 3);
  assert.ok(log38.companions.every((c) => c.kind === 'attack_fly'));
});

test('Batch2B-3: 痛哭脸 hurt_cry 帧注册、炸飞/#4 帧级覆写、source-atop 身上血迹与全量受伤场景零笑脸', () => {
  // 1. hurt_cry 精确映射 (384, 256, 64, 64)，在 MICRO_EXPRESSION_IDS 中但绝不进待机随机池
  const hurtSpec = IDLE_MICRO_EXPRESSIONS.boss.hurt_cry;
  assert.ok(hurtSpec);
  assert.deepEqual(hurtSpec.frames[0], { xCrop: 384, yCrop: 256, width: 64, height: 64 });
  assert.ok(MICRO_EXPRESSION_IDS.includes('hurt_cry'));
  assert.equal(IDLE_ACTION_POOL_IDS.includes('hurt_cry'), false);
  assert.equal(DEFAULT_IDLE_ACTIONS_CONFIG.pool.includes('hurt_cry'), false);
  assert.equal(HAPPY_ANIM_CONFIG.pool.includes('hurt_cry'), false);

  // 2. triggerDerivedExpression('hurt_cry') 不回退为 happy_giggle
  const bus = new EventBus();
  const bossAnm2 = parseAnm2Xml(BOSS_XML);
  const sm = new PetStateMachine({
    eventBus: bus,
    anm2Data: bossAnm2,
    enableSkills: true,
    getAnchor: () => ({ x: 400, y: 300 }),
  });
  assert.equal(sm.triggerDerivedExpression('hurt_cry', 1800), true);
  assert.equal(sm.getAnimationState().faceOverride.id, 'hurt_cry');
  assert.equal(sm.getMicroExpression().id, 'hurt_cry');

  // 3. 炸弹炸飞（isBombKnockback）与 #4 爆炸性腹泻（forceHurtFace）在非 idle bounce 态保持帧级痛哭脸覆写
  const bossDef = DEFAULT_SKINS_MANIFEST.skins[0];
  sm.triggerBombKnockback({ bombX: 350, bombY: 300, durationMs: 1400 }, 1000);
  assert.equal(sm.getState(), 'bounce');
  const knockAnim = sm.getAnimationState();
  assert.equal(knockAnim.faceOverride.id, 'hurt_cry');
  const knockFrame = sampleSkinFrameFromData(bossDef, bossAnm2, null, knockAnim.name, knockAnim.tick, {
    movingUp: knockAnim.movingUp,
    microExpression: knockAnim.microExpression,
    faceOverride: knockAnim.faceOverride,
  });
  assert.equal(knockFrame.xCrop, 384);
  assert.equal(knockFrame.yCrop, 256);
  assert.equal(knockFrame.microExpressionId, 'hurt_cry');

  sm.interrupt('reset', 2000);
  sm.triggerPillSkill('bounce', { durationMs: 3200, forceHurtFace: true }, 2100);
  assert.equal(sm.getState(), 'bounce');
  const diarrheaAnim = sm.getAnimationState();
  assert.equal(diarrheaAnim.faceOverride.id, 'hurt_cry');
  const diarrheaFrame = sampleSkinFrameFromData(bossDef, bossAnm2, null, diarrheaAnim.name, diarrheaAnim.tick, {
    movingUp: diarrheaAnim.movingUp,
    microExpression: diarrheaAnim.microExpression,
    faceOverride: diarrheaAnim.faceOverride,
  });
  assert.equal(diarrheaFrame.xCrop, 384);
  assert.equal(diarrheaFrame.yCrop, 256);

  // 4. renderer._drawPet 内部在绘制精灵后且 ctx.restore() 前使用 source-atop 贴身裁切血迹
  const rendererSrc = fs.readFileSync(path.join(ROOT, 'src', 'engine', 'renderer.js'), 'utf8');
  assert.match(rendererSrc, /sctx\.globalCompositeOperation\s*=\s*['"]source-atop['"]/);
  assert.match(rendererSrc, /assets\.bloodstainsImage/);

  // 5. 全量受伤/扣状态位点零笑脸核验
  const forbiddenSmileIds = new Set(['happy_giggle', 'squint_smile', 'happy_tilt']);
  const checkCardHurt = (cardId) => {
    const exprs = [];
    const hurts = [];
    cardEffects.executeCardEffect(cardId, {
      triggerExpression: (id) => exprs.push(id),
      triggerHurtFeedback: (opts) => hurts.push(opts),
      applyTempEffect: () => {},
      spawnBloodStain: () => {},
      consumePetStatus: () => {},
      spawnParticles: () => {},
      unlockRandomItem: () => {},
      spawnCoin: () => {},
      schedule: (_ms, fn) => fn(),
    });
    assert.ok(exprs.includes('hurt_cry'), `card #${cardId} must trigger hurt_cry`);
    assert.ok(exprs.every((e) => !forbiddenSmileIds.has(e)), `card #${cardId} must never smile`);
    assert.ok(hurts.length >= 1 && hurts[0].spawnStain === true && hurts[0].playSfx === true);
  };
  checkCardHurt(15);
  checkCardHurt(62);

  const checkPillHurt = (pillId, opts = {}) => {
    const exprs = [];
    const hurts = [];
    const skills = [];
    pillEffects.executePillEffect(pillId, {
      getMood: () => (opts.mood !== undefined ? opts.mood : 80),
      triggerExpression: (id) => exprs.push(id),
      triggerHurtFeedback: (o) => hurts.push(o),
      triggerSkill: (skill, o) => skills.push({ skill, opts: o }),
      applyTempEffect: () => {},
      spawnBloodStain: () => {},
      spawnSpecialDrop: () => {},
      spawnBomb: () => {},
      spawnParticles: () => {},
      playSfx: () => {},
      schedule: (_ms, fn) => fn(),
    });
    return { exprs, hurts, skills };
  };

  // #4 爆炸性腹泻
  const p4 = checkPillHurt(4);
  assert.equal(p4.skills[0].opts.forceHurtFace, true);
  assert.ok(p4.exprs.includes('hurt_cry'));
  assert.ok(p4.exprs.every((e) => !forbiddenSmileIds.has(e)));

  // #21 呕血
  const p21 = checkPillHurt(21);
  assert.ok(p21.exprs.includes('hurt_cry'));
  assert.ok(p21.hurts.length >= 1 && p21.hurts[0].spawnStain === true);

  // #1 过激幻觉（常规分支痛哭 + 血迹；mood <= 25 反转彩蛋保留）
  const p1Normal = checkPillHurt(1, { mood: 75 });
  assert.ok(p1Normal.exprs.includes('hurt_cry'));
  assert.ok(p1Normal.hurts.length >= 1 && p1Normal.hurts[0].spawnStain === true);
  assert.ok(p1Normal.exprs.every((e) => !forbiddenSmileIds.has(e)));

  const p1Reversal = checkPillHurt(1, { mood: 20 });
  assert.ok(p1Reversal.exprs.includes('happy_giggle'), '#1 mood <= 25 reversal easter egg must remain intact');

  // #6 体力下降（hurt_cry + 轻度受击反馈）、#29 成瘾！、#22 麻痹
  const p6 = checkPillHurt(6);
  assert.ok(p6.exprs.includes('hurt_cry'));
  assert.ok(p6.hurts.length >= 1 && p6.hurts[0].intensity === 'light');
  assert.ok(checkPillHurt(29).exprs.includes('hurt_cry'));
  assert.ok(checkPillHurt(22).exprs.includes('hurt_cry'));
});

test('Batch2B-4: 全部传送类卡牌与药丸统一垂直光柱与 pill_teleport，#77 严格保留钻洞烟雾', () => {
  // 1. 传送卡牌光柱主题核验（Batch 2C 8 类房间语义分色）
  const cardTeleportExpectations = [
    { id: 1, mode: 'center', theme: 'holy_white' },
    { id: 5, mode: 'top_center', theme: 'boss_crimson' },
    { id: 10, mode: 'bottom_right', theme: 'shop_amber' },
    { id: 18, mode: 'top_left', theme: 'treasure_gold' },
    { id: 19, mode: 'edge_corner', theme: 'moon_blue', hasDepart: true },
    { id: 60, mode: 'center', theme: 'boss_crimson', hasDepart: true, keepsSlam: true },
    { id: 74, mode: 'farthest_corner', theme: 'red_secret' },
  ];
  for (const spec of cardTeleportExpectations) {
    const teleports = [];
    const beams = [];
    const skills = [];
    let descended = 0;
    cardEffects.executeCardEffect(spec.id, {
      teleport: (mode, opts) => teleports.push({ mode, opts }),
      spawnTeleportBeam: (opts) => beams.push(opts),
      triggerSkill: (skill) => skills.push(skill),
      playIntroDescend: () => {
        descended += 1;
      },
      applyTempEffect: () => {},
      spawnParticles: () => {},
      spawnSmoke: () => {},
      spawnCoin: () => {},
      unlockRandomItem: () => {},
      triggerExpression: () => {},
      schedule: (_ms, fn) => fn(),
    });
    assert.equal(teleports.length, 1, `card #${spec.id} must teleport once`);
    assert.equal(teleports[0].mode, spec.mode);
    assert.equal(teleports[0].opts.beamTheme, spec.theme);
    if (spec.hasDepart) {
      assert.equal(beams.length, 1);
      assert.equal(beams[0].phase, 'depart');
      assert.equal(beams[0].theme, spec.theme);
      assert.equal(beams[0].playTeleportSfx, true);
    } else {
      assert.equal(teleports[0].opts.playTeleportSfx, true);
    }
    if (spec.keepsSlam) {
      assert.equal(descended, 1);
      assert.ok(skills.includes('slam'));
    }
  }

  // 2. #66 命运之轮？命中 teleport 分支时触发光柱 + pill_teleport
  const tp66 = [];
  const res66 = cardEffects.executeCardEffect(66, {
    rng: () => 0.99, // selects 'teleport' as first pick from ['grow', 'shrink', 'flipY', 'hue_shift', 'teleport']
    teleport: (mode, opts) => tp66.push({ mode, opts }),
    applyTempEffect: () => {},
    spawnParticles: () => {},
  });
  assert.ok(res66.pickedMods.includes('teleport'));
  assert.equal(tp66.length, 1);
  assert.equal(tp66[0].opts.beamTheme, 'glitch_violet');
  assert.equal(tp66[0].opts.playTeleportSfx, true);

  // 3. 药丸 #19 传送胶囊 & #31 ???（含 #49 实验性胶囊继承）
  const tp19 = [];
  const sfx19 = [];
  pillEffects.executePillEffect(19, {
    teleport: (mode, opts) => tp19.push({ mode, opts }),
    playSfx: (n) => sfx19.push(n),
    spawnShockwave: () => {},
    applyTempEffect: () => {},
    triggerExpression: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(tp19.length, 1);
  assert.equal(tp19[0].opts.beamTheme, 'ice_blue');
  assert.ok(sfx19.includes('pill_teleport'));

  const tp31 = [];
  const sfx31 = [];
  pillEffects.executePillEffect(31, {
    teleport: (mode, opts) => tp31.push({ mode, opts }),
    playSfx: (n) => sfx31.push(n),
    applyTempEffect: () => {},
    spawnParticles: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(tp31.length, 3);
  assert.ok(tp31.every((t) => t.mode === 'short_random' && t.opts.shortBeam === true && t.opts.beamTheme === 'ice_blue'));
  assert.ok(sfx31.includes('pill_teleport'));

  // 4. 明确例外：#77 XXI - 世界？严格保留钻洞烟雾，禁用光柱与 pill_teleport
  const tp77 = [];
  const beams77 = [];
  const sfx77 = [];
  let smokes77 = 0;
  cardEffects.executeCardEffect(77, {
    teleport: (mode, opts) => tp77.push({ mode, opts }),
    spawnTeleportBeam: (opts) => beams77.push(opts),
    playSfx: (n) => sfx77.push(n),
    applyTempEffect: () => {},
    spawnSmoke: () => {
      smokes77 += 1;
    },
    spawnCoin: () => {},
    schedule: (_ms, fn) => fn(),
  });
  assert.equal(tp77.length, 1);
  assert.equal(tp77[0].mode, 'opposite_half_random');
  assert.equal(tp77[0].opts.beam, false);
  assert.equal(tp77[0].opts.playTeleportSfx, false);
  assert.equal(beams77.length, 0);
  assert.equal(sfx77.includes('pill_teleport'), false);
  assert.equal(smokes77, 2);

  // 5. 渲染器垂直光柱底端严格锚定 groundX / groundY（阴影层光晕 + _drawPet 后光柱本体）
  const { canvas, ops } = makeMockCanvas();
  const renderer = new rendererMod.Renderer(canvas);
  const fakeBeamImg = { complete: true, naturalWidth: 256, naturalHeight: 256 };
  const fakeStarImg = { complete: true, naturalWidth: 32, naturalHeight: 32 };
  renderer.render({
    viewport: { width: 1280, height: 720 },
    assets: { crackTheSkyImage: fakeBeamImg, starFlashImage: fakeStarImg },
    pet: { x: 400, y: 300, groundX: 400, groundY: 356, scale: 2, visible: true },
    fx: {
      teleportBeams: [{ groundX: 400, groundY: 356, theme: 'crimson', phase: 'arrive', ageMs: 140, durationMs: 440 }],
    },
  });
  const glowOp = ops.find((o) => o.op === 'ellipse' && o.x === 400 && o.y === 356);
  const beamDrawOp = ops.find((o) => o.op === 'drawImage' && o.img === fakeBeamImg);
  const starDrawOp = ops.find((o) => o.op === 'drawImage' && o.img === fakeStarImg);
  assert.ok(glowOp, 'ground glow must be anchored at (groundX, groundY)');
  assert.ok(beamDrawOp, 'crackthesky beam must draw');
  assert.equal(beamDrawOp.args[5] + beamDrawOp.args[7], 356, 'beam bottom must align strictly with groundY');
  assert.ok(starDrawOp, 'starflash must draw at beam base');
});

test('Batch2B-5: #65 倒隐者完整重做（删 1–2 件道具保护 #416、0 道具兜底、"-" 羊皮纸、36 槽扩容散落与 vacuum 吸回入账）', () => {
  // 1. basement.removeRandomCollectedItems 保护 #416 深口袋与边界情况
  const stateWithDeepPockets = basement.sanitizeBasementState({
    collected_item_ids: [1, 105, 416],
  });
  const r2 = basement.removeRandomCollectedItems(stateWithDeepPockets, {
    minCount: 1,
    maxCount: 2,
    excludeIds: [416],
    rng: () => 0.99, // picks maxCount=2
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.removedCount, 2);
  assert.equal(r2.removedIds.includes(416), false, '#416 Deep Pockets MUST NEVER be removed');
  assert.deepEqual(r2.basement.collected_item_ids, [416]);

  // 仅剩 1 件可删道具 + #416 时，仅删 1 件
  const stateOneRemovable = basement.sanitizeBasementState({
    collected_item_ids: [5, 416],
  });
  const r1 = basement.removeRandomCollectedItems(stateOneRemovable, {
    minCount: 1,
    maxCount: 2,
    excludeIds: [416],
    rng: () => 0.99,
  });
  assert.equal(r1.removedCount, 1);
  assert.deepEqual(r1.removedIds, [5]);
  assert.deepEqual(r1.basement.collected_item_ids, [416]);

  // 0 件可删道具（仅剩 #416 或全空）时安全返回 removedCount: 0
  const r0 = basement.removeRandomCollectedItems(
    basement.sanitizeBasementState({ collected_item_ids: [416] }),
    { minCount: 1, maxCount: 2, excludeIds: [416] }
  );
  assert.equal(r0.removedCount, 0);
  assert.deepEqual(r0.removedIds, []);
  assert.deepEqual(r0.basement.collected_item_ids, [416]);

  // 2. main.js handleRemoveRandomItemsInMain dryRun 校验
  const mainRes = mainExports.handleRemoveRandomItemsInMain(
    { minCount: 1, maxCount: 2, excludeIds: [416] },
    {
      dryRun: true,
      rng: () => 0.99,
      config: {
        basement: { collected_item_ids: [1, 2, 416] },
        economy: { coins: 120, has_deep_pockets: true },
      },
    }
  );
  assert.equal(mainRes.ok, true);
  assert.equal(mainRes.removedCount, 2);
  assert.equal(mainRes.removedIds.includes(416), false);
  assert.equal(mainRes.removedItems.length, 2);

  // 3. "-" 号道具羊皮纸布局兼容 "/^[+-]\\s*/"
  const minusLayout = rendererMod.computeItemUnlockBannerLayout(
    {
      text: '- 悲伤洋葱',
      itemIcon: { id: 1, nameZh: '悲伤洋葱', prefix: '-' },
    },
    null
  );
  assert.equal(minusLayout.prefixStr, '-');
  assert.equal(minusLayout.nameStr, '悲伤洋葱');
  assert.ok(minusLayout.boxW >= 88);

  const minusFromTextOnly = rendererMod.computeItemUnlockBannerLayout(
    { text: '- 豆奶', itemIcon: { id: 330 } },
    null
  );
  assert.equal(minusFromTextOnly.prefixStr, '-');
  assert.equal(minusFromTextOnly.nameStr, '豆奶');

  // 4. CoinPool 36 槽扩容：常规掉落仍严格守 12 枚上限；倒隐者 25 枚 autoVacuum 硬币不进入 getHitTargets，且 vacuum 阶段吸回并统计准确入账
  const bus = new EventBus();
  const sfxEvents = [];
  const completeEvents = [];
  bus.on('audio:play', (ev) => sfxEvents.push(ev));
  bus.on('coin:vacuum_complete', (ev) => completeEvents.push(ev));

  const pool = new CoinPool({ eventBus: bus, random: () => 0.5 });
  assert.equal(pool.getMaxCoins(), 12);
  assert.equal(pool.getPoolCapacity(), 36);
  assert.equal(POOL_STORAGE_CAPACITY, 36);

  // 常规掉落 15 枚 -> 严格保持 12 枚上限，淘汰 3 枚
  for (let i = 0; i < 15; i += 1) {
    pool.spawnCoin({ kind: 'penny', originX: 300 + i * 5, originY: 300, source: 'slam' });
  }
  assert.equal(pool.getActiveCoinCount(), 12);
  assert.equal(pool.getRecycledCount(), 3);
  pool.clear();

  // 倒隐者爆发 25 枚 autoVacuum 硬币 -> 全部成功生成，且 getHitTargets() 为 0（零桌面命中圆激增）
  const batchId = pool.nextVacuumBatchId();
  for (let i = 0; i < 25; i += 1) {
    const slot = pool.spawnCoin({
      kind: 'penny',
      originX: 400,
      originY: 300,
      targetX: 200 + (i % 5) * 80,
      targetY: 200 + Math.floor(i / 5) * 60,
      autoVacuum: true,
      vacuumBatchId: batchId,
      muteDropSfx: i % 4 !== 0,
      fromCard: true,
    });
    assert.ok(slot, `coin #${i} must spawn in 36-slot pool`);
  }
  assert.equal(pool.getAutoVacuumCoinCount(), 25);
  assert.equal(pool.getHitTargets().length, 0, 'autoVacuum coins MUST NOT enter getHitTargets()');

  // 推进落地并启动 vacuum 吸附
  let simNow = 1000;
  for (let step = 0; step < 30; step += 1) {
    simNow += 40;
    pool.update(40, simNow);
  }
  assert.equal(pool.getHitTargets().length, 0);

  let callbackSummary = null;
  const vac = pool.startVacuum({
    batchId,
    targetX: 400,
    targetY: 292,
    staggerMs: 52,
    durationMs: 380,
    onComplete: (summary) => {
      callbackSummary = summary;
    },
  });
  assert.equal(vac.started, true);
  assert.equal(vac.count, 25);

  // 推进直至全部 25 枚吸回完成
  const pickupTimes = [];
  bus.on('audio:play', (ev) => {
    if (ev.name === 'penny_pickup') pickupTimes.push(ev);
  });
  for (let step = 0; step < 80; step += 1) {
    simNow += 30;
    pool.update(30, simNow, { vacuumTarget: { x: 400, y: 292 } });
  }
  assert.equal(pool.getAutoVacuumCoinCount(), 0);
  assert.equal(completeEvents.length, 1);
  assert.equal(completeEvents[0].totalCoins, 25);
  assert.equal(completeEvents[0].totalValue, 25);
  assert.deepEqual(callbackSummary, completeEvents[0]);
  assert.ok(pickupTimes.length >= 15, 'vacuum must trigger dense rhythmic penny_pickup sounds');
  assert.ok(pickupTimes.every((ev) => ev.volumeScale < 0.7), 'vacuum penny_pickup must attenuate volumeScale against clipping');
});
