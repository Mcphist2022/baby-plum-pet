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
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.Renderer = api.Renderer;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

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

  function findFirstFrame(anm2Data, animName, tickFloat = 0) {
    if (!anm2Data || !anm2Data.animations) return null;
    const anim = anm2Data.animations[animName];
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

    // 1. 纯黑实心粗描边
    octx.fillStyle = '#080002';
    octx.beginPath();
    octx.arc(cx, cy, radius + outlineWidth * 0.85, 0, Math.PI * 2);
    octx.fill();

    // 2. 深暗红下缘阴影底
    octx.fillStyle = '#8c0818';
    octx.beginPath();
    octx.arc(cx, cy, radius, 0, Math.PI * 2);
    octx.fill();

    // 3. 鲜亮通透樱桃红液滴主体
    const grad = octx.createRadialGradient(
      cx - radius * 0.26,
      cy - radius * 0.28,
      radius * 0.1,
      cx,
      cy,
      radius * 0.96
    );
    grad.addColorStop(0, '#ff3d56');
    grad.addColorStop(0.5, color || '#e31b34');
    grad.addColorStop(0.86, '#ab0d21');
    grad.addColorStop(1, '#820716');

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
        const z = Number.isFinite(b.z) && b.z > 0 ? b.z : 0;
        const heightScale = Math.max(0.55, 1 - z / 110);
        this._drawGroundShadow(b.x, b.y + 1, r * 0.85 * heightScale, r * 0.38 * heightScale, 0.25, assets);
      }
    }

    /**
     * 层 2B：糖梅宝宝本体地面椭圆投影（留在锚点地面，大坐高跳/起飞离地时略微缩小并淡出）。
     */
    _drawPetShadow(pet, assets) {
      if (!pet || pet.visible === false || !Number.isFinite(pet.x) || !Number.isFinite(pet.y)) return;
      const scale = normalizeRenderScale(pet.scale);
      const gx = Number.isFinite(pet.groundX) ? pet.groundX : pet.x;
      const gy = Number.isFinite(pet.groundY) ? pet.groundY : pet.y + 18 * scale;
      const extraLift = Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;

      let jumpLift = extraLift / Math.max(1, scale);
      if (pet.anm2Frame) {
        const f = pet.anm2Frame;
        const spriteCenterRelY = Number.isFinite(f.centerRelY)
          ? f.centerRelY
          : f.yPosition - f.yPivot + f.height / 2;
        jumpLift += Math.max(0, -28 - spriteCenterRelY);
      }

      const shadowScale = Math.max(0.45, Math.min(1.12, 1 - jumpLift / 85));
      const shadowAlpha = Math.max(0, 0.28 * Math.max(0, 1 - extraLift / 260));
      if (shadowAlpha <= 0.01) return;

      const rx = 20 * scale * shadowScale;
      const ry = 8 * scale * shadowScale;
      this._drawGroundShadow(gx, gy, rx, ry, shadowAlpha, assets);
    }

    /**
     * 层 3A：泪弹本体（(x, y - z)；按实体 colorTheme 绑定 red / white / purple 启动期离屏图集，缺图自动回退原版红或离屏兜底）。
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
        const z = Number.isFinite(b.z) && b.z > 0 ? b.z : 0;
        const drawCenterY = b.y - z;
        const theme = typeof b.colorTheme === 'string' ? b.colorTheme : 'red';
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
            const drawW = tf.width * scale;
            const drawH = tf.height * scale;
            const drawX = Math.round((b.x + (tf.xPosition - tf.xPivot) * scale) * dpr) / dpr;
            const drawY = Math.round((drawCenterY + (tf.yPosition - tf.yPivot) * scale) * dpr) / dpr;
            ctx.drawImage(chosenSheet, tf.xCrop, tf.yCrop, tf.width, tf.height, drawX, drawY, drawW, drawH);
            continue;
          }
        }

        // 高还原离屏泪弹兜底（按主题色着色）
        const palette = resolveFallbackThemeColors(theme);
        const bodyColor =
          theme === 'red' && typeof b.color === 'string' && b.color.length > 0 ? b.color : palette.tear;
        const sprite = theme === 'red' ? this._getFallbackTearSprite(r, bodyColor) : null;
        if (sprite && canDraw) {
          const drawX = Math.round((b.x - sprite.halfSize) * dpr) / dpr;
          const drawY = Math.round((drawCenterY - sprite.halfSize) * dpr) / dpr;
          ctx.drawImage(sprite.canvas, drawX, drawY, sprite.logicalSize, sprite.logicalSize);
        } else {
          ctx.fillStyle = palette.outline;
          ctx.beginPath();
          ctx.arc(b.x, drawCenterY, r + 2.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = bodyColor;
          ctx.beginPath();
          ctx.arc(b.x, drawCenterY, r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(b.x - r * 0.34, drawCenterY - r * 0.34, Math.max(1.6, r * 0.25), 0, Math.PI * 2);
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

        const kind = c.kind === 'dime' || c.kind === 'nickel' ? c.kind : 'penny';
        const coinScale = Number.isFinite(c.scale) && c.scale > 0 ? c.scale : 2;
        const animName = c.phase === 'appear' ? 'Appear' : c.phase === 'collect' ? 'Collect' : 'Idle';

        // 地面小椭圆阴影（Collect 消散阶段隐藏）
        if (c.phase !== 'collect') {
          this._drawGroundShadow(c.x, c.y + 3, 10 * (coinScale / 2), 4.2 * (coinScale / 2), 0.28 * c.alpha, assets);
        }

        const img = coinImages ? coinImages[kind] : null;
        const anm2 = coinAnm2 ? coinAnm2[kind] : null;
        if (canDraw && img && anm2) {
          const cf = findFirstFrame(anm2, animName, c.animTick || 0);
          if (cf && cf.visible) {
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.globalAlpha = Math.min(1, Math.max(0, c.alpha * (cf.alphaTint / 255)));
            ctx.translate(Math.round(c.x), Math.round(c.y));
            ctx.translate(cf.xPosition * coinScale, cf.yPosition * coinScale);
            if (cf.rotation !== 0) {
              ctx.rotate((cf.rotation * Math.PI) / 180);
            }
            ctx.scale((cf.xScale / 100) * coinScale, (cf.yScale / 100) * coinScale);
            ctx.drawImage(img, cf.xCrop, cf.yCrop, cf.width, cf.height, -cf.xPivot, -cf.yPivot, cf.width, cf.height);
            ctx.restore();
            continue;
          }
          // Appear 首 7 帧 Visible=false 时保持原版隐身节奏
          if (cf === null && c.phase === 'appear') continue;
        }

        // 缺图安全回退：对应铜/灰/银像素占位硬币
        const style = COIN_FALLBACK_STYLES[kind] || COIN_FALLBACK_STYLES.penny;
        const r = 10 * (coinScale / 2);
        ctx.save();
        ctx.globalAlpha = Math.min(1, Math.max(0, c.alpha));
        ctx.fillStyle = style.outline;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(c.x, c.y - 4, r + 2, r * 0.72 + 2, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(c.x, c.y - 4, r + 2, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.fillStyle = style.body;
        ctx.beginPath();
        if (typeof ctx.ellipse === 'function') {
          ctx.ellipse(c.x, c.y - 4, r, r * 0.72, 0, 0, Math.PI * 2);
        } else {
          ctx.arc(c.x, c.y - 4, r, 0, Math.PI * 2);
        }
        ctx.fill();

        ctx.fillStyle = style.highlight;
        ctx.fillRect(Math.round(c.x - 4), Math.round(c.y - 8), 3, 2);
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
     * 层 4B：糖梅宝宝本体（优先原版 babyplum.png + .anm2 Q 弹果冻渲染；缺图回退像素占位圆）。
     */
    _drawPet(pet, assets) {
      if (!pet || pet.visible === false || !Number.isFinite(pet.x) || !Number.isFinite(pet.y)) return;

      const ctx = this.ctx;
      const scale = normalizeRenderScale(pet.scale);
      const extraLift = Number.isFinite(pet.extraLiftPx) && pet.extraLiftPx > 0 ? pet.extraLiftPx : 0;
      const petImage = (pet && pet.spriteImage) || (assets && assets.babyplumImage) || null;
      const hasBabyPlumSprite = Boolean(
        petImage && pet.anm2Frame && typeof ctx.drawImage === 'function'
      );

      if (hasBabyPlumSprite) {
        const f = pet.anm2Frame;
        if (f.visible) {
          const gx = Number.isFinite(pet.groundX) ? pet.groundX : pet.x;
          const gy = (Number.isFinite(pet.groundY) ? pet.groundY : pet.y + 28 * scale) - extraLift;
          const dpr = this.dpr;
          const snappedGx = Math.round(gx * dpr) / dpr;
          const snappedGy = Math.round(gy * dpr) / dpr;
          const spriteScale =
            Number.isFinite(f.spriteScale) && f.spriteScale > 0 ? f.spriteScale : 1;

          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(snappedGx, snappedGy);
          if (pet.facingFlipX) {
            ctx.scale(-1, 1);
          }
          ctx.translate(f.xPosition * scale, f.yPosition * scale);
          if (f.rotation !== 0) {
            ctx.rotate((f.rotation * Math.PI) / 180);
          }
          ctx.scale((f.xScale / 100) * scale * spriteScale, (f.yScale / 100) * scale * spriteScale);
          if (Number.isFinite(f.alphaTint) && f.alphaTint < 255) {
            ctx.globalAlpha *= Math.max(0, f.alphaTint / 255);
          }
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
          ctx.restore();
        }
      } else {
        // 缺图或无头单测安全回退：纯色像素占位圆
        const pixelSize = Math.max(1, scale);
        const cols = PLACEHOLDER_GRID[0].length;
        const rows = PLACEHOLDER_GRID.length;
        const originX = Math.round(pet.x - (cols * pixelSize) / 2);
        const originY = Math.round(pet.y - extraLift - (rows * pixelSize) / 2);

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
      }

      // 轻量占位视觉脉冲反馈（手势触发瞬间外扩光环）
      if (pet.feedback && typeof pet.feedback.color === 'string' && Number.isFinite(pet.feedback.progress)) {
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
     * 逐帧渲染：清屏 → 地面红血泊 → 泪弹与宠物地面阴影 → 泪弹与水花 → 糖梅宝宝本体 → 调试 HUD。
     */
    render(frame, debugHud = null) {
      this.clear();

      if (!frame || typeof frame !== 'object') return;

      const petScale = frame.pet && Number.isFinite(frame.pet.scale) ? frame.pet.scale : 2;
      const assets = frame.assets && typeof frame.assets === 'object' ? frame.assets : null;

      // 1. 地面红血泊（最底）
      if (frame.fx && frame.fx.stains) {
        this._drawWaterStains(frame.fx.stains, petScale, assets);
      }

      // 2. 地面阴影（泪弹阴影 + 宠物阴影）
      if (frame.fx && frame.fx.bullets) {
        this._drawBulletShadows(frame.fx.bullets, assets);
      }
      if (frame.pet) {
        this._drawPetShadow(frame.pet, assets);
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

      // 4. 实体交互层（桌面硬币 → 溜溜笛 → 糖梅宝宝 .anm2 本体 → 拾取飘字）
      if (frame.coins && Array.isArray(frame.coins)) {
        this._drawCoins(frame.coins, assets);
      }
      if (frame.flute && frame.flute.visible) {
        this._drawFlute(frame.flute, assets);
      }
      if (frame.pet) {
        this._drawPet(frame.pet, assets);
      }
      if (frame.coinFloats && Array.isArray(frame.coinFloats)) {
        this._drawCoinFloats(frame.coinFloats);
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
  };
});
