/**
 * 糖梅宝宝桌宠 · 纯 Node 零依赖 PNG 无损解码与编码器（v1.0.1-B）
 *
 * 单一职责：
 *   - 支持标准 PNG 全颜色类型解码（0 灰度、2 RGB、3 索引调色板+tRNS、4 灰度+Alpha、6 RGBA，
 *     位深 1/2/4/8/16，非隔行与 Adam7 隔行，全部 5 种行滤波器 None/Sub/Up/Average/Paeth），
 *     输出标准 RGBA Uint8Array。
 *   - 支持将 RGBA 像素缓冲无损编码为标准 8-bit RGBA（colorType=6）PNG Buffer。
 */
'use strict';

const zlib = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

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

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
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

function unfilterScanline(filterType, rawRow, prevRow, outRow, bpp) {
  const len = rawRow.length;
  if (filterType === 0) {
    outRow.set(rawRow);
    return;
  }
  if (filterType === 1) {
    for (let i = 0; i < len; i += 1) {
      const left = i >= bpp ? outRow[i - bpp] : 0;
      outRow[i] = (rawRow[i] + left) & 0xff;
    }
    return;
  }
  if (filterType === 2) {
    for (let i = 0; i < len; i += 1) {
      const up = prevRow ? prevRow[i] : 0;
      outRow[i] = (rawRow[i] + up) & 0xff;
    }
    return;
  }
  if (filterType === 3) {
    for (let i = 0; i < len; i += 1) {
      const left = i >= bpp ? outRow[i - bpp] : 0;
      const up = prevRow ? prevRow[i] : 0;
      outRow[i] = (rawRow[i] + ((left + up) >>> 1)) & 0xff;
    }
    return;
  }
  if (filterType === 4) {
    for (let i = 0; i < len; i += 1) {
      const left = i >= bpp ? outRow[i - bpp] : 0;
      const up = prevRow ? prevRow[i] : 0;
      const upLeft = prevRow && i >= bpp ? prevRow[i - bpp] : 0;
      outRow[i] = (rawRow[i] + paethPredictor(left, up, upLeft)) & 0xff;
    }
    return;
  }
  throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
}

function getSamplesPerPixel(colorType) {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 3:
      return 1;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function readSampleAt(row, pixelIndex, bitDepth, samplesPerPixel, sampleOffset) {
  if (bitDepth === 8) {
    return row[pixelIndex * samplesPerPixel + sampleOffset];
  }
  if (bitDepth === 16) {
    const idx = (pixelIndex * samplesPerPixel + sampleOffset) * 2;
    return row[idx]; // 取高 8 位即可精确映射到 8-bit 通道
  }
  const bitPos = (pixelIndex * samplesPerPixel + sampleOffset) * bitDepth;
  const byteIndex = bitPos >>> 3;
  const shift = 8 - bitDepth - (bitPos & 7);
  const mask = (1 << bitDepth) - 1;
  return (row[byteIndex] >>> shift) & mask;
}

function scaleLowBitTo8(val, bitDepth) {
  if (bitDepth === 8 || bitDepth === 16) return val;
  const max = (1 << bitDepth) - 1;
  return Math.round((val * 255) / max);
}

function writeRowToRgba(row, passWidth, colorType, bitDepth, plte, trns, dstRgba, dstWidth, startX, stepX, dstY) {
  const spp = getSamplesPerPixel(colorType);
  for (let px = 0; px < passWidth; px += 1) {
    const dstX = startX + px * stepX;
    const outOff = (dstY * dstWidth + dstX) * 4;

    if (colorType === 6) {
      dstRgba[outOff] = readSampleAt(row, px, bitDepth, 4, 0);
      dstRgba[outOff + 1] = readSampleAt(row, px, bitDepth, 4, 1);
      dstRgba[outOff + 2] = readSampleAt(row, px, bitDepth, 4, 2);
      dstRgba[outOff + 3] = readSampleAt(row, px, bitDepth, 4, 3);
    } else if (colorType === 2) {
      const r = readSampleAt(row, px, bitDepth, 3, 0);
      const g = readSampleAt(row, px, bitDepth, 3, 1);
      const b = readSampleAt(row, px, bitDepth, 3, 2);
      let a = 255;
      if (trns && trns.length >= 6) {
        const tr = bitDepth === 16 ? trns[0] : trns[1];
        const tg = bitDepth === 16 ? trns[2] : trns[3];
        const tb = bitDepth === 16 ? trns[4] : trns[5];
        if (r === tr && g === tg && b === tb) a = 0;
      }
      dstRgba[outOff] = r;
      dstRgba[outOff + 1] = g;
      dstRgba[outOff + 2] = b;
      dstRgba[outOff + 3] = a;
    } else if (colorType === 3) {
      const idx = readSampleAt(row, px, bitDepth, 1, 0);
      if (!plte || idx * 3 + 2 >= plte.length) {
        dstRgba[outOff] = 0;
        dstRgba[outOff + 1] = 0;
        dstRgba[outOff + 2] = 0;
        dstRgba[outOff + 3] = 0;
      } else {
        dstRgba[outOff] = plte[idx * 3];
        dstRgba[outOff + 1] = plte[idx * 3 + 1];
        dstRgba[outOff + 2] = plte[idx * 3 + 2];
        dstRgba[outOff + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    } else if (colorType === 0) {
      const rawG = readSampleAt(row, px, bitDepth, 1, 0);
      const g = scaleLowBitTo8(rawG, bitDepth);
      let a = 255;
      if (trns && trns.length >= 2) {
        const tVal = bitDepth === 16 ? trns[0] : trns.readUInt16BE(0);
        if (rawG === tVal) a = 0;
      }
      dstRgba[outOff] = g;
      dstRgba[outOff + 1] = g;
      dstRgba[outOff + 2] = g;
      dstRgba[outOff + 3] = a;
    } else if (colorType === 4) {
      const g = readSampleAt(row, px, bitDepth, 2, 0);
      const a = readSampleAt(row, px, bitDepth, 2, 1);
      dstRgba[outOff] = g;
      dstRgba[outOff + 1] = g;
      dstRgba[outOff + 2] = g;
      dstRgba[outOff + 3] = a;
    } else {
      throw new Error(`Unsupported color type ${colorType} (spp=${spp})`);
    }
  }
}

const ADAM7_PASSES = Object.freeze([
  { startX: 0, startY: 0, stepX: 8, stepY: 8 },
  { startX: 4, startY: 0, stepX: 8, stepY: 8 },
  { startX: 0, startY: 4, stepX: 4, stepY: 8 },
  { startX: 2, startY: 0, stepX: 4, stepY: 4 },
  { startX: 0, startY: 2, stepX: 2, stepY: 4 },
  { startX: 1, startY: 0, stepX: 2, stepY: 2 },
  { startX: 0, startY: 1, stepX: 1, stepY: 2 },
]);

/**
 * 解码 PNG Buffer 为标准 8-bit RGBA 像素数据。
 * @param {Buffer | Uint8Array} pngInput
 * @returns {{ width: number, height: number, bitDepth: number, colorType: number, rgba: Uint8Array }}
 */
function decodePng(pngInput) {
  const buf = Buffer.isBuffer(pngInput) ? pngInput : Buffer.from(pngInput);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idatChunks = [];

  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const compression = chunkData[10];
      const filter = chunkData[11];
      interlace = chunkData[12];
      if (compression !== 0 || filter !== 0) {
        throw new Error(`Unsupported PNG compression/filter: ${compression}/${filter}`);
      }
      if (interlace !== 0 && interlace !== 1) {
        throw new Error(`Unsupported PNG interlace method: ${interlace}`);
      }
    } else if (type === 'PLTE') {
      plte = chunkData;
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

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const spp = getSamplesPerPixel(colorType);
  const bpp = Math.max(1, Math.ceil((bitDepth * spp) / 8));
  const rgba = new Uint8Array(width * height * 4);

  if (interlace === 0) {
    const rowBytes = Math.ceil((width * bitDepth * spp) / 8);
    let pos = 0;
    let prevRow = null;
    for (let y = 0; y < height; y += 1) {
      if (pos + 1 + rowBytes > inflated.length) {
        throw new Error('Truncated PNG scanline data');
      }
      const filterType = inflated[pos];
      const rawRow = inflated.subarray(pos + 1, pos + 1 + rowBytes);
      const curRow = new Uint8Array(rowBytes);
      unfilterScanline(filterType, rawRow, prevRow, curRow, bpp);
      writeRowToRgba(curRow, width, colorType, bitDepth, plte, trns, rgba, width, 0, 1, y);
      prevRow = curRow;
      pos += 1 + rowBytes;
    }
  } else {
    let pos = 0;
    for (let p = 0; p < ADAM7_PASSES.length; p += 1) {
      const pass = ADAM7_PASSES[p];
      const passW = Math.ceil((width - pass.startX) / pass.stepX);
      const passH = Math.ceil((height - pass.startY) / pass.stepY);
      if (passW <= 0 || passH <= 0) continue;
      const rowBytes = Math.ceil((passW * bitDepth * spp) / 8);
      let prevRow = null;
      for (let py = 0; py < passH; py += 1) {
        if (pos + 1 + rowBytes > inflated.length) {
          throw new Error('Truncated Adam7 PNG scanline data');
        }
        const filterType = inflated[pos];
        const rawRow = inflated.subarray(pos + 1, pos + 1 + rowBytes);
        const curRow = new Uint8Array(rowBytes);
        unfilterScanline(filterType, rawRow, prevRow, curRow, bpp);
        writeRowToRgba(
          curRow,
          passW,
          colorType,
          bitDepth,
          plte,
          trns,
          rgba,
          width,
          pass.startX,
          pass.stepX,
          pass.startY + py * pass.stepY
        );
        prevRow = curRow;
        pos += 1 + rowBytes;
      }
    }
  }

  return { width, height, bitDepth, colorType, rgba };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * 将 RGBA 像素缓冲编码为标准 8-bit RGBA（colorType=6）PNG Buffer。
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array | Buffer} rgba
 * @returns {Buffer}
 */
function encodePngRgba(width, height, rgba) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expectedLen = width * height * 4;
  if (!rgba || rgba.length < expectedLen) {
    throw new Error(`RGBA buffer too small: expected ${expectedLen}, got ${rgba ? rgba.length : 0}`);
  }

  const rowStride = width * 4;
  const raw = Buffer.alloc(height * (1 + rowStride));
  for (let y = 0; y < height; y += 1) {
    const dstOff = y * (1 + rowStride);
    raw[dstOff] = 0; // Filter None（像素艺术清晰无损且 deflate 压缩率高）
    const srcOff = y * rowStride;
    for (let i = 0; i < rowStride; i += 1) {
      raw[dstOff + 1 + i] = rgba[srcOff + i];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 6; // colorType = RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 轻量读取 PNG 文件头尺寸（不解压 IDAT）。
 * @param {Buffer} buf
 * @returns {{ width: number, height: number, bitDepth: number, colorType: number } | null}
 */
function readPngHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 29) return null;
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

module.exports = {
  PNG_SIGNATURE,
  decodePng,
  encodePngRgba,
  readPngHeader,
};
