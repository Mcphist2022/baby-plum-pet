/**
 * 糖梅宝宝桌宠 · 地下室纯羊皮纸三段式 UI 与单图集图鉴像素渲染模块（M5.2-B / M5.2-C）
 *
 * 职责：
 *   - 集中定义原版《以撒》三房间门锁、补货机、宝箱底座、神秘礼物（#515 原图裁切 + 像素红丝带礼盒兜底）、
 *     1–6 点骰面地板与单图集 9×5 像素图鉴网格（含离屏 source-in 剪影）的精确裁切表与整数像素 Canvas 绘制函数
 *     （全量 imageSmoothingEnabled = false）。
 *   - 零 assets/raw/ 安全降级：任意贴图缺失或未就绪时自动走纯 Canvas 像素兜底绘图，零异常、零 console.error。
 *   - UMD 导出，供 panel.js 与 Node 单元测试共用。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.basementUi = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const QUALITY_COLORS = Object.freeze({
    0: Object.freeze({ bg: '#9b9187', border: '#4e453e', label: 'Q0' }),
    1: Object.freeze({ bg: '#7ea87b', border: '#355434', label: 'Q1' }),
    2: Object.freeze({ bg: '#6c95bf', border: '#2e4a6b', label: 'Q2' }),
    3: Object.freeze({ bg: '#9d76b8', border: '#4d2e66', label: 'Q3' }),
    4: Object.freeze({ bg: '#d49a3a', border: '#754712', label: 'Q4' }),
  });

  // 原版 192×240 门图集统一四层裁切（商店门走与宝箱房同模板原生钥匙锁门扇 [64,96,64,48]，严禁投币锁 [128,96,64,48] 或 grid_locks.png；骰子房门仅叠加双锁链，严禁叠加 key_idle 白钥匙）
  const DOOR_SPECS = Object.freeze({
    shop: Object.freeze({
      sheetKey: 'doorShop',
      layers: Object.freeze([
        Object.freeze([64, 0, 64, 48]),
        Object.freeze([0, 48, 64, 48]),
        Object.freeze([64, 96, 64, 48]),
        Object.freeze([0, 0, 64, 48]),
      ]),
      overlay: null,
    }),
    treasure: Object.freeze({
      sheetKey: 'doorTreasure',
      layers: Object.freeze([
        Object.freeze([64, 0, 64, 48]),
        Object.freeze([0, 48, 64, 48]),
        Object.freeze([64, 96, 64, 48]),
        Object.freeze([0, 0, 64, 48]),
      ]),
      overlay: null,
    }),
    dice: Object.freeze({
      sheetKey: 'doorDice',
      layers: Object.freeze([
        Object.freeze([64, 0, 64, 48]),
        Object.freeze([0, 48, 64, 48]),
        Object.freeze([64, 48, 64, 48]),
        Object.freeze([0, 0, 64, 48]),
      ]),
      overlay: Object.freeze({
        sheetKey: 'doorDoubleLock',
        items: Object.freeze([
          Object.freeze({ src: Object.freeze([0, 0, 64, 48]), dst: Object.freeze([0, 0, 64, 48]) }),
          Object.freeze({ src: Object.freeze([0, 48, 64, 48]), dst: Object.freeze([0, 0, 64, 48]) }),
        ]),
      }),
    }),
  });

  // 补货机精确裁切（源自 006.010_restockmachine.anm2）
  const RESTOCK_MACHINE_SPEC = Object.freeze({
    intactMain: Object.freeze([0, 0, 48, 48]),
    brokenMain: Object.freeze([48, 48, 48, 48]),
    slots: Object.freeze([
      Object.freeze({ src: Object.freeze([96, 0, 16, 16]), dx: 5, dy: 18 }),
      Object.freeze({ src: Object.freeze([128, 0, 16, 16]), dx: 14, dy: 18 }),
      Object.freeze({ src: Object.freeze([112, 16, 16, 16]), dx: 23, dy: 18 }),
    ]),
  });

  // 补货机炸毁散落硬币规格（复用 pickup_002_coin / coinblack / coinsilver 的 Idle 静置帧 [0,0,32,16]）
  const SHOP_DROP_COIN_SPEC = Object.freeze({
    penny: Object.freeze({
      sheetKey: 'coinPenny',
      src: Object.freeze([0, 0, 32, 16]),
      outline: '#3b1d08',
      body: '#d97706',
      rim: '#92400e',
      highlight: '#fde68a',
    }),
    nickel: Object.freeze({
      sheetKey: 'coinNickel',
      src: Object.freeze([0, 0, 32, 16]),
      outline: '#111827',
      body: '#4b5563',
      rim: '#1f2937',
      highlight: '#d1d5db',
    }),
    dime: Object.freeze({
      sheetKey: 'coinDime',
      src: Object.freeze([0, 0, 32, 16]),
      outline: '#1e293b',
      body: '#cbd5e1',
      rim: '#64748b',
      highlight: '#ffffff',
    }),
  });

  // 商店店长雕像（assets/raw/shop/shopkeeper/effect_000_shopkeepers.png，256×256 的 4×3 网格共 12 帧 64×64）
  const SHOPKEEPER_SPEC = Object.freeze({
    cols: 4,
    rows: 3,
    count: 12,
    frameWidth: 64,
    frameHeight: 64,
    frames: Object.freeze(
      Array.from({ length: 12 }, (_, idx) =>
        Object.freeze([
          (idx % 4) * 64,
          Math.floor(idx / 4) * 64,
          64,
          64,
        ])
      )
    ),
  });

  // 宝箱底座（源自 005.100_collectible.anm2 Layer 5 Frame 0）
  const ALTAR_CROP = Object.freeze([0, 0, 32, 32]);

  // 宝箱房未揭晓态「神秘礼物」默认图集坐标（实查自 assets/raw/items/items_catalog.json #515 Mystery Gift）
  const DEFAULT_MYSTERY_GIFT_SPEC = Object.freeze({
    id: 515,
    name_en: 'Mystery Gift',
    name_zh: '神秘礼物',
    atlas_col: 31,
    atlas_row: 15,
    atlas_x: 992,
    atlas_y: 480,
    width: 32,
    height: 32,
  });

  // 单图集 Canvas 图鉴网格规格（9 列 × 5 行 = 每页 45 格，720 / 45 = 16 页，每格 32×32）
  const CODEX_GRID_SPEC = Object.freeze({
    cols: 9,
    rows: 5,
    pageSize: 45,
    cellSize: 32,
    canvasWidth: 288,
    canvasHeight: 160,
    silhouetteColor: '#3b2f2a',
    silhouetteAlpha: 0.5,
  });

  const silhouetteAtlasCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  // 骰子房 1–6 点鼠标悬停效果说明
  const DICE_FACE_EFFECT_HINTS = Object.freeze({
    1: '商店免费重随并打折',
    2: '+2 钥匙与 +10¢',
    3: '修复补货机+免费刷新商店',
    4: '随机获得 1 件未收集道具',
    5: '修复补货机+宝箱',
    6: '道具 + 修复并半价刷新',
  });

  // 原版 1–6 点骰面地板精确坐标（diceroomprops.png，160×160 逻辑画布）
  const DICE_FLOOR_LAYOUT = Object.freeze({
    width: 160,
    height: 160,
    slab: Object.freeze([0, 0, 160, 160]),
    dot: Object.freeze([160, 0, 48, 48]),
    faces: Object.freeze({
      1: Object.freeze({
        dots: Object.freeze([Object.freeze([53, 52])]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([165, 63, 32, 32]), dst: Object.freeze([117, 117]) }),
        ]),
      }),
      2: Object.freeze({
        dots: Object.freeze([Object.freeze([20, 19]), Object.freeze([80, 78])]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([171, 104, 17, 17]), dst: Object.freeze([124, 11]) }),
        ]),
      }),
      3: Object.freeze({
        dots: Object.freeze([Object.freeze([54, 51]), Object.freeze([15, 88]), Object.freeze([92, 11])]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([169, 103, 20, 18]), dst: Object.freeze([121, 116]) }),
          Object.freeze({ src: Object.freeze([210, 66, 30, 24]), dst: Object.freeze([7, 2]) }),
        ]),
      }),
      4: Object.freeze({
        dots: Object.freeze([
          Object.freeze([89, 87]),
          Object.freeze([16, 87]),
          Object.freeze([16, 14]),
          Object.freeze([89, 14]),
        ]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([218, 100, 16, 25]), dst: Object.freeze([69, 116]) }),
        ]),
      }),
      5: Object.freeze({
        dots: Object.freeze([
          Object.freeze([89, 87]),
          Object.freeze([16, 87]),
          Object.freeze([16, 14]),
          Object.freeze([89, 14]),
          Object.freeze([53, 50]),
        ]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([165, 135, 29, 24]), dst: Object.freeze([8, 62]) }),
        ]),
      }),
      6: Object.freeze({
        dots: Object.freeze([
          Object.freeze([86, 94]),
          Object.freeze([21, 95]),
          Object.freeze([21, 6]),
          Object.freeze([86, 7]),
          Object.freeze([22, 51]),
          Object.freeze([86, 50]),
        ]),
        infos: Object.freeze([
          Object.freeze({ src: Object.freeze([213, 138, 21, 21]), dst: Object.freeze([68, 122]) }),
        ]),
      }),
    }),
  });

  function isImageReady(img) {
    if (!img || typeof img !== 'object') return false;
    if ('complete' in img && !img.complete) return false;
    const w = img.naturalWidth !== undefined ? img.naturalWidth : img.width;
    const h = img.naturalHeight !== undefined ? img.naturalHeight : img.height;
    return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
  }

  function safeDrawImage(ctx, img, sx, sy, sw, sh, dx, dy, dw, dh) {
    if (!ctx || !isImageReady(img)) return false;
    try {
      ctx.drawImage(
        img,
        Math.round(sx),
        Math.round(sy),
        Math.round(sw),
        Math.round(sh),
        Math.round(dx),
        Math.round(dy),
        Math.round(dw),
        Math.round(dh)
      );
      return true;
    } catch (_err) {
      return false;
    }
  }

  function drawFallbackDoor(ctx, roomType, w, h) {
    const sx = w / 64;
    const sy = h / 48;
    const px = (x, y, rw, rh, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(x * sx), Math.round(y * sy), Math.max(1, Math.round(rw * sx)), Math.max(1, Math.round(rh * sy)));
    };

    const frameColor = roomType === 'treasure' ? '#b88a2e' : roomType === 'dice' ? '#6d6660' : '#7a5234';
    const doorFill = roomType === 'treasure' ? '#d7ad48' : roomType === 'dice' ? '#57524c' : '#8d6240';
    const doorDark = roomType === 'treasure' ? '#7b5817' : roomType === 'dice' ? '#36322e' : '#52341f';

    // 外石/木门框
    px(10, 4, 44, 42, '#241c18');
    px(12, 6, 40, 38, frameColor);
    px(16, 10, 32, 34, '#241c18');
    px(18, 12, 28, 30, doorFill);
    px(31, 12, 2, 30, doorDark);

    // 锁具标识
    if (roomType === 'dice') {
      // 双链条 + 居中银锁
      px(16, 18, 32, 4, '#241c18');
      px(16, 19, 32, 2, '#9ca3ad');
      px(16, 30, 32, 4, '#241c18');
      px(16, 31, 32, 2, '#9ca3ad');
      px(26, 20, 12, 14, '#241c18');
      px(28, 22, 8, 10, '#cfd4dc');
      px(31, 25, 2, 5, '#241c18');
    } else if (roomType === 'treasure') {
      // 金门钥匙孔
      px(28, 22, 8, 10, '#241c18');
      px(30, 24, 4, 4, '#f3d98b');
      px(31, 27, 2, 4, '#241c18');
    } else {
      // 商店门居中钥匙锁
      px(26, 21, 12, 13, '#241c18');
      px(28, 23, 8, 9, '#b8bec7');
      px(31, 25, 2, 5, '#241c18');
    }
  }

  /**
   * 绘制阶段 2 原版门锁（64×48 逻辑尺寸，按整数倍清晰铺满 Canvas）。
   */
  function drawLockedDoor(canvasEl, roomType, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const spec = DOOR_SPECS[roomType] || DOOR_SPECS.shop;
    const doorImg = images && images[spec.sheetKey];
    if (!isImageReady(doorImg)) {
      drawFallbackDoor(ctx, roomType, w, h);
      return false;
    }

    const scaleX = w / 64;
    const scaleY = h / 48;

    for (let i = 0; i < spec.layers.length; i += 1) {
      const [sx, sy, sw, sh] = spec.layers[i];
      safeDrawImage(ctx, doorImg, sx, sy, sw, sh, 0, 0, w, h);
    }

    if (spec.overlay) {
      const overlayImg = images && images[spec.overlay.sheetKey];
      if (isImageReady(overlayImg)) {
        for (let i = 0; i < spec.overlay.items.length; i += 1) {
          const item = spec.overlay.items[i];
          const [sx, sy, sw, sh] = item.src;
          const [dx, dy, dw, dh] = item.dst;
          safeDrawImage(
            ctx,
            overlayImg,
            sx,
            sy,
            sw,
            sh,
            dx * scaleX,
            dy * scaleY,
            dw * scaleX,
            dh * scaleY
          );
        }
      }
    }
    return true;
  }

  /**
   * 绘制入口页迷你房间图标（优先使用原版门图缩小整数像素预览，零 raw 时走像素回退）。
   */
  function drawRoomEntryIcon(canvasEl, roomType, images = {}) {
    return drawLockedDoor(canvasEl, roomType, images);
  }

  /**
   * 绘制 32×32 道具图标（优先裁切 items_atlas.png，零 raw 降级为品质色块 + 首字）。
   */
  function drawItemIcon(canvasEl, item, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const atlasImg = images && images.itemsAtlas;
    if (
      item &&
      isImageReady(atlasImg) &&
      Number.isFinite(item.atlas_x) &&
      Number.isFinite(item.atlas_y)
    ) {
      const sw = Number.isFinite(item.width) && item.width > 0 ? item.width : 32;
      const sh = Number.isFinite(item.height) && item.height > 0 ? item.height : 32;
      if (safeDrawImage(ctx, atlasImg, item.atlas_x, item.atlas_y, sw, sh, 0, 0, w, h)) {
        return true;
      }
    }

    // 零 raw 降级：品质色块 + 深色像素框 + 首字
    const quality = item && Number.isFinite(item.quality) ? Math.min(4, Math.max(0, Math.round(item.quality))) : 1;
    const qStyle = QUALITY_COLORS[quality] || QUALITY_COLORS[1];
    const pad = Math.max(2, Math.floor(w * 0.08));
    ctx.fillStyle = qStyle.border;
    ctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);
    ctx.fillStyle = qStyle.bg;
    ctx.fillRect(pad + 2, pad + 2, w - (pad + 2) * 2, h - (pad + 2) * 2);

    const glyph =
      item && typeof item.name_zh === 'string' && item.name_zh.trim().length > 0
        ? item.name_zh.trim().charAt(0)
        : item && item.id
        ? String(item.id).charAt(0)
        : '?';
    ctx.fillStyle = '#fff9f0';
    ctx.font = `bold ${Math.max(12, Math.floor(h * 0.48))}px "IsaacPixelCJK", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, Math.floor(w / 2), Math.floor(h / 2) + 1);
    return false;
  }

  /**
   * 绘制商店格 5 固定钥匙图标（复用 hudpickups.png [16,0,16,16]，零 raw 降级为像素银钥匙）。
   */
  function drawShopKeyIcon(canvasEl, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const hudImg = images && images.hudPickups;
    if (isImageReady(hudImg)) {
      const side = Math.min(w, h);
      const dx = Math.floor((w - side) / 2);
      const dy = Math.floor((h - side) / 2);
      if (safeDrawImage(ctx, hudImg, 16, 0, 16, 16, dx, dy, side, side)) {
        return true;
      }
    }

    const scale = Math.max(1, Math.floor(Math.min(w, h) / 16));
    const ox = Math.floor((w - 16 * scale) / 2);
    const oy = Math.floor((h - 16 * scale) / 2);
    const r = (x, y, rw, rh, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(ox + x * scale, oy + y * scale, rw * scale, rh * scale);
    };
    r(6, 1, 7, 7, '#1b1411');
    r(5, 6, 6, 4, '#1b1411');
    r(3, 8, 6, 6, '#1b1411');
    r(2, 10, 5, 5, '#1b1411');
    r(7, 2, 5, 5, '#bfc5cc');
    r(6, 7, 3, 3, '#bfc5cc');
    r(4, 9, 4, 4, '#bfc5cc');
    r(3, 11, 2, 3, '#bfc5cc');
    r(9, 4, 2, 2, '#1b1411');
    r(7, 2, 3, 1, '#eef2f6');
    return false;
  }

  /**
   * 绘制商店补货机（48×48 逻辑尺寸，完好态 Main+3槽位 / 炸毁态残骸 [48,48,48,48]）。
   */
  function drawRestockMachine(canvasEl, broken, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const img = images && images.restockMachine;
    const scaleX = w / 48;
    const scaleY = h / 48;

    if (isImageReady(img)) {
      if (broken) {
        const [sx, sy, sw, sh] = RESTOCK_MACHINE_SPEC.brokenMain;
        safeDrawImage(ctx, img, sx, sy, sw, sh, 0, 0, w, h);
      } else {
        const [sx, sy, sw, sh] = RESTOCK_MACHINE_SPEC.intactMain;
        safeDrawImage(ctx, img, sx, sy, sw, sh, 0, 0, w, h);
        for (let i = 0; i < RESTOCK_MACHINE_SPEC.slots.length; i += 1) {
          const slot = RESTOCK_MACHINE_SPEC.slots[i];
          const [ssx, ssy, ssw, ssh] = slot.src;
          safeDrawImage(
            ctx,
            img,
            ssx,
            ssy,
            ssw,
            ssh,
            slot.dx * scaleX,
            slot.dy * scaleY,
            ssw * scaleX,
            ssh * scaleY
          );
        }
      }
      return true;
    }

    // 零 raw 像素降级
    const px = (x, y, rw, rh, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(Math.round(x * scaleX), Math.round(y * scaleY), Math.max(1, Math.round(rw * scaleX)), Math.max(1, Math.round(rh * scaleY)));
    };
    if (broken) {
      px(8, 28, 32, 14, '#2b2420');
      px(10, 30, 28, 10, '#6a5f56');
      px(14, 24, 18, 8, '#4a413b');
      px(20, 18, 8, 6, '#8a7e75');
    } else {
      px(6, 6, 36, 36, '#2b2420');
      px(8, 8, 32, 32, '#8b939c');
      px(10, 14, 28, 12, '#2b2420');
      px(12, 16, 7, 8, '#ece4d7');
      px(20, 16, 7, 8, '#ece4d7');
      px(28, 16, 8, 8, '#ece4d7');
      px(16, 31, 16, 5, '#c99335');
    }
    return false;
  }

  /**
   * 绘制补货机炸毁短时像素爆炸动画帧（progress ∈ [0, 1]）：
   *   - 0.00..0.24：亮黄白像素闪光爆裂 + 外溅火花；
   *   - 0.24..0.56：橙红像素火团 + 暗色碎屑，底层浮现炸毁残骸；
   *   - 0.56..0.99：灰褐像素烟雾团上升消散，残骸清晰可见；
   *   - >= 1.00：收束为纯静态残骸图（[48,48,48,48]，隐藏槽位）。
   */
  function drawRestockExplosionFrame(canvasEl, progressInput, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const p = Number.isFinite(progressInput) ? Math.min(1, Math.max(0, progressInput)) : 1;
    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.imageSmoothingEnabled = false;

    // 底层：前段显示完好补货机，中后段切为炸毁残骸
    drawRestockMachine(canvasEl, p >= 0.24, images);
    if (p >= 1) return true;

    const unit = Math.max(2, Math.round(Math.min(w, h) / 16));
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h * 0.52);
    const blk = (gx, gy, gw, gh, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(cx + gx * unit), Math.round(cy + gy * unit), Math.max(1, Math.round(gw * unit)), Math.max(1, Math.round(gh * unit)));
    };

    if (p < 0.24) {
      // 亮核闪爆 + 放射火花
      blk(-4, -4, 8, 8, '#ff7a1a');
      blk(-3, -3, 6, 6, '#ffd23f');
      blk(-2, -2, 4, 4, '#fff8d6');
      blk(-6, -5, 2, 2, '#ffd23f');
      blk(4, -6, 2, 2, '#fff8d6');
      blk(-6, 3, 2, 2, '#ff7a1a');
      blk(5, 2, 2, 2, '#ffd23f');
    } else if (p < 0.56) {
      const t = (p - 0.24) / 0.32;
      const spread = Math.round(1 + t * 2);
      // 橙红像素火球 + 飞溅深色碎石
      blk(-4 - spread, -4 - Math.round(t), 4, 4, '#c9241b');
      blk(spread, -4 - Math.round(t), 4, 4, '#ff7a1a');
      blk(-3, -5 - Math.round(t * 2), 6, 5, '#ff7a1a');
      blk(-2, -4 - Math.round(t * 2), 4, 3, '#ffd23f');
      blk(-6 - spread, -1, 2, 2, '#2b2420');
      blk(5 + spread, -2, 2, 2, '#2b2420');
      blk(-2, -7 - spread, 2, 2, '#521810');
      blk(3, -6 - spread, 2, 2, '#521810');
    } else {
      const t = (p - 0.56) / 0.44;
      const rise = Math.round(t * 4);
      // 像素灰烟上升消散
      if (t < 0.85) {
        blk(-5, -3 - rise, 4, 3, '#4e4741');
        blk(1, -4 - rise, 4, 3, '#7a7169');
        blk(-2, -6 - rise, 5, 3, '#b4aaa0');
      }
      if (t < 0.55) {
        blk(-4, -1 - rise, 3, 2, '#7a7169');
        blk(2, -1 - rise, 3, 2, '#4e4741');
      }
    }
    return true;
  }

  /**
   * 绘制补货机炸毁后散落在地面的铜/镍/银硬币（复用原版 pickup_002_coin 系列 [0,0,32,16]，零 raw 降级为像素扁圆币）。
   */
  function drawShopDropCoin(canvasEl, kindInput, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const kind = kindInput === 'dime' || kindInput === 'nickel' ? kindInput : 'penny';
    const spec = SHOP_DROP_COIN_SPEC[kind] || SHOP_DROP_COIN_SPEC.penny;
    const img = images && images[spec.sheetKey];

    if (isImageReady(img)) {
      const [sx, sy, sw, sh] = spec.src;
      if (safeDrawImage(ctx, img, sx, sy, sw, sh, 0, 0, w, h)) {
        return true;
      }
    }

    // 零 raw 像素硬币兜底（按 32×16 逻辑比例绘制扁圆硬币）
    const sx = w / 32;
    const sy = h / 16;
    const r = (x, y, rw, rh, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(Math.round(x * sx), Math.round(y * sy), Math.max(1, Math.round(rw * sx)), Math.max(1, Math.round(rh * sy)));
    };
    r(7, 2, 18, 12, spec.outline);
    r(5, 4, 22, 8, spec.outline);
    r(8, 3, 16, 10, spec.rim);
    r(7, 4, 18, 8, spec.body);
    r(9, 4, 14, 6, spec.body);
    r(10, 4, 8, 2, spec.highlight);
    r(15, 5, 2, 4, spec.outline);
    return false;
  }
  /**
   * 绘制商店店长雕像（effect_000_shopkeepers.png 256×256 的 64×64 网格共 12 帧 0..11；零 raw 降级为极简像素灰雕像）。
   */
  function drawShopkeeperStatue(canvasEl, variant = 0, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const rawIdx = Number.isFinite(Number(variant)) ? Math.floor(Number(variant)) : 0;
    const safeIdx = ((rawIdx % SHOPKEEPER_SPEC.count) + SHOPKEEPER_SPEC.count) % SHOPKEEPER_SPEC.count;
    const img = images && images.shopkeepers;

    if (isImageReady(img)) {
      const [sx, sy, sw, sh] = SHOPKEEPER_SPEC.frames[safeIdx];
      if (safeDrawImage(ctx, img, sx, sy, sw, sh, 0, 0, w, h)) {
        return true;
      }
    }

    // 零 raw 像素灰雕像兜底（64×64 逻辑比例，整数块渲染）
    const scaleX = w / 64;
    const scaleY = h / 64;
    const px = (x, y, rw, rh, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(
        Math.round(x * scaleX),
        Math.round(y * scaleY),
        Math.max(1, Math.round(rw * scaleX)),
        Math.max(1, Math.round(rh * scaleY))
      );
    };
    // 头部与身体轮廓（经典灰石店长小人）
    px(18, 10, 28, 26, '#26211e');
    px(20, 12, 24, 22, '#8b857e');
    px(22, 13, 10, 6, '#aba59d');
    // X 型眼睛 / 币眼 & 嘴巴
    px(23, 21, 5, 5, '#26211e');
    px(36, 21, 5, 5, '#26211e');
    px(27, 29, 10, 3, '#26211e');
    // 躯干与盘腿底座
    px(20, 36, 24, 18, '#26211e');
    px(22, 37, 20, 15, '#7a746e');
    px(16, 48, 32, 8, '#26211e');
    px(18, 49, 28, 6, '#6d6761');
    return false;
  }

  /**
   * 零 assets/raw/ 降级兜底：在 32×32 逻辑像素网格中绘制纯 Canvas 像素红丝带礼盒（按 pixelScale 整数倍放大）。
   */
  function drawFallbackMysteryGiftBox(ctx, dx, dy, pixelScale = 2) {
    if (!ctx) return;
    const s = Math.max(1, Math.round(pixelScale || 2));
    ctx.imageSmoothingEnabled = false;
    const p = (x, y, rw, rh, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(dx + x * s), Math.round(dy + y * s), Math.round(rw * s), Math.round(rh * s));
    };

    // 蝴蝶结轮廓与绯红丝带环
    p(9, 4, 6, 5, '#241412');
    p(17, 4, 6, 5, '#241412');
    p(13, 6, 6, 4, '#241412');
    p(10, 5, 4, 3, '#c9241b');
    p(18, 5, 4, 3, '#c9241b');
    p(11, 5, 2, 1, '#e85b4f');
    p(19, 5, 2, 1, '#e85b4f');
    p(14, 7, 4, 2, '#9e1913');

    // 盒盖与盒身描边
    p(5, 9, 22, 6, '#241412');
    p(6, 15, 20, 12, '#241412');

    // 暖羊皮纸米白盒盖与盒身
    p(6, 10, 20, 4, '#efe4d2');
    p(6, 10, 20, 1, '#fbf5ea');
    p(7, 15, 18, 11, '#dfd0bc');
    p(7, 24, 18, 2, '#bda991');

    // 十字红丝带（竖带 + 横带 + 高光）
    p(14, 10, 4, 16, '#c9241b');
    p(15, 10, 1, 15, '#e85b4f');
    p(7, 18, 18, 3, '#c9241b');
    p(7, 18, 18, 1, '#e85b4f');
    p(14, 18, 4, 3, '#9e1913');
  }

  function drawFallbackPedestal(ctx, dx, dy, pixelScale) {
    const s = Math.max(1, Math.round(pixelScale || 1));
    const p = (x, y, w, h, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(Math.round(dx + x * s), Math.round(dy + y * s), Math.round(w * s), Math.round(h * s));
    };
    // 灰石底座像素兜底（对齐 32×32 levelitem_001_itemaltar 比例，顶缘位于 y=6，底缘位于 y=27）
    p(4, 6, 24, 6, '#2b2420');
    p(5, 7, 22, 4, '#9a9289');
    p(7, 7, 18, 2, '#beb6ac');
    p(6, 12, 20, 11, '#2b2420');
    p(8, 12, 16, 9, '#857d75');
    p(9, 13, 5, 7, '#a79f96');
    p(4, 21, 24, 6, '#2b2420');
    p(5, 22, 22, 4, '#736b64');
  }

  /**
   * 绘制阶段 3B 宝箱房底座场景（默认 128×116 Canvas）：
   *   - 下方居中以 2× 整数倍绘制底座 levelitem_001_itemaltar.png [0,0,32,32]（64×64，顶缘位于 y=66px）；
   *   - 未翻开态：从 items_atlas.png 按「神秘礼物」(#515, 992, 480, 32, 32) 裁切，以与翻开后道具完全一致的
   *     整数倍缩放（2× 即 64×64）居中悬浮在石底座正上方留出清晰空隙并轻缓上下浮动；零 raw 降级为像素红丝带礼盒；
   *   - 翻开态：居中悬浮显示真实 32×32 道具图标（2× 即 64×64）。
   */
  function drawTreasurePedestalScene(canvasEl, options = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const images = options.images || {};
    const revealed = Boolean(options.revealed);
    const item = options.item || null;
    const rawBob = Number.isFinite(options.bobLogicalPx) ? Math.round(options.bobLogicalPx) : 0;
    const bobPx = Math.max(-1, Math.min(1, rawBob));

    const altarScale = Math.max(1, Math.floor(Math.min(w / 64, h / 58)));
    const altarSize = 32 * altarScale;
    const altarDx = Math.floor((w - altarSize) / 2);
    const altarDy = Math.max(0, h - Math.round(30 * altarScale));

    // 1. 底座（32×32 原图不透明顶缘在 y=5，底缘在 y=27；2× 下顶缘约在 altarDy + 10 = 66px）
    if (isImageReady(images.itemAltar)) {
      const [sx, sy, sw, sh] = ALTAR_CROP;
      safeDrawImage(ctx, images.itemAltar, sx, sy, sw, sh, altarDx, altarDy, altarSize, altarSize);
    } else {
      drawFallbackPedestal(ctx, altarDx, altarDy, altarScale);
    }

    const pedestalTopY = altarDy + 5 * altarScale;
    const spriteSize = 32 * altarScale;
    const spriteDx = Math.floor((w - spriteSize) / 2);

    if (!revealed) {
      // 2. 未揭晓态：神秘礼物原图按 2×（64×64，与翻开后道具完全一致）居中悬浮于石底座正上方，留出清晰空隙
      const giftMeta =
        options.mysteryGiftSprite && typeof options.mysteryGiftSprite === 'object'
          ? options.mysteryGiftSprite
          : DEFAULT_MYSTERY_GIFT_SPEC;
      const giftDy = Math.max(0, pedestalTopY - spriteSize + bobPx);

      if (
        isImageReady(images.itemsAtlas) &&
        Number.isFinite(giftMeta.atlas_x) &&
        Number.isFinite(giftMeta.atlas_y)
      ) {
        const sw = Number.isFinite(giftMeta.width) && giftMeta.width > 0 ? giftMeta.width : 32;
        const sh = Number.isFinite(giftMeta.height) && giftMeta.height > 0 ? giftMeta.height : 32;
        safeDrawImage(
          ctx,
          images.itemsAtlas,
          giftMeta.atlas_x,
          giftMeta.atlas_y,
          sw,
          sh,
          spriteDx,
          giftDy,
          spriteSize,
          spriteSize
        );
        return true;
      }

      drawFallbackMysteryGiftBox(ctx, spriteDx, giftDy, altarScale);
      return true;
    }

    // 3. 翻开态：2× 整数倍道具图标居中悬浮于底座上方
    const spriteDy = Math.max(0, pedestalTopY - spriteSize + 2 * altarScale + bobPx);

    if (
      item &&
      isImageReady(images.itemsAtlas) &&
      Number.isFinite(item.atlas_x) &&
      Number.isFinite(item.atlas_y)
    ) {
      const sw = Number.isFinite(item.width) && item.width > 0 ? item.width : 32;
      const sh = Number.isFinite(item.height) && item.height > 0 ? item.height : 32;
      safeDrawImage(ctx, images.itemsAtlas, item.atlas_x, item.atlas_y, sw, sh, spriteDx, spriteDy, spriteSize, spriteSize);
      return true;
    }

    // 零 raw 翻开态道具像素兜底
    const quality = item && Number.isFinite(item.quality) ? Math.min(4, Math.max(0, Math.round(item.quality))) : 2;
    const qStyle = QUALITY_COLORS[quality] || QUALITY_COLORS[2];
    ctx.fillStyle = qStyle.border;
    ctx.fillRect(spriteDx + 4 * altarScale, spriteDy + 4 * altarScale, 24 * altarScale, 24 * altarScale);
    ctx.fillStyle = qStyle.bg;
    ctx.fillRect(spriteDx + 6 * altarScale, spriteDy + 6 * altarScale, 20 * altarScale, 20 * altarScale);
    ctx.fillStyle = '#fff9f0';
    ctx.font = `bold ${12 * altarScale}px "IsaacPixelCJK", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = item && item.name_zh ? item.name_zh.charAt(0) : '★';
    ctx.fillText(label, spriteDx + 16 * altarScale, spriteDy + 16 * altarScale);
    return true;
  }

  function drawFallbackDiceFloor(ctx, pips, w, h) {
    const sx = w / 160;
    const sy = h / 160;
    const r = (x, y, rw, rh, c) => {
      ctx.fillStyle = c;
      ctx.fillRect(Math.round(x * sx), Math.round(y * sy), Math.max(1, Math.round(rw * sx)), Math.max(1, Math.round(rh * sy)));
    };

    // 像素石板底
    r(4, 4, 152, 152, '#2b2420');
    r(8, 8, 144, 144, '#9e9285');
    r(12, 12, 136, 136, '#b7ab9c');
    r(12, 140, 136, 8, '#7b7064');
    r(140, 12, 8, 136, '#7b7064');

    const face = DICE_FLOOR_LAYOUT.faces[pips] || DICE_FLOOR_LAYOUT.faces[1];
    for (let i = 0; i < face.dots.length; i += 1) {
      const [dx, dy] = face.dots[i];
      // Dot 在 48×48 格居中约 24×24 像素圆点
      r(dx + 12, dy + 14, 24, 20, '#2b2420');
      r(dx + 14, dy + 12, 20, 24, '#2b2420');
      r(dx + 16, dy + 16, 16, 16, '#433934');
      r(dx + 18, dy + 18, 6, 4, '#6a5f56');
    }
  }

  /**
   * 绘制阶段 3C 骰子房 1–6 点骰面地板（diceroomprops.png，160×160 等比像素缩放居中）。
   */
  function drawDiceRoomFloor(canvasEl, pipsInput, images = {}) {
    if (!canvasEl) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const pips = Math.min(6, Math.max(1, Math.round(Number(pipsInput) || 1)));
    const face = DICE_FLOOR_LAYOUT.faces[pips] || DICE_FLOOR_LAYOUT.faces[1];
    const img = images && images.diceRoomProps;

    if (!isImageReady(img)) {
      drawFallbackDiceFloor(ctx, pips, w, h);
      return false;
    }

    const scaleX = w / DICE_FLOOR_LAYOUT.width;
    const scaleY = h / DICE_FLOOR_LAYOUT.height;

    // 1. 底板 Slab [0, 0, 160, 160]
    const [slx, sly, slw, slh] = DICE_FLOOR_LAYOUT.slab;
    safeDrawImage(ctx, img, slx, sly, slw, slh, 0, 0, w, h);

    // 2. 点位 Dot [160, 0, 48, 48]
    const [dtx, dty, dtw, dth] = DICE_FLOOR_LAYOUT.dot;
    for (let i = 0; i < face.dots.length; i += 1) {
      const [x, y] = face.dots[i];
      safeDrawImage(ctx, img, dtx, dty, dtw, dth, x * scaleX, y * scaleY, dtw * scaleX, dth * scaleY);
    }

    // 3. 对应面 Info 图标
    for (let i = 0; i < face.infos.length; i += 1) {
      const info = face.infos[i];
      const [ix, iy, iw, ih] = info.src;
      const [tx, ty] = info.dst;
      safeDrawImage(ctx, img, ix, iy, iw, ih, tx * scaleX, ty * scaleY, iw * scaleX, ih * scaleY);
    }

    return true;
  }

  /**
   * 图鉴列表纯分页工具（默认每页 45 格 = 9×5，720 件道具共 16 页）。
   */
  function paginateCodexItems(itemsInput, pageInput = 1, pageSizeInput = CODEX_GRID_SPEC.pageSize) {
    const list = Array.isArray(itemsInput) ? itemsInput : [];
    const pageSize =
      Number.isFinite(pageSizeInput) && pageSizeInput > 0 ? Math.floor(pageSizeInput) : CODEX_GRID_SPEC.pageSize;
    const totalItems = list.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Math.floor(Number(pageInput) || 1)));
    const startIndex = (safePage - 1) * pageSize;
    return {
      page: safePage,
      totalPages,
      pageSize,
      totalItems,
      startIndex,
      items: totalItems > 0 ? list.slice(startIndex, startIndex + pageSize) : [],
    };
  }

  /**
   * 计算鼠标在图鉴 Canvas 上命中的当前页格子索引（未命中返回 -1）。
   */
  function getCodexCellIndexFromPoint(offsetX, offsetY, rectWidth, rectHeight, pageItemsLength = CODEX_GRID_SPEC.pageSize) {
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isFinite(rectWidth) || !Number.isFinite(rectHeight)) {
      return -1;
    }
    if (rectWidth <= 0 || rectHeight <= 0) return -1;
    if (offsetX < 0 || offsetY < 0 || offsetX >= rectWidth || offsetY >= rectHeight) return -1;
    const col = Math.floor((offsetX / rectWidth) * CODEX_GRID_SPEC.cols);
    const row = Math.floor((offsetY / rectHeight) * CODEX_GRID_SPEC.rows);
    if (col < 0 || col >= CODEX_GRID_SPEC.cols || row < 0 || row >= CODEX_GRID_SPEC.rows) return -1;
    const idx = row * CODEX_GRID_SPEC.cols + col;
    return idx >= 0 && idx < pageItemsLength ? idx : -1;
  }

  /**
   * 离屏 Canvas source-in 剪影图集构建器（整张 items_atlas 仅染一次并 WeakMap 缓存，切页/悬停零 GC 零重算）。
   */
  function getOrBuildSilhouetteAtlas(atlasImg, tintColor, createOffscreenCanvas) {
    if (!isImageReady(atlasImg)) return null;
    if (silhouetteAtlasCache && silhouetteAtlasCache.has(atlasImg)) {
      return silhouetteAtlasCache.get(atlasImg);
    }
    const factory =
      typeof createOffscreenCanvas === 'function'
        ? createOffscreenCanvas
        : typeof document !== 'undefined' && typeof document.createElement === 'function'
        ? (w, h) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            return c;
          }
        : null;
    if (!factory) return null;
    try {
      const aw = atlasImg.naturalWidth || atlasImg.width;
      const ah = atlasImg.naturalHeight || atlasImg.height;
      const off = factory(aw, ah);
      if (!off) return null;
      const octx = off.getContext('2d');
      if (!octx) return null;
      octx.imageSmoothingEnabled = false;
      octx.clearRect(0, 0, aw, ah);
      octx.globalCompositeOperation = 'source-over';
      octx.drawImage(atlasImg, 0, 0, aw, ah);
      octx.globalCompositeOperation = 'source-in';
      octx.fillStyle = tintColor || CODEX_GRID_SPEC.silhouetteColor;
      octx.fillRect(0, 0, aw, ah);
      octx.globalCompositeOperation = 'source-over';
      if (silhouetteAtlasCache) {
        silhouetteAtlasCache.set(atlasImg, off);
      }
      return off;
    } catch (_err) {
      return null;
    }
  }

  function drawCodexFallbackTile(ctx, dx, dy, cellSize, item) {
    const quality = item && Number.isFinite(item.quality) ? Math.min(4, Math.max(0, Math.round(item.quality))) : 1;
    const qStyle = QUALITY_COLORS[quality] || QUALITY_COLORS[1];
    const collected = Boolean(item && item.collected);
    const m = 4;
    const inner = cellSize - m * 2;

    if (collected) {
      // 清晰像素圆角轮廓（切四角 2px）+ 品质底色 + 中心像素高光点
      ctx.fillStyle = qStyle.border;
      ctx.fillRect(dx + m + 2, dy + m, inner - 4, inner);
      ctx.fillRect(dx + m, dy + m + 2, inner, inner - 4);
      ctx.fillStyle = qStyle.bg;
      ctx.fillRect(dx + m + 3, dy + m + 2, inner - 6, inner - 4);
      ctx.fillRect(dx + m + 2, dy + m + 3, inner - 4, inner - 6);
      // 品质亮芯点
      ctx.fillStyle = '#fff9f0';
      ctx.fillRect(dx + m + 5, dy + m + 5, 4, 4);
      ctx.fillRect(dx + cellSize - m - 7, dy + cellSize - m - 7, 3, 3);
    } else {
      // 未收集兜底：轻深墨像素圆角轮廓 + 右下极小品质点
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.fillStyle = CODEX_GRID_SPEC.silhouetteColor;
      ctx.fillRect(dx + m + 3, dy + m + 1, inner - 6, 2);
      ctx.fillRect(dx + m + 3, dy + cellSize - m - 3, inner - 6, 2);
      ctx.fillRect(dx + m + 1, dy + m + 3, 2, inner - 6);
      ctx.fillRect(dx + cellSize - m - 3, dy + m + 3, 2, inner - 6);
      ctx.fillRect(dx + m + 2, dy + m + 2, 1, 1);
      ctx.fillRect(dx + cellSize - m - 3, dy + m + 2, 1, 1);
      ctx.fillRect(dx + m + 2, dy + cellSize - m - 3, 1, 1);
      ctx.fillRect(dx + cellSize - m - 3, dy + cellSize - m - 3, 1, 1);
      ctx.restore();
      ctx.fillStyle = qStyle.border;
      ctx.fillRect(dx + cellSize - m - 6, dy + cellSize - m - 6, 3, 3);
    }
  }

  function drawCodexCornerHighlight(ctx, dx, dy, cellSize, isSelected) {
    const inset = 1;
    const arm = isSelected ? 6 : 5;
    const thick = isSelected ? 2 : 1;
    const x0 = dx + inset;
    const y0 = dy + inset;
    const x1 = dx + cellSize - inset;
    const y1 = dy + cellSize - inset;

    ctx.save();
    ctx.fillStyle = isSelected ? '#7d2922' : '#2b2420';
    ctx.globalAlpha = isSelected ? 0.92 : 0.62;
    // 左上角标
    ctx.fillRect(x0, y0, arm, thick);
    ctx.fillRect(x0, y0, thick, arm);
    // 右上角标
    ctx.fillRect(x1 - arm, y0, arm, thick);
    ctx.fillRect(x1 - thick, y0, thick, arm);
    // 左下角标
    ctx.fillRect(x0, y1 - thick, arm, thick);
    ctx.fillRect(x0, y1 - arm, thick, arm);
    // 右下角标
    ctx.fillRect(x1 - arm, y1 - thick, arm, thick);
    ctx.fillRect(x1 - thick, y1 - arm, thick, arm);
    ctx.restore();
  }

  /**
   * M5.2-C 单图集 Canvas 道具图鉴整页渲染（9×5 = 45 格，每格 32×32，imageSmoothingEnabled = false）：
   *   - 已收集：items_atlas.png 全彩清晰原图；
   *   - 未收集：离屏 Canvas source-in 精确 alpha 深墨剪影（#3b2f2a 50% 透明度）；
   *   - 零 assets/raw/ 时降级为清晰像素圆角轮廓/品质点；
   *   - 悬停/选中格子绘制四角轻像素角标高亮（无厚重边框）。
   */
  function drawCodexGridPage(canvasEl, options = {}) {
    if (!canvasEl) return { rendered: 0, usedAtlas: false, usedSilhouette: false };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { rendered: 0, usedAtlas: false, usedSilhouette: false };

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const items = Array.isArray(options.items) ? options.items : [];
    const images = options.images || {};
    const atlasImg = images && images.itemsAtlas;
    const hasAtlas = isImageReady(atlasImg);
    const silhouetteAtlas = hasAtlas
      ? getOrBuildSilhouetteAtlas(atlasImg, CODEX_GRID_SPEC.silhouetteColor, options.createOffscreenCanvas)
      : null;

    const cols = CODEX_GRID_SPEC.cols;
    const rows = CODEX_GRID_SPEC.rows;
    const maxCells = cols * rows;
    const cellW = Math.floor(w / cols);
    const cellH = Math.floor(h / rows);
    const cellSize = Math.min(cellW, cellH);
    const hoverIndex = Number.isSafeInteger(options.hoverIndex) ? options.hoverIndex : -1;
    const selectedIndex = Number.isSafeInteger(options.selectedIndex) ? options.selectedIndex : -1;

    let rendered = 0;
    let usedAtlas = false;
    let usedSilhouette = false;

    const count = Math.min(maxCells, items.length);
    for (let i = 0; i < count; i += 1) {
      const item = items[i];
      if (!item) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const dx = col * cellW;
      const dy = row * cellH;
      const collected = Boolean(item.collected);
      const hasCoords = Number.isFinite(item.atlas_x) && Number.isFinite(item.atlas_y);

      if (hasAtlas && hasCoords) {
        const sw = Number.isFinite(item.width) && item.width > 0 ? item.width : 32;
        const sh = Number.isFinite(item.height) && item.height > 0 ? item.height : 32;
        if (collected) {
          if (safeDrawImage(ctx, atlasImg, item.atlas_x, item.atlas_y, sw, sh, dx, dy, cellSize, cellSize)) {
            usedAtlas = true;
          } else {
            drawCodexFallbackTile(ctx, dx, dy, cellSize, item);
          }
        } else if (silhouetteAtlas) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          const ok = safeDrawImage(ctx, silhouetteAtlas, item.atlas_x, item.atlas_y, sw, sh, dx, dy, cellSize, cellSize);
          ctx.restore();
          if (ok) {
            usedAtlas = true;
            usedSilhouette = true;
          } else {
            drawCodexFallbackTile(ctx, dx, dy, cellSize, item);
          }
        } else {
          // 兼容无 document 的纯 Node 测试或离屏创建失败：保留半透明原图降级或兜底
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = 0.28;
          const ok = safeDrawImage(ctx, atlasImg, item.atlas_x, item.atlas_y, sw, sh, dx, dy, cellSize, cellSize);
          ctx.restore();
          if (ok) {
            usedAtlas = true;
          } else {
            drawCodexFallbackTile(ctx, dx, dy, cellSize, item);
          }
        }
      } else {
        drawCodexFallbackTile(ctx, dx, dy, cellSize, item);
      }

      if (i === selectedIndex) {
        drawCodexCornerHighlight(ctx, dx, dy, cellSize, true);
      } else if (i === hoverIndex) {
        drawCodexCornerHighlight(ctx, dx, dy, cellSize, false);
      }
      rendered += 1;
    }

    return { rendered, usedAtlas, usedSilhouette };
  }

  const CODEX_COMPAT_SPEC = Object.freeze({
    iconSize: 40,
    switchSize: 14,
    borderColor: '#2b201c',
    fillColor: '#1e1613',
  });

  /**
   * M5.3-B 兼容栏正方形开关三态映射纯函数：
   *   - 未收集：'uncollected'（置灰禁用，不可开启）
   *   - 已收集且禁用：'disabled'（空心深墨方框）
   *   - 已收集且启用：'enabled'（实心涂黑像素方块）
   */
  function resolveCompatSwitchState(collected, disabled) {
    if (!collected) return 'uncollected';
    return disabled ? 'disabled' : 'enabled';
  }

  /**
   * M5.3-B 依据统一真相源 INTERACTIVE_TEAR_ITEM_IDS 构建兼容栏条目列表（后续追加新 ID 自动扩展）。
   */
  function buildCompatCodexEntries(interactiveIds, itemSource, collectedIds, disabledIds) {
    const idList = Array.isArray(interactiveIds) ? interactiveIds : [];
    const collectedSet = new Set(
      Array.isArray(collectedIds) ? collectedIds.map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0) : []
    );
    const disabledSet = new Set(
      Array.isArray(disabledIds) ? disabledIds.map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0) : []
    );

    const lookup = new Map();
    if (itemSource instanceof Map) {
      for (const [k, v] of itemSource.entries()) {
        if (v && Number.isSafeInteger(Number(k))) lookup.set(Number(k), v);
      }
    } else if (Array.isArray(itemSource)) {
      for (let i = 0; i < itemSource.length; i += 1) {
        const it = itemSource[i];
        if (it && Number.isSafeInteger(Number(it.id))) lookup.set(Number(it.id), it);
      }
    } else if (itemSource && typeof itemSource === 'object') {
      for (const [k, v] of Object.entries(itemSource)) {
        if (v && Number.isSafeInteger(Number(k))) lookup.set(Number(k), v);
      }
    }

    const entries = [];
    const seen = new Set();
    for (let i = 0; i < idList.length; i += 1) {
      const id = Number(idList[i]);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);

      const rawItem = lookup.get(id) || null;
      const collected = collectedSet.has(id);
      const disabled = disabledSet.has(id);
      const switchState = resolveCompatSwitchState(collected, disabled);
      const enabled = switchState === 'enabled';

      const item = rawItem
        ? Object.assign({}, rawItem, { id, collected })
        : {
            id,
            quality: 2,
            name_zh: `#${id}`,
            name_en: `Item #${id}`,
            description_zh: '',
            atlas_x: NaN,
            atlas_y: NaN,
            width: 32,
            height: 32,
            collected,
          };

      entries.push({
        id,
        item,
        collected,
        enabled,
        switchState,
        interactive: collected,
      });
    }
    return entries;
  }

  /**
   * M5.3-B 兼容栏单件道具像素图标绘制（40×40，全量 imageSmoothingEnabled = false）：
   *   - 已收集：items_atlas.png 按 (atlas_x, atlas_y, 32, 32) 全彩绘制；
   *   - 未收集：沿用图鉴同款离屏 #3b2f2a 50% 透明深墨剪影；
   *   - 零 assets/raw/ 时安全降级为清晰像素圆角块/深墨轮廓，零异常零 console.error。
   */
  function drawCodexCompatItemIcon(canvasEl, item, options = {}) {
    if (!canvasEl) return { usedAtlas: false, usedSilhouette: false };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { usedAtlas: false, usedSilhouette: false };

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const collected =
      options.collected !== undefined ? Boolean(options.collected) : Boolean(item && item.collected);
    const images = options.images || {};
    const atlasImg = images && images.itemsAtlas;
    const hasAtlas = isImageReady(atlasImg);
    const hasCoords = Boolean(item && Number.isFinite(item.atlas_x) && Number.isFinite(item.atlas_y));
    const side = Math.min(w, h);
    const dx = Math.floor((w - side) / 2);
    const dy = Math.floor((h - side) / 2);

    let usedAtlas = false;
    let usedSilhouette = false;

    if (hasAtlas && hasCoords) {
      const sw = Number.isFinite(item.width) && item.width > 0 ? item.width : 32;
      const sh = Number.isFinite(item.height) && item.height > 0 ? item.height : 32;
      if (collected) {
        if (safeDrawImage(ctx, atlasImg, item.atlas_x, item.atlas_y, sw, sh, dx, dy, side, side)) {
          usedAtlas = true;
        } else {
          drawCodexFallbackTile(ctx, dx, dy, side, Object.assign({}, item, { collected: true }));
        }
      } else {
        const silhouetteAtlas = getOrBuildSilhouetteAtlas(
          atlasImg,
          CODEX_GRID_SPEC.silhouetteColor,
          options.createOffscreenCanvas
        );
        if (silhouetteAtlas) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          const ok = safeDrawImage(ctx, silhouetteAtlas, item.atlas_x, item.atlas_y, sw, sh, dx, dy, side, side);
          ctx.restore();
          if (ok) {
            usedAtlas = true;
            usedSilhouette = true;
          } else {
            drawCodexFallbackTile(ctx, dx, dy, side, Object.assign({}, item, { collected: false }));
          }
        } else {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = 0.28;
          const ok = safeDrawImage(ctx, atlasImg, item.atlas_x, item.atlas_y, sw, sh, dx, dy, side, side);
          ctx.restore();
          if (ok) {
            usedAtlas = true;
          } else {
            drawCodexFallbackTile(ctx, dx, dy, side, Object.assign({}, item, { collected: false }));
          }
        }
      }
    } else {
      drawCodexFallbackTile(ctx, dx, dy, side, Object.assign({}, item || {}, { collected }));
    }

    if (options.selected) {
      drawCodexCornerHighlight(ctx, dx, dy, side, true);
    } else if (options.hovered) {
      drawCodexCornerHighlight(ctx, dx, dy, side, false);
    }

    return { usedAtlas, usedSilhouette };
  }

  // ==================== Batch 3：独立图鉴三入口 / 卡牌图鉴 / 药丸图鉴 Canvas 绘制 ====================

  const TAROT_CODEX_GRID_SPEC = Object.freeze({
    cols: 8,
    rows: 3,
    cellW: 36,
    cellH: 56,
    width: 288,
    height: 168,
    cardDrawW: 32,
    cardDrawH: 48,
  });

  const PILL_APPEARANCE_GRID_SPEC = Object.freeze({
    cols: 5,
    rows: 3,
    cellW: 56,
    cellH: 50,
    padX: 4,
    width: 288,
    height: 150,
    iconSize: 32,
  });

  const PILL_RESERVED_APPEARANCES = Object.freeze([
    Object.freeze({ color_id: 14, key: 'gold-gold', name_zh: '金药丸', reserved: true, is_gold: true, is_horse: false, isHorse: false }),
    Object.freeze({ color_id: 15, key: 'horse-pill', name_zh: '大药丸', reserved: true, is_gold: false, is_horse: true, isHorse: true }),
  ]);

  const PILL_POLARITY_COLORS = Object.freeze({
    positive: '#22c55e',
    negative: '#ef4444',
    neutral: '#d97706',
  });

  function formatPillPolarityLabel(polarity) {
    if (polarity === 'positive') return '正';
    if (polarity === 'negative') return '负';
    return '中';
  }

  function drawCodexRectCornerHighlight(ctx, dx, dy, w, h, isSelected) {
    const inset = 1;
    const arm = 6;
    ctx.save();
    ctx.fillStyle = isSelected ? CODEX_GRID_SPEC.selectedBorderColor : CODEX_GRID_SPEC.hoverBorderColor;
    ctx.globalAlpha = isSelected ? 0.96 : 0.72;
    const x0 = dx + inset;
    const y0 = dy + inset;
    const x1 = dx + w - inset - 1;
    const y1 = dy + h - inset - 1;
    ctx.fillRect(x0, y0, arm, 1);
    ctx.fillRect(x0, y0, 1, arm);
    ctx.fillRect(x1 - arm + 1, y0, arm, 1);
    ctx.fillRect(x1, y0, 1, arm);
    ctx.fillRect(x0, y1, arm, 1);
    ctx.fillRect(x0, y1 - arm + 1, 1, arm);
    ctx.fillRect(x1 - arm + 1, y1, arm, 1);
    ctx.fillRect(x1, y1 - arm + 1, 1, arm);
    ctx.restore();
  }

  /**
   * 像素轮廓兜底：为 #14 金药丸 / #15 大药丸 或 68 核心态缺失素材绘制干净深墨胶囊轮廓（零白块零报错）。
   */
  function drawPillPlaceholderSilhouette(ctx, cx, cy, isHorse, isGold, alpha = 0.56) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const bodyW = isHorse ? 22 : 16;
    const bodyH = isHorse ? 12 : 9;
    const x0 = Math.round(cx - bodyW / 2);
    const y0 = Math.round(cy - bodyH / 2);

    // 胶囊主体深墨轮廓
    ctx.fillStyle = '#3b2f2a';
    ctx.fillRect(x0 + 2, y0, bodyW - 4, bodyH);
    ctx.fillRect(x0 + 1, y0 + 1, bodyW - 2, bodyH - 2);
    ctx.fillRect(x0, y0 + 2, bodyW, bodyH - 4);

    // 中缝细节与顶部微高光（区分金药丸/大药丸形态）
    ctx.fillStyle = isGold ? '#735a38' : '#57463e';
    ctx.fillRect(x0 + 2, y0 + 2, Math.floor((bodyW - 4) / 2), bodyH - 4);
    ctx.fillStyle = '#251d1a';
    ctx.fillRect(Math.round(cx), y0 + 1, 1, bodyH - 2);
    if (isGold) {
      // 金药丸右上微星点剪影
      ctx.fillStyle = '#6f5634';
      ctx.fillRect(x0 + bodyW - 3, y0 - 3, 3, 1);
      ctx.fillRect(x0 + bodyW - 2, y0 - 4, 1, 3);
    }
    ctx.restore();
  }

  /**
   * 绘制独立「图鉴」目录页三入口图标（零新增 PNG）：
   *   - 'items': 死亡证明（Death Certificate，从 items_atlas.png 裁切）
   *   - 'cards': 黑桃 A（Ace of Spades，从 v102/pocket/ui_cardfronts.png 按 pocket_catalog 裁切）
   *   - 'pills': 全蓝药丸（blue-blue，color_id=1，从 v102/pocket/pickup_007_pill.png 裁切）
   */
  function drawCodexHubEntryIcon(canvasEl, kind, options = {}) {
    if (!canvasEl) return { ok: false, usedSprite: false, crop: null };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { ok: false, usedSprite: false, crop: null };

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const images = options.images || {};
    const disabled = Boolean(options.disabled);

    ctx.save();
    if (disabled) {
      ctx.globalAlpha = 0.42;
      if (typeof ctx.filter === 'string') {
        ctx.filter = 'grayscale(100%) contrast(0.95)';
      }
    }

    if (kind === 'items') {
      const sprite = options.deathCertificateSprite || null;
      const atlasImg = images.itemsAtlas || null;
      if (
        isImageReady(atlasImg) &&
        sprite &&
        Number.isFinite(sprite.atlas_x) &&
        Number.isFinite(sprite.atlas_y)
      ) {
        const sw = Number.isFinite(sprite.width) && sprite.width > 0 ? sprite.width : 32;
        const sh = Number.isFinite(sprite.height) && sprite.height > 0 ? sprite.height : 32;
        const drawSize = 32;
        const dx = Math.floor((w - drawSize) / 2);
        const dy = Math.floor((h - drawSize) / 2);
        const ok = safeDrawImage(ctx, atlasImg, sprite.atlas_x, sprite.atlas_y, sw, sh, dx, dy, drawSize, drawSize);
        ctx.restore();
        if (ok) {
          return {
            ok: true,
            usedSprite: true,
            crop: { x: sprite.atlas_x, y: sprite.atlas_y, w: sw, h: sh },
          };
        }
      } else {
        ctx.restore();
      }
      // 极简纸卷剪影兜底
      ctx.save();
      ctx.fillStyle = '#5c4b43';
      ctx.fillRect(Math.floor(w / 2) - 10, Math.floor(h / 2) - 11, 20, 22);
      ctx.fillStyle = '#e7d7b8';
      ctx.fillRect(Math.floor(w / 2) - 8, Math.floor(h / 2) - 9, 16, 18);
      ctx.restore();
      return { ok: true, usedSprite: false, crop: null };
    }

    if (kind === 'cards') {
      const cardImg = images.uiCardfronts || null;
      const crop = options.aceOfSpadesCrop || null;
      if (
        isImageReady(cardImg) &&
        crop &&
        Number.isFinite(crop.x) &&
        Number.isFinite(crop.y) &&
        Number.isFinite(crop.w) &&
        Number.isFinite(crop.h) &&
        crop.w > 0 &&
        crop.h > 0
      ) {
        const scale = Math.min(Math.floor(w / crop.w), Math.floor(h / crop.h));
        const dw = crop.w * Math.max(1, scale);
        const dh = crop.h * Math.max(1, scale);
        const dx = Math.floor((w - dw) / 2);
        const dy = Math.floor((h - dh) / 2);
        const ok = safeDrawImage(ctx, cardImg, crop.x, crop.y, crop.w, crop.h, dx, dy, dw, dh);
        ctx.restore();
        if (ok) {
          return {
            ok: true,
            usedSprite: true,
            crop: { x: crop.x, y: crop.y, w: crop.w, h: crop.h },
          };
        }
      } else {
        ctx.restore();
      }
      // 68 核心态暗色卡牌剪影
      ctx.save();
      ctx.globalAlpha = disabled ? 0.45 : 0.62;
      ctx.fillStyle = '#3b2f2a';
      const cw = 20;
      const ch = 28;
      const cx = Math.floor((w - cw) / 2);
      const cy = Math.floor((h - ch) / 2);
      ctx.fillRect(cx, cy, cw, ch);
      ctx.fillStyle = '#c5b49b';
      ctx.fillRect(cx + 2, cy + 2, cw - 4, ch - 4);
      ctx.fillStyle = '#3b2f2a';
      ctx.fillRect(Math.floor(w / 2) - 3, Math.floor(h / 2) - 4, 6, 6);
      ctx.fillRect(Math.floor(w / 2) - 1, Math.floor(h / 2) + 2, 2, 4);
      ctx.restore();
      return { ok: true, usedSprite: false, crop: null };
    }

    if (kind === 'pills') {
      const pillImg = images.pillPickup || null;
      const crop = options.bluePillCrop || null;
      if (
        isImageReady(pillImg) &&
        crop &&
        Number.isFinite(crop.x) &&
        Number.isFinite(crop.y) &&
        Number.isFinite(crop.w) &&
        Number.isFinite(crop.h) &&
        crop.w > 0 &&
        crop.h > 0
      ) {
        const dw = Math.min(w, crop.w);
        const dh = Math.min(h, crop.h);
        const dx = Math.floor((w - dw) / 2);
        const dy = Math.floor((h - dh) / 2);
        const ok = safeDrawImage(ctx, pillImg, crop.x, crop.y, crop.w, crop.h, dx, dy, dw, dh);
        ctx.restore();
        if (ok) {
          return {
            ok: true,
            usedSprite: true,
            crop: { x: crop.x, y: crop.y, w: crop.w, h: crop.h },
          };
        }
      } else {
        ctx.restore();
      }
      drawPillPlaceholderSilhouette(ctx, w / 2, h / 2, false, false, disabled ? 0.42 : 0.62);
      return { ok: true, usedSprite: false, crop: null };
    }

    ctx.restore();
    return { ok: false, usedSprite: false, crop: null };
  }

  /**
   * 命中测试：卡牌图鉴（8×3 = 22 格，一页装完）。
   */
  function getTarotCodexCellIndexFromPoint(offsetX, offsetY, rectWidth, rectHeight, totalCards = 22) {
    if (
      !Number.isFinite(offsetX) ||
      !Number.isFinite(offsetY) ||
      !Number.isFinite(rectWidth) ||
      !Number.isFinite(rectHeight) ||
      rectWidth <= 0 ||
      rectHeight <= 0
    ) {
      return -1;
    }
    const col = Math.floor((offsetX / rectWidth) * TAROT_CODEX_GRID_SPEC.cols);
    const row = Math.floor((offsetY / rectHeight) * TAROT_CODEX_GRID_SPEC.rows);
    if (col < 0 || col >= TAROT_CODEX_GRID_SPEC.cols || row < 0 || row >= TAROT_CODEX_GRID_SPEC.rows) {
      return -1;
    }
    const idx = row * TAROT_CODEX_GRID_SPEC.cols + col;
    return idx >= 0 && idx < totalCards ? idx : -1;
  }

  /**
   * 绘制正/逆位塔罗牌图鉴网格（8×3 共 22 格，2× 整数像素缩放 32×48；逆位 180° 倒置 + 暗紫红滤镜）。
   */
  function drawTarotCodexGridPage(canvasEl, options = {}) {
    if (!canvasEl) return { rendered: 0, usedAtlas: false };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { rendered: 0, usedAtlas: false };

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const cards = Array.isArray(options.cards) ? options.cards : [];
    const collectedSet = new Set(
      Array.isArray(options.collectedIds) ? options.collectedIds.map((v) => Number(v)) : []
    );
    const reversed = Boolean(options.reversed);
    const hoverIndex = Number.isInteger(options.hoverIndex) ? options.hoverIndex : -1;
    const selectedIndex = Number.isInteger(options.selectedIndex) ? options.selectedIndex : -1;
    const images = options.images || {};
    const cardImg = images.uiCardfronts || null;
    const hasAtlas = isImageReady(cardImg);
    const silhouetteAtlas = hasAtlas
      ? getOrBuildSilhouetteAtlas(cardImg, CODEX_GRID_SPEC.silhouetteColor, options.createOffscreenCanvas)
      : null;

    const cols = TAROT_CODEX_GRID_SPEC.cols;
    const cellW = TAROT_CODEX_GRID_SPEC.cellW;
    const cellH = TAROT_CODEX_GRID_SPEC.cellH;
    const drawW = TAROT_CODEX_GRID_SPEC.cardDrawW;
    const drawH = TAROT_CODEX_GRID_SPEC.cardDrawH;

    let rendered = 0;
    let usedAtlas = false;

    for (let i = 0; i < cards.length && i < cols * TAROT_CODEX_GRID_SPEC.rows; i += 1) {
      const card = cards[i];
      if (!card) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cellX = col * cellW;
      const cellY = row * cellH;
      const cx = Math.round(cellX + cellW / 2);
      const cy = Math.round(cellY + cellH / 2);
      const collected = collectedSet.has(Number(card.id));
      const crop = card.crop || null;

      if (hasAtlas && crop && crop.w > 0 && crop.h > 0) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(cx, cy);
        if (reversed) {
          ctx.rotate(Math.PI);
        }
        if (collected) {
          if (reversed && typeof ctx.filter === 'string') {
            ctx.filter = 'hue-rotate(-45deg) saturate(1.45) brightness(0.84) contrast(1.12)';
          }
          const ok = safeDrawImage(
            ctx,
            cardImg,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            -Math.floor(drawW / 2),
            -Math.floor(drawH / 2),
            drawW,
            drawH
          );
          if (ok) usedAtlas = true;
        } else if (silhouetteAtlas) {
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          const ok = safeDrawImage(
            ctx,
            silhouetteAtlas,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            -Math.floor(drawW / 2),
            -Math.floor(drawH / 2),
            drawW,
            drawH
          );
          if (ok) usedAtlas = true;
        } else {
          ctx.globalAlpha = 0.28;
          const ok = safeDrawImage(
            ctx,
            cardImg,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            -Math.floor(drawW / 2),
            -Math.floor(drawH / 2),
            drawW,
            drawH
          );
          if (ok) usedAtlas = true;
        }
        ctx.restore();
      } else {
        ctx.save();
        ctx.globalAlpha = collected ? 0.9 : 0.45;
        ctx.fillStyle = collected ? (reversed ? '#6b1d45' : '#8b6f47') : '#3b2f2a';
        ctx.fillRect(cx - 12, cy - 18, 24, 36);
        ctx.restore();
      }

      if (i === selectedIndex) {
        drawCodexRectCornerHighlight(ctx, cellX + 1, cellY + 2, cellW - 2, cellH - 4, true);
      } else if (i === hoverIndex) {
        drawCodexRectCornerHighlight(ctx, cellX + 1, cellY + 2, cellW - 2, cellH - 4, false);
      }
      rendered += 1;
    }

    return { rendered, usedAtlas };
  }

  /**
   * 命中测试：药丸「外形」图鉴（5×3 = 15 格，一页装完）。
   */
  function getPillAppearanceCellIndexFromPoint(offsetX, offsetY, rectWidth, rectHeight, totalSlots = 15) {
    if (
      !Number.isFinite(offsetX) ||
      !Number.isFinite(offsetY) ||
      !Number.isFinite(rectWidth) ||
      !Number.isFinite(rectHeight) ||
      rectWidth <= 0 ||
      rectHeight <= 0
    ) {
      return -1;
    }
    const sx = (offsetX / rectWidth) * PILL_APPEARANCE_GRID_SPEC.width;
    const sy = (offsetY / rectHeight) * PILL_APPEARANCE_GRID_SPEC.height;
    const innerX = sx - PILL_APPEARANCE_GRID_SPEC.padX;
    if (innerX < 0) return -1;
    const col = Math.floor(innerX / PILL_APPEARANCE_GRID_SPEC.cellW);
    const row = Math.floor(sy / PILL_APPEARANCE_GRID_SPEC.cellH);
    if (col < 0 || col >= PILL_APPEARANCE_GRID_SPEC.cols || row < 0 || row >= PILL_APPEARANCE_GRID_SPEC.rows) {
      return -1;
    }
    const idx = row * PILL_APPEARANCE_GRID_SPEC.cols + col;
    return idx >= 0 && idx < totalSlots ? idx : -1;
  }

  /**
   * 构建 15 格药丸「外形」条目列表（#1–#13 常规 + #14 金药丸 + #15 大药丸；优先读取 Batch 4A 真实裁切框，缺省安全降级占位）。
   */
  function buildPillAppearanceSlots(pillColors) {
    const src = Array.isArray(pillColors) ? pillColors : [];
    const byId = new Map();
    for (let i = 0; i < src.length; i += 1) {
      const c = src[i];
      if (c && Number.isSafeInteger(c.color_id) && c.color_id >= 1 && c.color_id <= 15) {
        byId.set(c.color_id, c);
      }
    }
    const slots = [];
    for (let id = 1; id <= 13; id += 1) {
      const found = byId.get(id);
      slots.push(
        found
          ? Object.assign({ reserved: false, is_gold: false, is_horse: false, isHorse: false }, found)
          : {
              color_id: id,
              key: `pill_${id}`,
              name_zh: `药丸 #${id}`,
              pickup_crop: null,
              hud_crop: null,
              reserved: false,
              is_gold: false,
              is_horse: false,
              isHorse: false,
            }
      );
    }
    for (let i = 0; i < PILL_RESERVED_APPEARANCES.length; i += 1) {
      const fallback = PILL_RESERVED_APPEARANCES[i];
      const found = byId.get(fallback.color_id);
      if (found && (found.hud_crop || found.pickup_crop)) {
        slots.push(
          Object.assign({}, fallback, found, {
            reserved: false,
            is_gold: fallback.color_id === 14 || Boolean(found.is_gold),
            is_horse: fallback.color_id === 15 || Boolean(found.is_horse),
            isHorse: fallback.color_id === 15 || Boolean(found.is_horse),
          })
        );
      } else {
        slots.push(Object.assign({}, fallback, { pickup_crop: null, hud_crop: null }));
      }
    }
    return slots;
  }

  /**
   * 构建面板药丸图鉴完整视图模型（15 外形 + 50 效果 + 68 核心降级提示），供 panel.js 与单测复用。
   */
  function buildPillCodexViewModel(catalog, pocketCodex, pillEffectsApi = null) {
    const ready = Boolean(catalog && catalog.ready);
    const codex = pocketCodex && typeof pocketCodex === 'object' ? pocketCodex : {};
    const collectedColorSet = new Set(
      Array.isArray(codex.collected_pill_color_ids)
        ? codex.collected_pill_color_ids.map((v) => Number(v)).filter((v) => Number.isSafeInteger(v) && v >= 1 && v <= 15)
        : []
    );
    const collectedEffectSet = new Set(
      Array.isArray(codex.collected_pill_effect_ids)
        ? codex.collected_pill_effect_ids.map((v) => Number(v)).filter((v) => Number.isSafeInteger(v) && v >= 0 && v <= 49)
        : []
    );

    const appearanceSlots = buildPillAppearanceSlots(ready && Array.isArray(catalog.pill_colors) ? catalog.pill_colors : []);
    const appearances = appearanceSlots.map((slot) => {
      const collected = collectedColorSet.has(Number(slot.color_id));
      const isGold = Number(slot.color_id) === 14 || Boolean(slot.is_gold);
      const isHorse = Number(slot.color_id) === 15 || Boolean(slot.is_horse || slot.isHorse);
      return {
        colorId: Number(slot.color_id),
        key: slot.key,
        nameZh: slot.name_zh,
        collected,
        isGold,
        isHorse,
        hudCrop: slot.hud_crop || null,
        pickupCrop: slot.pickup_crop || null,
        displayTitle: collected ? `#${slot.color_id} ${slot.name_zh}` : `#${slot.color_id} ???`,
      };
    });

    const rawEffects = ready && Array.isArray(catalog.pill_effects) ? catalog.pill_effects : [];
    const effects = rawEffects.map((eff, idx) => {
      const id = Number(eff.id);
      const order = Number.isSafeInteger(eff.order) && eff.order > 0 ? eff.order : idx + 1;
      const meta =
        pillEffectsApi && typeof pillEffectsApi.getPillEffect === 'function' ? pillEffectsApi.getPillEffect(id) : null;
      const polarity =
        (meta && meta.polarity) ||
        (eff.polarity === 'positive' || eff.polarity === 'negative' || eff.polarity === 'neutral'
          ? eff.polarity
          : 'neutral');
      const polarityLabel = formatPillPolarityLabel(polarity);
      const collected = collectedEffectSet.has(id);
      const nameZh = eff.name_zh || (meta && meta.name_zh) || eff.name_en || `药丸 #${id}`;
      const shortDesc = (meta && meta.feedbackText) || eff.description_zh || '';
      return {
        id,
        order,
        polarity,
        polarityLabel,
        collected,
        nameZh,
        displayName: collected ? nameZh : '???',
        displayTitle: collected ? `#${order} ${nameZh} [${polarityLabel}]` : `#${order} ??? [${polarityLabel}]`,
        displayDesc: collected ? shortDesc : '未收集 · 吞服对应药丸解锁',
      };
    });

    return {
      ready,
      appearanceCollected: collectedColorSet.size,
      appearanceTotal: 15,
      appearanceHeader: `已收集 ${collectedColorSet.size} / 15`,
      effectCollected: collectedEffectSet.size,
      effectTotal: 50,
      effectHeader: `已收集 ${collectedEffectSet.size} / 50`,
      appearances,
      effects,
      degradedHint: ready ? '' : '补全扩展素材后可查看卡牌与药丸图鉴',
    };
  }

  /**
   * 绘制药丸「外形」15 格（5×3 一页装完）：
   *   - 已收集优先展示原版 ui_cardspills.png 的 hud_crop（兜底 pickup_007_pill.png 的 pickup_crop）；
   *   - #14 金药丸已收集附带柔和金色光环，#15 大药丸图标视觉略放大突出 Horse Pill 辨识度；
   *   - 未收集统一显示暗剪影 + 锁态小标记；68 核心缺图态零报错安全降级。
   */
  function drawPillAppearanceGrid(canvasEl, options = {}) {
    if (!canvasEl) return { rendered: 0, usedAtlas: false, usedHudAtlas: false };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { rendered: 0, usedAtlas: false, usedHudAtlas: false };

    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;

    const slots = Array.isArray(options.slots) ? options.slots : buildPillAppearanceSlots(options.pillColors);
    const collectedSet = new Set(
      Array.isArray(options.collectedColorIds) ? options.collectedColorIds.map((v) => Number(v)) : []
    );
    const hoverIndex = Number.isInteger(options.hoverIndex) ? options.hoverIndex : -1;
    const selectedIndex = Number.isInteger(options.selectedIndex) ? options.selectedIndex : -1;
    const images = options.images || {};
    const hudImg = images.uiCardspills || null;
    const hasHudAtlas = isImageReady(hudImg);
    const hudSilhouetteAtlas = hasHudAtlas
      ? getOrBuildSilhouetteAtlas(hudImg, CODEX_GRID_SPEC.silhouetteColor, options.createOffscreenCanvas)
      : null;
    const pillImg = images.pillPickup || null;
    const hasPickupAtlas = isImageReady(pillImg);
    const pickupSilhouetteAtlas = hasPickupAtlas
      ? getOrBuildSilhouetteAtlas(pillImg, CODEX_GRID_SPEC.silhouetteColor, options.createOffscreenCanvas)
      : null;

    const cols = PILL_APPEARANCE_GRID_SPEC.cols;
    const cellW = PILL_APPEARANCE_GRID_SPEC.cellW;
    const cellH = PILL_APPEARANCE_GRID_SPEC.cellH;
    const padX = PILL_APPEARANCE_GRID_SPEC.padX;
    const baseIconSize = PILL_APPEARANCE_GRID_SPEC.iconSize;

    let rendered = 0;
    let usedAtlas = false;
    let usedHudAtlas = false;

    for (let i = 0; i < slots.length && i < 15; i += 1) {
      const slot = slots[i];
      if (!slot) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cellX = padX + col * cellW;
      const cellY = row * cellH;
      const cx = Math.round(cellX + cellW / 2);
      const cy = Math.round(cellY + cellH / 2);
      const collected = collectedSet.has(Number(slot.color_id));
      const isGold = Number(slot.color_id) === 14 || Boolean(slot.is_gold);
      const isHorse = Number(slot.color_id) === 15 || Boolean(slot.is_horse || slot.isHorse);
      const iconSize = isHorse ? Math.round(baseIconSize * 1.18) : baseIconSize;
      const dx = Math.round(cx - iconSize / 2);
      const dy = Math.round(cy - iconSize / 2);

      const useHud = Boolean(!slot.reserved && hasHudAtlas && slot.hud_crop && slot.hud_crop.w > 0 && slot.hud_crop.h > 0);
      const usePickup = Boolean(
        !useHud && !slot.reserved && hasPickupAtlas && slot.pickup_crop && slot.pickup_crop.w > 0 && slot.pickup_crop.h > 0
      );

      if (collected && isGold) {
        ctx.save();
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.round(iconSize * 0.56), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (useHud) {
        const crop = slot.hud_crop;
        if (collected) {
          if (safeDrawImage(ctx, hudImg, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
            usedHudAtlas = true;
          }
        } else if (hudSilhouetteAtlas) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          if (safeDrawImage(ctx, hudSilhouetteAtlas, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
            usedHudAtlas = true;
          }
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = 0.28;
          if (safeDrawImage(ctx, hudImg, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
            usedHudAtlas = true;
          }
          ctx.restore();
        }
      } else if (usePickup) {
        const crop = slot.pickup_crop;
        if (collected) {
          if (safeDrawImage(ctx, pillImg, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
          }
        } else if (pickupSilhouetteAtlas) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          if (safeDrawImage(ctx, pickupSilhouetteAtlas, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
          }
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = 0.28;
          if (safeDrawImage(ctx, pillImg, crop.x, crop.y, crop.w, crop.h, dx, dy, iconSize, iconSize)) {
            usedAtlas = true;
          }
          ctx.restore();
        }
      } else {
        drawPillPlaceholderSilhouette(ctx, cx, cy, isHorse, isGold, collected ? 0.85 : 0.45);
      }

      // 未收集态右下角绘制极简锁形像素角标，强化锁态区分
      if (!collected) {
        const lx = cellX + cellW - 14;
        const ly = cellY + cellH - 13;
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = '#3b2f2a';
        ctx.fillRect(lx, ly + 3, 6, 5);
        ctx.fillRect(lx + 1, ly, 4, 3);
        ctx.fillStyle = '#d6c6b2';
        ctx.fillRect(lx + 2, ly + 1, 2, 2);
        ctx.restore();
      }

      if (i === selectedIndex) {
        drawCodexRectCornerHighlight(ctx, cellX + 6, cellY + 5, cellW - 12, cellH - 10, true);
      } else if (i === hoverIndex) {
        drawCodexRectCornerHighlight(ctx, cellX + 6, cellY + 5, cellW - 12, cellH - 10, false);
      }
      rendered += 1;
    }

    return { rendered, usedAtlas, usedHudAtlas };
  }

  /**
   * 绘制药丸「效果」9×5 分页网格（50 格共 2 页）：
   *   - 每格按效果 ID 确定性配图（严格限定 1..13 普通胶囊），并在右上角标注极性色标（绿正 / 红负 / 黄中）；
   *   - 未收集置灰剪影，已收集清晰展示。
   */
  function drawPillEffectsGridPage(canvasEl, options = {}) {
    if (!canvasEl) return { rendered: 0, usedAtlas: false, polarityCounts: { positive: 0, negative: 0, neutral: 0 } };
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return { rendered: 0, usedAtlas: false, polarityCounts: { positive: 0, negative: 0, neutral: 0 } };

    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.imageSmoothingEnabled = false;

    const effects = Array.isArray(options.effects) ? options.effects : [];
    const pillColors = Array.isArray(options.pillColors)
      ? options.pillColors.filter((c) => c && c.color_id >= 1 && c.color_id <= 13)
      : [];
    const collectedSet = new Set(
      Array.isArray(options.collectedEffectIds) ? options.collectedEffectIds.map((v) => Number(v)) : []
    );
    const colorIndexFn =
      typeof options.getColorIndex === 'function'
        ? options.getColorIndex
        : (effectId, count) => {
            const safeCount = count > 0 ? Math.min(13, count) : 13;
            const n = Number.isFinite(Number(effectId)) ? Math.floor(Number(effectId)) : 0;
            return (Math.imul((n + 17) ^ 0x9e3779b1, 2654435761) >>> 0) % safeCount;
          };

    const hoverIndex = Number.isInteger(options.hoverIndex) ? options.hoverIndex : -1;
    const selectedIndex = Number.isInteger(options.selectedIndex) ? options.selectedIndex : -1;
    const images = options.images || {};
    const pillImg = images.pillPickup || null;
    const hasAtlas = isImageReady(pillImg);
    const silhouetteAtlas = hasAtlas
      ? getOrBuildSilhouetteAtlas(pillImg, CODEX_GRID_SPEC.silhouetteColor, options.createOffscreenCanvas)
      : null;

    const cols = CODEX_GRID_SPEC.cols;
    const rows = CODEX_GRID_SPEC.rows;
    const cellSize = CODEX_GRID_SPEC.cellSize;
    let rendered = 0;
    let usedAtlas = false;
    const polarityCounts = { positive: 0, negative: 0, neutral: 0 };

    for (let i = 0; i < effects.length && i < cols * rows; i += 1) {
      const eff = effects[i];
      if (!eff) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const dx = col * cellSize;
      const dy = row * cellSize;
      const collected = collectedSet.has(Number(eff.id));
      const colorCount = pillColors.length > 0 ? Math.min(13, pillColors.length) : 13;
      const colorIdx = colorIndexFn(eff.id, colorCount);
      const colorObj = pillColors[colorIdx] || null;
      const crop = colorObj && colorObj.pickup_crop ? colorObj.pickup_crop : null;

      if (hasAtlas && crop && crop.w > 0 && crop.h > 0) {
        if (collected) {
          if (safeDrawImage(ctx, pillImg, crop.x, crop.y, crop.w, crop.h, dx, dy, cellSize, cellSize)) {
            usedAtlas = true;
          }
        } else if (silhouetteAtlas) {
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.globalAlpha = CODEX_GRID_SPEC.silhouetteAlpha;
          if (safeDrawImage(ctx, silhouetteAtlas, crop.x, crop.y, crop.w, crop.h, dx, dy, cellSize, cellSize)) {
            usedAtlas = true;
          }
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = 0.28;
          if (safeDrawImage(ctx, pillImg, crop.x, crop.y, crop.w, crop.h, dx, dy, cellSize, cellSize)) {
            usedAtlas = true;
          }
          ctx.restore();
        }
      } else {
        drawPillPlaceholderSilhouette(ctx, dx + cellSize / 2, dy + cellSize / 2, false, false, collected ? 0.85 : 0.45);
      }

      // 右上角极性色标（正=绿 / 负=红 / 中=琥珀黄）
      const pol =
        eff.polarity === 'positive' || eff.polarity === 'negative' || eff.polarity === 'neutral'
          ? eff.polarity
          : 'neutral';
      polarityCounts[pol] += 1;
      const dotColor = PILL_POLARITY_COLORS[pol] || PILL_POLARITY_COLORS.neutral;
      ctx.save();
      ctx.globalAlpha = collected ? 0.95 : 0.45;
      ctx.fillStyle = '#241c18';
      ctx.fillRect(dx + cellSize - 7, dy + 2, 5, 5);
      ctx.fillStyle = dotColor;
      ctx.fillRect(dx + cellSize - 6, dy + 3, 3, 3);
      ctx.restore();

      if (i === selectedIndex) {
        drawCodexCornerHighlight(ctx, dx, dy, cellSize, true);
      } else if (i === hoverIndex) {
        drawCodexCornerHighlight(ctx, dx, dy, cellSize, false);
      }
      rendered += 1;
    }

    return { rendered, usedAtlas, polarityCounts };
  }

  return {
    QUALITY_COLORS,
    DOOR_SPECS,
    RESTOCK_MACHINE_SPEC,
    SHOP_DROP_COIN_SPEC,
    SHOPKEEPER_SPEC,
    ALTAR_CROP,
    DEFAULT_MYSTERY_GIFT_SPEC,
    CODEX_GRID_SPEC,
    CODEX_COMPAT_SPEC,
    TAROT_CODEX_GRID_SPEC,
    PILL_APPEARANCE_GRID_SPEC,
    PILL_RESERVED_APPEARANCES,
    PILL_POLARITY_COLORS,
    formatPillPolarityLabel,
    buildPillCodexViewModel,
    DICE_FACE_EFFECT_HINTS,
    DICE_FLOOR_LAYOUT,
    isImageReady,
    drawLockedDoor,
    drawRoomEntryIcon,
    drawItemIcon,
    drawShopKeyIcon,
    drawRestockMachine,
    drawRestockExplosionFrame,
    drawShopDropCoin,
    drawShopkeeperStatue,
    drawFallbackMysteryGiftBox,
    drawTreasurePedestalScene,
    drawDiceRoomFloor,
    paginateCodexItems,
    getCodexCellIndexFromPoint,
    drawCodexGridPage,
    resolveCompatSwitchState,
    buildCompatCodexEntries,
    drawCodexCompatItemIcon,
    drawCodexHubEntryIcon,
    getTarotCodexCellIndexFromPoint,
    drawTarotCodexGridPage,
    getPillAppearanceCellIndexFromPoint,
    buildPillAppearanceSlots,
    drawPillAppearanceGrid,
    drawPillEffectsGridPage,
  };
});
