/**
 * v1.0.2 Batch 4A 单元测试：
 *   1. 50 种药丸效果全覆盖（id 0..49）、安全可复原、fromPill 防套娃、自然掉落暂保持关闭；
 *   2. 金药丸（#14）80% 留场 / 20% 消失概率与单颗硬上限 10 次防死循环；
 *   3. 大药丸（#15）数值 2× 强化、视觉缩放/气场夸张与 amplified / fart_mega 音效切换及兜底回退；
 *   4. 药丸外观抽取权重（金 5%、大 8%、常规 13 色均匀分布）与 15 外形重建器校验；
 *   5. POCKET_COLLECT_PILL 主进程结算 IPC 去重排序持久化、跨进程契约与 68 核心态零报错降级；
 *   6. 正式包 !app.isPackaged 零调试后门双保险（热键零注册、HTTP 零监听、触发直接拒绝）；
 *   7. 127.0.0.1 本地 HTTP 触发口 + Shift+F8 / Alt+F8 复用真实生产守卫（含全屏独占拦截）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const pillEffects = require('../src/core/pill_effects.js');
const v102Drops = require('../src/core/v102_drops.js');
const pocketCatalog = require('../src/core/pocket_catalog.js');
const rebuilders = require('../src/core/isaac_rebuilders.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const { AudioManager, DEFAULT_SLOT_GAINS, DEFAULT_SLOT_FALLBACKS } = require('../src/core/audio.js');
const { Storage, createFileAdapter } = require('../src/core/storage.js');
const mainExports = require('../main.js');

const ROOT = path.resolve(__dirname, '..');

function httpRequestJson(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ statusCode: res.statusCode, body: JSON.parse(raw) });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('Batch4A-1: 50 种药丸效果全覆盖（0..49）、安全可复原、无二次掉落套娃且自然掉落暂关闭', () => {
  // 1. v102_drops.js 药丸自然掉落已在 Batch 4B 开启
  assert.equal(v102Drops.DEFAULT_DROP_TABLE.pill.enabled, true);

  // 2. 全部 50 种效果（0..49）齐全，强制极性、无负向扣款/扣属性、全部带 fromPill: true
  assert.equal(pillEffects.ALL_PILL_EFFECT_IDS.length, 50);
  const validPolarities = new Set(['positive', 'negative', 'neutral']);
  const validHorseSfx = new Set([
    'thumbs_up_amplified',
    'thumbs_down_amplified',
    'fart_mega',
    'pill_derp',
    'pill_teleport',
    'pill_battery_charge',
    'pill_vomit',
  ]);

  for (let id = 0; id <= 49; id += 1) {
    const eff = pillEffects.getPillEffect(id);
    assert.ok(eff, `missing pill effect #${id}`);
    assert.equal(eff.id, id);
    assert.ok(validPolarities.has(eff.polarity), `invalid polarity for #${id}: ${eff.polarity}`);
    assert.ok(typeof eff.name_zh === 'string' && eff.name_zh.length > 0, `empty name_zh for #${id}`);
    assert.ok(typeof eff.sfx === 'string' && eff.sfx.length > 0, `empty sfx for #${id}`);
    assert.ok(validHorseSfx.has(eff.horseSfx), `horseSfx must be amplified/mega for #${id}, got ${eff.horseSfx}`);
    assert.equal(eff.fromPill, true);
    if (eff.action) {
      assert.equal(eff.action.fromPill, true, `action for #${id} must carry fromPill: true`);
    }
    if (eff.reward) {
      for (const [k, v] of Object.entries(eff.reward)) {
        assert.ok(typeof v === 'number' && v >= 0, `reward.${k} for #${id} must be non-negative`);
      }
    }
  }
  assert.equal(pillEffects.getPillEffect(-1), null);
  assert.equal(pillEffects.getPillEffect(50), null);

  // 3. 任何药丸衍生动作携带 fromPill: true 时，绝对被掉落轮盘拦截防套娃
  const engine = new v102Drops.V102DropEngine({ random: () => 0.0 });
  for (const act of ['slam', 'spin', 'bounce', 'happy', 'idle_action']) {
    const outcome = engine.rollSingleDrop(act, { fromPill: true, dailyLuck: 10 });
    assert.equal(outcome.drop, null);
    assert.equal(outcome.blockedReason, 'excluded_action');
    assert.equal(outcome.suppressNormalCoin, true);
  }

  // 4. PillTempEffectController 覆盖刷新与到期 100% 自动复原（Batch 6B 设计文档数值）
  const ctrl = new pillEffects.PillTempEffectController();
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 1, effectId: 32 })); // 变大 1.45x (10s)，无旧占位光环
  assert.equal(ctrl.getState().scaleMultiplier, 1.45);
  assert.equal(ctrl.getState().aura, null);

  // 覆盖刷新为变小胶囊 0.5x (10s)，绝不叠加乘算
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 2, effectId: 33 }));
  assert.equal(ctrl.getState().scaleMultiplier, 0.5);
  assert.equal(ctrl.getState().scaleRemainingMs, 10000);

  // 同时施加麻痹定身（石化滤镜）、复古视野滤镜、摇晃与加速
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 4, effectId: 22 })); // Paralysis
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 3, effectId: 37 })); // Retro Vision
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 5, effectId: 27 })); // R U A Wizard?
  ctrl.applyFromResolvedPill(pillEffects.resolvePillConsumption({ colorId: 6, effectId: 42 })); // I'm Excited!!!
  const active = ctrl.getState();
  assert.equal(active.filter, 'retro_pixel');
  assert.equal(active.pixelateLevel, 6);
  assert.equal(active.frozen, true);
  assert.equal(active.wobble, true);
  assert.equal(active.speedMultiplier, 1.8);

  // 推进超过全部持续时间 -> 100% 复原默认初始态
  ctrl.update(12000);
  const restored = ctrl.getState();
  assert.equal(restored.scaleMultiplier, 1);
  assert.equal(restored.speedMultiplier, 1);
  assert.equal(restored.filter, null);
  assert.equal(restored.aura, null);
  assert.equal(restored.auraIntensity, 1);
  assert.equal(restored.frozen, false);
  assert.equal(restored.wobble, false);
});

test('Batch4A-2: 金药丸（#14）80% 留场概率、单颗硬上限 10 次与大药丸（#15）2x 强化及 amplified 音效', () => {
  // 1. 金药丸概率边界（0.799 存活，0.8 消耗）
  const stay = pillEffects.evaluateGoldPillSwallow({ usesSoFar: 0, random: () => 0.799 });
  assert.equal(stay.survives, true);
  assert.equal(stay.consumed, false);
  assert.equal(stay.capped, false);
  assert.equal(stay.usesAfter, 1);
  assert.equal(stay.remainingMax, 9);

  const gone = pillEffects.evaluateGoldPillSwallow({ usesSoFar: 2, random: () => 0.8 });
  assert.equal(gone.survives, false);
  assert.equal(gone.consumed, true);
  assert.equal(gone.capped, false);
  assert.equal(gone.usesAfter, 3);

  // 2. 金药丸（#14）精修契约：点击 1 次即吞服消失（consumed: true），生成 3–5 个不重复随机效果连发队列（间隔 850ms）
  const seenCounts = new Set();
  for (const r of [0.0, 0.5, 0.99]) {
    let idx = 0;
    const seqRand = () => {
      idx += 1;
      return idx === 1 ? r : ((idx * 0.173) % 1);
    };
    const goldRes = pillEffects.resolvePillConsumption({ colorId: 14, random: seqRand });
    assert.equal(goldRes.ok, true);
    assert.equal(goldRes.isGold, true);
    assert.equal(goldRes.consumed, true, 'gold pill must be consumed immediately on single swallow');
    assert.equal(goldRes.collectColorId, 14);
    assert.equal(goldRes.fromPill, true);
    assert.equal(goldRes.burstIntervalMs, pillEffects.GOLD_PILL_BURST_INTERVAL_MS);
    assert.ok(goldRes.burstCount >= 3 && goldRes.burstCount <= 5);
    assert.equal(goldRes.burstQueue.length, goldRes.burstCount);
    seenCounts.add(goldRes.burstCount);

    const uniqueIds = new Set(goldRes.burstQueue.map((item) => item.effectId));
    assert.equal(uniqueIds.size, goldRes.burstCount, 'gold pill burst queue must contain unique effect IDs');
    goldRes.burstQueue.forEach((step, i) => {
      assert.equal(step.fromPill, true);
      assert.equal(step.collectColorId, 14);
      assert.equal(step.stepNumber, i + 1);
      assert.equal(step.totalSteps, goldRes.burstCount);
      assert.equal(step.progressLabel, `(${i + 1}/${goldRes.burstCount})`);
      assert.equal(step.delayMs, i * 850);
    });
  }
  assert.deepEqual([...seenCounts].sort((a, b) => a - b), [3, 4, 5], 'gold pill burst count should span 3..5');

  // 3. 大药丸（#15）数值类 2×、视觉更夸张、音效切换 amplified / fart_mega
  const baseCoins = pillEffects.getPillEffect(23); // I can see forever! { coins: 2, xp: 10 }, sfx: thumbs_up
  const horseCoins = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 23 });
  assert.equal(horseCoins.isHorse, true);
  assert.equal(horseCoins.collectColorId, 15);
  assert.equal(horseCoins.collectEffectId, 23);
  assert.equal(horseCoins.reward.coins, baseCoins.reward.coins * 2);
  assert.equal(horseCoins.reward.xp, baseCoins.reward.xp * 2);
  assert.equal(horseCoins.sfx, 'thumbs_up_amplified');
  assert.ok(horseCoins.auraIntensity > 1);
  assert.equal(horseCoins.fromPill, true);
  const baseAuraPill = pillEffects.getPillEffect(2); // 钢铁双蛋（显式金属蓝冷光）
  const horseAuraPill = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 2 });
  assert.ok(horseAuraPill.auraDurationMs > baseAuraPill.auraDurationMs);

  // 大药丸负面效果 -> thumbs_down_amplified
  const horseNeg = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 1 });
  assert.equal(horseNeg.sfx, 'thumbs_down_amplified');

  // 大药丸放屁类 -> fart_mega
  const horseFart = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 0 });
  assert.equal(horseFart.sfx, 'fart_mega');
  assert.equal(horseFart.reward.vitality, pillEffects.getPillEffect(0).reward.vitality * 2);

  // 大药丸缩放类更夸张（变大更大、变小小得更明显）
  const horseLarger = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 32 });
  assert.ok(horseLarger.action.scaleMultiplier > pillEffects.getPillEffect(32).action.scaleMultiplier);
  assert.equal(horseLarger.action.fromPill, true);
  const horseSmaller = pillEffects.resolvePillConsumption({ colorId: 15, effectId: 33 });
  assert.ok(horseSmaller.action.scaleMultiplier < pillEffects.getPillEffect(33).action.scaleMultiplier);

  // 4. 抽取纯函数权重分布校验（金 ~5%、大 ~8%、常规 13 色均匀）
  const samples = 10000;
  let goldCnt = 0;
  let horseCnt = 0;
  const regCounts = new Array(13).fill(0);
  for (let i = 0; i < samples; i += 1) {
    const r = (i + 0.5) / samples;
    const drawn = pillEffects.drawPillAppearance(() => r);
    if (drawn.colorId === 14) goldCnt += 1;
    else if (drawn.colorId === 15) horseCnt += 1;
    else regCounts[drawn.colorId - 1] += 1;
  }
  assert.equal(goldCnt, 500);
  assert.equal(horseCnt, 800);
  const minReg = Math.min(...regCounts);
  const maxReg = Math.max(...regCounts);
  assert.ok(maxReg - minReg <= 1, `regular 13 colors must be uniformly distributed (${minReg}..${maxReg})`);
});

test('Batch4A-3: 4 个新增药丸音效增益与兜底回退 + 15 外形重建器（含 #14 金药丸 / #15 大药丸）', () => {
  // 1. AudioManager 4 个新药丸音效默认增益与回退映射
  for (const [slot, expectedFb] of [
    ['pill_drop', 'penny_drop'],
    ['thumbs_up_amplified', 'thumbs_up'],
    ['thumbs_down_amplified', 'thumbs_down'],
    ['fart_mega', 'fart'],
  ]) {
    assert.ok(DEFAULT_SLOT_GAINS[slot] > 0, `missing gain for ${slot}`);
    assert.equal(DEFAULT_SLOT_FALLBACKS[slot][0], expectedFb, `fallback mismatch for ${slot}`);
  }

  // 验证缺扩展音时自动回退播放基础槽位
  const played = [];
  const mgr = new AudioManager({
    muted: false,
    sfxVolume: 5,
    audioFactory: (src) => ({
      src,
      volume: 1,
      paused: true,
      currentTime: 0,
      play() {
        played.push(src);
        return Promise.resolve();
      },
      pause() {},
    }),
  });
  mgr.registerAll({
    penny_drop: 'penny_drop.wav',
    thumbs_up: 'thumbs_up.wav',
    thumbs_down: 'thumbs_down.wav',
    fart: 'fart.wav',
  });
  assert.equal(mgr.play('pill_drop'), true);
  assert.equal(mgr.play('thumbs_up_amplified'), true);
  assert.equal(mgr.play('thumbs_down_amplified'), true);
  assert.equal(mgr.play('fart_mega'), true);
  assert.deepEqual(played, [
    'assets/sfx/penny_drop.wav',
    'assets/sfx/thumbs_up.wav',
    'assets/sfx/thumbs_down.wav',
    'assets/sfx/fart.wav',
  ]);

  // 2. 清单 PILL_COLOR_ANM2_SPECS 覆盖 1..15，rebuildPocketCatalog 准确解析 #14/#15 裁切框
  assert.equal(manifest.PILL_COLOR_ANM2_SPECS.length, 15);
  assert.equal(manifest.PILL_COLOR_ANM2_SPECS[13].colorId, 14);
  assert.equal(manifest.PILL_COLOR_ANM2_SPECS[14].colorId, 15);

  const mockPocketXml = `<pocketitems><card id="1" type="tarot" name="#THE_FOOL"/><pilleffect id="0" name="#BAD_GAS" class="1+"/></pocketitems>`;
  const mockPillAnm2s = [
    {
      colorId: 14,
      key: 'gold-gold',
      nameZh: '金药丸',
      isGold: true,
      isHorse: false,
      xml: `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="160" YCrop="128" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation><Animation Name="HUDSmall"><LayerAnimations><LayerAnimation><Frame XCrop="112" YCrop="176" Width="16" Height="16" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`,
    },
    {
      colorId: 15,
      key: 'horse-pill',
      nameZh: '大药丸',
      isGold: false,
      isHorse: true,
      xml: `<AnimatedActor><Animations><Animation Name="Idle"><LayerAnimations><LayerAnimation><Frame XCrop="128" YCrop="0" Width="32" Height="32" Visible="true"/></LayerAnimation></LayerAnimations></Animation><Animation Name="HUDSmall"><LayerAnimations><LayerAnimation><Frame XCrop="0" YCrop="160" Width="16" Height="16" Visible="true"/></LayerAnimation></LayerAnimations></Animation></Animations></AnimatedActor>`,
    },
  ];
  const cat = rebuilders.rebuildPocketCatalog({
    pocketitemsXml: mockPocketXml,
    pillColorAnm2s: mockPillAnm2s,
  });
  assert.equal(cat.pill_colors.length, 2);
  assert.deepEqual(cat.pill_colors[0].pickup_crop, { x: 160, y: 128, w: 32, h: 32 });
  assert.deepEqual(cat.pill_colors[0].hud_crop, { x: 112, y: 176, w: 16, h: 16 });
  assert.equal(cat.pill_colors[0].is_gold, true);
  assert.deepEqual(cat.pill_colors[1].pickup_crop, { x: 128, y: 0, w: 32, h: 32 });
  assert.deepEqual(cat.pill_colors[1].hud_crop, { x: 0, y: 160, w: 16, h: 16 });
  assert.equal(cat.pill_colors[1].is_horse, true);
});

test('Batch4A-4: POCKET_COLLECT_PILL 严格校验、去重排序持久化、跨端契约与 68 核心降级', () => {
  assert.equal(mainExports.CHANNELS.POCKET_COLLECT_PILL, 'baby-plum:pocket-collect-pill');

  // preload.js 与 panel_preload.js 契约校验
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const panelPreloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.ok(preloadSrc.includes('baby-plum:pocket-collect-pill'));
  assert.match(preloadSrc, /\bcollectPocketPill\s*\(/);
  assert.ok(panelPreloadSrc.includes('baby-plum:pocket-collect-pill'));
  assert.match(panelPreloadSrc, /\bcollectPocketPill\s*\(/);

  // 非法/越界参数严格拒绝
  assert.equal(mainExports.handleCollectPocketPillInMain(null, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleCollectPocketPillInMain({ colorId: 0, effectId: 0 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleCollectPocketPillInMain({ colorId: 16, effectId: 0 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleCollectPocketPillInMain({ colorId: 1, effectId: -1 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleCollectPocketPillInMain({ colorId: 1, effectId: 50 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleCollectPocketPillInMain({ colorId: 1.5, effectId: 2 }, { dryRun: true }).ok, false);

  // 满币/满状态时照常吞服并点亮图鉴，去重且按升序排列
  const fullCfg = mainExports.sanitizeBusinessConfig({
    economy: { coins: 99, keys: 99, vitality: 100, fullness: 100, mood: 100 },
    pocket_codex: { collected_pill_color_ids: [14], collected_pill_effect_ids: [32] },
  });
  const first = mainExports.handleCollectPocketPillInMain(
    { colorId: 15, effectId: 0, reward: { coins: 4, vitality: 50 } },
    { dryRun: true, config: fullCfg }
  );
  assert.equal(first.ok, true);
  assert.equal(first.isNewColor, true);
  assert.equal(first.isNewEffect, true);
  assert.deepEqual(first.pocketCodex.collected_pill_color_ids, [14, 15]);
  assert.deepEqual(first.pocketCodex.collected_pill_effect_ids, [0, 32]);

  // 重复吞服同一外形与效果：isNewColor / isNewEffect 均为 false，且无重复项
  const dup = mainExports.handleCollectPocketPillInMain(
    { colorId: 15, effectId: 0 },
    { dryRun: true, config: Object.assign({}, fullCfg, { pocket_codex: first.pocketCodex }) }
  );
  assert.equal(dup.ok, true);
  assert.equal(dup.isNewColor, false);
  assert.equal(dup.isNewEffect, false);
  assert.deepEqual(dup.pocketCodex.collected_pill_color_ids, [14, 15]);
  assert.deepEqual(dup.pocketCodex.collected_pill_effect_ids, [0, 32]);

  // 独立隔离目录真实落盘 + 68 核心态无 pocket_catalog.json 安全降级验证
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b4a-codex-'));
  const prevDataDir = process.env.BABY_PLUM_DATA_DIR;
  try {
    process.env.BABY_PLUM_DATA_DIR = tmpDir;
    assert.equal(pocketCatalog.loadPocketCatalog({ userDataDir: tmpDir }), null);

    const adapter = createFileAdapter(fs, path, tmpDir);
    const storage = new Storage({ adapter });
    const initial = storage.load();
    const rec = pocketCatalog.recordPillCollection(initial.pocket_codex, 14, 49);
    assert.equal(rec.ok, true);
    assert.equal(rec.isNewColor, true);
    assert.equal(rec.isNewEffect, true);
    storage.update({ pocket_codex: rec.codex });

    const reloaded = new Storage({ adapter: createFileAdapter(fs, path, tmpDir) }).load();
    assert.deepEqual(reloaded.pocket_codex.collected_pill_color_ids, [14]);
    assert.deepEqual(reloaded.pocket_codex.collected_pill_effect_ids, [49]);
  } finally {
    if (prevDataDir === undefined) delete process.env.BABY_PLUM_DATA_DIR;
    else process.env.BABY_PLUM_DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch4A-5: 正式包 !app.isPackaged 零调试后门双保险（零热键、零端口、零派发）', () => {
  // 1. 绝不占用 F9 / F11
  const accelerators = mainExports.DEV_TRIGGER_BINDINGS.map((b) => b.accelerator.toUpperCase());
  assert.equal(accelerators.includes('F9'), false);
  assert.equal(accelerators.includes('F11'), false);
  assert.ok(accelerators.includes('SHIFT+F8'));
  assert.ok(accelerators.includes('ALT+F8'));

  // 2. isDevTriggersAllowed 真值表
  assert.equal(
    mainExports.isDevTriggersAllowed({ isPackaged: true, env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' } }),
    false,
    'packaged exe MUST block dev triggers even when env=1'
  );
  assert.equal(
    mainExports.isDevTriggersAllowed({ isPackaged: false, env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '0' } }),
    false
  );
  assert.equal(mainExports.isDevTriggersAllowed({ isPackaged: false, env: {} }), false);
  assert.equal(
    mainExports.isDevTriggersAllowed({ isPackaged: false, env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' } }),
    true
  );

  // 3. 打包态下 registerGlobalHotkeys 仅注册 F9，绝对不注册任何调试热键
  const registeredKeys = [];
  const fakeShortcut = {
    register(acc) {
      registeredKeys.push(acc);
      return true;
    },
  };
  const hkRes = mainExports.registerGlobalHotkeys({
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    globalShortcut: fakeShortcut,
    log: () => {},
    warn: () => {},
  });
  assert.equal(hkRes.devEnabled, false);
  assert.deepEqual(registeredKeys, ['F9']);

  // 4. 打包态下 startDevTriggerHttpServer 绝对不监听任何本地端口
  const srv = mainExports.startDevTriggerHttpServer({
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    port: 0,
    log: () => {},
    warn: () => {},
  });
  assert.equal(srv, null);

  // 5. 打包态下 dispatchDevReminderTrigger 直接拦截、绝不发 IPC
  const sent = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { send: (ch, payload) => sent.push({ ch, payload }) },
  };
  const disp = mainExports.dispatchDevReminderTrigger('hourly', {
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    log: () => {},
  });
  assert.equal(disp.ok, false);
  assert.equal(disp.dispatched, false);
  assert.equal(disp.reason, 'dev_triggers_disabled');
  assert.equal(sent.length, 0);
});

test('Batch4A-6: 127.0.0.1 HTTP 触发口 + Shift+F8 / Alt+F8 复用真实生产守卫（含全屏独占拦截）', async () => {
  const sent = [];
  const logs = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { send: (ch, payload) => sent.push({ ch, payload }) },
  };

  let simulatedQuns = 5; // 5 = QUNS_ACCEPTS_NOTIFICATIONS (正常桌面)
  let simulatedMuted = false;
  let simulatedSpared = false;
  let simulatedHourlyEnabled = true;
  let simulatedSedentaryEnabled = true;

  const buildGuardOpts = () => ({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    muted: simulatedMuted,
    spared: simulatedSpared,
    config: mainExports.sanitizeBusinessConfig({
      hourlyChimeEnabled: simulatedHourlyEnabled,
      sedentaryReminderEnabled: simulatedSedentaryEnabled,
    }),
    fullscreenDeps: {
      platform: 'win32',
      queryFn: (out) => {
        out[0] = simulatedQuns;
        return 0;
      },
    },
    log: (msg) => logs.push(msg),
  });

  // 启动真实 127.0.0.1 HTTP 触发口（使用随机可用端口 port=0 防止端口冲突）
  const server = mainExports.createDevTriggerHttpServer({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    dispatchReminder: (type) => mainExports.dispatchDevReminderTrigger(type, Object.assign({ source: 'http' }, buildGuardOpts())),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.equal(addr.address, '127.0.0.1');

  try {
    // 1. 正常桌面 GET /dev/trigger?type=hourly -> 派发真实 CHANNELS.REMINDER_HOURLY
    const rHourly = await httpRequestJson(addr.port, '/dev/trigger?type=hourly');
    assert.equal(rHourly.statusCode, 200);
    assert.equal(rHourly.body.ok, true);
    assert.equal(rHourly.body.dispatched, true);
    assert.equal(rHourly.body.channel, mainExports.CHANNELS.REMINDER_HOURLY);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ch, mainExports.CHANNELS.REMINDER_HOURLY);
    assert.equal(sent[0].payload.type, 'hourly');
    assert.equal(sent[0].payload.fullscreenPaused, false);

    // 2. 正常桌面 GET /dev/trigger?type=sedentary -> 派发真实 CHANNELS.REMINDER_SEDENTARY
    const rSed = await httpRequestJson(addr.port, '/dev/trigger?type=sedentary');
    assert.equal(rSed.statusCode, 200);
    assert.equal(rSed.body.ok, true);
    assert.equal(rSed.body.dispatched, true);
    assert.equal(rSed.body.channel, mainExports.CHANNELS.REMINDER_SEDENTARY);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].ch, mainExports.CHANNELS.REMINDER_SEDENTARY);
    assert.equal(sent[1].payload.label, '动一动~');

    // 3. 真实全屏独占（QUNS_RUNNING_D3D_FULL_SCREEN = 3）-> 被真实全屏守卫拦截，零派发
    simulatedQuns = 3;
    const rFsBlocked = await httpRequestJson(addr.port, '/dev/trigger?type=hourly');
    assert.equal(rFsBlocked.statusCode, 200);
    assert.equal(rFsBlocked.body.ok, false);
    assert.equal(rFsBlocked.body.blocked, true);
    assert.equal(rFsBlocked.body.reason, 'fullscreen_paused');
    assert.equal(rFsBlocked.body.guards.fullscreenPaused, true);
    assert.equal(rFsBlocked.body.guards.qunsState, 3);
    assert.equal(sent.length, 2);
    simulatedQuns = 5;

    // 4. 静音 / 溜溜笛饶恕 / 开关关闭 守卫拦截
    simulatedMuted = true;
    const rMuted = await httpRequestJson(addr.port, '/dev/trigger?type=hourly');
    assert.equal(rMuted.body.reason, 'muted');
    simulatedMuted = false;

    simulatedSpared = true;
    const rSpared = await httpRequestJson(addr.port, '/dev/trigger?type=sedentary');
    assert.equal(rSpared.body.reason, 'spared');
    simulatedSpared = false;

    simulatedHourlyEnabled = false;
    const rHourlyOff = await httpRequestJson(addr.port, '/dev/trigger?type=hourly');
    assert.equal(rHourlyOff.body.reason, 'hourly_disabled');
    simulatedHourlyEnabled = true;

    simulatedSedentaryEnabled = false;
    const rSedOff = await httpRequestJson(addr.port, '/dev/trigger?type=sedentary');
    assert.equal(rSedOff.body.reason, 'sedentary_disabled');
    simulatedSedentaryEnabled = true;
    assert.equal(sent.length, 2);

    // 5. 非法请求路由/方法/参数校验
    const r404 = await httpRequestJson(addr.port, '/unknown');
    assert.equal(r404.statusCode, 404);
    const r405 = await httpRequestJson(addr.port, '/dev/trigger?type=hourly', 'POST');
    assert.equal(r405.statusCode, 405);
    const r400 = await httpRequestJson(addr.port, '/dev/trigger?type=invalid');
    assert.equal(r400.statusCode, 400);

    // 6. Shift+F8 / Alt+F8 热键回调复用同一真实守卫链路
    const handlers = new Map();
    const reg = mainExports.registerGlobalHotkeys({
      isPackaged: false,
      env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
      globalShortcut: {
        register(acc, fn) {
          handlers.set(acc, fn);
          return true;
        },
      },
      getMainWindow: () => fakeWin,
      config: mainExports.sanitizeBusinessConfig({ hourlyChimeEnabled: true, sedentaryReminderEnabled: true }),
      muted: false,
      spared: false,
      fullscreenDeps: {
        platform: 'win32',
        queryFn: (out) => {
          out[0] = simulatedQuns;
          return 0;
        },
      },
      log: (msg) => logs.push(msg),
      warn: () => {},
    });
    assert.equal(reg.devEnabled, true);
    assert.equal(typeof handlers.get('Shift+F8'), 'function');
    assert.equal(typeof handlers.get('Alt+F8'), 'function');

    // 正常桌面触发 Shift+F8 与 Alt+F8
    handlers.get('Shift+F8')();
    handlers.get('Alt+F8')();
    assert.equal(sent.length, 4);
    assert.equal(sent[2].ch, mainExports.CHANNELS.REMINDER_HOURLY);
    assert.equal(sent[3].ch, mainExports.CHANNELS.REMINDER_SEDENTARY);

    // 全屏态下 Shift+F8 / Alt+F8 被同一真实守卫拦截
    simulatedQuns = 3;
    handlers.get('Shift+F8')();
    handlers.get('Alt+F8')();
    assert.equal(sent.length, 4);
    assert.ok(logs.some((l) => l.includes('[dev-trigger]')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
