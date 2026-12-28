/**
 * Batch 7B 综合验收测试：
 *   1. 蓝蜘蛛（blue_spider）体型缩小至 0.75×（scale=1.5）、取消绕糖梅公转改为小步追随鼠标（含多只防重叠错开、无鼠标坐标安全回退糖梅、非交互零穿透阻断、clearFromPill 原子清场）
 *   2. 纯 IPC 调试台白名单通道（debug-console:invoke / debug-console:status）与非法参数严格拒绝、权威 44 卡/50 药丸只读目录复用
 *   3. 纯 IPC 启动 / 跨巡演互斥切换 / 急停 card_showcase 与 pill_showcase（含 horse=1 与实时进度文字推送），验证定时器清零与清场回调
 *   4. 定向单发、桌面刷物、+50 金币 / +10 钥匙上限夹紧与 full(100)/low(20) 状态预设真实落盘
 *   5. 7 连击彩蛋唤醒状态机（<=1500ms、第 4-6 次轻提示、第 7 次解锁、收起重置）、深绯红羊皮纸主题与原版游戏字体继承
 *   6. isPackaged=true 正式包双保险校验：19876 HTTP 调试服务严格 0 监听 / 403，而纯 IPC 调试台通道正常工作；manifest 严格保持 145 项不变
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const {
  Renderer,
  BLUE_SPIDER_TINT_FILTER,
  BLUE_SPIDER_RENDER_SCALE,
} = require('../src/engine/renderer.js');
const { CompanionPool, COMPANION_META } = require('../src/pet/companion_pool.js');
const pillEffects = require('../src/core/pill_effects.js');
const cardEffects = require('../src/core/card_effects.js');
const economyCore = require('../src/core/economy.js');
const manifest = require('../src/core/isaac_asset_manifest.js');
const panelModule = require('../src/panel/panel.js');
const mainExports = require('../main.js');

function makeMockCanvas(width = 1280, height = 720) {
  const ops = [];
  const stateStack = [];
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    filter: 'none',
    save() {
      stateStack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        globalAlpha: this.globalAlpha,
        font: this.font,
        filter: this.filter,
      });
      ops.push({ op: 'save' });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) {
        this.fillStyle = prev.fillStyle;
        this.strokeStyle = prev.strokeStyle;
        this.globalAlpha = prev.globalAlpha;
        this.font = prev.font;
        this.filter = prev.filter;
      }
      ops.push({ op: 'restore' });
    },
    setTransform() {},
    clearRect() {},
    translate(x, y) {
      ops.push({ op: 'translate', x, y });
    },
    rotate() {},
    scale() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect() {},
    fillText() {},
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({ op: 'drawImage', img, sx, sy, sw, sh, dx, dy, dw, dh, filter: this.filter });
    },
  };
  return {
    ops,
    ctx,
    canvas: {
      width,
      height,
      style: {},
      getContext() {
        return ctx;
      },
    },
  };
}

function makeMockWindow(bucket) {
  return {
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        bucket.push({ channel, payload });
      },
    },
  };
}

function makeFakeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeoutFn(fn, delay) {
      const id = nextId++;
      pending.set(id, { id, fn, delay });
      return id;
    },
    clearTimeoutFn(id) {
      pending.delete(id);
    },
    pendingCount() {
      return pending.size;
    },
    fireNext() {
      const first = pending.values().next();
      if (first.done) return false;
      pending.delete(first.value.id);
      first.value.fn();
      return true;
    },
  };
}

function httpGetJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: reqPath, timeout: 2500 },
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
  });
}

test('Batch7B-1: 蓝蜘蛛缩小至 0.75×、追随鼠标错开散落、无鼠标安全回退糖梅、非交互穿透与 clearFromPill 原子清场', () => {
  // 1. 缩放规格校验：现尺寸 0.75×–0.8×（原 2.0 -> 1.5），明显小于 attack_fly（2.0）
  assert.equal(COMPANION_META.blue_spider.scale, 1.5);
  assert.equal(BLUE_SPIDER_RENDER_SCALE, 1.5);
  assert.ok(
    COMPANION_META.blue_spider.scale >= 1.5 && COMPANION_META.blue_spider.scale <= 1.6,
    'blue_spider scale must be 0.75x-0.8x of original 2.0'
  );
  assert.ok(
    COMPANION_META.blue_spider.scale < COMPANION_META.attack_fly.scale,
    'blue_spider must be visibly smaller than attack_fly'
  );
  assert.equal(COMPANION_META.blue_spider.interactive, false);

  // 2. 渲染实际像素尺寸与亮蓝染色滤镜校验
  const pool = new CompanionPool({ random: () => 0.35 });
  const blueFly = pool.spawn({ kind: 'attack_fly', originX: 300, originY: 420, fromPill: true });
  const spiders = [];
  const res35 = pillEffects.executePillEffect(35, {
    startLeap: () => {},
    spawnParticles: () => {},
    playSfx: () => {},
    spawnCompanion: (kind, opts) => {
      const slot = pool.spawn(Object.assign({ kind, originX: 300, originY: 420 }, opts));
      if (slot) spiders.push(slot);
    },
  });
  assert.equal(res35.ok, true);
  assert.equal(spiders.length, 3);
  assert.ok(spiders.every((s) => s.kind === 'blue_spider' && s.behavior === 'follow_cursor'));

  const attackSheet = { tag: 'attack_fly', width: 64, height: 32 };
  const spiderSheet = { tag: 'spider', width: 160, height: 16 };
  const mockCanvas = makeMockCanvas(1280, 720);
  const renderer = new Renderer(mockCanvas.canvas);
  renderer.render({
    viewport: { width: 1280, height: 720 },
    companions: pool.getSlots(),
    assets: { companionImages: { attackFlySheet: attackSheet, spiderSheet } },
  });
  const flyDraw = mockCanvas.ops.find((o) => o.op === 'drawImage' && o.img === attackSheet);
  const spiderDraws = mockCanvas.ops.filter((o) => o.op === 'drawImage' && o.img === spiderSheet);
  assert.ok(flyDraw && spiderDraws.length === 3);
  assert.equal(spiderDraws[0].dw, 48, 'blue_spider draw width must be 32 * 1.5 = 48');
  assert.equal(spiderDraws[0].dh, 24, 'blue_spider draw height must be 16 * 1.5 = 24');
  assert.ok(spiderDraws[0].dw < flyDraw.dw && spiderDraws[0].dh < flyDraw.dh);
  assert.equal(spiderDraws[0].filter, BLUE_SPIDER_TINT_FILTER);

  // 3. 跟随鼠标运动（非绕糖梅公转）+ 多只错开防重叠
  const petPos = { x: 300, y: 420 };
  const cursorPos = { x: 860, y: 180 };
  const viewport = { width: 1280, height: 720 };
  const initialDistToCursor = spiders.map((s) => Math.hypot(s.x - cursorPos.x, s.y - cursorPos.y));

  for (let i = 0; i < 65; i += 1) {
    pool.update(50, i * 50, petPos, null, viewport, cursorPos);
  }
  const settledDistToCursor = spiders.map((s) => Math.hypot(s.x - cursorPos.x, s.y - cursorPos.y));
  for (let i = 0; i < spiders.length; i += 1) {
    assert.ok(
      settledDistToCursor[i] < 85 && settledDistToCursor[i] < initialDistToCursor[i] * 0.2,
      `spider#${i} must actively move from pet to cursor (initial=${initialDistToCursor[i]}, settled=${settledDistToCursor[i]})`
    );
    const distToPet = Math.hypot(spiders[i].x - petPos.x, spiders[i].y - petPos.y);
    assert.ok(distToPet > 420, 'blue_spider must no longer orbit around Baby Plum');
  }
  // 三只蜘蛛之间有自然错开偏移，绝不叠成一点
  const d01 = Math.hypot(spiders[0].x - spiders[1].x, spiders[0].y - spiders[1].y);
  const d12 = Math.hypot(spiders[1].x - spiders[2].x, spiders[1].y - spiders[2].y);
  const d02 = Math.hypot(spiders[0].x - spiders[2].x, spiders[0].y - spiders[2].y);
  assert.ok(d01 > 12 && d12 > 12 && d02 > 12, `multiple spiders must scatter around cursor (${d01}, ${d12}, ${d02})`);

  // 4. 无有效鼠标坐标时安全回退到糖梅附近
  const fallbackPool = new CompanionPool({ random: () => 0.4 });
  const fbSpider = fallbackPool.spawn({
    kind: 'blue_spider',
    originX: 820,
    originY: 200,
    targetX: 820,
    targetY: 200,
    fromPill: true,
    durationMs: 6000,
  });
  const startDistPet = Math.hypot(fbSpider.x - petPos.x, fbSpider.y - petPos.y);
  for (let i = 0; i < 60; i += 1) {
    fallbackPool.update(50, i * 50, petPos, null, viewport, i % 2 === 0 ? null : { x: Number.NaN, y: 100 });
  }
  const endDistPet = Math.hypot(fbSpider.x - petPos.x, fbSpider.y - petPos.y);
  assert.ok(Number.isFinite(fbSpider.x) && Number.isFinite(fbSpider.y));
  assert.ok(endDistPet < 80 && endDistPet < startDistPet * 0.25, 'missing cursor must safely fall back near pet');

  // 5. 严格非交互不阻断鼠标穿透 + clearFromPill 原子清场
  assert.equal(pool.getHitTargets().length, 0, 'blue_spider & fly must never produce clickable hit targets');
  assert.equal(pool.hitTest(spiders[0].x, spiders[0].y), null);
  assert.equal(blueFly.active, true);
  const cleared = pool.clearFromPill();
  assert.equal(cleared, 4, 'clearFromPill must atomically clear all 3 blue_spiders + 1 attack_fly');
  assert.equal(pool.getActiveCountByKind('blue_spider'), 0);

  // 6. 实机调用链咬合：src/app.js 必须向 companionPool.update 传入 companionCursor
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /companionPool\.update\(safeDtMs,\s*now,\s*currentPet,\s*workArea,\s*viewport,\s*companionCursor\)/);
});

test('Batch7B-2: 纯 IPC 白名单校验、非法参数严格拒绝、preload 契约与权威 44 卡/50 药丸只读列表', () => {
  const petSent = [];
  const petWin = makeMockWindow(petSent);

  // 1. 权威只读列表严格复用 cardEffects / pillEffects（零第二份手抄名单）
  const catRes = mainExports.handleDebugConsoleInvokeInMain(
    { action: 'get_catalog' },
    { mainWindow: petWin, isPackaged: true, env: {} }
  );
  assert.equal(catRes.ok, true);
  assert.equal(catRes.cards.length, 44);
  assert.equal(catRes.pills.length, 50);
  assert.deepEqual(
    catRes.cards.map((c) => c.id),
    Array.from(cardEffects.ALL_TAROT_CARD_IDS)
  );
  assert.equal(catRes.cards[4].id, 5);
  assert.equal(catRes.cards[4].nameZh, cardEffects.getCardDisplayName(5));
  assert.deepEqual(
    catRes.pills.map((p) => p.id),
    Array.from(pillEffects.ALL_PILL_EFFECT_IDS)
  );
  assert.equal(catRes.pills[8].nameZh, pillEffects.getPillDisplayName(8));

  // 2. 非法 payload / 非白名单动作 / 越界参数全部拒绝返回 { ok: false }
  const invalidPayloads = [
    null,
    undefined,
    'card_showcase',
    [],
    { action: '' },
    { action: 'exec_shell' },
    { action: 'card_showcase', intervalMs: 999, startIndex: 0 },
    { action: 'card_showcase', intervalMs: 30001, startIndex: 0 },
    { action: 'card_showcase', intervalMs: 5000, startIndex: -1 },
    { action: 'card_showcase', intervalMs: 5000, startIndex: 44 },
    { action: 'card_showcase', intervalMs: 5000, startIndex: 1.5 },
    { action: 'pill_showcase', intervalMs: 500, start: 0, horse: 0 },
    { action: 'pill_showcase', intervalMs: 5000, start: -1, horse: 0 },
    { action: 'pill_showcase', intervalMs: 5000, start: 50, horse: 0 },
    { action: 'pill_showcase', intervalMs: 5000, start: 0, horse: 2 },
    { action: 'card_direct', cardId: 0 },
    { action: 'card_direct', cardId: 23 },
    { action: 'card_direct', cardId: 55 },
    { action: 'card_direct', cardId: 78 },
    { action: 'card_drop', cardId: 'bad' },
    { action: 'pill_direct', pillId: -1, horse: 0 },
    { action: 'pill_direct', pillId: 50, horse: 0 },
    { action: 'pill_drop', pillId: 8, horse: 'bad' },
    { action: 'spawn_chest', kind: 'devil' },
    { action: 'spawn_coin', kind: 'dime' },
    { action: 'spawn_special_drop', kind: 'bomb' },
    { action: 'grant_coins', amount: 0 },
    { action: 'grant_coins', amount: 1000 },
    { action: 'grant_keys', amount: -5 },
    { action: 'grant_keys', amount: 100 },
    { action: 'set_stats_preset', preset: 'infinite' },
  ];
  for (const bad of invalidPayloads) {
    const res = mainExports.handleDebugConsoleInvokeInMain(bad, { mainWindow: petWin, isPackaged: true, env: {} });
    assert.equal(res.ok, false, `must reject invalid payload: ${JSON.stringify(bad)}`);
  }
  assert.equal(petSent.length, 0, 'rejected payloads must never dispatch IPC messages to pet window');

  // 3. preload.js / panel_preload.js / main.js 通道名与暴露接口逐字契约校验
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const panelPreloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  for (const src of [preloadSrc, panelPreloadSrc]) {
    assert.ok(src.includes("'debug-console:invoke'"));
    assert.ok(src.includes("'debug-console:status'"));
    assert.match(src, /\binvokeDebugConsole\s*\(/);
    assert.match(src, /\bonDebugConsoleStatus\s*\(/);
  }
  assert.ok(mainSrc.includes("DEBUG_CONSOLE_INVOKE: 'debug-console:invoke'"));
  assert.ok(mainSrc.includes("DEBUG_CONSOLE_STATUS: 'debug-console:status'"));
  assert.ok(mainSrc.includes('ipcMain.handle(CHANNELS.DEBUG_CONSOLE_INVOKE'));
});

test('Batch7B-3: 纯 IPC 巡演启动 / 跨巡演互斥切换 / horse=1 / 进度推送 / showcase_stop 清零定时器与清场', () => {
  const petSent = [];
  const panelSent = [];
  const petWin = makeMockWindow(petSent);
  const panelWin = makeMockWindow(panelSent);
  const timers = makeFakeTimers();
  const cardCtrl = mainExports.createDevCardShowcaseController();
  const pillCtrl = mainExports.createDevPillShowcaseController();

  const invoke = (payload) =>
    mainExports.handleDebugConsoleInvokeInMain(payload, {
      mainWindow: petWin,
      panelWindow: panelWin,
      cardController: cardCtrl,
      pillController: pillCtrl,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      isPackaged: true,
      env: {},
      log: () => {},
    });

  const getPetTriggers = () => petSent.filter((m) => m.channel === 'baby-plum:dev-trigger');

  // 1. 启动卡牌巡演（startIndex=4 -> 第 5 张卡 IV - 皇帝）
  const cardRes = invoke({ action: 'card_showcase', intervalMs: 3000, startIndex: 4 });
  assert.equal(cardRes.ok, true);
  assert.equal(cardCtrl.isRunning(), true);
  assert.equal(timers.pendingCount(), 1);
  assert.equal(getPetTriggers()[0].payload.kind, 'card_showcase_step');
  assert.equal(getPetTriggers()[0].payload.cardId, 5);
  assert.equal(panelSent.length, 1);
  assert.equal(panelSent[0].channel, 'debug-console:status');
  assert.equal(panelSent[0].payload.progressText, '卡牌 [05/44] IV - 皇帝');

  // 2. 直接切换至大药丸巡演（start=8, horse=1）必须自动互斥停掉卡牌巡演且仅剩 1 个活跃定时器
  const pillRes = invoke({ action: 'pill_showcase', intervalMs: 5000, start: 8, horse: 1 });
  assert.equal(pillRes.ok, true);
  assert.equal(cardCtrl.isRunning(), false, 'card showcase must stop when switching to pill showcase');
  assert.equal(pillCtrl.isRunning(), true);
  assert.equal(timers.pendingCount(), 1, 'old card timer must be cleared on mutex switch');
  const lastPet = getPetTriggers()[getPetTriggers().length - 1].payload;
  assert.equal(lastPet.kind, 'pill_showcase_step');
  assert.equal(lastPet.pillId, 8);
  assert.equal(lastPet.isHorse, true);
  const lastPanel = panelSent[panelSent.length - 1].payload;
  assert.equal(lastPanel.progressText, `大药丸 [09/50] ${pillEffects.getPillDisplayName(8)}`);

  // 3. 推进下一步验证实时进度更新
  assert.equal(timers.fireNext(), true);
  assert.equal(getPetTriggers()[getPetTriggers().length - 1].payload.pillId, 9);
  assert.equal(
    panelSent[panelSent.length - 1].payload.progressText,
    `大药丸 [10/50] ${pillEffects.getPillDisplayName(9)}`
  );

  // 4. showcase_stop 立即清零所有定时器、向宠物窗发送清场指令并推送停止状态
  const stopRes = invoke({ action: 'showcase_stop' });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(cardCtrl.isRunning(), false);
  assert.equal(pillCtrl.isRunning(), false);
  assert.equal(timers.pendingCount(), 0, 'showcase_stop must clear all pending timers');
  assert.equal(getPetTriggers()[getPetTriggers().length - 1].payload.kind, 'showcase_stop');
  assert.equal(panelSent[panelSent.length - 1].payload.running, false);
  assert.equal(panelSent[panelSent.length - 1].payload.progressText, '已停止并清场');

  // 5. 最后一项自动完结零残留定时器
  const endCard = invoke({ action: 'card_showcase', intervalMs: 1000, startIndex: 43 });
  assert.equal(endCard.ok, true);
  assert.equal(cardCtrl.isRunning(), false);
  assert.equal(timers.pendingCount(), 0);

  // 6. 实机链路咬合：src/app.js 响应 showcase_stop 时同时执行 resetTransientCardEffects + resetTransientPillEffects
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.ok(appSrc.includes("payload.kind === 'showcase_stop'"));
  assert.ok(appSrc.includes('resetTransientCardEffects({ cancelBombs: true, clearBanners: true })'));
  assert.ok(appSrc.includes('resetTransientPillEffects({'));
  assert.ok(appSrc.includes("payload.kind === 'card_direct' || payload.kind === 'card_showcase_step'"));
  assert.ok(appSrc.includes("kind === 'pill_specific'"));
});

test('Batch7B-4: 定向单发、桌面刷物、加币/加钥匙上限夹紧与 full/low 状态预设真实落盘', () => {
  const prevDataDir = process.env.BABY_PLUM_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b7b-'));
  process.env.BABY_PLUM_DATA_DIR = tmpDir;

  try {
    const petSent = [];
    const petWin = makeMockWindow(petSent);
    const deps = { mainWindow: petWin, isPackaged: true, env: {}, log: () => {} };

    // 1. 定向单发：卡牌（直接发动 / 落桌面）与药丸（直接发动 / 落桌面含大药丸）
    assert.equal(mainExports.handleDebugConsoleInvokeInMain({ action: 'card_direct', cardId: 5 }, deps).ok, true);
    assert.equal(petSent[petSent.length - 1].payload.kind, 'card_direct');
    assert.equal(petSent[petSent.length - 1].payload.cardId, 5);

    assert.equal(mainExports.handleDebugConsoleInvokeInMain({ action: 'card_drop', cardId: 60 }, deps).ok, true);
    assert.equal(petSent[petSent.length - 1].payload.kind, 'tarot_card_specific');
    assert.equal(petSent[petSent.length - 1].payload.cardId, 60);

    assert.equal(
      mainExports.handleDebugConsoleInvokeInMain({ action: 'pill_direct', pillId: 35, horse: 1 }, deps).ok,
      true
    );
    assert.equal(petSent[petSent.length - 1].payload.kind, 'pill_direct');
    assert.equal(petSent[petSent.length - 1].payload.isHorse, true);

    assert.equal(
      mainExports.handleDebugConsoleInvokeInMain({ action: 'pill_drop', pillId: 8, horse: 1 }, deps).ok,
      true
    );
    assert.equal(petSent[petSent.length - 1].payload.kind, 'pill_specific');
    assert.equal(petSent[petSent.length - 1].payload.pillId, 8);
    assert.equal(petSent[petSent.length - 1].payload.colorId, 15);

    // 2. 桌面刷物全部 10 种覆盖
    const spawnCases = [
      [{ action: 'spawn_chest', kind: 'normal' }, 'chest_normal'],
      [{ action: 'spawn_chest', kind: 'golden' }, 'chest_golden'],
      [{ action: 'spawn_bomb' }, 'mega_troll_bomb'],
      [{ action: 'spawn_coin', kind: 'golden' }, 'golden_penny'],
      [{ action: 'spawn_coin', kind: 'lucky' }, 'lucky_penny'],
      [{ action: 'spawn_special_drop', kind: 'heart_red' }, 'special_drop'],
      [{ action: 'spawn_special_drop', kind: 'heart_soul' }, 'special_drop'],
      [{ action: 'spawn_special_drop', kind: 'key' }, 'special_drop'],
      [{ action: 'spawn_random_card' }, 'card'],
      [{ action: 'spawn_random_pill' }, 'pill_random'],
    ];
    for (const [cmd, expectedKind] of spawnCases) {
      const r = mainExports.handleDebugConsoleInvokeInMain(cmd, deps);
      assert.equal(r.ok, true, `spawn command failed: ${JSON.stringify(cmd)}`);
      assert.equal(petSent[petSent.length - 1].payload.kind, expectedKind);
    }

    // 3. 补给（+50 金币 / +10 钥匙）真实写入独立临时 config.json 并按 99 上限夹紧
    const c1 = mainExports.handleDebugConsoleInvokeInMain({ action: 'grant_coins' }, deps);
    assert.equal(c1.ok, true);
    assert.equal(c1.coins, 50);
    const c2 = mainExports.handleDebugConsoleInvokeInMain({ action: 'grant_coins' }, deps);
    assert.equal(c2.ok, true);
    assert.equal(c2.coins, 99, 'coins must clamp cleanly to default 99 cap without Deep Pockets');

    let lastKeys = 0;
    for (let i = 0; i < 12; i += 1) {
      const kr = mainExports.handleDebugConsoleInvokeInMain({ action: 'grant_keys' }, deps);
      assert.equal(kr.ok, true);
      lastKeys = kr.keys;
    }
    assert.equal(lastKeys, 99, 'keys must clamp cleanly to 99 cap');

    // 4. 状态预设 low(20) 触发全部低状态预警 + full(100) 拉满并真实落盘
    const lowRes = mainExports.handleDebugConsoleInvokeInMain({ action: 'set_stats_preset', preset: 'low' }, deps);
    assert.equal(lowRes.ok, true);
    assert.equal(lowRes.vitality, 20);
    assert.equal(lowRes.fullness, 20);
    assert.equal(lowRes.mood, 20);
    const lowTiers = economyCore.getCareStatusTiers(lowRes.economy);
    assert.equal(lowTiers.vitalityTier, 'low');
    assert.equal(lowTiers.fullnessTier, 'low');
    assert.equal(lowTiers.moodTier, 'low');

    const diskAfterLow = JSON.parse(fs.readFileSync(path.join(tmpDir, 'config.json'), 'utf8'));
    assert.equal(diskAfterLow.economy.coins, 99);
    assert.equal(diskAfterLow.economy.keys, 99);
    assert.equal(diskAfterLow.economy.vitality, 20);
    assert.equal(diskAfterLow.economy.fullness, 20);
    assert.equal(diskAfterLow.economy.mood, 20);

    const fullRes = mainExports.handleDebugConsoleInvokeInMain({ action: 'set_stats_preset', preset: 'full' }, deps);
    assert.equal(fullRes.ok, true);
    assert.equal(fullRes.vitality, 100);
    assert.equal(fullRes.fullness, 100);
    assert.equal(fullRes.mood, 100);
    const diskAfterFull = JSON.parse(fs.readFileSync(path.join(tmpDir, 'config.json'), 'utf8'));
    assert.equal(diskAfterFull.economy.vitality, 100);
    assert.equal(diskAfterFull.economy.fullness, 100);
    assert.equal(diskAfterFull.economy.mood, 100);
  } finally {
    if (prevDataDir === undefined) {
      delete process.env.BABY_PLUM_DATA_DIR;
    } else {
      process.env.BABY_PLUM_DATA_DIR = prevDataDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Batch7B-5: 7 连击彩蛋计数、数字框/无<select> 控件解析、红底红羊皮纸与图钉、拖拽区 app-region、BMFont 字体与 UI 音效断言', () => {
  // 1. 7 连击状态机（<=1500ms 计数，第 4-6 次轻提示，超时重置，第 7 次解锁，收起即重锁）
  const ctrl = panelModule.createDebugConsoleEasterEggController();
  assert.equal(ctrl.isUnlocked(), false);

  let t = 10000;
  for (let i = 1; i <= 3; i += 1) {
    const r = ctrl.click(t);
    assert.equal(r.unlocked, false);
    assert.equal(r.count, i);
    assert.equal(r.hintText, '');
    t += 400;
  }
  // 超过 1500ms 间隔应自动重新从 1 计数
  t += 1800;
  const resetClick = ctrl.click(t);
  assert.equal(resetClick.count, 1);
  assert.equal(resetClick.hintText, '');

  // 连续 7 次点击（<=1500ms）
  ctrl.lock();
  t = 20000;
  assert.equal(ctrl.click(t).hintText, '');
  assert.equal(ctrl.click((t += 500)).hintText, '');
  assert.equal(ctrl.click((t += 500)).hintText, '');
  assert.equal(ctrl.click((t += 500)).hintText, '再点 3 次唤醒隐藏调试台…');
  assert.equal(ctrl.click((t += 500)).hintText, '再点 2 次唤醒隐藏调试台…');
  assert.equal(ctrl.click((t += 500)).hintText, '再点 1 次唤醒隐藏调试台…');
  const unlockRes = ctrl.click((t += 500));
  assert.equal(unlockRes.unlocked, true);
  assert.equal(unlockRes.justUnlocked, true);
  assert.equal(ctrl.isUnlocked(), true);

  // 点击「收起调试台」立刻重锁，需重新 7 连击
  ctrl.lock();
  assert.equal(ctrl.isUnlocked(), false);
  assert.equal(ctrl.click((t += 300)).count, 1);

  // 2. 数字框解析器与间隔循环逻辑（支持 1..44 顺序号 + 56..77 逆位 cardId，药丸 0..49 实时回显）
  const cardsCatalog = cardEffects.ALL_TAROT_CARD_IDS.map((id) => ({
    id,
    nameZh: cardEffects.getCardDisplayName(id),
  }));
  const pillsCatalog = pillEffects.ALL_PILL_EFFECT_IDS.map((id) => ({
    id,
    nameZh: pillEffects.getPillDisplayName(id),
  }));

  const c1 = panelModule.resolveDebugCardInput('1', cardsCatalog);
  assert.equal(c1.valid, true);
  assert.equal(c1.cardId, 1);
  assert.equal(c1.displayText, '0 - 愚者');

  const c23 = panelModule.resolveDebugCardInput('23', cardsCatalog);
  assert.equal(c23.valid, true);
  assert.equal(c23.cardId, 56);
  assert.equal(c23.displayText, '0 - 愚者？');

  const c60 = panelModule.resolveDebugCardInput('60', cardsCatalog);
  assert.equal(c60.valid, true);
  assert.equal(c60.cardId, 60);
  assert.equal(c60.displayText, cardEffects.getCardDisplayName(60));

  assert.equal(panelModule.resolveDebugCardInput('0', cardsCatalog).valid, false);
  assert.equal(panelModule.resolveDebugCardInput('50', cardsCatalog).valid, false);
  assert.equal(panelModule.resolveDebugCardInput('abc', cardsCatalog).valid, false);

  const p35 = panelModule.resolveDebugPillInput('35', pillsCatalog);
  assert.equal(p35.valid, true);
  assert.equal(p35.pillId, 35);
  assert.equal(p35.displayText, `#35 ${pillEffects.getPillDisplayName(35)}`);

  assert.equal(panelModule.resolveDebugPillInput('-1', pillsCatalog).valid, false);
  assert.equal(panelModule.resolveDebugPillInput('50', pillsCatalog).valid, false);

  assert.equal(panelModule.cycleDebugShowcaseInterval(3000), 5000);
  assert.equal(panelModule.cycleDebugShowcaseInterval(5000), 8000);
  assert.equal(panelModule.cycleDebugShowcaseInterval(8000), 3000);

  // 3. HTML 结构：零原生 <select>、深红底板 + 原版浅色撕边羊皮纸 + 双图钉、4行精简紧凑与放大 BMFont 字号
  const html = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  assert.doesNotMatch(html, /<select\b/i, 'debug console must contain zero native <select> dropdowns');
  assert.ok(html.includes('id="btn-version-easter-egg"'));
  assert.ok(html.includes('id="debug-unlock-hint"'));
  assert.ok(html.includes('id="bm-debug-unlock-hint"'));
  assert.ok(html.includes('id="debug-console-drawer"'));
  assert.ok(html.includes('class="debug-console-red-parchment hidden"'));
  assert.ok(html.includes('class="debug-stage-shadow"'));
  assert.ok(html.includes('class="debug-sheet"'));
  assert.ok(html.includes('class="debug-sheet-bg"'));
  assert.ok(html.includes('data-bm-debug="糖梅调试台 · Debug Console"'));
  assert.ok(html.includes('id="btn-debug-collapse"'));
  assert.ok(html.includes('data-bm-debug="收起"'));
  assert.ok(html.includes('id="btn-debug-showcase-interval"'));
  assert.ok(html.includes('id="debug-showcase-start"'));
  assert.ok(html.includes('class="paper-input debug-paper-input"'));
  assert.ok(html.includes('id="debug-card-input"'));
  assert.ok(html.includes('id="bm-debug-card-preview"'));
  assert.ok(html.includes('id="debug-pill-input"'));
  assert.ok(html.includes('id="bm-debug-pill-preview"'));
  assert.ok(html.includes('id="toggle-debug-pill-horse"'));
  assert.ok(html.includes('role="switch"'));
  assert.ok(html.includes('data-bm-debug="巡演"'));
  assert.ok(html.includes('data-bm-debug="卡牌"'));
  assert.ok(html.includes('data-bm-debug="药丸"'));
  assert.ok(html.includes('data-bm-debug="大药丸"'));
  assert.ok(html.includes('data-bm-debug="停止"'));
  assert.ok(html.includes('data-bm-debug="发动"'));
  assert.ok(html.includes('data-bm-debug="落桌"'));
  assert.ok(html.includes('data-bm-debug="刷物"'));
  assert.ok(html.includes('data-bm-debug="补给"'));
  assert.ok(html.includes('data-bm-debug="+50币"'));
  assert.ok(html.includes('data-bm-debug="+10匙"'));
  assert.ok(html.includes('data-bm-debug="满状态"'));
  assert.ok(html.includes('data-bm-debug="低状态"'));
  assert.ok(html.includes('待命 · 彩蛋指令直接作用于当前存档'));
  const spawnMatches = html.match(/class="debug-opt-btn debug-spawn-btn"/g) || [];
  assert.equal(spawnMatches.length, 10, 'must render 10 borderless spawn options in 2x5 grid');

  // 4. CSS 拖拽区 app-region 修复 + 深红薄外框 + 原版浅色羊皮纸 + 高对比深墨字与紧凑 4 行网格断言
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  assert.match(
    css,
    /\.debug-console-red-parchment\s*\{[\s\S]*?z-index:\s*24;[\s\S]*?padding:\s*9px 10px 8px 10px;[\s\S]*?var\(--raw-emptyscreen,\s*none\)[\s\S]*?-webkit-app-region:\s*drag;/
  );
  assert.match(css, /\.debug-sheet\s*\{[\s\S]*?-webkit-app-region:\s*drag;/);
  assert.match(css, /\.debug-sheet-bg\s*\{[\s\S]*?border-image-source:\s*var\(--ui-paper-blank-url\);/);
  assert.match(css, /\.debug-sheet \.pin-left\s*\{[\s\S]*?top:\s*5px;/);
  assert.match(css, /\.debug-sheet \.pin-right\s*\{[\s\S]*?top:\s*5px;/);
  assert.match(css, /\.debug-sheet-content\s*\{[\s\S]*?box-sizing:\s*border-box;[\s\S]*?padding:\s*13px 18px 11px 18px;/);
  assert.match(css, /\.debug-grid-row\s*\{[\s\S]*?grid-template-columns:\s*44px minmax\(0,\s*1fr\);/);
  assert.match(css, /\.debug-stage-shadow\s*\{[\s\S]*?var\(--raw-menushadow,\s*none\)/);
  assert.match(css, /\.debug-console-header\s*\{[\s\S]*?-webkit-app-region:\s*drag;/);
  assert.match(css, /\.debug-opt-btn\s*\{[\s\S]*?border:\s*none;[\s\S]*?background:\s*transparent;[\s\S]*?-webkit-app-region:\s*no-drag;/);
  assert.match(css, /\.debug-paper-input\s*\{[\s\S]*?color:\s*#241612;[\s\S]*?-webkit-app-region:\s*no-drag;/);
  assert.match(css, /\.debug-toggle-btn\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/);
  assert.match(css, /\.debug-horse-cell\s*\{[\s\S]*?-webkit-app-region:\s*no-drag;/);
  assert.match(css, /\.debug-spawn-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\);/);

  // 5. 字体（100% 复用主面板 BMFont paintBmText + 原版浅纸深墨色）与 UI 音效接入断言
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.ok(panelSrc.includes('function paintDebugStaticBmLabels()'));
  assert.ok(panelSrc.includes("primary: '#241612'"));
  assert.ok(panelSrc.includes("accent: '#b8291e'"));
  assert.match(panelSrc, /if\s*\(step\.justUnlocked\)\s*\{[\s\S]*?playUiSfx\('paper_in'\);/);
  assert.match(panelSrc, /if\s*\(debugCollapseBtn\)\s*\{[\s\S]*?playUiSfx\('paper_out'\);/);
  assert.match(panelSrc, /async function invokeDebugAction\([\s\S]*?playUiSfx\('beep'\);/);
  assert.match(panelSrc, /if\s*\(debugIntervalBtn\)\s*\{[\s\S]*?playUiSfx\('beep'\);/);
  assert.match(panelSrc, /if\s*\(debugPillHorseBtn\)\s*\{[\s\S]*?playUiSfx\('beep'\);/);

  // 6. 零新增资产红线：isaac_asset_manifest.js 严格保持 68 核心 + 77 扩展 = 145 项不变
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 77);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 145);
});

test('Batch7B-6: isPackaged=true 正式包模式下 19876 HTTP 严格 0 监听/403，而纯 IPC 调试台通道正常工作', async () => {
  const packagedOpts = {
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1', BABY_PLUM_DEV_TRIGGER_PORT: '19876' },
  };

  // 1. 正式包模式下双保险门控严格拒绝，startDevTriggerHttpServer 绝不启动监听
  assert.equal(mainExports.isDevTriggersAllowed(packagedOpts), false);
  const srv = mainExports.startDevTriggerHttpServer(Object.assign({ port: 0 }, packagedOpts));
  assert.equal(srv, null, 'packaged build must strictly never listen on HTTP 19876');

  // 2. 即便直接构造 HTTP handler，正式包模式也一律 403 dev_triggers_disabled
  const server = mainExports.createDevTriggerHttpServer(packagedOpts);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const res = await httpGetJson(port, '/dev/trigger?type=card_showcase&intervalMs=5000&start=1');
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.reason, 'dev_triggers_disabled');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 3. 同一 isPackaged=true 模式下，纯 IPC 调试台通道完全正常工作（无需开启任何网络端口）
  const petSent = [];
  const panelSent = [];
  const timers = makeFakeTimers();
  const cardCtrl = mainExports.createDevCardShowcaseController();
  const pillCtrl = mainExports.createDevPillShowcaseController();
  const ipcDeps = {
    isPackaged: true,
    env: {},
    mainWindow: makeMockWindow(petSent),
    panelWindow: makeMockWindow(panelSent),
    cardController: cardCtrl,
    pillController: pillCtrl,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    log: () => {},
  };

  const cat = mainExports.handleDebugConsoleInvokeInMain({ action: 'get_catalog' }, ipcDeps);
  assert.equal(cat.ok, true);
  assert.equal(cat.cards.length, 44);
  assert.equal(cat.pills.length, 50);

  const sc = mainExports.handleDebugConsoleInvokeInMain(
    { action: 'card_showcase', intervalMs: 5000, startIndex: 0 },
    ipcDeps
  );
  assert.equal(sc.ok, true);
  assert.equal(cardCtrl.isRunning(), true);
  assert.equal(petSent[0].payload.kind, 'card_showcase_step');

  const stopped = mainExports.handleDebugConsoleInvokeInMain({ action: 'showcase_stop' }, ipcDeps);
  assert.equal(stopped.ok, true);
  assert.equal(cardCtrl.isRunning(), false);
  assert.equal(timers.pendingCount(), 0);
});
