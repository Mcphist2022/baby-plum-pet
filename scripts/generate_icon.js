/**
 * 糖梅宝宝桌宠 · 零外部依赖多尺寸原版像素 .ico 生成器（M6-A）
 *
 * 职责：
 *   - 当 assets/raw/babyplum.png 存在时，读取该 PNG（512×448 RGBA），按 Idle 首帧
 *     { x: 0, y: 128, width: 64, height: 64 } 裁切、去透明边并居中补方，
 *     以严格 Nearest-Neighbor（邻近插值）像素锐利缩放生成 7 层尺寸
 *     （16 / 24 / 32 / 48 / 64 / 128 / 256 px）32bpp PNG 载荷，封装为标准 Windows .ico 输出至 build/icon.ico。
 *   - 当 assets/raw/babyplum.png 不存在时（如 GitHub 干净环境），自动退化为高清像素风格程序绘制糖梅图标
 *     并输出同样 7 层合法 .ico，零报错、零外部依赖。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assetPaths = require('../src/core/asset_paths.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUTPUT_PATH = path.join(REPO_ROOT, 'build', 'icon.ico');
const ICON_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);
const IDLE_FIRST_FRAME_CROP = Object.freeze({ x: 0, y: 128, width: 64, height: 64 });
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ======================== CRC32 与纯 Node PNG 编解码 ========================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgbaBuf) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const stride = width * 4;
  if (!Buffer.isBuffer(rgbaBuf) || rgbaBuf.length < stride * height) {
    throw new Error('RGBA buffer too small for PNG encoding');
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dstOff = y * (stride + 1);
    rawScanlines[dstOff] = 0; // filter type 0 (None)
    rgbaBuf.copy(rawScanlines, dstOff + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(pngBuf) {
  if (!Buffer.isBuffer(pngBuf) || pngBuf.length < 33) {
    throw new Error('Invalid PNG buffer: too short');
  }
  if (!pngBuf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 12 <= pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    const type = pngBuf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuf.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = pngBuf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (length < 13) throw new Error('Invalid IHDR chunk');
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      interlace = chunkData[12];
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error('Invalid PNG: missing IHDR or IDAT');
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, interlace=${interlace}`);
  }

  const bppByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppByColorType[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const rowBytes = width * bpp;
  const expectedLen = height * (rowBytes + 1);
  if (inflated.length < expectedLen) {
    throw new Error(`Inflated PNG data too short: got ${inflated.length}, expected ${expectedLen}`);
  }

  const unfiltered = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y += 1) {
    const srcRowStart = y * (rowBytes + 1);
    const filterType = inflated[srcRowStart];
    const dstRowStart = y * rowBytes;

    for (let x = 0; x < rowBytes; x += 1) {
      const rawByte = inflated[srcRowStart + 1 + x];
      const left = x >= bpp ? unfiltered[dstRowStart + x - bpp] : 0;
      const up = y > 0 ? unfiltered[dstRowStart - rowBytes + x] : 0;
      const upLeft = y > 0 && x >= bpp ? unfiltered[dstRowStart - rowBytes + x - bpp] : 0;

      let val = rawByte;
      if (filterType === 1) {
        val = (rawByte + left) & 0xff;
      } else if (filterType === 2) {
        val = (rawByte + up) & 0xff;
      } else if (filterType === 3) {
        val = (rawByte + ((left + up) >>> 1)) & 0xff;
      } else if (filterType === 4) {
        val = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
      } else if (filterType !== 0) {
        throw new Error(`Unsupported PNG filterType=${filterType}`);
      }
      unfiltered[dstRowStart + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: unfiltered };
  }

  const rgba = Buffer.alloc(width * height * 4);
  const pixelCount = width * height;
  if (colorType === 2) {
    const keyR = trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
    const keyG = trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
    const keyB = trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;
    for (let i = 0; i < pixelCount; i += 1) {
      const r = unfiltered[i * 3];
      const g = unfiltered[i * 3 + 1];
      const b = unfiltered[i * 3 + 2];
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = r === keyR && g === keyG && b === keyB ? 0 : 255;
    }
  } else if (colorType === 3) {
    if (!palette) throw new Error('Indexed PNG missing PLTE chunk');
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = unfiltered[i];
      rgba[i * 4] = idx * 3 + 2 < palette.length ? palette[idx * 3] : 0;
      rgba[i * 4 + 1] = idx * 3 + 2 < palette.length ? palette[idx * 3 + 1] : 0;
      rgba[i * 4 + 2] = idx * 3 + 2 < palette.length ? palette[idx * 3 + 2] : 0;
      rgba[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < pixelCount; i += 1) {
      const gray = unfiltered[i * 2];
      rgba[i * 4] = gray;
      rgba[i * 4 + 1] = gray;
      rgba[i * 4 + 2] = gray;
      rgba[i * 4 + 3] = unfiltered[i * 2 + 1];
    }
  } else if (colorType === 0) {
    const keyGray = trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
    for (let i = 0; i < pixelCount; i += 1) {
      const gray = unfiltered[i];
      rgba[i * 4] = gray;
      rgba[i * 4 + 1] = gray;
      rgba[i * 4 + 2] = gray;
      rgba[i * 4 + 3] = gray === keyGray ? 0 : 255;
    }
  }

  return { width, height, rgba };
}

// ======================== 裁切、去透明边补方与严格 Nearest-Neighbor 缩放 ========================

function cropRgba(srcRgba, srcW, srcH, cropRect) {
  const x0 = Math.max(0, Math.floor(cropRect.x));
  const y0 = Math.max(0, Math.floor(cropRect.y));
  const w = Math.floor(cropRect.width);
  const h = Math.floor(cropRect.height);
  if (w <= 0 || h <= 0 || x0 + w > srcW || y0 + h > srcH) {
    return null;
  }
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const srcOff = ((y0 + y) * srcW + x0) * 4;
    const dstOff = y * w * 4;
    srcRgba.copy(out, dstOff, srcOff, srcOff + w * 4);
  }
  return { width: w, height: h, rgba: out };
}

function trimAndSquareRgba(rgbaBuf, srcW, srcH) {
  let minX = srcW;
  let minY = srcH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < srcH; y += 1) {
    for (let x = 0; x < srcW; x += 1) {
      if (rgbaBuf[(y * srcW + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const side = Math.max(contentW, contentH);
  const offsetX = Math.floor((side - contentW) / 2);
  const offsetY = Math.floor((side - contentH) / 2);

  const square = Buffer.alloc(side * side * 4);
  for (let y = 0; y < contentH; y += 1) {
    const srcStart = ((minY + y) * srcW + minX) * 4;
    const dstStart = ((offsetY + y) * side + offsetX) * 4;
    rgbaBuf.copy(square, dstStart, srcStart, srcStart + contentW * 4);
  }

  return { side, rgba: square };
}

function scaleRgbaNearest(squareRgba, srcSide, targetSize) {
  const out = Buffer.alloc(targetSize * targetSize * 4);
  for (let dy = 0; dy < targetSize; dy += 1) {
    const sy = Math.min(srcSide - 1, Math.floor(((dy + 0.5) * srcSide) / targetSize));
    for (let dx = 0; dx < targetSize; dx += 1) {
      const sx = Math.min(srcSide - 1, Math.floor(((dx + 0.5) * srcSide) / targetSize));
      const srcIdx = (sy * srcSide + sx) * 4;
      const dstIdx = (dy * targetSize + dx) * 4;
      out[dstIdx] = squareRgba[srcIdx];
      out[dstIdx + 1] = squareRgba[srcIdx + 1];
      out[dstIdx + 2] = squareRgba[srcIdx + 2];
      out[dstIdx + 3] = squareRgba[srcIdx + 3];
    }
  }
  return out;
}

// ======================== 无 raw 环境程序绘制高清像素糖梅兜底 ========================

function createProceduralBabyPlumRgba() {
  const size = 32;
  const rgba = Buffer.alloc(size * size * 4);

  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const off = (y * size + x) * 4;
    rgba[off] = r;
    rgba[off + 1] = g;
    rgba[off + 2] = b;
    rgba[off + 3] = a;
  };

  const cx = 15.5;
  const cy = 16.5;

  // 小翅膀（左右两侧淡青白像素）
  const wingCoords = [
    [3, 12], [4, 11], [5, 11], [6, 12], [4, 12], [5, 12], [3, 13], [4, 13], [5, 13],
    [28, 12], [27, 11], [26, 11], [25, 12], [27, 12], [26, 12], [28, 13], [27, 13], [26, 13],
  ];
  for (let i = 0; i < wingCoords.length; i += 1) {
    const [wx, wy] = wingCoords[i];
    setPx(wx, wy, 232, 236, 244, 240);
  }
  const wingOutline = [
    [2, 12], [3, 11], [4, 10], [5, 10], [6, 11], [2, 13], [3, 14], [4, 14], [5, 14],
    [29, 12], [28, 11], [27, 10], [26, 10], [25, 11], [29, 13], [28, 14], [27, 14], [26, 14],
  ];
  for (let i = 0; i < wingOutline.length; i += 1) {
    const [wx, wy] = wingOutline[i];
    setPx(wx, wy, 43, 36, 32, 255);
  }

  // 圆润糖梅身体（主粉梅色 + 顶部柔高光 + 底部梅暗影 + 炭黑像素轮廓）
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - cx) / 10.6;
      const dy = (y - cy) / 9.8;
      const dist = Math.hypot(dx, dy);
      if (dist <= 1.0) {
        if (dist >= 0.86) {
          setPx(x, y, 43, 36, 32, 255); // 深炭黑像素外框
        } else if (dy > 0.36) {
          setPx(x, y, 189, 98, 122, 255); // 底部暗粉阴影
        } else if (dy < -0.35 && dx > -0.45 && dx < 0.35) {
          setPx(x, y, 247, 179, 194, 255); // 顶部像素高光
        } else {
          setPx(x, y, 229, 136, 158, 255); // 糖梅主粉体色
        }
      }
    }
  }

  // 圆圆大眼睛 + 白色像素星光高光
  const fillRect = (x0, y0, w, h, r, g, b) => {
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        setPx(x, y, r, g, b, 255);
      }
    }
  };
  fillRect(10, 14, 4, 4, 34, 25, 24);
  fillRect(18, 14, 4, 4, 34, 25, 24);
  setPx(11, 15, 255, 255, 255);
  setPx(19, 15, 255, 255, 255);

  // 腮红与小嘴
  fillRect(8, 18, 2, 2, 214, 88, 114);
  fillRect(22, 18, 2, 2, 214, 88, 114);
  fillRect(14, 19, 4, 1, 74, 34, 38);
  setPx(15, 20, 74, 34, 38);
  setPx(16, 20, 74, 34, 38);

  return trimAndSquareRgba(rgba, size, size);
}

// ======================== 标准 Windows .ico 封装与校验 ========================

function buildIcoBuffer(layers) {
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error('ICO requires at least one layer');
  }

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // idReserved
  header.writeUInt16LE(1, 2); // idType (1 = ICO)
  header.writeUInt16LE(layers.length, 4); // idCount

  const dirEntries = [];
  const payloads = [];
  let currentOffset = 6 + layers.length * 16;

  for (let i = 0; i < layers.length; i += 1) {
    const { size, pngBuffer } = layers[i];
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size; // bWidth (256 -> 0)
    entry[1] = size >= 256 ? 0 : size; // bHeight (256 -> 0)
    entry[2] = 0; // bColorCount
    entry[3] = 0; // bReserved
    entry.writeUInt16LE(1, 4); // wPlanes
    entry.writeUInt16LE(32, 6); // wBitCount (32bpp RGBA)
    entry.writeUInt32LE(pngBuffer.length, 8); // dwBytesInRes
    entry.writeUInt32LE(currentOffset, 12); // dwImageOffset
    dirEntries.push(entry);
    payloads.push(pngBuffer);
    currentOffset += pngBuffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

function parseIcoHeader(icoBuf) {
  if (!Buffer.isBuffer(icoBuf) || icoBuf.length < 6) {
    throw new Error('Invalid ICO buffer: too short');
  }
  const reserved = icoBuf.readUInt16LE(0);
  const type = icoBuf.readUInt16LE(2);
  const count = icoBuf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count <= 0) {
    throw new Error(`Invalid ICO header: reserved=${reserved}, type=${type}, count=${count}`);
  }
  if (icoBuf.length < 6 + count * 16) {
    throw new Error('Truncated ICO directory entries');
  }

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const rawW = icoBuf[off];
    const rawH = icoBuf[off + 1];
    const width = rawW === 0 ? 256 : rawW;
    const height = rawH === 0 ? 256 : rawH;
    const planes = icoBuf.readUInt16LE(off + 4);
    const bitCount = icoBuf.readUInt16LE(off + 6);
    const bytesInRes = icoBuf.readUInt32LE(off + 8);
    const imageOffset = icoBuf.readUInt32LE(off + 12);
    if (imageOffset + bytesInRes > icoBuf.length) {
      throw new Error(`Truncated ICO payload at entry ${i}`);
    }
    const payload = icoBuf.subarray(imageOffset, imageOffset + bytesInRes);
    const isPng = payload.length >= 24 && payload.subarray(0, 8).equals(PNG_SIGNATURE);
    const pngWidth = isPng ? payload.readUInt32BE(16) : null;
    const pngHeight = isPng ? payload.readUInt32BE(20) : null;
    entries.push({
      width,
      height,
      planes,
      bitCount,
      bytesInRes,
      imageOffset,
      isPng,
      pngWidth,
      pngHeight,
    });
  }

  return { reserved, type, count, entries };
}

function generateIcon(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const outputPath =
    typeof opts.outputPath === 'string' && opts.outputPath.trim().length > 0
      ? path.resolve(opts.outputPath.trim())
      : DEFAULT_OUTPUT_PATH;
  const cropRect = opts.cropRect || IDLE_FIRST_FRAME_CROP;
  const sizes = Array.isArray(opts.sizes) && opts.sizes.length > 0 ? opts.sizes : ICON_SIZES;

  let sourcePath = null;
  if (typeof opts.sourcePngPath === 'string' && opts.sourcePngPath.trim().length > 0) {
    sourcePath = path.resolve(opts.sourcePngPath.trim());
  } else if (opts.sourcePngPath === null) {
    sourcePath = null;
  } else {
    const resolveOpts =
      opts.assetPathOptions && typeof opts.assetPathOptions === 'object'
        ? opts.assetPathOptions
        : {
            userDataDir:
              typeof process.env.BABY_PLUM_DATA_DIR === 'string' && process.env.BABY_PLUM_DATA_DIR.trim().length > 0
                ? path.resolve(process.env.BABY_PLUM_DATA_DIR.trim())
                : null,
            appRootDir: REPO_ROOT,
          };
    sourcePath = assetPaths.resolveRawAssetPath('babyplum.png', resolveOpts);
  }

  let mode = 'fallback';
  let squareSource = null;

  if (sourcePath && fs.existsSync(sourcePath)) {
    try {
      const pngBuf = fs.readFileSync(sourcePath);
      const decoded = decodePng(pngBuf);
      const cropped = cropRgba(decoded.rgba, decoded.width, decoded.height, cropRect);
      if (cropped) {
        const trimmed = trimAndSquareRgba(cropped.rgba, cropped.width, cropped.height);
        if (trimmed) {
          squareSource = trimmed;
          mode = 'raw';
        }
      }
    } catch (_error) {
      /* 原图不可用时安全退化为高清像素程序绘制图标 */
      squareSource = null;
      mode = 'fallback';
    }
  }

  if (!squareSource) {
    squareSource = createProceduralBabyPlumRgba();
    mode = 'fallback';
  }

  const layers = sizes.map((size) => {
    const scaled = scaleRgbaNearest(squareSource.rgba, squareSource.side, size);
    const pngBuffer = encodePngRgba(size, size, scaled);
    return { size, pngBuffer };
  });

  const icoBuffer = buildIcoBuffer(layers);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, icoBuffer);

  return {
    mode,
    sourcePath: mode === 'raw' ? sourcePath : null,
    outputPath,
    sizes: sizes.slice(),
    byteLength: icoBuffer.length,
    layerBytes: layers.map((l) => ({ size: l.size, bytes: l.pngBuffer.length })),
  };
}

if (require.main === module) {
  const result = generateIcon();
  console.log(
    `[build:icon] Generated ${result.outputPath} (${result.byteLength} bytes, mode=${result.mode}, sizes=${result.sizes.join('/')})`
  );
}

module.exports = {
  ICON_SIZES,
  IDLE_FIRST_FRAME_CROP,
  DEFAULT_OUTPUT_PATH,
  decodePng,
  encodePngRgba,
  cropRgba,
  trimAndSquareRgba,
  scaleRgbaNearest,
  createProceduralBabyPlumRgba,
  buildIcoBuffer,
  parseIcoHeader,
  generateIcon,
};
