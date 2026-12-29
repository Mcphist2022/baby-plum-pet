/**
 * 糖梅宝宝桌宠 · 《以撒的结合：忏悔》正版解包素材精确映射清单（v1.0.1-B.4）
 *
 * 单一职责：
 *   - 维护运行期全部活跃素材（含宠物/弹幕/金币/字体/道具、面板/地下室 UI、21 音效）的
 *     官方解包相对路径、多级候选路径（优先 Repentance+ resources-dlc3 / resources.zh / resources，
 *     纯 Repentance 次候选命中 resources-dlc3.zh 字体与 SlotSpawn 原生音效）与重建目标。
 *   - 纯代码静态清单，不读写任何外部二进制资产，供 isaac_importer.js 与单测复用。
 *   - 21 音效与 42 直拷映射已按真值库全量 SHA-256/PCM 反查校准；跨版本差异项保持“首候选忏悔+ 真值、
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
  // 1. 宠物、弹幕、金币与选项条 .anm2（11）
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

  // 4. 控制面板与地下室 UI 贴图（17）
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
    targetRel: 'rooms/dice_room/diceroomprops.png',
    category: 'basement',
    sources: ['resources/gfx/effects/diceroomprops.png'],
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
 * 15 种药丸官方 .anm2 清单（1..13 常规配色 + 14 金药丸 + 15 大药丸，用于重建 pocket_catalog.json 全部 15 种外形裁切框）
 */
const PILL_COLOR_ANM2_SPECS = Object.freeze([
  { colorId: 1, key: 'blue-blue', nameZh: '蓝-蓝', isGold: false, isHorse: false, sources: ['resources/gfx/005.071_pill blue-blue.anm2'] },
  { colorId: 2, key: 'white-blue', nameZh: '白-蓝', isGold: false, isHorse: false, sources: ['resources/gfx/005.072_pill white-blue.anm2'] },
  { colorId: 3, key: 'orange-orange', nameZh: '橙-橙', isGold: false, isHorse: false, sources: ['resources/gfx/005.073_pill orange-orange.anm2'] },
  { colorId: 4, key: 'white-white', nameZh: '白-白', isGold: false, isHorse: false, sources: ['resources/gfx/005.074_pill white-white.anm2'] },
  { colorId: 5, key: 'dots-red', nameZh: '红斑-红', isGold: false, isHorse: false, sources: ['resources/gfx/005.075_pill dots-red.anm2'] },
  { colorId: 6, key: 'pink-red', nameZh: '粉-红', isGold: false, isHorse: false, sources: ['resources/gfx/005.076_pill pink-red.anm2'] },
  { colorId: 7, key: 'blue-cadetblue', nameZh: '蓝-灰蓝', isGold: false, isHorse: false, sources: ['resources/gfx/005.077_pill blue-cadetblue.anm2'] },
  { colorId: 8, key: 'yellow-orange', nameZh: '黄-橙', isGold: false, isHorse: false, sources: ['resources/gfx/005.078_pill yellow-orange.anm2'] },
  { colorId: 9, key: 'dots-white', nameZh: '白斑-白', isGold: false, isHorse: false, sources: ['resources/gfx/005.079_pill dots-white.anm2'] },
  { colorId: 10, key: 'white-azure', nameZh: '白-天蓝', isGold: false, isHorse: false, sources: ['resources/gfx/005.080_pill white-azure.anm2'] },
  { colorId: 11, key: 'black-yellow', nameZh: '黑-黄', isGold: false, isHorse: false, sources: ['resources/gfx/005.081_pill black-yellow.anm2'] },
  { colorId: 12, key: 'white-black', nameZh: '白-黑', isGold: false, isHorse: false, sources: ['resources/gfx/005.082_pill white-black.anm2'] },
  { colorId: 13, key: 'white-yellow', nameZh: '白-黄', isGold: false, isHorse: false, sources: ['resources/gfx/005.083_pill white-yellow.anm2'] },
  { colorId: 14, key: 'gold-gold', nameZh: '金药丸', isGold: true, isHorse: false, sources: ['resources/gfx/005.084_pill gold-gold.anm2'] },
  { colorId: 15, key: 'horse-pill', nameZh: '大药丸', isGold: false, isHorse: true, sources: ['resources/gfx/005.071_horse pill blue-blue.anm2'] },
]);

/**
 * 重建道具目录/图集/溜溜笛/v1.0.2 口袋图鉴所需源文件路径（优先 Repentance resources-dlc3）
 */
const REBUILD_SOURCE_FILES = Object.freeze({
  itemsXml: ['resources-dlc3/items.xml', 'resources/items.xml'],
  itemsMetadataXml: ['resources-dlc3/items_metadata.xml', 'resources/items_metadata.xml'],
  stringtableSta: ['resources-dlc3/stringtable.sta', 'resources/stringtable.sta'],
  plumFluteCollectible: ['resources/gfx/items/collectibles/collectibles_650_plumflute.png'],
  collectiblesDirs: ['resources-dlc3/gfx/items/collectibles', 'resources/gfx/items/collectibles'],
  pocketitemsXml: ['resources-dlc3/pocketitems.xml', 'resources/pocketitems.xml'],
  uiCardfrontsAnm2: ['resources/gfx/ui/ui_cardfronts.anm2'],
  uiCardspillsAnm2: ['resources/gfx/ui/ui_cardspills.anm2'],
  pillColorAnm2s: PILL_COLOR_ANM2_SPECS,
});

/**
 * v1.0.2 扩展直接拷贝素材（金/幸运硬币、超级即爆炸弹、塔罗牌、药丸）
 */
const V102_DIRECT_ASSET_MAPPINGS = Object.freeze([
  // 1. 金硬币 & 幸运硬币（4）
  {
    targetRel: 'coins/golden_penny.png',
    category: 'v102_coins',
    sources: ['resources/gfx/items/pick ups/golden_penny.png'],
  },
  {
    targetRel: 'coins/005.027_golden penny.anm2',
    category: 'v102_coins',
    sources: ['resources/gfx/005.027_golden penny.anm2'],
  },
  {
    targetRel: 'coins/pickup_002_lucky_penny.png',
    category: 'v102_coins',
    sources: ['resources/gfx/items/pick ups/pickup_002_lucky_penny.png'],
  },
  {
    targetRel: 'coins/005.026_lucky penny.anm2',
    category: 'v102_coins',
    sources: ['resources/gfx/005.026_lucky penny.anm2'],
  },

  // 2. 超级即爆炸弹 Mega Troll Bomb（7：已按 .anm2 <Spritesheets> 闭环审计剔除未引用的 pickup_016_bomb2.png，补齐 bomb_spark.png）
  {
    targetRel: 'v102/bombs/004.004_megatroll bomb.anm2',
    category: 'v102_bombs',
    sources: ['resources/gfx/004.004_megatroll bomb.anm2'],
  },
  {
    targetRel: 'v102/bombs/1000.001_bomb explosion.anm2',
    category: 'v102_bombs',
    sources: ['resources/gfx/1000.001_bomb explosion.anm2'],
  },
  {
    targetRel: 'v102/bombs/1000.018_bomb crater.anm2',
    category: 'v102_bombs',
    sources: ['resources/gfx/1000.018_bomb crater.anm2'],
  },
  {
    targetRel: 'v102/bombs/pickup_016_bomb.png',
    category: 'v102_bombs',
    sources: ['resources/gfx/items/pick ups/pickup_016_bomb.png'],
  },
  {
    targetRel: 'v102/bombs/bomb_spark.png',
    category: 'v102_bombs',
    sources: ['resources/gfx/items/pick ups/bomb_spark.png'],
  },
  {
    targetRel: 'v102/bombs/effect_029_explosion.png',
    category: 'v102_bombs',
    sources: ['resources/gfx/effects/effect_029_explosion.png'],
  },
  {
    targetRel: 'v102/bombs/effect_017_bombradius.png',
    category: 'v102_bombs',
    sources: ['resources/gfx/effects/effect_017_bombradius.png'],
  },

  // 3. 塔罗牌正/逆位（8：含卡牌/药丸共享星光贴图 effect_023_starflash.png）
  {
    targetRel: 'v102/pocket/005.301_tarot card.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/005.301_tarot card.anm2'],
  },
  {
    targetRel: 'v102/pocket/005.300.14_reverse tarot card.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/005.300.14_reverse tarot card.anm2'],
  },
  {
    targetRel: 'v102/pocket/pickup_017_card.png',
    category: 'v102_pocket',
    sources: ['resources/gfx/items/pick ups/pickup_017_card.png'],
  },
  {
    targetRel: 'v102/pocket/ui_cardfronts.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/ui/ui_cardfronts.anm2'],
  },
  {
    targetRel: 'v102/pocket/ui_cardfronts.png',
    category: 'v102_pocket',
    sources: ['resources/gfx/ui/ui_cardfronts.png'],
  },
  {
    targetRel: 'v102/pocket/ui_cardspills.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/ui/ui_cardspills.anm2'],
  },
  {
    targetRel: 'v102/pocket/ui_cardspills.png',
    category: 'v102_pocket',
    sources: ['resources/gfx/ui/ui_cardspills.png'],
  },
  {
    targetRel: 'v102/pocket/effect_023_starflash.png',
    category: 'v102_pocket',
    sources: ['resources/gfx/effects/effect_023_starflash.png'],
  },

  // 4. 药丸（共用图集 pickup_007_pill.png + 常规/金药丸/大药丸骨架 .anm2；全部 15 种外形裁切框由 rebuildPocketCatalog 写入 pocket_catalog.json）
  {
    targetRel: 'v102/pocket/pickup_007_pill.png',
    category: 'v102_pocket',
    sources: ['resources/gfx/items/pick ups/pickup_007_pill.png'],
  },
  {
    targetRel: 'v102/pocket/005.071_pill blue-blue.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/005.071_pill blue-blue.anm2'],
  },
  {
    targetRel: 'v102/pocket/005.084_pill gold-gold.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/005.084_pill gold-gold.anm2'],
  },
  {
    targetRel: 'v102/pocket/005.071_horse pill blue-blue.anm2',
    category: 'v102_pocket',
    sources: ['resources/gfx/005.071_horse pill blue-blue.anm2'],
  },

  // 5. 地面拾取物（红心 / 魂心 / 钥匙原版 .anm2 骨架与精灵表，v1.0.2 Batch 5A 精修）
  {
    targetRel: 'v102/pickups/005.011_heart.anm2',
    category: 'v102_pickups',
    sources: ['resources/gfx/005.011_heart.anm2'],
  },
  {
    targetRel: 'v102/pickups/005.013_heart (soul).anm2',
    category: 'v102_pickups',
    sources: ['resources/gfx/005.013_heart (soul).anm2'],
  },
  {
    targetRel: 'v102/pickups/005.031_key.anm2',
    category: 'v102_pickups',
    sources: ['resources/gfx/005.031_key.anm2'],
  },
  {
    targetRel: 'v102/pickups/pickup_001_heart.png',
    category: 'v102_pickups',
    sources: ['resources/gfx/items/pick ups/pickup_001_heart.png'],
  },
  {
    targetRel: 'v102/pickups/pickup_003_key.png',
    category: 'v102_pickups',
    sources: ['resources/gfx/items/pick ups/pickup_003_key.png'],
  },

  // 6. 普通箱子 & 金箱子（锁箱）原版 .anm2 与共享精灵表（v1.0.2 Batch 6A，经 filelist.txt 精确核真：锁箱含空格 005.060_locked chest.anm2）
  {
    targetRel: 'v102/chests/005.050_chest.anm2',
    category: 'v102_chests',
    sources: ['resources/gfx/005.050_chest.anm2'],
  },
  {
    targetRel: 'v102/chests/005.060_locked chest.anm2',
    category: 'v102_chests',
    sources: ['resources/gfx/005.060_locked chest.anm2'],
  },
  {
    targetRel: 'v102/chests/pickup_005_chests.png',
    category: 'v102_chests',
    sources: ['resources/gfx/items/pick ups/pickup_005_chests.png'],
  },

  // 7. 药丸伴随物贴图与骨架动画（10 个，严格按 docs/PILL_EFFECTS_DESIGN_V102.md 一节与 filelist.txt 精确登记）
  {
    targetRel: 'v102/bombs/004.000_bomb.anm2',
    category: 'v102_companions',
    sources: ['resources/gfx/004.000_bomb.anm2'],
  },
  {
    targetRel: 'v102/companions/003.033_fly orbital.anm2',
    category: 'v102_companions',
    sources: ['resources/gfx/003.033_fly orbital.anm2'],
  },
  {
    targetRel: 'v102/companions/familiar_orbitals_04_haloofflies.png',
    category: 'v102_companions',
    sources: ['resources/gfx/familiar/familiar_orbitals_04_haloofflies.png'],
  },
  {
    targetRel: 'v102/companions/grid_poop.anm2',
    category: 'v102_companions',
    sources: ['resources/gfx/grid/grid_poop.anm2'],
  },
  {
    targetRel: 'v102/companions/grid_poop_1.png',
    category: 'v102_companions',
    sources: ['resources/gfx/grid/grid_poop_1.png'],
  },
  {
    targetRel: 'v102/companions/effect_poopspawn.png',
    category: 'v102_companions',
    sources: ['resources/gfx/effects/effect_poopspawn.png'],
  },
  {
    targetRel: 'v102/companions/003.073_blue spider.anm2',
    category: 'v102_companions',
    sources: ['resources/gfx/003.073_blue spider.anm2'],
  },
  {
    targetRel: 'v102/companions/monster_080_spider.png',
    category: 'v102_companions',
    sources: ['resources/gfx/monsters/classic/monster_080_spider.png'],
  },
  {
    targetRel: 'v102/companions/003.043_attack fly.anm2',
    category: 'v102_companions',
    sources: ['resources/gfx/003.043_attack fly.anm2'],
  },
  {
    targetRel: 'v102/companions/familiar_other_06_attackflies.png',
    category: 'v102_companions',
    sources: ['resources/gfx/familiar/familiar_other_06_attackflies.png'],
  },

  // 8. v1.0.3 Batch 2B：恶魔/女皇 Giantbook 演出贴图（3）+ 身上跟随血迹 & 垂直传送光柱（2）
  {
    targetRel: 'v103/giantbook/giantbook_006_bookofbeast.png',
    category: 'v103_giantbook',
    sources: ['resources/gfx/ui/giantbook/giantbook_006_bookofbeast.png'],
  },
  {
    targetRel: 'v103/giantbook/giantbook_003_whatanight.png',
    category: 'v103_giantbook',
    sources: ['resources/gfx/ui/giantbook/giantbook_003_whatanight.png'],
  },
  {
    targetRel: 'v103/giantbook/giantbook_001x_morningsun.png',
    category: 'v103_giantbook',
    sources: [
      'resources-dlc3/gfx/ui/giantbook/giantbook_001x_morningsun.png',
      'resources/gfx/ui/giantbook/giantbook_001x_morningsun.png',
    ],
  },
  {
    targetRel: 'v103/effects/effect_032_bloodstains.png',
    category: 'v103_effects',
    sources: ['resources/gfx/effects/effect_032_bloodstains.png'],
  },
  {
    targetRel: 'v103/effects/crackthesky.png',
    category: 'v103_effects',
    sources: ['resources/gfx/effects/crackthesky.png'],
  },
]);

/**
 * v1.0.2 扩展音效映射（19 个，全部经 sounds.xml 与 filelist.txt 核真并在 Batch 2–4 有明确消费方）
 * 注：经游戏原版 sounds.xml 核真，标准炸弹/超级即爆炸弹引爆音为 SOUND_BOSS1_EXPLOSIONS（id=182）
 * 对应的 boss explosions 0.wav / boss explosions 1.wav（而非 id=184 explosion_strong1.wav）。
 */
const V102_SFX_ASSET_MAPPINGS = Object.freeze([
  {
    slot: 'pickup_lucky',
    targetRel: 'v102/sfx/pickup_lucky.wav',
    sources: ['resources/sfx/v2/pickup_lucky_02.wav'],
  },
  {
    slot: 'bomb_fuse_fizzle',
    targetRel: 'v102/sfx/bomb_fuse_fizzle.wav',
    sources: [
      // 首候选：Repentance+ 原生引信滋滋声（100% 保真）
      'resources/sfx/bomb_fuse_fizzle.wav',
      // 次候选：纯 Repentance（1.7.9b）无 bomb_fuse_fizzle.wav，回退至原版火柴/引信滋燃声（SoundId 586，2.173s）
      'resources-dlc3/sfx/matchstick.wav',
      'resources/sfx/matchstick.wav',
      'resources/sfx/firedeath hiss.wav',
    ],
  },
  {
    slot: 'bomb_explosion_0',
    targetRel: 'v102/sfx/bomb_explosion_0.wav',
    sources: ['resources/sfx/boss explosions 0.wav'],
  },
  {
    slot: 'bomb_explosion_1',
    targetRel: 'v102/sfx/bomb_explosion_1.wav',
    sources: ['resources/sfx/boss explosions 1.wav'],
  },
  {
    slot: 'devil_card',
    targetRel: 'v102/sfx/devil_card.wav',
    sources: ['resources/sfx/devil_card.wav'],
  },
  {
    slot: 'thumbs_up',
    targetRel: 'v102/sfx/thumbs_up.wav',
    sources: ['resources/sfx/feedback/thumbs up.wav'],
  },
  {
    slot: 'thumbs_down',
    targetRel: 'v102/sfx/thumbs_down.wav',
    sources: ['resources/sfx/feedback/thumbs down.wav'],
  },
  {
    slot: 'fart',
    targetRel: 'v102/sfx/fart.wav',
    sources: ['resources/sfx/fart.wav'],
  },
  {
    slot: 'pill_gulp',
    targetRel: 'v102/sfx/pill_gulp.wav',
    sources: [
      // 首候选：Repentance+ 原生吞咽音效（100% 保真）
      'resources/sfx/megafatty/megafatty_gulp.wav',
      // 次候选：纯 Repentance（1.7.9b）无 megafatty_gulp.wav，回退至原版短促咀嚼吞咽音效（SoundId 177，0.250s）
      'resources/sfx/large chew.wav',
      'resources/sfx/mouth full.wav',
    ],
  },
  {
    slot: 'pill_vomit',
    targetRel: 'v102/sfx/pill_vomit.wav',
    sources: [
      // 首候选：Repentance+ 原生呕吐音效（100% 保真）
      'resources/sfx/megafatty/megafatty_vomit.wav',
      // 次候选：纯 Repentance（1.7.9b）无 megafatty_vomit.wav，回退至原版经典呕吐音效（SoundId 308，1.293s）
      'resources/sfx/gurgbarf1.wav',
      'resources/sfx/boss spit blob barf 1.wav',
    ],
  },
  {
    slot: 'moms_random_pill',
    targetRel: 'v102/sfx/moms_random_pill.wav',
    sources: [
      // 首候选：Repentance+ 原生随机药丸音效（100% 保真；当前槽位保持闲置不触发）
      'resources/sfx/moms_random_pill.wav',
      // 次候选：纯 Repentance（1.7.9b）无 moms_random_pill.wav，回退至原版实验药丸音效（SoundId 739，1.963s）
      'resources-dlc3/sfx/voiceover/experimental pill_1.wav',
      'resources/sfx/voiceover/experimental pill_1.wav',
      'resources/sfx/voiceover/i found pills 3.wav',
    ],
  },
  {
    slot: 'card_flip_light',
    targetRel: 'v102/sfx/card_flip_light.wav',
    sources: ['resources/sfx/CharacterMenuFlipLight.wav', 'resources/sfx/charactermenufliplight.wav'],
  },
  {
    slot: 'card_flip_dark',
    targetRel: 'v102/sfx/card_flip_dark.wav',
    sources: ['resources/sfx/CharacterMenuFlipDark.wav', 'resources/sfx/charactermenuflipdark.wav'],
  },
  {
    slot: 'card_holy',
    targetRel: 'v102/sfx/card_holy.wav',
    sources: ['resources/sfx/Feedback/holy!.wav', 'resources/sfx/feedback/holy!.wav'],
  },
  {
    slot: 'card_unholy',
    targetRel: 'v102/sfx/card_unholy.wav',
    sources: ['resources/sfx/unholy!.wav', 'resources/sfx/Unholy!.wav'],
  },
  {
    slot: 'pill_drop',
    targetRel: 'v102/sfx/pill_drop.wav',
    sources: ['resources/sfx/plop.wav'],
  },
  {
    slot: 'thumbs_up_amplified',
    targetRel: 'v102/sfx/thumbs_up_amplified.wav',
    sources: ['resources/sfx/thumbs up amplified.wav'],
  },
  {
    slot: 'thumbs_down_amplified',
    targetRel: 'v102/sfx/thumbs_down_amplified.wav',
    sources: ['resources/sfx/thumbs down amplified.wav'],
  },
  {
    slot: 'fart_mega',
    targetRel: 'v102/sfx/fart_mega.wav',
    sources: ['resources/sfx/fart_mega.wav'],
  },
  {
    slot: 'defeat_splat',
    targetRel: 'v102/sfx/defeat_splat.wav',
    sources: ['resources/sfx/death burst small.wav'],
  },
  {
    slot: 'defeat_0',
    targetRel: 'v102/sfx/defeat_0.wav',
    sources: ['resources/sfx/death_burst_large_0.wav'],
  },
  {
    slot: 'defeat_2',
    targetRel: 'v102/sfx/defeat_2.wav',
    sources: ['resources/sfx/death_burst_large_2.wav'],
  },
  {
    slot: 'heart_drop',
    targetRel: 'v102/sfx/heart_drop.wav',
    sources: ['resources/sfx/meat feet slow.wav'],
  },
  {
    slot: 'heart_red_pickup',
    targetRel: 'v102/sfx/heart_red_pickup.wav',
    sources: ['resources/sfx/heartin.wav'],
  },
  {
    slot: 'key_drop',
    targetRel: 'v102/sfx/key_drop.wav',
    sources: ['resources/sfx/feedback/key drop 2.wav'],
  },
  {
    slot: 'key_pickup',
    targetRel: 'v102/sfx/key_pickup.wav',
    sources: ['resources/sfx/feedback/key pickup guantlet 4.wav'],
  },
  // 普通箱子 & 金箱子原版音效（开锁音 unlock 复用核心槽位 rooms/sfx/unlock.wav，零磁盘重复）
  {
    slot: 'chest_drop',
    targetRel: 'v102/sfx/chest_drop.wav',
    sources: ['resources/sfx/feedback/chest drop 1.wav'],
  },
  {
    slot: 'chest_open',
    targetRel: 'v102/sfx/chest_open.wav',
    sources: ['resources/sfx/feedback/chest open 1.wav'],
  },
  // 药丸细分原版音效（7 个，标准 Repentance 全兼容，严禁引入 Rep+ 专属 undefined_teleport.wav）
  {
    slot: 'pill_derp_0',
    targetRel: 'v102/sfx/pill_derp_0.wav',
    sources: ['resources/sfx/player/derp 0.wav'],
  },
  {
    slot: 'pill_derp_1',
    targetRel: 'v102/sfx/pill_derp_1.wav',
    sources: ['resources/sfx/player/derp 1.wav'],
  },
  {
    slot: 'pill_teleport_1',
    targetRel: 'v102/sfx/pill_teleport_1.wav',
    sources: ['resources/sfx/feedback/hell portal.wav'],
  },
  {
    slot: 'pill_teleport_2',
    targetRel: 'v102/sfx/pill_teleport_2.wav',
    sources: ['resources/sfx/feedback/hell portal 2.wav'],
  },
  {
    slot: 'pill_battery_charge',
    targetRel: 'v102/sfx/pill_battery_charge.wav',
    sources: ['resources/sfx/feedback/battery charge.wav'],
  },
  {
    slot: 'pill_powerup_spewer',
    targetRel: 'v102/sfx/pill_powerup_spewer.wav',
    sources: ['resources/sfx/feedback/power up spewer.wav'],
  },
  {
    slot: 'pill_powerup_spewer_amp',
    targetRel: 'v102/sfx/pill_powerup_spewer_amp.wav',
    sources: ['resources/sfx/power up spewer amplified.wav'],
  },
  // v1.0.3 Batch 2B：受伤与献血原版音效（4）+ 卡牌细分原版音效（9），严格标准《忏悔》通用路径
  {
    slot: 'baby_hurt_1',
    targetRel: 'v102/sfx/baby_hurt_1.wav',
    sources: ['resources/sfx/Player/baby hurt 1.wav', 'resources/sfx/player/baby hurt 1.wav'],
  },
  {
    slot: 'baby_hurt_2',
    targetRel: 'v102/sfx/baby_hurt_2.wav',
    sources: ['resources/sfx/Player/baby hurt 2.wav', 'resources/sfx/player/baby hurt 2.wav'],
  },
  {
    slot: 'meat_impact',
    targetRel: 'v102/sfx/meat_impact.wav',
    sources: ['resources/sfx/V2/meat impact.wav', 'resources/sfx/v2/meat impact.wav'],
  },
  {
    slot: 'blood_bank_touched',
    targetRel: 'v102/sfx/blood_bank_touched.wav',
    sources: ['resources/sfx/Feedback/blood bank touched.wav', 'resources/sfx/feedback/blood bank touched.wav'],
  },
  {
    slot: 'card_superholy',
    targetRel: 'v102/sfx/card_superholy.wav',
    sources: ['resources/sfx/Feedback/superholy.wav', 'resources/sfx/feedback/superholy.wav'],
  },
  {
    slot: 'card_choir',
    targetRel: 'v102/sfx/card_choir.wav',
    sources: ['resources/sfx/Feedback/choir.wav', 'resources/sfx/feedback/choir.wav'],
  },
  {
    slot: 'card_death_mix',
    targetRel: 'v102/sfx/card_death_mix.wav',
    sources: ['resources/sfx/Feedback/death card mix.wav', 'resources/sfx/feedback/death card mix.wav'],
  },
  {
    slot: 'black_heart_burst',
    targetRel: 'v102/sfx/black_heart_burst.wav',
    sources: ['resources/sfx/V2/black_heart_burst.wav', 'resources/sfx/v2/black_heart_burst.wav'],
  },
  {
    slot: 'mom_evil_laugh',
    targetRel: 'v102/sfx/mom_evil_laugh.wav',
    sources: ['resources/sfx/Mom/evil laugh.wav', 'resources/sfx/mom/evil laugh.wav'],
  },
  {
    slot: 'red_lightning_burst',
    targetRel: 'v102/sfx/red_lightning_burst.wav',
    sources: ['resources/sfx/V2/RedLightning_Burst01.wav', 'resources/sfx/v2/redlightning_burst01.wav'],
  },
  {
    slot: 'rock_crumble',
    targetRel: 'v102/sfx/rock_crumble.wav',
    sources: ['resources/sfx/rock crumble 0.wav'],
  },
  {
    slot: 'bone_snap',
    targetRel: 'v102/sfx/bone_snap.wav',
    sources: ['resources/sfx/Bone Snap.wav', 'resources/sfx/bone snap.wav'],
  },
  {
    slot: 'eden_glitch',
    targetRel: 'v102/sfx/eden_glitch.wav',
    sources: [
      'resources-dlc3/sfx/EdenGlitch1.wav',
      'resources-dlc3/sfx/edenglitch1.wav',
      'resources/sfx/EdenGlitch1.wav',
      'resources/sfx/edenglitch1.wav',
    ],
  },
]);

/**
 * v1.0.2 扩展重建产物（1 个）
 */
const V102_REBUILT_ASSET_TARGETS = Object.freeze([
  'v102/pocket/pocket_catalog.json',
]);

/**
 * 基础核心活跃运行文件清单（68 项，缺失任意一项触发阻断型 coreMissing 提示）。
 */
const CORE_REQUIRED_FILES = Object.freeze(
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
 * v1.0.2 版本扩展活跃文件清单（缺失时仅触发温和增量补全提示，绝不触发老用户热更新红标）。
 */
const V102_EXTENDED_FILES = Object.freeze(
  Array.from(
    new Set([
      ...V102_DIRECT_ASSET_MAPPINGS.map((m) => m.targetRel),
      ...V102_SFX_ASSET_MAPPINGS.map((m) => m.targetRel),
      ...V102_REBUILT_ASSET_TARGETS,
    ])
  )
);

/**
 * 全量活跃运行文件清单（核心 + 扩展全集；用于导入器全量提取与 staging 完整性校验）。
 * REQUIRED_ACTIVE_FILES 保持向后兼容别名导出。
 */
const ALL_ACTIVE_FILES = Object.freeze(
  Array.from(new Set([...CORE_REQUIRED_FILES, ...V102_EXTENDED_FILES]))
);
const REQUIRED_ACTIVE_FILES = ALL_ACTIVE_FILES;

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
      push(`resources-dlc3.zh/${sub}`);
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
 * 检测当前运行期外置素材是否完整存在（支持核心 / 扩展分级检测，老用户热更新缺扩展素材时不触发阻断红标）。
 * @param {(relPath: string) => string | null} resolveAssetFn
 * @param {{ coreFiles?: readonly string[], extendedFiles?: readonly string[] }} [options]
 * @returns {{
 *   complete: boolean,
 *   total: number,
 *   present: number,
 *   missing: string[],
 *   core: { complete: boolean, total: number, present: number, missing: string[] },
 *   extended: { complete: boolean, total: number, present: number, missing: string[] },
 *   coreMissing: boolean,
 *   extendedMissing: boolean,
 *   missingTier: 'none' | 'extended' | 'core',
 * }}
 */
function inspectActiveAssetsStatus(resolveAssetFn, options = null) {
  const coreList =
    options && Array.isArray(options.coreFiles) ? options.coreFiles : CORE_REQUIRED_FILES;
  const extendedList =
    options && Array.isArray(options.extendedFiles) ? options.extendedFiles : V102_EXTENDED_FILES;

  const inspectGroup = (files) => {
    const missing = [];
    for (let i = 0; i < files.length; i += 1) {
      const rel = files[i];
      const hit = typeof resolveAssetFn === 'function' ? resolveAssetFn(rel) : null;
      if (!hit) {
        missing.push(rel);
      }
    }
    return {
      complete: missing.length === 0,
      total: files.length,
      present: files.length - missing.length,
      missing,
    };
  };

  const core = inspectGroup(coreList);
  const extended = inspectGroup(extendedList);

  const allFiles = Array.from(new Set([...coreList, ...extendedList]));
  const missingSet = new Set([...core.missing, ...extended.missing]);
  const missing = allFiles.filter((rel) => missingSet.has(rel));

  const coreMissing = !core.complete;
  const extendedMissing = core.complete && !extended.complete;
  const missingTier = coreMissing ? 'core' : extendedMissing ? 'extended' : 'none';

  return {
    complete: missing.length === 0,
    total: allFiles.length,
    present: allFiles.length - missing.length,
    missing,
    core,
    extended,
    coreMissing,
    extendedMissing,
    missingTier,
  };
}

module.exports = {
  DIRECT_ASSET_MAPPINGS,
  DELIRIUM_SKIN_MAPPINGS,
  SFX_ASSET_MAPPINGS,
  REBUILT_ASSET_TARGETS,
  PILL_COLOR_ANM2_SPECS,
  REBUILD_SOURCE_FILES,
  V102_DIRECT_ASSET_MAPPINGS,
  V102_SFX_ASSET_MAPPINGS,
  V102_REBUILT_ASSET_TARGETS,
  CORE_REQUIRED_FILES,
  V102_EXTENDED_FILES,
  ALL_ACTIVE_FILES,
  REQUIRED_ACTIVE_FILES,
  expandResourceCandidates,
  resolveExtractedSourcePath,
  inspectActiveAssetsStatus,
};
