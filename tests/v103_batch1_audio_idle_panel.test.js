'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const audioCore = require('../src/core/audio.js');
const v102Drops = require('../src/core/v102_drops.js');
const economyCore = require('../src/core/economy.js');
const storageCore = require('../src/core/storage.js');
const bmfontCore = require('../src/core/isaac_bmfont.js');
const { CoinPool, GOLDEN_PENNY_STREAK_REACT_THRESHOLD } = require('../src/engine/coin_pool.js');
const { EventBus } = require('../src/core/event_bus.js');
const { PetStateMachine, DEFAULT_IDLE_ACTIONS_CONFIG } = require('../src/pet/state_machine.js');
const appCore = require('../src/app.js');
const mainExports = require('../main.js');
const manifest = require('../src/core/isaac_asset_manifest.js');

const DUMMY_WAV_B64 = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ').toString('base64');

function createControllableAudioContext(initialState = 'running', options = {}) {
  const listeners = new Map();
  let state = initialState;
  const startedSources = [];
  const createdSilentBuffers = [];
  const resumeCalls = [];
  let closeCalls = 0;
  let decodeCalls = 0;

  const ctx = {
    sampleRate: options.sampleRate || 48000,
    destination: { kind: 'destination' },
    get state() {
      return state;
    },
    set state(val) {
      state = val;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    emitStateChange(nextState) {
      if (nextState !== undefined) state = nextState;
      const set = listeners.get('statechange');
      if (set) {
        for (const fn of Array.from(set)) fn();
      }
    },
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    },
    createBuffer(channels, length, sampleRate) {
      const buf = { channels, length, sampleRate, isSilentWarmup: true };
      createdSilentBuffers.push(buf);
      return buf;
    },
    createBufferSource() {
      const src = {
        buffer: null,
        onended: null,
        startedAt: null,
        stopped: false,
        connect() {},
        start(when = 0) {
          this.startedAt = when;
          startedSources.push(this);
        },
        stop() {
          this.stopped = true;
        },
      };
      return src;
    },
    decodeAudioData(_ab) {
      decodeCalls += 1;
      return Promise.resolve({ duration: 0.25, decodeId: decodeCalls });
    },
    resume() {
      if (typeof options.onResume === 'function') {
        const ret = options.onResume(ctx);
        resumeCalls.push(ret);
        return ret;
      }
      let resolveFn;
      let rejectFn;
      const promise = new Promise((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
      });
      const entry = {
        promise,
        resolve() {
          state = 'running';
          resolveFn();
        },
        reject(err) {
          rejectFn(err || new Error('resume failed'));
        },
      };
      resumeCalls.push(entry);
      return promise;
    },
    close() {
      closeCalls += 1;
      state = 'closed';
      return Promise.resolve();
    },
    _diag: {
      startedSources,
      createdSilentBuffers,
      resumeCalls,
      get closeCalls() {
        return closeCalls;
      },
      get decodeCalls() {
        return decodeCalls;
      },
    },
  };
  return ctx;
}

// ======================== 模块 1：全局音频首声丢失根治 ========================

test('v1.0.3 Batch1-M1: running 态同步起播 + suspended/interrupted 异步 resume 与 500ms 过期丢弃', async () => {
  assert.equal(audioCore.IDLE_WARMUP_THRESHOLD_MS, 30000);
  assert.equal(audioCore.SILENT_WARMUP_DURATION_MS, 25);
  assert.equal(audioCore.PENDING_RESUME_EXPIRE_MS, 500);

  // 1. running 态保持严格同步 source.start(0) 且 play() 同步返回 true
  let clockMs = 10000;
  const runCtx = createControllableAudioContext('running');
  const mgrRunning = new audioCore.AudioManager({
    audioContextFactory: () => runCtx,
    now: () => clockMs,
  });
  await mgrRunning.preloadFromBundle({ slam: { dataBase64: DUMMY_WAV_B64 } });

  assert.equal(mgrRunning.play('slam'), true);
  assert.equal(runCtx._diag.startedSources.length, 1);
  assert.equal(mgrRunning.getPlayCount('slam'), 1);
  assert.equal(mgrRunning.getLastPlayedSlot(), 'slam');

  // 2. suspended 态等待 resume() 结算后再起播（500ms 内结算 -> 成功起播）
  clockMs = 20000;
  const suspCtx = createControllableAudioContext('suspended');
  const mgrSusp = new audioCore.AudioManager({
    audioContextFactory: () => suspCtx,
    now: () => clockMs,
  });
  await mgrSusp.preloadFromBundle({ flute: { dataBase64: DUMMY_WAV_B64 } });

  assert.equal(mgrSusp.play('flute'), true);
  assert.equal(suspCtx._diag.startedSources.length, 0, 'suspended 时绝不能在 resume 前调用 start(0)');
  assert.equal(suspCtx._diag.resumeCalls.length, 1);

  clockMs += 180; // 180ms <= 500ms 窗口内
  suspCtx._diag.resumeCalls[0].resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(suspCtx._diag.startedSources.length, 1);
  assert.equal(mgrSusp.getPlayCount('flute'), 1);

  // 3. interrupted 态超过 500ms 过期窗口才结算 -> 丢弃陈旧瞬态音，防延迟爆响
  suspCtx.state = 'interrupted';
  clockMs = 30000;
  assert.equal(mgrSusp.play('flute'), true);
  assert.equal(suspCtx._diag.startedSources.length, 1);

  clockMs += 501; // 超出 500ms 窗口
  suspCtx._diag.resumeCalls[1].resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(suspCtx._diag.startedSources.length, 1, '超时陈旧瞬态音必须丢弃');
  assert.equal(mgrSusp.getPlayCount('flute'), 1);
});

test('v1.0.3 Batch1-M1: unlock() 空闲阈值/forceWarmup 静音预热、5s 防抖且零污染计数 + closed/resume 失败单例互斥重建', async () => {
  let clockMs = 100000;
  const contexts = [];
  const mgr = new audioCore.AudioManager({
    audioContextFactory: () => {
      const ctx = createControllableAudioContext('running');
      contexts.push(ctx);
      return ctx;
    },
    now: () => clockMs,
  });
  await mgr.preloadFromBundle({ beep: { dataBase64: DUMMY_WAV_B64 } });
  const firstCtx = contexts[0];

  // 先播放一次真实音效建立 _lastSoundAtMs
  assert.equal(mgr.play('beep'), true);
  assert.equal(mgr.getPlayCount('beep'), 1);
  assert.equal(mgr.getLastPlayedSlot(), 'beep');
  assert.equal(firstCtx._diag.createdSilentBuffers.length, 0);

  // 10s 内未超 30s 阈值，普通 unlock() 不发预热
  clockMs += 10000;
  assert.equal(mgr.unlock(), true);
  assert.equal(firstCtx._diag.createdSilentBuffers.length, 0);

  // 超过 30s 空闲阈值 -> 发送 25ms 零采样静音预热，且严禁污染 _playCounts / _lastPlayedSlot
  clockMs += 25000; // 距上次真实发声 35s >= 30000ms
  assert.equal(mgr.unlock(), true);
  assert.equal(firstCtx._diag.createdSilentBuffers.length, 1);
  assert.equal(
    firstCtx._diag.createdSilentBuffers[0].length,
    Math.round((48000 * audioCore.SILENT_WARMUP_DURATION_MS) / 1000)
  );
  assert.equal(mgr.getPlayCount('beep'), 1);
  assert.equal(mgr.getLastPlayedSlot(), 'beep');

  // 5000ms 冷却防抖期内即使 forceWarmup 也不重复轰炸预热
  clockMs += 2000;
  mgr.unlock({ forceWarmup: true });
  assert.equal(firstCtx._diag.createdSilentBuffers.length, 1);

  // 冷却期过后，即便刚播过真实音效（未超 30s），forceWarmup: true 仍触发一次预热（系统唤醒场景）
  clockMs += 4000;
  mgr.play('beep');
  clockMs += 100;
  mgr.unlock({ forceWarmup: true });
  assert.equal(firstCtx._diag.createdSilentBuffers.length, 2);
  assert.equal(mgr.getPlayCount('beep'), 2);
  assert.equal(mgr.getLastPlayedSlot(), 'beep');

  // statechange 检测到 closed -> 并发触发多次重建只建 1 个新 AudioContext（单例互斥锁）并基于 _rawBuffers 重解码
  const p1 = mgr._rebuildAudioContext('test-lock-1');
  const p2 = mgr._rebuildAudioContext('test-lock-2');
  assert.strictEqual(p1, p2, '重建锁必须复用同一 Promise 防并发重入');
  await p1;
  assert.equal(contexts.length, 2);
  assert.equal(firstCtx._diag.closeCalls, 1);
  assert.equal(contexts[1]._diag.decodeCalls, 1);
  assert.equal(mgr.getDecodedSlotInfo('beep').decoded, true);

  // statechange('closed') 自动触发重建
  contexts[1].emitStateChange('closed');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(contexts.length, 3);
  assert.equal(mgr.getDecodedSlotInfo('beep').decoded, true);

  // resume() 连续失败触发安全重建
  const failContexts = [];
  const failMgr = new audioCore.AudioManager({
    audioContextFactory: () => {
      const isFirst = failContexts.length === 0;
      const ctx = createControllableAudioContext(isFirst ? 'suspended' : 'running', {
        onResume: isFirst ? () => Promise.reject(new Error('device lost')) : undefined,
      });
      failContexts.push(ctx);
      return ctx;
    },
    now: () => clockMs,
  });
  await failMgr.preloadFromBundle({ slam: { dataBase64: DUMMY_WAV_B64 } });
  failMgr.play('slam');
  await new Promise((r) => setImmediate(r));
  assert.equal(failContexts.length, 1); // 首次失败未达阈值
  failMgr.play('slam');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(failContexts.length, 2, '连续 resume 失败后应自动重建 AudioContext');
  assert.equal(failContexts[0]._diag.closeCalls, 1);
  assert.equal(failMgr.getDecodedSlotInfo('slam').decoded, true);
});

test('v1.0.3 Batch1-M1: system-resume 联动 forceWarmup、onPlayUiSfx 补齐 unlock()、state_machine 清除死变量', () => {
  // 1. createForceThroughHandler 在 reason === 'system-resume' 时调用 audioManager.unlock({ forceWarmup: true })
  const unlockCalls = [];
  const fakePassThrough = {
    resetLocksSilently() {},
    forceThrough() {},
  };
  const handler = appCore.createForceThroughHandler({
    passThrough: fakePassThrough,
    audioManager: {
      unlock(opts) {
        unlockCalls.push(opts);
      },
    },
  });
  handler({ reason: 'window-blur' });
  assert.equal(unlockCalls.length, 0);
  handler({ reason: 'system-resume' });
  assert.equal(unlockCalls.length, 1);
  assert.deepEqual(unlockCalls[0], { forceWarmup: true });

  // 2. src/app.js onPlayUiSfx 补齐 audioManager.unlock()
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /bridge\.onPlayUiSfx\(\(payload\)\s*=>\s*\{[\s\S]*?audioManager\.unlock\(\);[\s\S]*?audioManager\.play\(payload\.name\);/);

  // 3. src/pet/state_machine.js _startSlam 中不再存在未使用的 suppressSfx 死变量
  const smSrc = fs.readFileSync(path.join(ROOT, 'src', 'pet', 'state_machine.js'), 'utf8');
  const slamBlock = smSrc.slice(smSrc.indexOf('_startSlam('), smSrc.indexOf('_startSpin('));
  assert.equal(slamBlock.includes('suppressSfx'), false, '_startSlam 不应残留未使用的 suppressSfx 死变量');
});

// ======================== 模块 2 + 模块 3：挂机 100% 稀有池 + 心情幸运接轮盘（上限 11） ========================

test('v1.0.3 Batch1-M2/M3: 心情 >= 80 幸运 +1 接入轮盘（上限 11 / 1.55x / 招式兜底 26.60%）', () => {
  const nowMs = new Date(2026, 4, 10, 12, 0, 0).getTime();
  const today = economyCore.getLocalDateKey(nowMs);

  // 原当日拾取幸运硬币上限仍保持 10
  assert.equal(economyCore.MAX_DAILY_LUCK, 10);
  assert.equal(economyCore.MAX_WHEEL_LUCK, 11);

  // mood < 80 -> +0；mood >= 80 -> +1
  assert.equal(
    economyCore.getEffectiveWheelLuck({ daily_luck: 0, daily_luck_date: today, mood: 79 }, nowMs),
    0
  );
  assert.equal(
    economyCore.getEffectiveWheelLuck({ daily_luck: 0, daily_luck_date: today, mood: 80 }, nowMs),
    1
  );
  assert.equal(
    economyCore.getEffectiveWheelLuck({ daily_luck: 10, daily_luck_date: today, mood: 79 }, nowMs),
    10
  );
  assert.equal(
    economyCore.getEffectiveWheelLuck({ daily_luck: 10, daily_luck_date: today, mood: 80 }, nowMs),
    11
  );
  assert.equal(
    economyCore.getEffectiveWheelLuck({ daily_luck: 99, daily_luck_date: today, mood: 100 }, nowMs),
    11
  );

  // 轮盘幸运上限 11 -> 1.55x；招式满幸运（11）普通金币兜底严格为 26.60%
  assert.equal(v102Drops.MAX_WHEEL_LUCK, 11);
  assert.equal(v102Drops.computeLuckMultiplier(11), 1.55);
  assert.equal(v102Drops.computeLuckMultiplier(50), 1.55);

  const skillMax = v102Drops.computeWheelDistribution('slam', 11);
  assert.equal(skillMax.totalRate, 1);
  assert.ok(Math.abs(skillMax.noneRate - 0.266) < 1e-6, `expected 26.60% fallback, got ${skillMax.noneRate}`);

  // app.js triggerV102ActionRoll 改传 getEffectiveWheelLuck()
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /rollSingleDrop\(action,\s*\{[\s\S]*?dailyLuck:\s*getEffectiveWheelLuck\(\)/);
});

test('v1.0.3 Batch1-M2: 挂机 6 项 100% 稀有归一化池、高稀有 3 项幸运加成、满上限重归一化与全满返回 all_caps_reached', () => {
  const fullAssets = {
    golden_penny: true,
    lucky_penny: true,
    card: true,
    pill: true,
    mega_troll_bomb: true,
    chest_normal: true,
    chest_golden: true,
  };

  // 1. effectiveLuck = 0：严格按 22/22/22/15/11/8 分布，0% 轮空，绝对不含炸弹
  const dist0 = v102Drops.computeWheelDistribution('idle_action', 0);
  assert.equal(dist0.noneRate, 0);
  assert.equal(dist0.totalRate, 1);
  const map0 = new Map(dist0.slots.map((s) => [s.kind, s.rate]));
  assert.equal(map0.size, 6);
  assert.equal(map0.has('mega_troll_bomb'), false);
  assert.ok(Math.abs(map0.get('card') - 0.22) < 1e-6);
  assert.ok(Math.abs(map0.get('pill') - 0.22) < 1e-6);
  assert.ok(Math.abs(map0.get('chest_normal') - 0.22) < 1e-6);
  assert.ok(Math.abs(map0.get('chest_golden') - 0.15) < 1e-6);
  assert.ok(Math.abs(map0.get('lucky_penny') - 0.11) < 1e-6);
  assert.ok(Math.abs(map0.get('golden_penny') - 0.08) < 1e-6);

  // 2. effectiveLuck = 11（1.55x）：仅高稀有 3 项乘 1.55，其余 3 项 1.0x，总和归一化 100%
  const dist11 = v102Drops.computeWheelDistribution('idle_action', 11);
  assert.equal(dist11.noneRate, 0);
  assert.equal(dist11.totalRate, 1);
  const map11 = new Map(dist11.slots.map((s) => [s.kind, s.rate]));
  const totalW11 = 22 + 22 + 22 + 15 * 1.55 + 11 * 1.55 + 8 * 1.55; // 118.7
  assert.ok(Math.abs(map11.get('card') - 22 / totalW11) < 1e-5);
  assert.ok(Math.abs(map11.get('chest_golden') - (15 * 1.55) / totalW11) < 1e-5);
  assert.ok(Math.abs(map11.get('lucky_penny') - (11 * 1.55) / totalW11) < 1e-5);
  assert.ok(Math.abs(map11.get('golden_penny') - (8 * 1.55) / totalW11) < 1e-5);

  // 3. 单类/多类满上限或缺失时对剩余可用项重归一化到 100%，绝不轮空
  for (const rVal of [0.0, 0.25, 0.5, 0.75, 0.9999]) {
    const engine = new v102Drops.V102DropEngine({ random: () => rVal });
    const out = engine.rollSingleDrop('idle_action', {
      dailyLuck: 11,
      availableAssets: Object.assign({}, fullAssets, { lucky_penny: false }),
      activeCounts: { card: 3, pill: 3, chest_normal: 2, golden_penny: 1, chest_golden: 0 },
    });
    assert.equal(out.drop, 'chest_golden', `r=${rVal} 仅剩金箱子可用时必须 100% 命中金箱子`);
    assert.equal(out.suppressNormalCoin, true);
  }

  // 4. 6 类同时全满/不可用 -> 返回 drop: null, reason: 'all_caps_reached'，且绝不掉普通金币
  const engineAllFull = new v102Drops.V102DropEngine({ random: () => 0.1 });
  const allCapped = engineAllFull.rollSingleDrop('idle_action', {
    dailyLuck: 5,
    availableAssets: Object.assign({}, fullAssets, { lucky_penny: false }),
    activeCounts: { card: 3, pill: 3, chest_normal: 2, chest_golden: 2, golden_penny: 1 },
  });
  assert.equal(allCapped.drop, null);
  assert.equal(allCapped.reason, 'all_caps_reached');
  assert.equal(allCapped.suppressNormalCoin, true);

  // 5. 挂机冷却节奏与活力三档乘数（0.85x / 1.0x / 1.25x）保持不变
  assert.equal(DEFAULT_IDLE_ACTIONS_CONFIG.wait_min_ms, 270000);
  assert.equal(DEFAULT_IDLE_ACTIONS_CONFIG.wait_max_ms, 330000);
  const sm = new PetStateMachine({ eventBus: new EventBus() });
  sm.setCareStatus({ vitality: 85, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 0.85);
  sm.setCareStatus({ vitality: 50, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 1.0);
  sm.setCareStatus({ vitality: 20, fullness: 50, mood: 50 });
  assert.equal(sm.getIdleCooldownMultiplier(), 1.25);
});

// ======================== 模块 4：控制面板「小 / 中 / 大」缩放 + 高 DPI 清晰度 ========================

test('v1.0.3 Batch1-M4: panel_size 默认 small + 非法值回退 + 三档缩放 + workArea 92% 夹紧 + Windows 安全改尺寸', () => {
  // 1. Storage 默认值与非法值回退（与桌宠 scale 彻底隔离）
  assert.equal(storageCore.DEFAULT_CONFIG.panel_size, 'small');
  assert.equal(storageCore.DEFAULT_CONFIG.scale, 2);
  assert.equal(storageCore.normalizeConfig({ panel_size: 'medium' }).panel_size, 'medium');
  assert.equal(storageCore.normalizeConfig({ panel_size: 'large' }).panel_size, 'large');
  assert.equal(storageCore.normalizeConfig({ panel_size: 'giant' }).panel_size, 'small');
  assert.equal(storageCore.normalizeConfig({ panel_size: 123 }).panel_size, 'small');

  const st = new storageCore.Storage({ adapter: storageCore.createMemoryAdapter() });
  st.update({ panel_size: 'large', scale: 3 });
  assert.equal(st.load().panel_size, 'large');
  assert.equal(st.load().scale, 3);
  st.update({ panel_size: 'invalid_size' });
  assert.equal(st.load().panel_size, 'large', '非法 patch 不得覆盖已有合法 panel_size');

  // 2. panel_preload.js 白名单包含 panel-size:set
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.match(preloadSrc, /'panel-size:set'/);

  // 3. 三档尺寸映射（大屏 1920x1040 无夹紧）
  const largeWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const mSmall = mainExports.computePanelMetricsForWorkArea('small', largeWorkArea);
  const mMed = mainExports.computePanelMetricsForWorkArea('medium', largeWorkArea);
  const mLarge = mainExports.computePanelMetricsForWorkArea('large', largeWorkArea);
  assert.deepEqual([mSmall.effectiveScale, mSmall.width, mSmall.height], [1.0, 496, 332]);
  assert.deepEqual([mMed.effectiveScale, mMed.width, mMed.height], [1.3, 645, 432]);
  assert.deepEqual([mLarge.effectiveScale, mLarge.width, mLarge.height], [1.5, 744, 498]);

  // 4. 小屏 workArea 92% 安全夹紧：等比下调 effectiveScale，且 width/height 与 effectiveScale 严格一致
  const tinyWorkArea = { x: 0, y: 0, width: 700, height: 500 };
  const mClamped = mainExports.computePanelMetricsForWorkArea('large', tinyWorkArea);
  assert.ok(mClamped.width <= Math.ceil(tinyWorkArea.width * 0.92));
  assert.ok(mClamped.height <= Math.ceil(tinyWorkArea.height * 0.92));
  assert.ok(mClamped.effectiveScale < 1.5);
  assert.equal(mClamped.width, Math.round(496 * mClamped.effectiveScale));
  assert.equal(mClamped.height, Math.round(332 * mClamped.effectiveScale));

  // 5. 面板已打开靠近右下角时切换「大」：安全 setResizable(true)->setBounds->setResizable(false) + setZoomFactor + 就地防越界重夹
  const ops = [];
  const fakeWin = {
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ x: 1400, y: 700, width: 496, height: 332 }),
    setResizable(v) {
      ops.push(['setResizable', v]);
    },
    setBounds(b, animate) {
      ops.push(['setBounds', b, animate]);
    },
    webContents: {
      setZoomFactor(z) {
        ops.push(['setZoomFactor', z]);
      },
    },
  };
  const savedPatches = [];
  const res = mainExports.handleSetPanelSizeInMain('large', {
    savePatch: (p) => savedPatches.push(p),
    panelWindow: fakeWin,
    isPanelOpen: true,
    display: { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: largeWorkArea },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(savedPatches, [{ panel_size: 'large' }]);
  assert.deepEqual(ops[0], ['setResizable', true]);
  assert.equal(ops[1][0], 'setBounds');
  assert.equal(ops[1][2], false);
  const appliedBounds = ops[1][1];
  assert.equal(appliedBounds.width, 744);
  assert.equal(appliedBounds.height, 498);
  assert.ok(appliedBounds.x + appliedBounds.width <= largeWorkArea.width - 8, '右侧不得越界');
  assert.ok(appliedBounds.y + appliedBounds.height <= largeWorkArea.height - 8, '底部不得越界');
  assert.deepEqual(ops[2], ['setResizable', false]);
  assert.deepEqual(ops[3], ['setZoomFactor', 1.5]);

  // 6. handlePanelCommandPayload 转发 panel-size:set
  const receivedSizes = [];
  const handled = mainExports.handlePanelCommandPayload(
    { action: 'panel-size:set', value: 'medium' },
    { handleSetPanelSize: (v) => receivedSizes.push(v) }
  );
  assert.equal(handled, true);
  assert.deepEqual(receivedSizes, ['medium']);
});

test('v1.0.3 Batch1-M4: IsaacBMFont DPR 物理画布缩放、panel.js bmCache DPR 缓存与设置页通栏 UI 落位', () => {
  // 1. IsaacBMFont.renderToCanvasElement 按 dpr 缩放物理宽高，CSS 保持逻辑宽高，并以 scale*dpr 绘制
  const bm = new bmfontCore.IsaacBMFont();
  const drawCalls = [];
  const origDrawText = bm.drawText.bind(bm);
  bm.drawText = (ctx, text, x, y, opts) => {
    drawCalls.push({ text, x, y, scale: opts.scale });
    return origDrawText(ctx, text, x, y, opts);
  };
  const mockCanvas = {
    width: 0,
    height: 0,
    style: {},
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        fillText() {},
        measureText: () => ({ width: 12 }),
      };
    },
  };

  const r1 = bm.renderToCanvasElement(mockCanvas, '面板尺寸', { scale: 0.72, dpr: 1 });
  const r2 = bm.renderToCanvasElement(mockCanvas, '面板尺寸', { scale: 0.72, dpr: 1.95 });
  assert.equal(r2.width, r1.width, 'CSS 逻辑宽度必须保持一致');
  assert.equal(r2.height, r1.height, 'CSS 逻辑高度必须保持一致');
  assert.equal(mockCanvas.style.width, `${r1.width}px`);
  assert.equal(mockCanvas.width, Math.ceil(r1.width * 1.95));
  assert.equal(mockCanvas.height, Math.ceil(r1.height * 1.95));
  assert.ok(Math.abs(drawCalls[1].scale - 0.72 * 1.95) < 1e-6);

  // dpr 上限夹紧至 3
  const r4 = bm.renderToCanvasElement(mockCanvas, '大', { scale: 0.64, dpr: 4.5 });
  assert.equal(r4.dpr, 3);

  // 2. panel.js bmCache key 含 dpr，且 resize / panelSize 切换时清空重建并重绘
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  assert.match(panelJs, /const key = `\$\{bmMode\}\|\$\{dpr\}\|\$\{str\}/);
  assert.match(panelJs, /window\.addEventListener\('resize'/);
  assert.match(panelJs, /invalidateBmCacheAndRepaint/);
  assert.match(panelJs, /bridge\.sendCommand\('panel-size:set',\s*nextSize\)/);

  // 3. panel.html：移除顶部独立「面板尺寸」整行，原左列第 3 行「启动溜溜笛」槽位替换为「面板尺寸」单格循环按钮（小→中→大→小）
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  assert.equal(panelHtml.includes('setting-panel-size-row'), false, '顶部独立面板尺寸行必须已移除');
  assert.equal(panelHtml.includes('toggle-startup-flute'), false, '独立启动溜溜笛开关必须已合并移除');
  const gridMatch = panelHtml.match(/<div class="settings-toggle-grid"[\s\S]*?<\/div>\s*<div class="setting-row settings-ops-row">/);
  assert.ok(gridMatch, 'settings-toggle-grid 必须存在');
  const gridHtml = gridMatch[0];
  assert.match(gridHtml, /data-bm-static="面板尺寸"\s+data-bm-scale="0\.64"/);
  assert.ok(gridHtml.includes('id="btn-panel-size-cycle"'));
  assert.ok(gridHtml.includes('id="bm-panel-size-cycle"'));
});

// ======================== 模块 5：金硬币连弹 >10 次彩蛋 ========================

test('v1.0.3 Batch1-M5: 金硬币第 10 次不触、第 11 次触 1 次、第 12/13 次不重触、消失重生归零、0 掉落且不打断拖拽/技能', () => {
  assert.equal(GOLDEN_PENNY_STREAK_REACT_THRESHOLD, 10);
  assert.equal(v102Drops.GOLDEN_PENNY_STREAK_REACT_THRESHOLD, 10);

  // 校验选用的叫声槽位严格属于 145 项锁定资产清单
  const sfxSlot = appCore.GOLDEN_PENNY_STREAK_SFX_SLOT;
  assert.equal(sfxSlot, 'flute');
  assert.ok(
    manifest.SFX_ASSET_MAPPINGS.some((m) => m.slot === sfxSlot),
    `选用槽位 ${sfxSlot} 必须存在于锁定清单中`
  );

  // 1. 同一枚金硬币连续再现计数校验（固定 rng=0.5 >= 0.08 保证每次均再现不消失）
  let forceDisappear = false;
  const bus = new EventBus();
  const streakEvents = [];
  bus.on('coin:golden_streak_react', (e) => streakEvents.push(e));

  const pool = new CoinPool({
    eventBus: bus,
    random: () => (forceDisappear ? 0.01 : 0.5),
  });
  const wa = { x: 0, y: 0, width: 1280, height: 720 };
  const vp = { width: 1280, height: 720 };

  const slot = pool.spawnCoin({ kind: 'golden', originX: 400, originY: 300, workArea: wa, viewport: vp });
  assert.ok(slot);
  slot.animTick = 10; // 允许点击

  // 第 1..10 次再现：均不触发彩蛋
  for (let i = 1; i <= 10; i += 1) {
    const res = pool.collectCoinAt(slot.x, slot.y, i * 1000, { workArea: wa, viewport: vp });
    assert.ok(res && res.disappeared === false);
    assert.equal(res.respawnCount, i);
    assert.equal(res.streakTriggered, false, `第 ${i} 次再现不应触发`);
    assert.equal(res.streakReacted, false);
  }
  assert.equal(streakEvents.length, 0);

  // 第 11 次再现：精确触发 1 次并置 streakReacted = true
  const res11 = pool.collectCoinAt(slot.x, slot.y, 11000, { workArea: wa, viewport: vp });
  assert.equal(res11.respawnCount, 11);
  assert.equal(res11.streakTriggered, true);
  assert.equal(res11.streakReacted, true);
  assert.equal(streakEvents.length, 1);

  // 第 12、13 次再现：防重标志生效，绝不重复触发
  for (let i = 12; i <= 13; i += 1) {
    const res = pool.collectCoinAt(slot.x, slot.y, i * 1000, { workArea: wa, viewport: vp });
    assert.equal(res.respawnCount, i);
    assert.equal(res.streakTriggered, false, `第 ${i} 次再现不得重复触发`);
    assert.equal(res.streakReacted, true);
  }
  assert.equal(streakEvents.length, 1);

  // 消失后再生新金硬币：计数与防重标志归零，新硬币第 11 次再现可再次触发 1 次
  forceDisappear = true;
  const resGone = pool.collectCoinAt(slot.x, slot.y, 14000, { workArea: wa, viewport: vp });
  assert.equal(resGone.disappeared, true);
  assert.equal(resGone.streakTriggered, false);
  pool.update(1000, 15000); // 推进 collect 动画回收槽位
  pool.update(1000, 16000);
  assert.equal(pool.getActiveCountByKind('golden'), 0);

  forceDisappear = false;
  const slot2 = pool.spawnCoin({ kind: 'golden', originX: 500, originY: 360, workArea: wa, viewport: vp });
  assert.ok(slot2);
  slot2.animTick = 10;
  for (let i = 1; i <= 10; i += 1) {
    const r = pool.collectCoinAt(slot2.x, slot2.y, 20000 + i * 500, { workArea: wa, viewport: vp });
    assert.equal(r.streakTriggered, false);
  }
  const r2_11 = pool.collectCoinAt(slot2.x, slot2.y, 30000, { workArea: wa, viewport: vp });
  assert.equal(r2_11.streakTriggered, true);
  assert.equal(streakEvents.length, 2);

  // 2. 糖梅反应校验：仅在可见、未收起、idle 态摆衍生微表情；0 pet:idle_action、0 掉落、不打断拖拽与技能
  const smBus = new EventBus();
  const idleActionEmits = [];
  let coinSpawns = 0;
  smBus.on('pet:idle_action', (e) => idleActionEmits.push(e));
  const sm = new PetStateMachine({
    eventBus: smBus,
    enableSkills: true,
    onSpawnCoin: () => {
      coinSpawns += 1;
    },
  });
  const playedSfx = [];
  const fakeAudio = {
    unlock() {},
    play(name) {
      playedSfx.push(name);
      return true;
    },
  };

  // idle + 可见 + 未收起 -> 叫声 + 衍生微表情，且 0 idle_action、0 掉落
  const reactIdle = appCore.triggerGoldenPennyStreakReaction({
    audioManager: fakeAudio,
    stateMachine: sm,
    fluteMode: { isSpared: () => false },
  });
  assert.equal(reactIdle.playedSfx, true);
  assert.equal(reactIdle.triggeredExpression, true);
  assert.deepEqual(playedSfx, ['flute']);
  assert.equal(sm.getMicroExpression().id, appCore.GOLDEN_PENNY_STREAK_EXPRESSION_ID);
  assert.equal(idleActionEmits.length, 0, '绝不能发射 pet:idle_action');
  assert.equal(coinSpawns, 0, '绝不能触发额外掉落');

  // 拖拽态 -> 严禁打断拖拽
  smBus.emit('pet:drag_start', { x: 100, y: 100, timestamp: 100 });
  assert.equal(sm.getState(), 'dragging');
  const reactDrag = appCore.triggerGoldenPennyStreakReaction({
    audioManager: fakeAudio,
    stateMachine: sm,
    fluteMode: { isSpared: () => false },
  });
  assert.equal(reactDrag.triggeredExpression, false);
  assert.equal(sm.getState(), 'dragging');
  smBus.emit('pet:drag_end', { x: 100, y: 100, timestamp: 200 });

  // 技能执行中（slam）-> 严禁打断技能
  smBus.emit('pet:single_click', { x: 100, y: 100, timestamp: 300 });
  assert.equal(sm.getState(), 'slam');
  const reactSkill = appCore.triggerGoldenPennyStreakReaction({
    audioManager: fakeAudio,
    stateMachine: sm,
    fluteMode: { isSpared: () => false },
  });
  assert.equal(reactSkill.triggeredExpression, false);
  assert.equal(sm.getState(), 'slam');

  // 收起态 -> 不叫不摆表情
  const countBeforeSpared = playedSfx.length;
  const reactSpared = appCore.triggerGoldenPennyStreakReaction({
    audioManager: fakeAudio,
    stateMachine: sm,
    fluteMode: { isSpared: () => true },
  });
  assert.equal(reactSpared.reacted, false);
  assert.equal(playedSfx.length, countBeforeSpared);
});

// ======================== 红线复核 ========================

test('v1.0.3 Batch1 红线守卫：163 项资产清单精确校验、19876 正式包零监听与 v1.0.3 更新公告完好', () => {
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);
  assert.equal(
    mainExports.isDevTriggersAllowed({ isPackaged: true, env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' } }),
    false
  );
  assert.equal(mainExports.RELEASE_NOTICE_VERSION, '1.0.3');
});
