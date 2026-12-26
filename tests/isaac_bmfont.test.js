'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  IsaacBMFont,
  parseBmFontBinary,
  resolvePageCandidates,
  computeGlyphJitter,
  parseAdjustor1FramesFromAnm2,
  getAdjustor1FrameForLevel,
  mapRatioToAdjustorLevel,
  mapPercentToAdjustorLevel,
  drawAdjustor1Bar,
  INK_COLORS,
} = require('../src/core/isaac_bmfont.js');
const { Renderer } = require('../src/engine/renderer.js');

const ROOT = path.join(__dirname, '..');
const FNT_PATH = path.join(ROOT, 'assets', 'raw', 'fonts', 'teammeatfontextended16bold.fnt');
const OPTIONS_ANM2_PATH = path.join(ROOT, 'assets', 'raw', 'ui_theme', 'main_menu', 'optionsmenu.anm2');

function buildSyntheticBmFontWithKerning() {
  const fontName = Buffer.from('TestFont\0', 'utf8');
  const infoSize = 14 + fontName.length;
  const commonSize = 15;
  const pageName = Buffer.from('MixedCase_0.png\0', 'utf8');
  const pagesSize = pageName.length;
  const charsSize = 20 * 2; // 'A' (65) and 'V' (86)
  const kerningSize = 10 * 1; // A -> V = -2

  const totalSize =
    4 +
    (5 + infoSize) +
    (5 + commonSize) +
    (5 + pagesSize) +
    (5 + charsSize) +
    (5 + kerningSize);
  const buf = Buffer.alloc(totalSize);
  let off = 0;

  // Magic BMF\x03
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf[2] = 0x46;
  buf[3] = 3;
  off = 4;

  // Block 1: info
  buf.writeUInt8(1, off);
  buf.writeUInt32LE(infoSize, off + 1);
  off += 5;
  buf.writeInt16LE(-16, off);
  buf.writeUInt16LE(100, off + 4);
  fontName.copy(buf, off + 14);
  off += infoSize;

  // Block 2: common
  buf.writeUInt8(2, off);
  buf.writeUInt32LE(commonSize, off + 1);
  off += 5;
  buf.writeUInt16LE(25, off);
  buf.writeUInt16LE(22, off + 2);
  buf.writeUInt16LE(256, off + 4);
  buf.writeUInt16LE(256, off + 6);
  buf.writeUInt16LE(1, off + 8);
  off += commonSize;

  // Block 3: pages
  buf.writeUInt8(3, off);
  buf.writeUInt32LE(pagesSize, off + 1);
  off += 5;
  pageName.copy(buf, off);
  off += pagesSize;

  // Block 4: chars
  buf.writeUInt8(4, off);
  buf.writeUInt32LE(charsSize, off + 1);
  off += 5;
  // 'A'
  buf.writeUInt32LE(65, off);
  buf.writeUInt16LE(0, off + 4);
  buf.writeUInt16LE(0, off + 6);
  buf.writeUInt16LE(12, off + 8);
  buf.writeUInt16LE(17, off + 10);
  buf.writeInt16LE(0, off + 12);
  buf.writeInt16LE(2, off + 14);
  buf.writeInt16LE(12, off + 16);
  buf.writeUInt8(0, off + 18);
  buf.writeUInt8(15, off + 19);
  off += 20;
  // 'V'
  buf.writeUInt32LE(86, off);
  buf.writeUInt16LE(16, off + 4);
  buf.writeUInt16LE(0, off + 6);
  buf.writeUInt16LE(12, off + 8);
  buf.writeUInt16LE(17, off + 10);
  buf.writeInt16LE(0, off + 12);
  buf.writeInt16LE(2, off + 14);
  buf.writeInt16LE(12, off + 16);
  buf.writeUInt8(0, off + 18);
  buf.writeUInt8(15, off + 19);
  off += 20;

  // Block 5: kerning
  buf.writeUInt8(5, off);
  buf.writeUInt32LE(kerningSize, off + 1);
  off += 5;
  buf.writeUInt32LE(65, off);
  buf.writeUInt32LE(86, off + 4);
  buf.writeInt16LE(-2, off + 8);

  return buf;
}

test('BMFont-1 精确解析真实 teammeatfontextended16bold.fnt v3 二进制（Block 1–5）及合成 kerning 块', () => {
  assert.equal(fs.existsSync(FNT_PATH), true, 'official binary .fnt must exist');
  const raw = fs.readFileSync(FNT_PATH);
  const parsed = parseBmFontBinary(raw);

  assert.equal(parsed.version, 3);
  assert.equal(parsed.info.absFontSize, 16);
  assert.equal(parsed.common.lineHeight, 25);
  assert.equal(parsed.common.base, 22);
  assert.equal(parsed.common.scaleW, 2048);
  assert.equal(parsed.common.scaleH, 2048);
  assert.equal(parsed.common.pages, 2);
  assert.deepEqual(parsed.pages, [
    'TeamMeatFontExtended16Bold_0.png',
    'TeamMeatFontExtended16Bold_1.png',
  ]);
  assert.equal(parsed.charCount, 21368);

  for (const ch of ['A', '0', '%', '¢', '×', '糖', '梅', '开', '关', '养', '成', '设', '置']) {
    const g = parsed.chars.get(ch.codePointAt(0));
    assert.ok(g, `missing glyph for "${ch}"`);
    assert.ok(g.page === 0 || g.page === 1);
    assert.ok(g.width > 0 && g.height > 0 && g.xadvance > 0);
  }

  // Block 5 kerning 完整解析与测量扣减
  const syn = parseBmFontBinary(buildSyntheticBmFontWithKerning());
  assert.equal(syn.kerningCount, 1);
  assert.equal(syn.kernings.get('65:86'), -2);

  // 非法魔数与截断缓冲报错防御
  assert.throws(() => parseBmFontBinary(Buffer.from('NOPE')), /Invalid BMFont header/);
  assert.throws(() => parseBmFontBinary(Buffer.from([0x42, 0x4d, 0x46, 3, 1, 99, 0, 0, 0])), /Truncated BMFont/);
});

test('BMFont-2 图集页名大小写兼容回退（先原名、失败自动回退全小写）', async () => {
  const cands = resolvePageCandidates('./assets/raw/fonts', 'TeamMeatFontExtended16Bold_0.png');
  assert.deepEqual(cands, [
    './assets/raw/fonts/TeamMeatFontExtended16Bold_0.png',
    './assets/raw/fonts/teammeatfontextended16bold_0.png',
  ]);
  assert.deepEqual(resolvePageCandidates('./assets/raw/fonts/', 'already_lower_0.png'), [
    './assets/raw/fonts/already_lower_0.png',
  ]);

  // 模拟 Linux 大小写敏感文件系统：混合大小写返回 null，全小写返回成功图集
  const attempted = [];
  const fntBuf = fs.readFileSync(FNT_PATH);
  const font = new IsaacBMFont({
    fontDir: './assets/raw/fonts',
    readBytes: async () => fntBuf,
    imageLoader: async (url) => {
      attempted.push(url);
      if (url.endsWith('teammeatfontextended16bold_0.png') || url.endsWith('teammeatfontextended16bold_1.png')) {
        return { complete: true, naturalWidth: 2048, naturalHeight: 2048 };
      }
      return null;
    },
  });

  await font.load();
  assert.equal(font.isReady(), true);
  assert.equal(font.isUsingBmFont(), true);
  const status = font.getStatus();
  assert.equal(status.mode, 'bmfont');
  assert.equal(status.charCount, 21368);
  assert.deepEqual(status.loadedPageUrls, [
    './assets/raw/fonts/teammeatfontextended16bold_0.png',
    './assets/raw/fonts/teammeatfontextended16bold_1.png',
  ]);
  assert.deepEqual(status.atlasDimensions, [
    { width: 2048, height: 2048 },
    { width: 2048, height: 2048 },
  ]);
  assert.equal(attempted[0], './assets/raw/fonts/TeamMeatFontExtended16Bold_0.png');
  assert.equal(attempted[1], './assets/raw/fonts/teammeatfontextended16bold_0.png');

  // 测量含 kerning 的合成字体宽度：A(12) + kern(-2) + V(12) = 22
  const synFont = new IsaacBMFont({
    readBytes: async () => buildSyntheticBmFontWithKerning(),
    imageLoader: async (url) =>
      url.endsWith('mixedcase_0.png') ? { complete: true, naturalWidth: 256, naturalHeight: 256 } : null,
  });
  await synFont.load();
  assert.equal(synFont.isUsingBmFont(), true);
  assert.equal(synFont.measureText('AV', { scale: 1 }).width, 22);
});

test('BMFont-3 确定性逐字抖动哈希（相同输入每帧恒定、范围严格受控）', () => {
  const sampleChars = '糖梅宝宝养成设置开关0123456789%';
  for (let i = 0; i < sampleChars.length; i += 1) {
    const code = sampleChars.codePointAt(i);
    const h1 = computeGlyphJitter(code, i, 'seed-a', 'handwritten');
    const h2 = computeGlyphJitter(code, i, 'seed-a', 'handwritten');
    assert.deepEqual(h1, h2, 'handwritten jitter must be strictly deterministic');
    assert.ok(h1.dy >= -1.5 && h1.dy <= 1.5, `handwritten dy OOB: ${h1.dy}`);
    assert.ok(h1.rotDeg >= -3.2 && h1.rotDeg <= 3.2, `handwritten rotDeg OOB: ${h1.rotDeg}`);
    assert.ok(h1.scale >= 0.96 && h1.scale <= 1.04, `handwritten scale OOB: ${h1.scale}`);

    const s1 = computeGlyphJitter(code, i, 'seed-a', 'subtle');
    const s2 = computeGlyphJitter(code, i, 'seed-a', 'subtle');
    assert.deepEqual(s1, s2, 'subtle jitter must be strictly deterministic');
    assert.ok(s1.dy >= -0.5 && s1.dy <= 0.5, `subtle dy OOB: ${s1.dy}`);
    assert.ok(s1.rotDeg >= -0.8 && s1.rotDeg <= 0.8, `subtle rotDeg OOB: ${s1.rotDeg}`);
    assert.equal(s1.scale, 1);
  }

  const none = computeGlyphJitter(65, 0, 'seed-a', 'none');
  assert.deepEqual(none, { dy: 0, rotDeg: 0, rotRad: 0, scale: 1 });
});

test('BMFont-4 无 assets/raw/fonts/ 公开仓库场景静默降级 IsaacPixelCJK，零抛错不白屏', async () => {
  const missingFont = new IsaacBMFont({
    fntUrl: './non-existent-fonts/missing.fnt',
    readBytes: async () => null,
    imageLoader: async () => null,
  });

  await assert.doesNotReject(() => missingFont.load());
  assert.equal(missingFont.isReady(), true);
  assert.equal(missingFont.isUsingBmFont(), false);
  assert.equal(missingFont.getStatus().mode, 'fallback');

  const drawnChars = [];
  const fillStyles = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    font: '',
    textBaseline: '',
    textAlign: '',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    measureText(ch) {
      return { width: ch.charCodeAt(0) < 128 ? 10 : 16 };
    },
    fillText(ch) {
      drawnChars.push(ch);
      fillStyles.push(this.fillStyle);
    },
  };

  assert.doesNotThrow(() => {
    missingFont.drawText(mockCtx, '糖梅开关', 10, 20, {
      scale: 1.2,
      color: INK_COLORS.primary,
      jitter: 'handwritten',
    });
  });
  assert.deepEqual(drawnChars, ['糖', '梅', '开', '关']);
  assert.ok(fillStyles.every((c) => c === INK_COLORS.primary));
});

test('BMFont-5 optionsmenu.anm2 Adjustor1 11 帧精确坐标解析与 0–10 档边界映射', () => {
  assert.equal(fs.existsSync(OPTIONS_ANM2_PATH), true, 'optionsmenu.anm2 must exist');
  const xml = fs.readFileSync(OPTIONS_ANM2_PATH, 'utf8');
  const frames = parseAdjustor1FramesFromAnm2(xml);

  assert.equal(frames.length, 11);
  for (let level = 0; level <= 10; level += 1) {
    assert.deepEqual(frames[level], {
      level,
      xCrop: 192,
      yCrop: 400 - level * 16,
      width: 64,
      height: 16,
    });
  }

  // 边界钳位
  assert.equal(getAdjustor1FrameForLevel(-5, frames).level, 0);
  assert.equal(getAdjustor1FrameForLevel(0, frames).yCrop, 400);
  assert.equal(getAdjustor1FrameForLevel(3, frames).yCrop, 352);
  assert.equal(getAdjustor1FrameForLevel(10, frames).yCrop, 240);
  assert.equal(getAdjustor1FrameForLevel(99, frames).level, 10);
  assert.equal(getAdjustor1FrameForLevel(Number.NaN, frames).level, 0);

  // 比例与百分比映射边界（Math.round(pct * 10)）
  assert.equal(mapRatioToAdjustorLevel(-0.2), 0);
  assert.equal(mapRatioToAdjustorLevel(0), 0);
  assert.equal(mapRatioToAdjustorLevel(0.05), 1);
  assert.equal(mapRatioToAdjustorLevel(0.54), 5);
  assert.equal(mapRatioToAdjustorLevel(0.95), 10);
  assert.equal(mapRatioToAdjustorLevel(1.5), 10);
  assert.equal(mapPercentToAdjustorLevel(0), 0);
  assert.equal(mapPercentToAdjustorLevel(72), 7);
  assert.equal(mapPercentToAdjustorLevel(88), 9);
  assert.equal(mapPercentToAdjustorLevel(100), 10);

  // 切图与无图手绘回退零抛错
  const drawCalls = [];
  const fillRects = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
      drawCalls.push({ sx, sy, sw, sh, dx, dy, dw, dh });
    },
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, color: this.fillStyle });
    },
  };

  drawAdjustor1Bar(mockCtx, { complete: true, naturalWidth: 256, naturalHeight: 512 }, 7, 10, 20, 128, 32, { frames });
  assert.equal(drawCalls.length, 1);
  assert.deepEqual(drawCalls[0], { sx: 192, sy: 288, sw: 64, sh: 16, dx: 10, dy: 20, dw: 128, dh: 32 });

  drawAdjustor1Bar(mockCtx, null, 4, 10, 20, 64, 16, { frames });
  assert.equal(fillRects.length, 10, 'fallback adjustor must draw 10 hand-drawn vertical bars');
  assert.equal(fillRects.filter((r) => r.color === INK_COLORS.primary).length, 4);
});

test('BMFont-6 控制面板与小羊皮纸彻底清除现代脏元素并接入 BMFont + Adjustor1', () => {
  const panelHtml = fs.readFileSync(path.join(ROOT, 'panel.html'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(ROOT, 'src', 'engine', 'renderer.js'), 'utf8');

  // 控制面板：无顶部深灰标题栏、无黑框开关、接入 isaac_bmfont.js 与 Adjustor1
  assert.equal(panelHtml.includes('panel-topbar'), false, 'modern topbar must be removed');
  assert.equal(panelHtml.includes('isaac-switch'), false, 'boxed isaac-switch must be removed');
  assert.equal(panelHtml.includes('range-sfx-volume'), false, 'modern range input must be replaced by Adjustor1');
  assert.ok(panelHtml.includes('src/core/isaac_bmfont.js'));
  assert.ok(panelHtml.includes('id="sfx-volume-adjustor"'));
  assert.ok(panelCss.includes('-webkit-app-region: drag'));
  assert.doesNotMatch(panelCss, /border:\s*2px\s+solid\s+var\(--paper-border\)/);
  assert.match(panelJs, /IsaacBMFont/);
  assert.match(panelJs, /parseAdjustor1FramesFromAnm2/);
  assert.match(panelJs, /drawAdjustor1Bar/);

  // 小羊皮纸：移除现代绿色进度条、接入 Adjustor1 与微倾角度
  assert.equal(rendererJs.includes('#2f6f3e'), false, 'modern green progress bar must be removed from parchment');
  assert.match(rendererJs, /PARCHMENT_TILT_RAD/);
  assert.match(rendererJs, /drawAdjustor1Bar/);

  // 小羊皮纸使用真实 Adjustor1 绘制配额行且 save/restore 严格平衡
  let saveDepth = 0;
  const adjustorDraws = [];
  const mockCtx = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() {},
    save() {
      saveDepth += 1;
    },
    restore() {
      saveDepth -= 1;
    },
    translate() {},
    scale() {},
    rotate() {},
    drawImage(img, sx, sy, sw, sh) {
      if (img && img.tag === 'optionsmenu') {
        adjustorDraws.push({ sx, sy, sw, sh });
      }
    },
  };
  const renderer = new Renderer(
    { width: 0, height: 0, style: {}, getContext: () => mockCtx },
    { logicalWidth: 1280, logicalHeight: 720, dpr: 1 }
  );
  renderer.render({
    assets: {
      uiOptionsMenuImage: { tag: 'optionsmenu', complete: true, naturalWidth: 256, naturalHeight: 512 },
    },
    viewport: { width: 1280, height: 720 },
    workArea: { x: 0, y: 0, width: 1280, height: 680 },
    pet: { x: 400, y: 300, scale: 2, hitRadius: 44, visible: true },
    parchment: {
      visible: true,
      loading: false,
      agents: [
        { id: 'codex', name: 'Codex', lines: [{ label: '5h', pct: 70, valueText: '70%', resetText: '2h' }] },
        { id: 'deepseek', name: 'DeepSeek Harness', lines: [{ label: '当前余额', pct: null, valueText: 'CNY 12.34', resetText: '' }] },
      ],
    },
    fx: { bullets: [], splashes: [], stains: [], smokes: [] },
  });
  assert.equal(saveDepth, 0);
  assert.equal(adjustorDraws.length, 1);
  assert.deepEqual(adjustorDraws[0], { sx: 192, sy: 288, sw: 64, sh: 16 });
});

test('BMFont-7 字形外包围盒测算防末字裁切（含 xoffset+width 溢出与 jitter 旋转余量）与面板视觉收敛契约', async () => {
  // 1. 构造末字 xoffset + width > xadvance 的合成字体，验证外包围盒绝不按 xadvance 截断末字
  const fntBuf = fs.readFileSync(FNT_PATH);
  const realFont = new IsaacBMFont({
    fontDir: './assets/raw/fonts',
    readBytes: async () => fntBuf,
    imageLoader: async () => ({ complete: true, naturalWidth: 2048, naturalHeight: 2048 }),
  });
  await realFont.load();
  assert.equal(realFont.isUsingBmFont(), true);

  const titlesToCheck = ['Lv.1 小小以撒', 'Lv.79 小小亚伯仑', 'Lv.80 小小AZ', 'Lv.99 糖梅宝宝'];
  for (const title of titlesToCheck) {
    const rawMetrics = realFont.measureText(title, { scale: 0.62 });
    const subtleMetrics = realFont.measureText(title, { scale: 0.62, jitter: 'subtle', seed: 'level-tag' });
    const handwrittenMetrics = realFont.measureText(title, { scale: 0.62, jitter: 'handwritten', seed: 'level-tag' });
    assert.ok(subtleMetrics.width >= rawMetrics.width, `subtle jitter bbox must not shrink for ${title}`);
    assert.ok(handwrittenMetrics.width >= rawMetrics.width, `handwritten jitter bbox must cover rotated/scaled glyphs for ${title}`);
    assert.ok(handwrittenMetrics.height >= rawMetrics.height);

    // 验证 renderToCanvasElement 为各级称号分配充足画布宽与自适应样式（绝不裁剪末字）
    const mockCanvas = {
      width: 0,
      height: 0,
      style: {},
      getContext() {
        return {
          imageSmoothingEnabled: true,
          setTransform() {},
          clearRect() {},
          save() {},
          restore() {},
          translate() {},
          rotate() {},
          scale() {},
          drawImage() {},
          fillText() {},
          measureText: () => ({ width: 12 }),
        };
      },
    };
    const rendered = realFont.renderToCanvasElement(mockCanvas, title, {
      scale: 0.62,
      jitter: 'subtle',
      seed: 'level-tag',
    });
    assert.ok(rendered.width >= subtleMetrics.width + 8, `canvas width ${rendered.width} too tight for ${title} (${subtleMetrics.width})`);
    assert.equal(mockCanvas.style.maxWidth, '100%');
    assert.equal(mockCanvas.style.height, 'auto');
  }

  // 2. 面板外框圆角、炭黑单边框、轻暗角、单 ► 指针与克制墨色契约
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const panelCss = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.css'), 'utf8');
  const panelJs = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'panel.js'), 'utf8');

  const wMatch = mainJs.match(/const\s+PANEL_WIDTH\s*=\s*(\d+)/);
  const hMatch = mainJs.match(/const\s+PANEL_HEIGHT\s*=\s*(\d+)/);
  assert.equal(Number(wMatch && wMatch[1]), 496, 'PANEL_WIDTH must be 496');
  assert.equal(Number(hMatch && hMatch[1]), 332, 'PANEL_HEIGHT must be 332');

  assert.match(panelCss, /border-radius:\s*1[4-6]px/);
  assert.match(panelCss, /border:\s*3px\s+solid\s+#2b2420/);
  assert.match(panelCss, /box-shadow:\s*0\s+\d+px\s+\d+px\s+rgba\(26,\s*20,\s*17,\s*0\.28\)/);
  assert.match(panelCss, /\.skin-grid:has\(\.skin-item:hover\)\s+\.skin-item\.selected:not\(:hover\)\s+\.mini-cursor/);
  assert.match(panelJs, /xpFill:\s*'#3a312c'/);
  assert.match(panelJs, /xpEmpty:\s*'#c2b8ae'/);
  assert.match(panelJs, /mutedOff:\s*'#8a7e75'/);
  assert.match(panelJs, /accent:\s*'#7d2922'/);
});
