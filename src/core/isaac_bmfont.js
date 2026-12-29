/**
 * 糖梅宝宝桌宠 · 共享 BMFont v3 二进制官中字体渲染器 & 原版 Adjustor1 刻度条工具
 *
 * 单一职责：
 *   1. 用 DataView 完整解析 BMFont v3 二进制（魔数 BMF\x03，Block 1–5: info / common / pages / chars / kerning）。
 *   2. 图集页名大小写兼容回退：优先尝试 .fnt 原始页名，失败自动回退全小写文件名（兼容大小写敏感文件系统）。
 *   3. 离屏 Canvas source-in 炭笔上墨：将原版纯白透明底字形染成以撒炭黑/暗红/灰褐墨色，全程关闭插值
 *      （imageSmoothingEnabled = false）保留粗糙手绘锯齿边。
 *   4. 两档确定性逐字错落（handwritten / subtle）：基于 charCode + index + seed 固定哈希，每帧恒定不闪烁。
 *   5. 无 raw 字体资产时静默降级至仓库内置 IsaacPixelCJK（woff2）绘制同等墨色与微倾风格，零报错不白屏。
 *   6. 解析 optionsmenu.anm2 精确获取 11 帧手绘竖杠刻度条 Adjustor1（0–10 档）裁切坐标并提供共用绘制。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.BabyPlum = root.BabyPlum || {};
    root.BabyPlum.IsaacBMFont = api.IsaacBMFont;
    root.BabyPlum.parseBmFontBinary = api.parseBmFontBinary;
    root.BabyPlum.resolvePageCandidates = api.resolvePageCandidates;
    root.BabyPlum.computeGlyphJitter = api.computeGlyphJitter;
    root.BabyPlum.parseAdjustor1FramesFromAnm2 = api.parseAdjustor1FramesFromAnm2;
    root.BabyPlum.getAdjustor1FrameForLevel = api.getAdjustor1FrameForLevel;
    root.BabyPlum.mapRatioToAdjustorLevel = api.mapRatioToAdjustorLevel;
    root.BabyPlum.mapPercentToAdjustorLevel = api.mapPercentToAdjustorLevel;
    root.BabyPlum.drawAdjustor1Bar = api.drawAdjustor1Bar;
    root.BabyPlum.INK_COLORS = api.INK_COLORS;
    root.BabyPlum.DEFAULT_ADJUSTOR1_FRAMES = api.DEFAULT_ADJUSTOR1_FRAMES;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_FNT_PATH = './assets/raw/fonts/teammeatfontextended16bold.fnt';
  const DEFAULT_FONT_DIR = './assets/raw/fonts';
  const FALLBACK_FONT_FAMILY = '"IsaacPixelCJK", "Microsoft YaHei UI", "PingFang SC", sans-serif';

  const INK_COLORS = Object.freeze({
    primary: '#2b2420',
    accent: '#7a231d',
    secondary: '#5a4e46',
    muted: '#73655b',
    gold: '#6f4812',
    danger: '#8f1f1b',
    green: '#2b5934',
  });

  /**
   * 实测解析自 assets/raw/ui_theme/main_menu/optionsmenu.anm2 (Animation="SFX", Layer 0) 的 11 帧
   * Adjustor1（0–10 档手绘炭黑竖杠，64×16，yCrop 400→240 步进 -16）。
   */
  const DEFAULT_ADJUSTOR1_FRAMES = Object.freeze(
    Array.from({ length: 11 }, (_, level) =>
      Object.freeze({
        level,
        xCrop: 192,
        yCrop: 400 - level * 16,
        width: 64,
        height: 16,
      })
    )
  );

  function toDataView(input) {
    if (!input) return null;
    if (input instanceof DataView) return input;
    if (input instanceof ArrayBuffer) return new DataView(input);
    if (ArrayBuffer.isView(input)) {
      return new DataView(input.buffer, input.byteOffset, input.byteLength);
    }
    return null;
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    }
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  function readNullTerminatedString(dv, start, end) {
    let cursor = start;
    while (cursor < end && dv.getUint8(cursor) !== 0) {
      cursor += 1;
    }
    const slice = new Uint8Array(dv.buffer, dv.byteOffset + start, cursor - start);
    return {
      text: decodeUtf8(slice),
      nextOffset: cursor < end ? cursor + 1 : end,
    };
  }

  /**
   * 完整解析 BMFont v3 二进制文件（魔数 BMF\x03，Block 1–5: info / common / pages / chars / kerning）。
   * @param {ArrayBuffer | Uint8Array | Buffer | DataView} input
   * @returns {object}
   */
  function parseBmFontBinary(input) {
    const dv = toDataView(input);
    if (!dv || dv.byteLength < 4) {
      throw new Error('Invalid BMFont binary: buffer too short');
    }

    const b0 = dv.getUint8(0);
    const b1 = dv.getUint8(1);
    const b2 = dv.getUint8(2);
    const version = dv.getUint8(3);
    if (b0 !== 0x42 || b1 !== 0x4d || b2 !== 0x46 || version !== 3) {
      throw new Error(`Invalid BMFont header: expected BMF\\x03, got ${b0},${b1},${b2},v${version}`);
    }

    let info = null;
    let common = null;
    const pages = [];
    const chars = new Map();
    const kernings = new Map();

    let offset = 4;
    const totalLen = dv.byteLength;

    while (offset + 5 <= totalLen) {
      const blockType = dv.getUint8(offset);
      const blockSize = dv.getUint32(offset + 1, true);
      offset += 5;

      if (offset + blockSize > totalLen) {
        throw new Error(`Truncated BMFont block ${blockType}: size=${blockSize}, remaining=${totalLen - offset}`);
      }

      const blockEnd = offset + blockSize;

      if (blockType === 1) {
        if (blockSize < 15) {
          throw new Error('Invalid BMFont info block');
        }
        const fontSize = dv.getInt16(offset, true);
        const bitField = dv.getUint8(offset + 2);
        const charSet = dv.getUint8(offset + 3);
        const stretchH = dv.getUint16(offset + 4, true);
        const aa = dv.getUint8(offset + 6);
        const padding = [
          dv.getUint8(offset + 7),
          dv.getUint8(offset + 8),
          dv.getUint8(offset + 9),
          dv.getUint8(offset + 10),
        ];
        const spacing = [dv.getUint8(offset + 11), dv.getUint8(offset + 12)];
        const outline = dv.getUint8(offset + 13);
        const nameRes = readNullTerminatedString(dv, offset + 14, blockEnd);

        info = {
          fontSize,
          absFontSize: Math.abs(fontSize) || 16,
          bitField,
          charSet,
          stretchH,
          aa,
          padding,
          spacing,
          outline,
          fontName: nameRes.text,
        };
      } else if (blockType === 2) {
        if (blockSize < 15) {
          throw new Error('Invalid BMFont common block');
        }
        common = {
          lineHeight: dv.getUint16(offset, true),
          base: dv.getUint16(offset + 2, true),
          scaleW: dv.getUint16(offset + 4, true),
          scaleH: dv.getUint16(offset + 6, true),
          pages: dv.getUint16(offset + 8, true),
          bitField: dv.getUint8(offset + 10),
          alphaChnl: dv.getUint8(offset + 11),
          redChnl: dv.getUint8(offset + 12),
          greenChnl: dv.getUint8(offset + 13),
          blueChnl: dv.getUint8(offset + 14),
        };
      } else if (blockType === 3) {
        let p = offset;
        while (p < blockEnd) {
          const pageRes = readNullTerminatedString(dv, p, blockEnd);
          if (pageRes.text.length > 0) {
            pages.push(pageRes.text);
          }
          p = pageRes.nextOffset;
        }
      } else if (blockType === 4) {
        const count = Math.floor(blockSize / 20);
        for (let i = 0; i < count; i += 1) {
          const o = offset + i * 20;
          const id = dv.getUint32(o, true);
          chars.set(id, {
            id,
            x: dv.getUint16(o + 4, true),
            y: dv.getUint16(o + 6, true),
            width: dv.getUint16(o + 8, true),
            height: dv.getUint16(o + 10, true),
            xoffset: dv.getInt16(o + 12, true),
            yoffset: dv.getInt16(o + 14, true),
            xadvance: dv.getInt16(o + 16, true),
            page: dv.getUint8(o + 18),
            chnl: dv.getUint8(o + 19),
          });
        }
      } else if (blockType === 5) {
        const count = Math.floor(blockSize / 10);
        for (let i = 0; i < count; i += 1) {
          const o = offset + i * 10;
          const first = dv.getUint32(o, true);
          const second = dv.getUint32(o + 4, true);
          const amount = dv.getInt16(o + 8, true);
          kernings.set(`${first}:${second}`, amount);
        }
      }

      offset = blockEnd;
    }

    if (!common) {
      throw new Error('Invalid BMFont binary: missing common block');
    }

    return {
      version,
      info: info || { fontSize: -16, absFontSize: 16, fontName: '' },
      common,
      pages,
      chars,
      kernings,
      charCount: chars.size,
      kerningCount: kernings.size,
    };
  }

  /**
   * 为 .fnt 内部页名生成大小写回退候选路径列表（先试原名，再试全小写，自动去重）。
   * @param {string} baseDir
   * @param {string} pageName
   * @returns {string[]}
   */
  function resolvePageCandidates(baseDir, pageName) {
    if (typeof pageName !== 'string' || pageName.length === 0) return [];
    const cleanDir =
      typeof baseDir === 'string' && baseDir.length > 0 ? baseDir.replace(/[\\/]+$/, '') : '.';
    const cleanName = pageName.replace(/^[\\/]+/, '');
    const lowerName = cleanName.toLowerCase();
    const candidates = [`${cleanDir}/${cleanName}`];
    if (lowerName !== cleanName) {
      candidates.push(`${cleanDir}/${lowerName}`);
    }
    return candidates;
  }

  function hash32(a, b, c) {
    let h = 2166136261 >>> 0;
    h = Math.imul(h ^ (a >>> 0), 16777619) >>> 0;
    h = Math.imul(h ^ (b >>> 0), 16777619) >>> 0;
    h = Math.imul(h ^ (c >>> 0), 16777619) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995) >>> 0;
    h ^= h >>> 15;
    return h >>> 0;
  }

  function hashSeedToUint(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) {
      return Math.round(seed) >>> 0;
    }
    if (typeof seed === 'string' && seed.length > 0) {
      let h = 2166136261 >>> 0;
      for (let i = 0; i < seed.length; i += 1) {
        h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
      }
      return h >>> 0;
    }
    return 0x15aac;
  }

  /**
   * 确定性逐字错落（相同 charCode + index + seed + mode 结果恒定，绝不逐帧闪烁）。
   *   - handwritten: dy ∈ [-1.5, +1.5], rotDeg ∈ [-3.2°, +3.2°], scale ∈ [0.96, 1.04]
   *   - subtle:      dy ∈ [-0.5, +0.5], rotDeg ∈ [-0.6°, +0.6°] (或 0), scale = 1
   *   - none:        全归零
   */
  function computeGlyphJitter(charCode, index, seed = 0, mode = 'handwritten') {
    if (mode === 'none' || mode === false) {
      return { dy: 0, rotDeg: 0, rotRad: 0, scale: 1 };
    }
    const seedInt = hashSeedToUint(seed);
    const codeInt = Number.isFinite(charCode) ? charCode >>> 0 : 0;
    const idxInt = Number.isFinite(index) ? index >>> 0 : 0;

    const u1 = (hash32(codeInt, idxInt, seedInt ^ 0x9e3779b9) / 0xffffffff) * 2 - 1;
    const u2 = (hash32(codeInt, idxInt, seedInt ^ 0x85ebca6b) / 0xffffffff) * 2 - 1;
    const u3 = (hash32(codeInt, idxInt, seedInt ^ 0xc2b2ae35) / 0xffffffff) * 2 - 1;

    if (mode === 'subtle') {
      const dy = Math.round(u1 * 50) / 100; // [-0.5, +0.5]
      const rotDeg = Math.round(u2 * 60) / 100; // [-0.6, +0.6]
      return {
        dy,
        rotDeg,
        rotRad: (rotDeg * Math.PI) / 180,
        scale: 1,
      };
    }

    const dy = Math.round(u1 * 150) / 100; // [-1.5, +1.5]
    const rotDeg = Math.round(u2 * 320) / 100; // [-3.2, +3.2]
    const scale = Math.round((1 + u3 * 0.04) * 1000) / 1000; // [0.96, 1.04]
    return {
      dy,
      rotDeg,
      rotRad: (rotDeg * Math.PI) / 180,
      scale,
    };
  }

  /**
   * 解析 optionsmenu.anm2 的 SFX/PlayerOpacity Layer 0 拿到 11 帧 Adjustor1（0–10 档）精确裁切坐标。
   * 解析失败或无 XML 时回退经实测校验的 DEFAULT_ADJUSTOR1_FRAMES。
   */
  function parseAdjustor1FramesFromAnm2(xmlText) {
    if (typeof xmlText !== 'string' || xmlText.length === 0) {
      return DEFAULT_ADJUSTOR1_FRAMES;
    }
    const animMatch =
      /<Animation\b[^>]*Name="SFX"[^>]*>([\s\S]*?)<\/Animation>/i.exec(xmlText) ||
      /<Animation\b[^>]*Name="PlayerOpacity"[^>]*>([\s\S]*?)<\/Animation>/i.exec(xmlText);
    if (!animMatch) return DEFAULT_ADJUSTOR1_FRAMES;

    const layerMatch =
      /<LayerAnimation\b[^>]*LayerId="0"[^>]*>([\s\S]*?)<\/LayerAnimation>/i.exec(animMatch[1]) ||
      /<LayerAnimation\b[^>]*>([\s\S]*?)<\/LayerAnimation>/i.exec(animMatch[1]);
    if (!layerMatch) return DEFAULT_ADJUSTOR1_FRAMES;

    const frames = [];
    const frameRe = /<Frame\b([^>]*?)\/?\s*>/gi;
    let m;
    while ((m = frameRe.exec(layerMatch[1])) !== null) {
      const attrs = {};
      m[1].replace(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g, (_, k, v) => {
        attrs[k] = v;
        return '';
      });
      const xCrop = Number(attrs.XCrop);
      const yCrop = Number(attrs.YCrop);
      const width = Number(attrs.Width);
      const height = Number(attrs.Height);
      if (
        Number.isFinite(xCrop) &&
        Number.isFinite(yCrop) &&
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        width > 0 &&
        height > 0
      ) {
        frames.push(
          Object.freeze({
            level: frames.length,
            xCrop: Math.round(xCrop),
            yCrop: Math.round(yCrop),
            width: Math.round(width),
            height: Math.round(height),
          })
        );
      }
    }

    return frames.length === 11 ? Object.freeze(frames) : DEFAULT_ADJUSTOR1_FRAMES;
  }

  function getAdjustor1FrameForLevel(level, frames = DEFAULT_ADJUSTOR1_FRAMES) {
    const list = Array.isArray(frames) && frames.length === 11 ? frames : DEFAULT_ADJUSTOR1_FRAMES;
    const clamped = Number.isFinite(level) ? Math.min(10, Math.max(0, Math.round(level))) : 0;
    return list[clamped];
  }

  /**
   * 将 [0, 1] 比例映射至 0–10 档整数（Math.round(pct * 10)）。
   */
  function mapRatioToAdjustorLevel(ratio) {
    if (!Number.isFinite(ratio)) return 0;
    const clamped = Math.min(1, Math.max(0, ratio));
    return Math.round(clamped * 10);
  }

  /**
   * 将 [0, 100] 百分比映射至 0–10 档整数（Math.round((pct / 100) * 10)）。
   */
  function mapPercentToAdjustorLevel(percent) {
    if (!Number.isFinite(percent)) return 0;
    return mapRatioToAdjustorLevel(percent / 100);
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
   * 共用绘制原版 11 帧手绘竖杠刻度条 Adjustor1（优先切图 optionsmenu.png，无 raw 时回退手绘风格斜竖杠）。
   */
  function drawAdjustor1Bar(ctx, optionsMenuImg, level, x, y, width, height, options = {}) {
    if (!ctx) return;
    const frames = options.frames || DEFAULT_ADJUSTOR1_FRAMES;
    const frame = getAdjustor1FrameForLevel(level, frames);
    const clampedLevel = frame.level;
    const drawW = Number.isFinite(width) && width > 0 ? width : frame.width;
    const drawH = Number.isFinite(height) && height > 0 ? height : frame.height;

    const canDrawSheet =
      isDrawableImage(optionsMenuImg) &&
      typeof ctx.drawImage === 'function' &&
      (typeof optionsMenuImg.naturalWidth !== 'number' || optionsMenuImg.naturalWidth >= frame.xCrop + frame.width) &&
      (typeof optionsMenuImg.naturalHeight !== 'number' || optionsMenuImg.naturalHeight >= frame.yCrop + frame.height);

    if (canDrawSheet) {
      try {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          optionsMenuImg,
          frame.xCrop,
          frame.yCrop,
          frame.width,
          frame.height,
          Math.round(x),
          Math.round(y),
          Math.round(drawW),
          Math.round(drawH)
        );
        ctx.restore();
        return;
      } catch (_err) {
        /* 破损图静默降级手绘竖杠 */
      }
    }

    // 公开仓库无 raw 兜底：手绘炭笔微倾竖杠（10 格，按 level 填暗墨，其余浅灰褐）
    const activeColor = options.activeColor || INK_COLORS.primary;
    const emptyColor = options.emptyColor || 'rgba(90, 78, 70, 0.28)';
    const step = drawW / 10;
    const barW = Math.max(2, Math.round(step * 0.44));

    ctx.save();
    for (let i = 0; i < 10; i += 1) {
      const jit = computeGlyphJitter(0x7c, i, 77, 'subtle');
      const bx = x + i * step + step * 0.28;
      const topPad = Math.max(1, Math.round(drawH * (0.08 + (i % 3) * 0.04)));
      const barH = Math.max(4, drawH - topPad * 2 + jit.dy);

      ctx.save();
      ctx.translate(Math.round(bx + barW / 2), Math.round(y + drawH / 2 + jit.dy * 0.4));
      ctx.rotate((-4 + ((i % 3) - 1) * 1.4) * (Math.PI / 180));
      ctx.fillStyle = i < clampedLevel ? activeColor : emptyColor;
      ctx.fillRect(-Math.round(barW / 2), -Math.round(barH / 2), barW, Math.round(barH));
      ctx.restore();
    }
    ctx.restore();
  }

  function defaultImageLoader(src) {
    if (typeof Image === 'undefined' || typeof src !== 'string' || src.length === 0) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
        img.onerror = () => resolve(null);
        img.src = src;
      } catch (_err) {
        resolve(null);
      }
    });
  }

  async function defaultFetchBytes(url) {
    if (typeof fetch === 'function') {
      try {
        const res = await fetch(url);
        if (res && res.ok) {
          return await res.arrayBuffer();
        }
      } catch (_err) {
        /* file:// 下 fetch 不可用时继续尝试 XHR */
      }
    }
    if (typeof XMLHttpRequest === 'function') {
      return new Promise((resolve) => {
        try {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', url, true);
          xhr.responseType = 'arraybuffer';
          xhr.onload = () => {
            if ((xhr.status === 200 || xhr.status === 0) && xhr.response && xhr.response.byteLength > 0) {
              resolve(xhr.response);
            } else {
              resolve(null);
            }
          };
          xhr.onerror = () => resolve(null);
          xhr.send();
        } catch (_err) {
          resolve(null);
        }
      });
    }
    return null;
  }

  class IsaacBMFont {
    constructor(options = {}) {
      this._fntUrl = typeof options.fntUrl === 'string' ? options.fntUrl : DEFAULT_FNT_PATH;
      this._fontDirUrl =
        typeof options.fontDirUrl === 'string' && options.fontDirUrl.length > 0 ? options.fontDirUrl : null;
      this._fontDir = typeof options.fontDir === 'string' ? options.fontDir : DEFAULT_FONT_DIR;
      this._activeFontDir = this._fontDirUrl || this._fontDir;
      this._readBytes = typeof options.readBytes === 'function' ? options.readBytes : null;
      this._imageLoader = typeof options.imageLoader === 'function' ? options.imageLoader : defaultImageLoader;
      this._fallbackFamily =
        typeof options.fallbackFamily === 'string' ? options.fallbackFamily : FALLBACK_FONT_FAMILY;

      this._parsed = null;
      this._pageImages = [];
      this._loadedPageUrls = [];
      this._ready = false;
      this._usingBmFont = false;
      this._loadError = null;
      this._scratchCanvas = null;
      this._scratchCtx = null;
    }

    isReady() {
      return this._ready;
    }

    isUsingBmFont() {
      return this._usingBmFont;
    }

    getStatus() {
      return {
        ready: this._ready,
        mode: this._usingBmFont ? 'bmfont' : 'fallback',
        fontName: this._parsed && this._parsed.info ? this._parsed.info.fontName : '',
        charCount: this._parsed ? this._parsed.charCount : 0,
        lineHeight: this._parsed && this._parsed.common ? this._parsed.common.lineHeight : 25,
        base: this._parsed && this._parsed.common ? this._parsed.common.base : 22,
        pageCount: this._pageImages.length,
        fontDir: this._activeFontDir,
        loadedPageUrls: this._loadedPageUrls.slice(),
        atlasDimensions: this._pageImages.map((img) => ({
          width: img ? img.naturalWidth || img.width || 0 : 0,
          height: img ? img.naturalHeight || img.height || 0 : 0,
        })),
        error: this._loadError,
      };
    }

    /**
     * 启动期一次性异步加载二进制 .fnt 与全部图集页（带大小写自动回退）。
     * 若 raw 字体目录缺失或加载失败，静默降级至 IsaacPixelCJK，绝不抛错。
     */
    async load(options = {}) {
      const readBytesFn = typeof options.readBytes === 'function' ? options.readBytes : this._readBytes;
      const fntUrl = typeof options.fntUrl === 'string' ? options.fntUrl : this._fntUrl;
      let fontDir =
        typeof options.fontDirUrl === 'string' && options.fontDirUrl.length > 0
          ? options.fontDirUrl
          : typeof options.fontDir === 'string' && options.fontDir.length > 0
          ? options.fontDir
          : this._fontDirUrl || this._fontDir;

      this._parsed = null;
      this._pageImages = [];
      this._loadedPageUrls = [];
      this._usingBmFont = false;
      this._loadError = null;

      try {
        let bytes = null;
        if (options.bytes) {
          bytes = options.bytes;
        } else if (readBytesFn) {
          const payload = await readBytesFn().catch(() => null);
          if (
            payload &&
            typeof payload === 'object' &&
            !(payload instanceof ArrayBuffer) &&
            !ArrayBuffer.isView(payload)
          ) {
            bytes = payload.bytes || null;
            if (
              !(typeof options.fontDirUrl === 'string' && options.fontDirUrl.length > 0) &&
              typeof payload.fontDirUrl === 'string' &&
              payload.fontDirUrl.length > 0
            ) {
              fontDir = payload.fontDirUrl;
            }
          } else {
            bytes = payload;
          }
        }
        if (!bytes) {
          bytes = await defaultFetchBytes(fntUrl);
        }
        if (!bytes) {
          this._ready = true;
          this._loadError = 'fnt_unavailable';
          return this;
        }

        this._activeFontDir = fontDir;
        const parsed = parseBmFontBinary(bytes);
        if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) {
          this._ready = true;
          this._loadError = 'fnt_empty_pages';
          return this;
        }

        const loadedImages = [];
        const loadedUrls = [];
        for (let i = 0; i < parsed.pages.length; i += 1) {
          const candidates = resolvePageCandidates(fontDir, parsed.pages[i]);
          let img = null;
          let hitUrl = null;
          for (let c = 0; c < candidates.length; c += 1) {
            const attempt = await this._imageLoader(candidates[c]).catch(() => null);
            if (attempt && isDrawableImage(attempt)) {
              img = attempt;
              hitUrl = candidates[c];
              break;
            }
          }
          if (!img) {
            this._ready = true;
            this._loadError = `atlas_missing:${parsed.pages[i]}`;
            return this;
          }
          loadedImages.push(img);
          loadedUrls.push(hitUrl);
        }

        this._parsed = parsed;
        this._pageImages = loadedImages;
        this._loadedPageUrls = loadedUrls;
        this._usingBmFont = true;
        this._ready = true;
        return this;
      } catch (err) {
        this._parsed = null;
        this._pageImages = [];
        this._loadedPageUrls = [];
        this._usingBmFont = false;
        this._ready = true;
        this._loadError = err && err.message ? err.message : 'load_failed';
        return this;
      }
    }

    _getKerning(prevCode, currCode) {
      if (!this._parsed || !this._parsed.kernings || this._parsed.kernings.size === 0) return 0;
      return this._parsed.kernings.get(`${prevCode}:${currCode}`) || 0;
    }

    /**
     * 检查当前已加载的 BMFont 字库是否包含指定字符（单字或码点）；未加载 BMFont 时返回 null 表示使用系统字体兜底。
     */
    hasGlyph(charOrCode) {
      if (!this._usingBmFont || !this._parsed || !this._parsed.chars) return null;
      const code =
        typeof charOrCode === 'number'
          ? charOrCode
          : typeof charOrCode === 'string' && charOrCode.length > 0
          ? charOrCode.codePointAt(0)
          : -1;
      if (!Number.isInteger(code) || code < 0) return false;
      return this._parsed.chars.has(code);
    }

    _ensureScratchCanvas(width, height) {
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return null;
      }
      const needW = Math.max(16, Math.ceil(width));
      const needH = Math.max(16, Math.ceil(height));
      if (!this._scratchCanvas) {
        this._scratchCanvas = document.createElement('canvas');
        this._scratchCanvas.width = needW;
        this._scratchCanvas.height = needH;
        this._scratchCtx = this._scratchCanvas.getContext('2d');
      } else {
        if (this._scratchCanvas.width < needW) {
          this._scratchCanvas.width = Math.max(needW, Math.ceil(this._scratchCanvas.width * 1.4));
        }
        if (this._scratchCanvas.height < needH) {
          this._scratchCanvas.height = Math.max(needH, Math.ceil(this._scratchCanvas.height * 1.4));
        }
      }
      if (!this._scratchCtx) return null;
      return { canvas: this._scratchCanvas, ctx: this._scratchCtx };
    }

    /**
     * 测量单行文本渲染后的逻辑像素包围盒（含末字 xoffset + width 及可选 jitter 旋转/缩放余量）。
     * 返回 { width, height, lineHeight, base, minX, minY, maxX, maxY }。
     */
    measureText(text, options = {}) {
      const str = text === null || text === undefined ? '' : String(text);
      const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
      const letterSpacing = Number.isFinite(options.letterSpacing) ? options.letterSpacing : 0;
      const jitter = options.jitter || 'none';
      const hasJitter = jitter !== 'none' && jitter !== false;
      const seed = options.seed !== undefined ? options.seed : str;

      if (this._usingBmFont && this._parsed) {
        const lineHeight = this._parsed.common.lineHeight * scale;
        const base = this._parsed.common.base * scale;
        const chars = this._parsed.chars;
        const fallbackAdv = (this._parsed.info.absFontSize || 16) * 0.95;
        const fallbackPx = Math.max(8, Math.round(16 * scale));

        let cursorX = 0;
        let minLeft = 0;
        let maxRight = 0;
        let minTop = 0;
        let maxBottom = lineHeight;
        let prevCode = -1;
        const codePoints = Array.from(str);

        for (let i = 0; i < codePoints.length; i += 1) {
          const code = codePoints[i].codePointAt(0);
          if (prevCode >= 0) {
            cursorX += this._getKerning(prevCode, code) * scale;
          }
          const g = chars.get(code);
          const jit = hasJitter ? computeGlyphJitter(code, i, seed, jitter) : null;

          if (g) {
            if (g.width > 0 && g.height > 0 && code !== 32) {
              const gx = cursorX + g.xoffset * scale;
              const gy = g.yoffset * scale;
              const gw = g.width * scale;
              const gh = g.height * scale;

              if (jit) {
                const cosA = Math.abs(Math.cos(jit.rotRad));
                const sinA = Math.abs(Math.sin(jit.rotRad));
                const halfW = ((gw * cosA + gh * sinA) * jit.scale) / 2;
                const halfH = ((gw * sinA + gh * cosA) * jit.scale) / 2;
                const cx = gx + gw / 2;
                const cy = gy + gh / 2 + jit.dy;
                if (cx - halfW < minLeft) minLeft = cx - halfW;
                if (cx + halfW > maxRight) maxRight = cx + halfW;
                if (cy - halfH < minTop) minTop = cy - halfH;
                if (cy + halfH > maxBottom) maxBottom = cy + halfH;
              } else {
                if (gx < minLeft) minLeft = gx;
                if (gx + gw > maxRight) maxRight = gx + gw;
                if (gy < minTop) minTop = gy;
                if (gy + gh > maxBottom) maxBottom = gy + gh;
              }
            }
            cursorX += g.xadvance * scale;
            if (cursorX > maxRight) maxRight = cursorX;
          } else {
            const isAscii = code < 128;
            const adv = isAscii ? fallbackPx * 0.62 : Math.max(fallbackPx, fallbackAdv * scale);
            const gw = isAscii ? fallbackPx * 0.68 : fallbackPx * 1.06;
            const gh = fallbackPx;
            const gy = 2 * scale;
            if (jit) {
              const cosA = Math.abs(Math.cos(jit.rotRad));
              const sinA = Math.abs(Math.sin(jit.rotRad));
              const halfW = ((gw * cosA + gh * sinA) * jit.scale) / 2;
              const halfH = ((gw * sinA + gh * cosA) * jit.scale) / 2;
              const cx = cursorX + gw / 2;
              const cy = gy + gh / 2 + jit.dy;
              if (cx - halfW < minLeft) minLeft = cx - halfW;
              if (cx + halfW > maxRight) maxRight = cx + halfW;
              if (cy - halfH < minTop) minTop = cy - halfH;
              if (cy + halfH > maxBottom) maxBottom = cy + halfH;
            } else {
              if (cursorX + gw > maxRight) maxRight = cursorX + gw;
              if (gy + gh > maxBottom) maxBottom = gy + gh;
            }
            cursorX += adv;
            if (cursorX > maxRight) maxRight = cursorX;
          }
          if (i < codePoints.length - 1) {
            cursorX += letterSpacing;
          }
          prevCode = code;
        }

        const boundLeft = Math.floor(Math.min(0, minLeft));
        const boundTop = Math.floor(Math.min(0, minTop));
        const boundRight = Math.ceil(Math.max(cursorX, maxRight));
        const boundBottom = Math.ceil(Math.max(lineHeight, maxBottom));

        return {
          width: Math.max(0, boundRight - boundLeft),
          height: Math.max(Math.ceil(lineHeight), boundBottom - boundTop),
          lineHeight: Math.ceil(lineHeight),
          base: Math.ceil(base),
          minX: boundLeft,
          minY: boundTop,
          maxX: boundRight,
          maxY: boundBottom,
        };
      }

      // 回退字体测量（IsaacPixelCJK）
      const pxSize = Math.max(8, Math.round(16 * scale));
      const lineHeight = Math.ceil(22 * scale);
      let width = 0;
      const codePoints = Array.from(str);
      for (let i = 0; i < codePoints.length; i += 1) {
        const code = codePoints[i].codePointAt(0);
        width += (code < 128 ? pxSize * 0.65 : pxSize * 1.05) + (i < codePoints.length - 1 ? letterSpacing : 0);
      }
      const jitterPad = jitter === 'handwritten' ? Math.ceil(3 * scale) : hasJitter ? Math.ceil(1.5 * scale) : 0;
      const totalW = Math.ceil(width + jitterPad);
      const totalH = Math.ceil(lineHeight + jitterPad);
      return {
        width: totalW,
        height: totalH,
        lineHeight,
        base: Math.ceil(pxSize * 0.85),
        minX: 0,
        minY: 0,
        maxX: totalW,
        maxY: totalH,
      };
    }

    /**
     * 绘制文本至目标 Canvas 2D 上下文（支持 left/center/right 对齐、炭笔上墨与确定性手写抖动）。
     * 当处于无 raw 回退模式时，自动以 IsaacPixelCJK 绘制同等墨色与微倾风格。
     */
    drawText(ctx, text, x, y, options = {}) {
      if (!ctx) return { width: 0, height: 0 };
      const str = text === null || text === undefined ? '' : String(text);
      if (str.length === 0) return { width: 0, height: 0 };

      const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
      const color = typeof options.color === 'string' && options.color.length > 0 ? options.color : INK_COLORS.primary;
      const jitter = options.jitter || 'handwritten';
      const seed = options.seed !== undefined ? options.seed : str;
      const align = options.align || 'left';
      const letterSpacing = Number.isFinite(options.letterSpacing) ? options.letterSpacing : 0;

      const measured = this.measureText(str, { scale, letterSpacing, jitter, seed });
      let drawX = Number.isFinite(x) ? x : 0;
      const drawY = Number.isFinite(y) ? y : 0;
      if (align === 'center') {
        drawX -= measured.width / 2;
      } else if (align === 'right') {
        drawX -= measured.width;
      }

      // 优先使用 BMFont 二进制图集 + 离屏 source-in 炭笔上墨
      if (this._usingBmFont && this._parsed && this._pageImages.length > 0) {
        const pad = Math.ceil(6 * Math.max(1, scale));
        const originX = pad - Math.min(0, measured.minX || 0);
        const originY = pad - Math.min(0, measured.minY || 0);
        const maxRight = Math.max(measured.maxX || 0, measured.width);
        const maxBottom = Math.max(measured.maxY || 0, measured.height);
        const bufW = Math.max(8, Math.ceil(originX + maxRight + pad));
        const bufH = Math.max(8, Math.ceil(originY + maxBottom + pad));
        const scratch = this._ensureScratchCanvas(bufW, bufH);

        if (scratch && typeof ctx.drawImage === 'function') {
          const { canvas: sCanvas, ctx: sCtx } = scratch;
          sCtx.save();
          sCtx.setTransform(1, 0, 0, 1, 0, 0);
          sCtx.globalCompositeOperation = 'source-over';
          sCtx.globalAlpha = 1;
          sCtx.imageSmoothingEnabled = false;
          sCtx.clearRect(0, 0, bufW, bufH);

          const chars = this._parsed.chars;
          const fallbackPx = Math.max(8, Math.round(16 * scale));
          const codePoints = Array.from(str);
          let cursorX = originX;
          let prevCode = -1;

          for (let i = 0; i < codePoints.length; i += 1) {
            const ch = codePoints[i];
            const code = ch.codePointAt(0);
            if (prevCode >= 0) {
              cursorX += this._getKerning(prevCode, code) * scale;
            }

            const g = chars.get(code);
            const jit = computeGlyphJitter(code, i, seed, jitter);

            if (g) {
              const pageImg = this._pageImages[g.page];
              if (pageImg && g.width > 0 && g.height > 0 && code !== 32) {
                const gw = g.width * scale;
                const gh = g.height * scale;
                const gx = cursorX + g.xoffset * scale;
                const gy = originY + g.yoffset * scale + jit.dy;

                sCtx.save();
                sCtx.imageSmoothingEnabled = false;
                sCtx.translate(gx + gw / 2, gy + gh / 2);
                if (jit.rotRad !== 0) {
                  sCtx.rotate(jit.rotRad);
                }
                if (jit.scale !== 1) {
                  sCtx.scale(jit.scale, jit.scale);
                }
                sCtx.drawImage(pageImg, g.x, g.y, g.width, g.height, -gw / 2, -gh / 2, gw, gh);
                sCtx.restore();
              }
              cursorX += g.xadvance * scale;
            } else {
              // 偶发字库未收录符号：同样先白字画入离屏再一并 source-in 染炭黑，绝不丢字
              sCtx.save();
              sCtx.fillStyle = '#ffffff';
              sCtx.font = `700 ${fallbackPx}px ${this._fallbackFamily}`;
              sCtx.textBaseline = 'top';
              sCtx.textAlign = 'left';
              sCtx.translate(cursorX, originY + 2 * scale + jit.dy);
              if (jit.rotRad !== 0) sCtx.rotate(jit.rotRad);
              sCtx.fillText(ch, 0, 0);
              sCtx.restore();
              cursorX += (code < 128 ? fallbackPx * 0.62 : fallbackPx) * 1.0;
            }

            if (i < codePoints.length - 1) {
              cursorX += letterSpacing;
            }
            prevCode = code;
          }

          // 离屏 source-in 统一染成以撒炭笔墨色（彻底防止白字透明底在浅色草稿纸隐身）
          sCtx.globalCompositeOperation = 'source-in';
          sCtx.fillStyle = color;
          sCtx.fillRect(0, 0, bufW, bufH);
          sCtx.globalCompositeOperation = 'source-over';
          sCtx.restore();

          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            sCanvas,
            0,
            0,
            bufW,
            bufH,
            Math.round(drawX - originX),
            Math.round(drawY - originY),
            bufW,
            bufH
          );
          ctx.restore();
          return measured;
        }
      }

      // 公开仓库零 raw 素材降级路径：IsaacPixelCJK + 同等炭墨色与确定性手写微倾
      this._drawFallbackText(ctx, str, drawX, drawY, {
        scale,
        color,
        jitter,
        seed,
        letterSpacing,
      });
      return measured;
    }

    _drawFallbackText(ctx, str, drawX, drawY, opts) {
      const pxSize = Math.max(8, Math.round(16 * opts.scale));
      const codePoints = Array.from(str);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = opts.color;
      ctx.font = `700 ${pxSize}px ${this._fallbackFamily}`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';

      let cursorX = drawX;
      for (let i = 0; i < codePoints.length; i += 1) {
        const ch = codePoints[i];
        const code = ch.codePointAt(0);
        const jit = computeGlyphJitter(code, i, opts.seed, opts.jitter);
        const adv =
          typeof ctx.measureText === 'function' && ctx.measureText(ch) && Number.isFinite(ctx.measureText(ch).width)
            ? ctx.measureText(ch).width
            : code < 128
            ? pxSize * 0.62
            : pxSize;

        if (ch !== ' ') {
          ctx.save();
          ctx.translate(cursorX + adv / 2, drawY + pxSize / 2 + jit.dy);
          if (jit.rotRad !== 0) ctx.rotate(jit.rotRad);
          if (jit.scale !== 1) ctx.scale(jit.scale, jit.scale);
          ctx.fillText(ch, -adv / 2, -pxSize / 2);
          ctx.restore();
        }
        cursorX += adv + (i < codePoints.length - 1 ? opts.letterSpacing : 0);
      }
      ctx.restore();
    }

    /**
     * 供控制面板 DOM 直接使用的 <canvas> BMFont 文本组件渲染器：
     * 按实际字形外包围盒（含末字 xoffset + width 与 jitter 旋转偏移余量）分配画布尺寸，
     * 四周留足安全 padding，并允许在极窄容器内等比自适应缩放而不裁切边缘。
     */
    renderToCanvasElement(canvasEl, text, options = {}) {
      if (!canvasEl || typeof canvasEl.getContext !== 'function') return { width: 0, height: 0 };
      const str = text === null || text === undefined ? '' : String(text);
      const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
      const jitter = options.jitter || 'handwritten';
      const seed = options.seed !== undefined ? options.seed : str;
      const rawDpr =
        Number.isFinite(options.dpr) && options.dpr > 0
          ? options.dpr
          : typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;
      const dpr = Math.min(3, Math.max(1, rawDpr));
      const defaultPadX = Math.max(4, Math.ceil(4 * scale));
      const defaultPadY = Math.max(2, Math.ceil(2 * scale));
      const padX = Number.isFinite(options.padX) ? Math.max(3, options.padX) : defaultPadX;
      const padY = Number.isFinite(options.padY) ? Math.max(1, options.padY) : defaultPadY;
      const measured = this.measureText(str, {
        scale,
        letterSpacing: options.letterSpacing,
        jitter,
        seed,
      });

      const offsetX = -Math.min(0, measured.minX || 0);
      const offsetY = -Math.min(0, measured.minY || 0);
      const targetW = Math.max(4, Math.ceil(measured.width + padX * 2 + 2));
      const targetH = Math.max(4, Math.ceil(measured.height + padY * 2));
      const physW = Math.max(4, Math.ceil(targetW * dpr));
      const physH = Math.max(4, Math.ceil(targetH * dpr));

      if (canvasEl.width !== physW) canvasEl.width = physW;
      if (canvasEl.height !== physH) canvasEl.height = physH;
      if (canvasEl.style) {
        canvasEl.style.width = `${targetW}px`;
        canvasEl.style.maxWidth = '100%';
        canvasEl.style.height = 'auto';
      }

      const ctx = canvasEl.getContext('2d');
      if (!ctx) return { width: targetW, height: targetH, physicalWidth: physW, physicalHeight: physH, dpr };
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, physW, physH);

      if (str.length > 0) {
        this.drawText(ctx, str, (padX + offsetX) * dpr, (padY + offsetY) * dpr, {
          scale: scale * dpr,
          color: options.color,
          jitter,
          seed,
          letterSpacing: Number.isFinite(options.letterSpacing) ? options.letterSpacing * dpr : undefined,
          align: 'left',
        });
      }

      return { width: targetW, height: targetH, physicalWidth: physW, physicalHeight: physH, dpr };
    }
  }

  return {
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
    DEFAULT_ADJUSTOR1_FRAMES,
    DEFAULT_FNT_PATH,
    DEFAULT_FONT_DIR,
  };
});
