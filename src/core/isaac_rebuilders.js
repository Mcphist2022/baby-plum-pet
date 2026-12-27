/**
 * 糖梅宝宝桌宠 · 纯代码素材重建器（道具目录 JSON + 1024×736 道具图集 + 糖梅溜溜笛 + 谵妄白化兜底）
 *
 * 单一职责：
 *   1. 解析原版 items.xml、items_metadata.xml、stringtable.sta（严格限定 <category name="Items">），
 *      重建 100% 兼容运行时消费的 items_catalog.json（含中英文名/描述、品质、标签与 32×23 图集坐标）。
 *   2. 纯 Node 读取全部 collectibles_*.png，按 Nearest-Neighbor 无损拼接输出 1024×736 标准 RGBA items_atlas.png。
 *   3. 基于 collectibles_650_plumflute.png 纯代码清理居中生成 plumflute_clean.png。
 *   4. 若任一谵妄皮肤缺失，提供纯代码像素级白化衍生生成逻辑（保持像素锐利与完整透明通道）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { decodePng, encodePngRgba } = require('./png_codec.js');

const ATLAS_GRID_COLS = 32;
const ATLAS_GRID_ROWS = 23;
const ATLAS_TILE_SIZE = 32;
const ATLAS_WIDTH = ATLAS_GRID_COLS * ATLAS_TILE_SIZE; // 1024
const ATLAS_HEIGHT = ATLAS_GRID_ROWS * ATLAS_TILE_SIZE; // 736

// 兼容特色道具协同元数据（与运行期 item_catalog.js / basement.js 保持一致）
const CORE_SPECIAL_IDS = new Set([36, 132, 515, 649, 650]);
const PLANNED_INTERACTIVE_SYNERGY = Object.freeze({
  1: 'rapid',
  2: 'multi',
  3: 'homing',
  36: 'meme',
  104: 'split',
  118: 'beam',
  132: 'status',
  153: 'multi',
  221: 'bounce',
  330: 'rapid',
  418: 'status',
  515: 'meme',
  649: 'orbit',
  650: 'multi',
});

function decodeXmlEntities(str) {
  if (typeof str !== 'string' || str.length === 0) return '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(attrStr) {
  const attrs = {};
  if (typeof attrStr !== 'string' || attrStr.length === 0) return attrs;
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

/**
 * 解析 items.xml 中的全部可收集道具（<passive> / <active> / <familiar>），跳过 <trinket> / <null>。
 * @param {string} xmlText
 * @returns {Array<{ id: number, type: 'passive' | 'active' | 'familiar', nameKey: string, descKey: string, gfx: string }>}
 */
function parseItemsXml(xmlText) {
  if (typeof xmlText !== 'string' || xmlText.length === 0) return [];
  const clean = xmlText.replace(/<!--[\s\S]*?-->/g, '');
  const byId = new Map();
  const tagRe = /<(passive|active|familiar)\b([^>]*?)\/?\s*>/gi;
  let m;
  while ((m = tagRe.exec(clean)) !== null) {
    const type = m[1].toLowerCase();
    const attrs = parseXmlAttributes(m[2]);
    const id = Number(attrs.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const gfx = typeof attrs.gfx === 'string' ? attrs.gfx.trim() : '';
    if (!gfx) continue;
    byId.set(id, {
      id,
      type,
      nameKey: typeof attrs.name === 'string' ? attrs.name.trim() : '',
      descKey: typeof attrs.description === 'string' ? attrs.description.trim() : '',
      gfx,
    });
  }
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

/**
 * 解析 items_metadata.xml 中的品质（quality）与标签（tags）。
 * 严格只读取 <item .../>，不混入 <trinket .../>。
 * @param {string} xmlText
 * @returns {Map<number, { quality: number, tags: string }>}
 */
function parseItemsMetadataXml(xmlText) {
  const map = new Map();
  if (typeof xmlText !== 'string' || xmlText.length === 0) return map;
  const clean = xmlText.replace(/<!--[\s\S]*?-->/g, '');
  const itemRe = /<item\b([^>]*?)\/?\s*>/gi;
  let m;
  while ((m = itemRe.exec(clean)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    const id = Number(attrs.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const rawQ = Number(attrs.quality);
    const quality = Number.isFinite(rawQ) ? Math.min(4, Math.max(0, Math.round(rawQ))) : 1;
    const tags = typeof attrs.tags === 'string' ? attrs.tags.trim() : '';
    map.set(id, { quality, tags });
  }
  return map;
}

/**
 * 解析 stringtable.sta 中 <category name="Items"> 的中英文翻译表。
 * 严格限定在 Items 分类块内，避免 THE_SOUL_NAME 等跨分类键冲突。
 * @param {string} staText
 * @returns {Map<string, { en: string, zh: string }>}
 */
function parseStringTableItems(staText) {
  const map = new Map();
  if (typeof staText !== 'string' || staText.length === 0) return map;

  // 支持从 <languages> 顺序探测英文/简体中文列索引，默认 [0]=English, [3]=Chinese (Simple)
  // 真实 Repentance stringtable.sta 含虚拟首列 <language ... name="Key"/>（不在 <string> 列表中），必须过滤后再计列。
  let enIdx = 0;
  let zhIdx = 3;
  const langHeaderMatch = /<languages\b[^>]*>([\s\S]*?)<\/languages>/i.exec(staText);
  if (langHeaderMatch) {
    const cols = [];
    const colRe = /<language\b([^>]*?)\/?>/gi;
    let cm;
    while ((cm = colRe.exec(langHeaderMatch[1])) !== null) {
      const attrs = parseXmlAttributes(cm[1]);
      const name = typeof attrs.name === 'string' ? attrs.name.trim().toLowerCase() : '';
      if (!name || name === 'key') continue;
      cols.push(name);
    }
    if (cols.length > 0) {
      const foundEn = cols.findIndex((c) => c === 'en' || c === 'english');
      const foundZh = cols.findIndex((c) => c === 'zh' || c.includes('chinese') || c.includes('zh'));
      if (foundEn >= 0) enIdx = foundEn;
      if (foundZh >= 0) zhIdx = foundZh;
    }
  }

  // 定位 <category name="Items"> ... </category>
  const catRe = /<category\b([^>]*)>([\s\S]*?)<\/category>/gi;
  let itemsBlock = null;
  let catMatch;
  while ((catMatch = catRe.exec(staText)) !== null) {
    const attrs = parseXmlAttributes(catMatch[1]);
    if (typeof attrs.name === 'string' && attrs.name.trim().toLowerCase() === 'items') {
      itemsBlock = catMatch[2];
      break;
    }
  }
  if (!itemsBlock) return map;

  const keyRe = /<key\b([^>]*)>([\s\S]*?)<\/key>/gi;
  let keyMatch;
  while ((keyMatch = keyRe.exec(itemsBlock)) !== null) {
    const kAttrs = parseXmlAttributes(keyMatch[1]);
    const keyName = typeof kAttrs.name === 'string' ? kAttrs.name.trim() : '';
    if (!keyName) continue;

    const strings = [];
    const strRe = /<string\b[^>]*>([\s\S]*?)<\/string>/gi;
    let sm;
    while ((sm = strRe.exec(keyMatch[2])) !== null) {
      strings.push(decodeXmlEntities(sm[1]).trim());
    }

    // 兼容部分 stringtable 使用 <en>/<zh> 命名标签的格式
    let en = '';
    let zh = '';
    if (strings.length > 0) {
      en = strings[enIdx] || strings[0] || '';
      zh = strings[zhIdx] || en;
    } else {
      const enTag = /<en\b[^>]*>([\s\S]*?)<\/en>/i.exec(keyMatch[2]);
      const zhTag = /<zh\b[^>]*>([\s\S]*?)<\/zh>/i.exec(keyMatch[2]);
      en = enTag ? decodeXmlEntities(enTag[1]).trim() : '';
      zh = zhTag ? decodeXmlEntities(zhTag[1]).trim() : en;
    }

    map.set(keyName, { en, zh });
  }

  return map;
}

function resolveLocalizedToken(token, stringTableMap, fallback = '') {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return { en: fallback, zh: fallback };
  }
  const trimmed = token.trim();
  if (trimmed.startsWith('#')) {
    const key = trimmed.slice(1);
    const hit = stringTableMap.get(key);
    if (hit) {
      return {
        en: hit.en || fallback,
        zh: hit.zh || hit.en || fallback,
      };
    }
    return { en: fallback || key, zh: fallback || key };
  }
  return { en: trimmed, zh: trimmed };
}

/**
 * 根据解包出的 items.xml / items_metadata.xml / stringtable.sta 重建标准 schema v2 道具目录。
 * @param {{ itemsXml: string, metadataXml?: string, stringtableSta?: string }} sources
 */
function buildItemsCatalog({ itemsXml, metadataXml = '', stringtableSta = '' }) {
  const parsedItems = parseItemsXml(itemsXml);
  if (parsedItems.length === 0) {
    throw new Error('Failed to parse collectibles from items.xml');
  }

  const metaMap = parseItemsMetadataXml(metadataXml);
  const strMap = parseStringTableItems(stringtableSta);

  const totalItems = parsedItems.length;
  const gridRows = Math.max(ATLAS_GRID_ROWS, Math.ceil(totalItems / ATLAS_GRID_COLS));
  const atlasHeight = gridRows * ATLAS_TILE_SIZE;

  const byQuality = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
  const byType = { active: 0, familiar: 0, passive: 0 };

  const items = parsedItems.map((raw, rank) => {
    const meta = metaMap.get(raw.id) || { quality: 1, tags: '' };
    const nameLoc = resolveLocalizedToken(raw.nameKey, strMap, `Item #${raw.id}`);
    const descLoc = resolveLocalizedToken(raw.descKey, strMap, '');

    const atlasCol = rank % ATLAS_GRID_COLS;
    const atlasRow = Math.floor(rank / ATLAS_GRID_COLS);
    const atlasX = atlasCol * ATLAS_TILE_SIZE;
    const atlasY = atlasRow * ATLAS_TILE_SIZE;

    const synergyTag = PLANNED_INTERACTIVE_SYNERGY[raw.id] || null;
    const interactiveTier = synergyTag ? 'planned_interactive' : 'collectible_only';
    const coreSpecial = CORE_SPECIAL_IDS.has(raw.id);

    byQuality[meta.quality] = (byQuality[meta.quality] || 0) + 1;
    byType[raw.type] = (byType[raw.type] || 0) + 1;

    return {
      id: raw.id,
      type: raw.type,
      quality: meta.quality,
      name_en: nameLoc.en,
      name_zh: nameLoc.zh,
      description_en: descLoc.en,
      description_zh: descLoc.zh,
      gfx: raw.gfx,
      local_path: null,
      width: ATLAS_TILE_SIZE,
      height: ATLAS_TILE_SIZE,
      atlas_col: atlasCol,
      atlas_row: atlasRow,
      atlas_x: atlasX,
      atlas_y: atlasY,
      interactive_tier: interactiveTier,
      synergy_tag: synergyTag,
      core_special: coreSpecial,
      name_key: raw.nameKey,
      description_key: raw.descKey,
      tags: meta.tags,
    };
  });

  return {
    schema_version: 2,
    catalog: 'babyplum.items',
    generated_at: new Date().toISOString().slice(0, 10),
    generated_by: 'isaac_importer',
    atlas: {
      local_path: 'assets/raw/items/items_atlas.png',
      width: ATLAS_WIDTH,
      height: atlasHeight,
      grid_cols: ATLAS_GRID_COLS,
      grid_rows: gridRows,
      tile_width: ATLAS_TILE_SIZE,
      tile_height: ATLAS_TILE_SIZE,
      capacity_tiles: ATLAS_GRID_COLS * gridRows,
      used_tiles: totalItems,
      unused_tiles: ATLAS_GRID_COLS * gridRows - totalItems,
      mode: 'RGBA',
      bit_depth: 8,
      color_type: 6,
    },
    counts: {
      total_items: totalItems,
      by_quality: byQuality,
      by_type: byType,
    },
    items,
  };
}

/**
 * 构建目录内所有 collectibles_*.png 的大小写不敏感索引（支持多个候选目录，排前优先）。
 * @param {string[]} collectibleDirs
 * @param {typeof fs} [fsApi]
 * @returns {Map<string, string>}
 */
function indexCollectibleIconFiles(collectibleDirs, fsApi = fs) {
  const index = new Map();
  if (!Array.isArray(collectibleDirs)) return index;
  for (let d = 0; d < collectibleDirs.length; d += 1) {
    const dir = collectibleDirs[d];
    if (!dir) continue;
    let entries;
    try {
      if (!fsApi.existsSync(dir)) continue;
      entries = fsApi.readdirSync(dir, { withFileTypes: true });
    } catch (_err) {
      continue;
    }
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (!e || !e.isFile()) continue;
      const key = e.name.toLowerCase();
      if (!index.has(key)) {
        index.set(key, path.join(dir, e.name));
      }
    }
  }
  return index;
}

/**
 * 纯 Node 无损 Nearest-Neighbor 拼接道具图集（默认 1024×736，32×23 网格，每格 32×32 RGBA）。
 * @param {{
 *   catalog: { atlas?: { width?: number, height?: number, tile_width?: number, tile_height?: number }, items: Array<{ id: number, gfx: string, atlas_x: number, atlas_y: number }> },
 *   resolveIconBuffer: (item: { id: number, gfx: string }) => Buffer | null
 * }} options
 * @returns {{ pngBuffer: Buffer, width: number, height: number, stitchedCount: number, missingIcons: Array<{ id: number, gfx: string }> }}
 */
function stitchItemsAtlasPng({ catalog, resolveIconBuffer }) {
  if (!catalog || !Array.isArray(catalog.items) || catalog.items.length === 0) {
    throw new Error('stitchItemsAtlasPng requires a non-empty catalog');
  }
  if (typeof resolveIconBuffer !== 'function') {
    throw new TypeError('stitchItemsAtlasPng requires resolveIconBuffer(item)');
  }

  const width = (catalog.atlas && catalog.atlas.width) || ATLAS_WIDTH;
  const height = (catalog.atlas && catalog.atlas.height) || ATLAS_HEIGHT;
  const tileW = (catalog.atlas && catalog.atlas.tile_width) || ATLAS_TILE_SIZE;
  const tileH = (catalog.atlas && catalog.atlas.tile_height) || ATLAS_TILE_SIZE;

  // 全部初始化为透明 RGBA (0,0,0,0)
  const canvasRgba = new Uint8Array(width * height * 4);
  const missingIcons = [];
  let stitchedCount = 0;

  for (let i = 0; i < catalog.items.length; i += 1) {
    const item = catalog.items[i];
    const buf = resolveIconBuffer(item);
    if (!buf) {
      missingIcons.push({ id: item.id, gfx: item.gfx });
      continue;
    }

    const decoded = decodePng(buf);
    const dstX0 = item.atlas_x;
    const dstY0 = item.atlas_y;

    if (decoded.width === tileW && decoded.height === tileH) {
      // 32×32 原像素逐行精确拷贝（零失真）
      for (let y = 0; y < tileH; y += 1) {
        const srcStart = y * tileW * 4;
        const dstStart = ((dstY0 + y) * width + dstX0) * 4;
        canvasRgba.set(decoded.rgba.subarray(srcStart, srcStart + tileW * 4), dstStart);
      }
    } else {
      // 非 32×32 异常图标采用 Nearest-Neighbor 居中贴合
      const copyW = Math.min(tileW, decoded.width);
      const copyH = Math.min(tileH, decoded.height);
      const offX = Math.floor((tileW - copyW) / 2);
      const offY = Math.floor((tileH - copyH) / 2);
      for (let y = 0; y < copyH; y += 1) {
        const sy = Math.min(decoded.height - 1, Math.floor((y * decoded.height) / copyH));
        for (let x = 0; x < copyW; x += 1) {
          const sx = Math.min(decoded.width - 1, Math.floor((x * decoded.width) / copyW));
          const srcIdx = (sy * decoded.width + sx) * 4;
          const dstIdx = ((dstY0 + offY + y) * width + (dstX0 + offX + x)) * 4;
          canvasRgba[dstIdx] = decoded.rgba[srcIdx];
          canvasRgba[dstIdx + 1] = decoded.rgba[srcIdx + 1];
          canvasRgba[dstIdx + 2] = decoded.rgba[srcIdx + 2];
          canvasRgba[dstIdx + 3] = decoded.rgba[srcIdx + 3];
        }
      }
    }
    stitchedCount += 1;
  }

  return {
    pngBuffer: encodePngRgba(width, height, canvasRgba),
    width,
    height,
    stitchedCount,
    missingIcons,
  };
}

/**
 * 基于原版 collectibles_650_plumflute.png 纯代码清理极低透明噪点并居中输出 32×32 锐利 RGBA PNG。
 * @param {Buffer} sourcePngBuffer
 * @returns {Buffer}
 */
function buildPlumFluteCleanPng(sourcePngBuffer) {
  const decoded = decodePng(sourcePngBuffer);
  const { width, height, rgba } = decoded;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a >= 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return encodePngRgba(width, height, rgba);
  }

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const outSize = Math.max(32, contentW, contentH);
  const outRgba = new Uint8Array(outSize * outSize * 4);
  const offsetX = Math.floor((outSize - contentW) / 2);
  const offsetY = Math.floor((outSize - contentH) / 2);

  for (let y = 0; y < contentH; y += 1) {
    for (let x = 0; x < contentW; x += 1) {
      const srcIdx = ((minY + y) * width + (minX + x)) * 4;
      const a = rgba[srcIdx + 3];
      if (a < 16) continue;
      const dstIdx = ((offsetY + y) * outSize + (offsetX + x)) * 4;
      outRgba[dstIdx] = rgba[srcIdx];
      outRgba[dstIdx + 1] = rgba[srcIdx + 1];
      outRgba[dstIdx + 2] = rgba[srcIdx + 2];
      outRgba[dstIdx + 3] = a;
    }
  }

  return encodePngRgba(outSize, outSize, outRgba);
}

/**
 * 纯代码像素级谵妄白化衍生生成器（仅在官方解包缺少谵妄皮肤时启用）：
 *   - 严格保持像素尺寸、边缘锐度与透明通道；
 *   - 保留深色像素描边与黑眼细节，主体转为谵妄苍白乳白色调。
 * @param {Buffer} sourcePngBuffer
 * @returns {Buffer}
 */
function deriveDeliriumWhitenedPng(sourcePngBuffer) {
  const decoded = decodePng(sourcePngBuffer);
  const { width, height, rgba } = decoded;
  const out = new Uint8Array(rgba.length);

  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }

    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    if (lum < 48) {
      // 保留锐利深色轮廓与像素黑边
      out[i] = Math.min(255, Math.round(r * 0.7 + 16));
      out[i + 1] = Math.min(255, Math.round(g * 0.7 + 14));
      out[i + 2] = Math.min(255, Math.round(b * 0.7 + 18));
    } else {
      // 主体白化为谵妄苍白乳白色，按明暗保层次
      const t = Math.min(1, Math.max(0, (lum - 48) / 207));
      out[i] = Math.min(255, Math.round(206 + t * 44));
      out[i + 1] = Math.min(255, Math.round(202 + t * 44));
      out[i + 2] = Math.min(255, Math.round(196 + t * 40));
    }
    out[i + 3] = a;
  }

  return encodePngRgba(width, height, out);
}

module.exports = {
  ATLAS_GRID_COLS,
  ATLAS_GRID_ROWS,
  ATLAS_TILE_SIZE,
  ATLAS_WIDTH,
  ATLAS_HEIGHT,
  decodeXmlEntities,
  parseItemsXml,
  parseItemsMetadataXml,
  parseStringTableItems,
  buildItemsCatalog,
  indexCollectibleIconFiles,
  stitchItemsAtlasPng,
  buildPlumFluteCleanPng,
  deriveDeliriumWhitenedPng,
};
