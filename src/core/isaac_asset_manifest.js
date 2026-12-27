/**
 * 糖梅宝宝桌宠 · 《以撒的结合：忏悔》正版解包素材精确映射清单（v1.0.1-B.4）
 *
 * 单一职责：
 *   - 维护运行期全部活跃素材（含宠物/弹幕/金币/字体/道具、面板/地下室 UI、21 音效）的
 *     官方解包相对路径、多级候选路径（优先 Repentance+ resources-dlc3 / resources.zh / resources，
 *     纯 Repentance 次候选命中 resources-dlc3.zh 字体与 SlotSpawn 原生音效）与重建目标。
 *   - 纯代码静态清单，不读写任何外部二进制资产，供 isaac_importer.js 与单测复用。
 *   - 21 音效与 47 直拷映射已按真值库全量 SHA-256/PCM 反查校准；跨版本差异项保持“首候选忏悔+ 真值、
 *     次候选纯忏悔原生路径”，导入器绝不回退读取仓库或外置 assets/raw。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 直接拷贝的非音效活跃素材（.anm2 / PNG / BMFont）
 * targetRel: 相对于 userData/assets/raw 的目标路径
 * sources: 相对于游戏根目录的官方解包候选路径（按 Repentance 优先顺序）
 */
const DIRECT_ASSET_MAPPINGS = Object.freeze([
  // 1. 宠物、弹幕、金币与选项条 .anm2（12）
  {
    targetRel: '908.000_baby plum.anm2',
    category: 'pet',
    sources: ['resources-dlc3/gfx/908.000_baby plum.anm2', 'resources/gfx/908.000_baby plum.anm2'],
  },
  {
    targetRel: 'skins/fruity_plum/003.225_fruity plum.anm2',
    category: 'pet',
    sources: ['resources-dlc3/gfx/003.225_fruity plum.anm2', 'resources/gfx/003.225_fruity plum.anm2'],
  },
  {
    targetRel: 'tears/009.000_projectile.anm2',
    category: 'tears',
    sources: ['resources/gfx/009.000_projectile.anm2'],
  },
  {
    targetRel: 'tears/1000.014_ripple poof blood.anm2',
    category: 'tears',
    sources: ['resources/gfx/1000.014_ripple poof blood.anm2'],
  },
  {
    targetRel: 'tears/1000.022_creep (red).anm2',
    category: 'tears',
    sources: ['resources/gfx/1000.022_creep (red).anm2'],
  },
  {
    targetRel: 'tears/variants/009.006_hush projectile.anm2',
    category: 'tears',
    sources: ['resources/gfx/009.006_hush projectile.anm2'],
  },
  {
    targetRel: 'tears/variants/1000.102_bullet poof_hush.anm2',
    category: 'tears',
    sources: ['resources/gfx/1000.102_bullet poof_hush.anm2'],
  },
  {
    targetRel: 'tears/variants/1000.025_creep (white).anm2',
    category: 'tears',
    sources: ['resources/gfx/1000.025_creep (white).anm2'],
  },
  {
    targetRel: 'coins/005.021_penny.anm2',
    category: 'coins',
    sources: ['resources/gfx/005.021_penny.anm2'],
  },
  {
    targetRel: 'coins/005.022_nickel.anm2',
    category: 'coins',
    sources: ['resources/gfx/005.022_nickel.anm2'],
  },
  {
    targetRel: 'coins/005.023_dime.anm2',
    category: 'coins',
    sources: ['resources/gfx/005.023_dime.anm2'],
  },
  {
    targetRel: 'ui_theme/main_menu/optionsmenu.anm2',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/optionsmenu.anm2'],
  },

  // 2. 宠物主体、弹幕与金币贴图（11；另 2 张谵妄皮肤在 DELIRIUM_SKIN_MAPPINGS 中带白化兜底）
  {
    targetRel: 'babyplum.png',
    category: 'pet',
    sources: ['resources-dlc3/gfx/bosses/repentance/babyplum.png', 'resources/gfx/bosses/repentance/babyplum.png'],
  },
  {
    targetRel: 'skins/fruity_plum/familiar_fruityplum.png',
    category: 'pet',
    sources: ['resources-dlc3/gfx/familiar/familiar_fruityplum.png', 'resources/gfx/familiar/familiar_fruityplum.png'],
  },
  {
    targetRel: 'tears/BulletAtlas.png',
    category: 'tears',
    sources: ['resources/gfx/bulletatlas.png'],
  },
  {
    targetRel: 'tears/Effect_RipplePoofBlood.png',
    category: 'tears',
    sources: ['resources/gfx/effects/effect_ripplepoofblood.png'],
  },
  {
    targetRel: 'tears/Effect_016_BloodPool.png',
    category: 'tears',
    sources: ['resources/gfx/effects/effect_016_bloodpool.png'],
  },
  {
    targetRel: 'tears/variants/hushbullets.png',
    category: 'tears',
    sources: ['resources/gfx/hushbullets.png'],
  },
  {
    targetRel: 'tears/variants/Effect_003_BloodTear_Hush.png',
    category: 'tears',
    sources: ['resources/gfx/effects/effect_003_bloodtear_hush.png'],
  },
  {
    targetRel: 'tears/shadow.png',
    category: 'tears',
    sources: ['resources/gfx/shadow.png'],
  },
  {
    targetRel: 'coins/pickup_002_coin.png',
    category: 'coins',
    sources: ['resources/gfx/items/pick ups/pickup_002_coin.png'],
  },
  {
    targetRel: 'coins/pickup_002_coinblack.png',
    category: 'coins',
    sources: ['resources/gfx/items/pick ups/pickup_002_coinblack.png'],
  },
  {
    targetRel: 'coins/pickup_002_coinsilver.png',
    category: 'coins',
    sources: ['resources/gfx/items/pick ups/pickup_002_coinsilver.png'],
  },

  // 3. 官中 BMFont 字体（3；首候选保留 Repentance+ 真值路径，次候选命中纯 Repentance 原生 resources-dlc3.zh）
  {
    targetRel: 'fonts/teammeatfontextended16bold.fnt',
    category: 'font',
    sources: [
      'resources.zh/font/teammeatfontextended16bold.fnt',
      'resources-dlc3.zh/font/teammeatfontextended16bold.fnt',
      'resources-dlc3/font/teammeatfontextended16bold.fnt',
      'resources/font/teammeatfontextended16bold.fnt',
    ],
  },
  {
    targetRel: 'fonts/teammeatfontextended16bold_0.png',
    category: 'font',
    sources: [
      'resources.zh/font/teammeatfontextended16bold_0.png',
      'resources-dlc3.zh/font/teammeatfontextended16bold_0.png',
      'resources-dlc3/font/teammeatfontextended16bold_0.png',
      'resources/font/teammeatfontextended16bold_0.png',
    ],
  },
  {
    targetRel: 'fonts/teammeatfontextended16bold_1.png',
    category: 'font',
    sources: [
      'resources.zh/font/teammeatfontextended16bold_1.png',
      'resources-dlc3.zh/font/teammeatfontextended16bold_1.png',
      'resources-dlc3/font/teammeatfontextended16bold_1.png',
      'resources/font/teammeatfontextended16bold_1.png',
    ],
  },

  // 4. 控制面板与地下室 UI 贴图（21）
  {
    targetRel: 'ui_theme/hearts/ui_hearts.png',
    category: 'ui',
    sources: ['resources-dlc3/gfx/ui/ui_hearts.png', 'resources/gfx/ui/ui_hearts.png'],
  },
  {
    targetRel: 'ui_theme/paper/hudpickups.png',
    category: 'ui',
    sources: ['resources-dlc3/gfx/ui/hudpickups.png', 'resources/gfx/ui/hudpickups.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/emptyscreen.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/emptyscreen.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/menuoverlay.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/menuoverlay.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/menushadow.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/menushadow.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/optionsmenu.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/optionsmenu.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/challengemenucustom.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/challengemenucustom.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/prompt_rebirthdata.png',
    category: 'ui',
    sources: ['resources-dlc3/gfx/ui/main menu/prompt_rebirthdata.png', 'resources/gfx/ui/main menu/prompt_rebirthdata.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/charactermenubg.png',
    category: 'ui',
    sources: ['resources-dlc3/gfx/ui/main menu/charactermenubg.png', 'resources/gfx/ui/main menu/charactermenubg.png'],
  },
  {
    targetRel: 'ui_theme/main_menu/seedwidget.png',
    category: 'ui',
    sources: ['resources/gfx/ui/main menu/seedwidget.png'],
  },
  {
    targetRel: 'rooms/doors/door_00_shopdoor.png',
    category: 'basement',
    sources: ['resources/gfx/grid/door_00_shopdoor.png'],
  },
  {
    targetRel: 'rooms/doors/door_02_treasureroomdoor.png',
    category: 'basement',
    sources: ['resources/gfx/grid/door_02_treasureroomdoor.png'],
  },
  {
    targetRel: 'rooms/doors/door_00_diceroomdoor.png',
    category: 'basement',
    sources: ['resources/gfx/grid/door_00_diceroomdoor.png'],
  },
  {
    targetRel: 'rooms/doors/door_16_doublelock.png',
    category: 'basement',
    sources: ['resources/gfx/grid/door_16_doublelock.png'],
  },
  {
    targetRel: 'rooms/doors/grid_locks.png',
    category: 'basement',
    sources: ['resources/gfx/grid/grid_locks.png'],
  },
  {
    targetRel: 'shop/restock_machine/slot_010_restockmachine.png',
    category: 'basement',
    sources: ['resources/gfx/items/slots/slot_010_restockmachine.png'],
  },
  {
    targetRel: 'shop/shopkeeper/effect_000_shopkeepers.png',
    category: 'basement',
    sources: ['resources/gfx/effects/effect_000_shopkeepers.png'],
  },
  {
    targetRel: 'items/pedestal/levelitem_001_itemaltar.png',
    category: 'basement',
    sources: ['resources-dlc3/gfx/items/levelitem_001_itemaltar.png', 'resources/gfx/items/levelitem_001_itemaltar.png'],
  },
  {
    targetRel: 'items/pedestal/questionmark.png',
    category: 'basement',
    sources: ['resources/gfx/items/collectibles/questionmark.png'],
  },
  {
    targetRel: 'rooms/dice_room/diceroomprops.png',
    category: 'basement',
    sources: ['resources/gfx/effects/diceroomprops.png'],
  },
  {
    targetRel: 'rooms/minimap/minimap_icons.png',
    category: 'basement',
    sources: ['resources-dlc3/gfx/ui/minimap_icons.png', 'resources/gfx/ui/minimap_icons.png'],
  },
]);

/**
 * 2 套谵妄皮肤：官方解包中均存在直出贴图；若极端版本缺失，自动基于基础皮肤执行纯代码像素级白化衍生生成。
 */
const DELIRIUM_SKIN_MAPPINGS = Object.freeze([
  {
    targetRel: 'skins/delirium/babyplum.png',
    sources: ['resources/gfx/bosses/afterbirthplus/deliriumforms/repentance/babyplum.png'],
    fallbackBaseRel: 'babyplum.png',
  },
  {
    targetRel: 'skins/delirium/familiar_fruityplum.png',
    sources: ['resources/gfx/familiar/delirium/familiar/familiar_fruityplum.png'],
    fallbackBaseRel: 'skins/fruity_plum/familiar_fruityplum.png',
  },
]);

/**
 * 21 个运行时活跃音效映射（18 个硬币/UI/地下室音效 + 3 个核心糖梅动作音效）
 * 注：全部 21 项已按本地 assets/raw 真值库 SHA-256/PCM 数据块反查校准：
 *   - flute：真值 SHA-256 精确匹配 resources/sfx/flute1.wav（与 sounds.xml sound 479 一致）
 *   - bounce：真值 SHA-256 精确匹配 resources/sfx/boss 2 bubbles.wav
 *   - slam：真值 PCM 数据块精确匹配 resources/sfx/meat jumps 1.wav（官方解包器额外尾随 2 字节由导入器裁剪）
 *   - penny_pickup：真值 SHA-256 精确匹配 resources/sfx/v2/pickup_penny_02.wav
 */
const SFX_ASSET_MAPPINGS = Object.freeze([
  // 3 个糖梅核心动作音效
  {
    slot: 'flute',
    targetRel: 'sfx/flute.wav',
    sources: ['resources/sfx/flute1.wav'],
    expectedSizeBytes: 56954,
  },
  {
    slot: 'bounce',
    targetRel: 'sfx/bounce.wav',
    sources: ['resources/sfx/boss 2 bubbles.wav'],
    expectedSizeBytes: 28584,
  },
  {
    slot: 'slam',
    targetRel: 'sfx/slam.wav',
    sources: ['resources/sfx/meat jumps 1.wav'],
    expectedSizeBytes: 12370,
  },

  // 2 个硬币音效
  {
    slot: 'penny_drop',
    targetRel: 'shop/sfx/penny_drop.wav',
    sources: ['resources/sfx/feedback/penny drop 1.wav'],
  },
  {
    slot: 'penny_pickup',
    targetRel: 'shop/sfx/penny_pickup.wav',
    sources: ['resources/sfx/v2/pickup_penny_02.wav'],
    expectedSizeBytes: 59666,
  },

  // 9 个面板 UI 音效
  {
    slot: 'paper_in',
    targetRel: 'ui_theme/main_menu/sfx/paper_in.wav',
    sources: ['resources/sfx/v2/paper_in.wav'],
  },
  {
    slot: 'paper_out',
    targetRel: 'ui_theme/main_menu/sfx/paper_out.wav',
    sources: ['resources/sfx/v2/paper_out.wav'],
  },
  {
    slot: 'menu_note_appear',
    targetRel: 'ui_theme/main_menu/sfx/menu_note_appear.wav',
    sources: ['resources/sfx/v2/menu_noteappear.wav'],
  },
  {
    slot: 'menu_note_hide',
    targetRel: 'ui_theme/main_menu/sfx/menu_note_hide.wav',
    sources: ['resources/sfx/v2/menu_notehide.wav'],
  },
  {
    slot: 'book_page_turn',
    targetRel: 'ui_theme/main_menu/sfx/book_page_turn.wav',
    sources: ['resources/sfx/feedback/book page turn.wav'],
  },
  {
    slot: 'menu_scroll',
    targetRel: 'ui_theme/main_menu/sfx/menu_scroll.wav',
    sources: ['resources/sfx/v2/menu_scroll.wav'],
  },
  {
    slot: 'character_select_left',
    targetRel: 'ui_theme/main_menu/sfx/character_select_left.wav',
    sources: ['resources/sfx/feedback/character select left.wav'],
  },
  {
    slot: 'character_select_right',
    targetRel: 'ui_theme/main_menu/sfx/character_select_right.wav',
    sources: ['resources/sfx/feedback/character select right.wav'],
  },
  {
    slot: 'beep',
    targetRel: 'ui_theme/main_menu/sfx/beep.wav',
    sources: ['resources/sfx/feedback/beep.wav'],
  },

  // 7 个地下室房间音效
  {
    slot: 'unlock',
    targetRel: 'rooms/sfx/unlock.wav',
    sources: ['resources/sfx/feedback/unlock.wav'],
  },
  {
    slot: 'cash_register',
    targetRel: 'shop/sfx/cash_register.wav',
    sources: ['resources/sfx/cash_register.wav'],
  },
  {
    slot: 'coin_insert',
    targetRel: 'shop/sfx/coin_insert.wav',
    sources: ['resources/sfx/v2/coininsert.wav'],
  },
  {
    slot: 'explosion_strong1',
    targetRel: 'shop/sfx/explosion_strong1.wav',
    sources: ['resources/sfx/explosion_strong1.wav'],
  },
  {
    slot: 'smoke_01',
    targetRel: 'shop/sfx/smoke_01.wav',
    sources: ['resources/sfx/v2/enemyappearsmoke01.wav'],
  },
  {
    slot: 'powerup_1',
    targetRel: 'shop/sfx/powerup_1.wav',
    sources: ['resources/sfx/feedback/power up1.wav'],
  },
  {
    slot: 'd6_roll',
    targetRel: 'rooms/sfx/d6_roll.wav',
    sources: [
      // 首候选：Repentance+ 原生（SoundId 910 the_d6_roll.wav，100% 保真）
      'resources/sfx/the_d6_roll.wav',
      // 次候选：纯 Repentance（1.7.9b）无 SoundId 910，回退到原版 SlotSpawn 重随/生成音效
      'resources/sfx/feedback/slotspawn1.wav',
      'resources/sfx/feedback/slotspawn 0.wav',
    ],
  },
]);

/**
 * 3 个纯代码重建/加工产物
 */
const REBUILT_ASSET_TARGETS = Object.freeze([
  'items/items_catalog.json',
  'items/items_atlas.png',
  'plumflute_clean.png',
]);

/**
 * 重建道具目录/图集/溜溜笛所需源文件路径（优先 Repentance resources-dlc3）
 */
const REBUILD_SOURCE_FILES = Object.freeze({
  itemsXml: ['resources-dlc3/items.xml', 'resources/items.xml'],
  itemsMetadataXml: ['resources-dlc3/items_metadata.xml', 'resources/items_metadata.xml'],
  stringtableSta: ['resources-dlc3/stringtable.sta', 'resources/stringtable.sta'],
  plumFluteCollectible: ['resources/gfx/items/collectibles/collectibles_650_plumflute.png'],
  collectiblesDirs: ['resources-dlc3/gfx/items/collectibles', 'resources/gfx/items/collectibles'],
});

/**
 * 全量活跃运行文件清单（用于 staging 完整性校验与缺素材标记检测）。
 */
const REQUIRED_ACTIVE_FILES = Object.freeze(
  Array.from(
    new Set([
      ...DIRECT_ASSET_MAPPINGS.map((m) => m.targetRel),
      ...DELIRIUM_SKIN_MAPPINGS.map((m) => m.targetRel),
      ...SFX_ASSET_MAPPINGS.map((m) => m.targetRel),
      ...REBUILT_ASSET_TARGETS,
    ])
  )
);

/**
 * 为给定的官方解包相对路径扩展 Repentance 多目录候选顺序：
 *   - `resources/<sub...>` -> 先查 `resources-dlc3/<sub...>`，再查 `resources/<sub...>`；
 *   - `resources.zh/<sub...>` -> 先查 `resources.zh/<sub...>`，再查 `resources-dlc3/<sub...>` 与 `resources/<sub...>`；
 *   - `resources-dlc3/<sub...>` -> 直接按原样查找。
 *
 * @param {string[]} sources
 * @returns {string[]}
 */
function expandResourceCandidates(sources) {
  const out = [];
  const seen = new Set();
  const push = (rel) => {
    if (typeof rel !== 'string' || rel.length === 0) return;
    const norm = rel.replace(/\\/g, '/');
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(norm);
  };

  for (let i = 0; i < sources.length; i += 1) {
    const src = String(sources[i] || '').replace(/\\/g, '/');
    if (src.startsWith('resources/')) {
      const sub = src.slice('resources/'.length);
      push(`resources-dlc3/${sub}`);
      push(src);
    } else if (src.startsWith('resources.zh/')) {
      const sub = src.slice('resources.zh/'.length);
      push(src);
      push(`resources-dlc3/${sub}`);
      push(`resources/${sub}`);
    } else {
      push(src);
    }
  }
  return out;
}

/**
 * 在游戏目录中按大小写不敏感方式定位首个存在的候选文件。
 * @param {string} gameDir
 * @param {string[]} sources
 * @param {typeof fs} [fsApi]
 * @returns {string | null}
 */
function resolveExtractedSourcePath(gameDir, sources, fsApi = fs) {
  if (!gameDir || !Array.isArray(sources) || sources.length === 0) return null;
  const expanded = expandResourceCandidates(sources);
  for (let i = 0; i < expanded.length; i += 1) {
    const abs = path.join(gameDir, ...expanded[i].split('/'));
    try {
      if (fsApi.existsSync(abs) && fsApi.statSync(abs).isFile()) {
        return abs;
      }
    } catch (_err) {
      /* 继续尝试下一个候选 */
    }
  }
  return null;
}

/**
 * 检测当前运行期外置素材是否完整存在（用于设置页轻量化缺失标记，不弹打扰窗）。
 * @param {(relPath: string) => string | null} resolveAssetFn
 * @returns {{ complete: boolean, total: number, present: number, missing: string[] }}
 */
function inspectActiveAssetsStatus(resolveAssetFn) {
  const missing = [];
  for (let i = 0; i < REQUIRED_ACTIVE_FILES.length; i += 1) {
    const rel = REQUIRED_ACTIVE_FILES[i];
    const hit = typeof resolveAssetFn === 'function' ? resolveAssetFn(rel) : null;
    if (!hit) {
      missing.push(rel);
    }
  }
  return {
    complete: missing.length === 0,
    total: REQUIRED_ACTIVE_FILES.length,
    present: REQUIRED_ACTIVE_FILES.length - missing.length,
    missing,
  };
}

module.exports = {
  DIRECT_ASSET_MAPPINGS,
  DELIRIUM_SKIN_MAPPINGS,
  SFX_ASSET_MAPPINGS,
  REBUILT_ASSET_TARGETS,
  REBUILD_SOURCE_FILES,
  REQUIRED_ACTIVE_FILES,
  expandResourceCandidates,
  resolveExtractedSourcePath,
  inspectActiveAssetsStatus,
};
