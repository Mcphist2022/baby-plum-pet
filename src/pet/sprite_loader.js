/**
 * 糖梅宝宝桌宠 · 原版 .anm2 动画解析器、4 套换肤与内存精灵加载器（M3 提前落地 + M5 4 套皮肤与方案 A）
 *
 * 单一职责：
 *   - 纯 JS 解析《以撒的结合》.anm2 XML（FPS、Spritesheets、Events、Animations、
 *     LayerAnimation 逐帧属性与 Triggers），强制以 FrameNum 与图层实际 Delay 合计为准，
 *     规避 Attack3（Root Delay=40 vs FrameNum=30）、Poof（8 vs 12）、Creep（4 vs 22）等已知瑕疵。
 *   - 支持 30 FPS 关键帧插值采样（Interpolated="true"）与精准 Trigger 跨帧检测。
 *   - 支持 4 套皮肤（classic / delirium / fruity / delirium_fruity）启动期一次性预加载进内存（运行期零读盘）；
 *     任一皮肤缺图自动安全回退 classic，全缺时回退像素占位圆。
 *   - 甜甜糖梅宝方案 A（fruity / delirium_fruity）：
 *       · 自有动作（Idle → Fly；BOUNCE → AttackStart/AttackBackStart/AttackLoop/AttackBackLoop/AttackEnd/AttackBackEnd）
 *         播放 003.225_fruity plum.anm2 原版跟班帧，并对齐 Boss 1x 地面中心基准；
 *       · 缺失招式（Attack1 / Attack2 / Leave / Descend / Death / Appear）复用跟班自身 Fly/AttackLoop 裁切，
 *         位移、果冻形变曲线（XPosition/YPosition/XScale/YScale/Rotation/AlphaTint）与 Triggers 采样自 Boss 908 同名动画。
 *
 * 禁止：
 *   - 运行期严禁访问 fs / fetch / 动态加载新文件；不直接操作 Canvas；不包含业务状态机逻辑。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.SpriteLoader = api.SpriteLoader;
    root.BabyPlum.parseAnm2Xml = api.parseAnm2Xml;
    root.BabyPlum.sampleAnm2Animation = api.sampleAnm2Animation;
    root.BabyPlum.sampleAnm2Layers = api.sampleAnm2Layers;
    root.BabyPlum.sampleSkinFrameFromData = api.sampleSkinFrameFromData;
    root.BabyPlum.collectAnm2Triggers = api.collectAnm2Triggers;
    root.BabyPlum.DEFAULT_SKINS_MANIFEST = api.DEFAULT_SKINS_MANIFEST;
    root.BabyPlum.normalizeSkinsManifest = api.normalizeSkinsManifest;
    root.BabyPlum.clampTint = api.clampTint;
    root.BabyPlum.normalizeTearTheme = api.normalizeTearTheme;
    root.BabyPlum.IDLE_MICRO_EXPRESSIONS = api.IDLE_MICRO_EXPRESSIONS;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BOSS_REST_CENTER_Y = -28;
  const FAMILIAR_REST_CENTER_Y = -16;
  const BOSS_BOUNCE_WINDUP_TICKS = 30;
  const FAMILIAR_ATTACK_START_TICKS = 18;
  const VALID_TEAR_THEMES = Object.freeze(['red', 'white', 'purple']);

  /**
   * 4 套皮肤待机随机微表情真实帧映射表（全部严格取自各皮肤自身真实精灵图集，零跨皮肤硬拼）：
   *   - boss（classic / delirium，512×448，64×64 格）：直接使用真实多表情成对扑翅帧；
   *   - familiar（fruity / delirium_fruity，128×128，32×32 格）：使用自身真实帧 + 轻微呼吸/张望形变补足。
   */
  const IDLE_MICRO_EXPRESSIONS = Object.freeze({
    boss: Object.freeze({
      happy_giggle: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 0, width: 64, height: 64 }),
          Object.freeze({ xCrop: 64, yCrop: 0, width: 64, height: 64 }),
        ]),
        breathAmp: 0.04,
        tiltDeg: 0,
        allowFlip: false,
      }),
      squint_smile: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 128, yCrop: 64, width: 64, height: 64 }),
          Object.freeze({ xCrop: 192, yCrop: 64, width: 64, height: 64 }),
        ]),
        breathAmp: 0.03,
        tiltDeg: 0,
        allowFlip: false,
      }),
      sleepy_chill: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 384, yCrop: 128, width: 64, height: 64 }),
          Object.freeze({ xCrop: 448, yCrop: 128, width: 64, height: 64 }),
        ]),
        breathAmp: 0.02,
        tiltDeg: 0,
        allowFlip: false,
      }),
      shy_pout: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 384, width: 64, height: 64 }),
          Object.freeze({ xCrop: 64, yCrop: 384, width: 64, height: 64 }),
        ]),
        breathAmp: 0.03,
        tiltDeg: 0,
        allowFlip: false,
      }),
      peek_look: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 64, yCrop: 128, width: 64, height: 64 }),
          Object.freeze({ xCrop: 128, yCrop: 128, width: 64, height: 64 }),
        ]),
        breathAmp: 0.02,
        tiltDeg: 3,
        allowFlip: true,
      }),
      happy_tilt: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 384, yCrop: 64, width: 64, height: 64 }),
          Object.freeze({ xCrop: 448, yCrop: 64, width: 64, height: 64 }),
        ]),
        breathAmp: 0.04,
        tiltDeg: 4,
        allowFlip: true,
      }),
      hurt_cry: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 384, yCrop: 256, width: 64, height: 64 }),
        ]),
        breathAmp: 0.025,
        tiltDeg: 3,
        allowFlip: false,
      }),
    }),
    familiar: Object.freeze({
      happy_giggle: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 0, width: 32, height: 32 }),
          Object.freeze({ xCrop: 32, yCrop: 0, width: 32, height: 32 }),
        ]),
        breathAmp: 0.07,
        tiltDeg: 4,
        allowFlip: false,
      }),
      squint_smile: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 32, width: 32, height: 32 }),
          Object.freeze({ xCrop: 32, yCrop: 32, width: 32, height: 32 }),
        ]),
        breathAmp: 0.04,
        tiltDeg: 3,
        allowFlip: true,
      }),
      sleepy_chill: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 64, yCrop: 0, width: 32, height: 32 }),
          Object.freeze({ xCrop: 96, yCrop: 0, width: 32, height: 32 }),
        ]),
        breathAmp: 0.05,
        tiltDeg: 0,
        allowFlip: false,
      }),
      shy_pout: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 64, yCrop: 0, width: 32, height: 32 }),
          Object.freeze({ xCrop: 96, yCrop: 0, width: 32, height: 32 }),
        ]),
        breathAmp: 0.06,
        tiltDeg: 2,
        allowFlip: true,
      }),
      peek_look: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 32, width: 32, height: 32 }),
          Object.freeze({ xCrop: 32, yCrop: 32, width: 32, height: 32 }),
        ]),
        breathAmp: 0.03,
        tiltDeg: 6,
        allowFlip: true,
      }),
      happy_tilt: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 0, yCrop: 0, width: 32, height: 32 }),
          Object.freeze({ xCrop: 32, yCrop: 0, width: 32, height: 32 }),
        ]),
        breathAmp: 0.06,
        tiltDeg: 7,
        allowFlip: true,
      }),
      hurt_cry: Object.freeze({
        frames: Object.freeze([
          Object.freeze({ xCrop: 64, yCrop: 0, width: 32, height: 32 }),
          Object.freeze({ xCrop: 96, yCrop: 0, width: 32, height: 32 }),
        ]),
        breathAmp: 0.05,
        tiltDeg: 5,
        allowFlip: false,
      }),
    }),
  });

  function applyMicroExpressionToFrame(frame, skinType, microExpr, tickFloat) {
    if (!frame || !microExpr || typeof microExpr.id !== 'string') return frame;
    const table = skinType === 'familiar' ? IDLE_MICRO_EXPRESSIONS.familiar : IDLE_MICRO_EXPRESSIONS.boss;
    const spec = table[microExpr.id];
    if (!spec || !spec.frames || spec.frames.length === 0) return frame;

    const frameIdx = Math.floor(Math.max(0, tickFloat) / 4) % spec.frames.length;
    const crop = spec.frames[frameIdx];
    const progress =
      Number.isFinite(microExpr.durationMs) && microExpr.durationMs > 0
        ? Math.min(1, Math.max(0, (microExpr.elapsedMs || 0) / microExpr.durationMs))
        : 0.5;
    const wave = Math.sin(progress * Math.PI);
    const breath = spec.breathAmp ? Math.sin(progress * Math.PI * 3) * spec.breathAmp : 0;
    const nextXScale = frame.xScale * (1 + breath);
    const nextYScale = frame.yScale * (1 - breath);
    const tilt = spec.tiltDeg ? wave * spec.tiltDeg * (microExpr.flipX ? -1 : 1) : 0;

    return Object.assign({}, frame, {
      xCrop: crop.xCrop,
      yCrop: crop.yCrop,
      width: crop.width,
      height: crop.height,
      xScale: nextXScale,
      yScale: nextYScale,
      rotation: frame.rotation + tilt,
      microExpressionId: microExpr.id,
      microFlipX: Boolean(spec.allowFlip && microExpr.flipX),
    });
  }

  function clampTint(val, fallback = 255) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(255, Math.max(0, Math.round(n)));
  }

  function normalizeTearTheme(theme) {
    return typeof theme === 'string' && VALID_TEAR_THEMES.includes(theme) ? theme : 'red';
  }

  const DEFAULT_SKINS_MANIFEST = Object.freeze({
    schema_version: 1,
    default_skin: 'classic',
    scales: Object.freeze([
      Object.freeze({ value: 1, label: '迷你', shortLabel: '1x' }),
      Object.freeze({ value: 1.5, label: '小巧', shortLabel: '1.5x' }),
      Object.freeze({ value: 2, label: '标准', shortLabel: '2x' }),
      Object.freeze({ value: 3, label: '巨大', shortLabel: '3x' }),
    ]),
    skins: Object.freeze([
      Object.freeze({
        id: 'classic',
        name: '糖梅宝宝',
        subtitle: 'Baby Plum',
        description: '《以撒的结合：忏悔》原版 Boss 形态，圆滚滚扑腾小翅膀。',
        anm2_type: 'boss',
        anm2_key: 'babyplum',
        anm2_path: 'assets/raw/908.000_baby plum.anm2',
        sheet_key: 'babyplum',
        sheet_path: 'assets/raw/babyplum.png',
        frame_size: 64,
        sprite_normalize_scale: 1.0,
        tear_theme: 'red',
        accent_color: '#e85d8a',
        preview_crop: Object.freeze({ x: 0, y: 128, width: 64, height: 64 }),
      }),
      Object.freeze({
        id: 'delirium',
        name: '精神错乱糖梅',
        subtitle: 'Delirium Plum',
        description: '精神错乱（Delirium）Boss 幻化形态，苍白身躯配亮黄空眼。',
        anm2_type: 'boss',
        anm2_key: 'babyplum',
        anm2_path: 'assets/raw/908.000_baby plum.anm2',
        sheet_key: 'delirium',
        sheet_path: 'assets/raw/skins/delirium/babyplum.png',
        frame_size: 64,
        sprite_normalize_scale: 1.0,
        tear_theme: 'white',
        accent_color: '#eab308',
        preview_crop: Object.freeze({ x: 0, y: 128, width: 64, height: 64 }),
      }),
      Object.freeze({
        id: 'fruity',
        name: '甜甜糖梅宝',
        subtitle: 'Fruity Plum',
        description: '道具 #649 跟班形态，自有飞行攻击帧并融合 Boss 果冻招式曲线。',
        anm2_type: 'familiar',
        anm2_key: 'fruityplum',
        anm2_path: 'assets/raw/skins/fruity_plum/003.225_fruity plum.anm2',
        sheet_key: 'fruity',
        sheet_path: 'assets/raw/skins/fruity_plum/familiar_fruityplum.png',
        frame_size: 32,
        sprite_normalize_scale: 1.85,
        tear_theme: 'purple',
        accent_color: '#a855f7',
        preview_crop: Object.freeze({ x: 0, y: 0, width: 32, height: 32 }),
      }),
      Object.freeze({
        id: 'delirium_fruity',
        name: '精神错乱甜甜',
        subtitle: 'Delirium Fruity',
        description: '精神错乱幻化的甜甜糖梅宝跟班，淡粉苍白配色与亮黄双眼。',
        anm2_type: 'familiar',
        anm2_key: 'fruityplum',
        anm2_path: 'assets/raw/skins/fruity_plum/003.225_fruity plum.anm2',
        sheet_key: 'delirium_fruity',
        sheet_path: 'assets/raw/skins/delirium/familiar_fruityplum.png',
        frame_size: 32,
        sprite_normalize_scale: 1.85,
        tear_theme: 'white',
        accent_color: '#f472b6',
        preview_crop: Object.freeze({ x: 0, y: 0, width: 32, height: 32 }),
      }),
    ]),
  });

  function parseAttributes(attrString) {
    const attrs = {};
    if (typeof attrString !== 'string' || attrString.length === 0) return attrs;
    const regex = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let match;
    while ((match = regex.exec(attrString)) !== null) {
      attrs[match[1]] = match[2];
    }
    return attrs;
  }

  function toNum(val, fallback) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function toBool(val, fallback) {
    if (typeof val === 'string') {
      const lower = val.toLowerCase();
      if (lower === 'true') return true;
      if (lower === 'false') return false;
    }
    return fallback;
  }

  function normalizeSkinsManifest(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.skins) || raw.skins.length === 0) {
      return DEFAULT_SKINS_MANIFEST;
    }

    const fallbackById = new Map(DEFAULT_SKINS_MANIFEST.skins.map((s) => [s.id, s]));
    const skins = [];
    for (let i = 0; i < raw.skins.length; i += 1) {
      const item = raw.skins[i];
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id.length === 0) continue;
      const fb = fallbackById.get(item.id) || DEFAULT_SKINS_MANIFEST.skins[0];
      const rawCrop = item.preview_crop && typeof item.preview_crop === 'object' ? item.preview_crop : fb.preview_crop;
      const normScale =
        typeof item.sprite_normalize_scale === 'number' &&
        Number.isFinite(item.sprite_normalize_scale) &&
        item.sprite_normalize_scale > 0
          ? item.sprite_normalize_scale
          : fb.sprite_normalize_scale;
      skins.push(
        Object.freeze({
          id: item.id,
          name: typeof item.name === 'string' && item.name.length > 0 ? item.name : fb.name,
          subtitle: typeof item.subtitle === 'string' ? item.subtitle : fb.subtitle,
          description: typeof item.description === 'string' ? item.description : fb.description,
          anm2_type: item.anm2_type === 'familiar' ? 'familiar' : 'boss',
          anm2_key: typeof item.anm2_key === 'string' && item.anm2_key.length > 0 ? item.anm2_key : fb.anm2_key,
          anm2_path: typeof item.anm2_path === 'string' ? item.anm2_path : fb.anm2_path,
          sheet_key: typeof item.sheet_key === 'string' && item.sheet_key.length > 0 ? item.sheet_key : fb.sheet_key,
          sheet_path: typeof item.sheet_path === 'string' ? item.sheet_path : fb.sheet_path,
          frame_size:
            typeof item.frame_size === 'number' && Number.isFinite(item.frame_size) && item.frame_size > 0
              ? Math.round(item.frame_size)
              : fb.frame_size,
          sprite_normalize_scale: normScale,
          tear_theme: normalizeTearTheme(typeof item.tear_theme === 'string' ? item.tear_theme : fb.tear_theme),
          accent_color: typeof item.accent_color === 'string' ? item.accent_color : fb.accent_color,
          preview_crop: Object.freeze({
            x: Math.max(0, Math.round(toNum(rawCrop.x, fb.preview_crop.x))),
            y: Math.max(0, Math.round(toNum(rawCrop.y, fb.preview_crop.y))),
            width: Math.max(1, Math.round(toNum(rawCrop.width, fb.preview_crop.width))),
            height: Math.max(1, Math.round(toNum(rawCrop.height, fb.preview_crop.height))),
          }),
        })
      );
    }

    if (skins.length === 0) return DEFAULT_SKINS_MANIFEST;

    const scales =
      Array.isArray(raw.scales) && raw.scales.length > 0
        ? Object.freeze(
            raw.scales
              .filter((s) => s && typeof s === 'object' && typeof s.value === 'number' && Number.isFinite(s.value) && s.value > 0)
              .map((s) =>
                Object.freeze({
                  value: s.value,
                  label: typeof s.label === 'string' ? s.label : `${s.value}x`,
                  shortLabel: typeof s.shortLabel === 'string' ? s.shortLabel : `${s.value}x`,
                })
              )
          )
        : DEFAULT_SKINS_MANIFEST.scales;

    return Object.freeze({
      schema_version: 1,
      default_skin:
        typeof raw.default_skin === 'string' && skins.some((s) => s.id === raw.default_skin)
          ? raw.default_skin
          : skins[0].id,
      scales: scales.length > 0 ? scales : DEFAULT_SKINS_MANIFEST.scales,
      skins: Object.freeze(skins),
    });
  }

  function clampColorOffset(value, fallback = 0) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(-255, Math.min(255, Math.round(n)));
  }

  function parseFrameTag(attrString) {
    const a = parseAttributes(attrString);
    return {
      xPosition: toNum(a.XPosition, 0),
      yPosition: toNum(a.YPosition, 0),
      xPivot: toNum(a.XPivot, 0),
      yPivot: toNum(a.YPivot, 0),
      xCrop: toNum(a.XCrop, 0),
      yCrop: toNum(a.YCrop, 0),
      width: toNum(a.Width, 0),
      height: toNum(a.Height, 0),
      xScale: toNum(a.XScale, 100),
      yScale: toNum(a.YScale, 100),
      rotation: toNum(a.Rotation, 0),
      redTint: clampTint(toNum(a.RedTint, 255), 255),
      greenTint: clampTint(toNum(a.GreenTint, 255), 255),
      blueTint: clampTint(toNum(a.BlueTint, 255), 255),
      alphaTint: clampTint(toNum(a.AlphaTint, 255), 255),
      redOffset: clampColorOffset(toNum(a.RedOffset, 0), 0),
      greenOffset: clampColorOffset(toNum(a.GreenOffset, 0), 0),
      blueOffset: clampColorOffset(toNum(a.BlueOffset, 0), 0),
      delay: Math.max(1, Math.round(toNum(a.Delay, 1))),
      visible: toBool(a.Visible, true),
      interpolated: toBool(a.Interpolated, false),
    };
  }

  /**
   * 解析 .anm2 XML 文本为紧凑只读数据结构。
   * 强制忽略 RootAnimation 的 Delay，以图层实际帧 Delay 合计（与 FrameNum 对齐）作为权威时长。
   * @param {string} xmlText
   * @returns {object | null}
   */
  function parseAnm2Xml(xmlText) {
    if (typeof xmlText !== 'string' || xmlText.length === 0) return null;

    const infoMatch = /<Info\b([^>]*?)\/?\s*>/i.exec(xmlText);
    const infoAttrs = infoMatch ? parseAttributes(infoMatch[1]) : {};
    const fps = Math.max(1, toNum(infoAttrs.Fps, 30));

    // Spritesheets
    const spritesheets = {};
    const sheetRegex = /<Spritesheet\b([^>]*?)\/?\s*>/gi;
    let m;
    while ((m = sheetRegex.exec(xmlText)) !== null) {
      const a = parseAttributes(m[1]);
      if (a.Id !== undefined && a.Path !== undefined) {
        spritesheets[String(a.Id)] = a.Path;
      }
    }

    // Events
    const events = {};
    const eventRegex = /<Event\b([^>]*?)\/?\s*>/gi;
    while ((m = eventRegex.exec(xmlText)) !== null) {
      const a = parseAttributes(m[1]);
      if (a.Id !== undefined && a.Name !== undefined) {
        events[Number(a.Id)] = a.Name;
      }
    }

    // Layer definitions (LayerId -> SpritesheetId)
    const layerDefs = {};
    const layerDefRegex = /<Layer\b([^>]*?)\/?\s*>/gi;
    while ((m = layerDefRegex.exec(xmlText)) !== null) {
      const a = parseAttributes(m[1]);
      if (a.Id !== undefined) {
        layerDefs[String(a.Id)] = Object.freeze({
          id: toNum(a.Id, 0),
          name: a.Name || '',
          spritesheetId: a.SpritesheetId !== undefined ? String(a.SpritesheetId) : '0',
        });
      }
    }

    // DefaultAnimation
    const animsTagMatch = /<Animations\b([^>]*)>/i.exec(xmlText);
    const animsAttrs = animsTagMatch ? parseAttributes(animsTagMatch[1]) : {};
    const defaultAnimation = animsAttrs.DefaultAnimation || '';

    // Animations
    const animations = {};
    const animOrder = [];
    const animRegex = /<Animation\b([^>]*)>([\s\S]*?)<\/Animation>/gi;

    while ((m = animRegex.exec(xmlText)) !== null) {
      const a = parseAttributes(m[1]);
      const body = m[2];
      const name = a.Name || '';
      if (!name) continue;

      const declaredFrameNum = Math.max(1, Math.round(toNum(a.FrameNum, 1)));
      const loop = toBool(a.Loop, false);

      // 仅解析 LayerAnimations（忽略 RootAnimation 的瑕疵 Delay）
      const layers = [];
      const layerBlockMatch = /<LayerAnimations\b[^>]*>([\s\S]*?)<\/LayerAnimations>/i.exec(body);
      if (layerBlockMatch) {
        const layerRegex = /<LayerAnimation\b([^>]*)>([\s\S]*?)<\/LayerAnimation>/gi;
        let lm;
        while ((lm = layerRegex.exec(layerBlockMatch[1])) !== null) {
          const la = parseAttributes(lm[1]);
          const frames = [];
          let startTick = 0;
          const frameRegex = /<Frame\b([^>]*?)\/?\s*>/gi;
          let fm;
          while ((fm = frameRegex.exec(lm[2])) !== null) {
            const frame = parseFrameTag(fm[1]);
            frame.startTick = startTick;
            frame.endTick = startTick + frame.delay;
            startTick = frame.endTick;
            frames.push(Object.freeze(frame));
          }
          layers.push(
            Object.freeze({
              layerId: toNum(la.LayerId, 0),
              visible: toBool(la.Visible, true),
              totalTicks: startTick,
              frames: Object.freeze(frames),
            })
          );
        }
      }

      // 权威时长：以主图层实际帧 Delay 合计为准（为空时回退 FrameNum），严禁被 RootAnimation Delay 污染
      const primaryLayerTicks = layers.length > 0 && layers[0].totalTicks > 0 ? layers[0].totalTicks : declaredFrameNum;
      const durationTicks = Math.min(declaredFrameNum, primaryLayerTicks) > 0 ? primaryLayerTicks : declaredFrameNum;

      // Triggers
      const triggers = [];
      const triggersBlockMatch = /<Triggers\b[^>]*>([\s\S]*?)<\/Triggers>/i.exec(body);
      if (triggersBlockMatch) {
        const trigRegex = /<Trigger\b([^>]*?)\/?\s*>/gi;
        let tm;
        while ((tm = trigRegex.exec(triggersBlockMatch[1])) !== null) {
          const ta = parseAttributes(tm[1]);
          const eventId = Math.round(toNum(ta.EventId, -1));
          const atFrame = Math.round(toNum(ta.AtFrame, -1));
          if (eventId >= 0 && atFrame >= 0) {
            triggers.push(
              Object.freeze({
                eventId,
                eventName: events[eventId] || '',
                atFrame,
              })
            );
          }
        }
      }
      triggers.sort((x, y) => x.atFrame - y.atFrame);

      animations[name] = Object.freeze({
        name,
        frameNum: declaredFrameNum,
        durationTicks,
        durationMs: (durationTicks * 1000) / fps,
        loop,
        layers: Object.freeze(layers),
        triggers: Object.freeze(triggers),
      });
      animOrder.push(name);
    }

    return Object.freeze({
      fps,
      defaultAnimation,
      spritesheets: Object.freeze(spritesheets),
      layerDefs: Object.freeze(layerDefs),
      events: Object.freeze(events),
      animationNames: Object.freeze(animOrder),
      animations: Object.freeze(animations),
    });
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function sampleAnm2Layer(anim, layer, tickFloat) {
    if (!anim || !layer || !layer.visible || !layer.frames || layer.frames.length === 0) return null;

    const animTotal = Math.max(1, anim.durationTicks > 0 ? anim.durationTicks : layer.totalTicks);
    let tick = Number.isFinite(tickFloat) ? tickFloat : 0;
    if (anim.loop) {
      tick = ((tick % animTotal) + animTotal) % animTotal;
    } else {
      tick = Math.max(0, Math.min(animTotal - 0.0001, tick));
    }

    const frames = layer.frames;
    let idx = frames.length - 1;
    let pastLayerEnd = true;
    for (let i = 0; i < frames.length; i += 1) {
      if (tick < frames[i].endTick) {
        idx = i;
        pastLayerEnd = false;
        break;
      }
    }

    const cur = frames[idx];
    if (!cur.visible) return null;

    const next = idx + 1 < frames.length ? frames[idx + 1] : anim.loop && !pastLayerEnd ? frames[0] : null;
    if (!pastLayerEnd && cur.interpolated && next && cur.delay > 1) {
      const localT = Math.min(1, Math.max(0, (tick - cur.startTick) / cur.delay));
      return {
        xPosition: lerp(cur.xPosition, next.xPosition, localT),
        yPosition: lerp(cur.yPosition, next.yPosition, localT),
        xPivot: cur.xPivot,
        yPivot: cur.yPivot,
        xCrop: cur.xCrop,
        yCrop: cur.yCrop,
        width: cur.width,
        height: cur.height,
        xScale: lerp(cur.xScale, next.xScale, localT),
        yScale: lerp(cur.yScale, next.yScale, localT),
        rotation: lerp(cur.rotation, next.rotation, localT),
        redTint: clampTint(lerp(cur.redTint, next.redTint, localT), 255),
        greenTint: clampTint(lerp(cur.greenTint, next.greenTint, localT), 255),
        blueTint: clampTint(lerp(cur.blueTint, next.blueTint, localT), 255),
        alphaTint: clampTint(lerp(cur.alphaTint, next.alphaTint, localT), 255),
        redOffset: clampColorOffset(lerp(cur.redOffset || 0, next.redOffset || 0, localT), 0),
        greenOffset: clampColorOffset(lerp(cur.greenOffset || 0, next.greenOffset || 0, localT), 0),
        blueOffset: clampColorOffset(lerp(cur.blueOffset || 0, next.blueOffset || 0, localT), 0),
        visible: true,
      };
    }

    return cur;
  }

  /**
   * 按浮点 tick 采样指定动画全部可见图层（供多图层 .anm2 如炸弹本体+引信火花使用）。
   * @param {object} anm2Data
   * @param {string} animName
   * @param {number} tickFloat
   * @returns {Array<{ layerId: number, spritesheetId: string, spritesheetPath: string, frame: object }>}
   */
  function sampleAnm2Layers(anm2Data, animName, tickFloat) {
    if (!anm2Data || !anm2Data.animations) return [];
    const anim = anm2Data.animations[animName];
    if (!anim || !anim.layers || anim.layers.length === 0) return [];

    const out = [];
    const layerDefs = anm2Data.layerDefs || {};
    const sheets = anm2Data.spritesheets || {};
    for (let i = 0; i < anim.layers.length; i += 1) {
      const layer = anim.layers[i];
      const frame = sampleAnm2Layer(anim, layer, tickFloat);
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
   * 按浮点 tick 采样指定动画主图层的当前渲染帧（支持 Delay > 1 停留与 Interpolated 线性插值）。
   * @param {object} anm2Data
   * @param {string} animName
   * @param {number} tickFloat
   * @returns {object | null}
   */
  function sampleAnm2Animation(anm2Data, animName, tickFloat) {
    if (!anm2Data || !anm2Data.animations) return null;
    const anim = anm2Data.animations[animName];
    if (!anim || !anim.layers || anim.layers.length === 0) return null;
    return sampleAnm2Layer(anim, anim.layers[0], tickFloat);
  }

  /**
   * 甜甜糖梅宝「方案 A」核心纯函数采样器：
   *   - Boss 皮肤（classic / delirium）：直接采样 908.000_baby plum.anm2，spriteScale = 1.0。
   *   - 跟班皮肤（fruity / delirium_fruity）：
   *       1. 自有动作直接播 003.225_fruity plum.anm2 原版帧：
   *          Idle → Fly；Attack3 → AttackStart / AttackBackStart（按垂直速度）；
   *          Attack3Loop → AttackLoop；Attack3BackLoop → AttackBackLoop；
   *          Attack3End → AttackEnd / AttackBackEnd；
   *          并将跟班静息中心（-16）对齐至 Boss 1x 地面中心基准（-28），零悬空/沉地。
   *       2. 缺失招式（Attack1 / Attack2 / Leave / Descend / Death / Appear）借用 Boss 同名动画的
   *          位移与果冻形变曲线（XPosition / YPosition / XScale / YScale / Rotation / AlphaTint / visible），
   *          贴图裁切复用跟班自身 Fly 或 AttackLoop 循环帧。
   */
  function sampleSkinFrameFromData(skinDef, bossAnm2, familiarAnm2, animName, tickFloat, context = {}) {
    const safeTick = Number.isFinite(tickFloat) ? tickFloat : 0;
    const def = skinDef && typeof skinDef === 'object' ? skinDef : DEFAULT_SKINS_MANIFEST.skins[0];
    const normScale =
      typeof def.sprite_normalize_scale === 'number' &&
      Number.isFinite(def.sprite_normalize_scale) &&
      def.sprite_normalize_scale > 0
        ? def.sprite_normalize_scale
        : 1;

    if (def.anm2_type !== 'familiar' || !familiarAnm2) {
      if (!bossAnm2) return null;
      const bf = sampleAnm2Animation(bossAnm2, animName, safeTick);
      if (!bf) return null;
      const centerRelY = bf.yPosition + (bf.height / 2 - bf.yPivot) * (bf.yScale / 100);
      const baseFrame = {
        xPosition: bf.xPosition,
        yPosition: bf.yPosition,
        xPivot: bf.xPivot,
        yPivot: bf.yPivot,
        xCrop: bf.xCrop,
        yCrop: bf.yCrop,
        width: bf.width,
        height: bf.height,
        xScale: bf.xScale,
        yScale: bf.yScale,
        rotation: bf.rotation,
        redTint: bf.redTint,
        greenTint: bf.greenTint,
        blueTint: bf.blueTint,
        alphaTint: bf.alphaTint,
        visible: bf.visible,
        spriteScale: normScale,
        centerRelY,
        skinId: def.id,
        sourceMode: 'boss',
        nativeAnim: animName,
      };
      const hurtFace =
        context &&
        context.faceOverride &&
        typeof context.faceOverride.id === 'string' &&
        animName !== 'Death' &&
        animName !== 'Leave'
          ? context.faceOverride
          : null;
      if (hurtFace) {
        return applyMicroExpressionToFrame(baseFrame, 'boss', hurtFace, safeTick);
      }
      if (animName === 'Idle' && context && context.microExpression) {
        return applyMicroExpressionToFrame(baseFrame, 'boss', context.microExpression, safeTick);
      }
      return baseFrame;
    }

    const movingUp = Boolean(context && context.movingUp);

    // 1. 已有动作直接播 003.225 原版跟班帧
    let nativeAnim = null;
    let nativeTick = safeTick;

    if (animName === 'Idle') {
      nativeAnim = 'Fly';
      nativeTick = safeTick;
    } else if (animName === 'Attack3') {
      nativeAnim = movingUp ? 'AttackBackStart' : 'AttackStart';
      const bossWindupTicks =
        bossAnm2 && bossAnm2.animations && bossAnm2.animations.Attack3
          ? bossAnm2.animations.Attack3.durationTicks
          : BOSS_BOUNCE_WINDUP_TICKS;
      const famStartTicks =
        familiarAnm2.animations && familiarAnm2.animations[nativeAnim]
          ? familiarAnm2.animations[nativeAnim].durationTicks
          : FAMILIAR_ATTACK_START_TICKS;
      const progress = Math.min(0.9999, Math.max(0, safeTick / Math.max(1, bossWindupTicks)));
      nativeTick = progress * famStartTicks;
    } else if (animName === 'Attack3Loop') {
      nativeAnim = 'AttackLoop';
      nativeTick = safeTick;
    } else if (animName === 'Attack3BackLoop') {
      nativeAnim = 'AttackBackLoop';
      nativeTick = safeTick;
    } else if (animName === 'Attack3End') {
      nativeAnim = movingUp ? 'AttackBackEnd' : 'AttackEnd';
      nativeTick = safeTick;
    }

    if (nativeAnim) {
      const ff = sampleAnm2Animation(familiarAnm2, nativeAnim, nativeTick);
      if (!ff) return null;
      const alignedX = ff.xPosition * normScale;
      const alignedY = BOSS_REST_CENTER_Y + (ff.yPosition - FAMILIAR_REST_CENTER_Y) * normScale;
      const famFrame = {
        xPosition: alignedX,
        yPosition: alignedY,
        xPivot: ff.xPivot,
        yPivot: ff.yPivot,
        xCrop: ff.xCrop,
        yCrop: ff.yCrop,
        width: ff.width,
        height: ff.height,
        xScale: ff.xScale,
        yScale: ff.yScale,
        rotation: ff.rotation,
        redTint: ff.redTint,
        greenTint: ff.greenTint,
        blueTint: ff.blueTint,
        alphaTint: ff.alphaTint,
        visible: ff.visible,
        spriteScale: normScale,
        centerRelY: alignedY,
        skinId: def.id,
        sourceMode: 'familiar_native',
        nativeAnim,
      };
      const hurtFace =
        context &&
        context.faceOverride &&
        typeof context.faceOverride.id === 'string' &&
        animName !== 'Death' &&
        animName !== 'Leave'
          ? context.faceOverride
          : null;
      if (hurtFace) {
        return applyMicroExpressionToFrame(famFrame, 'familiar', hurtFace, safeTick);
      }
      if (animName === 'Idle' && context && context.microExpression) {
        return applyMicroExpressionToFrame(famFrame, 'familiar', context.microExpression, safeTick);
      }
      return famFrame;
    }

    // 2. 缺失招式（Attack1 / Attack2 / Leave / Descend / Death / Appear）借壳用 Boss 曲线
    const bf = bossAnm2 ? sampleAnm2Animation(bossAnm2, animName, safeTick) : null;
    if (!bf) {
      // Boss 帧明确不可见（如 Death 最后一帧 Visible="false"）时返回 null 保持同步隐藏
      if (bossAnm2 && bossAnm2.animations && bossAnm2.animations[animName]) {
        return null;
      }
      // 兜底：若缺失 Boss anm2，退回 Fly 帧确保仍可见
      const fallbackFly = sampleAnm2Animation(familiarAnm2, 'Fly', safeTick);
      if (!fallbackFly) return null;
      return {
        xPosition: 0,
        yPosition: BOSS_REST_CENTER_Y,
        xPivot: fallbackFly.xPivot,
        yPivot: fallbackFly.yPivot,
        xCrop: fallbackFly.xCrop,
        yCrop: fallbackFly.yCrop,
        width: fallbackFly.width,
        height: fallbackFly.height,
        xScale: fallbackFly.xScale,
        yScale: fallbackFly.yScale,
        rotation: fallbackFly.rotation,
        redTint: fallbackFly.redTint,
        greenTint: fallbackFly.greenTint,
        blueTint: fallbackFly.blueTint,
        alphaTint: fallbackFly.alphaTint,
        visible: fallbackFly.visible,
        spriteScale: normScale,
        centerRelY: BOSS_REST_CENTER_Y,
        skinId: def.id,
        sourceMode: 'familiar_native',
        nativeAnim: 'Fly',
      };
    }

    let cropAnim = 'Fly';
    if (animName === 'Attack1' && safeTick >= 4 && safeTick <= 26) {
      cropAnim = 'AttackLoop';
    } else if (animName === 'Attack2' && safeTick >= 16 && safeTick <= 29) {
      cropAnim = 'AttackLoop';
    }

    const cf =
      sampleAnm2Animation(familiarAnm2, cropAnim, safeTick) ||
      sampleAnm2Animation(familiarAnm2, 'Fly', safeTick) ||
      sampleAnm2Animation(familiarAnm2, 'Fly', 0);
    if (!cf) return null;

    // 把 Boss 64x64 中心在 Boss 1x 地面坐标系下的精确位置直接赋予跟班中心，确保大坐压地、降落接地、离场飞升无错位
    const bossCenterX = bf.xPosition + (bf.width / 2 - bf.xPivot) * (bf.xScale / 100);
    const bossCenterY = bf.yPosition + (bf.height / 2 - bf.yPivot) * (bf.yScale / 100);

    const borrowedFrame = {
      xPosition: bossCenterX,
      yPosition: bossCenterY,
      xPivot: cf.xPivot,
      yPivot: cf.yPivot,
      xCrop: cf.xCrop,
      yCrop: cf.yCrop,
      width: cf.width,
      height: cf.height,
      xScale: bf.xScale,
      yScale: bf.yScale,
      rotation: bf.rotation,
      redTint: bf.redTint,
      greenTint: bf.greenTint,
      blueTint: bf.blueTint,
      alphaTint: bf.alphaTint,
      visible: bf.visible,
      spriteScale: normScale,
      centerRelY: bossCenterY,
      skinId: def.id,
      sourceMode: 'familiar_borrowed',
      borrowedFrom: animName,
      cropFrom: cropAnim,
    };
    if (
      context &&
      context.faceOverride &&
      typeof context.faceOverride.id === 'string' &&
      animName !== 'Death' &&
      animName !== 'Leave'
    ) {
      return applyMicroExpressionToFrame(borrowedFrame, 'familiar', context.faceOverride, safeTick);
    }
    return borrowedFrame;
  }

  /**
   * 收集在 (prevTick, nextTick] 区间内跨过的全部动画 Triggers（prevTick < 0 时包含 tick 0）。
   * @param {object} anm2Data
   * @param {string} animName
   * @param {number} prevTick
   * @param {number} nextTick
   * @returns {Array<{ eventId: number, eventName: string, atFrame: number }>}
   */
  function collectAnm2Triggers(anm2Data, animName, prevTick, nextTick) {
    if (!anm2Data || !anm2Data.animations) return [];
    const anim = anm2Data.animations[animName];
    if (!anim || !anim.triggers || anim.triggers.length === 0) return [];

    const hit = [];
    for (let i = 0; i < anim.triggers.length; i += 1) {
      const trig = anim.triggers[i];
      if (trig.atFrame > prevTick && trig.atFrame <= nextTick) {
        hit.push(trig);
      }
    }
    return hit;
  }

  function loadImageSafe(src) {
    if (typeof Image === 'undefined' || typeof src !== 'string' || src.length === 0) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
        img.onerror = () => resolve(null);
        img.src = src;
      } catch (_error) {
        resolve(null);
      }
    });
  }

  function createOffscreenCanvas(width, height) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width);
      canvas.height = Math.round(height);
      const ctx = canvas.getContext('2d');
      if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
        return null;
      }
      ctx.imageSmoothingEnabled = false;
      return { canvas, ctx };
    } catch (_error) {
      return null;
    }
  }

  function hasTransparentNeighbor(alphaArr, w, h, x, y, threshold = 24) {
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return true;
    return (
      alphaArr[y * w + (x - 1)] <= threshold ||
      alphaArr[y * w + (x + 1)] <= threshold ||
      alphaArr[(y - 1) * w + x] <= threshold ||
      alphaArr[(y + 1) * w + x] <= threshold
    );
  }

  /**
   * 启动期一次性离屏烘焙工具：对灰阶原版泪弹 / 水花 / 血泊执行像素级着色并加固白底可读描边（运行期零逐像素循环）。
   */
  function bakeRecoloredAtlas(sourceImage, mode) {
    if (!sourceImage) return null;
    const w = sourceImage.naturalWidth || sourceImage.width || 0;
    const h = sourceImage.naturalHeight || sourceImage.height || 0;
    const target = createOffscreenCanvas(w, h);
    if (!target) return null;

    const { canvas, ctx } = target;
    try {
      ctx.drawImage(sourceImage, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const alphaMap = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i += 1) {
        alphaMap[i] = data[i * 4 + 3];
      }

      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const pIdx = y * w + x;
          const idx = pIdx * 4;
          const a = data[idx + 3];
          if (a === 0) continue;

          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          const isEdge = hasTransparentNeighbor(alphaMap, w, h, x, y, 28);

          if (mode === 'white_tear') {
            // Hush 灰阶泪弹：乳白主体 + 清晰深冷灰/炭黑描边（防纯白网页隐身）
            if (lum < 82 || (isEdge && a >= 110 && lum < 210)) {
              data[idx] = 36;
              data[idx + 1] = 44;
              data[idx + 2] = 58;
              data[idx + 3] = Math.max(a, 225);
            } else if (isEdge && a >= 64) {
              data[idx] = 68;
              data[idx + 1] = 79;
              data[idx + 2] = 98;
              data[idx + 3] = Math.max(a, 215);
            } else if (lum >= 236) {
              data[idx] = 252;
              data[idx + 1] = 253;
              data[idx + 2] = 255;
            } else {
              const t = Math.min(1, Math.max(0, (lum - 82) / 154));
              data[idx] = Math.round(188 + t * 62);
              data[idx + 1] = Math.round(196 + t * 55);
              data[idx + 2] = Math.round(212 + t * 42);
            }
          } else if (mode === 'white_poof') {
            // Hush 4 灰阶水花：暗部冷灰轮廓 + 亮部乳白高光
            if (lum < 64 || (isEdge && lum < 140)) {
              data[idx] = 42;
              data[idx + 1] = 51;
              data[idx + 2] = 66;
            } else if (isEdge) {
              data[idx] = 92;
              data[idx + 1] = 104;
              data[idx + 2] = 122;
            } else if (lum < 100) {
              data[idx] = 120;
              data[idx + 1] = 132;
              data[idx + 2] = 150;
            } else if (lum < 180) {
              data[idx] = 205;
              data[idx + 1] = 214;
              data[idx + 2] = 228;
            } else {
              data[idx] = 248;
              data[idx + 1] = 251;
              data[idx + 2] = 255;
            }
          } else if (mode === 'white_stain') {
            // 原版 1000.025_creep (white) Tint=0 + RGB Offset 原理 + 极淡冷灰外缘防纯白底隐身
            if (isEdge) {
              data[idx] = 128;
              data[idx + 1] = 140;
              data[idx + 2] = 158;
              data[idx + 3] = Math.min(255, Math.max(a, 190));
            } else {
              const depth = Math.min(1, Math.max(0, r / 180));
              data[idx] = Math.round(224 + depth * 26);
              data[idx + 1] = Math.round(230 + depth * 22);
              data[idx + 2] = Math.round(239 + depth * 15);
            }
          } else if (mode === 'purple_tear') {
            // 梅子紫泪弹（深梅紫暗部 #6d2885 / 亮梅紫主体 #b652d6 / 淡紫高光 #f3c6ff + 清晰深轮廓）
            if (lum < 68 || (isEdge && a >= 96 && lum < 175)) {
              data[idx] = 44;
              data[idx + 1] = 12;
              data[idx + 2] = 60;
              data[idx + 3] = Math.max(a, 230);
            } else if (isEdge && a >= 50) {
              data[idx] = 74;
              data[idx + 1] = 24;
              data[idx + 2] = 96;
              data[idx + 3] = Math.max(a, 215);
            } else if (lum >= 242) {
              data[idx] = 246;
              data[idx + 1] = 212;
              data[idx + 2] = 255;
            } else if (lum >= 165) {
              const t = (lum - 165) / 77;
              data[idx] = Math.round(182 + t * 61);
              data[idx + 1] = Math.round(82 + t * 116);
              data[idx + 2] = Math.round(214 + t * 41);
            } else {
              const t = (lum - 68) / 97;
              data[idx] = Math.round(109 + t * 73);
              data[idx + 1] = Math.round(40 + t * 42);
              data[idx + 2] = Math.round(133 + t * 81);
            }
          } else if (mode === 'purple_poof') {
            if (lum < 64) {
              data[idx] = 48;
              data[idx + 1] = 14;
              data[idx + 2] = 66;
            } else if (lum < 100) {
              data[idx] = 109;
              data[idx + 1] = 40;
              data[idx + 2] = 133;
            } else if (lum < 180) {
              data[idx] = 182;
              data[idx + 1] = 82;
              data[idx + 2] = 214;
            } else {
              data[idx] = 243;
              data[idx + 1] = 198;
              data[idx + 2] = 255;
            }
          } else if (mode === 'purple_stain') {
            if (isEdge) {
              data[idx] = 72;
              data[idx + 1] = 22;
              data[idx + 2] = 94;
            } else {
              const depth = Math.min(1, Math.max(0, r / 180));
              data[idx] = Math.round(112 + depth * 64);
              data[idx + 1] = Math.round(36 + depth * 44);
              data[idx + 2] = Math.round(142 + depth * 68);
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
      return canvas;
    } catch (_error) {
      return null;
    }
  }

  class SpriteLoader {
    /**
     * @param {{ imageLoader?: (src: string) => Promise<any> }} [options]
     */
    constructor(options = {}) {
      this._imageLoader = typeof options.imageLoader === 'function' ? options.imageLoader : loadImageSafe;
      this._loaded = false;

      // 皮肤清单（启动时从 data/skins.json 注入，缺省回退内置默认）
      this.skinsManifest = DEFAULT_SKINS_MANIFEST;
      this._skinMap = new Map(this.skinsManifest.skins.map((s) => [s.id, s]));

      // 解析后的 .anm2 数据
      this.babyPlumAnm2 = null;
      this.fruityPlumAnm2 = null;
      this.projectileAnm2 = null;
      this.poofAnm2 = null;
      this.creepAnm2 = null;
      this.hushProjectileAnm2 = null;
      this.hushPoofAnm2 = null;
      this.coinAnm2 = {
        penny: null,
        nickel: null,
        dime: null,
        golden: null,
        lucky: null,
      };
      this.bombAnm2 = {
        bomb: null,
        explosion: null,
        crater: null,
      };
      this.cardAnm2 = {
        upright: null,
        reverse: null,
      };
      this.pickupAnm2 = {
        heart_red: null,
        heart_soul: null,
        key: null,
      };

      // 预加载至内存的精灵图对象（4 套皮肤 + 通用/变体弹幕 + 硬币 + 炸弹 + 卡牌/药丸 + UI 心形/拾取物）
      this.images = {
        babyplum: null,
        delirium: null,
        fruity: null,
        delirium_fruity: null,
        bulletAtlas: null,
        ripplePoofBlood: null,
        bloodPool: null,
        hushBullets: null,
        hushPoof: null,
        shadow: null,
        plumflute: null,
        coinPenny: null,
        coinNickel: null,
        coinDime: null,
        coinGolden: null,
        coinLucky: null,
        bombPickup: null,
        bombSpark: null,
        bombExplosion: null,
        bombCrater: null,
        cardPickup: null,
        uiCardfronts: null,
        uiCardspills: null,
        pillPickup: null,
        pickupHeart: null,
        pickupKey: null,
        pickupChests: null,
        flyOrbitalSheet: null,
        gridPoopSheet: null,
        poopSpawnSheet: null,
        spiderSheet: null,
        attackFlySheet: null,
        starFlash: null,
        giantbookBookOfBeast: null,
        giantbookWhatANight: null,
        giantbookMorningSun: null,
        effectBloodstains: null,
        effectCrackTheSky: null,
        uiHearts: null,
        hudPickups: null,
        uiEmptyScreen: null,
        uiMenuOverlay: null,
        uiMenuShadow: null,
        uiOptionsMenu: null,
        uiChallengeCustom: null,
        uiPromptRebirth: null,
        uiCharacterMenuBg: null,
        itemsAtlas: null,
        doorShop: null,
        doorTreasure: null,
        doorDice: null,
        doorDoubleLock: null,
        restockMachine: null,
        shopkeepers: null,
        itemAltar: null,
        diceRoomProps: null,
      };

      // 启动期一次性离屏烘焙的乳白 / 梅紫三件套缓存（运行期零逐像素计算）
      this.tearVariants = {
        white: { tearImage: null, poofImage: null, stainImage: null },
        purple: { tearImage: null, poofImage: null, stainImage: null },
      };
    }

    /**
     * 启动期一次性装载主进程下发的 .anm2 文本、皮肤清单并预加载所有可用 PNG 至内存（运行期零读盘）。
     * 缺图或 XML 异常时静默降级，绝不抛错阻断启动。
     * @param {object | null} bundle
     */
    async loadFromBundle(bundle) {
      if (!bundle || typeof bundle !== 'object') {
        this._loaded = true;
        return this;
      }

      this.skinsManifest = normalizeSkinsManifest(bundle.skins);
      this._skinMap = new Map(this.skinsManifest.skins.map((s) => [s.id, s]));

      const xmls = bundle.anm2 && typeof bundle.anm2 === 'object' ? bundle.anm2 : {};
      const urls = bundle.images && typeof bundle.images === 'object' ? bundle.images : {};

      const parseSafe = (text) => {
        if (typeof text !== 'string' || text.length === 0) return null;
        try {
          return parseAnm2Xml(text);
        } catch (_err) {
          return null;
        }
      };

      this.babyPlumAnm2 = parseSafe(xmls.babyplum);
      this.fruityPlumAnm2 = parseSafe(xmls.fruityplum);
      this.projectileAnm2 = parseSafe(xmls.projectile);
      this.poofAnm2 = parseSafe(xmls.poof);
      this.creepAnm2 = parseSafe(xmls.creep);
      this.hushProjectileAnm2 = parseSafe(xmls.hushProjectile);
      this.hushPoofAnm2 = parseSafe(xmls.hushPoof);
      this.coinAnm2 = {
        penny: parseSafe(xmls.coinPenny),
        nickel: parseSafe(xmls.coinNickel),
        dime: parseSafe(xmls.coinDime),
        golden: parseSafe(xmls.coinGolden),
        lucky: parseSafe(xmls.coinLucky),
      };
      this.bombAnm2 = {
        bomb: parseSafe(xmls.megaTrollBomb),
        explosion: parseSafe(xmls.bombExplosion),
        crater: parseSafe(xmls.bombCrater),
      };
      this.cardAnm2 = {
        upright: parseSafe(xmls.tarotCard),
        reverse: parseSafe(xmls.reverseTarotCard),
      };
      this.pickupAnm2 = {
        heart_red: parseSafe(xmls.pickupHeartRed),
        heart_soul: parseSafe(xmls.pickupHeartSoul),
        key: parseSafe(xmls.pickupKey),
      };
      this.companionAnm2 = {
        chest_normal: parseSafe(xmls.chestNormal),
        chest_golden: parseSafe(xmls.chestGolden),
        pickup_bomb: parseSafe(xmls.pickupBomb),
        fly_orbital: parseSafe(xmls.flyOrbital),
        grid_poop: parseSafe(xmls.gridPoop),
        blue_spider: parseSafe(xmls.blueSpider),
        attack_fly: parseSafe(xmls.attackFly),
      };

      const keys = [
        'babyplum',
        'delirium',
        'fruity',
        'delirium_fruity',
        'bulletAtlas',
        'ripplePoofBlood',
        'bloodPool',
        'hushBullets',
        'hushPoof',
        'shadow',
        'plumflute',
        'coinPenny',
        'coinNickel',
        'coinDime',
        'coinGolden',
        'coinLucky',
        'bombPickup',
        'bombSpark',
        'bombExplosion',
        'bombCrater',
        'cardPickup',
        'uiCardfronts',
        'uiCardspills',
        'pillPickup',
        'pickupHeart',
        'pickupKey',
        'pickupChests',
        'flyOrbitalSheet',
        'gridPoopSheet',
        'poopSpawnSheet',
        'spiderSheet',
        'attackFlySheet',
        'starFlash',
        'giantbookBookOfBeast',
        'giantbookWhatANight',
        'giantbookMorningSun',
        'effectBloodstains',
        'effectCrackTheSky',
        'uiHearts',
        'hudPickups',
        'uiEmptyScreen',
        'uiMenuOverlay',
        'uiMenuShadow',
        'uiOptionsMenu',
        'uiChallengeCustom',
        'uiPromptRebirth',
        'uiCharacterMenuBg',
        'itemsAtlas',
        'doorShop',
        'doorTreasure',
        'doorDice',
        'doorDoubleLock',
        'restockMachine',
        'shopkeepers',
        'itemAltar',
        'diceRoomProps',
      ];
      const results = await Promise.all(
        keys.map((key) => (typeof urls[key] === 'string' && urls[key].length > 0 ? this._imageLoader(urls[key]) : null))
      );

      for (let i = 0; i < keys.length; i += 1) {
        this.images[keys[i]] = results[i] || null;
      }

      // 启动期一次性离屏烘焙乳白 / 梅紫三件套缓存（缺图或无离屏上下文时安全回退）
      this._bakeTearVariantsOnce();

      this._loaded = true;
      return this;
    }

    _bakeTearVariantsOnce() {
      const hushBullets = this.images.hushBullets;
      const hushPoof = this.images.hushPoof;
      const bloodPool = this.images.bloodPool;

      this.tearVariants = {
        white: {
          tearImage: hushBullets ? bakeRecoloredAtlas(hushBullets, 'white_tear') || hushBullets : null,
          poofImage: hushPoof ? bakeRecoloredAtlas(hushPoof, 'white_poof') || hushPoof : null,
          stainImage: bloodPool ? bakeRecoloredAtlas(bloodPool, 'white_stain') : null,
        },
        purple: {
          tearImage: hushBullets ? bakeRecoloredAtlas(hushBullets, 'purple_tear') : null,
          poofImage: hushPoof ? bakeRecoloredAtlas(hushPoof, 'purple_poof') : null,
          stainImage: bloodPool ? bakeRecoloredAtlas(bloodPool, 'purple_stain') : null,
        },
      };
    }

    getSkinTearTheme(skinId) {
      const def = this.getSkinDef(skinId);
      return normalizeTearTheme(def && def.tear_theme);
    }

    isReady() {
      return this._loaded;
    }

    getSkinsManifest() {
      return this.skinsManifest;
    }

    getSkinDef(skinId) {
      if (typeof skinId === 'string' && this._skinMap.has(skinId)) {
        return this._skinMap.get(skinId);
      }
      return this._skinMap.get(this.skinsManifest.default_skin) || DEFAULT_SKINS_MANIFEST.skins[0];
    }

    /**
     * 判断指定皮肤的贴图与所需 .anm2 是否在内存中全部可用。
     */
    isSkinAvailable(skinId) {
      if (typeof skinId !== 'string' || !this._skinMap.has(skinId)) return false;
      const def = this._skinMap.get(skinId);
      const sheet = this.images[def.sheet_key];
      if (!sheet) return false;
      if (def.anm2_type === 'familiar') {
        return Boolean(this.fruityPlumAnm2);
      }
      return Boolean(this.babyPlumAnm2);
    }

    /**
     * 解析实际渲染使用的皮肤 ID：指定皮肤缺图或不可用时自动安全回退 classic。
     */
    resolveSkinId(skinId) {
      if (this.isSkinAvailable(skinId)) return skinId;
      const defId = this.skinsManifest.default_skin || 'classic';
      if (this.isSkinAvailable(defId)) return defId;
      return 'classic';
    }

    getSkinImage(skinId) {
      const effectiveId = this.resolveSkinId(skinId);
      const def = this.getSkinDef(effectiveId);
      return this.images[def.sheet_key] || this.images.babyplum || null;
    }

    hasBabyPlumSprite() {
      return Boolean(this.babyPlumAnm2 && this.images.babyplum);
    }

    hasAnyPetSprite() {
      return this.skinsManifest.skins.some((s) => this.isSkinAvailable(s.id));
    }

    hasTearAtlas() {
      return Boolean(this.projectileAnm2 && this.images.bulletAtlas);
    }

    hasPoofSprite() {
      return Boolean(this.poofAnm2 && this.images.ripplePoofBlood);
    }

    hasCreepSprite() {
      return Boolean(this.creepAnm2 && this.images.bloodPool);
    }

    hasShadowSprite() {
      return Boolean(this.images.shadow);
    }

    hasFluteSprite() {
      return Boolean(this.images.plumflute);
    }

    hasGoldenPennyAssets() {
      return Boolean(this.coinAnm2 && this.coinAnm2.golden && this.images.coinGolden);
    }

    hasLuckyPennyAssets() {
      return Boolean(this.coinAnm2 && this.coinAnm2.lucky && this.images.coinLucky);
    }

    hasMegaTrollBombAssets() {
      return Boolean(
        this.bombAnm2 &&
          this.bombAnm2.bomb &&
          this.bombAnm2.explosion &&
          this.bombAnm2.crater &&
          this.images.bombPickup &&
          this.images.bombSpark &&
          this.images.bombExplosion &&
          this.images.bombCrater
      );
    }

    hasTarotCardAssets() {
      return Boolean(
        this.cardAnm2 &&
          this.cardAnm2.upright &&
          this.cardAnm2.reverse &&
          this.images.cardPickup &&
          this.images.uiCardfronts
      );
    }

    hasPillAssets() {
      return Boolean(this.images.pillPickup);
    }

    hasPickupAssets() {
      return Boolean(
        this.pickupAnm2 &&
          this.pickupAnm2.heart_red &&
          this.pickupAnm2.heart_soul &&
          this.pickupAnm2.key &&
          this.images.pickupHeart &&
          this.images.pickupKey
      );
    }

    hasChestAssets() {
      return Boolean(
        this.companionAnm2 &&
          this.companionAnm2.chest_normal &&
          this.companionAnm2.chest_golden &&
          this.images.pickupChests
      );
    }

    hasCompanionAssets() {
      return Boolean(
        this.companionAnm2 &&
          this.companionAnm2.fly_orbital &&
          this.companionAnm2.grid_poop &&
          this.companionAnm2.blue_spider &&
          this.companionAnm2.attack_fly &&
          this.images.flyOrbitalSheet &&
          this.images.gridPoopSheet &&
          this.images.spiderSheet &&
          this.images.attackFlySheet
      );
    }

    /**
     * 采样糖梅宝宝原版 Boss 动画帧（向后兼容 M3/M4）。
     */
    sampleBabyPlumFrame(animName, tickFloat) {
      if (!this.babyPlumAnm2) return null;
      return sampleAnm2Animation(this.babyPlumAnm2, animName, tickFloat);
    }

    /**
     * 按当前皮肤 ID 采样渲染帧（自动处理 4 套皮肤、甜甜糖梅宝方案 A 与缺图安全回退 classic）。
     */
    sampleSkinFrame(skinId, animName, tickFloat, context = {}) {
      const effectiveId = this.resolveSkinId(skinId);
      const def = this.getSkinDef(effectiveId);
      if (!this.isSkinAvailable(effectiveId)) return null;
      return sampleSkinFrameFromData(def, this.babyPlumAnm2, this.fruityPlumAnm2, animName, tickFloat, context);
    }

    /**
     * 按档位名（如 RegularTear7）采样敌方红泪弹裁剪帧。
     */
    sampleTearFrame(animName, tickFloat = 0) {
      if (!this.projectileAnm2) return null;
      return sampleAnm2Animation(this.projectileAnm2, animName, tickFloat);
    }

    /**
     * 按进度 0..1 采样落地红泪水花帧（Poof / Poof_Small / Poof_Tiny）。
     */
    samplePoofFrame(animName, progress) {
      if (!this.poofAnm2) return null;
      const anim = this.poofAnm2.animations[animName];
      if (!anim) return null;
      const p = Number.isFinite(progress) ? Math.min(0.9999, Math.max(0, progress)) : 0;
      return sampleAnm2Animation(this.poofAnm2, animName, p * anim.durationTicks);
    }

    /**
     * 采样地面红血泊帧（如 BigBlood01..06）。
     */
    sampleCreepFrame(animName, tickFloat = 0) {
      if (!this.creepAnm2) return null;
      return sampleAnm2Animation(this.creepAnm2, animName, tickFloat);
    }

    /**
     * 供渲染器只读消费的内存素材快照（不暴露内部加载逻辑）。
     */
    getRenderAssets() {
      return {
        babyplumImage: this.images.babyplum,
        skinImages: {
          classic: this.images.babyplum,
          delirium: this.images.delirium,
          fruity: this.images.fruity,
          delirium_fruity: this.images.delirium_fruity,
        },
        bulletAtlasImage: this.images.bulletAtlas,
        poofImage: this.images.ripplePoofBlood,
        creepImage: this.images.bloodPool,
        tearVariants: this.tearVariants,
        shadowImage: this.images.shadow,
        fluteImage: this.images.plumflute,
        projectileAnm2: this.projectileAnm2,
        poofAnm2: this.poofAnm2,
        creepAnm2: this.creepAnm2,
        hushProjectileAnm2: this.hushProjectileAnm2,
        hushPoofAnm2: this.hushPoofAnm2,
        coinImages: {
          penny: this.images.coinPenny,
          nickel: this.images.coinNickel,
          dime: this.images.coinDime,
          golden: this.images.coinGolden,
          lucky: this.images.coinLucky,
        },
        coinAnm2: this.coinAnm2,
        bombImages: {
          pickup: this.images.bombPickup,
          spark: this.images.bombSpark,
          explosion: this.images.bombExplosion,
          crater: this.images.bombCrater,
        },
        bombAnm2: this.bombAnm2,
        cardImages: {
          pickup: this.images.cardPickup,
          uiCardfronts: this.images.uiCardfronts,
          uiCardspills: this.images.uiCardspills,
          starFlash: this.images.starFlash,
        },
        cardAnm2: this.cardAnm2,
        pillImages: {
          pickup: this.images.pillPickup,
          uiCardspills: this.images.uiCardspills,
          starFlash: this.images.starFlash,
        },
        pickupImages: {
          heart: this.images.pickupHeart,
          key: this.images.pickupKey,
        },
        pickupAnm2: this.pickupAnm2,
        companionImages: {
          pickupChests: this.images.pickupChests,
          bombPickup: this.images.bombPickup,
          bombSpark: this.images.bombSpark,
          flyOrbitalSheet: this.images.flyOrbitalSheet,
          gridPoopSheet: this.images.gridPoopSheet,
          poopSpawnSheet: this.images.poopSpawnSheet,
          spiderSheet: this.images.spiderSheet,
          attackFlySheet: this.images.attackFlySheet,
        },
        companionAnm2: this.companionAnm2,
        starFlashImage: this.images.starFlash,
        giantbookImages: {
          book_of_beast: this.images.giantbookBookOfBeast,
          what_a_night: this.images.giantbookWhatANight,
          morning_sun: this.images.giantbookMorningSun,
        },
        bloodstainsImage: this.images.effectBloodstains,
        crackTheSkyImage: this.images.effectCrackTheSky,
        uiHeartsImage: this.images.uiHearts,
        hudPickupsImage: this.images.hudPickups,
        itemsAtlasImage: this.images.itemsAtlas,
        uiPromptRebirthImage: this.images.uiPromptRebirth,
        uiCharacterMenuBgImage: this.images.uiCharacterMenuBg,
      };
    }
  }

  return {
    SpriteLoader,
    parseAnm2Xml,
    sampleAnm2Animation,
    sampleAnm2Layers,
    sampleSkinFrameFromData,
    collectAnm2Triggers,
    DEFAULT_SKINS_MANIFEST,
    normalizeSkinsManifest,
    VALID_TEAR_THEMES,
    clampTint,
    normalizeTearTheme,
    IDLE_MICRO_EXPRESSIONS,
  };
});
