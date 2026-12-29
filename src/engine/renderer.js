/**
 * 糖梅宝宝桌宠 · 双轨像素渲染器（原版 .anm2 精灵图优先 + 高还原离屏兜底）
 *
 * 单一职责：
 *   - 管理“单全屏锁定 Canvas”的尺寸、DPR 变换与逐帧清屏，全程强制 ctx.imageSmoothingEnabled = false。
 *   - 严格按固定图层顺序只读绘制：
 *       1. 地面红血泊（最底：优先 Effect_016_BloodPool.png 的 BigBlood01..06；无图兜底无黑边多瓣有机深血红血泊，3000ms 线性淡出）；
 *       2. 泪弹与糖梅宝宝地面椭圆阴影（优先 shadow.png，起跳离地时阴影留在地面并略微缩小）；
 *       3. 红泪弹本体（(x, y - z)，优先 BulletAtlas.png RegularTear 档位；无图兜底纯黑粗描边饱满红宝石离屏缓存）与落地/撞边红泪水花（优先 Effect_RipplePoofBlood.png；无图兜底带黑边红滴爆开）；
 *       4. 糖梅宝宝本体（优先 babyplum.png + .anm2 逐帧裁剪/Pivot/XScale/YScale/Rotation/flipX 还原 Q 弹果冻拉伸；无图兜底像素占位球）；
 *       5. F9 调试 HUD（最顶，仅开启时绘制）。
 *
 * 严禁：
 *   - 严禁包含任何业务逻辑、事件订阅、文件读取或修改传入帧数据。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    let bmfontLib = null;
    try {
      bmfontLib = require('../core/isaac_bmfont.js');
    } catch (_err) {
      bmfontLib = null;
    }
    module.exports = factory(bmfontLib);
  } else {
    const api = factory(root.BabyPlum || null);
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.Renderer = api.Renderer;
    root.BabyPlum.computePetVisualBounds = api.computePetVisualBounds;
    root.BabyPlum.computeOverlayBadgeTopClearance = api.computeOverlayBadgeTopClearance;
    root.BabyPlum.resolveCompanionRenderLayer = api.resolveCompanionRenderLayer;
    root.BabyPlum.resolveGiantbookDualLayerCrops = api.resolveGiantbookDualLayerCrops;
    root.BabyPlum.bakeTintedBeamTile = api.bakeTintedBeamTile;
    root.BabyPlum.computeStarFlashFrameCrop = api.computeStarFlashFrameCrop;
    root.BabyPlum.computeParchmentRect = api.computeParchmentRect;
    root.BabyPlum.computeReminderHintRect = api.computeReminderHintRect;
    root.BabyPlum.computeReminderHintTextLayout = api.computeReminderHintTextLayout;
    root.BabyPlum.computeItemUnlockBannerLayout = api.computeItemUnlockBannerLayout;
    root.BabyPlum.computeSpecialDropRenderMetrics = api.computeSpecialDropRenderMetrics;
    root.BabyPlum.TELEPORT_BEAM_THEMES = api.TELEPORT_BEAM_THEMES;
    root.BabyPlum.TELEPORT_BEAM_METRICS = api.TELEPORT_BEAM_METRICS;
    root.BabyPlum.PILL_PUDDLE_TINT_SPECS = api.PILL_PUDDLE_TINT_SPECS;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (bmfontLib) {
  'use strict';

  const INK_PRIMARY = (bmfontLib && bmfontLib.INK_COLORS && bmfontLib.INK_COLORS.primary) || '#2b2420';
  const INK_ACCENT = (bmfontLib && bmfontLib.INK_COLORS && bmfontLib.INK_COLORS.accent) || '#7a231d';
  const INK_SECONDARY = (bmfontLib && bmfontLib.INK_COLORS && bmfontLib.INK_COLORS.secondary) || '#5a4e46';
  const PARCHMENT_TILT_RAD = (-1.8 * Math.PI) / 180;

  // 全部 6 类桌面可点击拾取物统一悬停反馈（彻底无圆环：垂直微抬 -2px + 1.06× 微放大）
  const PICKUP_HOVER_LIFT_Y = -2;
  const PICKUP_HOVER_SCALE = 1.06;

  // Batch 7：伴随物统一对齐「好朋友一辈子」贴图与亮蓝/深炭黑染色方案；Batch 7B 蓝蜘蛛体型微缩至 0.75×（scale=1.5）
  const FLY_ORBITAL_DARK_FILTER = 'grayscale(1) brightness(0.36) contrast(1.45)';
  const BLUE_SPIDER_TINT_FILTER = 'invert(0.24) sepia(1) saturate(7.5) hue-rotate(176deg) brightness(1.38) contrast(1.18)';
  const BLUE_SPIDER_RENDER_SCALE = 1.5;
  const ISAAC_GAME_FONT_STACK = '"IsaacPixelCJK", "Microsoft YaHei UI", sans-serif';

  /**
   * 计算头顶迷你羊皮纸标识铭牌（??? / Zzz）的紧凑排版尺寸与游戏字体缩放。
   */
  function computeOverlayBadgeParchmentLayout(badge, bmfont, overlayScale = 1) {
    const isSleepy = badge === 'sleepy_zzz';
    const text = isSleepy ? 'Zzz' : '???';
    const scaleBoost = Number.isFinite(overlayScale) && overlayScale > 0 ? Math.min(1.45, Math.max(0.85, overlayScale)) : 1;
    const textScale = Number(((isSleepy ? 0.66 : 0.72) * scaleBoost).toFixed(3));
    const seed = isSleepy ? 'pill-badge-zzz' : 'pill-badge-amnesia';
    let textW = Math.round(text.length * 10 * textScale);
    let textH = Math.round(16 * textScale);
    if (bmfont && typeof bmfont.measureText === 'function') {
      try {
        const m = bmfont.measureText(text, { scale: textScale, jitter: 'handwritten', seed });
        if (m && Number.isFinite(m.width) && m.width > 0) textW = Math.ceil(m.width);
        if (m && Number.isFinite(m.height) && m.height > 0) textH = Math.ceil(m.height);
      } catch (_err) {
        /* 保持保底尺寸 */
      }
    }
    const padX = Math.round(10 * scaleBoost);
    const padY = Math.round(6 * scaleBoost);
    const boxW = Math.max(Math.round(38 * scaleBoost), textW + padX * 2);
    const boxH = Math.max(Math.round(24 * scaleBoost), textH + padY * 2);
    return {
      badge,
      text,
      seed,
      textScale,
      textW,
      textH,
      boxW,
      boxH,
      color: isSleepy ? '#1d4ed8' : '#5b21b6',
      fontStack: ISAAC_GAME_FONT_STACK,
    };
  }

  /**
   * 垂直传送「咻」光柱主题配色（按《以撒》目的地房间语义 8 类高饱和高对比度分色，
   * 供离屏 source-atop / 像素级染色着色 crackthesky.png 与 effect_023_starflash.png 及降级光柱使用，
   * 在浅色桌面壁纸上同样具备极高辨识度，绝不发白泛灰）。
   */
  const TELEPORT_BEAM_BASE_THEMES = {
    // #1 愚者（初始房）：纯净圣白配微蓝灰外晕（浅色壁纸亦有清晰轮廓）
    holy_white: Object.freeze({
      id: 'holy_white',
      roomSemantic: 'starting_room',
      main: '#FFFFFF',
      halo: '#C8DCFF',
      core: '#FFFFFF',
      outer: 'rgba(255, 255, 255, 0.94)',
      glow: 'rgba(168, 198, 245, 0.74)',
      filter: 'brightness(1.25) saturate(0.12)',
      isHolyWhite: true,
    }),
    // #18 星星（宝箱房）：高饱和亮黄
    treasure_gold: Object.freeze({
      id: 'treasure_gold',
      roomSemantic: 'treasure_room',
      main: '#FFD800',
      halo: '#D9A300',
      core: '#FFF380',
      outer: 'rgba(255, 216, 0, 0.92)',
      glow: 'rgba(217, 163, 0, 0.74)',
      filter: 'sepia(1) saturate(6.5) hue-rotate(8deg) brightness(1.06)',
      isHolyWhite: false,
    }),
    // #10 隐者（商店）：高饱和深黄 / 琥珀金
    shop_amber: Object.freeze({
      id: 'shop_amber',
      roomSemantic: 'shop_room',
      main: '#E67E00',
      halo: '#B85C00',
      core: '#FFB84D',
      outer: 'rgba(230, 126, 0, 0.92)',
      glow: 'rgba(184, 92, 0, 0.76)',
      filter: 'sepia(1) saturate(6.5) hue-rotate(-14deg) brightness(0.92)',
      isHolyWhite: false,
    }),
    // #19 月亮（隐藏房）：极纯正蓝色
    moon_blue: Object.freeze({
      id: 'moon_blue',
      roomSemantic: 'secret_room',
      main: '#0055FF',
      halo: '#0033CC',
      core: '#66A3FF',
      outer: 'rgba(0, 85, 255, 0.92)',
      glow: 'rgba(0, 51, 204, 0.76)',
      filter: 'sepia(1) saturate(7.0) hue-rotate(196deg) brightness(0.86)',
      isHolyWhite: false,
    }),
    // #74 月亮？（红隐藏房）：高饱和鲜红
    red_secret: Object.freeze({
      id: 'red_secret',
      roomSemantic: 'ultra_secret_room',
      main: '#FF1428',
      halo: '#B30016',
      core: '#FF6B78',
      outer: 'rgba(255, 20, 40, 0.92)',
      glow: 'rgba(179, 0, 22, 0.76)',
      filter: 'sepia(1) saturate(7.5) hue-rotate(-46deg) brightness(0.92)',
      isHolyWhite: false,
    }),
    // #5 皇帝 / #60 皇帝？（Boss 房）：纯正血红色（严禁偏米白或浅粉）
    boss_crimson: Object.freeze({
      id: 'boss_crimson',
      roomSemantic: 'boss_room',
      main: '#DC0018',
      halo: '#8F0010',
      core: '#FF4D5E',
      outer: 'rgba(220, 0, 24, 0.94)',
      glow: 'rgba(143, 0, 16, 0.78)',
      filter: 'sepia(1) saturate(8.0) hue-rotate(-52deg) brightness(0.76) contrast(1.2)',
      isHolyWhite: false,
    }),
    // #66 命运之轮？（随机异变传送）：高饱和纯紫
    glitch_violet: Object.freeze({
      id: 'glitch_violet',
      roomSemantic: 'glitch_warp',
      main: '#9D1CFF',
      halo: '#5E00B8',
      core: '#D199FF',
      outer: 'rgba(157, 28, 255, 0.92)',
      glow: 'rgba(94, 0, 184, 0.76)',
      filter: 'sepia(1) saturate(6.5) hue-rotate(248deg) brightness(0.88)',
      isHolyWhite: false,
    }),
    // #19 传送胶囊 / #31 ???（含 #49 继承）：高饱和纯青冰蓝
    ice_blue: Object.freeze({
      id: 'ice_blue',
      roomSemantic: 'telepills_warp',
      main: '#00C8FF',
      halo: '#0082B8',
      core: '#8AE8FF',
      outer: 'rgba(0, 200, 255, 0.92)',
      glow: 'rgba(0, 130, 184, 0.76)',
      filter: 'sepia(1) saturate(5.5) hue-rotate(155deg) brightness(0.98)',
      isHolyWhite: false,
    }),
  };

  const STAR_FLASH_SHEET_COLS = 4;
  const STAR_FLASH_SHEET_ROWS = 3;
  const STAR_FLASH_FRAME_W = 32;
  const STAR_FLASH_FRAME_H = 32;
  const STAR_FLASH_FRAME_COUNT = STAR_FLASH_SHEET_COLS * STAR_FLASH_SHEET_ROWS;

  const TELEPORT_BEAM_THEMES = Object.freeze(
    Object.assign({}, TELEPORT_BEAM_BASE_THEMES, {
      // 向后兼容旧别名
      gold: TELEPORT_BEAM_BASE_THEMES.treasure_gold,
      crimson: TELEPORT_BEAM_BASE_THEMES.boss_crimson,
    })
  );

  // Batch 2C：精炼收窄传送垂直光柱尺寸，使其宽度与糖梅体型协调、不再过大抢戏
  const TELEPORT_BEAM_METRICS = Object.freeze({
    fullWidthPx: 46,
    shortWidthPx: 34,
    fallbackFullWidthPx: 32,
    fallbackShortWidthPx: 22,
    fullGlowRadiusPx: 28,
    shortGlowRadiusPx: 20,
    fullStarScale: 1.55,
    shortStarScale: 1.15,
  });

  // Batch 2C：女皇 / 倒女皇双层精灵图（上半区黑蓝底框 + 下半区白色像素字幕，默认 256×256 上下平分，实机支持 alpha 像素边界自动精校）
  const GIANTBOOK_DUAL_LAYER_KEYS = Object.freeze(['what_a_night', 'morning_sun']);
  const GIANTBOOK_DUAL_LAYER_KEY_SET = new Set(GIANTBOOK_DUAL_LAYER_KEYS);
  const GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS = Object.freeze({
    what_a_night: Object.freeze({
      frame: Object.freeze({ sx: 0, sy: 0, sw: 256, sh: 128 }),
      text: Object.freeze({ sx: 0, sy: 128, sw: 256, sh: 128 }),
    }),
    morning_sun: Object.freeze({
      frame: Object.freeze({ sx: 0, sy: 0, sw: 256, sh: 128 }),
      text: Object.freeze({ sx: 0, sy: 128, sw: 256, sh: 128 }),
    }),
  });

  // Batch 2C：全部液渍类药丸复用原版 Effect_016_BloodPool.png（BiggestBlood01..06 96×96）异色染色配置
  const PILL_PUDDLE_TINT_SPECS = Object.freeze({
    lemon: Object.freeze({
      kind: 'lemon',
      main: '#facc15',
      highlight: '#fef08a',
      edge: '#ca8a04',
      fallbackMain: '#facc15',
      fallbackHighlight: '#fef08a',
      spreadScale: 1.32,
      defaultAnim: 'BiggestBlood01',
      defaultCrop: Object.freeze({ xCrop: 160, yCrop: 0, width: 96, height: 96 }),
    }),
    brown_slip: Object.freeze({
      kind: 'brown_slip',
      main: '#78350f',
      highlight: '#a15821',
      edge: '#451a03',
      fallbackMain: '#78350f',
      fallbackHighlight: '#b45309',
      spreadScale: 1.28,
      defaultAnim: 'BiggestBlood02',
      defaultCrop: Object.freeze({ xCrop: 256, yCrop: 0, width: 96, height: 96 }),
    }),
    black_tar: Object.freeze({
      kind: 'black_tar',
      main: '#18181b',
      highlight: '#334155',
      edge: '#020617',
      fallbackMain: '#0f172a',
      fallbackHighlight: '#334155',
      spreadScale: 1.36,
      defaultAnim: 'BiggestBlood03',
      defaultCrop: Object.freeze({ xCrop: 160, yCrop: 96, width: 96, height: 96 }),
    }),
  });

  const BIGGEST_BLOOD_CROPS = Object.freeze([
    Object.freeze({ anim: 'BiggestBlood01', xCrop: 160, yCrop: 0, width: 96, height: 96 }),
    Object.freeze({ anim: 'BiggestBlood02', xCrop: 256, yCrop: 0, width: 96, height: 96 }),
    Object.freeze({ anim: 'BiggestBlood03', xCrop: 160, yCrop: 96, width: 96, height: 96 }),
    Object.freeze({ anim: 'BiggestBlood04', xCrop: 256, yCrop: 96, width: 96, height: 96 }),
    Object.freeze({ anim: 'BiggestBlood05', xCrop: 352, yCrop: 0, width: 96, height: 96 }),
    Object.freeze({ anim: 'BiggestBlood06', xCrop: 352, yCrop: 96, width: 96, height: 96 }),
  ]);

  // 糖梅临时视觉滤镜映射（供 44 张塔罗牌与 50 种药丸复用，到期 100% 复原）
  const PET_TEMP_FILTER_MAP = Object.freeze({
    blood_rage: 'sepia(0.55) hue-rotate(-38deg) saturate(2.3) brightness(0.92)',
    pale_bone: 'grayscale(78%) brightness(1.32) contrast(1.12)',
    stone: 'grayscale(95%) contrast(1.18) brightness(0.95)',
    sepia_vintage: 'sepia(0.88) contrast(1.06) brightness(0.96)',
    ash_mist: 'grayscale(65%) brightness(0.82) contrast(1.15)',
    crimson_mist: 'sepia(0.65) hue-rotate(-50deg) saturate(2.1) brightness(0.84)',
    lost_ghost: 'grayscale(55%) brightness(1.28) contrast(0.95)',
    hue_shift: 'hue-rotate(155deg) saturate(1.5)',
    retro_pixel: 'contrast(1.35) saturate(1.4)',
    gloomy_gray: 'grayscale(72%) brightness(0.76) contrast(1.08)',
    heavy_blue_gray: 'grayscale(48%) sepia(0.32) hue-rotate(175deg) brightness(0.86)',
    anxious_red: 'sepia(0.42) hue-rotate(-32deg) saturate(2.1) brightness(0.96)',
    metallic_blue: 'sepia(0.35) hue-rotate(172deg) saturate(2.2) brightness(1.18) contrast(1.15)',
    pacman_flash: 'brightness(1.35) contrast(1.25) saturate(1.6)',
    rainbow_cycle: 'saturate(1.85) brightness(1.12)',
  });

  // 缺图兜底占位点阵（仅无 babyplum.png 或无头单测时使用）
  const PLACEHOLDER_GRID = Object.freeze([
    '......oooooooo......',
    '....oobbbbbbbboo....',
    '...obbbhhhhbbbbbo...',
    '..obbhhhhhhhhbbbbo..',
    '.obbbhhbbbbbbbbbbbo.',
    '.obbbbbbbbbbbbbbbbo.',
    'oowbbbbbbbbbbbbbbwoo',
    'owwbbbbbbbbbbbbbbwwo',
    'oowbbbbbbbbbbbbbbwoo',
    '.obbbbbbbbbbbbbbbbo.',
    '.obbbccbbbbbbccbbbo.',
    '.obbbbbbbbbbbbbbbbo.',
    '.obbssbbbbbbbbssbbo.',
    '..obssssbbbbssssbo..',
    '...obssssssssssbo...',
    '....oossssssssoo....',
    '......oooooooo......',
  ]);

  const PLACEHOLDER_PALETTE = Object.freeze({
    o: '#3b1528',
    b: '#de689a',
    h: '#f7a7c8',
    s: '#b24372',
    w: '#f3d1df',
    c: '#ff96b2',
  });

  // 有机无黑边血泊兜底多瓣位
  const STAIN_LOBES = Object.freeze([
    { angle: 0.0, dist: 0.0, rx: 1.0, ry: 0.64 },
    { angle: 0.4, dist: 0.56, rx: 0.6, ry: 0.42 },
    { angle: 1.5, dist: 0.52, rx: 0.56, ry: 0.38 },
    { angle: 2.6, dist: 0.64, rx: 0.64, ry: 0.42 },
    { angle: 3.75, dist: 0.55, rx: 0.54, ry: 0.38 },
    { angle: 5.05, dist: 0.58, rx: 0.58, ry: 0.4 },
  ]);

  const FALLBACK_THEME_COLORS = Object.freeze({
    red: { tear: '#e31b34', stain: '#a20a0c', stainCore: '#750608', outline: '#080002' },
    white: { tear: '#e2e8f0', stain: '#e2e8f0', stainCore: '#cbd5e1', outline: '#334155' },
    purple: { tear: '#b652d6', stain: '#8f34b0', stainCore: '#5c1d75', outline: '#280b36' },
  });

  const COIN_FALLBACK_STYLES = Object.freeze({
    penny: { outline: '#3b1d08', body: '#d97706', highlight: '#fde68a', label: '1' },
    nickel: { outline: '#111827', body: '#4b5563', highlight: '#d1d5db', label: '5' },
    dime: { outline: '#1e293b', body: '#cbd5e1', highlight: '#ffffff', label: '10' },
  });

  function resolveFallbackThemeColors(theme) {
    return FALLBACK_THEME_COLORS[theme] || FALLBACK_THEME_COLORS.red;
  }

  function quantizeRadius(radius) {
    const safe = Number.isFinite(radius) && radius > 0 ? radius : 12.5;
    return Math.max(4, Math.round(safe * 2) / 2);
  }

  function normalizeRenderScale(scale) {
    return Number.isFinite(scale) && scale >= 0.5 ? scale : 2;
  }

  function parseHexRgb(color) {
    if (typeof color !== 'string') return null;
    const raw = color.trim();
    if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw)) return null;
    const hex = raw.length === 4 ? raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3] : raw.slice(1);
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  function clampByte(n) {
    return Math.min(255, Math.max(0, Math.round(n)));
  }

  function rgbToHex(r, g, b) {
    const to2 = (v) => clampByte(v).toString(16).padStart(2, '0');
    return `#${to2(r)}${to2(g)}${to2(b)}`;
  }

  function mixHex(color, targetR, targetG, targetB, ratio) {
    const rgb = parseHexRgb(color);
    if (!rgb) return color;
    const t = Math.min(1, Math.max(0, ratio));
    return rgbToHex(
      rgb.r * (1 - t) + targetR * t,
      rgb.g * (1 - t) + targetG * t,
      rgb.b * (1 - t) + targetB * t
    );
  }

  /**
   * 离屏按颜色对单帧原版泪弹图块染色（保持像素透明度轮廓、暗色描边与高光层次），结果按帧与颜色缓存复用。
   */
  function bakeTintedTearTile(sourceSheet, tf, tintColor, createCanvasFn) {
    const rgb = parseHexRgb(tintColor);
    if (!rgb || !sourceSheet || !tf || tf.width <= 0 || tf.height <= 0) return null;

    let offscreen = null;
    if (typeof createCanvasFn === 'function') {
      offscreen = createCanvasFn(tf.width, tf.height);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      offscreen = document.createElement('canvas');
      offscreen.width = tf.width;
      offscreen.height = tf.height;
    }
    if (!offscreen || typeof offscreen.getContext !== 'function') return null;

    const octx = offscreen.getContext('2d');
    if (!octx || typeof octx.drawImage !== 'function') return null;

    try {
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, tf.width, tf.height);
      octx.drawImage(sourceSheet, tf.xCrop, tf.yCrop, tf.width, tf.height, 0, 0, tf.width, tf.height);

      if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
        const imgData = octx.getImageData(0, 0, tf.width, tf.height);
        const data = imgData.data;
        const tr = rgb.r;
        const tg = rgb.g;
        const tb = rgb.b;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a === 0) continue;

          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxCh = Math.max(r, g, b);
          const minCh = Math.min(r, g, b);

          if (lum < 56) {
            // 保留清晰深色像素描边
            data[i] = clampByte(tr * 0.16);
            data[i + 1] = clampByte(tg * 0.16);
            data[i + 2] = clampByte(tb * 0.16);
          } else if (lum >= 220 && maxCh - minCh < 60) {
            // 保留高光层次（偏白闪点）
            data[i] = clampByte(255 * 0.78 + tr * 0.22);
            data[i + 1] = clampByte(255 * 0.78 + tg * 0.22);
            data[i + 2] = clampByte(255 * 0.78 + tb * 0.22);
          } else {
            // 按原像素明暗映射到目标色明暗层次
            const shade = Math.min(1.16, Math.max(0.55, 0.52 + (lum / 255) * 0.72));
            data[i] = clampByte(tr * shade);
            data[i + 1] = clampByte(tg * shade);
            data[i + 2] = clampByte(tb * shade);
          }
        }
        octx.putImageData(imgData, 0, 0);
      } else {
        octx.globalCompositeOperation = 'source-atop';
        octx.fillStyle = tintColor;
        octx.fillRect(0, 0, tf.width, tf.height);
        octx.globalCompositeOperation = 'source-over';
      }

      return offscreen;
    } catch (_error) {
      return null;
    }
  }

  /**
   * 离屏对原版 Effect_016_BloodPool.png（BiggestBlood01..06）像素块进行精准异色染色：
   * 完整保留原版血泊不规则像素边缘轮廓、透明通道与内部明暗高光质感。
   */
  function bakeTintedBloodPoolTile(sourceSheet, crop, tintSpec, createCanvasFn) {
    if (!sourceSheet || !crop || crop.width <= 0 || crop.height <= 0 || !tintSpec) return null;
    const mainRgb = parseHexRgb(tintSpec.main);
    const highRgb = parseHexRgb(tintSpec.highlight) || mainRgb;
    const edgeRgb = parseHexRgb(tintSpec.edge) || mainRgb;
    if (!mainRgb) return null;

    let offscreen = null;
    if (typeof createCanvasFn === 'function') {
      offscreen = createCanvasFn(crop.width, crop.height);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      offscreen = document.createElement('canvas');
      offscreen.width = crop.width;
      offscreen.height = crop.height;
    }
    if (!offscreen || typeof offscreen.getContext !== 'function') return null;

    const octx = offscreen.getContext('2d');
    if (!octx || typeof octx.drawImage !== 'function') return null;

    try {
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, crop.width, crop.height);
      octx.drawImage(sourceSheet, crop.xCrop, crop.yCrop, crop.width, crop.height, 0, 0, crop.width, crop.height);

      if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
        const imgData = octx.getImageData(0, 0, crop.width, crop.height);
        const data = imgData && imgData.data;
        if (!data) return offscreen;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a === 0) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          // 原版血泊以红通道与亮度区分外缘深暗、主体饱和与中心反光
          const intensity = Math.min(1, Math.max(0, (r * 0.62 + g * 0.25 + b * 0.13) / 215));
          let outR;
          let outG;
          let outB;
          if (intensity < 0.42) {
            const t = intensity / 0.42;
            outR = edgeRgb.r + (mainRgb.r - edgeRgb.r) * t;
            outG = edgeRgb.g + (mainRgb.g - edgeRgb.g) * t;
            outB = edgeRgb.b + (mainRgb.b - edgeRgb.b) * t;
          } else if (intensity > 0.78) {
            const t = (intensity - 0.78) / 0.22;
            outR = mainRgb.r + (highRgb.r - mainRgb.r) * t;
            outG = mainRgb.g + (highRgb.g - mainRgb.g) * t;
            outB = mainRgb.b + (highRgb.b - mainRgb.b) * t;
          } else {
            const shade = 0.92 + ((intensity - 0.42) / 0.36) * 0.14;
            outR = mainRgb.r * shade;
            outG = mainRgb.g * shade;
            outB = mainRgb.b * shade;
          }
          data[i] = clampByte(outR);
          data[i + 1] = clampByte(outG);
          data[i + 2] = clampByte(outB);
        }
        octx.putImageData(imgData, 0, 0);
      } else {
        octx.globalCompositeOperation = 'source-atop';
        octx.fillStyle = tintSpec.main;
        octx.fillRect(0, 0, crop.width, crop.height);
        octx.globalCompositeOperation = 'source-over';
      }
      return offscreen;
    } catch (_err) {
      return null;
    }
  }

  /**
   * 离屏对传送光柱（crackthesky.png）与底端星闪（effect_023_starflash.png 单帧 32×32）做高饱和高对比度着色：
   *   - 彻底淘汰易被浅色桌面/白光洗白的弱滤镜与 lighter 叠加；
   *   - 有 getImageData 时按原图亮度梯度映射到 [halo -> main -> 微量同色 core]，保留完整纹理与像素边缘；
   *   - 无 getImageData 时使用 source-atop 强饱和纯色填充，确保主体色纯正饱满。
   */
  function bakeTintedBeamTile(sourceSheet, sx, sy, sw, sh, theme, createCanvasFn) {
    if (!sourceSheet || !theme || sw <= 0 || sh <= 0) return null;
    const mainRgb = parseHexRgb(theme.main);
    const haloRgb = parseHexRgb(theme.halo) || mainRgb;
    const coreRgb = parseHexRgb(theme.core) || mainRgb;
    if (!mainRgb) return null;

    const tw = Math.max(1, Math.round(sw));
    const th = Math.max(1, Math.round(sh));
    let offscreen = null;
    if (typeof createCanvasFn === 'function') {
      offscreen = createCanvasFn(tw, th);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      offscreen = document.createElement('canvas');
      offscreen.width = tw;
      offscreen.height = th;
    }
    if (!offscreen || typeof offscreen.getContext !== 'function') return null;

    const octx = offscreen.getContext('2d');
    if (!octx || typeof octx.drawImage !== 'function') return null;

    try {
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, tw, th);
      octx.drawImage(sourceSheet, sx, sy, sw, sh, 0, 0, tw, th);

      if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
        const imgData = octx.getImageData(0, 0, tw, th);
        const data = imgData && imgData.data;
        if (!data) return offscreen;

        const isHolyWhite = Boolean(theme.isHolyWhite);
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a === 0) continue;
          const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
          let outR;
          let outG;
          let outB;

          if (isHolyWhite) {
            if (lum < 0.72) {
              const t = lum / 0.72;
              outR = haloRgb.r + (mainRgb.r - haloRgb.r) * t;
              outG = haloRgb.g + (mainRgb.g - haloRgb.g) * t;
              outB = haloRgb.b + (mainRgb.b - haloRgb.b) * t;
            } else {
              outR = mainRgb.r;
              outG = mainRgb.g;
              outB = mainRgb.b;
            }
          } else if (lum < 0.55) {
            const t = lum / 0.55;
            outR = haloRgb.r + (mainRgb.r - haloRgb.r) * t;
            outG = haloRgb.g + (mainRgb.g - haloRgb.g) * t;
            outB = haloRgb.b + (mainRgb.b - haloRgb.b) * t;
          } else if (lum > 0.88) {
            // 仅最中心极亮像素混入少量同色高光，绝不洗白主色
            const t = ((lum - 0.88) / 0.12) * 0.42;
            outR = mainRgb.r + (coreRgb.r - mainRgb.r) * t;
            outG = mainRgb.g + (coreRgb.g - mainRgb.g) * t;
            outB = mainRgb.b + (coreRgb.b - mainRgb.b) * t;
          } else {
            outR = mainRgb.r;
            outG = mainRgb.g;
            outB = mainRgb.b;
          }

          data[i] = clampByte(outR);
          data[i + 1] = clampByte(outG);
          data[i + 2] = clampByte(outB);
          data[i + 3] = clampByte(Math.min(255, a * 1.16));
        }
        octx.putImageData(imgData, 0, 0);
      } else {
        octx.globalCompositeOperation = 'source-atop';
        octx.fillStyle = theme.main;
        octx.fillRect(0, 0, tw, th);
        octx.globalCompositeOperation = 'source-over';
      }
      return offscreen;
    } catch (_err) {
      return null;
    }
  }

  /**
   * 计算 effect_023_starflash.png（128×96 = 4 列 × 3 行，共 12 帧 32×32）按动画进度裁切的单帧坐标，
   * 杜绝将整张 4×3 图集铺绘在传送光柱底端。
   */
  function computeStarFlashFrameCrop(starFlashImg, progress = 0) {
    const natW =
      starFlashImg && (starFlashImg.naturalWidth || starFlashImg.width)
        ? Math.max(1, Math.round(starFlashImg.naturalWidth || starFlashImg.width))
        : STAR_FLASH_SHEET_COLS * STAR_FLASH_FRAME_W;
    const natH =
      starFlashImg && (starFlashImg.naturalHeight || starFlashImg.height)
        ? Math.max(1, Math.round(starFlashImg.naturalHeight || starFlashImg.height))
        : STAR_FLASH_SHEET_ROWS * STAR_FLASH_FRAME_H;

    const frameW = natW >= STAR_FLASH_FRAME_W ? STAR_FLASH_FRAME_W : natW;
    const frameH = natH >= STAR_FLASH_FRAME_H ? STAR_FLASH_FRAME_H : natH;
    const cols = Math.max(1, Math.min(STAR_FLASH_SHEET_COLS, Math.floor(natW / frameW)));
    const rows = Math.max(1, Math.min(STAR_FLASH_SHEET_ROWS, Math.floor(natH / frameH)));
    const totalFrames = Math.max(1, Math.min(STAR_FLASH_FRAME_COUNT, cols * rows));
    const p = Number.isFinite(progress) ? Math.min(0.999999, Math.max(0, progress)) : 0;
    const frameIdx = Math.min(totalFrames - 1, Math.floor(p * totalFrames));

    return {
      sx: (frameIdx % cols) * frameW,
      sy: Math.floor(frameIdx / cols) * frameH,
      sw: frameW,
      sh: frameH,
      frameIdx,
      cols,
      rows,
      totalFrames,
    };
  }

  /**
   * 计算女皇（what_a_night）/ 倒女皇（morning_sun）256×256 上下双层精灵图的精确裁切框：
   *   - 默认按原版 giantbook.anm2 精确上下平分（上半区黑蓝边框底框 [0,0,natW,halfH]，下半区白色像素字幕 [0,halfH,natW,natH-halfH]）；
   *   - 若运行环境提供离屏 getImageData，则自动扫描上下半区真实非透明像素紧致外接框，确保白色字幕 100% 居中落在黑蓝底框内部。
   */
  function resolveGiantbookDualLayerCrops(key, img, createCanvasFn) {
    if (!GIANTBOOK_DUAL_LAYER_KEY_SET.has(key)) return null;
    const natW = img && (img.naturalWidth || img.width) ? Math.max(2, Math.round(img.naturalWidth || img.width)) : 256;
    const natH = img && (img.naturalHeight || img.height) ? Math.max(2, Math.round(img.naturalHeight || img.height)) : 256;
    const halfH = Math.floor(natH / 2);
    const defaultResult = {
      frame: { sx: 0, sy: 0, sw: natW, sh: halfH },
      text: { sx: 0, sy: halfH, sw: natW, sh: natH - halfH },
      tightDetected: false,
    };

    if (!img) return defaultResult;

    let off = null;
    if (typeof createCanvasFn === 'function') {
      off = createCanvasFn(natW, natH);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      off = document.createElement('canvas');
      off.width = natW;
      off.height = natH;
    }
    if (!off || typeof off.getContext !== 'function') return defaultResult;

    try {
      const octx = off.getContext('2d');
      if (!octx || typeof octx.drawImage !== 'function' || typeof octx.getImageData !== 'function') {
        return defaultResult;
      }
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, natW, natH);
      octx.drawImage(img, 0, 0, natW, natH);
      const imgData = octx.getImageData(0, 0, natW, natH);
      const data = imgData && imgData.data;
      if (!data || data.length < natW * natH * 4) return defaultResult;

      const scanBand = (yStart, yEnd) => {
        let minX = natW;
        let minY = yEnd;
        let maxX = -1;
        let maxY = -1;
        for (let y = yStart; y < yEnd; y += 1) {
          const rowOff = y * natW * 4;
          for (let x = 0; x < natW; x += 1) {
            if (data[rowOff + x * 4 + 3] > 8) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < minX || maxY < minY) return null;
        return {
          sx: minX,
          sy: minY,
          sw: maxX - minX + 1,
          sh: maxY - minY + 1,
        };
      };

      const frameBox = scanBand(0, halfH);
      const textBox = scanBand(halfH, natH);
      if (frameBox && textBox) {
        return {
          frame: frameBox,
          text: textBox,
          tightDetected: true,
        };
      }
    } catch (_err) {
      /* 离屏不可用时回退标准上下半区裁切 */
    }
    return defaultResult;
  }

  /**
   * 统一实时视觉几何辅助函数：精确计算糖梅当前帧的实时视觉顶边 visualTopY、中心 visualCenterY 与有效半径，
   * 完整纳入 pet.y、extraLiftPx、anm2Frame.yPosition * scale、anm2Frame.yPivot * effSy、
   * tempScaleMultiplier、tempScaleYMultiplier 及 tempFlipY 镜像翻转。
   */
  function computePetVisualBounds(pet) {
    const baseScale = normalizeRenderScale(pet && pet.scale);
    const tempScaleMult =
      pet && Number.isFinite(pet.tempScaleMultiplier) && pet.tempScaleMultiplier > 0
        ? pet.tempScaleMultiplier
        : 1;
    const tempScaleXMult =
      pet && Number.isFinite(pet.tempScaleXMultiplier) && pet.tempScaleXMultiplier > 0
        ? pet.tempScaleXMultiplier
        : 1;
    const tempScaleYMult =
      pet && Number.isFinite(pet.tempScaleYMultiplier) && pet.tempScaleYMultiplier > 0
        ? pet.tempScaleYMultiplier
        : 1;
    const pressScaleX =
      pet && Number.isFinite(pet.pressScaleX) && pet.pressScaleX > 0 ? pet.pressScaleX : 1;
    const pressScaleY =
      pet && Number.isFinite(pet.pressScaleY) && pet.pressScaleY > 0 ? pet.pressScaleY : 1;
    const extraLift =
      pet && Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;

    const petX = pet && Number.isFinite(pet.x) ? pet.x : 0;
    const petY = pet && Number.isFinite(pet.y) ? pet.y : 0;
    const gx = pet && Number.isFinite(pet.groundX) ? pet.groundX : petX;
    const groundY = pet && Number.isFinite(pet.groundY) ? pet.groundY : petY + 28 * baseScale;
    const gy = groundY - extraLift;
    const scale = baseScale * tempScaleMult;
    const baseHitRadius = pet && Number.isFinite(pet.hitRadius) && pet.hitRadius > 0 ? pet.hitRadius : 40;
    const tempFlipY = Boolean(pet && pet.tempFlipY);

    let visualTopY;
    let visualBottomY;
    let visualCenterX = gx;
    let visualCenterY;
    let visualHalfW;
    let visualHalfH;
    let effSx;
    let effSy;

    if (pet && pet.anm2Frame && typeof pet.anm2Frame === 'object') {
      const f = pet.anm2Frame;
      const spriteScale = Number.isFinite(f.spriteScale) && f.spriteScale > 0 ? f.spriteScale : 1;
      const fXScale = Number.isFinite(f.xScale) ? f.xScale / 100 : 1;
      const fYScale = Number.isFinite(f.yScale) ? f.yScale / 100 : 1;
      effSx = fXScale * scale * spriteScale * pressScaleX * tempScaleXMult;
      effSy = fYScale * scale * spriteScale * pressScaleY * tempScaleYMult;
      const fWidth = Number.isFinite(f.width) && f.width > 0 ? f.width : 64;
      const fHeight = Number.isFinite(f.height) && f.height > 0 ? f.height : 64;
      const xPos = Number.isFinite(f.xPosition) ? f.xPosition : 0;
      const yPos = Number.isFinite(f.yPosition) ? f.yPosition : -28;
      const xPivot = Number.isFinite(f.xPivot) ? f.xPivot : fWidth / 2;
      const yPivot = Number.isFinite(f.yPivot) ? f.yPivot : fHeight / 2;

      const padY = fHeight * 0.12;
      const rawTop = gy + yPos * scale + (padY - yPivot) * effSy;
      const rawBottom = gy + yPos * scale + (fHeight - padY - yPivot) * effSy;
      const rawLeft = gx + xPos * scale - xPivot * effSx;
      const rawRight = gx + xPos * scale + (fWidth - xPivot) * effSx;

      if (tempFlipY) {
        const flipPivotY = gy - 28 * scale;
        const fTop = 2 * flipPivotY - rawBottom;
        const fBottom = 2 * flipPivotY - rawTop;
        visualTopY = Math.min(fTop, fBottom);
        visualBottomY = Math.max(fTop, fBottom);
      } else {
        visualTopY = Math.min(rawTop, rawBottom);
        visualBottomY = Math.max(rawTop, rawBottom);
      }
      visualCenterX = (rawLeft + rawRight) / 2;
      visualCenterY = (visualTopY + visualBottomY) / 2;
      visualHalfW = Math.max(12, Math.abs(rawRight - rawLeft) / 2);
      visualHalfH = Math.max(12, Math.abs(visualBottomY - visualTopY) / 2);
    } else {
      effSx = scale * pressScaleX * tempScaleXMult;
      effSy = scale * pressScaleY * tempScaleYMult;
      const bodyBaseR =
        pet && Number.isFinite(pet.bodyRadius) && pet.bodyRadius > 0
          ? pet.bodyRadius
          : baseHitRadius;
      const hasScaledTransform = Boolean(
        pet && (Number.isFinite(pet.groundY) || tempScaleMult !== 1 || tempScaleYMult !== 1 || tempFlipY)
      );
      const centerY = hasScaledTransform ? groundY - extraLift - 28 * scale : petY - extraLift;
      visualHalfW = Math.max(12, bodyBaseR * tempScaleMult * pressScaleX * tempScaleXMult);
      visualHalfH = Math.max(12, bodyBaseR * tempScaleMult * pressScaleY * tempScaleYMult);
      const rawTop = centerY - visualHalfH;
      const rawBottom = centerY + visualHalfH;
      if (tempFlipY) {
        const flipPivotY = gy - 28 * scale;
        const fTop = 2 * flipPivotY - rawBottom;
        const fBottom = 2 * flipPivotY - rawTop;
        visualTopY = Math.min(fTop, fBottom);
        visualBottomY = Math.max(fTop, fBottom);
      } else {
        visualTopY = rawTop;
        visualBottomY = rawBottom;
      }
      visualCenterY = (visualTopY + visualBottomY) / 2;
    }

    const effectiveRadius = Math.max(visualHalfW, visualHalfH, baseHitRadius * tempScaleMult);
    return {
      visualCenterX,
      visualCenterY,
      visualTopY,
      visualBottomY,
      visualHalfW,
      visualHalfH,
      effectiveRadius,
      baseScale,
      tempScaleMultiplier: tempScaleMult,
      tempScaleXMultiplier: tempScaleXMult,
      tempScaleYMultiplier: tempScaleYMult,
      scale,
      effSx,
      effSy,
      extraLiftPx: extraLift,
      groundY,
    };
  }

  /**
   * 计算活跃头顶挂件（呆毛/小乌云/眩晕星/???/Zzz）在糖梅视觉顶边上方额外占用的安全留白高度，
   * 供羊皮纸横幅动态避让（面部贴纸不额外抬高横幅）。
   */
  function computeOverlayBadgeTopClearance(pet) {
    if (!pet || typeof pet.tempOverlayBadge !== 'string' || !pet.tempOverlayBadge) return 0;
    const badge = pet.tempOverlayBadge;
    const overlayScale =
      Number.isFinite(pet.tempOverlayScale) && pet.tempOverlayScale > 0
        ? Math.min(1.45, Math.max(0.85, pet.tempOverlayScale))
        : 1;
    if (badge === 'amnesia_q' || badge === 'sleepy_zzz') {
      return Math.round(36 * overlayScale);
    }
    if (badge === 'gray_cloud') {
      return Math.round(28 * overlayScale);
    }
    if (badge === 'dizzy_stars') {
      return Math.round(18 * overlayScale);
    }
    if (badge === 'puberty_ahoge') {
      return Math.round(16 * overlayScale);
    }
    return 0;
  }

  /**
   * 2.5D 伴随物前后双层判定（苍蝇按轨道 sin(angle) 前后轮换，蓝蜘蛛按脚底 Y 轴相对糖梅地面前后分层，其余实体统一归入后层）。
   */
  function resolveCompanionRenderLayer(companion, pet) {
    if (!companion || typeof companion !== 'object') return 'back';
    if (companion.kind === 'fly_orbital' || companion.kind === 'attack_fly') {
      if (companion.depthLayer === 'back' || companion.depthLayer === 'front') {
        return companion.depthLayer;
      }
      const angle = Number.isFinite(companion.orbitAngle) ? companion.orbitAngle : 0;
      return Math.sin(angle) < 0 ? 'back' : 'front';
    }
    if (companion.kind === 'blue_spider') {
      const petGroundY =
        pet && Number.isFinite(pet.groundY)
          ? pet.groundY
          : pet && Number.isFinite(pet.y)
            ? pet.y + 28 * normalizeRenderScale(pet.scale)
            : Infinity;
      const cy = Number.isFinite(companion.y) ? companion.y : 0;
      return cy < petGroundY ? 'back' : 'front';
    }
    return 'back';
  }

  /**
   * 纯几何定位：把双击小羊皮纸定位在糖梅宝宝身旁，自动避开屏幕四边与任务栏（workArea），
   * 横向间距同步乘入 tempScaleMultiplier 避免临时变大时横向擦边。
   */
  function computeParchmentRect(pet, cardWidth, cardHeight, viewport, workArea) {
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
    const ax = workArea && Number.isFinite(workArea.x) ? Math.max(0, workArea.x) : 0;
    const ay = workArea && Number.isFinite(workArea.y) ? Math.max(0, workArea.y) : 0;
    const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
    const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : vh;

    const margin = 12;
    const minX = ax + margin;
    const maxX = Math.max(minX, Math.min(vw, ax + aw) - cardWidth - margin);
    const minY = ay + margin;
    const maxY = Math.max(minY, Math.min(vh, ay + ah) - cardHeight - margin);

    const petX = pet && Number.isFinite(pet.x) ? pet.x : ax + aw / 2;
    const petY = pet && Number.isFinite(pet.y) ? pet.y : ay + ah / 2;
    const tempScaleMult =
      pet && Number.isFinite(pet.tempScaleMultiplier) && pet.tempScaleMultiplier > 0
        ? pet.tempScaleMultiplier
        : 1;
    const tempScaleXMult =
      pet && Number.isFinite(pet.tempScaleXMultiplier) && pet.tempScaleXMultiplier > 0
        ? pet.tempScaleXMultiplier
        : 1;
    const baseHitR = pet && Number.isFinite(pet.hitRadius) ? pet.hitRadius : 40;
    const scaledHitR = baseHitR * tempScaleMult * tempScaleXMult;
    const gap = Math.round(scaledHitR + 18);

    const rightX = Math.round(petX + gap);
    const leftX = Math.round(petX - gap - cardWidth);
    let x = rightX;
    if (rightX > maxX && leftX >= minX) {
      x = leftX;
    }
    x = Math.min(maxX, Math.max(minX, x));

    const desiredY = Math.round(petY - cardHeight / 2);
    const y = Math.min(maxY, Math.max(minY, desiredY));

    return { x, y, width: cardWidth, height: cardHeight };
  }

  /**
   * 纯几何定位：把卡牌/药丸/道具/轻提醒羊皮纸横幅优先置于糖梅实时视觉顶边 visualTopY 之上，
   * 动态纳入 tempScaleMultiplier、大坐腾空、头顶挂件高度留白与双横幅 extraLiftY；
   * 若顶部空间不足（topDesiredY < workArea.top + margin，硬夹会压住糖梅眼睛/脸部），自动翻转至糖梅下方展示，
   * 双横幅同显时 extraLiftY 向下叠加并仅在底部边界做安全夹紧。
   */
  function computeReminderHintRect(pet, boxWidth, boxHeight, viewport, workArea, options = null) {
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
    const ax = workArea && Number.isFinite(workArea.x) ? Math.max(0, workArea.x) : 0;
    const ay = workArea && Number.isFinite(workArea.y) ? Math.max(0, workArea.y) : 0;
    const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
    const ah = workArea && Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : vh;

    const margin = 8;
    const minX = ax + margin;
    const maxX = Math.max(minX, Math.min(vw, ax + aw) - boxWidth - margin);
    const minY = ay + margin;
    const maxY = Math.max(minY, Math.min(vh, ay + ah) - boxHeight - margin);

    const petX = pet && Number.isFinite(pet.x) ? pet.x : ax + aw / 2;
    const bounds = computePetVisualBounds(
      pet || { x: petX, y: ay + ah / 2, hitRadius: 40, scale: 2 }
    );
    const badgeClearance = computeOverlayBadgeTopClearance(pet);
    const gap = 12;
    const extraLiftY =
      options && Number.isFinite(options.extraLiftY) && options.extraLiftY > 0
        ? Math.round(options.extraLiftY)
        : 0;

    const desiredX = Math.round(petX - boxWidth / 2);
    const topDesiredY = Math.round(bounds.visualTopY - gap - badgeClearance - extraLiftY - boxHeight);

    let y;
    let placement;
    if (topDesiredY < minY) {
      const anchorBottomY = Math.max(bounds.visualBottomY, bounds.groundY) + gap;
      const bottomDesiredY = Math.round(anchorBottomY + extraLiftY);
      y = Math.max(minY, Math.min(maxY, bottomDesiredY));
      placement = 'bottom';
    } else {
      y = Math.min(maxY, topDesiredY);
      placement = 'top';
    }

    return {
      x: Math.min(maxX, Math.max(minX, desiredX)),
      y,
      width: boxWidth,
      height: boxHeight,
      placement,
    };
  }

  function isDrawableImage(img) {
    if (!img) return false;
    if (typeof img === 'object') {
      if (img.complete === false) return false;
      if (typeof img.naturalWidth === 'number' && img.naturalWidth <= 0) return false;
      if (typeof img.naturalHeight === 'number' && img.naturalHeight <= 0) return false;
    }
    return true;
  }

  /**
   * 使用 prompt_rebirthdata.png 空白撕边纸 (0,208,400,192) 绘制自适应高度 9-slice 纸面。
   * 贴图未就绪、破损或尺寸越界时自动安全回退矢量手绘纸面，严禁抛出未捕获异常。
   */
  function drawTornPaperNineSlice(ctx, img, x, y, w, h) {
    const sx = 0;
    const sy = 208;
    const sw = 400;
    const sh = 192;
    const b = 18; // 原始撕边宽度
    const db = Math.min(18, Math.floor(Math.min(w, h) / 3));

    const hasValidDimensions =
      isDrawableImage(img) &&
      (typeof img.naturalWidth !== 'number' || img.naturalWidth >= sx + sw) &&
      (typeof img.naturalHeight !== 'number' || img.naturalHeight >= sy + sh);

    if (hasValidDimensions && typeof ctx.drawImage === 'function' && w > db * 2 && h > db * 2) {
      try {
        ctx.imageSmoothingEnabled = false;
        // 4 corners
        ctx.drawImage(img, sx, sy, b, b, x, y, db, db);
        ctx.drawImage(img, sx + sw - b, sy, b, b, x + w - db, y, db, db);
        ctx.drawImage(img, sx, sy + sh - b, b, b, x, y + h - db, db, db);
        ctx.drawImage(img, sx + sw - b, sy + sh - b, b, b, x + w - db, y + h - db, db, db);
        // 4 edges
        ctx.drawImage(img, sx + b, sy, sw - b * 2, b, x + db, y, w - db * 2, db);
        ctx.drawImage(img, sx + b, sy + sh - b, sw - b * 2, b, x + db, y + h - db, w - db * 2, db);
        ctx.drawImage(img, sx, sy + b, b, sh - b * 2, x, y + db, db, h - db * 2);
        ctx.drawImage(img, sx + sw - b, sy + b, b, sh - b * 2, x + w - db, y + db, db, h - db * 2);
        // center fill
        ctx.drawImage(img, sx + b, sy + b, sw - b * 2, sh - b * 2, x + db, y + db, w - db * 2, h - db * 2);
        return;
      } catch (_error) {
        /* 贴图绘制异常时无缝回退手绘纸面 */
      }
    }

    // 缺图兜底：以撒手绘撕边便签纸
    ctx.fillStyle = 'rgba(42, 31, 27, 0.35)';
    ctx.fillRect(x + 3, y + 4, w, h);
    ctx.fillStyle = '#e7d8d2';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#332520';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  function findFirstFrame(anm2Data, animName, tickFloat = 0) {
    if (!anm2Data || !anm2Data.animations) return null;
    const anim =
      anm2Data.animations[animName] ||
      (anm2Data.defaultAnimation ? anm2Data.animations[anm2Data.defaultAnimation] : null) ||
      (Array.isArray(anm2Data.animationNames) && anm2Data.animationNames.length > 0
        ? anm2Data.animations[anm2Data.animationNames[0]]
        : null);
    if (!anim || !anim.layers || anim.layers.length === 0) return null;
    const frames = anim.layers[0].frames;
    if (!frames || frames.length === 0) return null;

    const total = Math.max(1, anim.durationTicks);
    const tick = anim.loop
      ? ((tickFloat % total) + total) % total
      : Math.max(0, Math.min(total - 0.0001, tickFloat));

    for (let i = 0; i < frames.length; i += 1) {
      if (tick < frames[i].endTick) return frames[i];
    }
    return frames[frames.length - 1];
  }

  function lerpNum(a, b, t) {
    return a + (b - a) * t;
  }

  function clampTintByte(v, fallback = 255) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(255, Math.round(n)));
  }

  function clampOffsetByte(v, fallback = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(-255, Math.min(255, Math.round(n)));
  }

  function sampleAllLayerFrames(anm2Data, animName, tickFloat = 0) {
    if (!anm2Data || !anm2Data.animations) return [];
    const anim =
      anm2Data.animations[animName] ||
      (anm2Data.defaultAnimation ? anm2Data.animations[anm2Data.defaultAnimation] : null) ||
      (Array.isArray(anm2Data.animationNames) && anm2Data.animationNames.length > 0
        ? anm2Data.animations[anm2Data.animationNames[0]]
        : null);
    if (!anim || !anim.layers || anim.layers.length === 0) return [];

    const layerDefs = anm2Data.layerDefs || {};
    const sheets = anm2Data.spritesheets || {};
    const out = [];

    for (let li = 0; li < anim.layers.length; li += 1) {
      const layer = anim.layers[li];
      if (!layer || !layer.visible || !layer.frames || layer.frames.length === 0) continue;
      const animTotal = Math.max(1, anim.durationTicks > 0 ? anim.durationTicks : layer.totalTicks);
      const rawTick = Number.isFinite(tickFloat) ? tickFloat : 0;
      const tick = anim.loop
        ? ((rawTick % animTotal) + animTotal) % animTotal
        : Math.max(0, Math.min(animTotal - 0.0001, rawTick));

      const frames = layer.frames;
      let idx = frames.length - 1;
      let pastLayerEnd = true;
      for (let fi = 0; fi < frames.length; fi += 1) {
        if (tick < frames[fi].endTick) {
          idx = fi;
          pastLayerEnd = false;
          break;
        }
      }
      const cur = frames[idx];
      if (!cur || !cur.visible || cur.width <= 0 || cur.height <= 0) continue;

      let sampled = cur;
      const next = idx + 1 < frames.length ? frames[idx + 1] : anim.loop && !pastLayerEnd ? frames[0] : null;
      if (!pastLayerEnd && cur.interpolated && next && cur.delay > 1) {
        const localT = Math.min(1, Math.max(0, (tick - cur.startTick) / cur.delay));
        sampled = {
          xPosition: lerpNum(cur.xPosition, next.xPosition, localT),
          yPosition: lerpNum(cur.yPosition, next.yPosition, localT),
          xPivot: cur.xPivot,
          yPivot: cur.yPivot,
          xCrop: cur.xCrop,
          yCrop: cur.yCrop,
          width: cur.width,
          height: cur.height,
          xScale: lerpNum(cur.xScale, next.xScale, localT),
          yScale: lerpNum(cur.yScale, next.yScale, localT),
          rotation: lerpNum(cur.rotation, next.rotation, localT),
          redTint: clampTintByte(lerpNum(cur.redTint, next.redTint, localT), 255),
          greenTint: clampTintByte(lerpNum(cur.greenTint, next.greenTint, localT), 255),
          blueTint: clampTintByte(lerpNum(cur.blueTint, next.blueTint, localT), 255),
          alphaTint: clampTintByte(lerpNum(cur.alphaTint, next.alphaTint, localT), 255),
          redOffset: clampOffsetByte(lerpNum(cur.redOffset || 0, next.redOffset || 0, localT), 0),
          greenOffset: clampOffsetByte(lerpNum(cur.greenOffset || 0, next.greenOffset || 0, localT), 0),
          blueOffset: clampOffsetByte(lerpNum(cur.blueOffset || 0, next.blueOffset || 0, localT), 0),
          visible: true,
        };
      }

      const def = layerDefs[String(layer.layerId)] || null;
      const sheetId = def ? def.spritesheetId : '0';
      out.push({
        layerId: layer.layerId,
        layerName: def ? def.name : '',
        spritesheetId: sheetId,
        spritesheetPath: sheets[sheetId] || '',
        frame: sampled,
      });
    }
    return out;
  }

  /**
   * 离屏烘焙 .anm2 颜色乘法 + 偏移（RedTint/GreenTint/BlueTint 与 RedOffset/GreenOffset/BlueOffset）：
   * 精确还原原版红心/魂心脉动红/蓝高光与拾取闪白。
   */
  function bakeColorTransformedTile(sourceSheet, cf, createCanvasFn) {
    if (!sourceSheet || !cf || cf.width <= 0 || cf.height <= 0) return null;
    let off = null;
    if (typeof createCanvasFn === 'function') {
      off = createCanvasFn(cf.width, cf.height);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      off = document.createElement('canvas');
      off.width = cf.width;
      off.height = cf.height;
    }
    if (!off || typeof off.getContext !== 'function') return null;
    const octx = off.getContext('2d');
    if (!octx || typeof octx.drawImage !== 'function' || typeof octx.getImageData !== 'function') return null;

    try {
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, cf.width, cf.height);
      octx.drawImage(sourceSheet, cf.xCrop, cf.yCrop, cf.width, cf.height, 0, 0, cf.width, cf.height);
      const imgData = octx.getImageData(0, 0, cf.width, cf.height);
      const data = imgData && imgData.data;
      if (!data) return null;

      const rMul = (Number.isFinite(cf.redTint) ? cf.redTint : 255) / 255;
      const gMul = (Number.isFinite(cf.greenTint) ? cf.greenTint : 255) / 255;
      const bMul = (Number.isFinite(cf.blueTint) ? cf.blueTint : 255) / 255;
      const rOff = Number.isFinite(cf.redOffset) ? cf.redOffset : 0;
      const gOff = Number.isFinite(cf.greenOffset) ? cf.greenOffset : 0;
      const bOff = Number.isFinite(cf.blueOffset) ? cf.blueOffset : 0;

      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        data[i] = Math.max(0, Math.min(255, Math.round(data[i] * rMul + rOff)));
        data[i + 1] = Math.max(0, Math.min(255, Math.round(data[i + 1] * gMul + gOff)));
        data[i + 2] = Math.max(0, Math.min(255, Math.round(data[i + 2] * bMul + bOff)));
      }
      octx.putImageData(imgData, 0, 0);
      return off;
    } catch (_err) {
      return null;
    }
  }

  function findAllLayerFrames(anm2Data, animName, tickFloat = 0) {
    if (!anm2Data || !anm2Data.animations) return [];
    const anim =
      anm2Data.animations[animName] ||
      (anm2Data.defaultAnimation ? anm2Data.animations[anm2Data.defaultAnimation] : null) ||
      (Array.isArray(anm2Data.animationNames) && anm2Data.animationNames.length > 0
        ? anm2Data.animations[anm2Data.animationNames[0]]
        : null);
    if (!anim || !anim.layers || anim.layers.length === 0) return [];

    const layerDefs = anm2Data.layerDefs || {};
    const sheets = anm2Data.spritesheets || {};
    const out = [];

    for (let li = 0; li < anim.layers.length; li += 1) {
      const layer = anim.layers[li];
      if (!layer || !layer.visible || !layer.frames || layer.frames.length === 0) continue;
      const total = Math.max(1, layer.totalTicks > 0 ? layer.totalTicks : anim.durationTicks);
      const tick = anim.loop
        ? ((tickFloat % total) + total) % total
        : Math.max(0, Math.min(total - 0.0001, tickFloat));
      let frame = layer.frames[layer.frames.length - 1];
      for (let fi = 0; fi < layer.frames.length; fi += 1) {
        if (tick < layer.frames[fi].endTick) {
          frame = layer.frames[fi];
          break;
        }
      }
      if (!frame || !frame.visible || frame.width <= 0 || frame.height <= 0) continue;
      const def = layerDefs[String(layer.layerId)] || null;
      const sheetId = def ? def.spritesheetId : '0';
      out.push({
        layerId: layer.layerId,
        spritesheetId: sheetId,
        spritesheetPath: sheets[sheetId] || '',
        frame,
      });
    }
    return out;
  }

  /**
   * 高还原离屏饱满红宝石泪弹兜底（仅 BulletAtlas.png 不可用时触发，全生命周期按档位仅烘焙一次）：
   * 4 层结构：纯黑实心粗描边 + 深暗红下缘阴影 + 鲜亮樱桃红主体 + 左上醒目纯白圆弧高光点。
   */
  function bakeGlossyTearSprite(radius, color, dpr) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }

    const outlineWidth = Math.max(2.6, radius * 0.24);
    const pad = Math.ceil(outlineWidth + 2);
    const logicalSize = Math.ceil((radius + pad) * 2);
    const pixelSize = Math.max(4, Math.round(logicalSize * dpr));

    const offscreen = document.createElement('canvas');
    offscreen.width = pixelSize;
    offscreen.height = pixelSize;
    const octx = offscreen.getContext('2d');
    if (!octx) return null;

    octx.setTransform(pixelSize / logicalSize, 0, 0, pixelSize / logicalSize, 0, 0);
    const cx = logicalSize / 2;
    const cy = logicalSize / 2;

    const baseColor = typeof color === 'string' && color.length > 0 ? color : '#e31b34';
    const isCustomHex = Boolean(parseHexRgb(baseColor));
    const darkShadow = isCustomHex ? mixHex(baseColor, 10, 6, 14, 0.52) : '#8c0818';
    const brightCore = isCustomHex ? mixHex(baseColor, 255, 255, 255, 0.24) : '#ff3d56';
    const deepEdge = isCustomHex ? mixHex(baseColor, 10, 6, 14, 0.34) : '#ab0d21';
    const rimEdge = isCustomHex ? mixHex(baseColor, 8, 4, 12, 0.48) : '#820716';

    // 1. 纯黑实心粗描边
    octx.fillStyle = '#080002';
    octx.beginPath();
    octx.arc(cx, cy, radius + outlineWidth * 0.85, 0, Math.PI * 2);
    octx.fill();

    // 2. 下缘阴影底
    octx.fillStyle = darkShadow;
    octx.beginPath();
    octx.arc(cx, cy, radius, 0, Math.PI * 2);
    octx.fill();

    // 3. 饱满通透液滴主体
    const grad = octx.createRadialGradient(
      cx - radius * 0.26,
      cy - radius * 0.28,
      radius * 0.1,
      cx,
      cy,
      radius * 0.96
    );
    grad.addColorStop(0, brightCore);
    grad.addColorStop(0.5, baseColor);
    grad.addColorStop(0.86, deepEdge);
    grad.addColorStop(1, rimEdge);

    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(cx, cy, radius * 0.9, 0, Math.PI * 2);
    octx.fill();

    // 4. 左上角极其醒目的纯白圆弧高光点 + 极小副反光点
    octx.fillStyle = '#ffffff';
    octx.beginPath();
    octx.ellipse(
      cx - radius * 0.34,
      cy - radius * 0.34,
      Math.max(1.8, radius * 0.3),
      Math.max(1.2, radius * 0.19),
      -0.68,
      0,
      Math.PI * 2
    );
    octx.fill();

    octx.beginPath();
    octx.arc(cx - radius * 0.06, cy - radius * 0.54, Math.max(1.0, radius * 0.11), 0, Math.PI * 2);
    octx.fill();

    return {
      canvas: offscreen,
      logicalSize,
      halfSize: logicalSize / 2,
    };
  }

  const CARD_BANNER_NEW_COLOR = '#FF0000';

  /**
   * 校验当前 BMFont 字库是否包含「新」（U+65B0）与全角「！」（U+FF01）；
   * 若全角「！」缺失则优雅回退为半角「!」，严禁出现缺字方框。
   */
  function resolveCardBannerNewBadgeText(bmfont) {
    if (!bmfont) return '新！';
    let hasXin = null;
    let hasFullBang = null;
    if (typeof bmfont.hasGlyph === 'function') {
      hasXin = bmfont.hasGlyph('新');
      hasFullBang = bmfont.hasGlyph('！');
    } else if (bmfont._usingBmFont && bmfont._parsed && bmfont._parsed.chars) {
      hasXin = bmfont._parsed.chars.has(0x65b0);
      hasFullBang = bmfont._parsed.chars.has(0xff01);
    }
    if (hasXin === false) {
      return 'NEW!';
    }
    if (hasFullBang === false) {
      return '新!';
    }
    return '新！';
  }

  /**
   * 计算桌面卡牌翻牌羊皮纸单行居中自适应布局：
   *   - 仅保留 [原版卡面图标 + 间距 + 罗马编号与官中名 + (新卡时: 间距 + 纯红 新！)]；
   *   - 高度紧收为单行羊皮纸，宽度随文案自适应并留足撕边安全内边距。
   */
  function computeCardBannerLayout(banner, bmfont, hasCardSprite) {
    const baseName = banner && banner.nameZh ? String(banner.nameZh) : '';
    const progressLabel =
      banner && typeof banner.progressLabel === 'string' && banner.progressLabel.trim().length > 0
        ? banner.progressLabel.trim()
        : '';
    const titleStr = progressLabel ? `${progressLabel} ${baseName}` : baseName;
    const isNew = Boolean(banner && banner.isNew);
    const badgeStr = isNew ? resolveCardBannerNewBadgeText(bmfont) : '';
    const textScale = 0.76;
    const cardW = hasCardSprite ? 24 : 0;
    const cardH = hasCardSprite ? 36 : 0;
    const gapCardText = hasCardSprite ? 10 : 0;
    const gapNew = isNew ? 8 : 0;
    const padX = 18;
    const boxH = 52;

    const measurePart = (str, seed) => {
      if (!str) return { width: 0, height: Math.round(18 * textScale) };
      if (bmfont && typeof bmfont.measureText === 'function') {
        try {
          const m = bmfont.measureText(str, { scale: textScale, jitter: 'handwritten', seed });
          if (m && Number.isFinite(m.width) && m.width > 0) {
            return {
              width: Math.ceil(m.width),
              height: Math.ceil(
                Number.isFinite(m.lineHeight) && m.lineHeight > 0 ? m.lineHeight : m.height || 18 * textScale
              ),
            };
          }
        } catch (_err) {
          /* 回退估算尺寸 */
        }
      }
      let estW = 0;
      for (const ch of Array.from(str)) {
        estW += ch.codePointAt(0) < 128 ? 8 : 13;
      }
      return {
        width: Math.max(12, Math.ceil(estW)),
        height: Math.max(12, Math.round(18 * textScale)),
      };
    };

    const titleMetrics = measurePart(titleStr, `card-bn-t:${banner ? banner.cardId : 0}`);
    const badgeMetrics = isNew
      ? measurePart(badgeStr, `card-bn-new:${banner ? banner.cardId : 0}`)
      : { width: 0, height: 0 };

    const contentW = cardW + gapCardText + titleMetrics.width + gapNew + badgeMetrics.width;
    const maxBoxW = progressLabel ? 420 : 340;
    const boxW = Math.max(116, Math.min(maxBoxW, Math.ceil(contentW + padX * 2)));

    return {
      boxW,
      boxH,
      padX,
      cardW,
      cardH,
      gapCardText,
      gapNew,
      textScale,
      titleStr,
      titleW: titleMetrics.width,
      titleH: titleMetrics.height,
      isNew,
      badgeStr,
      badgeW: badgeMetrics.width,
      badgeH: badgeMetrics.height,
      badgeColor: CARD_BANNER_NEW_COLOR,
      contentW,
    };
  }

  /**
   * 计算桌面药丸实体实际绘制像素尺寸（与糖梅宝宝 / 硬币 / 卡牌同像素密度：32×32 原图直接 ×2 = 64×64，大药丸再 ×1.35 = 86×86）。
   */
  function computePillRenderMetrics(pillSlot) {
    const p = pillSlot && typeof pillSlot === 'object' ? pillSlot : {};
    const baseScale = Number.isFinite(p.scale) && p.scale > 0 ? p.scale : 2;
    const visualScale =
      Number.isFinite(p.visualScale) && p.visualScale > 0 ? p.visualScale : p.isHorse ? 1.35 : 1.0;
    const effectiveScale = baseScale * visualScale;
    const crop = p.pickupCrop && p.pickupCrop.w > 0 && p.pickupCrop.h > 0 ? p.pickupCrop : { w: 32, h: 32 };
    const drawW = Math.round(crop.w * effectiveScale);
    const drawH = Math.round(crop.h * effectiveScale);
    const scaleRatio = effectiveScale / 2;
    return {
      effectiveScale,
      drawW,
      drawH,
      centerOffsetY: 10,
      shadowOffsetY: 8,
      shadowRx: 16 * scaleRatio,
      shadowRy: 5.6 * scaleRatio,
      goldHaloRx: 15 * scaleRatio,
      goldHaloRy: 11 * scaleRatio,
      hoverRadius: Math.round(22 * scaleRatio),
    };
  }

  /**
   * 计算桌面特殊掉落物（红心 / 魂心 / 地下室钥匙原版 .anm2 地面拾取物）像素绘制尺寸：
   *   - 按原版 32×32 帧以 2× 整数倍率（64×64 px）锐利渲染（钥匙 body 16×32 → 32×64 px，同像素密度）；
   *   - 命中热区与阴影同步对齐至 (x, y - 12)，半径 30px。
   */
  function computeSpecialDropRenderMetrics(dropSlot) {
    const d = dropSlot && typeof dropSlot === 'object' ? dropSlot : {};
    const scale = Number.isFinite(d.scale) && d.scale > 0 ? d.scale : 2;
    const defaultW = d.kind === 'key' ? 16 : 32;
    const defaultH = 32;
    const crop = d.crop && d.crop.w > 0 && d.crop.h > 0 ? d.crop : { x: 0, y: 0, w: defaultW, h: defaultH };
    const drawW = Math.round(crop.w * scale);
    const drawH = Math.round(crop.h * scale);
    const scaleRatio = scale / 2;
    return {
      scale,
      drawW,
      drawH,
      frameW: Math.round(32 * scale),
      frameH: Math.round(32 * scale),
      centerOffsetY: Math.round(12 * scaleRatio),
      shadowOffsetY: Math.round(4 * scaleRatio),
      shadowRx: 14 * scaleRatio,
      shadowRy: 5 * scaleRatio,
      hoverRadius: Math.round(30 * scaleRatio),
    };
  }

  /**
   * 计算「+ / - [道具图标] [道具官中]」桌面羊皮纸横幅布局（复用「幸运+1」同款紧凑羊皮纸标签样式）。
   */
  function computeItemUnlockBannerLayout(hint, bmfont) {
    const iconMeta = hint && hint.itemIcon && typeof hint.itemIcon === 'object' ? hint.itemIcon : null;
    const rawText = hint && typeof hint.text === 'string' ? hint.text.trim() : '';
    const prefixStr =
      iconMeta && typeof iconMeta.prefix === 'string' && iconMeta.prefix
        ? iconMeta.prefix
        : rawText.startsWith('-')
          ? '-'
          : '+';
    const nameStr =
      (iconMeta && typeof iconMeta.nameZh === 'string' && iconMeta.nameZh.trim()) ||
      rawText.replace(/^[+-]\s*/, '').trim();
    const textScale = 0.78;
    const iconSize = 22;
    const gapPrefixIcon = 5;
    const gapIconName = 6;
    const padX = 12;
    const boxH = 34;

    const measurePart = (str, seed) => {
      if (!str) return { width: 0, height: Math.round(18 * textScale) };
      if (bmfont && typeof bmfont.measureText === 'function') {
        try {
          const m = bmfont.measureText(str, { scale: textScale, jitter: 'handwritten', seed });
          if (m && Number.isFinite(m.width) && m.width > 0) {
            return {
              width: Math.ceil(m.width),
              height: Math.ceil(
                Number.isFinite(m.lineHeight) && m.lineHeight > 0 ? m.lineHeight : m.height || 18 * textScale
              ),
            };
          }
        } catch (_err) {
          /* 回退估算尺寸 */
        }
      }
      let estW = 0;
      for (const ch of Array.from(str)) {
        estW += ch.codePointAt(0) < 128 ? 8 : 13;
      }
      return {
        width: Math.max(8, Math.ceil(estW)),
        height: Math.max(12, Math.round(18 * textScale)),
      };
    };

    const itemId = iconMeta && Number.isSafeInteger(Number(iconMeta.id)) ? Number(iconMeta.id) : 0;
    const prefixMetrics = measurePart(prefixStr, `item-bn-p:${itemId}`);
    const nameMetrics = measurePart(nameStr, `item-bn-n:${itemId}`);
    const contentW = prefixMetrics.width + gapPrefixIcon + iconSize + gapIconName + nameMetrics.width;
    const boxW = Math.max(88, Math.min(420, Math.ceil(contentW + padX * 2)));

    return {
      boxW,
      boxH,
      padX,
      iconSize,
      gapPrefixIcon,
      gapIconName,
      textScale,
      prefixStr,
      prefixW: prefixMetrics.width,
      prefixH: prefixMetrics.height,
      nameStr,
      nameW: nameMetrics.width,
      nameH: nameMetrics.height,
      contentW,
    };
  }

  /**
   * 计算桌面纯文字羊皮纸短提示（整点/久坐/幸运/「正位图鉴集齐！逆位塔罗已解锁」等）动态自适应宽高与换行布局：
   *   - 按实际 IsaacBMFont 字形包围盒（含 handwritten 错落余量）+ 充足左右上下内边距动态撑开；
   *   - 超出屏幕安全宽度时优先在中文标点处优雅换行并同步加高，严禁文字溢出羊皮纸背景框。
   */
  function computeReminderHintTextLayout(rawText, bmfont, options = null) {
    const text = rawText === null || rawText === undefined ? '' : String(rawText).trim();
    const opts = options && typeof options === 'object' ? options : {};
    const textScale =
      Number.isFinite(opts.textScale) && opts.textScale > 0 ? opts.textScale : 0.78;
    const padX = Number.isFinite(opts.padX) && opts.padX >= 0 ? Math.round(opts.padX) : 14;
    const padY = Number.isFinite(opts.padY) && opts.padY >= 0 ? Math.round(opts.padY) : 6;
    const lineGap = Number.isFinite(opts.lineGap) && opts.lineGap >= 0 ? Math.round(opts.lineGap) : 3;
    const minBoxW = Number.isFinite(opts.minBoxW) && opts.minBoxW > 0 ? Math.round(opts.minBoxW) : 64;
    const minBoxH = Number.isFinite(opts.minBoxH) && opts.minBoxH > 0 ? Math.round(opts.minBoxH) : 28;

    const viewport = opts.viewport && typeof opts.viewport === 'object' ? opts.viewport : null;
    const workArea = opts.workArea && typeof opts.workArea === 'object' ? opts.workArea : null;
    const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
    const aw = workArea && Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : vw;
    const safeScreenMaxW = Math.max(120, Math.floor(Math.min(vw, aw) - 16));
    const requestedMaxW =
      Number.isFinite(opts.maxBoxW) && opts.maxBoxW > 0
        ? Math.floor(opts.maxBoxW)
        : Math.min(460, safeScreenMaxW);
    const maxBoxW = Math.max(minBoxW, Math.min(safeScreenMaxW, requestedMaxW));
    const maxContentW = Math.max(40, maxBoxW - padX * 2);

    const measureLine = (str, seed) => {
      if (!str) {
        return { width: 0, height: Math.max(14, Math.ceil(18 * textScale)) };
      }
      if (bmfont && typeof bmfont.measureText === 'function') {
        try {
          const m = bmfont.measureText(str, { scale: textScale, jitter: 'handwritten', seed });
          if (m && Number.isFinite(m.width) && m.width > 0) {
            const spanW =
              Number.isFinite(m.minX) && Number.isFinite(m.maxX) ? m.maxX - m.minX : m.width;
            const spanH =
              Number.isFinite(m.minY) && Number.isFinite(m.maxY) ? m.maxY - m.minY : m.height || 0;
            const lh = Number.isFinite(m.lineHeight) && m.lineHeight > 0 ? m.lineHeight : 0;
            return {
              width: Math.ceil(Math.max(m.width, spanW)),
              height: Math.max(14, Math.ceil(Math.max(lh, m.height || 0, spanH, 18 * textScale))),
            };
          }
        } catch (_err) {
          /* 回退估算尺寸 */
        }
      }
      const scaleRatio = textScale / 0.78;
      let estW = 0;
      for (const ch of Array.from(str)) {
        estW += ch.codePointAt(0) < 128 ? 8.5 * scaleRatio : 14 * scaleRatio;
      }
      return {
        width: Math.max(12, Math.ceil(estW + 4)),
        height: Math.max(14, Math.ceil(20 * textScale)),
      };
    };

    const wrapParagraph = (para) => {
      if (!para) return [];
      const whole = measureLine(para, `reminder:${text}`);
      if (whole.width <= maxContentW) return [para];

      // 优先在标点/空格处做平衡双行拆分，避免中文句子被硬断成孤字
      const chars = Array.from(para);
      const breakRe = /[！。？；：，、!?;, ]/;
      let bestBreak = -1;
      let bestScore = Infinity;
      const half = chars.length / 2;
      for (let i = 1; i < chars.length - 1; i += 1) {
        if (!breakRe.test(chars[i])) continue;
        const leftStr = chars.slice(0, i + 1).join('').trim();
        const rightStr = chars.slice(i + 1).join('').trim();
        if (!leftStr || !rightStr) continue;
        const lw = measureLine(leftStr, `reminder:${text}:0`).width;
        const rw = measureLine(rightStr, `reminder:${text}:1`).width;
        if (lw <= maxContentW && rw <= maxContentW) {
          const score = Math.abs(i + 1 - half);
          if (score < bestScore) {
            bestScore = score;
            bestBreak = i + 1;
          }
        }
      }
      if (bestBreak > 0) {
        return [
          chars.slice(0, bestBreak).join('').trim(),
          chars.slice(bestBreak).join('').trim(),
        ].filter(Boolean);
      }

      // 兜底按字符贪心换行，确保每行宽度不越界
      const out = [];
      let cur = '';
      for (let i = 0; i < chars.length; i += 1) {
        const next = cur + chars[i];
        if (cur && measureLine(next, `reminder:${text}:${out.length}`).width > maxContentW) {
          out.push(cur);
          cur = chars[i];
        } else {
          cur = next;
        }
      }
      if (cur) out.push(cur);
      return out;
    };

    const rawLines = text ? text.split(/\r?\n/) : [''];
    const wrappedLines = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const parts = wrapParagraph(rawLines[i].trim());
      for (let j = 0; j < parts.length; j += 1) {
        wrappedLines.push(parts[j]);
      }
    }
    const finalLines = wrappedLines.length > 0 ? wrappedLines : [text];

    const lineMetrics = finalLines.map((lineStr, idx) => {
      const seed = finalLines.length === 1 ? `reminder:${text}` : `reminder:${text}:${idx}`;
      const m = measureLine(lineStr, seed);
      return { text: lineStr, seed, width: m.width, height: m.height };
    });

    const maxLineW = lineMetrics.reduce((acc, item) => Math.max(acc, item.width), 0);
    const totalTextH =
      lineMetrics.reduce((acc, item) => acc + item.height, 0) +
      Math.max(0, lineMetrics.length - 1) * lineGap;
    const boxW = Math.max(minBoxW, Math.ceil(maxLineW + padX * 2));
    const boxH = Math.max(minBoxH, Math.ceil(totalTextH + padY * 2));

    return {
      text,
      lines: finalLines,
      lineMetrics,
      textScale,
      padX,
      padY,
      lineGap,
      maxLineW,
      totalTextH,
      maxBoxW,
      boxW,
      boxH,
    };
  }

  /**
   * 计算桌面药丸吞服羊皮纸单行居中自适应布局（复用卡牌横幅紧凑单行风格）：
   *   - [药丸 HUD 图标] + 间距 + [官中药丸效果名 (+ 连发进度如 (1/4))] + (首次点亮外形或效果时: 间距 + 纯红 #FF0000 新！)
   */
  function computePillBannerLayout(banner, bmfont, hasPillSprite) {
    const baseName = banner && banner.nameZh ? String(banner.nameZh) : '';
    const progressLabel =
      banner && typeof banner.progressLabel === 'string' && banner.progressLabel.trim().length > 0
        ? banner.progressLabel.trim()
        : '';
    const titleStr = progressLabel
      ? progressLabel.startsWith('[')
        ? `${progressLabel} ${baseName}`
        : `${baseName} ${progressLabel}`
      : baseName;
    const isNew = Boolean(banner && banner.isNew);
    const badgeStr = isNew ? resolveCardBannerNewBadgeText(bmfont) : '';
    const textScale = 0.76;
    const isHorse = Boolean(banner && banner.isHorse);
    const iconSize = hasPillSprite ? (isHorse ? 34 : 28) : 0;
    const gapIconText = hasPillSprite ? 8 : 0;
    const gapNew = isNew ? 8 : 0;
    const padX = 18;
    const boxH = 52;

    const measurePart = (str, seed) => {
      if (!str) return { width: 0, height: Math.round(18 * textScale) };
      if (bmfont && typeof bmfont.measureText === 'function') {
        try {
          const m = bmfont.measureText(str, { scale: textScale, jitter: 'handwritten', seed });
          if (m && Number.isFinite(m.width) && m.width > 0) {
            return {
              width: Math.ceil(m.width),
              height: Math.ceil(
                Number.isFinite(m.lineHeight) && m.lineHeight > 0 ? m.lineHeight : m.height || 18 * textScale
              ),
            };
          }
        } catch (_err) {
          /* 回退估算尺寸 */
        }
      }
      let estW = 0;
      for (const ch of Array.from(str)) {
        estW += ch.codePointAt(0) < 128 ? 8 : 13;
      }
      return {
        width: Math.max(12, Math.ceil(estW)),
        height: Math.max(12, Math.round(18 * textScale)),
      };
    };

    const titleMetrics = measurePart(titleStr, `pill-bn-t:${banner ? banner.effectId : 0}`);
    const badgeMetrics = isNew
      ? measurePart(badgeStr, `pill-bn-new:${banner ? banner.effectId : 0}`)
      : { width: 0, height: 0 };

    const contentW = iconSize + gapIconText + titleMetrics.width + gapNew + badgeMetrics.width;
    const maxBoxW = progressLabel ? 460 : 356;
    const boxW = Math.max(116, Math.min(maxBoxW, Math.ceil(contentW + padX * 2)));

    return {
      boxW,
      boxH,
      padX,
      iconSize,
      gapIconText,
      gapNew,
      textScale,
      titleStr,
      titleW: titleMetrics.width,
      titleH: titleMetrics.height,
      isNew,
      badgeStr,
      badgeW: badgeMetrics.width,
      badgeH: badgeMetrics.height,
      badgeColor: CARD_BANNER_NEW_COLOR,
      contentW,
    };
  }

  class Renderer {
    constructor(canvas, options = {}) {
      if (!canvas || typeof canvas.getContext !== 'function') {
        throw new TypeError('Renderer requires a canvas element with getContext("2d")');
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Renderer failed to acquire 2D rendering context');
      }

      this.canvas = canvas;
      this.ctx = ctx;
      this.logicalWidth = 1;
      this.logicalHeight = 1;
      this.dpr = 1;

      this._tearCache = new Map();
      this._tearCacheDpr = 0;
      this._tintedTearCache = new Map();
      this._tintedPuddleCache = new Map();
      this._tintedBeamCache = new Map();
      this._giantbookCropCache = new WeakMap();
      this._colorTransformCache = new Map();
      this._sheetIds = new WeakMap();
      this._nextSheetId = 1;
      this._createOffscreenCanvas =
        typeof options.createOffscreenCanvas === 'function' ? options.createOffscreenCanvas : null;

      const initWidth = Number.isFinite(options.logicalWidth) ? options.logicalWidth : 1;
      const initHeight = Number.isFinite(options.logicalHeight) ? options.logicalHeight : 1;
      const initDpr = Number.isFinite(options.dpr) && options.dpr > 0 ? options.dpr : 1;
      this.resize(initWidth, initHeight, initDpr);
    }

    resize(logicalWidth, logicalHeight, dpr = 1) {
      const nextWidth = Math.max(1, Math.round(Number.isFinite(logicalWidth) ? logicalWidth : 1));
      const nextHeight = Math.max(1, Math.round(Number.isFinite(logicalHeight) ? logicalHeight : 1));
      const nextDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;

      const physicalWidth = Math.max(1, Math.round(nextWidth * nextDpr));
      const physicalHeight = Math.max(1, Math.round(nextHeight * nextDpr));

      this.logicalWidth = nextWidth;
      this.logicalHeight = nextHeight;
      this.dpr = nextDpr;

      if (this._tearCacheDpr !== nextDpr) {
        this._tearCache.clear();
        this._tearCacheDpr = nextDpr;
      }

      if (this.canvas.width !== physicalWidth) this.canvas.width = physicalWidth;
      if (this.canvas.height !== physicalHeight) this.canvas.height = physicalHeight;

      if (this.canvas.style) {
        const cssW = `${nextWidth}px`;
        const cssH = `${nextHeight}px`;
        if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW;
        if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH;
      }

      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.imageSmoothingEnabled = false;
    }

    clear() {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.imageSmoothingEnabled = false;
      this.ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }

    _getFallbackTearSprite(radius, color) {
      const qRadius = quantizeRadius(radius);
      const safeColor = typeof color === 'string' && color.length > 0 ? color : '#df1f38';
      const key = `${qRadius}|${safeColor}`;
      let cached = this._tearCache.get(key);
      if (cached !== undefined) return cached;

      cached = bakeGlossyTearSprite(qRadius, safeColor, this.dpr);
      if (cached) this._tearCache.set(key, cached);
      return cached;
    }

    _getTintedTearTile(sheet, tf, tintColor) {
      if (!sheet || !tf || typeof tintColor !== 'string' || tintColor.length === 0) return null;
      let sheetId = this._sheetIds.get(sheet);
      if (!sheetId) {
        sheetId = this._nextSheetId;
        this._nextSheetId += 1;
        this._sheetIds.set(sheet, sheetId);
      }
      const key = `${sheetId}|${tf.xCrop},${tf.yCrop},${tf.width},${tf.height}|${tintColor}`;
      if (this._tintedTearCache.has(key)) {
        return this._tintedTearCache.get(key);
      }
      if (this._tintedTearCache.size >= 128) {
        this._tintedTearCache.clear();
      }
      const baked = bakeTintedTearTile(sheet, tf, tintColor, this._createOffscreenCanvas);
      this._tintedTearCache.set(key, baked);
      return baked;
    }

    _getTintedPuddleTile(sheet, crop, tintSpec) {
      if (!sheet || !crop || !tintSpec) return null;
      let sheetId = this._sheetIds.get(sheet);
      if (!sheetId) {
        sheetId = this._nextSheetId;
        this._nextSheetId += 1;
        this._sheetIds.set(sheet, sheetId);
      }
      const key = `${sheetId}|${crop.xCrop},${crop.yCrop},${crop.width},${crop.height}|${tintSpec.kind}|${tintSpec.main}`;
      if (this._tintedPuddleCache.has(key)) {
        return this._tintedPuddleCache.get(key);
      }
      if (this._tintedPuddleCache.size >= 48) {
        this._tintedPuddleCache.clear();
      }
      const baked = bakeTintedBloodPoolTile(sheet, crop, tintSpec, this._createOffscreenCanvas);
      this._tintedPuddleCache.set(key, baked);
      return baked;
    }

    _getTintedBeamTile(sheet, sx, sy, sw, sh, theme) {
      if (!sheet || !theme || sw <= 0 || sh <= 0) return null;
      let sheetId = this._sheetIds.get(sheet);
      if (!sheetId) {
        sheetId = this._nextSheetId;
        this._nextSheetId += 1;
        this._sheetIds.set(sheet, sheetId);
      }
      const key = `${sheetId}|${sx},${sy},${sw},${sh}|${theme.id}|${theme.main}`;
      if (this._tintedBeamCache.has(key)) {
        return this._tintedBeamCache.get(key);
      }
      if (this._tintedBeamCache.size >= 160) {
        this._tintedBeamCache.clear();
      }
      const baked = bakeTintedBeamTile(sheet, sx, sy, sw, sh, theme, this._createOffscreenCanvas);
      this._tintedBeamCache.set(key, baked);
      return baked;
    }

    _getGiantbookDualLayerCrops(key, img) {
      if (!GIANTBOOK_DUAL_LAYER_KEY_SET.has(key)) return null;
      if (img && typeof img === 'object') {
        const cached = this._giantbookCropCache.get(img);
        if (cached) return cached;
        const resolved = resolveGiantbookDualLayerCrops(key, img, this._createOffscreenCanvas);
        if (resolved) {
          this._giantbookCropCache.set(img, resolved);
        }
        return resolved;
      }
      return resolveGiantbookDualLayerCrops(key, img, this._createOffscreenCanvas);
    }

    _drawSnappedCell(originX, originY, col, row, cellW, cellH, color) {
      const dpr = this.dpr;
      const x0 = Math.round((originX + col * cellW) * dpr) / dpr;
      const x1 = Math.round((originX + (col + 1) * cellW) * dpr) / dpr;
      const y0 = Math.round((originY + row * cellH) * dpr) / dpr;
      const y1 = Math.round((originY + (row + 1) * cellH) * dpr) / dpr;

      this.ctx.fillStyle = color;
      this.ctx.fillRect(x0, y0, Math.max(1 / dpr, x1 - x0), Math.max(1 / dpr, y1 - y0));
    }

    /**
     * 层 1（最底）：地面血泊/粘液渍（按实体 colorTheme 选择 red / white / purple 启动期缓存图集；缺图回退原版红或无黑边多瓣兜底）。
     */
    _drawWaterStains(stains, petScale, assets) {
      if (!Array.isArray(stains) || stains.length === 0) return;

      const scale = normalizeRenderScale(petScale);
      const ctx = this.ctx;
      const prevAlpha = ctx.globalAlpha;
      const creepAnm2 = assets && assets.creepAnm2 ? assets.creepAnm2 : null;
      const canDrawImage = Boolean(creepAnm2 && typeof ctx.drawImage === 'function');

      for (let i = 0; i < stains.length; i += 1) {
        const s = stains[i];
        if (!s || !s.active || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
        const alpha = Number.isFinite(s.alpha) ? Math.min(1, Math.max(0, s.alpha)) : 0;
        if (alpha <= 0) continue;

        const theme = typeof s.colorTheme === 'string' ? s.colorTheme : 'red';
        let stainImg = null;
        if (canDrawImage) {
          if (theme === 'white' && assets.tearVariants && assets.tearVariants.white && assets.tearVariants.white.stainImage) {
            stainImg = assets.tearVariants.white.stainImage;
          } else if (theme === 'purple' && assets.tearVariants && assets.tearVariants.purple && assets.tearVariants.purple.stainImage) {
            stainImg = assets.tearVariants.purple.stainImage;
          } else if (assets.creepImage) {
            stainImg = assets.creepImage;
          }
        }

        if (stainImg) {
          const animName = s.animName || 'BigBlood01';
          const cf = findFirstFrame(creepAnm2, animName, (s.ageMs / 1000) * 30);
          if (cf && cf.visible) {
            ctx.save();
            ctx.globalAlpha = alpha * 0.92;
            ctx.imageSmoothingEnabled = false;
            const drawW = cf.width * scale * 1.15;
            const drawH = cf.height * scale * 0.95;
            const drawX = Math.round(s.x - drawW / 2);
            const drawY = Math.round(s.y - drawH / 2);
            ctx.drawImage(stainImg, cf.xCrop, cf.yCrop, cf.width, cf.height, drawX, drawY, drawW, drawH);
            ctx.restore();
            continue;
          }
        }

        // 无图兜底：按色系渲染多瓣有机血泊/粘液
        const baseR = (Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 10) * scale * 1.85;
        const seed = Number.isFinite(s.seed) ? s.seed : 0;
        const palette = resolveFallbackThemeColors(theme);
        const mainColor =
          theme === 'red' && typeof s.color === 'string' && s.color.length > 0 ? s.color : palette.stain;

        ctx.save();
        ctx.globalAlpha = alpha * 0.88;

        ctx.fillStyle = mainColor;
        for (let k = 0; k < STAIN_LOBES.length; k += 1) {
          const lobe = STAIN_LOBES[k];
          const a = lobe.angle + seed;
          const lx = s.x + Math.cos(a) * baseR * lobe.dist;
          const ly = s.y + Math.sin(a) * baseR * lobe.dist * 0.62;
          ctx.beginPath();
          if (typeof ctx.ellipse === 'function') {
            ctx.ellipse(lx, ly, baseR * lobe.rx, baseR * lobe.ry, 0, 0, Math.PI * 2);
          } else {
            ctx.arc(lx, ly, baseR * lobe.rx, 0, Math.PI * 2);
          }
          ctx.fill();
        }

        ctx.fillStyle = palette.stainCore;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(s.x, s.y + baseR * 0.04, baseR * 0.56, baseR * 0.3, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(s.x, s.y, baseR * 0.4, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(s.x - baseR * 0.2, s.y - baseR * 0.1, baseR * 0.26, Math.PI * 1.15, Math.PI * 1.62);
        ctx.stroke();

        ctx.restore();
      }

      ctx.globalAlpha = prevAlpha;
    }

    /**
     * 绘制单个地面椭圆阴影（优先原版 shadow.png，缺图回退半透明暗色椭圆）。
     */
    _drawGroundShadow(cx, cy, rx, ry, alpha, assets) {
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (assets && assets.shadowImage && typeof ctx.drawImage === 'function') {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          assets.shadowImage,
          Math.round(cx - rx),
          Math.round(cy - ry),
          Math.max(4, Math.round(rx * 2)),
          Math.max(2, Math.round(ry * 2))
        );
      } else {
        ctx.fillStyle = '#14060c';
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(cx, cy, rx, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.restore();
    }

    /**
     * 层 2A：全部活跃泪弹的地面阴影（位于地面坐标 (x, y)，随高度 z 轻微缩放）。
     */
    _drawBulletShadows(bullets, assets) {
      if (!Array.isArray(bullets) || bullets.length === 0) return;

      for (let i = 0; i < bullets.length; i += 1) {
        const b = bullets[i];
        if (!b || !b.active || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;

        const r = Number.isFinite(b.radius) && b.radius > 0 ? b.radius : 12.5;
        const visualScale = Number.isFinite(b.visualScale) && b.visualScale > 0 ? b.visualScale : 1;
        const z = Number.isFinite(b.z) && b.z > 0 ? b.z : 0;
        const heightScale = Math.max(0.55, 1 - z / 110);
        const rx = Math.max(2.5, r * visualScale * 0.85 * heightScale);
        const ry = Math.max(1.2, r * visualScale * 0.38 * heightScale);
        this._drawGroundShadow(b.x, b.y + 1, rx, ry, 0.25, assets);
      }
    }

    /**
     * 层 2B：糖梅宝宝本体地面椭圆投影（留在锚点地面，大坐高跳/起飞离地时略微缩小并淡出）。
     */
    _drawPetShadow(pet, assets) {
      if (!pet || !Number.isFinite(pet.x) || !Number.isFinite(pet.y)) return;
      const scale = normalizeRenderScale(pet.scale);
      const gx = Number.isFinite(pet.groundX) ? pet.groundX : pet.x;
      const gy = Number.isFinite(pet.groundY) ? pet.groundY : pet.y + 18 * scale;

      // 女祭司天降砸地预警阴影（本体隐身在屏幕顶外时仍在落点地面由小变大并脉冲提示）
      if (pet.tempGroundShadowWarning) {
        const pulseScale =
          Number.isFinite(pet.tempGroundShadowPulseScale) && pet.tempGroundShadowPulseScale > 0
            ? pet.tempGroundShadowPulseScale
            : 0.82 + 0.22 * Math.sin(Date.now() * 0.018);
        const outerRx = 26 * scale * pulseScale;
        const outerRy = 10.5 * scale * pulseScale;
        this._drawGroundShadow(gx, gy, outerRx, outerRy, 0.44, assets);
        // 内核深暗圆形预警斑（强化妈腿正下方落点锁敌压迫感）
        this._drawGroundShadow(gx, gy, outerRx * 0.62, outerRy * 0.62, 0.52, assets);
        if (pet.visible === false) return;
      }

      if (pet.visible === false) return;
      const extraLift = Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;

      let jumpLift = extraLift / Math.max(1, scale);
      if (pet.anm2Frame) {
        const f = pet.anm2Frame;
        const spriteCenterRelY = Number.isFinite(f.centerRelY)
          ? f.centerRelY
          : f.yPosition - f.yPivot + f.height / 2;
        jumpLift += Math.max(0, -28 - spriteCenterRelY);
      }

      const shadowScale = Math.max(0.42, Math.min(1.12, 1 - jumpLift / 115));
      const shadowAlpha =
        extraLift <= 240
          ? Math.max(0.14, 0.28 * Math.max(0.45, 1 - extraLift / 380))
          : Math.max(0, 0.28 * Math.max(0, 1 - extraLift / 420));
      if (shadowAlpha <= 0.01) return;

      const rx = 20 * scale * shadowScale;
      const ry = 8 * scale * shadowScale;
      this._drawGroundShadow(gx, gy, rx, ry, shadowAlpha, assets);
    }

    /**
     * 层 2C：重砸触地冲击波纹（专供 II - 女祭司正/逆位触地瞬间爆发：小/中/大三档同心椭圆扩散波纹，纯穿透）。
     */
    _drawCardShockwaves(shockwaves, petScale) {
      if (!Array.isArray(shockwaves) || shockwaves.length === 0) return;
      const ctx = this.ctx;
      const s = normalizeRenderScale(petScale) / 2;

      for (let i = 0; i < shockwaves.length; i += 1) {
        const sw = shockwaves[i];
        if (!sw || !Number.isFinite(sw.x) || !Number.isFinite(sw.y)) continue;
        const dur = Number.isFinite(sw.durationMs) && sw.durationMs > 0 ? sw.durationMs : 400;
        const t = Math.min(1, Math.max(0, (sw.ageMs || 0) / dur));
        if (t >= 1) continue;

        const eased = 1 - (1 - t) * (1 - t);
        const sizeKey = sw.size === 'large' ? 'large' : sw.size === 'small' ? 'small' : 'medium';
        const baseMaxRx =
          Number.isFinite(sw.maxRadius) && sw.maxRadius > 10
            ? sw.maxRadius
            : sizeKey === 'large'
              ? 142
              : sizeKey === 'medium'
                ? 96
                : 64;
        const maxRx = baseMaxRx * s;
        const rx = Math.max(10, maxRx * (0.22 + 0.78 * eased));
        const ry = rx * 0.42;
        const alpha = Math.max(0, (1 - t) * (sizeKey === 'large' ? 0.92 : 0.8));

        ctx.save();
        if (typeof sw.fillColor === 'string' && sw.fillColor) {
          ctx.globalAlpha = alpha * 0.65;
          ctx.fillStyle = sw.fillColor;
          ctx.beginPath();
          if (typeof ctx.ellipse === 'function') {
            ctx.ellipse(Math.round(sw.x), Math.round(sw.y), rx, ry, 0, 0, Math.PI * 2);
          } else {
            ctx.arc(Math.round(sw.x), Math.round(sw.y), rx, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        // 外圈尘土扩散波纹
        ctx.globalAlpha = alpha * 0.55;
        ctx.strokeStyle = '#e7d7c1';
        ctx.lineWidth = sizeKey === 'large' ? 4 : sizeKey === 'medium' ? 3 : 2.5;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(Math.round(sw.x), Math.round(sw.y), rx, ry, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(Math.round(sw.x), Math.round(sw.y), rx, 0, Math.PI * 2);
        }
        ctx.stroke();

        // 主冲击核心环
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = sw.color || '#dc2626';
        ctx.lineWidth = sizeKey === 'large' ? 3.5 : 2.5;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(Math.round(sw.x), Math.round(sw.y), rx * 0.78, ry * 0.78, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(Math.round(sw.x), Math.round(sw.y), rx * 0.78, 0, Math.PI * 2);
        }
        ctx.stroke();

        // 大号重砸前段补一层白色瞬闪中心环
        if (sizeKey === 'large' && t < 0.45) {
          ctx.globalAlpha = (1 - t / 0.45) * 0.85;
          ctx.strokeStyle = '#fef2f2';
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (typeof ctx.ellipse === 'function') {
            ctx.ellipse(Math.round(sw.x), Math.round(sw.y), rx * 0.52, ry * 0.52, 0, 0, Math.PI * 2);
          } else {
            ctx.arc(Math.round(sw.x), Math.round(sw.y), rx * 0.52, 0, Math.PI * 2);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    /**
     * 层 3A：泪弹本体（(x, y - z)；支持 b.tintColor 离屏缓存着色与 b.visualScale 缩放；缺图自动回退高光圆球兜底）。
     */
    _drawBullets(bullets, petScale, assets) {
      if (!Array.isArray(bullets) || bullets.length === 0) return;

      const ctx = this.ctx;
      const dpr = this.dpr;
      const scale = normalizeRenderScale(petScale);
      const canDraw = typeof ctx.drawImage === 'function';
      const hasRedAtlas = Boolean(canDraw && assets && assets.bulletAtlasImage && assets.projectileAnm2);
      const hasHushAnm2 = Boolean(canDraw && assets && assets.hushProjectileAnm2);

      for (let i = 0; i < bullets.length; i += 1) {
        const b = bullets[i];
        if (!b || !b.active || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;

        const r = Number.isFinite(b.radius) && b.radius > 0 ? b.radius : 12.5;
        const visualScale = Number.isFinite(b.visualScale) && b.visualScale > 0 ? b.visualScale : 1;
        const z = Number.isFinite(b.z) && b.z > 0 ? b.z : 0;
        const drawCenterY = b.y - z;
        const theme = typeof b.colorTheme === 'string' ? b.colorTheme : 'red';
        const tintColor =
          typeof b.tintColor === 'string' && b.tintColor.trim().length > 0 ? b.tintColor.trim() : null;
        const tearName = b.tearAnim || (r <= 9.5 ? 'RegularTear3' : r >= 15 ? 'RegularTear9' : 'RegularTear7');

        let chosenSheet = null;
        let chosenAnm2 = null;

        if (
          theme === 'white' &&
          hasHushAnm2 &&
          assets.tearVariants &&
          assets.tearVariants.white &&
          assets.tearVariants.white.tearImage
        ) {
          chosenSheet = assets.tearVariants.white.tearImage;
          chosenAnm2 = assets.hushProjectileAnm2;
        } else if (
          theme === 'purple' &&
          hasHushAnm2 &&
          assets.tearVariants &&
          assets.tearVariants.purple &&
          assets.tearVariants.purple.tearImage
        ) {
          chosenSheet = assets.tearVariants.purple.tearImage;
          chosenAnm2 = assets.hushProjectileAnm2;
        } else if (hasRedAtlas) {
          chosenSheet = assets.bulletAtlasImage;
          chosenAnm2 = assets.projectileAnm2;
        }

        if (chosenSheet && chosenAnm2) {
          const tf = findFirstFrame(chosenAnm2, tearName, 0);
          if (tf && tf.visible) {
            ctx.imageSmoothingEnabled = false;
            const effScale = scale * visualScale;
            const drawW = tf.width * effScale;
            const drawH = tf.height * effScale;
            const drawX = Math.round((b.x + (tf.xPosition - tf.xPivot) * effScale) * dpr) / dpr;
            const drawY = Math.round((drawCenterY + (tf.yPosition - tf.yPivot) * effScale) * dpr) / dpr;

            if (tintColor) {
              const tintedTile = this._getTintedTearTile(chosenSheet, tf, tintColor);
              if (tintedTile) {
                ctx.drawImage(tintedTile, 0, 0, tf.width, tf.height, drawX, drawY, drawW, drawH);
                continue;
              }
            } else {
              ctx.drawImage(chosenSheet, tf.xCrop, tf.yCrop, tf.width, tf.height, drawX, drawY, drawW, drawH);
              continue;
            }
          }
        }

        // 高还原离屏泪弹兜底（支持独立 tintColor 与 visualScale 缩放）
        const drawR = Math.max(3.2, r * visualScale);
        const palette = resolveFallbackThemeColors(theme);
        const bodyColor =
          tintColor ||
          (theme === 'red' && typeof b.color === 'string' && b.color.length > 0 ? b.color : palette.tear);
        const sprite = tintColor || theme === 'red' ? this._getFallbackTearSprite(drawR, bodyColor) : null;
        if (sprite && canDraw) {
          const drawX = Math.round((b.x - sprite.halfSize) * dpr) / dpr;
          const drawY = Math.round((drawCenterY - sprite.halfSize) * dpr) / dpr;
          ctx.drawImage(sprite.canvas, drawX, drawY, sprite.logicalSize, sprite.logicalSize);
        } else {
          ctx.fillStyle = palette.outline;
          ctx.beginPath();
          ctx.arc(b.x, drawCenterY, drawR + 2.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = bodyColor;
          ctx.beginPath();
          ctx.arc(b.x, drawCenterY, drawR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(b.x - drawR * 0.34, drawCenterY - drawR * 0.34, Math.max(1.4, drawR * 0.25), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    /**
     * 层 3B：落地 / 撞边水花（按实体 colorTheme 匹配 red / white / purple 图集，严格按 xPosition - xPivot 居中）。
     */
    _drawSplashes(splashes, petScale, assets) {
      if (!Array.isArray(splashes) || splashes.length === 0) return;

      const ctx = this.ctx;
      const scale = normalizeRenderScale(petScale);
      const prevAlpha = ctx.globalAlpha;
      const canDraw = typeof ctx.drawImage === 'function';
      const hasRedPoof = Boolean(canDraw && assets && assets.poofImage && assets.poofAnm2);
      const hasHushPoofAnm2 = Boolean(canDraw && assets && assets.hushPoofAnm2);

      for (let i = 0; i < splashes.length; i += 1) {
        const sp = splashes[i];
        if (!sp || !sp.active || !Number.isFinite(sp.x) || !Number.isFinite(sp.y)) continue;

        const p = Number.isFinite(sp.progress) ? Math.min(1, Math.max(0, sp.progress)) : 0;
        const alpha = Math.max(0, 1 - p);
        if (alpha <= 0) continue;

        const theme = typeof sp.colorTheme === 'string' ? sp.colorTheme : 'red';
        const requestedAnim = sp.poofAnim || 'Poof_Small';
        let chosenSheet = null;
        let chosenAnm2 = null;
        let sizeFactor = 1;

        if (
          theme === 'white' &&
          hasHushPoofAnm2 &&
          assets.tearVariants &&
          assets.tearVariants.white &&
          assets.tearVariants.white.poofImage
        ) {
          chosenSheet = assets.tearVariants.white.poofImage;
          chosenAnm2 = assets.hushPoofAnm2;
          sizeFactor = requestedAnim === 'Poof_Tiny' ? 0.65 : requestedAnim === 'Poof_Small' ? 0.85 : 1;
        } else if (
          theme === 'purple' &&
          hasHushPoofAnm2 &&
          assets.tearVariants &&
          assets.tearVariants.purple &&
          assets.tearVariants.purple.poofImage
        ) {
          chosenSheet = assets.tearVariants.purple.poofImage;
          chosenAnm2 = assets.hushPoofAnm2;
          sizeFactor = requestedAnim === 'Poof_Tiny' ? 0.65 : requestedAnim === 'Poof_Small' ? 0.85 : 1;
        } else if (hasRedPoof) {
          chosenSheet = assets.poofImage;
          chosenAnm2 = assets.poofAnm2;
        }

        if (chosenSheet && chosenAnm2 && chosenAnm2.animations) {
          const anim = chosenAnm2.animations[requestedAnim] || chosenAnm2.animations.Poof;
          if (anim) {
            const pf = findFirstFrame(chosenAnm2, anim.name, p * anim.durationTicks);
            if (pf && pf.visible) {
              const effScale = scale * sizeFactor;
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.globalAlpha = Math.min(1, alpha * 1.2);
              const drawW = pf.width * effScale;
              const drawH = pf.height * effScale;
              const drawX = Math.round(sp.x + (pf.xPosition - pf.xPivot) * effScale);
              const drawY = Math.round(sp.y + (pf.yPosition - pf.yPivot) * effScale);
              ctx.drawImage(chosenSheet, pf.xCrop, pf.yCrop, pf.width, pf.height, drawX, drawY, drawW, drawH);
              ctx.restore();
              continue;
            }
          }
        }

        // 缺图兜底：按色系绘制飞溅液滴 + 扩散圈
        const r = Number.isFinite(sp.radius) && sp.radius > 0 ? sp.radius : 10;
        const seed = Number.isFinite(sp.seed) ? sp.seed : 0;
        const palette = resolveFallbackThemeColors(theme);
        const color =
          theme === 'red' && typeof sp.color === 'string' && sp.color.length > 0 ? sp.color : palette.tear;

        ctx.save();
        ctx.globalAlpha = alpha * 0.9;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.4, 2.4 * (1 - p));
        ctx.beginPath();
        const ringRx = r * (0.6 + p * 1.35);
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(sp.x, sp.y, ringRx, ringRx * 0.5, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(sp.x, sp.y, ringRx, 0, Math.PI * 2);
        }
        ctx.stroke();

        const arcLift = Math.sin(p * Math.PI) * (r * 0.9);
        for (let k = 0; k < 4; k += 1) {
          const angle = seed + (k * Math.PI * 2) / 4 + 0.3 * (k % 2);
          const dist = r * (0.45 + p * (1.25 + (k % 2) * 0.4));
          const dx = sp.x + Math.cos(angle) * dist;
          const dy = sp.y + Math.sin(angle) * dist * 0.58 - arcLift;
          const dropR = Math.max(1.6, r * (0.24 - p * 0.12));

          ctx.fillStyle = palette.outline;
          ctx.beginPath();
          ctx.arc(dx, dy, dropR + 1.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(dx, dy, dropR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.globalAlpha = prevAlpha;
    }

    /**
     * 层 3C：像素风烟雾粒子（供 20 连击击破彩蛋使用，无抗锯齿像素方块扩散消散）。
     */
    _drawSmokes(smokes, petScale) {
      if (!Array.isArray(smokes) || smokes.length === 0) return;

      const ctx = this.ctx;
      const scale = normalizeRenderScale(petScale);
      const prevAlpha = ctx.globalAlpha;

      for (let i = 0; i < smokes.length; i += 1) {
        const sm = smokes[i];
        if (!sm || !sm.active || !Number.isFinite(sm.x) || !Number.isFinite(sm.y)) continue;
        const alpha = Number.isFinite(sm.alpha) ? Math.min(1, Math.max(0, sm.alpha)) : 0;
        if (alpha <= 0) continue;

        const side = Math.max(4, Math.round((sm.size || 10) * (0.65 + (1 - alpha) * 0.6) * (scale / 2)));
        const drawX = Math.round(sm.x - side / 2);
        const drawY = Math.round(sm.y - side / 2);

        ctx.save();
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = '#334155';
        ctx.fillRect(drawX - 1, drawY - 1, side + 2, side + 2);
        ctx.fillStyle = typeof sm.color === 'string' && sm.color.length > 0 ? sm.color : '#e2e8f0';
        ctx.fillRect(drawX, drawY, side, side);
        ctx.restore();
      }

      ctx.globalAlpha = prevAlpha;
    }

    /**
     * 层 4A-0：桌面可拾取实体硬币（铜币 +1¢ / 镍币 +5¢ / 银币 +10¢，原版 .anm2 优先，缺图像素兜底）。
     */
    _drawCoins(coins, assets) {
      if (!Array.isArray(coins) || coins.length === 0) return;

      const ctx = this.ctx;
      const canDraw = typeof ctx.drawImage === 'function';
      const coinImages = assets && assets.coinImages ? assets.coinImages : null;
      const coinAnm2 = assets && assets.coinAnm2 ? assets.coinAnm2 : null;

      for (let i = 0; i < coins.length; i += 1) {
        const c = coins[i];
        if (!c || !c.active || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
        if (c.blinkHidden || c.alpha <= 0.01) continue;

        const kind =
          c.kind === 'dime' || c.kind === 'nickel' || c.kind === 'golden' || c.kind === 'lucky'
            ? c.kind
            : 'penny';
        const isV102ExtendedCoin = kind === 'golden' || kind === 'lucky';
        const coinScale = Number.isFinite(c.scale) && c.scale > 0 ? c.scale : 2;
        const animName = c.phase === 'appear' ? 'Appear' : c.phase === 'collect' ? 'Collect' : 'Idle';

        const img = coinImages ? coinImages[kind] : null;
        const anm2 = coinAnm2 ? coinAnm2[kind] : null;

        // 老用户 68 项核心态缺扩展素材时：金硬币/幸运硬币静默跳过绘制，零白块
        if (isV102ExtendedCoin && (!canDraw || !img || !anm2)) {
          continue;
        }

        if (canDraw && img && anm2) {
          const cf = findFirstFrame(anm2, animName, c.animTick || 0);
          // Appear 首 7 帧 Visible=false 时保持原版隐身节奏（绝不漏绘阴影或占位椭圆）
          if (!cf || !cf.visible) {
            continue;
          }
          if (c.phase !== 'collect') {
            this._drawGroundShadow(c.x, c.y + 3, 10 * (coinScale / 2), 4.2 * (coinScale / 2), 0.28 * c.alpha, assets);
          }
          const isHovered = Boolean(c.hovered && c.phase !== 'collect');
          const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
          const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = Math.min(1, Math.max(0, c.alpha * (cf.alphaTint / 255)));
          ctx.translate(Math.round(c.x), Math.round(c.y) + hoverLiftY);
          ctx.translate(cf.xPosition * coinScale, cf.yPosition * coinScale);
          if (cf.rotation !== 0) {
            ctx.rotate((cf.rotation * Math.PI) / 180);
          }
          ctx.scale((cf.xScale / 100) * coinScale * hoverBoost, (cf.yScale / 100) * coinScale * hoverBoost);
          ctx.drawImage(img, cf.xCrop, cf.yCrop, cf.width, cf.height, -cf.xPivot, -cf.yPivot, cf.width, cf.height);
          ctx.restore();
          continue;
        }

        // 地面小椭圆阴影（缺图兜底路径，Collect 消散阶段隐藏）
        if (c.phase !== 'collect') {
          this._drawGroundShadow(c.x, c.y + 3, 10 * (coinScale / 2), 4.2 * (coinScale / 2), 0.28 * c.alpha, assets);
        }

        // 缺图安全回退：对应铜/灰/银像素占位硬币（无悬停圆环，仅微抬 -2px + 1.06× 微放大）
        const style = COIN_FALLBACK_STYLES[kind] || COIN_FALLBACK_STYLES.penny;
        const r = 10 * (coinScale / 2);
        const isHovered = Boolean(c.hovered && c.phase !== 'collect');
        const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
        const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = Math.min(1, Math.max(0, c.alpha));
        ctx.translate(Math.round(c.x), Math.round(c.y - 4) + hoverLiftY);
        ctx.scale(hoverBoost, hoverBoost);
        ctx.fillStyle = style.outline;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(0, 0, r + 2, r * 0.72 + 2, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(0, 0, r + 2, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.fillStyle = style.body;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(0, 0, r, r * 0.72, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(0, 0, r, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.fillStyle = style.highlight;
        ctx.fillRect(-4, -4, 3, 2);
        ctx.restore();
      }
    }

    /**
     * 层 4A-1：金硬币旧位瞬态收集特效（Collect 动画 + 金色星芒粒子）与新位出现十字星芒闪光（优先 effect_023_starflash.png）。
     */
    _drawCoinFx(coinFx, assets) {
      if (!Array.isArray(coinFx) || coinFx.length === 0) return;

      const ctx = this.ctx;
      const canDraw = typeof ctx.drawImage === 'function';
      const coinImages = assets && assets.coinImages ? assets.coinImages : null;
      const coinAnm2 = assets && assets.coinAnm2 ? assets.coinAnm2 : null;
      const starFlashImg = assets && assets.starFlashImage ? assets.starFlashImage : null;

      for (let i = 0; i < coinFx.length; i += 1) {
        const fx = coinFx[i];
        if (!fx || !fx.active || !Number.isFinite(fx.x) || !Number.isFinite(fx.y)) continue;
        const progress = Math.min(1, Math.max(0, fx.ageMs / Math.max(1, fx.durationMs)));
        const alpha = Math.max(0, 1 - progress);
        if (alpha <= 0.01) continue;

        const scale = Number.isFinite(fx.scale) && fx.scale > 0 ? fx.scale : 2;

        if (fx.type === 'collect_burst') {
          // 1. 旧位原版 Collect 闪光动画（14 帧 64x64 金色星芒爆发）
          if (!fx.sparklesOnly && canDraw && coinImages && coinImages.golden && coinAnm2 && coinAnm2.golden) {
            const cf = findFirstFrame(coinAnm2.golden, 'Collect', fx.animTick || 0);
            if (cf && cf.visible && cf.width > 0 && cf.height > 0) {
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.globalAlpha = Math.min(1, Math.max(0, alpha * (cf.alphaTint / 255)));
              ctx.translate(Math.round(fx.x), Math.round(fx.y));
              ctx.translate(cf.xPosition * scale, cf.yPosition * scale);
              if (cf.rotation !== 0) ctx.rotate((cf.rotation * Math.PI) / 180);
              ctx.scale((cf.xScale / 100) * scale, (cf.yScale / 100) * scale);
              ctx.drawImage(
                coinImages.golden,
                cf.xCrop,
                cf.yCrop,
                cf.width,
                cf.height,
                -cf.xPivot,
                -cf.yPivot,
                cf.width,
                cf.height
              );
              ctx.restore();
            }
          }

          // 2. 金色星芒粒子散开（6 颗十字小星芒向外辐射淡出）
          const particleCount = 6;
          const easeOut = 1 - (1 - progress) * (1 - progress);
          const radius = (8 + easeOut * 24) * (scale / 2);
          ctx.save();
          ctx.globalAlpha = Math.min(1, alpha * 1.15);
          for (let p = 0; p < particleCount; p += 1) {
            const ang = (fx.seed || 0) + (p * Math.PI * 2) / particleCount;
            const px = Math.round(fx.x + Math.cos(ang) * radius);
            const py = Math.round(fx.y - 4 * (scale / 2) + Math.sin(ang) * radius * 0.78);
            const arm = Math.max(2, Math.round((4.5 - progress * 2.5) * (scale / 2)));
            ctx.fillStyle = p % 2 === 0 ? '#fef08a' : '#facc15';
            ctx.fillRect(px - arm, py - 1, arm * 2 + 1, 2);
            ctx.fillRect(px - 1, py - arm, 2, arm * 2 + 1);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(px - 1, py - 1, 2, 2);
          }
          ctx.restore();
        } else if (fx.type === 'appear_flash') {
          // 新位置：金色/白色十字星芒 + 水平拉伸闪光（优先 effect_023_starflash.png）
          const flashY = Math.round(fx.y - 6 * (scale / 2));
          const flashX = Math.round(fx.x);
          const burstAlpha = progress < 0.25 ? progress / 0.25 : Math.max(0, 1 - (progress - 0.25) / 0.75);
          const stretchX = 1.65 - progress * 0.85;
          const stretchY = 0.55 + Math.sin(progress * Math.PI) * 0.85;

          if (canDraw && isDrawableImage(starFlashImg)) {
            const sw = typeof starFlashImg.naturalWidth === 'number' && starFlashImg.naturalWidth > 0 ? starFlashImg.naturalWidth : 32;
            const sh = typeof starFlashImg.naturalHeight === 'number' && starFlashImg.naturalHeight > 0 ? starFlashImg.naturalHeight : 32;
            const tileW = sw >= 64 ? 32 : sw;
            const tileH = sh >= 64 ? 32 : sh;
            const frameCols = Math.max(1, Math.floor(sw / tileW));
            const frameIdx = Math.min(frameCols - 1, Math.floor(progress * frameCols));
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.globalAlpha = Math.min(1, burstAlpha * 0.95);
            ctx.translate(flashX, flashY);
            ctx.scale(scale * stretchX, scale * stretchY);
            ctx.drawImage(
              starFlashImg,
              frameIdx * tileW,
              0,
              tileW,
              tileH,
              -tileW / 2,
              -tileH / 2,
              tileW,
              tileH
            );
            ctx.restore();
          }

          // 叠加清晰金色/白色十字星芒与水平拉伸高光束（增强辨识度且在缺 starFlash 图时作像素兜底）
          const hArm = Math.max(4, Math.round((22 * (1 - progress * 0.55)) * (scale / 2)));
          const vArm = Math.max(3, Math.round((14 * Math.sin(Math.min(1, progress * 1.15) * Math.PI)) * (scale / 2)));
          ctx.save();
          ctx.globalAlpha = Math.min(1, burstAlpha * 0.92);
          ctx.fillStyle = '#fde047';
          ctx.fillRect(flashX - hArm, flashY - 2, hArm * 2, 4);
          ctx.fillRect(flashX - 2, flashY - vArm, 4, vArm * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(flashX - Math.round(hArm * 0.65), flashY - 1, Math.round(hArm * 1.3), 2);
          ctx.fillRect(flashX - 1, flashY - Math.round(vArm * 0.7), 2, Math.round(vArm * 1.4));
          ctx.restore();
        }
      }
    }

    /**
     * 层 1B：超级即爆炸弹地面焦痕（3000ms 线性淡出，缺素材静默跳过零白块）。
     */
    _drawBombCraters(craters, assets) {
      if (!Array.isArray(craters) || craters.length === 0) return;
      const ctx = this.ctx;
      if (typeof ctx.drawImage !== 'function') return;
      const img = assets && assets.bombImages ? assets.bombImages.crater : null;
      const anm2 = assets && assets.bombAnm2 ? assets.bombAnm2.crater : null;
      if (!img || !anm2) return;

      const cf = findFirstFrame(anm2, anm2.defaultAnimation || 'Idle', 0);
      if (!cf || !cf.visible || cf.width <= 0 || cf.height <= 0) return;

      for (let i = 0; i < craters.length; i += 1) {
        const cr = craters[i];
        if (!cr || !cr.active || !Number.isFinite(cr.x) || !Number.isFinite(cr.y)) continue;
        const alpha = Number.isFinite(cr.alpha) ? Math.min(1, Math.max(0, cr.alpha)) : 0;
        if (alpha <= 0.01) continue;

        const scale = Number.isFinite(cr.scale) && cr.scale > 0 ? cr.scale : 2;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = alpha * (cf.alphaTint / 255);
        ctx.translate(Math.round(cr.x), Math.round(cr.y));
        ctx.translate(cf.xPosition * scale, cf.yPosition * scale);
        if (cf.rotation !== 0) ctx.rotate((cf.rotation * Math.PI) / 180);
        ctx.scale((cf.xScale / 100) * scale, (cf.yScale / 100) * scale);
        ctx.drawImage(img, cf.xCrop, cf.yCrop, cf.width, cf.height, -cf.xPivot, -cf.yPivot, cf.width, cf.height);
        ctx.restore();
      }
    }

    /**
     * 层 4A-2：超级即爆炸弹（红笑脸，多图层：炸弹本体 + 引信火花，缺素材静默跳过零白块）。
     */
    _drawBombs(bombs, assets) {
      if (!Array.isArray(bombs) || bombs.length === 0) return;
      const ctx = this.ctx;
      if (typeof ctx.drawImage !== 'function') return;
      const bombImages = assets && assets.bombImages ? assets.bombImages : null;
      const anm2 = assets && assets.bombAnm2 ? assets.bombAnm2.bomb : null;
      if (!bombImages || !bombImages.pickup || !anm2) return;

      const animName =
        (anm2.animations && (anm2.animations.Pulse ? 'Pulse' : anm2.animations.Idle ? 'Idle' : anm2.defaultAnimation)) ||
        'Pulse';

      for (let i = 0; i < bombs.length; i += 1) {
        const b = bombs[i];
        if (!b || !b.active || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;

        const baseScale = Number.isFinite(b.scale) && b.scale > 0 ? b.scale : 2;
        const pulse = Number.isFinite(b.pulseScale) && b.pulseScale > 0 ? b.pulseScale : 1;
        const drawScale = baseScale * pulse;

        this._drawGroundShadow(b.x, b.y + 4, 14 * (baseScale / 2), 5.5 * (baseScale / 2), 0.34, assets);

        const layers = findAllLayerFrames(anm2, animName, b.animTick || 0);
        if (layers.length === 0) continue;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(Math.round(b.x), Math.round(b.y));
        if (b.facingFlipX) ctx.scale(-1, 1);

        for (let li = 0; li < layers.length; li += 1) {
          const item = layers[li];
          const cf = item.frame;
          const isSpark =
            /spark/i.test(item.spritesheetPath) || (item.spritesheetId !== '0' && Boolean(bombImages.spark));
          const sheetImg = isSpark ? bombImages.spark : bombImages.pickup;
          if (!sheetImg) continue;

          ctx.save();
          ctx.globalAlpha = Math.min(1, Math.max(0, cf.alphaTint / 255));
          ctx.translate(cf.xPosition * drawScale, cf.yPosition * drawScale);
          if (cf.rotation !== 0) ctx.rotate((cf.rotation * Math.PI) / 180);
          ctx.scale((cf.xScale / 100) * drawScale, (cf.yScale / 100) * drawScale);
          if (!isSpark && b.flashRatio > 0.05 && typeof ctx.filter === 'string') {
            const bright = Math.round(100 + b.flashRatio * 115);
            ctx.filter = `brightness(${bright}%)`;
          }
          ctx.drawImage(
            sheetImg,
            cf.xCrop,
            cf.yCrop,
            cf.width,
            cf.height,
            -cf.xPivot,
            -cf.yPivot,
            cf.width,
            cf.height
          );
          ctx.restore();
        }
        ctx.restore();
      }
    }

    /**
     * 层 4D：超级即爆炸弹引爆烟雾特效（缺素材静默跳过零白块）。
     */
    _drawBombExplosions(explosions, assets) {
      if (!Array.isArray(explosions) || explosions.length === 0) return;
      const ctx = this.ctx;
      if (typeof ctx.drawImage !== 'function') return;
      const img = assets && assets.bombImages ? assets.bombImages.explosion : null;
      const anm2 = assets && assets.bombAnm2 ? assets.bombAnm2.explosion : null;
      if (!img || !anm2) return;

      const animName =
        (anm2.animations && (anm2.animations.Explosion ? 'Explosion' : anm2.defaultAnimation)) || 'Explosion';

      for (let i = 0; i < explosions.length; i += 1) {
        const ex = explosions[i];
        if (!ex || !ex.active || !Number.isFinite(ex.x) || !Number.isFinite(ex.y)) continue;
        const cf = findFirstFrame(anm2, animName, ex.animTick || 0);
        if (!cf || !cf.visible || cf.width <= 0 || cf.height <= 0) continue;

        const scale = Number.isFinite(ex.scale) && ex.scale > 0 ? ex.scale : 2;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = Math.min(1, Math.max(0, cf.alphaTint / 255));
        ctx.translate(Math.round(ex.x), Math.round(ex.y));
        ctx.translate(cf.xPosition * scale, cf.yPosition * scale);
        if (cf.rotation !== 0) ctx.rotate((cf.rotation * Math.PI) / 180);
        ctx.scale((cf.xScale / 100) * scale, (cf.yScale / 100) * scale);
        ctx.drawImage(img, cf.xCrop, cf.yCrop, cf.width, cf.height, -cf.xPivot, -cf.yPivot, cf.width, cf.height);
        ctx.restore();
      }
    }

    /**
     * 层 4C：硬币拾取 / 定时发币浮动像素文字（+1¢ / +5¢ / +10¢）。
     */
    _drawCoinFloats(coinFloats) {
      if (!Array.isArray(coinFloats) || coinFloats.length === 0) return;

      const ctx = this.ctx;
      for (let i = 0; i < coinFloats.length; i += 1) {
        const fl = coinFloats[i];
        if (!fl || !fl.active || !fl.text || !Number.isFinite(fl.x) || !Number.isFinite(fl.y)) continue;
        const alpha = Number.isFinite(fl.alpha) ? Math.min(1, Math.max(0, fl.alpha)) : 0;
        if (alpha <= 0.01) continue;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = fl.large
          ? 'bold 16px Consolas, "Courier New", monospace'
          : 'bold 14px Consolas, "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const tx = Math.round(fl.x);
        const ty = Math.round(fl.y);
        // 像素风纯黑描边确保亮/暗桌面背景均清晰锐利
        ctx.fillStyle = '#09090b';
        ctx.fillText(fl.text, tx - 1, ty);
        ctx.fillText(fl.text, tx + 1, ty);
        ctx.fillText(fl.text, tx, ty - 1);
        ctx.fillText(fl.text, tx, ty + 1);
        ctx.fillStyle = fl.color || '#fde047';
        ctx.fillText(fl.text, tx, ty);
        ctx.restore();
      }
    }

    /**
     * 层 4A：右下角糖梅溜溜笛图标（仅和平收起态显示；优先 plumflute_clean.png，缺图回退像素占位笛子）。
     */
    _drawFlute(flute, assets) {
      if (!flute || !flute.visible || !Number.isFinite(flute.x) || !Number.isFinite(flute.y)) return;

      const ctx = this.ctx;
      const size = Number.isFinite(flute.size) && flute.size > 0 ? Math.round(flute.size) : 48;
      const half = Math.round(size / 2);
      const drawX = Math.round(flute.x - half);
      const drawY = Math.round(flute.y - half);

      ctx.save();
      ctx.imageSmoothingEnabled = false;

      // 柔和底座阴影 + 悬停微亮环
      this._drawGroundShadow(flute.x, flute.y + half * 0.72, half * 0.65, half * 0.24, 0.28, assets);

      if (flute.hovered) {
        ctx.strokeStyle = 'rgba(247, 167, 200, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(flute.x, flute.y, half + 4, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (assets && assets.fluteImage && typeof ctx.drawImage === 'function') {
        ctx.drawImage(assets.fluteImage, drawX, drawY, size, size);
      } else {
        // 缺图兜底：清晰像素风斜放粉红糖梅溜溜笛
        ctx.translate(flute.x, flute.y);
        ctx.rotate(-0.65);
        ctx.fillStyle = '#3b1528';
        ctx.fillRect(-half * 0.72 - 2, -6, size * 0.72 + 4, 12);
        ctx.fillStyle = '#e06c9f';
        ctx.fillRect(-half * 0.72, -4, size * 0.72, 8);
        ctx.fillStyle = '#f7a7c8';
        ctx.fillRect(-half * 0.65, -3, size * 0.62, 2);
        ctx.fillStyle = '#2b0918';
        for (let h = -8; h <= 8; h += 6) {
          ctx.fillRect(h, -1, 3, 3);
        }
      }

      ctx.restore();
    }

    /**
     * 层 4A-3：桌面塔罗牌实体（正位 005.301 / 逆位 005.300.14 + effect_023_starflash.png 星光，68 核心态缺素材静默跳过零白块）。
     */
    _drawCards(cards, assets) {
      if (!Array.isArray(cards) || cards.length === 0) return;
      const ctx = this.ctx;
      if (typeof ctx.drawImage !== 'function') return;
      const cardImages = assets && assets.cardImages ? assets.cardImages : null;
      const cardAnm2 = assets && assets.cardAnm2 ? assets.cardAnm2 : null;
      if (!cardImages || !cardImages.pickup || !cardAnm2) return;

      const starFlashImg = cardImages.starFlash || (assets && assets.starFlashImage) || null;

      for (let i = 0; i < cards.length; i += 1) {
        const c = cards[i];
        if (!c || !c.active || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
        if (c.blinkHidden || c.alpha <= 0.01) continue;

        const anm2 = c.reversed ? cardAnm2.reverse : cardAnm2.upright;
        if (!anm2) continue;

        const scale =
          Number.isFinite(c.scale) && c.scale > 0
            ? c.scale
            : c.kind === 'blue_spider'
              ? BLUE_SPIDER_RENDER_SCALE
              : 2;
        const animName = c.phase === 'appear' ? 'Appear' : c.phase === 'collect' ? 'Collect' : 'Idle';
        const cf = findFirstFrame(anm2, animName, c.animTick || 0);
        if (!cf || !cf.visible || cf.width <= 0 || cf.height <= 0) continue;

        if (c.phase !== 'collect') {
          this._drawGroundShadow(c.x, c.y + 4, 12 * (scale / 2), 4.6 * (scale / 2), 0.3 * c.alpha, assets);
        }

        // 统一悬停反馈：无圆环，仅垂直微抬 -2px + 1.06× 微放大
        const isHovered = Boolean(c.hovered && c.phase !== 'collect');
        const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
        const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = Math.min(1, Math.max(0, c.alpha * (cf.alphaTint / 255)));
        ctx.translate(Math.round(c.x), Math.round(c.y) + hoverLiftY);
        ctx.translate(cf.xPosition * scale, cf.yPosition * scale);
        if (cf.rotation !== 0) ctx.rotate((cf.rotation * Math.PI) / 180);
        ctx.scale((cf.xScale / 100) * scale * hoverBoost, (cf.yScale / 100) * scale * hoverBoost);
        ctx.drawImage(
          cardImages.pickup,
          cf.xCrop,
          cf.yCrop,
          cf.width,
          cf.height,
          -cf.xPivot,
          -cf.yPivot,
          cf.width,
          cf.height
        );
        ctx.restore();

        // 闲置周期星光叠层（effect_023_starflash.png）
        if (c.phase === 'idle' && isDrawableImage(starFlashImg) && c.sparkleTick < 36) {
          const sf = findFirstFrame(anm2, 'Sparkle', c.sparkleTick);
          if (sf && sf.visible && sf.width > 0 && sf.height > 0) {
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.globalAlpha = Math.min(1, c.alpha * 0.9);
            ctx.translate(Math.round(c.x), Math.round(c.y - 6) + hoverLiftY);
            ctx.scale(scale * 0.75, scale * 0.75);
            ctx.drawImage(
              starFlashImg,
              sf.xCrop,
              sf.yCrop,
              sf.width,
              sf.height,
              -sf.width / 2,
              -sf.height / 2,
              sf.width,
              sf.height
            );
            ctx.restore();
          }
        }
      }
    }

    /**
     * 层 4A-4：卡牌趣味演出粒子（星芒/彩带/雷电，纯穿透非交互）。
     */
    _drawCardParticles(particles) {
      if (!Array.isArray(particles) || particles.length === 0) return;
      const ctx = this.ctx;
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        if (!p || !p.active || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        const alpha = Number.isFinite(p.alpha) ? Math.min(1, Math.max(0, p.alpha)) : 0;
        if (alpha <= 0.01) continue;
        const s = Math.max(2, Math.round(p.size || 4));
        const px = Math.round(p.x);
        const py = Math.round(p.y);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color || '#fde047';
        if (p.shape === 'star') {
          ctx.fillRect(px - s, py - 1, s * 2 + 1, 2);
          ctx.fillRect(px - 1, py - s, 2, s * 2 + 1);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(px - 1, py - 1, 2, 2);
        } else if (p.shape === 'bolt') {
          ctx.fillRect(px - 1, py - s, 2, s);
          ctx.fillRect(px - 2, py, 3, 2);
          ctx.fillRect(px, py + 2, 2, s);
        } else {
          ctx.fillRect(px - Math.floor(s / 2), py - Math.floor(s / 2), s, s);
        }
        ctx.restore();
      }
    }

    /**
     * 层 4C-2：点击翻牌后的以撒风格紧凑单行羊皮纸横幅（左原版卡面 + 右官中名称 + 首次纯红「新！」，3.2s 淡出，100% 穿透）。
     */
    _drawCardBanner(banner, pet, viewport, workArea, assets) {
      if (!banner || !banner.active || !banner.nameZh) return;
      const alpha = Number.isFinite(banner.alpha) ? Math.min(1, Math.max(0, banner.alpha)) : 0;
      if (alpha <= 0.01) return;

      const ctx = this.ctx;
      const bmfont = assets && assets.bmfont && typeof assets.bmfont.drawText === 'function' ? assets.bmfont : null;
      const cardFrontImg = assets && assets.cardImages ? assets.cardImages.uiCardfronts : null;
      const hasCardSprite = Boolean(
        isDrawableImage(cardFrontImg) && banner.crop && typeof ctx.drawImage === 'function'
      );

      const layout = computeCardBannerLayout(banner, bmfont, hasCardSprite);
      const rect = computeReminderHintRect(pet, layout.boxW, layout.boxH, viewport, workArea);
      const x = rect.x;
      const y = rect.y;

      const drawText = (text, tx, ty, opts = {}) => {
        const str = text ? String(text) : '';
        if (!str) return;
        const scale = Number.isFinite(opts.scale) ? opts.scale : layout.textScale;
        const color = opts.color || INK_PRIMARY;
        if (bmfont) {
          bmfont.drawText(ctx, str, tx, ty, {
            scale,
            color,
            align: 'left',
            jitter: opts.jitter || 'handwritten',
            seed: opts.seed || str,
          });
          return;
        }
        ctx.save();
        ctx.font = `700 ${Math.max(10, Math.round(16 * scale))}px "IsaacPixelCJK", "Microsoft YaHei UI", sans-serif`;
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(str, Math.round(tx), Math.round(ty));
        ctx.restore();
      };

      ctx.save();
      try {
        ctx.globalAlpha = alpha * 0.97;
        ctx.imageSmoothingEnabled = false;

        const paperImg = assets && assets.uiPromptRebirthImage ? assets.uiPromptRebirthImage : null;
        drawTornPaperNineSlice(ctx, paperImg, x, y, layout.boxW, layout.boxH);

        // 单行横向居中排布：[原版卡面图标] + 间距 + [罗马编号与官中名] + (新卡时: 间距 + 纯红 新！)
        let cursorX = Math.round(x + (layout.boxW - layout.contentW) / 2);

        if (hasCardSprite) {
          const cardX = cursorX;
          const cardY = Math.round(y + (layout.boxH - layout.cardH) / 2);
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(Math.round(cardX + layout.cardW / 2), Math.round(cardY + layout.cardH / 2));
          if (banner.reversed) {
            ctx.rotate(Math.PI);
            if (typeof ctx.filter === 'string') {
              ctx.filter = 'hue-rotate(-45deg) saturate(1.45) brightness(0.84) contrast(1.12)';
            }
          }
          ctx.drawImage(
            cardFrontImg,
            banner.crop.x,
            banner.crop.y,
            banner.crop.w,
            banner.crop.h,
            -layout.cardW / 2,
            -layout.cardH / 2,
            layout.cardW,
            layout.cardH
          );
          ctx.restore();
          cursorX += layout.cardW + layout.gapCardText;
        }

        const titleColor = banner.reversed ? '#6b1d45' : INK_PRIMARY;
        const titleY = Math.round(y + (layout.boxH - layout.titleH) / 2);
        drawText(layout.titleStr, cursorX, titleY, {
          scale: layout.textScale,
          color: titleColor,
          jitter: 'handwritten',
          seed: `card-bn-t:${banner.cardId}`,
        });

        if (layout.isNew && layout.badgeStr) {
          const badgeX = cursorX + layout.titleW + layout.gapNew;
          const badgeY = Math.round(y + (layout.boxH - layout.badgeH) / 2);
          drawText(layout.badgeStr, badgeX, badgeY, {
            scale: layout.textScale,
            color: layout.badgeColor,
            jitter: 'handwritten',
            seed: `card-bn-new:${banner.cardId}`,
          });
        }
      } finally {
        ctx.restore();
      }
    }

    /**
     * 层 4A-3B：桌面药丸实体（1..13 常规 + #14 金药丸呼吸高光 + #15 大药丸 1.35× 缩放）。
     */
    _drawPills(pills, assets) {
      if (!Array.isArray(pills) || pills.length === 0) return;
      const ctx = this.ctx;
      const pillImages = assets && assets.pillImages ? assets.pillImages : null;
      const pickupImg = pillImages && isDrawableImage(pillImages.pickup) ? pillImages.pickup : null;
      const starFlashImg = (pillImages && pillImages.starFlash) || (assets && assets.starFlashImage) || null;

      for (let i = 0; i < pills.length; i += 1) {
        const p = pills[i];
        if (!p || !p.active || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.blinkHidden || p.alpha <= 0.01) continue;

        const rm = computePillRenderMetrics(p);
        const effectiveScale = rm.effectiveScale;
        const zOffset = Number.isFinite(p.zOffset) && p.zOffset > 0 ? p.zOffset : 0;
        const squashX = Number.isFinite(p.squashX) && p.squashX > 0 ? p.squashX : 1;
        const squashY = Number.isFinite(p.squashY) && p.squashY > 0 ? p.squashY : 1;
        const drawX = Math.round(p.x);
        const drawY = Math.round(p.y - zOffset);

        if (p.phase !== 'collect') {
          const shadowShrink = Math.max(0.55, 1 - zOffset / 75);
          this._drawGroundShadow(
            p.x,
            p.y + rm.shadowOffsetY,
            rm.shadowRx * shadowShrink,
            rm.shadowRy * shadowShrink,
            0.3 * p.alpha,
            assets
          );
        }

        // #14 金药丸贴合轮廓的克制金色呼吸光晕（收敛半径与透明度，避免大圆圈感）
        if (p.isGold && p.phase !== 'collect') {
          const glowPhase = Number.isFinite(p.goldGlowPhase) ? p.goldGlowPhase : Date.now() * 0.005;
          const pulse = 0.72 + 0.28 * Math.sin(glowPhase);
          ctx.save();
          ctx.translate(drawX, drawY - rm.centerOffsetY);
          if (typeof ctx.ellipse === 'function') {
            ctx.globalAlpha = 0.16 * pulse * p.alpha;
            ctx.fillStyle = '#facc15';
            ctx.beginPath();
            ctx.ellipse(0, 0, rm.goldHaloRx * (0.96 + 0.06 * pulse), rm.goldHaloRy * (0.96 + 0.06 * pulse), 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 0.36 * pulse * p.alpha;
            ctx.strokeStyle = '#fef08a';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.ellipse(0, 0, (rm.goldHaloRx + 2) * (0.97 + 0.05 * pulse), (rm.goldHaloRy + 2) * (0.97 + 0.05 * pulse), 0, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            ctx.globalAlpha = 0.16 * pulse * p.alpha;
            ctx.fillStyle = '#facc15';
            ctx.beginPath();
            ctx.arc(0, 0, Math.round(rm.goldHaloRx * 0.95), 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 0.36 * pulse * p.alpha;
            ctx.strokeStyle = '#fef08a';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, Math.round(rm.goldHaloRx + 1.5), 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }

        const crop = p.pickupCrop && p.pickupCrop.w > 0 && p.pickupCrop.h > 0 ? p.pickupCrop : null;
        // 统一悬停反馈：无圆环，仅垂直微抬 -2px + 1.06× 微放大
        const isHovered = Boolean(p.hovered && p.phase !== 'collect');
        const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
        const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = Math.min(1, Math.max(0, p.alpha));
        ctx.translate(drawX, drawY - rm.centerOffsetY + hoverLiftY);
        ctx.scale(squashX * hoverBoost, squashY * hoverBoost);

        if (pickupImg && crop && typeof ctx.drawImage === 'function') {
          const dw = rm.drawW;
          const dh = rm.drawH;
          ctx.drawImage(pickupImg, crop.x, crop.y, crop.w, crop.h, -Math.round(dw / 2), -Math.round(dh / 2), dw, dh);
        } else {
          // 68 核心态或无图兜底：清晰像素胶囊占位
          const rw = Math.round(16 * effectiveScale);
          const rh = Math.round(10 * effectiveScale);
          ctx.fillStyle = p.isGold ? '#facc15' : p.isHorse ? '#fb923c' : '#60a5fa';
          ctx.fillRect(-Math.round(rw / 2), -Math.round(rh / 2), rw, rh);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, -Math.round(rh / 2), Math.round(rw / 2), rh);
        }
        ctx.restore();

        // 金药丸偶尔叠加微闪星点
        if (p.isGold && p.phase === 'idle' && isDrawableImage(starFlashImg) && Math.sin(p.goldGlowPhase || 0) > 0.85) {
          ctx.save();
          ctx.globalAlpha = 0.6 * p.alpha;
          ctx.fillStyle = '#fef9c3';
          ctx.fillRect(drawX + 10, drawY - 18, 3, 3);
          ctx.fillRect(drawX - 12, drawY - 4, 2, 2);
          ctx.restore();
        }
      }
    }

    _getColorTransformedTile(sheet, cf) {
      if (!sheet || !cf || cf.width <= 0 || cf.height <= 0) return null;
      const rT = Number.isFinite(cf.redTint) ? cf.redTint : 255;
      const gT = Number.isFinite(cf.greenTint) ? cf.greenTint : 255;
      const bT = Number.isFinite(cf.blueTint) ? cf.blueTint : 255;
      const rO = Number.isFinite(cf.redOffset) ? cf.redOffset : 0;
      const gO = Number.isFinite(cf.greenOffset) ? cf.greenOffset : 0;
      const bO = Number.isFinite(cf.blueOffset) ? cf.blueOffset : 0;
      if (rT === 255 && gT === 255 && bT === 255 && rO === 0 && gO === 0 && bO === 0) {
        return null;
      }
      const q = (v) => Math.round(v / 4) * 4;
      let sheetId = this._sheetIds.get(sheet);
      if (!sheetId) {
        sheetId = this._nextSheetId++;
        this._sheetIds.set(sheet, sheetId);
      }
      const key = `${sheetId}|${cf.xCrop},${cf.yCrop},${cf.width},${cf.height}|${q(rT)},${q(gT)},${q(bT)}|${q(rO)},${q(gO)},${q(bO)}`;
      if (this._colorTransformCache.has(key)) {
        return this._colorTransformCache.get(key);
      }
      if (this._colorTransformCache.size >= 96) {
        this._colorTransformCache.clear();
      }
      const baked = bakeColorTransformedTile(sheet, cf, this._createOffscreenCanvas);
      this._colorTransformCache.set(key, baked);
      return baked;
    }

    /**
     * 层 4A-3C：桌面可点击原版地面拾取物（红心 / 魂心 / 地下室钥匙，原版 .anm2 Appear → Idle → Collect 多图层驱动，2× 整数倍率锐利渲染）。
     * 68 核心态缺失扩展资产时安全降级为像素占位图，绝不回退 UI 图标、绝不崩溃。
     */
    _drawSpecialDrops(drops, assets) {
      if (!Array.isArray(drops) || drops.length === 0) return;
      const ctx = this.ctx;
      const canDraw = typeof ctx.drawImage === 'function';
      const pickupImages = assets && assets.pickupImages ? assets.pickupImages : null;
      const pickupAnm2 = assets && assets.pickupAnm2 ? assets.pickupAnm2 : null;
      const heartImg = pickupImages && isDrawableImage(pickupImages.heart) ? pickupImages.heart : null;
      const keyImg = pickupImages && isDrawableImage(pickupImages.key) ? pickupImages.key : null;

      for (let i = 0; i < drops.length; i += 1) {
        const d = drops[i];
        if (!d || !d.active || !Number.isFinite(d.x) || !Number.isFinite(d.y)) continue;
        if (d.blinkHidden || d.alpha <= 0.01) continue;

        const rm = computeSpecialDropRenderMetrics(d);
        const scale = rm.scale;
        const drawX = Math.round(d.x);
        const drawY = Math.round(d.y);
        const animName =
          d.animName || (d.phase === 'appear' ? 'Appear' : d.phase === 'collect' ? 'Collect' : 'Idle');
        const anm2 = pickupAnm2 ? pickupAnm2[d.kind] || null : null;
        const sheetImg = d.kind === 'key' ? keyImg : heartImg;

        if (canDraw && sheetImg && anm2) {
          const layers = sampleAllLayerFrames(anm2, animName, d.animTick || 0);
          if (layers.length === 0) continue;

          const primaryFrame = layers[0].frame;
          if (d.phase !== 'collect') {
            const airLift = Math.max(0, -(primaryFrame.yPosition || 0));
            const shadowShrink = Math.max(0.6, 1 - airLift / 90);
            this._drawGroundShadow(
              drawX,
              drawY + rm.shadowOffsetY,
              rm.shadowRx * shadowShrink,
              rm.shadowRy * shadowShrink,
              0.3 * d.alpha,
              assets
            );
          }

          // 统一悬停反馈：无圆环，仅垂直微抬 -2px + 1.06× 微放大
          const isHovered = Boolean(d.hovered && d.phase !== 'collect');
          const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
          const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;
          for (let li = 0; li < layers.length; li += 1) {
            const cf = layers[li].frame;
            if (!cf || !cf.visible || cf.width <= 0 || cf.height <= 0) continue;
            const layerAlpha = Math.min(1, Math.max(0, d.alpha * (cf.alphaTint / 255)));
            if (layerAlpha <= 0.01) continue;

            const transformed = this._getColorTransformedTile(sheetImg, cf);
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.globalAlpha = layerAlpha;
            ctx.translate(drawX, drawY + hoverLiftY);
            ctx.translate(cf.xPosition * scale, cf.yPosition * scale);
            if (cf.rotation !== 0) {
              ctx.rotate((cf.rotation * Math.PI) / 180);
            }
            ctx.scale((cf.xScale / 100) * scale * hoverBoost, (cf.yScale / 100) * scale * hoverBoost);
            if (transformed) {
              ctx.drawImage(transformed, 0, 0, cf.width, cf.height, -cf.xPivot, -cf.yPivot, cf.width, cf.height);
            } else {
              ctx.drawImage(
                sheetImg,
                cf.xCrop,
                cf.yCrop,
                cf.width,
                cf.height,
                -cf.xPivot,
                -cf.yPivot,
                cf.width,
                cf.height
              );
            }
            ctx.restore();
          }
          continue;
        }

        // 68 核心态或仅贴图无骨架的安全降级路径（绝不崩溃、绝不回退 UI 图标）
        const fallbackAlpha =
          d.phase === 'collect' ? Math.max(0, 1 - (d.animTick || 0) / 6) : Math.min(1, Math.max(0, d.alpha));
        if (fallbackAlpha <= 0.01) continue;

        if (d.phase !== 'collect') {
          this._drawGroundShadow(drawX, drawY + rm.shadowOffsetY, rm.shadowRx, rm.shadowRy, 0.3 * fallbackAlpha, assets);
        }

        const crop = d.crop && d.crop.w > 0 && d.crop.h > 0 ? d.crop : null;
        const isHovered = Boolean(d.hovered && d.phase !== 'collect');
        const hoverLiftY = isHovered ? PICKUP_HOVER_LIFT_Y : 0;
        const hoverBoost = isHovered ? PICKUP_HOVER_SCALE : 1;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = fallbackAlpha;
        ctx.translate(drawX, drawY - rm.centerOffsetY + hoverLiftY);
        ctx.scale(hoverBoost, hoverBoost);

        if (canDraw && sheetImg && crop) {
          ctx.drawImage(
            sheetImg,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            -Math.round(rm.drawW / 2),
            -Math.round(rm.drawH / 2),
            rm.drawW,
            rm.drawH
          );
        } else if (d.kind === 'key') {
          ctx.fillStyle = '#475569';
          ctx.fillRect(-8, -18, 16, 16);
          ctx.fillRect(-3, -2, 6, 18);
          ctx.fillRect(3, 6, 6, 3);
          ctx.fillRect(3, 12, 6, 3);
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(-5, -15, 10, 10);
          ctx.fillRect(-1, -2, 3, 16);
        } else {
          ctx.fillStyle = d.fallbackColor || (d.kind === 'heart_soul' ? '#38bdf8' : '#dc2626');
          ctx.fillRect(-12, -10, 10, 10);
          ctx.fillRect(2, -10, 10, 10);
          ctx.fillRect(-16, -2, 32, 10);
          ctx.fillRect(-10, 8, 20, 6);
          ctx.fillRect(-4, 14, 8, 4);
        }
        ctx.restore();
      }
    }

    /**
     * 层 4C-2B：可复用临时伴随物与箱子实体（支持 2.5D 前后双层拆分渲染：back 在糖梅后、front 在糖梅前）。
     */
    _drawCompanions(companions, assets, options = null) {
      if (!Array.isArray(companions) || companions.length === 0) return;
      const ctx = this.ctx;
      const compImgs = assets && assets.companionImages ? assets.companionImages : null;
      const shadowImg = assets && isDrawableImage(assets.shadowImage) ? assets.shadowImage : null;
      const filterLayer =
        options && (options.layer === 'back' || options.layer === 'front') ? options.layer : null;
      const refPet = options && options.pet ? options.pet : null;

      for (let i = 0; i < companions.length; i += 1) {
        const c = companions[i];
        if (!c || !c.active) continue;
        if (c.blinkVisible === false) continue;
        if (filterLayer && resolveCompanionRenderLayer(c, refPet) !== filterLayer) continue;
        const alpha = Number.isFinite(c.alpha) ? Math.min(1, Math.max(0, c.alpha)) : 1;
        if (alpha <= 0.01) continue;

        const scale =
          Number.isFinite(c.scale) && c.scale > 0
            ? c.scale
            : c.kind === 'blue_spider'
              ? BLUE_SPIDER_RENDER_SCALE
              : 2;
        const hoverScale = Number.isFinite(c.hoverScale) && c.hoverScale > 0 ? c.hoverScale : 1;
        const hoverOffsetY = Number.isFinite(c.hoverOffsetY) ? c.hoverOffsetY : 0;
        const shakeX = Number.isFinite(c.shakeOffsetX) ? c.shakeOffsetX : 0;
        const effScale = scale * hoverScale;
        const drawX = Math.round((Number.isFinite(c.x) ? c.x : 0) + shakeX);
        const drawY = Math.round((Number.isFinite(c.y) ? c.y : 0) + hoverOffsetY);

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = alpha;

        // 1. 普通箱子 & 金箱子
        if (c.kind === 'chest_normal' || c.kind === 'chest_golden') {
          const isGolden = c.kind === 'chest_golden';
          const isOpened = c.phase === 'opening' || c.phase === 'opened';
          const chestSheet = compImgs && isDrawableImage(compImgs.pickupChests) ? compImgs.pickupChests : null;

          // 地面柔影
          if (shadowImg && typeof ctx.drawImage === 'function') {
            ctx.save();
            ctx.globalAlpha = alpha * 0.42;
            ctx.drawImage(shadowImg, 0, 0, 120, 48, drawX - 24, drawY - 4, 48, 16);
            ctx.restore();
          }

          let appearLiftY = 0;
          let openSquashX = 1;
          let openSquashY = 1;
          if (c.phase === 'appear') {
            const dropTick = Number.isFinite(c.dropSoundTick) && c.dropSoundTick > 0 ? c.dropSoundTick : 10;
            const p = Math.min(1, Math.max(0, (Number(c.animTick) || 0) / dropTick));
            appearLiftY = -Math.round((1 - p) * (1 - p) * 28);
          } else if (c.phase === 'opening') {
            const openTicks = Number.isFinite(c.openTicks) && c.openTicks > 0 ? c.openTicks : 20;
            const op = Math.min(1, Math.max(0, (Number(c.animTick) || 0) / openTicks));
            const pulse = Math.sin(op * Math.PI);
            openSquashX = 1 + pulse * 0.14;
            openSquashY = 1 - pulse * 0.1;
          }

          ctx.translate(drawX, drawY + appearLiftY);
          const drawW = Math.round(32 * effScale * openSquashX);
          const drawH = Math.round(32 * effScale * openSquashY);

          if (chestSheet && typeof ctx.drawImage === 'function') {
            const sx = isOpened ? 32 : 0;
            const sy = isGolden ? 80 : 48;
            ctx.drawImage(chestSheet, sx, sy, 32, 32, -Math.round(drawW / 2), -drawH + 8, drawW, drawH);
          } else {
            // 68 核心降级像素箱子（视觉中心同样严格对齐 y - 24）
            ctx.fillStyle = isGolden ? '#eab308' : '#a16207';
            ctx.fillRect(-20, -40, 40, 32);
            ctx.strokeStyle = '#2b2420';
            ctx.lineWidth = 2;
            ctx.strokeRect(-20, -40, 40, 32);
            ctx.fillStyle = isGolden ? '#fef08a' : '#d4a373';
            ctx.fillRect(-5, -27, 10, 8);
          }
          ctx.restore();
          continue;
        }

        // 2. 漂亮苍蝇（复用攻击苍蝇贴图染深炭黑，保留轮廓与翅膀辨识度）/ 友好蓝苍蝇（2.5D 前后深度缩放：后层 ~0.90×，前层 ~1.08×）
        if (c.kind === 'fly_orbital' || c.kind === 'attack_fly') {
          const isAttack = c.kind === 'attack_fly';
          const isDarkOrbital = c.kind === 'fly_orbital' || Boolean(c.tintDark);
          const attackSheet = compImgs && isDrawableImage(compImgs.attackFlySheet) ? compImgs.attackFlySheet : null;
          const legacyOrbitalSheet =
            compImgs && isDrawableImage(compImgs.flyOrbitalSheet) ? compImgs.flyOrbitalSheet : null;
          const sheet = attackSheet || (!isAttack ? legacyOrbitalSheet : null);
          const frameIdx = Math.floor(Number(c.animTick) || 0) % 2;
          const sinA = Math.sin(Number.isFinite(c.orbitAngle) ? c.orbitAngle : 0);
          const depthScale =
            Number.isFinite(c.depthScale) && c.depthScale > 0
              ? c.depthScale
              : sinA < 0
                ? 1 + 0.1 * sinA
                : 1 + 0.08 * sinA;
          const flyScale = effScale * depthScale;
          const dw = Math.round(32 * flyScale);
          const dh = Math.round(32 * flyScale);
          ctx.translate(drawX, drawY);
          if (sheet && typeof ctx.drawImage === 'function') {
            ctx.save();
            if (isDarkOrbital && 'filter' in ctx) {
              ctx.filter = FLY_ORBITAL_DARK_FILTER;
            }
            ctx.drawImage(sheet, frameIdx * 32, 0, 32, 32, -Math.round(dw / 2), -Math.round(dh * 0.75), dw, dh);
            ctx.restore();
          } else {
            ctx.fillStyle = isAttack ? '#38bdf8' : '#27272a';
            const box = Math.max(8, Math.round(10 * depthScale));
            ctx.fillRect(-Math.round(box / 2), -Math.round(box / 2), box, box);
          }
          ctx.restore();
          continue;
        }

        // 3. 友好蓝蜘蛛（Batch 7B：体型 0.75× 微缩，保留高饱和亮蓝染色与轮廓清晰度）
        if (c.kind === 'blue_spider') {
          const sheet = compImgs && isDrawableImage(compImgs.spiderSheet) ? compImgs.spiderSheet : null;
          const frameIdx = Math.floor(Number(c.animTick) || 0) % 5;
          const dw = Math.round(32 * effScale);
          const dh = Math.round(16 * effScale);
          ctx.translate(drawX, drawY);
          if (sheet && typeof ctx.drawImage === 'function') {
            ctx.save();
            if ('filter' in ctx) {
              ctx.filter = BLUE_SPIDER_TINT_FILTER;
            }
            ctx.drawImage(sheet, frameIdx * 32, 0, 32, 16, -Math.round(dw / 2), -dh, dw, dh);
            ctx.restore();
          } else {
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(-6, -5, 12, 6);
          }
          ctx.restore();
          continue;
        }

        // 4. 标准棕色便便（Appear 配 effect_poopspawn.png，完整态 State5=(128,0,32,32)）
        if (c.kind === 'poop') {
          const poopSheet = compImgs && isDrawableImage(compImgs.gridPoopSheet) ? compImgs.gridPoopSheet : null;
          const spawnSheet = compImgs && isDrawableImage(compImgs.poopSpawnSheet) ? compImgs.poopSpawnSheet : null;
          const dw = Math.round(32 * effScale);
          const dh = Math.round(32 * effScale);
          ctx.translate(drawX, drawY);
          if (poopSheet && typeof ctx.drawImage === 'function') {
            ctx.drawImage(poopSheet, 128, 0, 32, 32, -Math.round(dw / 2), -dh + 8, dw, dh);
          } else {
            ctx.fillStyle = '#78350f';
            ctx.fillRect(-10, -14, 20, 14);
          }
          if (c.phase === 'appear' && spawnSheet && typeof ctx.drawImage === 'function') {
            const pFrame = Math.min(7, Math.floor(((Number(c.animTick) || 0) / 20) * 8));
            const sx = (pFrame % 4) * 64;
            const sy = Math.floor(pFrame / 4) * 64;
            ctx.drawImage(spawnSheet, sx, sy, 64, 64, -32, -48, 64, 64);
          }
          ctx.restore();
          continue;
        }

        // 5. 炸弹变钥匙（004.000_bomb.anm2 虚晃脉冲）
        if (c.kind === 'bomb_to_key') {
          const bombSheet =
            (compImgs && isDrawableImage(compImgs.bombPickup) && compImgs.bombPickup) ||
            (assets && assets.bombImages && isDrawableImage(assets.bombImages.pickup) && assets.bombImages.pickup) ||
            null;
          const pulse = 1 + Math.sin((Number(c.ageMs) || 0) * 0.025) * 0.12;
          const dw = Math.round(32 * effScale * pulse);
          const dh = Math.round(32 * effScale * pulse);
          ctx.translate(drawX, drawY);
          if (bombSheet && typeof ctx.drawImage === 'function') {
            ctx.drawImage(bombSheet, 0, 0, 32, 32, -Math.round(dw / 2), -Math.round(dh * 0.78), dw, dh);
          } else {
            ctx.fillStyle = '#334155';
            ctx.fillRect(-12, -16, 24, 20);
          }
          ctx.restore();
          continue;
        }

        ctx.restore();
      }
    }

    /**
     * 层 4C-3：吞服药丸后的以撒风格紧凑单行羊皮纸横幅（[药丸 HUD 图标] [官中药丸效果名] + 首次纯红「新！」）。
     */
    _drawPillBanner(banner, pet, viewport, workArea, assets) {
      if (!banner || !banner.active || !banner.nameZh) return;
      const alpha = Number.isFinite(banner.alpha) ? Math.min(1, Math.max(0, banner.alpha)) : 0;
      if (alpha <= 0.01) return;

      const ctx = this.ctx;
      const bmfont = assets && assets.bmfont && typeof assets.bmfont.drawText === 'function' ? assets.bmfont : null;
      const pillImages = assets && assets.pillImages ? assets.pillImages : null;
      const cardImages = assets && assets.cardImages ? assets.cardImages : null;
      const hudImg =
        (pillImages && isDrawableImage(pillImages.uiCardspills) && pillImages.uiCardspills) ||
        (cardImages && isDrawableImage(cardImages.uiCardspills) && cardImages.uiCardspills) ||
        null;
      const pickupImg = pillImages && isDrawableImage(pillImages.pickup) ? pillImages.pickup : null;

      let spriteImg = null;
      let spriteCrop = null;
      if (hudImg && banner.hudCrop && banner.hudCrop.w > 0 && banner.hudCrop.h > 0) {
        spriteImg = hudImg;
        spriteCrop = banner.hudCrop;
      } else if (pickupImg && banner.pickupCrop && banner.pickupCrop.w > 0 && banner.pickupCrop.h > 0) {
        spriteImg = pickupImg;
        spriteCrop = banner.pickupCrop;
      }
      const hasPillSprite = Boolean(spriteImg && spriteCrop && typeof ctx.drawImage === 'function');

      const layout = computePillBannerLayout(banner, bmfont, hasPillSprite);
      const rect = computeReminderHintRect(pet, layout.boxW, layout.boxH, viewport, workArea);
      const x = rect.x;
      const y = rect.y;

      const drawText = (text, tx, ty, opts = {}) => {
        const str = text ? String(text) : '';
        if (!str) return;
        const scale = Number.isFinite(opts.scale) ? opts.scale : layout.textScale;
        const color = opts.color || INK_PRIMARY;
        if (bmfont) {
          bmfont.drawText(ctx, str, tx, ty, {
            scale,
            color,
            align: 'left',
            jitter: opts.jitter || 'handwritten',
            seed: opts.seed || str,
          });
          return;
        }
        ctx.save();
        ctx.font = `700 ${Math.max(10, Math.round(16 * scale))}px "IsaacPixelCJK", "Microsoft YaHei UI", sans-serif`;
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(str, Math.round(tx), Math.round(ty));
        ctx.restore();
      };

      ctx.save();
      try {
        ctx.globalAlpha = alpha * 0.97;
        ctx.imageSmoothingEnabled = false;

        const paperImg = assets && assets.uiPromptRebirthImage ? assets.uiPromptRebirthImage : null;
        drawTornPaperNineSlice(ctx, paperImg, x, y, layout.boxW, layout.boxH);

        let cursorX = Math.round(x + (layout.boxW - layout.contentW) / 2);

        if (hasPillSprite) {
          const iconX = cursorX;
          const iconY = Math.round(y + (layout.boxH - layout.iconSize) / 2);
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            spriteImg,
            spriteCrop.x,
            spriteCrop.y,
            spriteCrop.w,
            spriteCrop.h,
            iconX,
            iconY,
            layout.iconSize,
            layout.iconSize
          );
          ctx.restore();
          cursorX += layout.iconSize + layout.gapIconText;
        }

        const titleColor =
          banner.polarity === 'negative' ? '#6b1d45' : banner.isGold ? '#784800' : INK_PRIMARY;
        const titleY = Math.round(y + (layout.boxH - layout.titleH) / 2);
        drawText(layout.titleStr, cursorX, titleY, {
          scale: layout.textScale,
          color: titleColor,
          jitter: 'handwritten',
          seed: `pill-bn-t:${banner.effectId}`,
        });

        if (layout.isNew && layout.badgeStr) {
          const badgeX = cursorX + layout.titleW + layout.gapNew;
          const badgeY = Math.round(y + (layout.boxH - layout.badgeH) / 2);
          drawText(layout.badgeStr, badgeX, badgeY, {
            scale: layout.textScale,
            color: layout.badgeColor,
            jitter: 'handwritten',
            seed: `pill-bn-new:${banner.effectId}`,
          });
        }
      } finally {
        ctx.restore();
      }
    }

    /**
     * 层 4B-0：塔罗牌临时光环/氛围视觉特效（安全可复原，到期自动消失）。
     */
    /**
     * 临时光环/气场绘制（Batch 5B 严格清除 Batch 3/4 遗留的通用卡牌圆环）：
     *   - 仅绘制 docs/CARD_EFFECTS_DESIGN_V102.md 中明确要求光环/光晕/气场/闪电环绕的 9 张专属卡牌效果；
     *   - 以及药丸专属视觉（pretty_fly / toxic_gas / bad_trip / goofy_face / pink_charm / lemon_glow / rainbow_sunshine / retro_pixel）；
     *   - 凡未明确要求光环的卡牌（及旧通用名 golden/holy/devil/blood_rage/moon/dark_eclipse/shadow_flash/void_rift/shield_ring/stone）一律不画光环。
     */
    _drawPetTempAura(pet) {
      if (!pet || pet.visible === false) return;
      const aura = pet.cardAura || pet.pillAura || pet.tempAura || null;
      if (!aura && !pet.tempFrozen) return;
      const ctx = this.ctx;
      const scale = normalizeRenderScale(pet.scale);
      const extraLift = Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;
      const cx = Math.round(pet.x);
      const cy = Math.round(pet.y - extraLift);
      const r = Math.round(28 * scale * (Number.isFinite(pet.tempScaleMultiplier) ? pet.tempScaleMultiplier : 1));
      const now = Date.now();
      const pulse = 0.78 + 0.22 * Math.sin(now * 0.008);

      ctx.save();
      if (aura === 'purple_homing') {
        // I - 魔术师：紫色追踪光环（5s）
        ctx.globalAlpha = 0.24 * pulse;
        ctx.fillStyle = '#9333ea';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.72 * pulse;
        ctx.strokeStyle = '#d8b4fe';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'chariot_rainbow') {
        // VII - 战车：彩虹/金光无敌冲刺光环（4s）
        const hue = Math.floor((now * 0.36) % 360);
        ctx.globalAlpha = 0.26 * pulse;
        ctx.fillStyle = `hsl(${hue}, 92%, 62%)`;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.32, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'strength_aura') {
        // XI - 力量：肌肉/霸气气场（8s）
        ctx.globalAlpha = 0.22 * pulse;
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.12, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.65 * pulse;
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 2.5;
        const spikes = 8;
        const baseA = now * 0.004;
        ctx.beginPath();
        for (let i = 0; i <= spikes * 2; i += 1) {
          const ang = baseA + (i * Math.PI) / spikes;
          const rr = i % 2 === 0 ? r * 1.32 : r * 1.08;
          const px = cx + Math.cos(ang) * rr;
          const py = cy + Math.sin(ang) * rr;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      } else if (aura === 'devil_aura') {
        // XV - 恶魔：暗紫红邪气光环
        ctx.globalAlpha = 0.28 * pulse;
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.78 * pulse;
        ctx.strokeStyle = '#a21caf';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.3, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'sun_pulse') {
        // XIX - 太阳：金色柔和全屏脉冲光晕
        const wave = (now % 1100) / 1100;
        ctx.globalAlpha = Math.max(0.06, 0.34 * (1 - wave));
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1.2 + wave * 2.4), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = Math.max(0.08, 0.7 * (1 - wave));
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1.3 + wave * 2.8), 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'purple_repel') {
        // I - 魔术师？：紫色反重力磁极排斥光环（6s）
        const wave = (now % 900) / 900;
        ctx.globalAlpha = 0.22 * pulse;
        ctx.fillStyle = '#7e22ce';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = Math.max(0.15, 0.75 * (1 - wave));
        ctx.strokeStyle = '#c084fc';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1.15 + wave * 0.65), 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'pink_gentle') {
        // III - 女皇？：温和粉红光环（6s）
        ctx.globalAlpha = 0.24 * pulse;
        ctx.fillStyle = '#f9a8d4';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.62 * pulse;
        ctx.strokeStyle = '#fbcfe8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'golden_shimmer') {
        // VIII - 正义？：金色闪烁光环
        const twinkle = 0.55 + 0.45 * Math.sin(now * 0.02);
        ctx.globalAlpha = 0.24 * twinkle;
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.8 * twinkle;
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'dark_lightning') {
        // XV - 恶魔？：暗紫红闪电环绕
        ctx.globalAlpha = 0.26 * pulse;
        ctx.fillStyle = '#581c87';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.86;
        ctx.strokeStyle = '#f87171';
        ctx.lineWidth = 2;
        for (let b = 0; b < 4; b += 1) {
          const baseAng = now * 0.006 + (b * Math.PI) / 2;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(baseAng) * r * 0.9, cy + Math.sin(baseAng) * r * 0.9);
          ctx.lineTo(cx + Math.cos(baseAng + 0.25) * r * 1.38, cy + Math.sin(baseAng + 0.25) * r * 1.38);
          ctx.lineTo(cx + Math.cos(baseAng + 0.5) * r * 1.08, cy + Math.sin(baseAng + 0.5) * r * 1.08);
          ctx.stroke();
        }
      } else if (aura === 'toxic_gas') {
        // #0 毒气：浓绿毒雾扩散
        const wave = (now % 900) / 900;
        ctx.globalAlpha = 0.28 * pulse;
        ctx.fillStyle = '#22c55e';
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1.1 + wave * 0.45), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.55 * (1 - wave * 0.6);
        ctx.strokeStyle = '#86efac';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1.2 + wave * 0.65), 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'metallic_blue') {
        // #2 钢铁双蛋：金属蓝冷光
        ctx.globalAlpha = 0.25 * pulse;
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.78 * pulse;
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'heal_warm_ring') {
        // #5 生命全满：暖红+金光治愈环
        ctx.globalAlpha = 0.22 * pulse;
        ctx.fillStyle = '#fb7185';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.8 * pulse;
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.32, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'warm_red_ring') {
        // #7 生命上升：暖红光环
        ctx.globalAlpha = 0.22 * pulse;
        ctx.fillStyle = '#f87171';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.72 * pulse;
        ctx.strokeStyle = '#fca5a5';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.26, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'electric_sparks') {
        // #20 48小时能量！：周身黄色电流火花
        ctx.globalAlpha = 0.22 * pulse;
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.2;
        for (let b = 0; b < 5; b += 1) {
          const baseAng = now * 0.009 + (b * Math.PI * 2) / 5;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(baseAng) * r * 0.85, cy + Math.sin(baseAng) * r * 0.85);
          ctx.lineTo(cx + Math.cos(baseAng + 0.18) * r * 1.38, cy + Math.sin(baseAng + 0.18) * r * 1.38);
          ctx.lineTo(cx + Math.cos(baseAng + 0.34) * r * 1.05, cy + Math.sin(baseAng + 0.34) * r * 1.05);
          ctx.stroke();
        }
      } else if (aura === 'pheromone_mist') {
        // #24 费洛蒙：粉红爱心雾气
        ctx.globalAlpha = 0.24 * pulse;
        ctx.fillStyle = '#f472b6';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.72 * pulse;
        ctx.strokeStyle = '#fbcfe8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.34, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'percs_shield') {
        // #28 止痛药！：浅蓝半透明护盾光圈
        ctx.globalAlpha = 0.2 * pulse;
        ctx.fillStyle = '#7dd3fc';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.75;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.32, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'power_pill_flash') {
        // #36 大力丸！：蓝白高亮吃豆人无敌闪烁
        const isBlue = Math.floor(now / 110) % 2 === 0;
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = isBlue ? '#2563eb' : '#f8fafc';
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = isBlue ? '#93c5fd' : '#ffffff';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.32, 0, Math.PI * 2);
        ctx.stroke();
      } else if (aura === 'rainbow_sunshine') {
        // #45 漫步阳光！：七彩彩虹跑马灯闪烁
        const hue = Math.floor((now * 0.42) % 360);
        ctx.globalAlpha = 0.28 * pulse;
        ctx.fillStyle = `hsl(${hue}, 95%, 64%)`;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = `hsl(${(hue + 90) % 360}, 95%, 68%)`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.34, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    /**
     * 层 1B：药丸专属地面水渍/焦油滩（#26 柠檬派对鲜柠檬黄、#39 泻药深褐、#40 哪里不对…墨黑冒黑泡）：
     * 优先复用原版 Effect_016_BloodPool.png（BiggestBlood01..06）经离屏异色染色保留像素质感与边缘纹理，
     * 并扩大摊开铺地面积；无血泊贴图时（无头单测）安全回退多瓣/椭圆兜底。
     */
    _drawPillPuddles(puddles, assets = null) {
      if (!Array.isArray(puddles) || puddles.length === 0) return;
      const ctx = this.ctx;
      const now = Date.now();
      const bloodPoolImg =
        assets && isDrawableImage(assets.creepImage) && typeof ctx.drawImage === 'function'
          ? assets.creepImage
          : null;
      const creepAnm2 = assets && assets.creepAnm2 ? assets.creepAnm2 : null;

      for (let i = 0; i < puddles.length; i += 1) {
        const p = puddles[i];
        if (!p || !p.active) continue;
        const alpha = Number.isFinite(p.alpha) ? Math.min(1, Math.max(0, p.alpha)) : 1;
        if (alpha <= 0.01) continue;
        const tintSpec = PILL_PUDDLE_TINT_SPECS[p.kind] || PILL_PUDDLE_TINT_SPECS.lemon;
        const px = Math.round(p.x);
        const py = Math.round(p.y);
        const horseBoost = p.isHorse ? 1.12 : 1.0;
        const baseRadius = Math.max(20, Number.isFinite(p.radius) ? p.radius : 52);
        const expandedRx = Math.round(baseRadius * tintSpec.spreadScale * horseBoost);
        const expandedRy = Math.max(12, Math.round(expandedRx * 0.56));

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = alpha * 0.92;

        if (bloodPoolImg) {
          const variantIdx =
            Number.isSafeInteger(p.variant) && p.variant >= 0
              ? p.variant % BIGGEST_BLOOD_CROPS.length
              : i % BIGGEST_BLOOD_CROPS.length;
          const fallbackCrop = BIGGEST_BLOOD_CROPS[variantIdx] || tintSpec.defaultCrop;
          let crop = fallbackCrop;
          if (creepAnm2) {
            const cf = findFirstFrame(creepAnm2, fallbackCrop.anim || tintSpec.defaultAnim, ((p.ageMs || 0) / 1000) * 30);
            if (cf && cf.visible && cf.width > 0 && cf.height > 0) {
              crop = { xCrop: cf.xCrop, yCrop: cf.yCrop, width: cf.width, height: cf.height };
            }
          }

          const drawW = Math.max(96, Math.round(expandedRx * 2.15));
          const drawH = Math.max(58, Math.round(expandedRy * 2.15));
          const drawX = Math.round(px - drawW / 2);
          const drawY = Math.round(py - drawH / 2);
          const tintedTile = this._getTintedPuddleTile(bloodPoolImg, crop, tintSpec);

          if (tintedTile) {
            ctx.drawImage(tintedTile, 0, 0, crop.width, crop.height, drawX, drawY, drawW, drawH);
          } else {
            // 离屏像素染色不可用时的原版血泊图块滤镜染色兜底（仍保留原版边缘像素纹理）
            if (typeof ctx.filter === 'string') {
              ctx.filter =
                p.kind === 'lemon'
                  ? 'sepia(1) saturate(5) hue-rotate(16deg) brightness(1.45)'
                  : p.kind === 'brown_slip'
                    ? 'sepia(0.95) saturate(1.9) hue-rotate(-8deg) brightness(0.62)'
                    : 'grayscale(1) brightness(0.18) contrast(1.4)';
            }
            ctx.drawImage(bloodPoolImg, crop.xCrop, crop.yCrop, crop.width, crop.height, drawX, drawY, drawW, drawH);
            if (typeof ctx.filter === 'string') {
              ctx.filter = 'none';
            }
          }

          // #40 哪里不对…：在墨黑焦油滩表面叠加像素冒黑泡动效
          if (p.kind === 'black_tar') {
            for (let b = 0; b < 4; b += 1) {
              const phase = (now * 0.0022 + b * 0.25) % 1;
              const bx = px + Math.round(Math.cos(b * 1.9 + 0.5) * expandedRx * 0.5);
              const by = py + Math.round(Math.sin(b * 2.3) * expandedRy * 0.35) - Math.round(phase * 15);
              const br = Math.max(2, Math.round(4.5 * (1 - phase * 0.45)));
              ctx.fillStyle = '#0f172a';
              ctx.beginPath();
              ctx.arc(bx, by, br, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = '#64748b';
              ctx.lineWidth = 1;
              ctx.stroke();
            }
          }
          ctx.restore();
          continue;
        }

        // 无原版血泊素材兜底（供无头渲染单测保持清晰表现）
        const rx = Math.max(14, Math.round(expandedRx));
        const ry = Math.max(8, Math.round(rx * 0.48));
        ctx.globalAlpha = alpha * 0.86;
        if (p.kind === 'lemon') {
          ctx.fillStyle = '#facc15';
          ctx.beginPath();
          ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fef08a';
          ctx.beginPath();
          ctx.ellipse(px - rx * 0.22, py - ry * 0.16, rx * 0.48, ry * 0.42, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === 'brown_slip') {
          ctx.fillStyle = '#78350f';
          ctx.beginPath();
          ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#b45309';
          ctx.beginPath();
          ctx.ellipse(px + rx * 0.12, py - ry * 0.12, rx * 0.52, ry * 0.36, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === 'black_tar') {
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 2;
          ctx.stroke();
          for (let b = 0; b < 3; b += 1) {
            const phase = (now * 0.002 + b * 0.33) % 1;
            const bx = px + Math.round(Math.cos(b * 2.1) * rx * 0.45);
            const by = py - Math.round(phase * 14);
            const br = Math.max(2, Math.round(4 * (1 - phase * 0.5)));
            ctx.fillStyle = '#1e293b';
            ctx.beginPath();
            ctx.arc(bx, by, br, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#64748b';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    /**
     * 层 4B-2：药丸专属面部/头顶像素贴纸与状态标识（严格锚定 computePetVisualBounds 的 visualTopY 与 visualCenterY，
     * 渲染层压在糖梅本体与前层伴随物之上，根治大坐腾空/起跳/变大/倒立穿模）。
     */
    _drawPetOverlayBadge(pet, assets = null) {
      if (!pet || pet.visible === false || !pet.tempOverlayBadge) return;
      const badge = pet.tempOverlayBadge;
      const ctx = this.ctx;
      const bounds = computePetVisualBounds(pet);
      const overlayScale = Number.isFinite(pet.tempOverlayScale) && pet.tempOverlayScale > 0 ? pet.tempOverlayScale : 1;
      const scale = bounds.scale * overlayScale;
      const cx = Math.round(bounds.visualCenterX);
      const cy = Math.round(bounds.visualCenterY);
      const headY = Math.round(bounds.visualTopY);
      const now = Date.now();
      const bmfont = assets && assets.bmfont && typeof assets.bmfont.drawText === 'function' ? assets.bmfont : null;
      const paperImg = assets && assets.uiPromptRebirthImage ? assets.uiPromptRebirthImage : null;

      const drawMiniParchmentPlaque = (badgeKey, anchorX, anchorY, alphaVal = 0.96, tiltRad = PARCHMENT_TILT_RAD * 0.6) => {
        const layout = computeOverlayBadgeParchmentLayout(badgeKey, bmfont, overlayScale);
        const boxX = Math.round(-layout.boxW / 2);
        const boxY = Math.round(-layout.boxH / 2);
        ctx.save();
        ctx.globalAlpha *= alphaVal;
        ctx.imageSmoothingEnabled = false;
        ctx.translate(Math.round(anchorX), Math.round(anchorY));
        if (tiltRad) {
          ctx.rotate(tiltRad);
        }
        drawTornPaperNineSlice(ctx, paperImg, boxX, boxY, layout.boxW, layout.boxH);
        const tx = Math.round(-layout.textW / 2);
        const ty = Math.round(-layout.textH / 2);
        if (bmfont) {
          bmfont.drawText(ctx, layout.text, tx, ty, {
            scale: layout.textScale,
            color: layout.color,
            align: 'left',
            jitter: 'handwritten',
            seed: layout.seed,
          });
        } else {
          ctx.fillStyle = layout.color;
          ctx.font = `700 ${Math.max(10, Math.round(16 * layout.textScale))}px ${layout.fontStack}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(layout.text, 0, 0);
        }
        ctx.restore();
      };

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (badge === 'derp_face') {
        // #8 我嗑药了：滑稽呆滞歪眼 + 口水贴纸
        const eyeOff = Math.round(6 * scale);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(cx - eyeOff - 4, cy - 5, 8, 8);
        ctx.fillRect(cx + eyeOff - 4, cy - 3, 8, 8);
        ctx.fillStyle = '#111827';
        ctx.fillRect(cx - eyeOff - 3, cy - 4, 3, 3);
        ctx.fillRect(cx + eyeOff + 1, cy + 1, 3, 3);
        ctx.fillStyle = '#38bdf8';
        const droolH = 5 + Math.round(Math.sin(now * 0.008) * 2);
        ctx.fillRect(cx + 3, cy + 6, 3, droolH);
      } else if (badge === 'puberty_ahoge') {
        // #9 青春期：头顶像素呆毛
        const sway = Math.round(Math.sin(now * 0.01) * 2);
        ctx.strokeStyle = '#3b2416';
        ctx.lineWidth = Math.max(2, Math.round(1.5 * scale));
        ctx.beginPath();
        ctx.moveTo(cx, headY + 4);
        ctx.lineTo(cx + 4 + sway, headY - 12);
        ctx.lineTo(cx + 12 + sway, headY - 8);
        ctx.stroke();
      } else if (badge === 'gray_cloud') {
        // #17 幸运下降：头顶小灰乌云 + 细雨丝
        const floatY = headY - 14 + Math.round(Math.sin(now * 0.006) * 2);
        ctx.fillStyle = '#64748b';
        ctx.beginPath();
        ctx.arc(cx - 8, floatY, 7, 0, Math.PI * 2);
        ctx.arc(cx, floatY - 4, 9, 0, Math.PI * 2);
        ctx.arc(cx + 9, floatY, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#94a3b8';
        const dropPhase = (now % 500) / 500;
        ctx.fillRect(cx - 5, floatY + 6 + Math.round(dropPhase * 8), 2, 4);
        ctx.fillRect(cx + 4, floatY + 4 + Math.round(((dropPhase + 0.5) % 1) * 8), 2, 4);
      } else if (badge === 'dizzy_stars') {
        // #19 传送药丸落地懵圈旋转星星
        for (let k = 0; k < 3; k += 1) {
          const ang = now * 0.008 + (k * Math.PI * 2) / 3;
          const sx = cx + Math.round(Math.cos(ang) * 18);
          const sy = headY - 4 + Math.round(Math.sin(ang) * 6);
          ctx.fillStyle = '#fde047';
          ctx.fillRect(sx - 2, sy - 2, 5, 5);
        }
      } else if (badge === 'sonar_eyes') {
        // #23 洞悉万物！：双眼放金光
        const eyeOff = Math.round(5 * scale);
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(cx - eyeOff, cy - 3, 4, 0, Math.PI * 2);
        ctx.arc(cx + eyeOff, cy - 3, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (badge === 'amnesia_q') {
        // #25 失忆 / #31 ???：迷你原版羊皮纸小铭牌 + 原版游戏字体 ???（带轻微浮动）
        const floatY = headY - 18 + Math.round(Math.sin(now * 0.007) * 3);
        drawMiniParchmentPlaque('amnesia_q', cx, floatY, 0.96, PARCHMENT_TILT_RAD * 0.65);
      } else if (badge === 'blush') {
        // #26 柠檬派对：羞涩脸红
        ctx.fillStyle = 'rgba(244, 114, 182, 0.72)';
        ctx.fillRect(cx - 13, cy + 1, 7, 4);
        ctx.fillRect(cx + 6, cy + 1, 7, 4);
      } else if (badge === 'wizard_eyes') {
        // #27 你是巫师吗？：斗鸡眼晕眩态
        const spin = Math.round(Math.sin(now * 0.02) * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(cx - 10, cy - 5, 8, 8);
        ctx.fillRect(cx + 2, cy - 5, 8, 8);
        ctx.fillStyle = '#9333ea';
        ctx.fillRect(cx - 4 + spin, cy - 2, 3, 3);
        ctx.fillRect(cx + 2 - spin, cy - 2, 3, 3);
      } else if (badge === 'sleepy_zzz') {
        // #41 我好困…：迷你原版羊皮纸小铭牌 + 原版游戏字体 Zzz（轻柔上下漂浮）
        const floatWave = Math.sin(now * 0.0045);
        const driftX = Math.round(Math.sin(now * 0.0028) * 3);
        const alphaVal = 0.84 + 0.13 * (0.5 + 0.5 * floatWave);
        drawMiniParchmentPlaque('sleepy_zzz', cx + 18 + driftX, headY - 16 + Math.round(floatWave * 3.5), alphaVal, -PARCHMENT_TILT_RAD * 0.55);
      }
      ctx.restore();
    }

    /**
     * 层 4B：糖梅宝宝本体（优先原版 babyplum.png + .anm2 Q 弹果冻渲染；缺图回退像素占位圆）。
     */
    _drawPet(pet, assets, options = null) {
      if (!pet || pet.visible === false || !Number.isFinite(pet.x) || !Number.isFinite(pet.y)) return;

      this._drawPetTempAura(pet);

      const ctx = this.ctx;
      const baseScale = normalizeRenderScale(pet.scale);
      const tempScaleMult =
        Number.isFinite(pet.tempScaleMultiplier) && pet.tempScaleMultiplier > 0 ? pet.tempScaleMultiplier : 1;
      const scale = baseScale * tempScaleMult;
      const extraLift = Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;
      const pressScaleX =
        Number.isFinite(pet.pressScaleX) && pet.pressScaleX > 0 ? pet.pressScaleX : 1;
      const pressScaleY =
        Number.isFinite(pet.pressScaleY) && pet.pressScaleY > 0 ? pet.pressScaleY : 1;
      const petImage = (pet && pet.spriteImage) || (assets && assets.babyplumImage) || null;
      const hasBabyPlumSprite = Boolean(
        petImage && pet.anm2Frame && typeof ctx.drawImage === 'function'
      );

      if (hasBabyPlumSprite) {
        const f = pet.anm2Frame;
        if (f.visible) {
          const gx = Number.isFinite(pet.groundX) ? pet.groundX : pet.x;
          const gy = (Number.isFinite(pet.groundY) ? pet.groundY : pet.y + 28 * baseScale) - extraLift;
          const dpr = this.dpr;
          const snappedGx = Math.round(gx * dpr) / dpr;
          const snappedGy = Math.round(gy * dpr) / dpr;
          const spriteScale =
            Number.isFinite(f.spriteScale) && f.spriteScale > 0 ? f.spriteScale : 1;

          const tempAlpha =
            Number.isFinite(pet.tempAlpha) && pet.tempAlpha > 0 && pet.tempAlpha < 1 ? pet.tempAlpha : 1;
          const tempScaleXMult =
            Number.isFinite(pet.tempScaleXMultiplier) && pet.tempScaleXMultiplier > 0
              ? pet.tempScaleXMultiplier
              : 1;
          const tempScaleYMult =
            Number.isFinite(pet.tempScaleYMultiplier) && pet.tempScaleYMultiplier > 0
              ? pet.tempScaleYMultiplier
              : 1;
          const tempFlipY = Boolean(pet.tempFlipY);
          const tempSpinRad = Number.isFinite(pet.tempSpinRotationRad) ? pet.tempSpinRotationRad : 0;
          const shakeIntensity =
            Number.isFinite(pet.tempShakeIntensity) && pet.tempShakeIntensity > 0 ? pet.tempShakeIntensity : 0;
          const nowMs = Date.now();
          const shakeDx = shakeIntensity > 0 ? Math.round(Math.sin(nowMs * 0.09) * shakeIntensity) : 0;
          const shakeDy = shakeIntensity > 0 ? Math.round(Math.cos(nowMs * 0.11) * shakeIntensity * 0.5) : 0;

          ctx.save();
          ctx.imageSmoothingEnabled = false;
          if (tempAlpha < 1) {
            ctx.globalAlpha *= tempAlpha;
          }
          if (typeof ctx.filter === 'string' && pet.tempFilter) {
            if (pet.tempFilter === 'rainbow_cycle') {
              const hue = Math.floor((nowMs * 0.42) % 360);
              ctx.filter = `hue-rotate(${hue}deg) saturate(1.85) brightness(1.12)`;
            } else if (pet.tempFilter === 'pacman_flash') {
              const isBlue = Math.floor(nowMs / 110) % 2 === 0;
              ctx.filter = isBlue
                ? 'sepia(1) hue-rotate(190deg) saturate(3.2) brightness(1.25)'
                : 'brightness(1.75) contrast(1.25) saturate(0.2)';
            } else if (PET_TEMP_FILTER_MAP[pet.tempFilter]) {
              ctx.filter = PET_TEMP_FILTER_MAP[pet.tempFilter];
            }
          }
          const wobbleOffsetX = pet.tempWobble ? Math.round(Math.sin(nowMs * 0.02) * 4) : 0;
          const wobbleRotRad = pet.tempWobble ? Math.sin(nowMs * 0.014) * 0.14 : 0;
          ctx.translate(snappedGx + wobbleOffsetX + shakeDx, snappedGy + shakeDy);
          if (tempFlipY || tempSpinRad !== 0) {
            const centerOffsetY = -28 * scale;
            ctx.translate(0, centerOffsetY);
            if (tempSpinRad !== 0) {
              ctx.rotate(tempSpinRad);
            }
            if (tempFlipY) {
              ctx.scale(1, -1);
            }
            ctx.translate(0, -centerOffsetY);
          }
          if (wobbleRotRad !== 0) {
            ctx.rotate(wobbleRotRad);
          }
          const flipCombined =
            (Boolean(pet.facingFlipX) !== Boolean(f.microFlipX)) !== Boolean(pet.tempFlipX);
          if (flipCombined) {
            ctx.scale(-1, 1);
          }
          ctx.translate(f.xPosition * scale, f.yPosition * scale);
          if (f.rotation !== 0) {
            ctx.rotate((f.rotation * Math.PI) / 180);
          }
          ctx.scale(
            (f.xScale / 100) * scale * spriteScale * pressScaleX * tempScaleXMult,
            (f.yScale / 100) * scale * spriteScale * pressScaleY * tempScaleYMult
          );
          if (Number.isFinite(f.alphaTint) && f.alphaTint < 255) {
            ctx.globalAlpha *= Math.max(0, f.alphaTint / 255);
          }
          const pixelateLevel =
            Number.isFinite(pet.tempPixelateLevel) && pet.tempPixelateLevel > 1
              ? Math.min(16, Math.round(pet.tempPixelateLevel))
              : 0;
          if (pixelateLevel > 1 && typeof document !== 'undefined' && typeof document.createElement === 'function') {
            // #37 复古视觉：真低分辨率下采样马赛克像素化绘制
            const lowW = Math.max(4, Math.floor(f.width / Math.max(2, pixelateLevel * 0.5)));
            const lowH = Math.max(4, Math.floor(f.height / Math.max(2, pixelateLevel * 0.5)));
            if (!this._pixelateCanvas) {
              this._pixelateCanvas = document.createElement('canvas');
            }
            this._pixelateCanvas.width = lowW;
            this._pixelateCanvas.height = lowH;
            const pctx = this._pixelateCanvas.getContext('2d');
            if (pctx) {
              pctx.imageSmoothingEnabled = false;
              pctx.clearRect(0, 0, lowW, lowH);
              pctx.drawImage(petImage, f.xCrop, f.yCrop, f.width, f.height, 0, 0, lowW, lowH);
              ctx.drawImage(this._pixelateCanvas, 0, 0, lowW, lowH, -f.xPivot, -f.yPivot, f.width, f.height);
            } else {
              ctx.drawImage(petImage, f.xCrop, f.yCrop, f.width, f.height, -f.xPivot, -f.yPivot, f.width, f.height);
            }
          } else {
            ctx.drawImage(
              petImage,
              f.xCrop,
              f.yCrop,
              f.width,
              f.height,
              -f.xPivot,
              -f.yPivot,
              f.width,
              f.height
            );
          }

          // 身上跟随血迹贴层 & 受击红闪：复用离屏 canvas 以 source-atop 贴身裁切到糖梅不透明像素轮廓内（自然跟随位移/缩放/旋转/抖动，零悬空穿模）
          const hurtStainAlpha =
            Number.isFinite(pet.hurtStainAlpha) && pet.hurtStainAlpha > 0.01
              ? Math.min(1, Math.max(0, pet.hurtStainAlpha))
              : 0;
          const hurtFlashAlpha =
            Number.isFinite(pet.hurtFlashAlpha) && pet.hurtFlashAlpha > 0.01
              ? Math.min(1, Math.max(0, pet.hurtFlashAlpha))
              : 0;
          const bloodstainsImg =
            assets && isDrawableImage(assets.bloodstainsImage) ? assets.bloodstainsImage : null;
          if (
            (hurtStainAlpha > 0.01 && bloodstainsImg) ||
            hurtFlashAlpha > 0.01
          ) {
            if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
              if (!this._hurtStainCanvas) {
                this._hurtStainCanvas = document.createElement('canvas');
              }
              const cw = Math.max(1, Math.round(f.width));
              const ch = Math.max(1, Math.round(f.height));
              if (this._hurtStainCanvas.width !== cw) this._hurtStainCanvas.width = cw;
              if (this._hurtStainCanvas.height !== ch) this._hurtStainCanvas.height = ch;
              const sctx = this._hurtStainCanvas.getContext('2d');
              if (sctx && typeof sctx.drawImage === 'function') {
                sctx.save();
                sctx.imageSmoothingEnabled = false;
                sctx.globalCompositeOperation = 'source-over';
                sctx.globalAlpha = 1;
                sctx.clearRect(0, 0, cw, ch);
                // 1. 先绘制糖梅当前帧轮廓作为 source-atop 裁剪蒙版
                sctx.drawImage(petImage, f.xCrop, f.yCrop, f.width, f.height, 0, 0, cw, ch);
                // 2. source-atop 仅在糖梅不透明像素上绘制跟随血迹与受击闪红
                sctx.globalCompositeOperation = 'source-atop';
                if (hurtStainAlpha > 0.01 && bloodstainsImg) {
                  const bw = bloodstainsImg.naturalWidth || bloodstainsImg.width || 128;
                  const bh = bloodstainsImg.naturalHeight || bloodstainsImg.height || 192;
                  // effect_032_bloodstains.png 为 128×192（2×3 格 64×64 原版血迹图块）
                  const tileSize = bw >= 64 && bh >= 64 ? 64 : Math.min(bw, bh);
                  const cols = Math.max(1, Math.floor(bw / tileSize));
                  const rows = Math.max(1, Math.floor(bh / tileSize));
                  const tileW = Math.max(16, Math.floor(bw / cols));
                  const tileH = Math.max(16, Math.floor(bh / rows));
                  const variant = Number.isFinite(pet.hurtStainVariant) ? Math.abs(Math.floor(pet.hurtStainVariant)) : 0;
                  const col = variant % cols;
                  const row = Math.floor(variant / cols) % rows;
                  sctx.globalAlpha = hurtStainAlpha * 0.88;
                  sctx.drawImage(
                    bloodstainsImg,
                    col * tileW,
                    row * tileH,
                    tileW,
                    tileH,
                    Math.round(cw * 0.14),
                    Math.round(ch * 0.18),
                    Math.round(cw * 0.72),
                    Math.round(ch * 0.68)
                  );
                }
                if (hurtFlashAlpha > 0.01) {
                  sctx.globalAlpha = hurtFlashAlpha * 0.44;
                  sctx.fillStyle = '#ef4444';
                  sctx.fillRect(0, 0, cw, ch);
                }
                sctx.restore();
                ctx.drawImage(this._hurtStainCanvas, 0, 0, cw, ch, -f.xPivot, -f.yPivot, f.width, f.height);
              }
            }
          }
          ctx.restore();
        }
      } else {
        // 缺图或无头单测安全回退：纯色像素占位圆
        const pixelSize = Math.max(1, scale);
        const cols = PLACEHOLDER_GRID[0].length;
        const rows = PLACEHOLDER_GRID.length;
        const originX = Math.round(pet.x - (cols * pixelSize) / 2);
        const originY = Math.round(pet.y - extraLift - (rows * pixelSize) / 2);
        const tempScaleXMult =
          Number.isFinite(pet.tempScaleXMultiplier) && pet.tempScaleXMultiplier > 0
            ? pet.tempScaleXMultiplier
            : 1;
        const tempScaleYMult =
          Number.isFinite(pet.tempScaleYMultiplier) && pet.tempScaleYMultiplier > 0
            ? pet.tempScaleYMultiplier
            : 1;
        const effSx = pressScaleX * tempScaleXMult;
        const effSy = pressScaleY * tempScaleYMult;
        const hasPressScale = effSx !== 1 || effSy !== 1;

        if (hasPressScale) {
          ctx.save();
          ctx.translate(pet.x, pet.y - extraLift);
          ctx.scale(effSx, effSy);
          ctx.translate(-pet.x, -(pet.y - extraLift));
        }
        for (let r = 0; r < rows; r += 1) {
          const line = PLACEHOLDER_GRID[r];
          for (let c = 0; c < cols; c += 1) {
            const ch = line[c];
            if (ch === '.') continue;
            const color = PLACEHOLDER_PALETTE[ch];
            if (!color) continue;
            this._drawSnappedCell(originX, originY, c, r, pixelSize, pixelSize, color);
          }
        }
        if (hasPressScale) {
          ctx.restore();
        }
      }

      // 轻量视觉脉冲反馈（手势触发瞬间外扩光环；仅在 F9 调试 HUD 开启时渲染）
      const showGestureFeedback = Boolean(options && options.debugHudVisible);
      if (
        showGestureFeedback &&
        pet.feedback &&
        typeof pet.feedback.color === 'string' &&
        Number.isFinite(pet.feedback.progress)
      ) {
        const baseRadius = Number.isFinite(pet.bodyRadius) && pet.bodyRadius > 0 ? pet.bodyRadius : 24;
        const progress = Math.min(1, Math.max(0, pet.feedback.progress));
        const ringRadius = baseRadius + 4 + progress * 14;
        const prevAlpha = ctx.globalAlpha;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - progress);
        ctx.strokeStyle = pet.feedback.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pet.x, pet.y, ringRadius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        ctx.globalAlpha = prevAlpha;
      }
    }

    /**
     * 阴影层：垂直传送光柱底端地面光晕（严格锚定 groundX / groundY，置于宠物本体之下避免穿模）。
     */
    _drawTeleportBeamGlows(beams, assets) {
      if (!Array.isArray(beams) || beams.length === 0) return;
      const ctx = this.ctx;
      for (let i = 0; i < beams.length; i += 1) {
        const b = beams[i];
        if (!b || !Number.isFinite(b.groundX) || !Number.isFinite(b.groundY)) continue;
        const p = Math.min(1, Math.max(0, (b.ageMs || 0) / Math.max(1, b.durationMs || 420)));
        const fade = p < 0.2 ? p / 0.2 : Math.max(0, 1 - (p - 0.2) / 0.8);
        if (fade <= 0.01) continue;
        const theme = TELEPORT_BEAM_THEMES[b.theme] || TELEPORT_BEAM_THEMES.holy_white;
        const baseGlowR = b.shortBeam ? TELEPORT_BEAM_METRICS.shortGlowRadiusPx : TELEPORT_BEAM_METRICS.fullGlowRadiusPx;
        const rx = baseGlowR * (0.72 + 0.44 * Math.sin(p * Math.PI));
        const ry = rx * 0.38;
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        // 外层深色/高饱和晕圈，确保浅色壁纸亦有强对比度
        ctx.globalAlpha = fade * 0.52;
        ctx.fillStyle = theme.halo || theme.glow;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(Math.round(b.groundX), Math.round(b.groundY), rx * 1.18, ry * 1.18, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(Math.round(b.groundX), Math.round(b.groundY), rx * 1.18, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.globalAlpha = fade * 0.84;
        ctx.fillStyle = theme.main || theme.glow;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(Math.round(b.groundX), Math.round(b.groundY), rx, ry, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(Math.round(b.groundX), Math.round(b.groundY), rx, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.restore();
      }
    }

    /**
     * 紧邻 _drawPet 之后层：基于 crackthesky.png（8 帧天降光柱）+ effect_023_starflash.png（128×96 = 4×3 单帧 32×32）
     * 绘制高饱和高对比度垂直「咻」传送光柱；采用离屏像素/source-atop 着色并以 source-over 高不透明度绘制，
     * 避免被浅色壁纸或过强白光洗白，底端严格锚定 groundX / groundY。
     */
    _drawTeleportBeams(beams, viewport, assets) {
      if (!Array.isArray(beams) || beams.length === 0) return;
      const ctx = this.ctx;
      const canDraw = typeof ctx.drawImage === 'function';
      const beamImg = assets && isDrawableImage(assets.crackTheSkyImage) ? assets.crackTheSkyImage : null;
      const starFlashImg = assets && isDrawableImage(assets.starFlashImage) ? assets.starFlashImage : null;
      const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;

      for (let i = 0; i < beams.length; i += 1) {
        const b = beams[i];
        if (!b || !Number.isFinite(b.groundX) || !Number.isFinite(b.groundY)) continue;
        const duration = Math.max(120, b.durationMs || 420);
        const p = Math.min(1, Math.max(0, (b.ageMs || 0) / duration));
        const alpha = p < 0.16 ? p / 0.16 : p > 0.68 ? Math.max(0, 1 - (p - 0.68) / 0.32) : 1;
        if (alpha <= 0.01) continue;

        const theme = TELEPORT_BEAM_THEMES[b.theme] || TELEPORT_BEAM_THEMES.holy_white;
        const gx = Math.round(b.groundX);
        const gy = Math.round(b.groundY);
        const beamH = b.shortBeam
          ? Math.min(gy + 32, Math.max(180, Math.round(vh * 0.38)))
          : Math.max(gy + 48, Math.round(vh * 0.85));
        const widthPulse = p < 0.25 ? 0.62 + (p / 0.25) * 0.48 : Math.max(0.18, 1.1 - ((p - 0.25) / 0.75) * 0.92);

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalCompositeOperation = 'source-over';

        if (canDraw && beamImg) {
          const bw = beamImg.naturalWidth || beamImg.width || 256;
          const bh = beamImg.naturalHeight || beamImg.height || 256;
          // crackthesky.png 8 帧精灵表自适应切片（支持 8×1 横排或 4×2 网格）
          const cols = bw >= bh * 3 ? 8 : 4;
          const rows = cols === 8 ? 1 : 2;
          const frameW = Math.max(1, Math.floor(bw / cols));
          const frameH = Math.max(1, Math.floor(bh / rows));
          const frameIdx = Math.min(7, Math.floor(p * 8));
          const col = frameIdx % cols;
          const row = Math.floor(frameIdx / cols) % rows;
          const sx = col * frameW;
          const sy = row * frameH;
          const baseW = b.shortBeam ? TELEPORT_BEAM_METRICS.shortWidthPx : TELEPORT_BEAM_METRICS.fullWidthPx;
          const drawW = Math.max(8, Math.round(baseW * widthPulse));
          const drawH = beamH;
          const drawX = Math.round(gx - drawW / 2);
          const drawY = Math.round(gy - drawH);

          // 1. 克制的深色/同色高饱和外光晕（保证浅色壁纸高对比轮廓）
          const haloW = drawW + 10;
          ctx.globalAlpha = alpha * (theme.isHolyWhite ? 0.44 : 0.38);
          ctx.fillStyle = theme.halo || theme.outer;
          ctx.fillRect(Math.round(gx - haloW / 2), drawY, haloW, drawH);

          // 2. 离屏高饱和染色主体光柱（source-over 高不透明度，不洗白）
          const tintedBeam = this._getTintedBeamTile(beamImg, sx, sy, frameW, frameH, theme);
          ctx.globalAlpha = alpha * 0.96;
          if (tintedBeam) {
            ctx.drawImage(tintedBeam, 0, 0, frameW, frameH, drawX, drawY, drawW, drawH);
          } else {
            if (typeof ctx.filter === 'string' && theme.filter) {
              ctx.filter = theme.filter;
            }
            ctx.drawImage(beamImg, sx, sy, frameW, frameH, drawX, drawY, drawW, drawH);
            if (typeof ctx.filter === 'string') {
              ctx.filter = 'none';
            }
          }

          // 3. 极细同色核心高光（不压白主体色）
          const thinCoreW = Math.max(2, Math.round(drawW * 0.16));
          ctx.globalAlpha = alpha * (theme.isHolyWhite ? 0.55 : 0.34);
          ctx.fillStyle = theme.core || theme.main;
          ctx.fillRect(Math.round(gx - thinCoreW / 2), drawY, thinCoreW, drawH);
        } else {
          // 老用户未补全 crackthesky.png 时的三层高对比像素光柱回退
          const baseOuterW = b.shortBeam
            ? TELEPORT_BEAM_METRICS.fallbackShortWidthPx
            : TELEPORT_BEAM_METRICS.fallbackFullWidthPx;
          const outerW = Math.max(6, Math.round(baseOuterW * widthPulse));
          const haloW = outerW + 8;
          const innerW = Math.max(2, Math.round(outerW * 0.22));
          ctx.globalAlpha = alpha * 0.44;
          ctx.fillStyle = theme.halo || theme.outer;
          ctx.fillRect(Math.round(gx - haloW / 2), Math.round(gy - beamH), haloW, beamH);
          ctx.globalAlpha = alpha * 0.96;
          ctx.fillStyle = theme.main || theme.outer;
          ctx.fillRect(Math.round(gx - outerW / 2), Math.round(gy - beamH), outerW, beamH);
          ctx.globalAlpha = alpha * 0.5;
          ctx.fillStyle = theme.core || theme.main;
          ctx.fillRect(Math.round(gx - innerW / 2), Math.round(gy - beamH), innerW, beamH);
        }

        // 底端星闪：effect_023_starflash.png（128×96 = 4×3 共 12 帧）按进度精确裁切单个 32×32 帧，并同步染成同主题高饱和色
        if (canDraw && starFlashImg) {
          const starCrop = computeStarFlashFrameCrop(starFlashImg, p);
          const baseStar = b.shortBeam ? TELEPORT_BEAM_METRICS.shortStarScale : TELEPORT_BEAM_METRICS.fullStarScale;
          const starScale = baseStar * (0.65 + 0.5 * Math.sin(p * Math.PI));
          const dw = Math.max(8, Math.round(starCrop.sw * starScale));
          const dh = Math.max(8, Math.round(starCrop.sh * starScale));
          const starDrawX = Math.round(gx - dw / 2);
          const starDrawY = Math.round(gy - dh * 0.65);

          const tintedStar = this._getTintedBeamTile(
            starFlashImg,
            starCrop.sx,
            starCrop.sy,
            starCrop.sw,
            starCrop.sh,
            theme
          );
          ctx.globalAlpha = alpha * 0.96;
          if (tintedStar) {
            ctx.drawImage(tintedStar, 0, 0, starCrop.sw, starCrop.sh, starDrawX, starDrawY, dw, dh);
          } else {
            if (typeof ctx.filter === 'string') {
              ctx.filter = theme.filter || 'none';
            }
            ctx.drawImage(
              starFlashImg,
              starCrop.sx,
              starCrop.sy,
              starCrop.sw,
              starCrop.sh,
              starDrawX,
              starDrawY,
              dw,
              dh
            );
            if (typeof ctx.filter === 'string') {
              ctx.filter = 'none';
            }
          }
        }
        ctx.restore();
      }
    }

    /**
     * 居中 Giantbook 演出层（#16/#71 恶魔双角羊头整图；#4 女皇与 #59 倒女皇拆为上下双层同位叠绘：
     * 先居中绘上半区黑蓝边框底框，再将下半区白色像素字幕精确居中叠绘到底框内部）：
     * 短暂缩放弹入 + 轻微屏幕压暗闪光 + 平滑淡出（~1100–1300ms），100% 鼠标穿透，缺图静默跳过。
     */
    _drawGiantbookOverlay(giantbook, viewport, workArea, assets) {
      if (!giantbook || !giantbook.active || !giantbook.key) return;
      const images = assets && assets.giantbookImages ? assets.giantbookImages : null;
      const img = images ? images[giantbook.key] : null;
      if (!isDrawableImage(img)) return;
      const ctx = this.ctx;
      if (typeof ctx.drawImage !== 'function') return;

      const duration = Math.max(400, Number.isFinite(giantbook.durationMs) ? giantbook.durationMs : 1200);
      const elapsed = Math.max(0, Number.isFinite(giantbook.elapsedMs) ? giantbook.elapsedMs : 0);
      if (elapsed >= duration) return;
      const p = Math.min(1, elapsed / duration);

      // 弹入缩放曲线（0..0.18 快速放大弹入并微回弹 -> 0.18..0.72 稳态微扩张 -> 0.72..1.0 放大淡出）
      let zoom = 1;
      let alpha = 1;
      let backdropAlpha = 0;
      if (p < 0.18) {
        const t = p / 0.18;
        const easeOut = 1 - (1 - t) * (1 - t);
        zoom = 0.55 + easeOut * 0.57;
        alpha = Math.min(1, t * 1.4);
        backdropAlpha = Math.sin(t * Math.PI * 0.5) * 0.24;
      } else if (p < 0.26) {
        const t = (p - 0.18) / 0.08;
        zoom = 1.12 - t * 0.12;
        alpha = 1;
        backdropAlpha = 0.24 - t * 0.08;
      } else if (p < 0.72) {
        const t = (p - 0.26) / 0.46;
        zoom = 1.0 + t * 0.04;
        alpha = 1;
        backdropAlpha = 0.16 * (1 - t * 0.4);
      } else {
        const t = (p - 0.72) / 0.28;
        zoom = 1.04 + t * 0.1;
        alpha = Math.max(0, 1 - t);
        backdropAlpha = 0.1 * (1 - t);
      }

      const vw = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
      const vh = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 720;
      const cx =
        workArea && Number.isFinite(workArea.x) && Number.isFinite(workArea.width) && workArea.width > 0
          ? workArea.x + workArea.width / 2
          : vw / 2;
      const cy =
        workArea && Number.isFinite(workArea.y) && Number.isFinite(workArea.height) && workArea.height > 0
          ? workArea.y + workArea.height / 2
          : vh / 2;

      const natW = img.naturalWidth || img.width || 256;
      const natH = img.naturalHeight || img.height || 256;
      const baseScale = Math.min(1.75, Math.max(1.0, Math.min(vw, vh) / 480));
      const effScale = baseScale * zoom;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (backdropAlpha > 0.005) {
        ctx.fillStyle = `rgba(10, 6, 16, ${backdropAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, vw, vh);
      }
      ctx.globalAlpha = Math.min(1, Math.max(0, alpha));

      if (GIANTBOOK_DUAL_LAYER_KEY_SET.has(giantbook.key)) {
        const crops = this._getGiantbookDualLayerCrops(giantbook.key, img);
        const frameCrop = crops && crops.frame ? crops.frame : { sx: 0, sy: 0, sw: natW, sh: Math.floor(natH / 2) };
        const textCrop =
          crops && crops.text
            ? crops.text
            : { sx: 0, sy: Math.floor(natH / 2), sw: natW, sh: natH - Math.floor(natH / 2) };

        // 第一遍：居中绘制上半区黑蓝边框底框
        const frameDrawW = Math.max(2, Math.round(frameCrop.sw * effScale));
        const frameDrawH = Math.max(2, Math.round(frameCrop.sh * effScale));
        ctx.drawImage(
          img,
          frameCrop.sx,
          frameCrop.sy,
          frameCrop.sw,
          frameCrop.sh,
          Math.round(cx - frameDrawW / 2),
          Math.round(cy - frameDrawH / 2),
          frameDrawW,
          frameDrawH
        );

        // 第二遍：将下半区白色像素字幕精确居中叠绘到黑蓝底框内部（保持清晰像素采样，绝不越出底框）
        const maxTextW = Math.max(2, frameDrawW * 0.92);
        const maxTextH = Math.max(2, frameDrawH * 0.86);
        const rawTextW = textCrop.sw * effScale;
        const rawTextH = textCrop.sh * effScale;
        const fitRatio = Math.min(1, maxTextW / Math.max(1, rawTextW), maxTextH / Math.max(1, rawTextH));
        const textDrawW = Math.max(2, Math.round(rawTextW * fitRatio));
        const textDrawH = Math.max(2, Math.round(rawTextH * fitRatio));
        ctx.drawImage(
          img,
          textCrop.sx,
          textCrop.sy,
          textCrop.sw,
          textCrop.sh,
          Math.round(cx - textDrawW / 2),
          Math.round(cy - textDrawH / 2),
          textDrawW,
          textDrawH
        );
      } else {
        const drawW = Math.round(natW * effScale);
        const drawH = Math.round(natH * effScale);
        ctx.drawImage(
          img,
          0,
          0,
          natW,
          natH,
          Math.round(cx - drawW / 2),
          Math.round(cy - drawH / 2),
          drawW,
          drawH
        );
      }
      ctx.restore();
    }

    /**
     * 层 4D：双击桌宠唤出的以撒风小羊皮纸 3-Agent 看板（100% 纯鼠标穿透、有机微倾、16px 官中 BMFont、
     * 原版 11 帧 Adjustor1 手绘炭黑竖杠刻度条、高度随活跃条目按需动态伸缩）。
     */
    _drawAgentParchment(parchment, pet, viewport, workArea, assets) {
      if (!parchment || !parchment.visible) return;

      const ctx = this.ctx;
      const rawAgents = Array.isArray(parchment.agents) ? parchment.agents : [];
      const agents = rawAgents.filter((a) => a && typeof a === 'object');
      const loading = Boolean(parchment.loading && agents.length === 0);
      const bmfont = assets && assets.bmfont && typeof assets.bmfont.drawText === 'function' ? assets.bmfont : null;
      const optionsMenuImg = assets && assets.uiOptionsMenuImage ? assets.uiOptionsMenuImage : null;
      const adjustorFrames =
        (assets && assets.adjustor1Frames) ||
        (bmfontLib && bmfontLib.DEFAULT_ADJUSTOR1_FRAMES) ||
        null;

      const cardWidth = 340;
      const padX = 24;
      const padTop = 20;
      const padBottom = 18;
      const headerHeight = 28;
      const pctRowHeight = 24;
      const balanceRowHeight = 28;
      const agentHeaderHeight = 24;
      const agentGap = 9;

      let contentHeight = 0;
      if (loading || agents.length === 0) {
        contentHeight = 26;
      } else {
        for (let i = 0; i < agents.length; i += 1) {
          const rawLines = Array.isArray(agents[i].lines) ? agents[i].lines : [];
          const validLines = rawLines.filter((l) => l && typeof l === 'object');
          contentHeight += agentHeaderHeight;
          for (let k = 0; k < validLines.length; k += 1) {
            const hasPct = typeof validLines[k].pct === 'number' && Number.isFinite(validLines[k].pct);
            contentHeight += hasPct ? pctRowHeight : balanceRowHeight;
          }
          if (i < agents.length - 1) contentHeight += agentGap;
        }
      }

      const cardHeight = Math.max(82, padTop + headerHeight + contentHeight + padBottom);
      const rect = computeParchmentRect(pet, cardWidth, cardHeight, viewport, workArea);
      const x = rect.x;
      const y = rect.y;

      const fallbackFont = '"IsaacPixelCJK", "Microsoft YaHei UI", "PingFang SC", sans-serif';
      const drawInkText = (text, tx, ty, opts = {}) => {
        const str = text === null || text === undefined ? '' : String(text);
        if (str.length === 0) return;
        const scale = Number.isFinite(opts.scale) ? opts.scale : 0.82;
        const color = opts.color || INK_PRIMARY;
        const align = opts.align || 'left';
        const jitter = opts.jitter || 'subtle';
        const seed = opts.seed !== undefined ? opts.seed : str;

        if (bmfont) {
          bmfont.drawText(ctx, str, tx, ty, { scale, color, align, jitter, seed });
          return;
        }
        ctx.save();
        ctx.font = `700 ${Math.max(10, Math.round(16 * scale))}px ${fallbackFont}`;
        ctx.fillStyle = color;
        ctx.textAlign = align;
        ctx.textBaseline = 'top';
        ctx.fillText(str, Math.round(tx), Math.round(ty));
        ctx.restore();
      };

      const drawAdjustor = (pct, bx, by, bw, bh) => {
        const level =
          bmfontLib && typeof bmfontLib.mapPercentToAdjustorLevel === 'function'
            ? bmfontLib.mapPercentToAdjustorLevel(pct)
            : Math.min(10, Math.max(0, Math.round((pct / 100) * 10)));
        if (bmfontLib && typeof bmfontLib.drawAdjustor1Bar === 'function') {
          bmfontLib.drawAdjustor1Bar(ctx, optionsMenuImg, level, bx, by, bw, bh, {
            frames: adjustorFrames,
            activeColor: INK_PRIMARY,
          });
          return;
        }
        const step = bw / 10;
        for (let t = 0; t < 10; t += 1) {
          ctx.fillStyle = t < level ? INK_PRIMARY : 'rgba(90, 78, 70, 0.28)';
          ctx.fillRect(Math.round(bx + t * step + 1), Math.round(by + 1), Math.max(2, Math.floor(step * 0.5)), bh - 2);
        }
      };

      ctx.save();
      try {
        ctx.globalAlpha = 0.96;
        ctx.imageSmoothingEnabled = false;

        // 整体轻微有机倾角（-1.8°），围绕纸面中心旋转并保持硬边像素质感
        const cx = Math.round(x + cardWidth / 2);
        const cyCenter = Math.round(y + cardHeight / 2);
        ctx.translate(cx, cyCenter);
        ctx.rotate(PARCHMENT_TILT_RAD);
        ctx.translate(-cx, -cyCenter);

        const paperImg = assets && assets.uiPromptRebirthImage ? assets.uiPromptRebirthImage : null;
        drawTornPaperNineSlice(ctx, paperImg, x, y, cardWidth, cardHeight);

        // 顶部居中图钉（charactermenubg.png (480,0,32,32)）
        const pinImg = assets && assets.uiCharacterMenuBgImage ? assets.uiCharacterMenuBgImage : null;
        const pinDrawable =
          isDrawableImage(pinImg) &&
          (typeof pinImg.naturalWidth !== 'number' || pinImg.naturalWidth >= 512) &&
          (typeof pinImg.naturalHeight !== 'number' || pinImg.naturalHeight >= 32);
        if (pinDrawable && typeof ctx.drawImage === 'function') {
          try {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(pinImg, 480, 0, 32, 32, Math.round(x + cardWidth / 2 - 10), Math.round(y - 7), 20, 20);
          } catch (_err) {
            /* 忽略图钉破损图异常 */
          }
        }

        // 手写主标题（handwritten 微歪）
        let cy = y + padTop;
        drawInkText('活跃 AGENT 看板', x + padX, cy, {
          scale: 0.94,
          color: INK_PRIMARY,
          jitter: 'handwritten',
          seed: 'parchment-title',
        });

        // 柔和炭笔手绘分隔线
        cy += 22;
        ctx.strokeStyle = 'rgba(43, 36, 32, 0.32)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x + padX, Math.round(cy) + 0.5);
        ctx.lineTo(x + cardWidth - padX, Math.round(cy) + 0.5);
        ctx.stroke();
        cy += 7;

        if (loading) {
          drawInkText('正在读取活跃额度...', x + padX, cy, {
            scale: 0.78,
            color: INK_SECONDARY,
            jitter: 'subtle',
            seed: 'parchment-loading',
          });
        } else if (agents.length === 0) {
          drawInkText('当前无活跃 Agent', x + padX, cy, {
            scale: 0.78,
            color: INK_SECONDARY,
            jitter: 'subtle',
            seed: 'parchment-empty',
          });
        } else {
          const innerW = cardWidth - padX * 2;
          for (let i = 0; i < agents.length; i += 1) {
            const agent = agents[i];
            const lines = (Array.isArray(agent.lines) ? agent.lines : []).filter(
              (l) => l && typeof l === 'object'
            );

            // 活跃 Agent 标题（暗红炭墨 + 像素方标）
            ctx.fillStyle = INK_ACCENT;
            ctx.fillRect(Math.round(x + padX), Math.round(cy + 6), 6, 6);
            drawInkText(String(agent.name || agent.id || ''), x + padX + 11, cy, {
              scale: 0.88,
              color: INK_ACCENT,
              jitter: 'handwritten',
              seed: `agent:${agent.id || i}`,
            });
            cy += agentHeaderHeight;

            for (let k = 0; k < lines.length; k += 1) {
              const line = lines[k];
              const label = String(line.label || '');
              const valueText = String(line.valueText || '');
              const resetText =
                typeof line.resetText === 'string' && line.resetText.length > 0 ? line.resetText : '';
              const hasPct = typeof line.pct === 'number' && Number.isFinite(line.pct);

              if (hasPct) {
                drawInkText(label, x + padX + 2, cy + 1, {
                  scale: 0.72,
                  color: INK_SECONDARY,
                  jitter: 'subtle',
                  seed: `lbl:${i}:${k}`,
                });

                // 原版 11 帧 Adjustor1 手绘炭黑竖杠刻度条（替代现代绿色平直进度条）
                const barW = 64;
                const barH = 16;
                const barX = x + padX + 118;
                const barY = cy + 3;
                drawAdjustor(line.pct, barX, barY, barW, barH);

                const rightText = resetText ? `${valueText} ${resetText}` : valueText;
                drawInkText(rightText, x + padX + innerW, cy + 1, {
                  scale: 0.72,
                  color: INK_PRIMARY,
                  align: 'right',
                  jitter: 'subtle',
                  seed: `val:${i}:${k}`,
                });
                cy += pctRowHeight;
              } else {
                // 余额类条目（如 DeepSeek Harness CNY 12.34）：直接以裸墨大字清晰展示
                drawInkText(label, x + padX + 2, cy + 4, {
                  scale: 0.76,
                  color: INK_SECONDARY,
                  jitter: 'subtle',
                  seed: `bal-lbl:${i}:${k}`,
                });
                const rightText = resetText ? `${valueText} ${resetText}` : valueText;
                drawInkText(rightText, x + padX + innerW, cy + 1, {
                  scale: 0.96,
                  color: INK_PRIMARY,
                  align: 'right',
                  jitter: 'subtle',
                  seed: `bal-val:${i}:${k}`,
                });
                cy += balanceRowHeight;
              }
            }

            if (i < agents.length - 1) {
              cy += 2;
              ctx.strokeStyle = 'rgba(43, 36, 32, 0.2)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(x + padX, Math.round(cy) + 0.5);
              ctx.lineTo(x + cardWidth - padX, Math.round(cy) + 0.5);
              ctx.stroke();
              cy += agentGap - 2;
            }
          }
        }
      } finally {
        ctx.restore();
      }
    }

    /**
     * 层 4C：头顶羊皮纸风像素短提示（整点如 HH:00、久坐如 动一动~、「幸运 +1」以及「+ [道具图标] [道具官中]」，自动平滑淡出，100% 鼠标穿透）。
     */
    _drawReminderHint(reminderHint, pet, viewport, workArea, assets, options = null) {
      if (!reminderHint || !reminderHint.active) return;
      const hasItemIcon = Boolean(reminderHint.itemIcon && typeof reminderHint.itemIcon === 'object');
      if (!hasItemIcon && !reminderHint.text) return;
      const alpha = Number.isFinite(reminderHint.alpha) ? Math.min(1, Math.max(0, reminderHint.alpha)) : 0;
      if (alpha <= 0.01) return;

      const ctx = this.ctx;
      const bmfont = assets && assets.bmfont && typeof assets.bmfont.drawText === 'function' ? assets.bmfont : null;
      const extraLiftY =
        options && typeof options.extraLiftY === 'number' && Number.isFinite(options.extraLiftY)
          ? Math.max(0, options.extraLiftY)
          : 0;

      if (hasItemIcon) {
        const layout = computeItemUnlockBannerLayout(reminderHint, bmfont);
        const rect = computeReminderHintRect(pet, layout.boxW, layout.boxH, viewport, workArea, {
          extraLiftY,
        });
        const x = rect.x;
        const y = rect.y;
        const iconMeta = reminderHint.itemIcon;
        const atlasImg = assets && isDrawableImage(assets.itemsAtlasImage) ? assets.itemsAtlasImage : null;
        const canDrawAtlas = Boolean(
          atlasImg &&
            typeof ctx.drawImage === 'function' &&
            Number.isFinite(iconMeta.atlasX) &&
            Number.isFinite(iconMeta.atlasY) &&
            Number.isFinite(iconMeta.width) &&
            iconMeta.width > 0 &&
            Number.isFinite(iconMeta.height) &&
            iconMeta.height > 0
        );

        const drawPart = (str, tx, ty, seed, color = INK_PRIMARY) => {
          if (!str) return;
          if (bmfont) {
            bmfont.drawText(ctx, str, tx, ty, {
              scale: layout.textScale,
              color,
              align: 'left',
              jitter: 'handwritten',
              seed,
            });
            return;
          }
          ctx.font = '700 13px "IsaacPixelCJK", "Microsoft YaHei UI", sans-serif';
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(str, Math.round(tx), Math.round(ty) + 1);
        };

        ctx.save();
        try {
          ctx.globalAlpha = alpha * 0.96;
          ctx.imageSmoothingEnabled = false;

          // 复用「幸运+1」同款像素风羊皮纸标签样式
          ctx.fillStyle = 'rgba(43, 36, 32, 0.28)';
          ctx.fillRect(x + 2, y + 2, layout.boxW, layout.boxH);

          ctx.fillStyle = '#e8dccb';
          ctx.fillRect(x, y, layout.boxW, layout.boxH);

          ctx.strokeStyle = INK_PRIMARY;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, y + 1, layout.boxW - 2, layout.boxH - 2);

          if (extraLiftY <= 0) {
            const tipX = Math.round(x + layout.boxW / 2);
            if (rect.placement === 'bottom') {
              ctx.fillStyle = INK_PRIMARY;
              ctx.fillRect(tipX - 3, y - 2, 6, 2);
              ctx.fillRect(tipX - 1, y - 4, 2, 2);
              ctx.fillStyle = '#e8dccb';
              ctx.fillRect(tipX - 2, y - 1, 4, 2);
            } else {
              ctx.fillStyle = INK_PRIMARY;
              ctx.fillRect(tipX - 3, y + layout.boxH, 6, 2);
              ctx.fillRect(tipX - 1, y + layout.boxH + 2, 2, 2);
              ctx.fillStyle = '#e8dccb';
              ctx.fillRect(tipX - 2, y + layout.boxH - 1, 4, 2);
            }
          }

          let cursorX = Math.round(x + (layout.boxW - layout.contentW) / 2);
          const itemId = Number.isSafeInteger(Number(iconMeta.id)) ? Number(iconMeta.id) : 0;

          // 1. 前缀 "+" 或 "-"（移除道具用暗红突出）
          const prefixY = Math.round(y + (layout.boxH - layout.prefixH) / 2);
          const prefixColor = layout.prefixStr === '-' ? '#991b1b' : INK_PRIMARY;
          drawPart(layout.prefixStr, cursorX, prefixY, `item-bn-p:${itemId}`, prefixColor);
          cursorX += layout.prefixW + layout.gapPrefixIcon;

          // 2. 道具图标（优先 items_atlas.png 锐利裁切，缺图时像素金星徽章兜底）
          const iconY = Math.round(y + (layout.boxH - layout.iconSize) / 2);
          if (canDrawAtlas) {
            ctx.drawImage(
              atlasImg,
              iconMeta.atlasX,
              iconMeta.atlasY,
              iconMeta.width,
              iconMeta.height,
              cursorX,
              iconY,
              layout.iconSize,
              layout.iconSize
            );
          } else {
            ctx.fillStyle = '#b47412';
            ctx.fillRect(cursorX + 2, iconY + 2, layout.iconSize - 4, layout.iconSize - 4);
            ctx.fillStyle = '#fef08a';
            ctx.fillRect(cursorX + 5, iconY + 5, layout.iconSize - 10, layout.iconSize - 10);
          }
          cursorX += layout.iconSize + layout.gapIconName;

          // 3. 道具官中名称
          const nameY = Math.round(y + (layout.boxH - layout.nameH) / 2);
          drawPart(layout.nameStr, cursorX, nameY, `item-bn-n:${itemId}`);
        } finally {
          ctx.restore();
        }
        return;
      }

      const text = String(reminderHint.text);
      const layout = computeReminderHintTextLayout(text, bmfont, { viewport, workArea });
      const boxW = layout.boxW;
      const boxH = layout.boxH;
      const rect = computeReminderHintRect(pet, boxW, boxH, viewport, workArea);
      const x = rect.x;
      const y = rect.y;

      ctx.save();
      try {
        ctx.globalAlpha = alpha * 0.96;
        ctx.imageSmoothingEnabled = false;

        // 像素风微倾羊皮纸标签（动态宽高包裹全部文字，无弹窗、不抢焦点、不越界）
        ctx.fillStyle = 'rgba(43, 36, 32, 0.28)';
        ctx.fillRect(x + 2, y + 2, boxW, boxH);

        ctx.fillStyle = '#e8dccb';
        ctx.fillRect(x, y, boxW, boxH);

        ctx.strokeStyle = INK_PRIMARY;
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, boxW - 2, boxH - 2);

        // 小尖角像素指向糖梅宝宝（顶部展示时向下指，翻转至底部展示时向上指）
        const tipX = Math.round(x + boxW / 2);
        if (rect.placement === 'bottom') {
          ctx.fillStyle = INK_PRIMARY;
          ctx.fillRect(tipX - 3, y - 2, 6, 2);
          ctx.fillRect(tipX - 1, y - 4, 2, 2);
          ctx.fillStyle = '#e8dccb';
          ctx.fillRect(tipX - 2, y - 1, 4, 2);
        } else {
          ctx.fillStyle = INK_PRIMARY;
          ctx.fillRect(tipX - 3, y + boxH, 6, 2);
          ctx.fillRect(tipX - 1, y + boxH + 2, 2, 2);
          ctx.fillStyle = '#e8dccb';
          ctx.fillRect(tipX - 2, y + boxH - 1, 4, 2);
        }

        let curY = Math.round(y + (boxH - layout.totalTextH) / 2);
        for (let i = 0; i < layout.lineMetrics.length; i += 1) {
          const line = layout.lineMetrics[i];
          if (bmfont) {
            bmfont.drawText(ctx, line.text, tipX, curY, {
              scale: layout.textScale,
              color: INK_PRIMARY,
              align: 'center',
              jitter: 'handwritten',
              seed: line.seed,
            });
          } else {
            ctx.font = '700 13px "IsaacPixelCJK", "Microsoft YaHei UI", sans-serif';
            ctx.fillStyle = INK_PRIMARY;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(line.text, tipX, curY + 1);
          }
          curY += line.height + layout.lineGap;
        }
      } finally {
        ctx.restore();
      }
    }

    /**
     * 逐帧渲染：清屏 → 地面红血泊 → 泪弹与宠物地面阴影 → 泪弹与水花 → 糖梅宝宝本体 → 轻提醒提示 → 穿透小羊皮纸 → 调试 HUD。
     */
    render(frame, debugHud = null) {
      this.clear();

      if (!frame || typeof frame !== 'object') return;

      const petScale = frame.pet && Number.isFinite(frame.pet.scale) ? frame.pet.scale : 2;
      const assets = frame.assets && typeof frame.assets === 'object' ? frame.assets : null;

      // 1. 地面红血泊、药丸水渍/焦油滩（异色 Effect_016_BloodPool.png）与爆炸焦痕（最底）
      if (frame.fx && frame.fx.stains) {
        this._drawWaterStains(frame.fx.stains, petScale, assets);
      }
      if (frame.fx && frame.fx.pillPuddles) {
        this._drawPillPuddles(frame.fx.pillPuddles, assets);
      }
      if (frame.fx && frame.fx.bombCraters) {
        this._drawBombCraters(frame.fx.bombCraters, assets);
      }

      // 2. 地面阴影（泪弹阴影 + 宠物阴影）
      if (frame.fx && frame.fx.bullets) {
        this._drawBulletShadows(frame.fx.bullets, assets);
      }
      if (frame.pet) {
        this._drawPetShadow(frame.pet, assets);
      }
      if (frame.fx && frame.fx.teleportBeams) {
        this._drawTeleportBeamGlows(frame.fx.teleportBeams, assets);
      }
      if (frame.fx && frame.fx.cardShockwaves) {
        this._drawCardShockwaves(frame.fx.cardShockwaves, petScale);
      }

      // 3. 泪弹本体、落地/撞边水花与像素烟雾
      if (frame.fx && typeof frame.fx === 'object') {
        if (frame.fx.bullets) {
          this._drawBullets(frame.fx.bullets, petScale, assets);
        }
        if (frame.fx.splashes) {
          this._drawSplashes(frame.fx.splashes, petScale, assets);
        }
        if (frame.fx.smokes) {
          this._drawSmokes(frame.fx.smokes, petScale);
        }
      }

      const debugHudVisible =
        Boolean(debugHud && typeof debugHud.isVisible === 'function' && debugHud.isVisible()) ||
        Boolean(frame.debugHudVisible);

      // 4. 实体交互层：拾取物 → 后层伴随物(back) → 红笑脸炸弹 → 溜溜笛 → 糖梅本体 → 前层伴随物(front) → 头顶徽章与面部贴纸 → 传送光柱/粒子/横幅
      if (frame.coins && Array.isArray(frame.coins)) {
        this._drawCoins(frame.coins, assets);
      }
      if (frame.fx && frame.fx.coinFx) {
        this._drawCoinFx(frame.fx.coinFx, assets);
      }
      if (frame.cards && Array.isArray(frame.cards)) {
        this._drawCards(frame.cards, assets);
      }
      if (frame.pills && Array.isArray(frame.pills)) {
        this._drawPills(frame.pills, assets);
      }
      if (frame.specialDrops && Array.isArray(frame.specialDrops)) {
        this._drawSpecialDrops(frame.specialDrops, assets);
      }
      if (frame.companions && Array.isArray(frame.companions)) {
        this._drawCompanions(frame.companions, assets, { layer: 'back', pet: frame.pet });
      }
      if (frame.fx && frame.fx.bombs) {
        this._drawBombs(frame.fx.bombs, assets);
      }
      if (frame.flute && frame.flute.visible) {
        this._drawFlute(frame.flute, assets);
      }
      if (frame.pet) {
        this._drawPet(frame.pet, assets, { debugHudVisible });
      }
      if (frame.companions && Array.isArray(frame.companions)) {
        this._drawCompanions(frame.companions, assets, { layer: 'front', pet: frame.pet });
      }
      if (frame.pet) {
        this._drawPetOverlayBadge(frame.pet, assets);
      }
      if (frame.fx && frame.fx.teleportBeams) {
        this._drawTeleportBeams(frame.fx.teleportBeams, frame.viewport, assets);
      }
      if (frame.fx && frame.fx.cardParticles) {
        this._drawCardParticles(frame.fx.cardParticles);
      }
      if (frame.fx && frame.fx.pillParticles) {
        this._drawCardParticles(frame.fx.pillParticles);
      }
      if (frame.fx && frame.fx.bombExplosions) {
        this._drawBombExplosions(frame.fx.bombExplosions, assets);
      }
      const hasPrimaryBanner = Boolean(
        (frame.pillBanner && frame.pillBanner.active) || (frame.cardBanner && frame.cardBanner.active)
      );
      if (frame.pillBanner && frame.pillBanner.active) {
        this._drawPillBanner(frame.pillBanner, frame.pet, frame.viewport, frame.workArea, assets);
      } else if (frame.cardBanner && frame.cardBanner.active) {
        this._drawCardBanner(frame.cardBanner, frame.pet, frame.viewport, frame.workArea, assets);
      }
      if (frame.reminderHint && frame.reminderHint.active) {
        if (!hasPrimaryBanner) {
          this._drawReminderHint(frame.reminderHint, frame.pet, frame.viewport, frame.workArea, assets);
        } else if (frame.reminderHint.type === 'item_unlock' && frame.reminderHint.itemIcon) {
          this._drawReminderHint(frame.reminderHint, frame.pet, frame.viewport, frame.workArea, assets, {
            extraLiftY: 58,
          });
        }
      }
      if (frame.parchment && frame.parchment.visible) {
        this._drawAgentParchment(frame.parchment, frame.pet, frame.viewport, frame.workArea, assets);
      }
      if (frame.fx && frame.fx.giantbook && frame.fx.giantbook.active) {
        this._drawGiantbookOverlay(frame.fx.giantbook, frame.viewport, frame.workArea, assets);
      }

      // 5. F9 调试 HUD（最顶）
      if (
        debugHud &&
        typeof debugHud.isVisible === 'function' &&
        debugHud.isVisible() &&
        typeof debugHud.render === 'function'
      ) {
        this.ctx.save();
        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.ctx.imageSmoothingEnabled = false;
        debugHud.render(this.ctx, frame);
        this.ctx.restore();
      }
    }
  }

  return {
    Renderer,
    PLACEHOLDER_GRID,
    PICKUP_HOVER_LIFT_Y,
    PICKUP_HOVER_SCALE,
    FLY_ORBITAL_DARK_FILTER,
    BLUE_SPIDER_TINT_FILTER,
    BLUE_SPIDER_RENDER_SCALE,
    ISAAC_GAME_FONT_STACK,
    PET_TEMP_FILTER_MAP,
    computePetVisualBounds,
    computeOverlayBadgeTopClearance,
    resolveCompanionRenderLayer,
    resolveGiantbookDualLayerCrops,
    bakeTintedBloodPoolTile,
    bakeTintedBeamTile,
    computeStarFlashFrameCrop,
    computeOverlayBadgeParchmentLayout,
    computeParchmentRect,
    computeReminderHintRect,
    computeReminderHintTextLayout,
    resolveCardBannerNewBadgeText,
    computeCardBannerLayout,
    computePillBannerLayout,
    computePillRenderMetrics,
    computeSpecialDropRenderMetrics,
    computeItemUnlockBannerLayout,
    TELEPORT_BEAM_THEMES,
    TELEPORT_BEAM_METRICS,
    GIANTBOOK_DUAL_LAYER_KEYS,
    GIANTBOOK_DUAL_LAYER_DEFAULT_CROPS,
    PILL_PUDDLE_TINT_SPECS,
    BIGGEST_BLOOD_CROPS,
  };
});
