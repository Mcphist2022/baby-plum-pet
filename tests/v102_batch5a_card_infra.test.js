'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const manifest = require('../src/core/isaac_asset_manifest.js');
const importer = require('../src/core/isaac_importer.js');
const {
  AudioManager,
  DEFAULT_SLOT_GAINS,
  DEFAULT_SLOT_FALLBACKS,
  DEFAULT_SLOT_VARIANTS,
  DEFAULT_SLOT_ALIASES,
} = require('../src/core/audio.js');
const { EventBus } = require('../src/core/event_bus.js');
const { PetStateMachine } = require('../src/pet/state_machine.js');
const { parseAnm2Xml, sampleAnm2Layers } = require('../src/pet/sprite_loader.js');
const {
  SpecialDropPool,
  SPECIAL_DROP_KINDS,
  SPECIAL_DROP_META,
  SPECIAL_DROP_POOL_DEFAULTS,
  isValidSpecialDropKind,
} = require('../src/pet/special_drop_pool.js');
const { Renderer, computeItemUnlockBannerLayout, computeSpecialDropRenderMetrics } = require('../src/engine/renderer.js');
const basementCore = require('../src/core/basement.js');
const itemCatalogCore = require('../src/core/item_catalog.js');
const economyCore = require('../src/core/economy.js');
const mainExports = require('../main.js');

const SKILLS_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'skills.json'), 'utf8'));

function makeMinimalWavBuffer(payloadBytes = 4) {
  const buf = Buffer.alloc(44 + payloadBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + payloadBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(22050, 24);
  buf.writeUInt32LE(44100, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(payloadBytes, 40);
  return buf;
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(body) });
        } catch (err) {
          reject(new Error(`invalid JSON (${res.statusCode}): ${body}`));
        }
      });
    });
    req.on('error', reject);
  });
}

function makeMockCanvas() {
  const ops = [];
  const stack = [];
  let curScaleX = 1;
  let curScaleY = 1;
  const ctx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    setTransform() {
      curScaleX = 1;
      curScaleY = 1;
    },
    clearRect() {},
    save() {
      stack.push({ scaleX: curScaleX, scaleY: curScaleY });
    },
    restore() {
      const prev = stack.pop();
      if (prev) {
        curScaleX = prev.scaleX;
        curScaleY = prev.scaleY;
      }
    },
    translate() {},
    scale(sx, sy) {
      curScaleX *= sx;
      curScaleY *= sy;
    },
    rotate() {},
    beginPath() {},
    arc(x, y, r) {
      ops.push({ op: 'arc', x, y, r, strokeStyle: this.strokeStyle });
    },
    ellipse(x, y, rx, ry) {
      ops.push({ op: 'ellipse', x, y, rx, ry });
    },
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, smoothing: this.imageSmoothingEnabled });
    },
    strokeRect(x, y, w, h) {
      ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: this.strokeStyle });
    },
    fillText(text, x, y) {
      ops.push({ op: 'fillText', text, x, y, fillStyle: this.fillStyle });
    },
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      ops.push({
        op: 'drawImage',
        tag: img && img.tag ? img.tag : 'img',
        sx,
        sy,
        sw,
        sh,
        dx,
        dy,
        dw,
        dh,
        scaleX: curScaleX,
        scaleY: curScaleY,
        effectiveW: Math.round(dw * Math.abs(curScaleX)),
        effectiveH: Math.round(dh * Math.abs(curScaleY)),
        smoothing: this.imageSmoothingEnabled,
      });
    },
  };
  const canvas = { width: 800, height: 600, style: {}, getContext: () => ctx };
  return { canvas, ctx, ops };
}

function makeHeartPickupAnm2Xml(yCrop, flashOffsets = [100, 0, 0]) {
  const [ro, go, bo] = flashOffsets;
  return `<AnimatedActor>
  <Info Fps="30" />
  <Content>
    <Spritesheets><Spritesheet Path="Items/Pick Ups/Pickup_001_Heart.png" Id="0" /></Spritesheets>
    <Layers>
      <Layer Name="body" Id="0" SpritesheetId="0" />
      <Layer Name="fx" Id="1" SpritesheetId="0" />
    </Layers>
    <Events><Event Name="DropSound" Id="0" /></Events>
  </Content>
  <Animations DefaultAnimation="Idle">
    <Animation Name="Idle" FrameNum="15" Loop="true">
      <LayerAnimations>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="100" YScale="100" Delay="9" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="false" />
          <Frame XPosition="0" YPosition="0" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="130" YScale="70" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="80" YScale="120" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="${ro}" GreenOffset="${go}" BlueOffset="${bo}" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="120" YScale="80" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
    <Animation Name="Appear" FrameNum="33" Loop="false">
      <LayerAnimations>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="64" YCrop="0" Width="32" Height="32" XScale="100" YScale="100" Delay="5" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="64" YCrop="0" Width="32" Height="32" XScale="100" YScale="100" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-5" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="20" YScale="180" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-37" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="140" YScale="80" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-24" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="90" YScale="110" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="${ro}" GreenOffset="${go}" BlueOffset="${bo}" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-26" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="100" YScale="100" Delay="10" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-9" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="30" YScale="180" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="170" YScale="30" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="80" YScale="120" Delay="2" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="100" YScale="100" Delay="4" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="true" />
        </LayerAnimation>
      </LayerAnimations>
      <Triggers><Trigger EventId="0" AtFrame="25" /></Triggers>
    </Animation>
    <Animation Name="Collect" FrameNum="12" Loop="false">
      <LayerAnimations>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="0" Width="32" Height="32" XScale="170" YScale="80" Delay="5" Visible="true" RedTint="0" GreenTint="0" BlueTint="0" AlphaTint="255" RedOffset="${ro}" GreenOffset="${go}" BlueOffset="${bo}" Rotation="0" Interpolated="false" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="0" Width="32" Height="32" XScale="100" YScale="100" Delay="7" Visible="false" RedTint="0" GreenTint="0" BlueTint="0" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="false" />
        </LayerAnimation>
        <LayerAnimation LayerId="0" Visible="true">
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="100" YScale="100" Delay="3" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="false" />
          <Frame XPosition="0" YPosition="-1" XPivot="16" YPivot="20" XCrop="0" YCrop="${yCrop}" Width="32" Height="32" XScale="100" YScale="100" Delay="9" Visible="false" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="false" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
  </Animations>
</AnimatedActor>`;
}

function makeKeyPickupAnm2Xml() {
  return `<AnimatedActor>
  <Info Fps="30" />
  <Content>
    <Spritesheets><Spritesheet Path="Items/Pick Ups/Pickup_003_Key.png" Id="0" /></Spritesheets>
    <Layers>
      <Layer Name="body" Id="0" SpritesheetId="0" />
      <Layer Name="Effect" Id="1" SpritesheetId="0" />
    </Layers>
    <Events><Event Name="DropSound" Id="0" /></Events>
  </Content>
  <Animations DefaultAnimation="Idle">
    <Animation Name="Idle" FrameNum="42" Loop="true">
      <LayerAnimations>
        <LayerAnimation LayerId="0" Visible="true">
          <Frame XPosition="1" YPosition="2" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="100" YScale="100" Delay="42" Visible="true" RedTint="255" GreenTint="255" BlueTint="255" AlphaTint="255" RedOffset="0" GreenOffset="0" BlueOffset="0" Rotation="0" Interpolated="false" />
        </LayerAnimation>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="32" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="4" Visible="false" />
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="32" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="true" />
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="40" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="true" />
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="40" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="25" Visible="false" />
          <Frame XPosition="6" YPosition="-10" XPivot="4" YPivot="8" XCrop="48" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="true" />
          <Frame XPosition="6" YPosition="-10" XPivot="4" YPivot="8" XCrop="56" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="true" />
          <Frame XPosition="6" YPosition="-10" XPivot="4" YPivot="8" XCrop="56" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="false" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
    <Animation Name="Appear" FrameNum="33" Loop="false">
      <LayerAnimations>
        <LayerAnimation LayerId="0" Visible="true">
          <Frame XPosition="1" YPosition="15" XPivot="8" YPivot="25" XCrop="0" YCrop="25" Width="16" Height="7" XScale="100" YScale="100" Delay="7" Visible="true" Interpolated="true" />
          <Frame XPosition="1" YPosition="-38" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="150" YScale="70" Delay="18" Visible="true" Interpolated="true" />
          <Frame XPosition="1" YPosition="2" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="200" YScale="60" Delay="2" Visible="true" Interpolated="true" />
          <Frame XPosition="1" YPosition="2" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="100" YScale="100" Delay="6" Visible="true" Interpolated="false" />
        </LayerAnimation>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="32" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="14" Visible="false" />
          <Frame XPosition="-3" YPosition="-37" XPivot="4" YPivot="8" XCrop="40" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="3" Visible="true" />
          <Frame XPosition="-3" YPosition="-14" XPivot="4" YPivot="8" XCrop="40" YCrop="32" Width="8" Height="16" XScale="100" YScale="100" Delay="1" Visible="false" />
        </LayerAnimation>
      </LayerAnimations>
      <Triggers><Trigger EventId="0" AtFrame="25" /></Triggers>
    </Animation>
    <Animation Name="Collect" FrameNum="12" Loop="false">
      <LayerAnimations>
        <LayerAnimation LayerId="1" Visible="true">
          <Frame XPosition="1" YPosition="2" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="220" YScale="40" Delay="5" Visible="true" RedOffset="255" GreenOffset="255" BlueOffset="255" />
          <Frame XPosition="1" YPosition="2" XPivot="8" YPivot="25" XCrop="0" YCrop="0" Width="16" Height="32" XScale="100" YScale="100" Delay="7" Visible="false" />
        </LayerAnimation>
      </LayerAnimations>
    </Animation>
  </Animations>
</AnimatedActor>`;
}

test('Batch5A-1: 两段式原版死亡音效（defeat_splat + defeat 双变体轮播 + RIFF校验 + 68核心回退）与 @0/@51 精确时间轴', async () => {
  // 1. 清单数量与精确源路径校验（v1.0.3 Batch 2B：68 核心 + 95 扩展 = 163 总活跃）
  assert.equal(manifest.CORE_REQUIRED_FILES.length, 68);
  assert.equal(manifest.V102_EXTENDED_FILES.length, 95);
  assert.equal(manifest.ALL_ACTIVE_FILES.length, 163);

  const bySlot = new Map(manifest.V102_SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  assert.deepEqual(bySlot.get('defeat_splat').sources, ['resources/sfx/death burst small.wav']);
  assert.deepEqual(bySlot.get('defeat_0').sources, ['resources/sfx/death_burst_large_0.wav']);
  assert.deepEqual(bySlot.get('defeat_2').sources, ['resources/sfx/death_burst_large_2.wav']);
  assert.ok(mainExports.V102_SFX_SLOTS.includes('defeat_splat'));
  assert.ok(mainExports.V102_SFX_SLOTS.includes('defeat_0'));
  assert.ok(mainExports.V102_SFX_SLOTS.includes('defeat_2'));

  // 2. RIFF/WAVE 校验与 scanSfxBundleOnce 防损坏兜底
  const validWav = makeMinimalWavBuffer(8);
  const corruptWav = Buffer.from('NOT_A_WAV_FILE_123456', 'utf8');
  assert.equal(importer.inspectRiffWaveHeader(validWav).valid, true);
  assert.equal(importer.inspectRiffWaveHeader(corruptWav).valid, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-b5a-sfx-'));
  try {
    const sfxDir = path.join(tmpDir, 'assets', 'raw', 'v102', 'sfx');
    fs.mkdirSync(sfxDir, { recursive: true });
    fs.writeFileSync(path.join(sfxDir, 'defeat_splat.wav'), validWav);
    fs.writeFileSync(path.join(sfxDir, 'defeat_0.wav'), validWav);
    fs.writeFileSync(path.join(sfxDir, 'defeat_2.wav'), corruptWav);

    const scanned = mainExports.scanSfxBundleOnce(null, {
      userDataDir: tmpDir,
      resourcesPath: null,
      appRootDir: null,
    });
    assert.ok(scanned.defeat_splat && scanned.defeat_splat.dataBase64);
    assert.ok(scanned.defeat_0 && scanned.defeat_0.dataBase64);
    assert.equal(scanned.defeat_2, null, 'corrupt non-RIFF wav must be safely skipped');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. AudioManager 增益、双变体随机轮播与 68 核心态兜底回退
  assert.equal(DEFAULT_SLOT_GAINS.defeat_splat, 1.0);
  assert.equal(DEFAULT_SLOT_GAINS.defeat_0, 0.95);
  assert.equal(DEFAULT_SLOT_GAINS.defeat_2, 0.95);
  assert.deepEqual(Array.from(DEFAULT_SLOT_VARIANTS.defeat), ['defeat_0', 'defeat_2']);
  assert.ok(DEFAULT_SLOT_FALLBACKS.defeat_splat.includes('slam'));
  assert.ok(DEFAULT_SLOT_FALLBACKS.defeat.includes('explosion_strong1'));

  const rolls = [0.1, 0.9];
  let rollIdx = 0;
  const fakeCtx = {
    state: 'running',
    destination: {},
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    },
    createBufferSource() {
      return { buffer: null, connect() {}, start() {}, stop() {}, onended: null };
    },
    decodeAudioData(_ab, ok) {
      ok({ duration: 0.35 });
    },
  };
  const mgr = new AudioManager({
    audioContextFactory: () => fakeCtx,
    muted: false,
    sfxVolume: 5,
    randomFn: () => rolls[rollIdx++ % rolls.length],
  });
  const b64 = validWav.toString('base64');
  await mgr.preloadFromBundle({
    defeat_splat: { dataBase64: b64 },
    defeat_0: { dataBase64: b64 },
    defeat_2: { dataBase64: b64 },
  });

  assert.equal(mgr.play('defeat_splat'), true);
  assert.equal(mgr.getLastPlayedSlot(), 'defeat_splat');

  assert.equal(mgr.play('defeat'), true);
  assert.equal(mgr.getLastPlayedSlot(), 'defeat_0');
  assert.equal(mgr.play('defeat'), true);
  assert.equal(mgr.getLastPlayedSlot(), 'defeat_2');

  // 68 核心态：缺失 v102 死亡音效时安全回退至核心 slam / explosion_strong1
  const legacyMgr = new AudioManager({
    audioContextFactory: () => fakeCtx,
    muted: false,
    sfxVolume: 5,
  });
  await legacyMgr.preloadFromBundle({
    slam: { dataBase64: b64 },
    explosion_strong1: { dataBase64: b64 },
  });
  assert.equal(legacyMgr.play('defeat_splat'), true);
  assert.equal(legacyMgr.getLastPlayedSlot(), 'slam');
  assert.equal(legacyMgr.play('defeat'), true);
  assert.equal(legacyMgr.getLastPlayedSlot(), 'explosion_strong1');

  // 4. 状态机 Death 两段式时间轴：@0 播 defeat_splat；@10..@50 不提前炸泪弹不播 defeat；@51 同帧同步爆开 + 隐藏 + 3s Descend 复活
  const bus = new EventBus();
  const timelineEvents = [];
  const stateChanges = [];
  let spawnedCoins = 0;

  bus.on('pet:state_change', (e) => stateChanges.push(e));
  bus.on('audio:play', (e) => timelineEvents.push({ kind: 'audio', name: e.name, ts: e.timestamp }));
  bus.on('pet:hide', (e) => timelineEvents.push({ kind: 'hide', reason: e.reason, ts: e.timestamp }));
  bus.on('pet:revive', (e) => timelineEvents.push({ kind: 'revive', ts: e.timestamp }));

  const sm = new PetStateMachine({
    eventBus: bus,
    skillsConfig: SKILLS_CONFIG,
    onSpawnBullet: (b) => timelineEvents.push({ kind: 'bullet', ts: b.timestamp }),
    onSpawnStain: () => timelineEvents.push({ kind: 'stain', ts: currentNow }),
    onSpawnSmoke: () => timelineEvents.push({ kind: 'smoke', ts: currentNow }),
    onSpawnCoin: () => {
      spawnedCoins += 1;
    },
  });

  let currentNow = 1000;
  assert.equal(sm.triggerCardDeath(currentNow), true);
  assert.equal(sm.getState(), 'hidden');
  assert.equal(sm.getAnimationState().name, 'Death');
  assert.equal(sm.isPetVisible(), true);
  assert.equal(
    timelineEvents.filter((e) => e.kind === 'audio' && e.name === 'defeat_splat').length,
    1,
    '@0 must immediately emit defeat_splat'
  );

  // 推进到 @10（约 367ms）乃至 @50（1667ms，tick = 50 < 51）
  for (let frame = 1; frame <= 50; frame += 1) {
    currentNow += 1000 / 30;
    sm.update(1000 / 30, currentNow);
  }
  assert.equal(timelineEvents.filter((e) => e.kind === 'bullet').length, 0, '@10..@50 must NOT fire red tears early');
  assert.equal(timelineEvents.filter((e) => e.kind === 'stain').length, 0, '@10..@50 must NOT spawn blood puddle early');
  assert.equal(timelineEvents.filter((e) => e.kind === 'smoke').length, 0, '@10..@50 must NOT spawn smoke early');
  assert.equal(
    timelineEvents.filter((e) => e.kind === 'audio' && e.name === 'defeat').length,
    0,
    '@10..@50 must NOT play defeat early'
  );
  assert.equal(sm.isPetVisible(), true, 'pet must remain visible during @1..@50 crying shake');

  // 第 51 帧（@51）：同一帧同步触发 defeat + 红泪弹 + 血泊 + 像素烟雾 + 隐藏本体
  currentNow += 1000 / 30;
  sm.update(1000 / 30, currentNow);
  const at51Defeat = timelineEvents.filter((e) => e.kind === 'audio' && e.name === 'defeat');
  const at51Bullets = timelineEvents.filter((e) => e.kind === 'bullet');
  const at51Stains = timelineEvents.filter((e) => e.kind === 'stain');
  const at51Smokes = timelineEvents.filter((e) => e.kind === 'smoke');
  assert.equal(at51Defeat.length, 1, '@51 must emit defeat');
  assert.ok(at51Bullets.length >= 18, '@51 must emit ring of red tears');
  assert.equal(at51Stains.length, 1, '@51 must emit blood puddle');
  assert.equal(at51Smokes.length, 1, '@51 must emit pixel smoke');
  assert.equal(sm.isPetVisible(), false, '@51 must hide pet body');

  // 继续推进 3s 隐藏 + 37 帧 Descend 复活
  for (let i = 0; i < 160; i += 1) {
    currentNow += 33;
    sm.update(33, currentNow);
  }
  assert.equal(sm.getState(), 'idle');
  assert.equal(sm.isPetVisible(), true);
  assert.equal(spawnedCoins, 0, 'fromCard Death must never drop coins');
  assert.equal(stateChanges.find((s) => s.to === 'hidden').fromCard, true);
});

test('Batch5A-2: special_drop_pool 原版 .anm2 Appear(33f)->DropSound@25->Idle(15f/42f) 状态机、魂心(0,32,32,32)裁切、音效映射与68核心降级', async () => {
  assert.deepEqual(Array.from(SPECIAL_DROP_KINDS), ['heart_red', 'heart_soul', 'key']);
  assert.equal(isValidSpecialDropKind('heart_red'), true);
  assert.equal(isValidSpecialDropKind('heart_soul'), true);
  assert.equal(isValidSpecialDropKind('key'), true);
  assert.equal(isValidSpecialDropKind('unknown'), false);
  assert.equal(SPECIAL_DROP_META.heart_red.supplyId, 'heart_candy');
  assert.equal(SPECIAL_DROP_META.heart_soul.supplyId, 'soul_soda');
  assert.equal(SPECIAL_DROP_META.key.action, 'grant_key');
  assert.equal(SPECIAL_DROP_META.heart_red.dropSfx, 'heart_drop');
  assert.equal(SPECIAL_DROP_META.heart_soul.dropSfx, 'heart_drop');
  assert.equal(SPECIAL_DROP_META.key.dropSfx, 'key_drop');
  assert.equal(SPECIAL_DROP_META.heart_red.pickupSfx, 'heart_red_pickup');
  assert.equal(SPECIAL_DROP_META.heart_soul.pickupSfx, 'heart_soul_pickup');
  assert.equal(SPECIAL_DROP_META.key.pickupSfx, 'key_pickup');
  assert.equal(SPECIAL_DROP_POOL_DEFAULTS.appearTicks, 33);
  assert.equal(SPECIAL_DROP_POOL_DEFAULTS.dropSoundTick, 25);
  assert.equal(SPECIAL_DROP_POOL_DEFAULTS.heartIdleTicks, 15);
  assert.equal(SPECIAL_DROP_POOL_DEFAULTS.keyIdleTicks, 42);
  assert.equal(SPECIAL_DROP_POOL_DEFAULTS.hitRadiusPx, 30);

  // 1. 清单 9 个新增原版资产路径与复用别名核验（heart_soul_pickup 零磁盘重复文件）
  const directByTarget = new Map(manifest.V102_DIRECT_ASSET_MAPPINGS.map((m) => [m.targetRel, m]));
  assert.deepEqual(directByTarget.get('v102/pickups/005.011_heart.anm2').sources, ['resources/gfx/005.011_heart.anm2']);
  assert.deepEqual(directByTarget.get('v102/pickups/005.013_heart (soul).anm2').sources, ['resources/gfx/005.013_heart (soul).anm2']);
  assert.deepEqual(directByTarget.get('v102/pickups/005.031_key.anm2').sources, ['resources/gfx/005.031_key.anm2']);
  assert.deepEqual(directByTarget.get('v102/pickups/pickup_001_heart.png').sources, ['resources/gfx/items/pick ups/pickup_001_heart.png']);
  assert.deepEqual(directByTarget.get('v102/pickups/pickup_003_key.png').sources, ['resources/gfx/items/pick ups/pickup_003_key.png']);

  const sfxBySlot = new Map(manifest.V102_SFX_ASSET_MAPPINGS.map((m) => [m.slot, m]));
  assert.deepEqual(sfxBySlot.get('heart_drop').sources, ['resources/sfx/meat feet slow.wav']);
  assert.deepEqual(sfxBySlot.get('heart_red_pickup').sources, ['resources/sfx/heartin.wav']);
  assert.deepEqual(sfxBySlot.get('key_drop').sources, ['resources/sfx/feedback/key drop 2.wav']);
  assert.deepEqual(sfxBySlot.get('key_pickup').sources, ['resources/sfx/feedback/key pickup guantlet 4.wav']);
  assert.equal(sfxBySlot.has('heart_soul_pickup'), false, 'heart_soul_pickup must reuse card_holy.wav with zero duplicate wav on disk');
  assert.equal(DEFAULT_SLOT_ALIASES.heart_soul_pickup, 'card_holy');
  assert.ok(DEFAULT_SLOT_GAINS.heart_drop > 0);
  assert.ok(DEFAULT_SLOT_GAINS.heart_red_pickup > 0);
  assert.ok(DEFAULT_SLOT_GAINS.heart_soul_pickup > 0);
  assert.ok(DEFAULT_SLOT_GAINS.key_drop > 0);
  assert.ok(DEFAULT_SLOT_GAINS.key_pickup > 0);
  assert.equal(DEFAULT_SLOT_FALLBACKS.key_pickup.includes('unlock'), false, 'key_pickup must NEVER fall back to unlock');

  // 确认 AudioManager 路由：heart_red_pickup / heart_soul_pickup->card_holy(独立增益) / key_pickup，且 68 核心态安全回退
  const localGains = [];
  const fakeCtx = {
    state: 'running',
    destination: {},
    createGain() {
      const g = { gain: { value: 1 }, connect() {} };
      localGains.push(g);
      return g;
    },
    createBufferSource() {
      return { buffer: null, connect() {}, start() {}, stop() {}, onended: null };
    },
    decodeAudioData(_ab, ok) {
      ok({ duration: 0.25 });
    },
  };
  const validWavB64 = makeMinimalWavBuffer(8).toString('base64');
  const audioMgr = new AudioManager({
    audioContextFactory: () => fakeCtx,
    muted: false,
    sfxVolume: 5,
    slotGains: { heart_soul_pickup: 0.88 },
  });
  await audioMgr.preloadFromBundle({
    heart_drop: { dataBase64: validWavB64 },
    heart_red_pickup: { dataBase64: validWavB64 },
    card_holy: { dataBase64: validWavB64 },
    key_drop: { dataBase64: validWavB64 },
    key_pickup: { dataBase64: validWavB64 },
  });
  assert.equal(audioMgr.has('heart_soul_pickup'), true, 'alias slot should report available when card_holy is loaded');
  assert.equal(audioMgr.play('heart_red_pickup'), true);
  assert.equal(audioMgr.getLastPlayedSlot(), 'heart_red_pickup');
  localGains.length = 0;
  assert.equal(audioMgr.play('heart_soul_pickup'), true);
  assert.equal(audioMgr.getLastPlayedSlot(), 'card_holy', 'heart_soul_pickup must route to card_holy');
  assert.ok(localGains.some((g) => Math.abs(g.gain.value - 0.88) < 1e-6), 'heart_soul_pickup must apply its own independent slot gain');
  assert.equal(audioMgr.play('key_pickup'), true);
  assert.equal(audioMgr.getLastPlayedSlot(), 'key_pickup');
  assert.notEqual(audioMgr.getLastPlayedSlot(), 'unlock');

  // 68 核心态（缺失扩展音频）回退核验：绝不回退 unlock
  const legacyAudioMgr = new AudioManager({ audioContextFactory: () => fakeCtx, muted: false, sfxVolume: 5 });
  await legacyAudioMgr.preloadFromBundle({
    penny_drop: { dataBase64: validWavB64 },
    penny_pickup: { dataBase64: validWavB64 },
    powerup_1: { dataBase64: validWavB64 },
    unlock: { dataBase64: validWavB64 },
  });
  assert.equal(legacyAudioMgr.play('heart_drop'), true);
  assert.equal(legacyAudioMgr.getLastPlayedSlot(), 'penny_drop');
  assert.equal(legacyAudioMgr.play('heart_red_pickup'), true);
  assert.equal(legacyAudioMgr.getLastPlayedSlot(), 'powerup_1');
  assert.equal(legacyAudioMgr.play('heart_soul_pickup'), true);
  assert.equal(legacyAudioMgr.getLastPlayedSlot(), 'powerup_1');
  assert.equal(legacyAudioMgr.play('key_drop'), true);
  assert.equal(legacyAudioMgr.getLastPlayedSlot(), 'penny_drop');
  assert.equal(legacyAudioMgr.play('key_pickup'), true);
  assert.equal(legacyAudioMgr.getLastPlayedSlot(), 'penny_pickup');
  assert.notEqual(legacyAudioMgr.getLastPlayedSlot(), 'unlock');

  // 2. .anm2 解析核验（RedOffset/GreenOffset/BlueOffset + DropSound@25 + Key Effect 42帧循环周期）
  const heartRedAnm2 = parseAnm2Xml(makeHeartPickupAnm2Xml(0, [100, 0, 0]));
  const heartSoulAnm2 = parseAnm2Xml(makeHeartPickupAnm2Xml(32, [30, 50, 80]));
  const keyAnm2 = parseAnm2Xml(makeKeyPickupAnm2Xml());
  assert.equal(heartRedAnm2.animations.Appear.durationTicks, 33);
  assert.equal(heartRedAnm2.animations.Appear.triggers[0].eventName, 'DropSound');
  assert.equal(heartRedAnm2.animations.Appear.triggers[0].atFrame, 25);
  assert.equal(heartRedAnm2.animations.Idle.durationTicks, 15);
  assert.equal(heartSoulAnm2.animations.Idle.durationTicks, 15);
  assert.equal(keyAnm2.animations.Appear.durationTicks, 33);
  assert.equal(keyAnm2.animations.Appear.triggers[0].atFrame, 25);
  assert.equal(keyAnm2.animations.Idle.durationTicks, 42);
  // 校验红心/魂心 RedOffset/GreenOffset/BlueOffset 解析与插值
  const soulPulseLayers = sampleAnm2Layers(heartSoulAnm2, 'Idle', 11.5);
  assert.equal(soulPulseLayers.length, 1);
  assert.equal(soulPulseLayers[0].frame.xCrop, 0);
  assert.equal(soulPulseLayers[0].frame.yCrop, 32);
  assert.ok(soulPulseLayers[0].frame.blueOffset > 0, 'soul heart Idle pulse must preserve BlueOffset');
  // 校验钥匙 Idle 42 帧循环：Effect 层仅在 tick 4..5 与 31..32 可见，tick 38 不可提前重播
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 2).length, 1);
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 4.2).length, 2, 'Key Effect layer visible at tick 4');
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 5.2).length, 2, 'Key Effect layer visible at tick 5');
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 15).length, 1);
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 31.2).length, 2, 'Key Effect layer visible at tick 31');
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 32.2).length, 2, 'Key Effect layer visible at tick 32');
  assert.equal(sampleAnm2Layers(keyAnm2, 'Idle', 38).length, 1, 'Key Effect layer must stay hidden at tick 38 in 42f loop');

  // 3. SpecialDropPool 完整状态机：原地 Appear(33f) -> 严禁@0抢跑 -> @25触发掉落音 -> 无缝 Idle(15f/42f)
  const bus = new EventBus();
  const sfxEvents = [];
  const collectLog = [];
  bus.on('audio:play', (e) => sfxEvents.push({ name: e.name, timestamp: e.timestamp }));
  bus.on('special_drop:collect', (e) => collectLog.push(e));

  const pool = new SpecialDropPool({
    eventBus: bus,
    randomFn: () => 0.25,
    lifetimeMs: 25000,
    blinkLastMs: 3000,
  });

  const workArea = { x: 0, y: 0, width: 1280, height: 720 };
  const viewport = { width: 1280, height: 720 };

  const dRed = pool.spawnDrop({
    kind: 'heart_red',
    originX: 400,
    originY: 300,
    targetX: 460,
    targetY: 300,
    source: 'card',
    fromCard: true,
    workArea,
    viewport,
    timestamp: 0,
  });
  const dSoul = pool.spawnDrop({
    kind: 'heart_soul',
    originX: 400,
    originY: 300,
    targetX: 540,
    targetY: 300,
    source: 'pill',
    fromPill: true,
    workArea,
    viewport,
    timestamp: 0,
  });
  const dKey = pool.spawnDrop({
    kind: 'key',
    originX: 400,
    originY: 300,
    targetX: 620,
    targetY: 300,
    source: 'card',
    fromCard: true,
    workArea,
    viewport,
    timestamp: 0,
  });

  // 彻底弃用斜抛物线：生成瞬间即落位在目标落点，原地回放 .anm2 Appear
  assert.equal(dRed.x, 460);
  assert.equal(dRed.y, 300);
  assert.equal(dSoul.x, 540);
  assert.equal(dKey.x, 620);
  assert.equal(dRed.phase, 'appear');
  assert.equal(dRed.animName, 'Appear');
  assert.equal(pool.getActiveDropCount(), 3);
  assert.equal(pool.getHitTargets().length, 0, 'not clickable before Appear tick 7');

  // 严禁在生成 0ms 时抢跑播掉落音
  assert.equal(sfxEvents.length, 0, 'drop SFX must NEVER fire at spawn (0ms)');

  // 推进 800ms（24 帧，尚未跨越 AtFrame=25）：仍处于 Appear，且绝不提前播掉落音
  let now = 0;
  for (let i = 0; i < 16; i += 1) {
    now += 50;
    pool.update(50, now);
  }
  assert.equal(dRed.phase, 'appear');
  assert.ok(dRed.animTick >= 23.9 && dRed.animTick < 25, `expected ~24 ticks, got ${dRed.animTick}`);
  assert.equal(sfxEvents.length, 0, 'drop SFX must NOT fire before AtFrame=25');
  assert.equal(pool.getHitTargets().length, 3, 'clickable once past Appear tick 7');

  // 再推进 50ms（850ms = 25.5 帧，跨越 AtFrame=25）：恰好触发 2 次 heart_drop + 1 次 key_drop
  now += 50;
  pool.update(50, now);
  assert.equal(dRed.phase, 'appear');
  assert.equal(sfxEvents.length, 3, 'must emit drop SFX right when crossing AtFrame=25');
  assert.equal(sfxEvents.filter((e) => e.name === 'heart_drop').length, 2);
  assert.equal(sfxEvents.filter((e) => e.name === 'key_drop').length, 1);

  // 再推进 300ms（总计 1150ms > 1100ms / 33 帧）：无缝切入 Idle，且不再重复播掉落音
  for (let i = 0; i < 6; i += 1) {
    now += 50;
    pool.update(50, now);
  }
  assert.equal(dRed.phase, 'idle');
  assert.equal(dRed.animName, 'Idle');
  assert.equal(dSoul.phase, 'idle');
  assert.equal(dKey.phase, 'idle');
  assert.equal(sfxEvents.length, 3, 'drop SFX must fire exactly once per pickup');

  // 4. Hover 命中与原版 .anm2 渲染核验（2× 整数倍率 64×64、魂心 (0,32,32,32) 非透明、钥匙双层 Effect）
  pool.updateHover({ inside: true, x: 460, y: 288 });
  assert.equal(dRed.hovered, true);
  assert.equal(dKey.hovered, false);
  const hitTargets = pool.getHitTargets();
  assert.equal(hitTargets[0].y, 288, 'hit target center must align to y - 12');
  assert.equal(hitTargets[0].hitRadius, 30);

  // 将钥匙 animTick 对齐至 4.2 帧以验证 body + Effect 双层绘制，红心/魂心对齐至 Idle 静帧
  dRed.animTick = 2;
  dSoul.animTick = 2;
  dKey.animTick = 4.2;

  const { canvas, ops } = makeMockCanvas();
  const renderer = new Renderer(canvas, { logicalWidth: 800, logicalHeight: 600, dpr: 1 });
  renderer.render({
    pet: { x: 200, y: 200, scale: 2, visible: false },
    specialDrops: pool.getDropSlots(),
    assets: {
      pickupImages: {
        heart: { tag: 'pickupHeart', width: 96, height: 192 },
        key: { tag: 'pickupKey', width: 64, height: 64 },
      },
      pickupAnm2: {
        heart_red: heartRedAnm2,
        heart_soul: heartSoulAnm2,
        key: keyAnm2,
      },
      uiHeartsImage: { tag: 'uiHearts', width: 112, height: 64 },
      hudPickupsImage: { tag: 'hudPickups', width: 128, height: 80 },
    },
  });

  // 绝不使用旧 UI 贴图
  assert.equal(
    ops.filter((o) => o.op === 'drawImage' && (o.tag === 'uiHearts' || o.tag === 'hudPickups')).length,
    0,
    'special drops must NEVER draw legacy uiHearts/hudPickups sprites'
  );
  const drawnHeartOps = ops.filter((o) => o.op === 'drawImage' && o.tag === 'pickupHeart');
  const drawnKeyOps = ops.filter((o) => o.op === 'drawImage' && o.tag === 'pickupKey');
  assert.equal(drawnHeartOps.length, 2, 'must draw red heart + soul heart from pickup_001_heart.png');
  assert.equal(drawnKeyOps.length, 2, 'must draw key body + Effect layer at tick 4.2 from pickup_003_key.png');

  const redDraw = drawnHeartOps.find((o) => o.sx === 0 && o.sy === 0 && o.sw === 32 && o.sh === 32);
  const soulDraw = drawnHeartOps.find((o) => o.sx === 0 && o.sy === 32 && o.sw === 32 && o.sh === 32);
  assert.ok(redDraw, 'red heart must crop (0,0,32,32)');
  assert.ok(soulDraw, 'soul heart must crop (0,32,32,32) non-transparent cell');
  assert.equal(redDraw.smoothing, false);
  assert.equal(soulDraw.smoothing, false);
  assert.equal(soulDraw.effectiveW, 64, '32x32 frame at 2x integer scale must draw 64px wide');
  assert.equal(soulDraw.effectiveH, 64, '32x32 frame at 2x integer scale must draw 64px tall');
  assert.equal(computeSpecialDropRenderMetrics(dSoul).drawW, 64);
  assert.equal(computeSpecialDropRenderMetrics(dSoul).drawH, 64);

  const keyBodyDraw = drawnKeyOps.find((o) => o.sx === 0 && o.sy === 0 && o.sw === 16 && o.sh === 32);
  const keyFxDraw = drawnKeyOps.find((o) => o.sx === 32 && o.sy === 32 && o.sw === 8 && o.sh === 16);
  assert.ok(keyBodyDraw, 'key body must crop (0,0,16,32)');
  assert.ok(keyFxDraw, 'key Effect layer must draw silver gleam (32,32,8,16) at tick 4');
  assert.equal(keyBodyDraw.smoothing, false);
  assert.equal(keyBodyDraw.effectiveW, 32);
  assert.equal(keyBodyDraw.effectiveH, 64);

  // 68 核心态缺失扩展图时安全降级不崩溃
  const { canvas: fallbackCanvas, ops: fallbackOps } = makeMockCanvas();
  const fallbackRenderer = new Renderer(fallbackCanvas, { logicalWidth: 800, logicalHeight: 600, dpr: 1 });
  assert.doesNotThrow(() => {
    fallbackRenderer.render({
      pet: { x: 200, y: 200, scale: 2, visible: false },
      specialDrops: pool.getDropSlots(),
      assets: {},
    });
  });
  assert.ok(fallbackOps.some((o) => o.op === 'fillRect'), '68-core fallback must draw pixel placeholder safely');

  // 5. 点击 0ms 瞬间播对应拾取音（红心 heart_red_pickup / 魂心 heart_soul_pickup / 钥匙 key_pickup，绝不播 unlock）
  sfxEvents.length = 0;
  const pickedRed = pool.collectDropAt(460, 288, now);
  assert.ok(pickedRed);
  assert.equal(pickedRed.kind, 'heart_red');
  assert.equal(pickedRed.supplyId, 'heart_candy');
  assert.equal(pickedRed.pickupSfx, 'heart_red_pickup');
  assert.equal(pickedRed.fromCard, true);
  assert.equal(pickedRed.fromPill, false);
  assert.deepEqual(
    sfxEvents.map((e) => e.name),
    ['heart_red_pickup'],
    'clicking red heart must play heart_red_pickup at 0ms'
  );
  assert.equal(dRed.phase, 'collect');
  assert.equal(dRed.animName, 'Collect');
  assert.equal(pool.getHitTargets().length, 2, 'collected drop must immediately clear from hitTargets');

  // 点击钥匙 -> 0ms 播 key_pickup，绝不触发 unlock
  sfxEvents.length = 0;
  const pickedKey = pool.collectDropAt(620, 288, now);
  assert.ok(pickedKey);
  assert.equal(pickedKey.kind, 'key');
  assert.equal(pickedKey.action, 'grant_key');
  assert.equal(pickedKey.pickupSfx, 'key_pickup');
  assert.equal(pickedKey.fromCard, true);
  assert.deepEqual(
    sfxEvents.map((e) => e.name),
    ['key_pickup'],
    'clicking key must play key_pickup at 0ms'
  );
  assert.equal(sfxEvents.some((e) => e.name === 'unlock'), false, 'clicking key must NEVER play unlock');
  assert.equal(pool.getHitTargets().length, 1);

  // 校验 app.js 拾取钥匙分支彻底不含 unlock 音效调用
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  assert.equal(/audioManager\.play\(\s*['"]unlock['"]\s*\)/.test(appSrc), false, 'app.js must never play unlock on key pickup');

  // 单独校验点击魂心 -> 0ms 播 heart_soul_pickup
  const dSoul2 = pool.spawnDrop({
    kind: 'heart_soul',
    originX: 400,
    originY: 300,
    targetX: 700,
    targetY: 300,
    source: 'card',
    fromCard: true,
    workArea,
    viewport,
    timestamp: now,
  });
  dSoul2.animTick = 10; // past clickable tick 7
  sfxEvents.length = 0;
  const pickedSoul2 = pool.collectDropAt(700, 288, now);
  assert.ok(pickedSoul2);
  assert.equal(pickedSoul2.pickupSfx, 'heart_soul_pickup');
  assert.deepEqual(
    sfxEvents.map((e) => e.name),
    ['heart_soul_pickup'],
    'clicking soul heart must play heart_soul_pickup at 0ms'
  );

  // 6. 剩余魂心走完 25s 超时（末 3s 闪烁淡出 -> 25s 回收并彻底清空 hitTargets）
  for (let i = 0; i < 460; i += 1) {
    now += 50;
    pool.update(50, now);
  }
  // 23s（剩余 2s，处于末 3s 闪烁淡出区间）
  assert.equal(dSoul.active, true);
  assert.ok(dSoul.alpha < 1, 'should fade alpha in last 3s');
  let sawBlinkHidden = false;
  for (let i = 0; i < 50; i += 1) {
    now += 50;
    pool.update(50, now);
    if (dSoul.blinkHidden) sawBlinkHidden = true;
  }
  assert.equal(sawBlinkHidden, true, 'should blink in last 3s');
  assert.equal(dSoul.active, false, 'must expire and reclaim after 25s');
  assert.equal(pool.getActiveDropCount(), 0);
  assert.equal(pool.getHitTargets().length, 0, 'expired drop must clear hit targets cleanly');

  // 7. 状态机 pet:feed_happy 携带 fromCard/fromPill 透传至 pet:state_change，且 suppressSfx 不叠加多余音频
  const smBus = new EventBus();
  const smChanges = [];
  const smAudio = [];
  smBus.on('pet:state_change', (e) => smChanges.push(e));
  smBus.on('audio:play', (e) => smAudio.push(e.name));
  const sm = new PetStateMachine({ eventBus: smBus, skillsConfig: SKILLS_CONFIG });
  smBus.emit('pet:feed_happy', {
    supplyId: 'heart_candy',
    supplyName: '红心软糖',
    fromCard: true,
    suppressSfx: true,
    timestamp: 2000,
  });
  const happyChange = smChanges.find((e) => e.to === 'happy');
  assert.ok(happyChange && happyChange.fromCard === true, 'happy state must carry fromCard: true to block double drops');
  assert.equal(smAudio.length, 0, 'special drop feeding with suppressSfx must not overlap flute sfx');

  // 8. 免费喂食（满饱食/满心情 + 0 金币照常允许）与钥匙奖励主进程安全校验
  const maxedCfg = {
    economy: Object.assign({}, economyCore.DEFAULT_ECONOMY_STATE, {
      coins: 0,
      keys: 2,
      vitality: 100,
      fullness: 100,
      mood: 100,
    }),
  };
  const feedRes = mainExports.handleCareFeedDropInMain(
    { kind: 'heart_red', fromCard: true },
    { config: maxedCfg, dryRun: true, nowMs: 10000 }
  );
  assert.equal(feedRes.ok, true);
  assert.equal(feedRes.spentCoins, 0);
  assert.equal(feedRes.supplyId, 'heart_candy');
  assert.equal(feedRes.economy.coins, 0);

  const keyRes = mainExports.handleGrantBasementKeyInMain(
    { amount: 1 },
    { config: maxedCfg, dryRun: true, nowMs: 10000 }
  );
  assert.equal(keyRes.ok, true);
  assert.equal(keyRes.added, 1);
  assert.equal(keyRes.keys, 3);

  // 非法增量严格拦截
  assert.equal(mainExports.handleGrantBasementKeyInMain({ amount: 0 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleGrantBasementKeyInMain({ amount: -2 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleGrantBasementKeyInMain({ amount: 99 }, { dryRun: true }).ok, false);
  assert.equal(mainExports.handleGrantBasementKeyInMain({ amount: NaN }, { dryRun: true }).ok, false);
});

test('Batch5A-3: XVII-星星随机解锁未收集道具 IPC 持久化、已全图鉴零兜底及羊皮纸「+ [道具图标] [道具官中]」渲染', () => {
  // 1. 跨端通道契约检查
  assert.equal(mainExports.CHANNELS.POCKET_UNLOCK_RANDOM_ITEM, 'baby-plum:pocket-unlock-random-item');
  assert.equal(mainExports.CHANNELS.BASEMENT_GRANT_KEY, 'baby-plum:basement-grant-key');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const panelPreloadSrc = fs.readFileSync(path.join(ROOT, 'panel_preload.js'), 'utf8');
  assert.match(preloadSrc, /baby-plum:pocket-unlock-random-item/);
  assert.match(preloadSrc, /unlockRandomItem\s*\(/);
  assert.match(preloadSrc, /baby-plum:basement-grant-key/);
  assert.match(panelPreloadSrc, /baby-plum:pocket-unlock-random-item/);
  assert.match(panelPreloadSrc, /unlockRandomItem\s*\(/);

  // 2. 未全收集：随机点亮 1 件未收集道具，去重排序且不重复解锁
  const fallbackCatalog = itemCatalogCore.createFallbackCatalog();
  const totalCount = fallbackCatalog.items.length;
  assert.ok(totalCount >= 5);

  const partialCollected = fallbackCatalog.items.slice(0, totalCount - 2).map((i) => i.id);
  const remainingIds = fallbackCatalog.items.slice(totalCount - 2).map((i) => i.id);

  const partialCfg = {
    economy: Object.assign({}, economyCore.DEFAULT_ECONOMY_STATE, { coins: 12, keys: 4 }),
    basement: Object.assign({}, basementCore.DEFAULT_BASEMENT_STATE, {
      collected_item_ids: partialCollected,
    }),
  };

  const unlockRes = mainExports.handleUnlockRandomItemInMain({
    config: partialCfg,
    catalog: fallbackCatalog,
    rng: () => 0.0,
    dryRun: true,
    nowMs: 20000,
  });
  assert.equal(unlockRes.ok, true);
  assert.equal(unlockRes.unlocked, true);
  assert.equal(unlockRes.allCollected, false);
  assert.ok(unlockRes.item && remainingIds.includes(unlockRes.item.id));
  assert.equal(typeof unlockRes.item.nameZh, 'string');
  assert.ok(unlockRes.item.nameZh.length > 0);
  assert.equal(unlockRes.collectedCount, partialCollected.length + 1);
  assert.equal(unlockRes.totalCount, totalCount);

  // 3. 已全图鉴：返回 allCollected: true，item: null，严禁给任何硬币/钥匙/幸运/数值兜底
  const fullCfg = {
    economy: Object.assign({}, economyCore.DEFAULT_ECONOMY_STATE, {
      coins: 17,
      keys: 5,
      daily_luck: 2,
      vitality: 66,
      fullness: 55,
      mood: 44,
      xp: 99,
    }),
    basement: Object.assign({}, basementCore.DEFAULT_BASEMENT_STATE, {
      collected_item_ids: fallbackCatalog.items.map((i) => i.id),
    }),
  };
  const fullRes = mainExports.handleUnlockRandomItemInMain({
    config: fullCfg,
    catalog: fallbackCatalog,
    dryRun: true,
    nowMs: 20000,
  });
  assert.equal(fullRes.ok, true);
  assert.equal(fullRes.unlocked, false);
  assert.equal(fullRes.allCollected, true);
  assert.equal(fullRes.item, null);
  assert.equal(fullRes.economy.coins, 17);
  assert.equal(fullRes.economy.keys, 5);
  assert.equal(fullRes.economy.vitality, 66);
  assert.equal(fullRes.economy.fullness, 55);
  assert.equal(fullRes.economy.mood, 44);
  assert.equal(fullRes.economy.xp, 99);

  // 4. 桌面羊皮纸横幅「+ [道具图标] [道具官中]」布局与渲染校验（复用 #e8dccb 幸运+1 风格 + itemsAtlas 裁切 + 与卡面横幅共存）
  const hint = {
    active: true,
    type: 'item_unlock',
    text: `+ ${unlockRes.item.nameZh}`,
    alpha: 1,
    itemIcon: {
      id: unlockRes.item.id,
      nameZh: unlockRes.item.nameZh,
      prefix: '+',
      atlasX: unlockRes.item.atlasX,
      atlasY: unlockRes.item.atlasY,
      width: 32,
      height: 32,
    },
  };
  const layout = computeItemUnlockBannerLayout(hint, null);
  assert.equal(layout.prefixStr, '+');
  assert.equal(layout.nameStr, unlockRes.item.nameZh);
  assert.equal(layout.iconSize, 22);
  assert.ok(layout.boxW >= 88 && layout.boxW <= 280);

  const { canvas, ops } = makeMockCanvas();
  const renderer = new Renderer(canvas, { logicalWidth: 800, logicalHeight: 600, dpr: 1 });
  renderer.render({
    pet: { x: 400, y: 300, scale: 2, visible: false },
    viewport: { width: 800, height: 600 },
    workArea: { x: 0, y: 0, width: 800, height: 600 },
    cardBanner: {
      active: true,
      cardId: 18,
      reversed: false,
      nameZh: 'XVII-星星',
      alpha: 1,
      crop: { x: 0, y: 0, w: 16, h: 24 },
    },
    reminderHint: hint,
    assets: {
      itemsAtlasImage: { tag: 'itemsAtlas', width: 1024, height: 1024 },
    },
  });

  const atlasDraws = ops.filter((o) => o.op === 'drawImage' && o.tag === 'itemsAtlas');
  assert.equal(atlasDraws.length, 1, 'must render crisp item icon from itemsAtlasImage even alongside cardBanner');
  assert.equal(atlasDraws[0].smoothing, false);
  assert.equal(atlasDraws[0].dw, 22);
  assert.equal(atlasDraws[0].dh, 22);
  assert.ok(ops.some((o) => o.op === 'fillRect' && o.fillStyle === '#e8dccb'), 'must reuse parchment background style');
  assert.ok(ops.some((o) => o.op === 'fillText' && o.text === '+'));
  assert.ok(ops.some((o) => o.op === 'fillText' && o.text === unlockRes.item.nameZh));
});

test('Batch5A-4: 开发态 HTTP 按 ID 定向刷卡牌与特殊掉落触发口（双保险门控：正式包零监听零放行）', async () => {
  // 1. resolveDevTarotCardId 正/逆位与非法校验
  assert.deepEqual(mainExports.resolveDevTarotCardId('1'), { cardId: 1, reversed: false });
  assert.deepEqual(mainExports.resolveDevTarotCardId('14'), { cardId: 14, reversed: false });
  assert.deepEqual(mainExports.resolveDevTarotCardId('18'), { cardId: 18, reversed: false });
  assert.deepEqual(mainExports.resolveDevTarotCardId('56'), { cardId: 56, reversed: true });
  assert.deepEqual(mainExports.resolveDevTarotCardId('73'), { cardId: 73, reversed: true });
  assert.deepEqual(mainExports.resolveDevTarotCardId('18', '1'), { cardId: 73, reversed: true });
  assert.deepEqual(mainExports.resolveDevTarotCardId('XVII'), { cardId: 18, reversed: false });
  assert.deepEqual(mainExports.resolveDevTarotCardId('XVII?'), { cardId: 73, reversed: true });
  assert.equal(mainExports.resolveDevTarotCardId('0'), null);
  assert.equal(mainExports.resolveDevTarotCardId('23'), null);
  assert.equal(mainExports.resolveDevTarotCardId('99'), null);
  assert.equal(mainExports.resolveDevTarotCardId('invalid'), null);
  assert.equal(mainExports.resolveDevTarotCardId(''), null);

  // 2. 正式包（isPackaged=true）即使注入 BABY_PLUM_ENABLE_DEV_TRIGGERS=1 也绝对零监听零放行
  const prodSent = [];
  const prodWindow = {
    isDestroyed: () => false,
    webContents: { send: (ch, p) => prodSent.push({ ch, p }) },
  };
  assert.equal(
    mainExports.startDevTriggerHttpServer({
      isPackaged: true,
      env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
      port: 0,
    }),
    null,
    'packaged app must NEVER start dev HTTP server'
  );
  const prodCardBlock = mainExports.dispatchDevCardTrigger('18', {
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: prodWindow,
    log: () => {},
  });
  assert.equal(prodCardBlock.ok, false);
  assert.equal(prodCardBlock.blocked, true);
  assert.equal(prodCardBlock.reason, 'dev_triggers_disabled');
  assert.equal(prodCardBlock.statusCode, 403);

  const prodDropBlock = mainExports.dispatchDevSpecialDropTrigger('key', {
    isPackaged: true,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: prodWindow,
    log: () => {},
  });
  assert.equal(prodDropBlock.ok, false);
  assert.equal(prodDropBlock.statusCode, 403);
  assert.equal(prodSent.length, 0, 'packaged app must send zero IPC messages');

  // 未开启 env（即使 isPackaged=false）同样零放行
  const noEnvBlock = mainExports.dispatchDevCardTrigger('18', {
    isPackaged: false,
    env: {},
    mainWindow: prodWindow,
    log: () => {},
  });
  assert.equal(noEnvBlock.ok, false);
  assert.equal(noEnvBlock.statusCode, 403);
  assert.equal(prodSent.length, 0);

  // 3. 开发态双保险开启：真实本地 127.0.0.1 临时端口验证 /dev/trigger?type=card & type=special_drop
  const devSent = [];
  const devLogs = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { send: (ch, p) => devSent.push({ ch, p }) },
  };
  const server = mainExports.createDevTriggerHttpServer({
    isPackaged: false,
    env: { BABY_PLUM_ENABLE_DEV_TRIGGERS: '1' },
    mainWindow: fakeWin,
    spared: false,
    log: (msg) => devLogs.push(msg),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();

    // 正位 XVII-星星 (18)
    const rCardUp = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=card&cardId=18`);
    assert.equal(rCardUp.statusCode, 200);
    assert.equal(rCardUp.body.ok, true);
    assert.equal(rCardUp.body.cardId, 18);
    assert.equal(rCardUp.body.reversed, false);

    // 逆位 XIII-死神？ (69)
    const rCardRev = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=card&cardId=69`);
    assert.equal(rCardRev.statusCode, 200);
    assert.equal(rCardRev.body.ok, true);
    assert.equal(rCardRev.body.cardId, 69);
    assert.equal(rCardRev.body.reversed, true);

    // 非法 cardId -> 400
    const rCardBad = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=card&cardId=999`);
    assert.equal(rCardBad.statusCode, 400);
    assert.equal(rCardBad.body.ok, false);
    assert.equal(rCardBad.body.reason, 'invalid_card_id');

    // 三种特殊掉落物
    for (const dropKind of ['heart_red', 'heart_soul', 'key']) {
      const rDrop = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=special_drop&kind=${dropKind}`);
      assert.equal(rDrop.statusCode, 200);
      assert.equal(rDrop.body.ok, true);
      assert.equal(rDrop.body.type, 'special_drop');
      assert.equal(rDrop.body.kind, dropKind);
    }

    // 非法特殊掉落物 -> 400
    const rDropBad = await httpGetJson(`http://127.0.0.1:${port}/dev/trigger?type=special_drop&kind=bomb`);
    assert.equal(rDropBad.statusCode, 400);
    assert.equal(rDropBad.body.ok, false);
    assert.equal(rDropBad.body.reason, 'invalid_special_drop_kind');

    // 确认派发的 IPC 与 [dev-trigger] 日志
    assert.equal(devSent.length, 5);
    assert.equal(devSent[0].ch, mainExports.CHANNELS.DEV_TRIGGER);
    assert.equal(devSent[0].p.kind, 'tarot_card_specific');
    assert.equal(devSent[0].p.cardId, 18);
    assert.equal(devSent[1].p.cardId, 69);
    assert.equal(devSent[1].p.reversed, true);
    assert.equal(devSent[2].p.kind, 'special_drop');
    assert.equal(devSent[2].p.dropKind, 'heart_red');
    assert.equal(devSent[2].p.fromCard, true);
    assert.equal(devSent[3].p.dropKind, 'heart_soul');
    assert.equal(devSent[4].p.dropKind, 'key');
    assert.ok(devLogs.some((l) => l.includes('[dev-trigger]') && l.includes('card#18')));
    assert.ok(devLogs.some((l) => l.includes('[dev-trigger]') && l.includes('special_drop:key')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
