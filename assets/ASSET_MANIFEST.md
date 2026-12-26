# 糖梅宝宝桌宠 · 素材与动画台账（ASSET_MANIFEST）

- 核验日期：2026-12-26
- 核验范围：`assets/raw/` 与 `assets/ASSET_MANIFEST.md`（未改动任何 M0 业务代码、`PROJECT_PLAN.md`、`ARCHITECTURE.md`；`assets/sprites/` 与 `assets/sfx/` 仍只有 `.gitkeep`）
- 本地游戏环境：`D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth`，Steam AppID 250900，buildid `27665785`，包含 `resources/packed/sfx.a`、`afterbirthp.a`、`repentance.a` 等官方归档
- 校验方式：临时 Python 脚本 `C:\Users\87909\AppData\Local\Temp\opencode\babyplum_verify\verify_assets.py`（未写入项目目录），实测退出码 0；同目录 pytest 用例见文末「校验记录」
- 收尾增补索引（2026-12-26）：§九 开源像素字体（`assets/fonts/`，6 文件，OFL 1.1，真实 `cmap` 覆盖率 100%）；§十 主菜单纸面 UI 与纸张 / 菜单音效（`assets/raw/ui_theme/main_menu/`，48 文件 = 35 既有 + 12 WAV + 1 音效清单）；§十一 地下室三房间 / 双锁门 / 骰子地板 / 钥匙 / 音效 / 小地图（`assets/raw/rooms/`，48 文件）。原 §1–§8.1 记录完整保留。

## 结论摘要

1. **视觉素材 4 项全部通过**：`babyplum.png` 是真实 512×448 8-bit RGBA PNG（alpha 完整，透明 144,931 px / 不透明 84,445 px / 半透明 0 px）；`.anm2` XML 合法，**FPS=30**，11 个动画共 **327 个图层关键帧**、54 个唯一 64×64 裁剪矩形，**`XCrop+Width` / `YCrop+Height` 越界 0 条**（范围 0..512 × 0..448）。
2. **图标无损提取通过**：`plumflute.ico` 含 7 层（16/24/32/48/64/128/256，全部 32bpp 内嵌 PNG）；按「最大分辨率且透明」规则选中 **索引 6 的 256×256 层**，内嵌 PNG 字节**原样**写入 `assets/raw/plumflute_clean.png`（1,444 B，SHA-256 与 ICO 载荷完全一致，零重采样）。
3. **音效 6 槽中 3 槽已核验、3 槽如实留待手动提取**：`assets/raw/sfx/` 仅写入 `slam.wav`、`bounce.wav`、`flute.wav`（均为本机官方归档中的原始 16-bit PCM WAV 字节，非录制、非转码、非空文件）；`spin.wav`、`bye.wav`、`defeat.wav` 因原版 908 实体没有可直接核验的一对一专属音频绑定，**未写入占位/伪造文件**，状态标为 `待手动提取` 并附本地解包步骤与文件名线索。
4. **边界确认**：`assets/sfx/` 仅 `.gitkeep`；`assets/sprites/{idle,slam,spin,bounce,wave}/` 仅 `.gitkeep`，M1～M4 的空音效/占位图兜底验收条件未被破坏。

---

## 1. 视觉与图标素材核验表

| 素材路径 | 真实文件头 / 容器 | 尺寸与通道 | 透明通道校验 | 越界检查 / 内容校验 | M5 用途说明 |
| --- | --- | --- | --- | --- | --- |
| `assets/raw/babyplum.png` | PNG 签名 `89 50 4E 47 0D 0A 1A 0A`；块 `IHDR`、`gAMA`、`pHYs`、`tEXt`、`IDAT`、`IEND`，全部 CRC 通过；27,061 B | **512×448**；位深 8；颜色类型 6（RGBA，Pillow 模式 `RGBA`） | 完整；alpha 范围 0..255；透明 144,931 px（63.18%）、半透明 0 px、不透明 84,445 px（36.82%），共 229,376 px | 作为 `.anm2` 唯一 Spritesheet（逻辑路径 `bosses/repentance/babyplum.png`）参与裁剪校验：327 帧全部落在 0..512 × 0..448 内，**0 条越界** | M5 直接按 `.anm2` 的 `XCrop/YCrop/Width/Height` 从大图裁剪，禁止切碎大图或平滑缩放；SHA-256 `dd57a319…77a4262`（全值见文末校验记录） |
| `assets/raw/908.000_baby plum.anm2` | XML 1.0 纯文本，114,469 B；`xml.etree.ElementTree` 解析通过；根 `AnimatedActor`；`Info Fps="30" Version="2"`；`CreatedBy="trtv"`、`CreatedOn="05.07.2019 16:05:57"` | 1 个 Spritesheet（Id 0，`bosses/repentance/babyplum.png`）；1 个 Layer（Id 0，`body`）；2 个 Null（0 `BloodGuide`、1 `OverlayEffect`）；4 个 Event（0 `Explosion`、1 `Shoot`、2 `Sound`、3 `Jump`） | 不适用（数据文件） | XML 结构完整：11 个动画均有 `RootAnimation` / `LayerAnimations` / `NullAnimations` / `Triggers`；每层 `Delay` 合计 = `FrameNum`；全部 `Trigger.EventId` 合法且 `0 ≤ AtFrame < FrameNum`；**裁剪越界 0 条**。数据小瑕疵：`Attack3` 的 `RootAnimation/Frame@Delay=40`，而 `FrameNum=30`、图层 `Delay` 合计=30，M5 应以 `FrameNum`/图层延迟为准（30 tick = 1.0 s） | M5 `.anm2` 解析器直接读取：30 FPS 时间轴、非循环/循环动画、`Triggers` 触发帧、逐帧裁剪与 Delay>1 的关键帧停留；无需切图。SHA-256 `1ce09b0a…ef678278` |
| `assets/raw/plumflute.ico` | ICO 头 `00 00 01 00 07 00`（reserved=0、type=1、7 层）；15,108 B；SHA-256 `ffc6b8fc…bda01d20` | 7 层均为 32bpp、PNG 内嵌格式；尺寸依次 16×16、24×24、32×32、48×48、64×64、128×128、256×256（表项宽高字节 `00` 表示 256） | 7 层全部含透明像素（alpha=0）；256 层为二值透明（透明 44,736 / 不透明 20,800 / 半透明 0，11 个 RGB 色）；128 层为抗锯齿稿（透明 10,500 / 半透明 1,348 / 不透明 4,536） | 各层载荷均为真实 PNG（签名一致、尺寸与目录项一致）；按「最大分辨率且透明」选中 256×256 层（索引 6，载荷偏移 13,664，载荷 1,444 B） | 源图标归档；运行时不由 ICO 直接加载，M5/后续 UI 使用无损提取后的 PNG |
| `assets/raw/plumflute_clean.png` | PNG 签名 `89 50 4E 47 0D 0A 1A 0A`；块 `IHDR`、`IDAT`、`IEND` 且 CRC 通过；1,444 B；SHA-256 `9c956a36…fa67b068` | **256×256**；位深 8；颜色类型 6（RGBA）；32bpp | 完整；透明 44,736 px、半透明 0 px、不透明 20,800 px，共 65,536 px；alpha 最小 0 / 最大 255 | **与 `plumflute.ico` 索引 6 的 PNG 载荷逐字节相同**（`byte_identical=true`），未做任何平滑缩放、重采样或重新编码 | M5 之后作为右下角「糖梅溜溜笛」原始像素图标（1x/2x/3x 整数倍最近邻渲染）；SHA-256 与 ICO 载荷一致 |

### 1.1 `plumflute.ico` 全部图层清单

| ICO 索引 | 尺寸 | 编码 / 位深 | 载荷字节 | 透明 px | 半透明 px | 不透明 px | Alpha 级别数 | 选取结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 16×16 | PNG / 32bpp | 641 | 98 | 128 | 30 | 45 | 保留在 ICO，未单独导出 |
| 1 | 24×24 | PNG / 32bpp | 1,109 | 286 | 199 | 91 | 67 | 保留在 ICO，未单独导出 |
| 2 | 32×32 | PNG / 32bpp | 1,489 | 544 | 286 | 194 | 35 | 保留在 ICO，未单独导出 |
| 3 | 48×48 | PNG / 32bpp | 2,642 | 1,357 | 411 | 536 | 58 | 保留在 ICO，未单独导出 |
| 4 | 64×64 | PNG / 32bpp | 3,033 | 2,458 | 659 | 979 | 28 | 保留在 ICO，未单独导出 |
| 5 | 128×128 | PNG / 32bpp | 4,632 | 10,500 | 1,348 | 4,536 | 17 | 含半透明抗锯齿，分辨率低于 256 层；未选 |
| **6** | **256×256** | PNG / 32bpp | **1,444** | **44,736** | **0** | **20,800** | **2（0/255）** | **选中并原样提取为 `plumflute_clean.png`** |

> 选层说明：256 层是尺寸最大且确实包含透明像素的图层，二值 alpha 边缘锐利，符合「最清晰的透明像素图层」；128 层虽然带半透明抗锯齿，但像素分辨率更低，故不作为主文件。提取方式为直接从 ICO 偏移 13,664 复制 1,444 字节 PNG 载荷，反锯齿/重采样零介入。

---

## 2. `.anm2` 动画与 V1 状态映射表

**文件结构要点**

- `FPS = 30`，`Version = 2`，`Animations@DefaultAnimation = "Appear"`。
- 事件表：`0 = Explosion`、`1 = Shoot`、`2 = Sound`、`3 = Jump`。
- XML 中动画实际顺序：`Appear` → `Idle` → `Attack1` → `Attack2` → `Attack3` → `Attack3Loop` → `Attack3BackLoop` → `Attack3End` → `Death` → `Descend` → `Leave`（与需求列举顺序略有不同：`Death` 在 `Descend`/`Leave` 之前）。
- 共 11 个动画、327 个 `LayerAnimation/Frame` 关键帧、54 个唯一 `(XCrop,YCrop,Width,Height)` 裁剪矩形；**所有裁剪均为 64×64**。
- **越界核查结果**：全部 327 帧满足 `XCrop ≥ 0`、`YCrop ≥ 0`、`XCrop+Width ≤ 512`、`YCrop+Height ≤ 448`；最小 `(XCrop,YCrop) = (0,0)`，最大 `(XCrop+Width, YCrop+Height) = (512,448)`；**越界 0 条**（详情见 §4 校验记录）。

| 动画名 | FrameNum（30 FPS 时间轴） | 图层关键帧数 | Loop | 精确 Triggers（事件#ID @AtFrame） | 对应 V1 动作 | M5 解析备注 |
| --- | ---: | ---: | :---: | --- | --- | --- |
| `Appear` | 56 | 40 | `false` | 无 | **顶部降落**（默认登场；`DefaultAnimation="Appear"`，上跳蓄力后落稳） | 关键帧数 40 ≠ 56：多帧 `Delay>1`，按 30 FPS tick 累加 Delay=56（约 1.867 s）；`OverlayEffect` Null 有 1 帧 Y=-60 |
| `Idle` | 16 | 16 | `true` | 无 | **待机** | 全帧 Delay=1；循环时长 16 tick ≈ 0.533 s |
| `Attack1` | 34 | 31 | `false` | `Shoot(#1) @7`；`Sound(#2) @30` | **螺旋旋转**（Spiral，三连击弹幕） | 关键帧 31、Delay 合计 34（约 1.133 s）；`Shoot@7` 是弹幕发射时机，`Sound@30` 是原版逻辑复位信号 |
| `Attack2` | 40 | 40 | `false` | `Jump(#3) @7`；`Shoot(#1) @19`；`Sound(#2) @30` | **大坐**（Rings，砸地 + 内/外两圈弹幕 + 水迹） | `Jump@7` 起跳/蓄力、`Shoot@19` 落地放环、`Sound@30` 收势；`OverlayEffect` Null 5 帧（Delay 6/1/10/1/1，Y=-60→-70→-60） |
| `Attack3` | 30 | 30 | `false` | `Shoot(#1) @22` | **台球起手**（Bullet hell 入场） | 约 1.0 s；`RootAnimation Delay=40` 与 `FrameNum=30` 不一致，**以 FrameNum/图层 Delay 合计 30 为准** |
| `Attack3Loop` | 8 | 8 | `true` | 无 | **台球循环（正向）** | 8 tick ≈ 0.267 s；M5 用 `XPosition/velocity` 方向或状态选择 `Attack3Loop` / `Attack3BackLoop` |
| `Attack3BackLoop` | 8 | 8 | `true` | 无 | **台球循环（反向）** | 与 `Attack3Loop` 帧数/时序相同，方向相反 |
| `Attack3End` | 18 | 18 | `false` | 无 | **台球收尾** | 18 tick = 0.6 s，不循环 |
| `Death` | 52 | 41 | `false` | `Shoot(#1) @10`；`Explosion(#0) @51` | **击破**（死亡/爆炸演出） | 关键帧 41、Delay 合计 52（约 1.733 s）；`Explosion@51` 在死亡末尾触发爆炸表现 |
| `Descend` | 37 | 37 | `false` | `Shoot(#1) @23` | **顶部降落**（备用下落入场段） | 约 1.233 s；`OverlayEffect` Null 4 帧（Delay 5/10/5/1，Y=-260→-230→-100→-60）提供自顶部下落的位移参考 |
| `Leave` | 58 | 58 | `false` | `Shoot(#1) @24` | **挥手告别**（和平饶恕 / 飞走） | 约 1.933 s；`OverlayEffect` Null 5 帧（Delay 24/8/8/17/1，Y=-60→-60→-54→-60→-260）负责挥手后升空飞走 |

### 2.1 M5 解析器实现提示

1. **时间轴单位**：`.anm2` 为 30 FPS；`FrameNum` 与 `AtFrame` 都是 30 FPS 下的 tick，不是“关键帧数组下标”。`Appear`（40 帧/56 tick）、`Attack1`（31/34）、`Death`（41/52）必须按每帧 `Delay` 累加推进，不能直接按关键帧索引判断 `AtFrame`。
2. **循环判定**：只按 `Loop="true"` 处理 `Idle`、`Attack3Loop`、`Attack3BackLoop`；其余动画结束后按 V1 状态机回到 `Idle`。
3. **触发帧**：V1 需要弹幕/表现事件时读取 `Triggers/Trigger`；`Shoot` 对应发射弹幕时机（`Attack1@7`、`Attack2@19`、`Attack3@22`、`Descend@23`、`Leave@24`、`Death@10`），`Jump@7` 可用于大坐起跳/砸地判定，`Explosion@51` 用于击破爆炸；`Sound` 事件在原版逻辑里主要做朝向/状态复位，不等于音频播放。
4. **裁剪**：直接按 `LayerAnimation/Frame` 的 `XCrop/YCrop/Width/Height` 从 `babyplum.png` 取 64×64 区域，再应用 `XPosition/YPosition/XPivot/YPivot/XScale/YScale/Rotation`；不要预先把 512×448 大图切成 `assets/sprites/` 小图（本轮未写入 `assets/sprites/`）。
5. **数据异常处理**：`Attack3` 根动画 `Delay=40` 与 `FrameNum=30` 冲突时，以 `FrameNum` 和图层延迟合计（30）为准；所有动画的图层 `Delay` 合计都精确等于 `FrameNum`，可直接作权威时长。

---

## 3. 音效素材台账表

> 暂存目录：`assets/raw/sfx/`。**未写入** `assets/sfx/`（仍仅 `.gitkeep`）。`已核验` 表示：文件来自本机官方归档原始条目、通过真实 `RIFF`/`WAVE` 与 PCM 校验、且其绑定关系在本地 `isaac-ng.exe` 逻辑/官方 `sounds.xml` 中可核对；`待手动提取` 表示未找到可确认的 Baby Plum 专属原版音频，不写占位文件，也不拿其他 Boss/道具音效冒充。

| 槽位（`assets/raw/sfx/`） | 目标语义 | 状态 | 来源（本地官方归档 → 条目 → 原文件名） | 游戏内绑定 / 文件名线索 | 文件校验结果 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| `slam.wav` | 大坐砸地（Attack2 / Rings 放环） | **已核验** | `D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth\resources\packed\sfx.a` → 条目索引 164（0-based）→ `resources/sfx/meat jumps 1.wav` | SoundId **72** `SOUND_MEAT_JUMPS`；Baby Plum(908) 的 `Attack2` 逻辑在 `Shoot` 事件触发时调用（对应 `.anm2` `Attack2` `Shoot@19`） | `RIFF`/`WAVE` 真实头（`52 49 46 46 4A 30 00 00 57 41 56 45`）；12,370 B；**0.139751 s**；PCM 16-bit LE、单声道、44,100 Hz；峰值 1.0、RMS 0.1439（非静音）；SHA-256 `108bd895…e2400650` | 原版该处是短促肉身跳/拍击音，不是独立吼叫；同组随机变体为 `meat jumps0.wav`、`meat jumps 2.wav`，本槽按 `sounds.xml` 顺序取 `meat jumps 1.wav` |
| `spin.wav` | 旋转弹幕（Attack1 / Spiral） | **待手动提取** | —（未写入文件） | `Attack1` 仅 `Shoot@7`、`Sound@30`；908 的 `Attack1` 分支中未见 `SFXManager::Play` 或专属 spin 音频绑定（908 仅在 `Attack2` 与 `Attack3Loop/BackLoop` 分支各有直接 Play） | — | 防误用：`dogma/dogma phase 2 spin attack*.wav`（Dogma）、`finalmother/spin attack start.wav`（Mother）、`sword_spin*.wav`（道具）**均非糖梅宝宝**；如确需提示音，需人工决定是否复用已核验原版攻击音，并如实注明 |
| `bounce.wav` | 台球喷射泪弹（Attack3 循环段） | **已核验** | `...\resources\packed\sfx.a` → 条目索引 23（0-based）→ `resources/sfx/boss 2 bubbles.wav` | SoundId **185** `SOUND_BOSS2_BUBBLES`；Baby Plum(908) 在 `Attack3Loop` / `Attack3BackLoop` 循环期间每隔 1 帧播放一次（与台球弹幕循环绑定） | `RIFF`/`WAVE` 真实头（`52 49 46 46 A0 6F 00 00 57 41 56 45`）；28,584 B；**0.323583 s**；PCM 16-bit LE、单声道、44,100 Hz；峰值 0.872、RMS 0.1025（非静音）；SHA-256 `0a5d6603…bb672ff3` | 文件名来自旧通用库，但在本地 908 代码中直接绑定到 Attack3 循环；同组变体 `boss 2 bubbles 1.wav`（0.413 s） |
| `flute.wav` | 糖梅溜溜笛吹奏 | **已核验** | `...\resources\packed\repentance.a` → 条目索引 3965（0-based）→ `resources-dlc3/sfx/flute1.wav`（`afterbirthp.a` 内有同字节副本） | SoundId **479** `SOUND_FLUTE`；本地 `isaac-ng.exe` 中道具 ID **650**（Plum Flute）使用分支调用 `SFXManager::Play(0x1df=479, …)` | `RIFF`/`WAVE` 真实头（`52 49 46 46 72 DE 00 00 57 41 56 45`）；56,954 B；**0.645238 s**；PCM 16-bit LE、单声道、44,100 Hz；峰值 1.0、RMS 0.2852（非静音）；SHA-256 `6edffc47…fbd8da46` | 同组随机变体 `flute2.wav`（43,536 B、0.493 s、SHA-256 `9034d511…`）；本槽按 `sounds.xml` 顺序取 `flute1.wav`，保留原字节 |
| `bye.wav` | 和平饶恕挥手飞走（Leave） | **待手动提取** | —（未写入文件） | `Leave` 仅 `Shoot@24`；908 的 `Leave` 分支中未见 `SFXManager::Play` 或专属告别/飞走音频绑定（908 仅在 `Attack2` 与 `Attack3Loop/BackLoop` 分支各有直接 Play） | — | 防误用：`danglewhistle.wav`（413，Dangle，filelist 全小写）、`ding whistle whistle.wav`（315，旧哨声）、`cute grunt*.wav`（25）均未被 908 `Leave` 调用；需要人工决定是否保留静默或另选原版提示音 |
| `defeat.wav` | 击破 / 爆炸（Death） | **待手动提取** | —（未写入文件） | `Death` 有 `Shoot@10`、`Explosion@51`；908 的 `Death` 相关分支无直接 `SFXManager::Play`，通用引擎死亡流程未做动态逐字节验证，不能确认 Baby Plum 必定播放哪一条 | — | 本地候选（仅作解包文件名线索，未绑定确认；index/key 见 §3.1 表）：`boss explosions 0/1/2.wav`（ID 182，1.030/0.903/0.580 s，其中 2 原拼写 `boss expolsions 2.wav`）；`death burst small*.wav`（ID 30）、`death_burst_large_*.wav`（ID 28）。需人工确认采用通用 Boss 爆炸声还是留空/另录 |

> 公开来源核查备注：Wiki / 社区资料未给出 Baby Plum 专属 `spin` / `bye` / `defeat` 音频文件名；网上同名近似项 `slam fists.wav` 属 Bumbino、`spin attack start.wav` 属 Mother、`dogma phase 2 spin attack*.wav` 属 Dogma，均未采用。本轮未从第三方镜像下载任何音频，因此 `assets/raw/sfx/` 无 HTML 假文件、损坏文件或无关音效混入。

**`assets/raw/sfx/` 实际内容（仅 3 个已核验文件）**

| 文件 | 字节数 | 时长 (s) | 格式 | SHA-256（全值） |
| --- | ---: | ---: | --- | --- |
| `bounce.wav` | 28,584 | 0.323583 | RIFF/WAVE PCM S16LE 1ch 44100 Hz | `0a5d6603013d8f2db40722ec57ff01762c22dbe998c0839ef79276b9bb672ff3` |
| `flute.wav` | 56,954 | 0.645238 | RIFF/WAVE PCM S16LE 1ch 44100 Hz | `6edffc477987eb21eefb232e922cf30a99ea7f5a3b486ab1d7fcfc91fbd8da46` |
| `slam.wav` | 12,370 | 0.139751 | RIFF/WAVE PCM S16LE 1ch 44100 Hz | `108bd895a5d42f45affe5bb663b13fca7b9c321ea0adfcbe60d4a573e2400650` |

### 3.1 待手动提取槽位：官方 `ResourceExtractor.exe` 步骤、实测限制与可执行替代方案

**本机路径与归档规模**

- 提取器：`D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth\tools\ResourceExtractor\ResourceExtractor.exe`；同目录 `filelist.txt` 为文件名映射表。
- 归档目录：`D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth\resources\packed`，共 **22 个 `.a`**，合计 **1,575,085,433 B**（约 1,502.1 MiB / 1.58 GB 十进制）。其中 `sfx.a` 301 条（版本 0，基础音效）、`afterbirthp.a` 10,419 条（版本 2）、`repentance.a` 4,180 条（版本 2，Repentance DLC 归档）。

**A. 官方 `ResourceExtractor.exe` 标准步骤（只读输入、独立输出目录）**

1. 新建独立输出目录，建议至少预留 **4 GB** 可用空间（22 个 `.a` 归档本身合计约 1.5 GiB，解包输出更大），例如 `D:\isaac_unpacked`；不要指向 `assets/sfx/`，避免破坏空音效兜底验收，也不要在游戏安装目录内就地解包覆盖。
2. 打开 PowerShell，切到提取器目录后执行（官方用法为 `ResourceExtractor.exe <isaac path> <output path>`；提示 `Press ENTER to continue/exit` 时按回车）：

   ```powershell
   $src = 'D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth'
   $out = 'D:\isaac_unpacked'
   New-Item -ItemType Directory -Path $out -Force | Out-Null
   Set-Location "$src\tools\ResourceExtractor"
   .\ResourceExtractor.exe "$src" "$out"
   ```

**B. 本机实测限制（build `27665785`，务必先看再决定是否等待）**

- 仅输入 `sfx.a`、工作目录无 `filelist.txt`：stdout 报 `0 possible filenames from filelist.txt`，随后 301 条全部 `WARNING: could not determine filename for entry <hex>`，输出目录 **0 个文件**（日志：`C:\Users\87909\AppData\Local\Temp\opencode\isaac_extract\stdout.txt`）。
- 仅输入 `sfx.a`、工作目录已放 `filelist.txt`：进程以 `-1073741819`（`0xC0000005`）退出，输出目录仍是 **0 个文件**。
- 全量输入 22 个 `.a`、工作目录为提取器目录：能加载 `18992 possible filenames from filelist.txt`，但从 `repentance.a` 开始对每个条目持续输出 `WARNING: could not determine filename for entry <hex>`（stdout 4000+ 行），**运行 10 分钟输出目录仍为 0 个文件且进程持续占用 CPU**，已手动终止（日志：`C:\Users\87909\AppData\Local\Temp\opencode\isaac_extract_full\stdout.txt`）。
- 结论：官方提取器在本机 build 上**无法按文件名产出可定位的目录**（`Get-ChildItem $out -Recurse -Filter 'flute1.wav'` 找不到文件）；等待全量跑完没有意义。`sfx_decoded\000_af4e8dbd.wav` 等哈希名文件是本轮自写只读解码器的输出，**不是**官方提取器的产物。本轮未从第三方镜像下载音频，故无 403/HTML 假文件或损坏文件混入。

**C. 可执行替代方案：只读 ARCH000 定点解码（本轮实际使用，已复测）**

1. 获取只读解析脚本（第三方公开 Python 工具，只用于读取本机归档，不写入游戏目录）：`https://raw.githubusercontent.com/0xl0cal/repentogxm/main/tools/isaac_vita_halve_sfx.py`；本机临时副本：`C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py`。该脚本按上游仓库说明为 GPL-2.0-or-later，仅在本机临时目录只读使用，不随项目分发。其 `Archive.decode` 同时支持版本 0（`sfx.a`，raw XOR）与版本 2（`repentance.a`，MiniZ/存储分片）。
2. 保存脚本到任意目录后运行下列定点提取（把 `sys.path` 改成你的脚本目录；示例已在本机实测，生成字节与 `assets/raw/sfx/` 三个文件 SHA-256 完全一致）：

   ```python
   import pathlib, sys
   sys.path.insert(0, r"C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools")
   from isaac_vita_halve_sfx import Archive, key_of

   PACKED = pathlib.Path(r"D:\SteamLibrary\steamapps\common\The Binding of Isaac Rebirth\resources\packed")
   OUT = pathlib.Path(r"D:\isaac_picked_sfx")
   OUT.mkdir(parents=True, exist_ok=True)

   def pull(archive_name, entry_path, out_name):
       a = Archive(str(PACKED / archive_name))
       e = a.by_key[key_of(entry_path)]
       data = a.decode(e)
       assert data[:4] == b"RIFF" and data[8:12] == b"WAVE" and len(data) > 44
       (OUT / out_name).write_bytes(data)
       print(archive_name, e.index, f"{e.h1:08x}-{e.h2:08x}", len(data), out_name)

   pull("sfx.a", "resources/sfx/meat jumps 1.wav", "slam.wav")
   pull("sfx.a", "resources/sfx/boss 2 bubbles.wav", "bounce.wav")
   pull("repentance.a", "resources-dlc3/sfx/flute1.wav", "flute.wav")
   ```

   也可按索引直接取：`a = Archive(str(PACKED / "sfx.a")); e = a.entries[164]; data = a.decode(e)`。脚本大小写不敏感（`key_of` 会把大写转小写、反斜杠转 `/`），表中路径按归档实际拼写书写。

3. **条目索引 / 哈希线索表**（索引为 0-based；key 为归档目录里的 `h1-h2` 两个 u32；版本 0 的 `sfx.a` 同样以 `(h1,h2)` 双哈希查表，其中 `h2` 同时兼作 raw XOR 解密 key 种子）：

   | 归档 | 索引 | key（h1-h2） | 归档内路径 | 字节数 | 线索 / 用途 |
   | --- | ---: | --- | --- | ---: | --- |
   | `sfx.a` | 164 | `82f09d72-3c9c2bf9` | `resources/sfx/meat jumps 1.wav` | 12,370 | **已取为 `slam.wav`**；SoundId 72 `SOUND_MEAT_JUMPS` |
   | `sfx.a` | 165 | `8302b5f3-b2f0dbbc` | `resources/sfx/meat jumps 2.wav` | 14,122 | ID 72 随机变体 |
   | `sfx.a` | 166 | `71b40431-2ec4b67a` | `resources/sfx/meat jumps0.wav` | 11,744 | ID 72 随机变体（`sounds.xml` 中列在首位） |
   | `sfx.a` | 23 | `e17c24f3-54d712d4` | `resources/sfx/boss 2 bubbles.wav` | 28,584 | **已取为 `bounce.wav`**；SoundId 185 `SOUND_BOSS2_BUBBLES` |
   | `sfx.a` | 22 | `0b625b84-9b81a5e7` | `resources/sfx/boss 2 bubbles 1.wav` | 36,442 | ID 185 随机变体 |
   | `repentance.a` | 3965 | `563895ef-8c849bb4` | `resources-dlc3/sfx/flute1.wav` | 56,954 | **已取为 `flute.wav`**；SoundId 479 `SOUND_FLUTE` |
   | `repentance.a` | 3966 | `564aae70-4cc42a31` | `resources-dlc3/sfx/flute2.wav` | 43,536 | ID 479 随机变体 |
   | `afterbirthp.a` | 10105 | `e344b15c-7bc6b8a1` | `resources/sfx/flute1.wav` | 56,954 | 与 `repentance.a` 的 `flute1.wav` 同字节副本 |
   | `afterbirthp.a` | 10106 | `e356c9dd-a238e224` | `resources/sfx/flute2.wav` | 43,536 | 与 `repentance.a` 的 `flute2.wav` 同字节副本 |
   | `sfx.a` | 26 | `826bbd86-d66c95cf` | `resources/sfx/boss explosions 0.wav` | 90,860 | `defeat.wav` 候选（ID 182，未绑定确认） |
   | `sfx.a` | 27 | `827dd607-2d0c460c` | `resources/sfx/boss explosions 1.wav` | 79,668 | `defeat.wav` 候选（ID 182，未绑定确认） |
   | `sfx.a` | 28 | `ddd2f2e8-0cac1e27` | `resources/sfx/boss expolsions 2.wav` | 51,260 | `defeat.wav` 候选（ID 182；`expolsions` 为原归档拼写） |
   | `sfx.a` | 55 | `2ef2fecd-0bfd2c4e` | `resources/sfx/death burst small 3.wav` | 44,362 | `defeat.wav` 候选（ID 30，未绑定确认） |
   | `sfx.a` | 57 | `2ee0e64c-d5799991` | `resources/sfx/death burst small 2.wav` | 48,894 | `defeat.wav` 候选（ID 30，未绑定确认） |
   | `sfx.a` | 58 | `fcc9597a-2ccd5abf` | `resources/sfx/death burst small.wav` | 43,632 | `defeat.wav` 候选（ID 30，未绑定确认） |
   | `afterbirthp.a` | 9252 | `932302f9-7d6c72c0` | `resources/sfx/death_burst_large_0.wav` | 157,864 | `defeat.wav` 候选（ID 28，未绑定确认） |
   | `afterbirthp.a` | 9253 | `934733fb-ed8b404a` | `resources/sfx/death_burst_large_2.wav` | 117,206 | `defeat.wav` 候选（ID 28，未绑定确认） |
   | `repentance.a` | 3895 | `d22dde52-b9ff74e5` | `resources-dlc3/sfx/dogma/dogma phase 2 spin attack.wav` | 235,244 | **反例对照**：Dogma 的 spin，不是糖梅宝宝 |
   | `repentance.a` | 3957 | `beb42b26-99253e2b` | `resources-dlc3/sfx/finalmother/spin attack start.wav` | 426,028 | **反例对照**：Mother 的 spin，不是糖梅宝宝 |
   | `sfx.a` / `afterbirthp.a`（filelist 对照） | — | — | `resources/sfx/ding whistle whistle.wav`、`resources/sfx/cute grunt*.wav`、`resources/sfx/danglewhistle.wav`、`resources/sfx/sword_spin*.wav` | — | **反例对照**：旧哨声/Dangle/道具音，均非 908 `spin`/`bye` 专属绑定 |

   > 文件名大小写提示：`filelist.txt` 中 `resources/sfx/danglewhistle.wav`、`resources/sfx/dogma/dogma phase 2 spin attack*.wav` 等为全小写；Windows 下不敏感，归档路径检索用 `key_of` 会统一折叠大小写。

4. 本轮复现产物与日志位置（均在临时目录，可复核）：
   - 全量官方提取日志：`C:\Users\87909\AppData\Local\Temp\opencode\isaac_extract_full\stdout.txt`；单档官方提取日志：`...\isaac_extract\stdout.txt`
   - 只读解码产物：`...\sfx_decoded\`（`sfx.a` 301 条哈希名文件）、`...\sfx_candidates\`（候选与已核验文件按归档名前缀保存）
   - 清单代码片段复测产物：`...\manifest_snippet_test\{slam,bounce,flute}.wav`（SHA-256 与 `assets/raw/sfx/` 对应文件相同）
   - 自动校验报告：`...\babyplum_verify\verify_report.json`、`verify_report_final.json`

5. 人工选定后：仅把最终确认的文件复制到 `assets/raw/sfx/` 对应槽位；不要复制到 `assets/sfx/`，不要用空文件或静音占位；复制后确认 `RIFF`/`WAVE`、PCM 16-bit、`data` 长度非零且非静音，并回填本表状态、来源、key 与哈希。

---

## 4. 校验记录（可复核）

### 4.1 临时校验脚本实测摘要

- 脚本：`C:\Users\87909\AppData\Local\Temp\opencode\babyplum_verify\verify_assets.py`
- 命令：`python verify_assets.py --root D:\baby_plum_pet --extract-icon --json verify_report.json`
- 结果：`exit=0`
- 关键输出：
  - `babyplum.png`：PNG 真实签名；512×448；RGBA/8-bit/type 6；alpha 0..255；transparent `144931`、semi `0`、opaque `84445`；chunks `IHDR,gAMA,pHYs,tEXt,IDAT,IEND`，CRC 全通过。
  - `.anm2`：XML 可解析；FPS `30`；Version `2`；动画 11 个；`total_layer_frames = 327`；`unique_crop_rects = 54`；宽高均为 `64`；`min_crop = [0.0, 0.0]`；`max_crop_end = [512.0, 448.0]`；`crop_violations = []`；全部 Trigger 合法。
  - `plumflute.ico`：ICO type 1 / 7 层；选中层索引 `6`（256×256，offset 13,664，size 1,444，SHA-256 `9c956a36558721bbc712951745c32767e2fed608408df693d447d0fafa67b068`）；`plumflute_clean.png` 与该层载荷 `byte_identical = true`；PNG 256×256 RGBA，透明 44,736 / 半透明 0 / 不透明 20,800。
  - `assets/raw/sfx/*.wav`：3 个文件全部 `RIFF/WAVE`、PCM S16LE、单声道 44.1 kHz、时长 > 0、峰值/RMS > 0；`assets/sfx` 仅 `.gitkeep`；`assets/sprites` 仅 5 个 `.gitkeep`。
- 临时 pytest 测试文件：`C:\Users\87909\AppData\Local\Temp\opencode\babyplum_verify\test_assets.py`；运行命令：`python -m pytest -q`；结果：**7 passed**（覆盖 PNG、`.anm2` 结构/触发/越界、ICO 无损提取、WAV 真头/非零时长/非静音、目录边界、台账 token 及台账关键数字与 `verify_report.json` 精确一致）。为遵守「仅操作 `assets/raw/` 与 `assets/ASSET_MANIFEST.md`」边界，脚本与测试放在临时目录而非项目内，未向项目其他目录写入测试文件。

### 4.2 文件全量 SHA-256

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `assets/raw/babyplum.png` | 27,061 | `dd57a3190314eb33fab2fc37bb9ea88c03407cd6369c18e2ceea25ffc77a4262` |
| `assets/raw/908.000_baby plum.anm2` | 114,469 | `1ce09b0ac7be4a007659b2adacba65083003a478eb18e92a227c42a6ef678278` |
| `assets/raw/plumflute.ico` | 15,108 | `ffc6b8fc8467bea682b6d7b1421d69b1cf349a5ac9c93c271746dd83bda01d20` |
| `assets/raw/plumflute_clean.png` | 1,444 | `9c956a36558721bbc712951745c32767e2fed608408df693d447d0fafa67b068` |
| `assets/raw/sfx/slam.wav` | 12,370 | `108bd895a5d42f45affe5bb663b13fca7b9c321ea0adfcbe60d4a573e2400650` |
| `assets/raw/sfx/bounce.wav` | 28,584 | `0a5d6603013d8f2db40722ec57ff01762c22dbe998c0839ef79276b9bb672ff3` |
| `assets/raw/sfx/flute.wav` | 56,954 | `6edffc477987eb21eefb232e922cf30a99ea7f5a3b486ab1d7fcfc91fbd8da46` |

### 4.3 音效来源与归档指纹

- `sfx.a`：25,333,050 B，SHA-256 `1f66a8e6695edd332ab7b94378b0c9625deae2e04f4c95539ad5682d52a44273`
- `repentance.a`：385,003,320 B，SHA-256 `b58a2c74f49f106be54021961b5bb11a8428861e125d7430efa24ded652187ea`
- `afterbirthp.a`：635,150,462 B，SHA-256 `fbada8e484797e6100f732f86f34bdaa9909b84439babf96e718f5b46fcaeae7`
- 归档条目与提取件逐字节核对：`sfx.a` 索引 164（`meat jumps 1.wav`，key `82f09d72-3c9c2bf9`）→ `slam.wav`；`sfx.a` 索引 23（`boss 2 bubbles.wav`，key `e17c24f3-54d712d4`）→ `bounce.wav`；`repentance.a` 索引 3965（`flute1.wav`，key `563895ef-8c849bb4`）→ `flute.wav`。三者从归档重新 `decode` 的结果与 `assets/raw/sfx/` 文件 SHA-256 完全一致；复现脚本与产物见 §3.1 C（`...\manifest_snippet_test\`、`...\sfx_candidates\`）。
- 逻辑绑定核对来源（本机 `isaac-ng.exe`，Build 27665785，VA 基址 `0x400000`）：
  - Baby Plum Boss(908) 函数区间约 `0x445750–0x446c3f`：`Attack2` 分支 `0x445c73` 播放 `Attack2`，`0x445c9c` 检查 `Shoot`，`0x445cc7` 将 SoundId 置为 `0x48`(72)，`0x445cfc` 调 `SFXManager::Play`；`Attack3Loop/BackLoop` 分支 `0x445f74/0x445f7b` 选动画，`0x445fd2` 将 SoundId 置为 `0xb9`(185)，`0x446007` 调 `Play`（循环内奇偶隔帧触发）。`Attack1`/`Leave` 分支无对应 `Play` 调用。
  - 道具 650（Plum Flute）使用分支：`0x5ccd8d` 比较 `0x28a`(650)，随后 `0x5ccdb1` 将 SoundId 置为 `0x1df`(479)，`0x5ccdb6` 调用 `SFXManager::Play`。
- `sounds.xml` 映射核对：从本机 `repentance.a`（`resources-dlc3/sounds.xml`）与 `afterbirthp.a`（`resources/sounds.xml`）只读解出到 `...\sounds_xml\`；`#72` = `meat jumps0.wav` / `meat jumps 1.wav` / `meat jumps 2.wav`，`#185` = `boss 2 bubbles.wav` / `boss 2 bubbles 1.wav`，`#479` = `flute1.wav` / `flute2.wav`；`entities2.xml`（`...\rep_files\repentance.a_entities2.xml`）确认 908 `#BABY_PLUM` 使用 `908.000_baby plum.anm2`。
- 官方提取/定点解码实测日志与哈希名产物：`...\isaac_extract\stdout.txt`、`...\isaac_extract_full\stdout.txt`、`...\sfx_decoded\`、`...\manifest_snippet_test\`。

---

## 四、原版弹幕、水花与地面水迹备用素材（`assets/raw/tears/`）

> 本节为后续 M5 追加，不改动上面已验收内容。提取沿用「只读 ARCH000 定点解码」，未运行 `ResourceExtractor.exe`；仅向 `assets/raw/tears/` 写入 10 个文件并追加本节。10 个文件均与归档解码结果**逐字节一致**，未转码、未重采样、未重新编码。

### 4.0 覆盖优先级检索与染色机制结论

按 `repentance.a`（`resources-dlc3/`）> `afterbirthp.a`（`resources/`）> `afterbirth.a`（`resources/`）> `graphics.a`（`resources/`）检索，并已对全部 **22 个 `.a`**（含本地化归档及 `animations.a`）按标准/DLC/本地化前缀 key 扫描确认无其他覆盖；`animations.a` 为 LZW 单条目，不按名包含下列资源。每项都先读 `.anm2` 的 `<Spritesheet Path="..."/>`，再按精确路径取 PNG：

- `009.000_projectile.anm2`：`repentance.a` 无覆盖；命中 `afterbirthp.a #512` 与 `afterbirth.a #225`，按优先级取 **afterbirthp.a #512**；其 `<Spritesheet Path="BulletAtlas.png"/>` → `resources/gfx/BulletAtlas.png` 仅命中 `afterbirthp.a #1695`，取之。
- `1000.011_bullet poof.anm2`（当前版血泪炸裂）：`afterbirthp.a #769` 覆盖 `afterbirth.a #416`（同 key `db8cf77b-621c9140`；旧版 sheet 为 `Effects/Effect_003_BloodTear.png`，当前版改为 `BulletAtlas.png`）。
- `Effect_003_BloodTear.png`（早期血泪炸裂图集）：仅 `graphics.a #858`；被 `afterbirth.a #416` 旧版 `1000.011_bullet poof.anm2` 引用，当前 `afterbirthp.a #769` 已改用 `BulletAtlas` 中同一套 15 帧红水花（见下）。
- `1000.014_ripple poof blood.anm2`（贴地红涟漪，备选）：仅 `afterbirthp.a #780`；`<Spritesheet Path="Effects/Effect_RipplePoofBlood.png"/>` → `afterbirthp.a #1762`。
- `1000.022_creep (red).anm2`：`afterbirthp.a #798` 覆盖 `afterbirth.a #429`；`<Spritesheet Path="Effects/Effect_016_BloodPool.png"/>` → 仅 `graphics.a #873`（rep/afterbirthp/afterbirth 无同名覆盖）。
- `1000.022_creep (womb red).anm2`（可选变体）：`repentance.a #213` 覆盖 `afterbirthp.a #799`（两者解出字节相同），取 **repentance.a #213**；共用 `Effect_016_BloodPool.png`。
- `gfx/shadow.png`：仅 `graphics.a #1826`。
- 路径大小写说明：4A/4B 中的归档路径沿用 `.anm2` 的 `Spritesheet Path` 拼写（如 `BulletAtlas.png`、`Effects/Effect_003_BloodTear.png`）；`filelist.txt` 与归档 key 规范为全小写，检索通过 `key_of` 大小写不敏感匹配。

**红泪炸裂水花为何主选 `1000.011_bullet poof.anm2`**：该文件是当前覆盖层生效的 `EffectVariant.BULLET_POOF` 动画，只有一个 `Poof`：**15 帧 × 64×64**、`FrameNum=15`、逐帧 `Delay=1`（0.5 s）、FPS 30、`Loop=false`、无 Triggers、全部 Tint=255；裁剪全部落在 `BulletAtlas.png` 的红色血花区 `x=576..831, y=0..255`，画面为“红色泪珠→碎裂→飞溅/消散”的完整炸裂过程。旧版 `afterbirth.a #416` 使用 `Effect_003_BloodTear.png` 的 15 帧经逐帧对比：**Alpha 15/15 相同、所有非透明像素 RGBA 15/15 相同**（仅完全透明像素隐藏的 RGB 不同），说明两者是同一套官方红泪炸裂素材的新旧载体。`1000.014_ripple poof blood.anm2`（大/中/小 3 档贴地涟漪）保留为**备选/贴地涟漪层**，不是被否定的错误素材。

**红色地面水迹（Red Creep）染色核查（重点）**：`Effect_016_BloodPool.png` **本身自带红色**——41,427 个非透明像素的 RGB 全部恒为 `[162,10,12]`（单一颜色，非灰度、非白底），Alpha 为二值 0/255。`1000.022_creep (red).anm2` 的 Tint 在每一帧都是 `RedTint = GreenTint = BlueTint`（255→220→190→220→255，`AlphaTint=255`，`RedOffset/GreenOffset/BlueOffset=0`），只是中性明暗脉冲，**不负责把白图染红**；`(womb red)` 同样仅用中性压暗（`R=G=B` 140→110→80→110→140，约 55%→43%→31%）。所以 M5 直接按原图 `[162,10,12]` 绘制就能得到红血泊，**不会出现一滩白水迹**；若要 Womb 深色版，只需等比例压暗，不要只改红色通道。`Effect_RipplePoofBlood.png` 也自带红色 `[152,0,0]`，其 `.anm2` 全帧 Tint 均为 255。

### 表 4A：提取文件核验表（`assets/raw/tears/`，共 10 个文件）

> 5 个 PNG 的签名均为 `89 50 4E 47 0D 0A 1A 0A`，所有块 CRC 通过，`IEND` 结束且无尾随字节；IHDR 均为位深 8、颜色类型 6（RGBA）。5 个 `.anm2` 均为合法 XML 1.0，FPS 均为 30。本地目录已按 basename 扁平存放；当前生效的 `.anm2` 中 `Spritesheet Path` 到本地文件的映射见 4B 上方列表。

| 素材（本地路径） | 归档来源包与条目索引（0-based） | 分辨率 | 通道 / Alpha 统计（透明 / 半透明 / 不透明） | 自带颜色还是灰度 Tint | SHA-256 | 越界检查结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `assets/raw/tears/009.000_projectile.anm2`（敌方血泪弹） | `afterbirthp.a #512`（key `fbd41506-0d5de599`；原路径 `resources/gfx/009.000_projectile.anm2`；覆盖 `afterbirth.a #225`） | —（XML，55,730 B） | — | 帧 Tint 三通道相等（210/360/100，中性亮度脉冲），不染色相；底图 `BulletAtlas.png` 自带血红色 | `3a5da1c78063ccfc0c61e2fa30d7626203a8fdd7341d6fdb587db2f8af7ed9d8` | **0 越界**：39 动画 × 3 帧 = 117 帧，最大 `X+W=256 ≤ 1024`、`Y+H=256 ≤ 512`；`RootAnimation Delay` 与 `FrameNum` 不一致 0 条 |
| `assets/raw/tears/BulletAtlas.png`（血泪/全弹种图集） | `afterbirthp.a #1695`（key `d6349c93-4a8993ca`；`resources/gfx/BulletAtlas.png`；仅此一份） | 1024×512 | 8-bit RGBA；502,254 / 1,048 / 20,986（总 524,288）；PNG 块 `IHDR,zTXt,iCCP,iTXt,bKGD,pHYs,tIME,IDAT×3,IEND` | **自带多色图集**（43 种非透明 RGB，非灰度）；`RegularTear1–13` 区域自带红系 `[8,0,0]`/`[84,5,8]`/`[158,11,15]`/`[238,28,36]`/`[255,255,255]`，非 Tint 生成；血花区亦为红系 | `4262334468ca4eafdfc7273fabc85192ffc713691022b12708d3201059c0cb2c` | 009.000 与 1000.011 的唯一 Spritesheet；见对应行（全帧在界内） |
| `assets/raw/tears/1000.011_bullet poof.anm2`（**红泪炸裂水花·当前主选**） | `afterbirthp.a #769`（key `db8cf77b-621c9140`；`resources/gfx/1000.011_bullet poof.anm2`；覆盖 `afterbirth.a #416`） | —（XML，5,500 B） | — | 全帧 `RedTint=GreenTint=BlueTint=255`、Offset 全 0（无 Tint）；底图 `BulletAtlas.png` 自带红系 `[8,0,0]`/`[102,0,0]`/`[158,11,15]`/`[255,255,255]` | `710e60ada6deef0f7c055e28c443f7edc7c836568cf05c47988aa20fe79a6e34` | **0 越界**：1 动画 × 15 帧 = 15 帧，最大 `X+W=832 ≤ 1024`、`Y+H=256 ≤ 512`；`RootAnimation Delay=15 = FrameNum=15`，不一致 0 条 |
| `assets/raw/tears/Effect_003_BloodTear.png`（早期红泪炸裂图集 / legacy） | `graphics.a #858`（key `568babbf-434fecb2`；`resources/gfx/effects/Effect_003_BloodTear.png`；唯一来源） | 256×256 | 8-bit RGBA；63,724 / 0 / 1,812（总 65,536）；块 `IHDR,pHYs,iCCP,cHRM,IDAT,IEND` | **自带红色**：非透明像素 4 种 RGB——`[8,0,0]`×447、`[102,0,0]`×177、`[158,11,15]`×1,142、`[255,255,255]`×46（高光）；非灰度、非 Tint 生成 | `d97552cda528ee5399a4620d6c967a0740df02d554896eea1ebfda211f9017e5` | 旧版 `afterbirth.a #416` 15 帧裁剪最大 `(256,256) ≤ (256,256)`，**0 越界**；与当前 `BulletAtlas` 15 帧可见像素完全一致（alpha 15/15、可见 RGBA 15/15） |
| `assets/raw/tears/1000.014_ripple poof blood.anm2`（贴地红涟漪水花·备选） | `afterbirthp.a #780`（key `5506fe12-b538755b`；`resources/gfx/1000.014_ripple poof blood.anm2`；无更高覆盖） | —（XML，9,201 B） | — | 全部帧 `RedTint=GreenTint=BlueTint=255`、无 Offset（无 Tint）；底图自带红 `[152,0,0]` | `5b13b4659dddd17aa376c423a363a24d04fe2a5dd961fa406160077a0378b066` | **0 越界**：3 动画 × 8 帧 = 24 帧，最大 256×256 = 图集 256×256；**`RootAnimation Delay=8` 与 `FrameNum=12` 不一致 3/3 条**，M5 以 `FrameNum`/图层 Delay 合计 12 为准 |
| `assets/raw/tears/Effect_RipplePoofBlood.png`（贴地红涟漪图集） | `afterbirthp.a #1762`（key `9db6e941-84a7d65a`；`resources/gfx/effects/Effect_RipplePoofBlood.png`；仅此一份） | 256×256 | 8-bit RGBA；62,799 / 328 / 2,409（总 65,536）；块 `IHDR,gAMA,pHYs,tEXt,IDAT,IEND` | **自带红色**：全部非透明像素（含 328 个半透明）RGB 恒为 `[152,0,0]`（1 种颜色，非灰度），无需染色 | `5bd07353c0249cfdabc4454d266fb42cf3053011fcdc4ab864aa2a3efdc12363` | 涟漪 `.anm2` 唯一 Spritesheet；见上行（全帧在界内） |
| `assets/raw/tears/1000.022_creep (red).anm2`（红水迹·标准） | `afterbirthp.a #798`（key `1c3adffc-88793c7f`；`resources/gfx/1000.022_creep (red).anm2`；覆盖 `afterbirth.a #429`） | —（XML，48,878 B） | — | **底图自带红，不靠 Tint 染红**：每帧 `R=G=B` 255→220→190→220→255、`AlphaTint=255`、RGB Offset 全 0（中性明暗脉冲） | `4ab76a521929bd5408379145f1ef53df9afc4447d8a33442b05d73c733dd6b7d` | **0 越界**：24 动画 × 5 帧 = 120 帧，最大 448×192 = 图集 448×192；**`RootAnimation Delay=4` 与 `FrameNum=22` 不一致 24/24 条**，M5 以 `FrameNum`/图层 Delay 合计 22 为准 |
| `assets/raw/tears/1000.022_creep (womb red).anm2`（红水迹·Repentance/Womb 加深版，可选） | `repentance.a #213`（key `b9ea1ba4-8dc5fcf1`；`resources-dlc3/gfx/1000.022_creep (womb red).anm2`；DLC 优先，覆盖同字节的 `afterbirthp.a #799`） | —（XML，49,072 B） | — | 同一红底图；此版本仅中性压暗：`R=G=B` 140→110→80→110→140、`AlphaTint=255`、RGB Offset 全 0 | `7169b5e463ac8bcd96b03f3e10429a7be13768f65ad116af764e8315add9e56f` | **0 越界**：24 动画 × 5 帧 = 120 帧，最大 448×192 = 图集 448×192；**`RootAnimation Delay=4` 与 `FrameNum=22` 不一致 24/24 条**，以 22 为准 |
| `assets/raw/tears/Effect_016_BloodPool.png`（红水迹/血泊图集） | `graphics.a #873`（key `bd91ccb1-fb7da812`；`resources/gfx/effects/Effect_016_BloodPool.png`；唯一来源） | 448×192 | 8-bit RGBA；44,589 / 0 / 41,427（总 86,016）；块 `IHDR,pHYs,iCCP,cHRM,IDAT,IEND` | **自带红色**：全部非透明像素 RGB 恒为 `[162,10,12]`（1 种颜色，非灰度），二值 Alpha；非灰度待染底图 | `dd6c4d2dcabb4086ef6674caaef5c400b8b06b3fcdbcff2927590c7ec4bf0516` | 两个红水迹 `.anm2` 的共享 Spritesheet；见上两行（全帧在界内） |
| `assets/raw/tears/shadow.png`（地面椭圆阴影，可选） | `graphics.a #1826`（key `5657583c-7002dc25`；`resources/gfx/shadow.png`；唯一来源） | 120×49 | 8-bit RGBA；1,256 / 0 / 4,624（总 5,880）；块 `IHDR,bKGD,pHYs,tIME,iTXt,IDAT,IEND` | **自带纯黑 `[0,0,0]`、二值 Alpha**（无半透明渐变；`grayscale=true` 仅表示颜色为黑，不是待染底） | `7ff402e67914e8a45824c6a8563d47423f71b9ec03ef10f72cd642b7680b8dcd` | 静态图，无 `.anm2`；无越界项 |

### 表 4B：动画与档位映射表（全部 FPS=30）

**当前生效 `.anm2` 的本地 Spritesheet 文件名映射**（`.anm2` 内保留原相对路径，平铺到 `assets/raw/tears/` 后按 basename 对应）：

- `BulletAtlas.png` → `BulletAtlas.png`（供 `009.000_projectile.anm2`、`1000.011_bullet poof.anm2`）
- `Effects/Effect_RipplePoofBlood.png` → `Effect_RipplePoofBlood.png`（供 `1000.014_ripple poof blood.anm2`）
- `Effects/Effect_016_BloodPool.png` → `Effect_016_BloodPool.png`（供两个 `1000.022_creep*.anm2`）
- `Effect_003_BloodTear.png` 只被已覆盖的旧版 `afterbirth.a #416` 引用；当前版不使用它作为 Spritesheet，仅作为 legacy 红泪图集保留。

**红泪炸裂水花主选（`1000.011_bullet poof.anm2`，当前版 BULLET_POOF）**

| 类别 / 档位 | 本地 `.anm2` | 动画名 | FrameNum（关键帧 / Delay 合计） | FPS | Loop | Triggers | 关键裁剪 `(XCrop,YCrop,Width,Height)` → 像素包围盒 | M5 接入备注 |
| --- | --- | --- | --- | ---: | :---: | --- | --- | --- |
| 红泪炸裂水花·主选（64×64，15 帧） | `1000.011_bullet poof.anm2` | `Poof` | 15（15 帧 / 1×15 = 15） | 30 | `false` | 无 | 行 0：`(576/640/704/768, 0, 64, 64)`；行 1：`(576/640/704/768, 64, 64, 64)`；行 2：`(576/640/704/768, 128, 64, 64)`；行 3：`(576/640/704, 192, 64, 64)`（共 15 帧，不使用 `(768,192)`）；首帧有效像素 15×15 px（161 px）；不透明像素最多帧为 `(576,64)` 帧 37×43 px（294 px）；最大包围盒为 `(576,128)` 帧 57×63 px（61 px 飞溅散点） | **红泪落地炸裂主选**；15 tick=0.5 s；`XPosition=-32,YPosition=-32, XPivot=0,YPivot=0` 使 64×64 以原点居中；无 Tint；`Effect_003_BloodTear.png` 的 15 帧非透明内容与它逐帧一致（仅透明区隐藏 RGB 不同） |

**敌方红泪弹（`009.000_projectile.anm2`，`DefaultAnimation="RegularTear6"`）**：`RegularTear1–13` 共同项——`FrameNum=6`、3 个关键帧、三帧同裁剪、`Delay=2/2/2`（0.2 s）、`Loop=true`、无 Triggers；三帧 Tint 依次 `210→360→100`（R=G=B，中性亮度脉冲）；裁剪均为 32×32，下表“像素包围盒”是裁剪内非透明像素的实测外接框（非裁剪尺寸）。

| 类别 / 档位 | 本地 `.anm2` | 动画名 | FrameNum（关键帧 / Delay 合计） | FPS | Loop | Triggers | 关键裁剪 `(XCrop,YCrop,Width,Height)` → 像素包围盒（非透明像素数） | M5 接入备注 |
| --- | --- | --- | --- | ---: | :---: | --- | --- | --- |
| 红泪弹 T1（最小） | `009.000_projectile.anm2` | `RegularTear1` | 6（3 帧 / 6） | 30 | `true` | 无 | `(0,64,32,32)` → 6×6（24 px） | 招式 3 喷射的细小尾迹/稀疏微粒 |
| 红泪弹 T2 | 同上 | `RegularTear2` | 6（3 帧 / 6） | 30 | `true` | 无 | `(32,64,32,32)` → 8×8（40 px） | 招式 3 小泪；可作最小子弹 |
| 红泪弹 T3 | 同上 | `RegularTear3` | 6（3 帧 / 6） | 30 | `true` | 无 | `(64,64,32,32)` → 9×9（57 px） | 招式 3 小档 |
| 红泪弹 T4 | 同上 | `RegularTear4` | 6（3 帧 / 6） | 30 | `true` | 无 | `(96,64,32,32)` → 10×10（76 px） | 招式 3 小档/大小不匀下限 |
| 红泪弹 T5 | 同上 | `RegularTear5` | 6（3 帧 / 6） | 30 | `true` | 无 | `(128,64,32,32)` → 11×11（89 px） | 招式 3 中小档（底图含额外暗红 `[84,5,8]`） |
| 红泪弹 T6（默认动画） | 同上 | `RegularTear6` | 6（3 帧 / 6） | 30 | `true` | 无 | `(160,64,32,32)` → 12×12（96 px） | 原版 `DefaultAnimation`；M5 标准中档基线 |
| 红泪弹 T7 | 同上 | `RegularTear7` | 6（3 帧 / 6） | 30 | `true` | 无 | `(192,64,32,32)` → 13×13（121 px） | 招式 3 中档 |
| 红泪弹 T8 | 同上 | `RegularTear8` | 6（3 帧 / 6） | 30 | `true` | 无 | `(224,64,32,32)` → 15×15（157 px） | 招式 3 中档/偏大 |
| 红泪弹 T9 | 同上 | `RegularTear9` | 6（3 帧 / 6） | 30 | `true` | 无 | `(0,96,32,32)` → 17×17（221 px） | 招式 3 大档；招式 1 的备选小号规整泪 |
| 红泪弹 T10 | 同上 | `RegularTear10` | 6（3 帧 / 6） | 30 | `true` | 无 | `(32,96,32,32)` → 19×19（269 px） | **招式 1「螺旋旋转」固定主选**（饱满规整）；招式 2 内圈备选 |
| 红泪弹 T11 | 同上 | `RegularTear11` | 6（3 帧 / 6） | 30 | `true` | 无 | `(64,96,32,32)` → 21×21（333 px） | **招式 2「大坐」内圈固定主选**（饱满规整）；不再作为螺旋固定档 |
| 红泪弹 T12 | 同上 | `RegularTear12` | 6（3 帧 / 6） | 30 | `true` | 无 | `(96,96,32,32)` → 24×23（416 px） | **招式 2「大坐」外圈/强调档**，饱满规整 |
| 红泪弹 T13（最大） | 同上 | `RegularTear13` | 6（3 帧 / 6） | 30 | `true` | 无 | `(128,96,32,32)` → 26×25（482 px） | 最大档；大坐外圈或精英大泪，少用以免拥挤 |

**贴地红涟漪水花（`1000.014_ripple poof blood.anm2`，备选/第二层；3 档共同项：`FrameNum=12`、8 帧、`Delay=1/1/1/1/2/2/2/2`、`Loop=false`、无 Triggers、Tint 全 255；根 Delay=8 异常，以 12 为准）**

| 类别 / 档位 | 本地 `.anm2` | 动画名 | FrameNum（关键帧 / Delay 合计） | FPS | Loop | Triggers | 关键裁剪 `(XCrop,YCrop,Width,Height)` → 像素包围盒 | M5 接入备注 |
| --- | --- | --- | --- | ---: | :---: | --- | --- | --- |
| 贴地红涟漪·大（64×64） | `1000.014_ripple poof blood.anm2` | `Poof` | 12（8 帧 / 12） | 30 | `false` | 无 | `(0/64/128/192, 0, 64, 64)` + `(0/64/128/192, 64, 64, 64)`（共 8 帧）；首帧血滴 24×12 px；`XPivot=32, YPivot=49` | 贴地红涟漪备选/大坐主血泊上的扩散层；12 tick=0.4 s；`YPivot=49` 贴地锚点 |
| 贴地红涟漪·中（48×48） | 同上 | `Poof_Small` | 12（8 帧 / 12） | 30 | `false` | 无 | `(0/48/96/144,128,48,48)` + `(0/48/96/144,176,48,48)`；首帧 18×10 px；`XPivot=24, YPivot=36` | 普通泪弹落点备选/涟漪第二层；12 tick=0.4 s |
| 贴地红涟漪·小（32×32） | 同上 | `Poof_Tiny` | 12（8 帧 / 12） | 30 | `false` | 无 | `(192,128,32,32),(224,128,32,32),(192,160,32,32),(224,160,32,32),(192,192,32,32),(224,192,32,32),(192,224,32,32),(224,224,32,32)`；首帧 12×7 px；`XPivot=16, YPivot=24` | 密集小泪/远距离微水花备选；12 tick=0.4 s |

**红色地面水迹（`1000.022_creep (red).anm2`，标准；24 个动画共同项：`FrameNum=22`、5 关键帧、`Delay=6/4/5/6/1`、`Loop=true`、无 Triggers、根 Delay=4 异常以 22 为准；Tint `R=G=B` 255→220→190→220→255 仅中性明暗脉冲）**

| 类别 / 档位 | 本地 `.anm2` | 动画名 | FrameNum（关键帧 / Delay 合计） | FPS | Loop | Triggers | 关键裁剪 `(XCrop,YCrop,Width,Height)` → 首帧包围盒 | M5 接入备注 |
| --- | --- | --- | --- | ---: | :---: | --- | --- | --- |
| 红水迹·最小（6 变体） | `1000.022_creep (red).anm2` | `SmallBlood01`…`SmallBlood06` | 22（5 帧 / 22） | 30 | `true` | 无 | 32×32：`(0,96),(32,96),(0,128),(32,128),(0,160),(32,160)`；首帧约 19–23×18–22 px | 小血滴/大坐水泊外圈点缀；`YPivot=16`、`XPosition=16` 居中；循环 22 tick≈0.733 s |
| 红水迹·中（6 变体） | 同上 | `Blood01`…`Blood06` | 22（5 帧 / 22） | 30 | `true` | 无 | 32×32：`(0,0),(32,0),(0,32),(32,32),(0,64),(32,64)`；首帧约 **24–28×23–28 px**（27×26、28×27、28×28、27×28、27×23、24×25） | 通用红水迹循环；多实例错开动画可铺成水泊 |
| 红水迹·大（6 变体） | 同上 | `BigBlood01`…`BigBlood06` | 22（5 帧 / 22） | 30 | `true` | 无 | 48×48：`(64,0),(112,0),(64,48),(112,48),(64,96),(112,96)`；首帧约 38–46×37–45 px | 大坐脚下血泊主体；`YPivot=24`、`XPosition=24` |
| 红水迹·最大（6 变体） | 同上 | `BiggestBlood01`…`BiggestBlood06` | 22（5 帧 / 22） | 30 | `true` | 无 | 96×96：`(160,0),(256,0),(160,96),(256,96),(352,0),(352,96)`；首帧约 83–90×73–87 px | 大坐主血泊近景；按整数倍或最近邻缩放，避免平滑毛边；`YPivot=48`、`XPosition=48` |
| 红水迹·Womb 加深版（可选） | `1000.022_creep (womb red).anm2`（repentance.a #213） | 同 24 个动画（`SmallBlood01–06` / `Blood01–06` / `BigBlood01–06` / `BiggestBlood01–06`） | 22（5 帧 / 22） | 30 | `true` | 无 | 与 `(red)` 完全相同；首帧包围盒同左 | Repentance 覆盖版；仅把同一红底图中性压暗（140→110→80→110→140）；M5 默认用 `(red)`，想偏暗红/腐朽地板风格时替换 |

- 两个 `1000.022_creep*.anm2` 的 24 个动画都是“5 关键帧、Delay 6/4/5/6/1、`FrameNum=22`、`Loop=true`、无 Triggers”；**RootAnimation Delay 均为 4（24/24 不一致）**，M5 必须按 `FrameNum`/图层 Delay 合计 22 计时。
- `shadow.png` 为静态 120×49 纯黑椭圆遮罩，无 `.anm2`；M5 可在宠物脚底按需缩放/设透明度（建议最近邻整数倍），不需要 Tint 数据。
- 同文件 `009.000_projectile.anm2` 还含 `DogmaTear1–13`、`DogmaElectricTear1–13`（合计 26 个 Dogma 专属非血泪动画，引用 `BulletAtlas` 的 y=128/160/192/224 行，白/蓝/绿调，不是红泪）；M5 只使用 `RegularTear1–13`，不要误用这两组。

### 4.1 未定位、检索后未采用与备用线索（如实标注）

| 检索线索 | 结论 | 证据 / 原因 |
| --- | --- | --- |
| `009.000_projectile.anm2` 内置 `Poof` / `Move` | **未定位（文件内不存在）** | 该 `afterbirthp.a #512` 文件 39 个动画全部为 `RegularTear1–13`、`DogmaTear1–13`、`DogmaElectricTear1–13`，无 `Poof` / `Move`；红泪炸裂已由当前 `1000.011_bullet poof.anm2` 主选 + `1000.014_ripple poof blood.anm2` 备选覆盖 |
| `1000.012_tear poofa / poof_small / poof_verysmall / poofa_notear`、`1000.013_tear poofb` | 已定位但**不是红泪**，未采用 | `1000.012_tear poofa`（afterbirthp.a #770）、`poof_small`（#772）、`1000.013_tear poofb`（#778）引用 `BulletAtlas.png` 的 y=256..511 蓝色水花区（64×64 格）；`poof_verysmall`（#773）例外，引用 `(448/480/512/544,192/224,32,32)` 即 **y=192..255**，像素全为淡蓝白 `[185,207,252]`；`poofa_notear`（#771）→ `Effect_015_TearPoofNoTear.png`（afterbirthp.a #1723，256×256）仅 58 个不透明像素，RGB 恒为 `[185,207,252]`。它们都是蓝白玩家泪，不是红泪 |
| `effect_015_tearpoof`（历史简称，无同名精确文件） | 已定位到 `Effect_015_TearPoof*` 家族，**均非红**，未采用 | 归档 / `filelist.txt` 中没有 `effect_015_tearpoof.anm2` 或 `effect_015_tearpoof.png` 这种精确名。实际存在：`Effect_015_TearPoofNoTear.png`（afterbirthp.a #1723，淡蓝白 `[185,207,252]`，58 个不透明像素）；旧版图集 `graphics.a #869–872`：`Effect_015_TearPoofA.png`（4 色 `[8,0,0]/[132,171,249]/[185,207,252]/[255,255,255]`，1,812 不透明）、`Effect_015_TearPoofB.png`（5 色，1,893 不透明）、`Effect_015_TearPoof_Small.png`（4 色，377 不透明）、`Effect_015_TearPoof_VerySmall.png`（128×64，仅 `[185,207,252]`，102 不透明）——均蓝白/深色描边、非红；旧 `afterbirth.a #417–420` 的 1000.012/013 引用这组旧图集，当前 `afterbirthp.a #770–#778` 已覆盖为 `BulletAtlas.png` / `NoTear.png` |
| `effect_003_bloodtear`（`Effect_003_BloodTear` 家族） | **已定位并提取红泪主素材**；Hush/Static 变体非红未采用 | ① 红色图集 `Effect_003_BloodTear.png` 在 `graphics.a #858`（256×256，自带红 4 色，见 4A）；② 旧版 `resources/gfx/1000.011_bullet poof.anm2` 在 `afterbirth.a #416`（key `db8cf77b-621c9140`）引用 `Effects/Effect_003_BloodTear.png`，单动画 `Poof` 15 帧；当前覆盖版 `afterbirthp.a #769` 改用 `BulletAtlas.png`，两者 15 帧 Alpha 与可见 RGBA 完全相同，故**采用当前 1000.011 为主选并保留红图集作 legacy**；③ 同族非红变体：`1000.102_bullet poof_hush.anm2`（afterbirth.a #491 / afterbirthp.a #873，key `9c138053-5d45a454`）→ `Effect_003_BloodTear_Hush.png`（afterbirth.a #660，4 色灰度 `[44,44,44]/[84,84,84]/[111,111,111]/[255,255,255]`，非红）；`1000.011_bullet poof static.anm2`（afterbirthp.a #768 key `a9b41aa3-9b19cec2` / repentance.a #206 key `05152776-78c736bb`）→ `Effect_003_BloodTearStatic.png`（afterbirthp.a #1714 / repentance.a #1697，同字节 5,457 B，RGB `[0,0,107]/[0,0,255]/[8,0,0]/[255,255,255]` 蓝白黑，非红） |
| `1000.016_poof02_b_blood` / `_c_blood` / `_bloodcloud` | 已定位、**非本次落地水花主选**，未提取 | 它们是 Poof2（EffectVariant 16）的 Large Blood Poof / Blood Cloud 血液子类型（afterbirthp.a #787/#790/#788，图集 #1719/#1722/#1720；均为自带红色的大范围血雾/血花）。若 M5 后续需要大范围血雾可再定点提取；本次主水花用更贴地的红泪炸裂 `1000.011_bullet poof`（并保留贴地涟漪 `1000.014_ripple poof blood` 备选） |
| `1000.007_blood splat`（EffectVariant 7 BLOOD_SPLAT） | 已定位、非落地水花，未提取 | 其 sheet 为 `effects/Effect_032_BloodStains.png`（afterbirthp.a #764 → graphics.a #882），是地面血迹贴花，不是血泪落地动态水花 |
| `gfx/shadow.png` | **已定位并提取（可选）** | `graphics.a #1826`，见 4A；全归档仅此一份，无 `.anm2` |

### 4.2 本节校验记录（临时脚本，全部位于 `%TEMP%`）

- 脚本：`C:\Users\87909\AppData\Local\Temp\opencode\tears_verify\verify_tears.py`（复用 `...\isaac_tools\isaac_vita_halve_sfx.py` 的只读 `Archive.decode`）
- 提取 + 校验命令：`python verify_tears.py --extract --json tears_verify_report.json` → **exit 0**；报告：`...\tears_verify\tears_verify_report.json`
- 实测结果：
  - 已扫描全部 **22 个 `.a`**（含本地化归档），无遗漏覆盖；`assets/raw/tears/` 恰为 **10 个文件**（5 PNG + 5 `.anm2`），全部与归档条目 `decode` 字节逐字节一致；未写入其他目录。
  - PNG：5/5 真实 PNG 签名、块 CRC 全通过、IHDR 8-bit RGBA；Alpha 统计与 4A 表逐项一致；`BulletAtlas` 43 种非透明 RGB；`Effect_003_BloodTear` 4 种红系 RGB；`Effect_RipplePoofBlood` RGB 恒 `[152,0,0]`；`Effect_016_BloodPool` RGB 恒 `[162,10,12]`；`shadow` 纯黑二值 Alpha。
  - `.anm2`：5/5 XML 可解析、FPS=30；`009.000` 39 动画/117 帧、`1000.011_bullet poof` 1 动画/15 帧、`1000.014_ripple...` 3 动画/24 帧、两个 `1000.022_creep*` 各 24 动画/120 帧；**全部裁剪越界 0 条**（最大边界：009→256×256 ≤ 1024×512；1000.011→832×256 ≤ 1024×512；ripple→256×256 ≤ 256×256；creep→448×192 ≤ 448×192）；`009.000` 与 `1000.011` 根 Delay 与 FrameNum 一致（异常 0 条），`ripple blood` 根 Delay 8≠12 共 3/3 条，两个 creep 根 Delay 4≠22 各 24/24 条，均已记录并以 `FrameNum`/图层 Delay 合计为准。
  - 新旧交叉核验：旧 `afterbirth.a #416`（`1000.011_bullet poof.anm2` + `Effect_003_BloodTear.png`）与新 `afterbirthp.a #769`（`1000.011_bullet poof.anm2` + `BulletAtlas.png`）15 帧对比：**Alpha 15/15 相同、非透明像素 RGBA 15/15 相同**；仅完全透明像素隐藏的 RGB 不同。
- 临时 pytest：`C:\Users\87909\AppData\Local\Temp\opencode\tears_verify\test_tears.py`；`python -m pytest -q` → **9 passed**（覆盖字节同源、PNG/CRC/Alpha、颜色/Tint、泪弹 13 档、主水花 15 帧与 legacy 等价、贴地涟漪/水迹结构、根 Delay 异常、22 档覆盖扫描、目录边界与本节台账一致性）。
- 边界：第四章相关操作仅向 `assets/raw/tears/` 写入 10 个文件并更新 `assets/ASSET_MANIFEST.md` 第四章；未读取/修改 `src/`、`main.js`、`preload.js`、`index.html`、`data/`、`tests/`、`PROJECT_PLAN.md`、`ARCHITECTURE.md`；`assets/sfx/` 仍仅 `.gitkeep`，`assets/sprites/` 仍仅 5 个 `.gitkeep`；未执行任何 Git 操作，项目内无临时 `.py` / `.json` 残留。

### 4.3 白色与紫色泪弹变体实查（`assets/raw/tears/variants/`）

> 本节为后台并行素材任务完成后的追加实查记录（不改动 4.0–4.2 与 `assets/raw/tears/` 根部 10 个文件）。素材位于 `assets/raw/tears/variants/`：**8 个原始文件**（4 PNG + 4 `.anm2`）+ 机器可读清单 `tear_variants_assets.json`（`schema_version: 1`；含 6 槽位 `slot_summary`、逐文件 SHA-256、`verification` 与 `baseline_existing_root`）。沿用只读 ARCH000 解码，扫描全部 **21 个可解码归档**（22 个 `.a` 去除 version 1 LZW 的 `config.a`），未运行 `ResourceExtractor.exe`、未执行 Git 操作；8 个文件均与归档解码逐字节一致，根部既有 10 个文件保持未动。结论先行：**白色（Delirium 向）三件套全部命中原版纯灰阶素材；紫色（Fruity Plum 向）全归档无独立 PNG，确认采用「原版 Hush 纯灰阶图集 + 运行时/离屏紫染色」方案**。

#### 表 4C：白色 / 紫色 × 泪弹三件套 6 槽位实查汇总

| 色系 · 槽位 | 实查结论 | 采用的原版文件（归档来源） | 关键实测与接入约束 |
| --- | --- | --- | --- |
| **white · 泪弹**（tear） | **命中**（独立原版 PNG + 独立 `.anm2`，纯灰阶） | `hushbullets.png`（`afterbirthp.a #7786`，256×64，8-bit RGBA，75 个灰阶，透明/半透明/不透明 = 9,633 / 4,370 / 2,381）+ `009.006_hush projectile.anm2`（`afterbirthp.a #518`，17,671 B，覆盖 `afterbirth.a #230`） | 13 档 `RegularTear1..13`，每档 3 关键帧、`FrameNum=6`、32×32、`Delay 2/2/2`、`Loop=true`、`pivot(16,16)`；裁剪 x=0..224 步长 32、y=0（1–8 档）/ y=32（9–13 档），即红泪 `009.000` 整体上移 64px；逻辑帧布局与红泪兼容但**非整图集热替换**（需换 `hushbullets.png` + 独立裁剪表，且不含红泪的 26 个 Dogma 动画）；**三帧 Tint 为 `255→360→130`（R=G=B），360 超出 255，渲染层必须钳位至 `[0,255]`**（即 255）；0 越界 / 0 延迟偏差 / 无 Triggers |
| **white · 水花**（poof） | **命中**（独立原版 PNG + 独立 `.anm2`，纯灰阶） | `Effect_003_BloodTear_Hush.png`（`afterbirth.a #660`，5,090 B，256×256，4 灰阶 `[44,44,44]/[84,84,84]/[111,111,111]/[255,255,255]`，1,812 不透明 / 0 半透明）+ `1000.102_bullet poof_hush.anm2`（`afterbirthp.a #873`，5,182 B，覆盖 `afterbirth.a #491`） | 单动画 `Poof`：15 帧 × 64×64、`FrameNum=15`、`15×Delay 1.0`、`Loop=false`、pos(-32,-32)、pivot(0,0)、全帧 Tint 255 / Offset 0；与当前红水花（`BulletAtlas.png`）逻辑帧布局一致（裁剪 x=0..192 步长 64、y=0..192，对当前 `BulletAtlas` 红水花区 x 偏移 -576），与旧版 `Effect_003_BloodTear.png` 256×256 的 15 格裁剪表逐帧完全相同；0 越界 / 0 延迟偏差 |
| **white · 脚下渍**（stain） | **命中两类原版素材**：牛奶渍静态 Puddle + 白 Creep（需 `Tint=0 + RGB Offset`） | ① 牛奶渍：`1000.090_puddle milk.anm2`（`afterbirthp.a #863`，1,205 B，覆盖 `afterbirth.a #481`）+ `Familiar_436_Milk.png`（`afterbirthp.a #7245`，128×128）；② 白 Creep：`1000.025_creep (white).anm2`（`afterbirthp.a #803`，48,886 B，覆盖 `afterbirth.a #432`）+ 共用 `Effect_016_BloodPool.png`（`graphics.a #873`，448×192，与根部红血泊同字节） | ① `Puddle` 1 帧、`FrameNum=1`、`Loop=true`、pos(-48,-48)，裁剪 `(32,32,96,96)` 为 2,821 个不透明像素的纯白 `(255,255,255)`（bbox 81×47），0 越界 / 0 延迟偏差；96×96 与 `BiggestBlood` 同大，但静态单帧与红 creep 24 动画不同构。② 白 Creep 24 动画（`SmallBlood01–06` / `Blood01–06` / `BigBlood01–06` / `BiggestBlood01–06`）× 5 帧 = 120 帧，`FrameNum=22`、`Delay 6/4/5/6/1`、`Loop=true`，裁剪/位置/枢轴与红 creep 完全同构；底图仍是红色血泊，**必须 `Tint=(0,0,0,255)` + RGB Offset 255/240/225/240/255 才显白**（官方 `SmallBlood04` 首尾帧 Tint 的 G/B=255 小异常已记录）；**`RootAnimation Delay=4` vs `FrameNum=22` 共 24/24 条，沿用“忽略根延迟、以 `FrameNum`/图层 Delay 合计 22 为准”规则**；0 越界 / 图层偏差 0 |
| **purple · 泪弹 / 水花 / 脚下渍** | **全归档无独立紫色 PNG / `.anm2`（3 槽位 `hit=false`）** | 无独立紫色素材；确认采用**原版“Hush 纯灰阶图集 + 运行时/离屏紫染色”方案**（`reuse_white_base_coloring=true`） | 21 个可解码归档全名称 + 16 前缀检索 0 命中；近似色均非紫：`eraser_tears.png` 粉紫 4 帧、`dark_matter_tears.png` 暗灰、`tears_multidimensional.png` 黑白描边、`Effect_015_TearPoof*` 浅蓝白、`1000.011_bullet poof static` 蓝白、creep 仅有 red / womb red / green / yellow / white / black / holy water / powder / static 与 milk / colostomia puddle。紫泪复用 `hushbullets.png` + `009.006_hush projectile.anm2`（100% 灰阶，乘紫色 Tint 即得 13 档 × 3 帧紫泪，无需新裁剪表）；紫水花复用 `Effect_003_BloodTear_Hush.png` + `1000.102_bullet poof_hush.anm2`（4 灰阶含 255 白高光，乘紫色 Tint 得 15 帧 × 64×64）；紫脚下渍复用牛奶渍裁剪 `(32,32,96,96)` 乘紫色 Tint（静态），或按白 creep 官方 `Tint=0 + RGB Offset` 机制改为紫色 Offset（24 动画同构） |

#### 表 4D：`assets/raw/tears/variants/` 8 个原始文件核验（4 PNG 均 8-bit RGBA、签名与全部块 CRC 通过；4 `.anm2` 均 XML 合法、裁剪 0 越界）

| 文件（`assets/raw/tears/variants/`） | 角色 | 归档来源（0-based 索引 / key / 原路径） | 大小 | SHA-256 |
| --- | --- | --- | ---: | --- |
| `009.006_hush projectile.anm2` | white · tear 动画 | `afterbirthp.a #518`（`8e6470e4-75e314fb`；`resources/gfx/009.006_hush projectile.anm2`） | 17,671 B | `3d76a1d784e2a31859e803e18e894d6acb460a094030632fce30226260bcc420` |
| `hushbullets.png` | white · tear 图集（256×64） | `afterbirthp.a #7786`（`3665fc29-4ae50284`；`resources/gfx/hushbullets.png`） | 9,487 B | `a8ad97e1df86e9ed374b735e8e8f670bb8ea425a7ccd224ee4ee46e94cedd241` |
| `1000.102_bullet poof_hush.anm2` | white · poof 动画 | `afterbirthp.a #873`（`9c138053-5d45a454`；`resources/gfx/1000.102_bullet poof_hush.anm2`） | 5,182 B | `fa8f0d816226db7fcfa22455b2d86b55daf12b3b8c4fa9e8b834a8bef0e51b0a` |
| `Effect_003_BloodTear_Hush.png` | white · poof 图集（256×256） | `afterbirth.a #660`（`ed257ef6-fa3df86d`；`resources/gfx/effects/Effect_003_BloodTear_Hush.png`） | 5,090 B | `0139aedc3b8d5f8f26a7c502538c8db1ab2fd54928a8d227309f42b06aaf1af9` |
| `1000.090_puddle milk.anm2` | white · stain 静态牛奶渍动画 | `afterbirthp.a #863`（`8e2bb411-30808ecc`；`resources/gfx/1000.090_puddle milk.anm2`） | 1,205 B | `135f9cbab243bed198ed84cd369a21ee44d234495fe53a04e2be40df4e260e82` |
| `Familiar_436_Milk.png` | white · stain 牛奶渍图集（128×128） | `afterbirthp.a #7245`（`cdffcdb7-0bdf99c0`；`resources/gfx/familiar/Familiar_436_Milk.png`） | 3,799 B | `a79621c0611d66a2af2de728378ed875eec0f652fd36ce37f1f7f808ceb8262f` |
| `1000.025_creep (white).anm2` | white · stain 白 Creep 动画 | `afterbirthp.a #803`（`a225ada5-bca24832`；`resources/gfx/1000.025_creep (white).anm2`） | 48,886 B | `8ee564a6f550a86b66d09f4f46bdb3f4a3594eef2df008da8320551b88e1fe2d` |
| `Effect_016_BloodPool.png` | white · stain 白 Creep 共享图集（448×192） | `graphics.a #873`（`bd91ccb1-fb7da812`；`resources/gfx/effects/Effect_016_BloodPool.png`） | 8,231 B | `dd6c4d2dcabb4086ef6674caaef5c400b8b06b3fcdbcff2927590c7ec4bf0516` |

- 清单校验摘要（`tear_variants_assets.json` → `verification`）：`selected_files_count=8`（4 PNG + 4 `.anm2`）、`every_selected_crop_violations=0`、`every_selected_layer_delay_mismatches=0`；`root_delay_mismatch_anm2_files` 仅 `1000.025_creep (white).anm2`（`root_delay_mismatch_counts`：`009.006` 0、`1000.102` 0、`1000.090` 0、`1000.025` 24）。`baseline_existing_root` 记录根部既有 10 个文件（表 4A）的 SHA-256 保持未变。
- 接入要点：`white` 泪弹用 `hushbullets.png` + `009.006_hush projectile.anm2`（**Tint 360 必须钳位到 `[0,255]`**）；`white` 水花用 `Effect_003_BloodTear_Hush.png` + `1000.102_bullet poof_hush.anm2`（独立 256×256 裁剪表，x 偏移 -576 对应 `BulletAtlas` 红水花区）；`white` 脚下渍用 `Effect_016_BloodPool.png` + `1000.025_creep (white).anm2`（`Tint=0` + RGB Offset 255/240/225/240/255，**忽略根 Delay=4，以 `FrameNum`/图层 22 为准**）；`purple` 三件套复用同一套原版纯灰阶底图按紫色 Tint 运行时/离屏着色（不新增归档不存在的紫色素材）。

---

## 五、换肤与衍生形态备用素材（`assets/raw/skins/`）

> 本节为 M5/V2 换肤与图鉴备用素材追加，不改动前文。仅向 `assets/raw/skins/` 写入 5 个文件并追加本节；沿用「只读 ARCH000 定点解码」，未转码/未重采样，未运行 `ResourceExtractor.exe`，未执行 Git 操作。已扫描全部 **22 个 `.a`**：5 个文件的最高优先级命中均在 `repentance.a`，且与 `afterbirthp.a` 对应条目解出字节相同（按 DLC 优先级取 `repentance.a`）。

### 5.0 定位与关键结论

- **Delirium 幻化糖梅宝宝（Boss）**：`repentance.a #666`（原路径 `resources-dlc3/gfx/bosses/afterbirthplus/deliriumforms/repentance/babyplum.png`；`afterbirthp.a #1500` 同字节被覆盖）；**归档中不存在 Delirium 糖梅宝宝独立 `.anm2`**（`deliriumforms` 下无 plum `.anm2`，`412.000_delirium.anm2` 只引用 `Bosses/AfterbirthPlus/Boss_Delirium.png` 且全文无 `babyplum`/`deliriumforms` 引用）。该贴图与 `assets/raw/babyplum.png` 同为 **512×448**，可直接套用 `assets/raw/908.000_baby plum.anm2` 全部 327 帧，**越界 0 条**，可直接作为原版 `.anm2` 的无缝热换肤贴图（详见 5.1）。
- **甜甜糖梅宝（Fruity Plum 跟班）**：实体脚本为 `repentance.a #59` 的 `003.225_fruity plum.anm2`（`entities2.xml` 中 `anm2path="003.225_fruity plum.anm2" name="Fruity Plum" variant="225"`）；读取其 `<Spritesheet Path="familiar/familiar_fruityplum.png"/>` → 精确提取 `repentance.a #1821` 的 `familiar/familiar_fruityplum.png`（128×128）。脚本 FPS=30、**7 个动画 / 100 帧**、全部单帧 **32×32**、越界 0、时长偏差 0；仅含 `Fly`、正向/反向两套 `AttackStart`/`AttackLoop`/`AttackEnd`（`AttackBack*`），**没有大坐、螺旋、挥手告别、顶部降落、击破等 Boss 动作**，不能直接套用 Boss 状态机，建议做“轻量迷你皮肤模式”或 V2 伴生小跟班。
- **道具 ID 纠正（以本机官方 `items.xml` 为准）**：`repentance.a` 的 `resources-dlc3/items.xml` 明确写着 `<familiar id="649" achievement="409" gfx="Collectibles_649_FruityPlum.png" name="#FRUITY_PLUM_NAME" .../>`，因此**甜甜糖梅宝（Fruity Plum）实际道具 ID 为 649**，不是 651；`id="650"` 是 `PlumFlute`（糖梅溜溜笛）；`id="651"` 是 `Collectibles_651_StarOfBethlehem.png`（`#STAR_OF_BETHLEHEM_NAME`，Star of Bethlehem）。已提取真实的 `collectibles_649_fruityplum.png`（32×32 图标）；未拿 651 的 Star of Bethlehem 图标充数。
- **额外顺查（有则列明）**：
  - 找到并提取 1 个相关的官方变体贴图：**Delirium 幻化甜甜糖梅宝跟班** `resources-dlc3/gfx/familiar/delirium/familiar/familiar_fruityplum.png`（`repentance.a #1812`，`afterbirthp.a #7285` 同字节），保存为 `assets/raw/skins/delirium/familiar_fruityplum.png`（128×128，与普通跟班图集同布局，白/粉+黄眼配色，可与 `003.225_fruity plum.anm2` 配对做幻化换色，属可选延伸，不是 Boss 糖梅宝宝独立皮肤）。
  - **无**冠军色专属 `plum` 贴图、**无**联机专属 `plum` 贴图、**无**其他彩蛋/特殊皮肤 `plum` 独立贴图。
  - 仅相关但非换肤贴图、未提取：`collectibles_650_plumflute.png`（糖梅溜溜笛道具图标）、`gfx/backdrop/plum_hint.png`（未使用提示背景）、`gfx/familiar/wisps/plum.png`（Book of Virtues 灵火）、`ui/boss/portrait_908.0_babyplum.png` 与 `ui/boss/bossname_babyplum.png`（含本地化 bossname）、`ui/achievement/achievement_fruityplum.png` / `achievement_plumflute.png`（UI/成就图）。
  - `908.000_derpy plum.anm2`（`repentance.a #476`，9 个动画：`Appear`/`Idle`/`Attack1`/`Attack2`/`Attack3`/`Attack3Loop`/`Attack3BackLoop`/`Attack3End`/`Death`；`afterbirthp.a #1310` 同字节 81,397 B）是未使用动画，其 `<Spritesheet Path="bosses/repentance/derpyplum.png"/>` 在归档/`filelist.txt` 中均不存在对应贴图，无可用皮肤素材，未提取。
  - 另核查：`entities2.xml` 中 `Baby Plum (familiar)`（variant 224）复用 `908.000_baby plum.anm2`，无新贴图；`achievement_fruityplum.png` / `achievement_plumflute.png` 同样存在本地化版本（仅成就 UI，不是皮肤）；`908.000_baby plum.anm2` 的 Boss 本体仍以 `gfx/bosses/repentance/babyplum.png` 为唯一原始图集。

### 表 5A：换肤素材核验表（`assets/raw/skins/`，共 5 个文件）

> 4 个 PNG 的签名均为 `89 50 4E 47 0D 0A 1A 0A`，全部块 CRC 通过，`IEND` 结束且无尾随字节，IHDR 位深 8、颜色类型 6（RGBA）。`.anm2` 为合法 XML、FPS=30。全部文件未转码、未重采样。

| 形态名 | 归档包与条目索引（0-based，含 key） | 本地路径 | 分辨率 | 通道 / Alpha 统计（透明 / 半透明 / 不透明） | SHA-256 | 越界检查结果 |
| --- | --- | --- | --- | --- | --- | --- |
| Delirium 幻化糖梅宝宝（Boss 换肤图集） | `repentance.a #666`（key `aa1b2626-a89f3277`；原路径 `resources-dlc3/gfx/bosses/afterbirthplus/deliriumforms/repentance/babyplum.png`；`afterbirthp.a #1500` 同字节被覆盖） | `assets/raw/skins/delirium/babyplum.png` | **512×448** | 8-bit RGBA；144,942 / 0 / 84,434（总 229,376）；Alpha 二值；5 色 `[0,0,0]`/`[136,104,101]`/`[219,200,198]`/`[255,242,0]`/`[255,255,255]`；块 `IHDR,sRGB,gAMA,pHYs,IDAT,IEND` | `c0b6dbf58ebde6a6be4bba9019cbcdaf7d1d23df9d0184fc3a7ab3f37926bfb0` | **0 越界**：套用 `908.000_baby plum.anm2` 全部 327 帧，最大裁剪终点 512×448 = 图集 512×448；无 `.anm2` 时长项（纯 PNG） |
| Delirium 幻化甜甜糖梅宝跟班（额外顺查，可选） | `repentance.a #1812`（key `77ca4340-8f8ea483`；原路径 `resources-dlc3/gfx/familiar/delirium/familiar/familiar_fruityplum.png`；`afterbirthp.a #7285` 同字节被覆盖） | `assets/raw/skins/delirium/familiar_fruityplum.png` | 128×128 | 8-bit RGBA；12,824 / 0 / 3,560（总 16,384）；Alpha 二值；7 色 `[8,0,0]`/`[94,88,0]`/`[142,108,108]`/`[222,167,167]`/`[255,255,0]`/`[255,255,254]`/`[255,255,255]`；块 `IHDR,gAMA,pHYs,tEXt,IDAT,IEND` | `c1e4c927b509eb32b58660621a35be241872788d1254b5d8a7fe7516296ba9fc` | 无独立 `.anm2`；按普通跟班 `003.225` 的 100 帧裁剪套用最大 128×96 ≤ 128×128，**0 越界** |
| 甜甜糖梅宝跟班动画脚本 | `repentance.a #59`（key `0fe4e2cc-7733d54d`；原路径 `resources-dlc3/gfx/003.225_fruity plum.anm2`；`afterbirthp.a #288` 同字节被覆盖） | `assets/raw/skins/fruity_plum/003.225_fruity plum.anm2` | —（XML，34,732 B） | — | `3afad3fc5b3129edec74be3d28d6a7107729ab30e965218a33e3c9489e46f9ac` | **0 越界**：7 动画 / 100 帧，最大裁剪终点 128×96 ≤ 图集 128×128；全部 `FrameNum` = 图层 Delay 合计 = 根 Delay 合计（偏差 0 条）；2 条 Trigger 均 `AtFrame=10 < FrameNum=18` |
| 甜甜糖梅宝跟班图集 | `repentance.a #1821`（key `0c547be2-495ca8b3`；原路径 `resources-dlc3/gfx/familiar/familiar_fruityplum.png`；`afterbirthp.a #7333` 同字节被覆盖） | `assets/raw/skins/fruity_plum/familiar_fruityplum.png` | 128×128 | 8-bit RGBA；12,824 / 0 / 3,560（总 16,384）；Alpha 二值；6 色 `[8,0,0]`/`[137,137,137]`/`[160,75,216]`/`[181,127,216]`/`[188,188,188]`/`[255,255,255]`；块 `IHDR,sRGB,gAMA,pHYs,tEXt,IDAT,IEND` | `8fbd2e1a1f609efa0b4f10eb645ae05683b94f5a99b19fee0f692dc69f9568af` | 作为 `003.225_fruity plum.anm2` 唯一 Spritesheet；实际使用 10 个唯一 32×32 裁剪（y=0..95；图集底部 y=96..127 未使用），**0 越界** |
| 甜甜糖梅宝道具像素图标 | `repentance.a #2189`（key `171cd255-87debf80`；原路径 `resources-dlc3/gfx/items/collectibles/collectibles_649_fruityplum.png`；`afterbirthp.a #2142` 同字节被覆盖） | `assets/raw/skins/fruity_plum/collectibles_649_fruityplum.png` | 32×32 | 8-bit RGBA；734 / 0 / 290（总 1,024）；Alpha 二值；5 色 `[8,0,0]`/`[160,75,216]`/`[181,127,216]`/`[188,188,188]`/`[255,255,255]`；块 `IHDR,sRGB,gAMA,pHYs,tEXt,IDAT,IEND` | `1388e5d9c5b9dd10dd9d430d9ecf46521786ad510061eac86c9090d719f8cd5c` | 静态图标，无 `.anm2`/裁剪项；对应 `items.xml` 真实 `id="649"`（`gfx="Collectibles_649_FruityPlum.png"`） |

### 表 5B：换肤接入兼容性分析表

| 形态 / 素材 | 是否可直接复用 `908.000_baby plum.anm2` | 实际拥有的动画列表（Name / FrameNum / Loop / Triggers / 单帧尺寸） | 相比 Boss 糖梅宝宝（908）的动作缺口 | 后续接入方案建议 |
| --- | --- | --- | --- | --- |
| **Delirium 幻化糖梅宝宝**（`delirium/babyplum.png`） | **可以，直接无缝热换肤** | 无独立 `.anm2`；直接使用 `908.000_baby plum.anm2` 的全部 11 个动画（`Appear`/`Idle`/`Attack1`/`Attack2`/`Attack3`/`Attack3Loop`/`Attack3BackLoop`/`Attack3End`/`Death`/`Descend`/`Leave`，各动画 `FrameNum`/`Loop`/`Triggers` 与 §2 表完全相同；全部裁剪 64×64） | **无动画缺口**；仅贴图外观由原版红系+灰阶 8 色变为白/淡粉/空眼 5 色 | **首选 M5 轻量换肤**：继续用同一 `.anm2` 解析器与 327 帧裁剪，仅把图集源替换为 `delirium/babyplum.png`；无需改状态机/触发器/裁剪逻辑 |
| **甜甜糖梅宝跟班**（`fruity_plum/003.225_fruity plum.anm2` + `familiar_fruityplum.png`） | **否**（动画名、帧尺寸、动作数量均不同） | 共 7 个动画 / 100 帧，FPS=30，全部单帧 **32×32**、Tint 全 255、`DefaultAnimation="Fly"`：`Fly`（12，`Loop=true`，无 Trigger）；`AttackStart`（18，`false`，`Shoot@10`）；`AttackLoop`（8，`true`，无）；`AttackEnd`（18，`false`，无）；`AttackBackStart`（18，`false`，`Shoot@10`）；`AttackBackLoop`（8，`true`，无）；`AttackBackEnd`（18，`false`，无）。事件表仅 `0=Shoot`，无 Null 动画 | 没有 Boss 的 `Appear`、`Idle`、`Attack1`（螺旋）、`Attack2`（大坐）、`Attack3`/`Attack3Loop`/`Attack3BackLoop`/`Attack3End`（台球三连段命名）、`Death`（击破）、`Descend`（顶部降落）、`Leave`（挥手告别）——Boss 的 11 个动画在跟班侧均无同名项。功能上仅 `Fly` 可勉强对应轻量待机/飞行，正/反向 `Attack*` 三连段可对应简化版前/后喷射移动；**明确缺少大坐、螺旋、挥手告别、击破与降落/登场动画** | **不要整包替换 Boss 形态**。方案 A（推荐 V1 备选）：**轻量迷你皮肤模式**——只允许待机/跟随/前向或反向移动喷射，隐藏大坐/螺旋/挥手/击破动作，或这些动作回退到 `Fly`/不播放；方案 B（V2）：**伴生小跟班**——作为独立 32×32 小精灵跟随/环绕/喷射，按 1x/2x/3x 最近邻绘制，不接入 Boss 弹幕状态机 |
| Delirium 幻化甜甜糖梅宝跟班（`delirium/familiar_fruityplum.png`，额外顺查） | 否（同普通跟班） | 无独立 `.anm2`；可与 `003.225_fruity plum.anm2` 的 7 个动画配对（布局同为 128×128、同样只使用 y=0..95） | 同普通 Fruity Plum：无大坐/螺旋/挥手/击破等 | 仅当 V2 做“跟班换色/幻化图鉴”时，用 `003.225` 解析器换用该图集；M5 V1 不需要，不占核心槽位 |
| 甜甜糖梅宝道具图标（`collectibles_649_fruityplum.png`） | 不适用（静态图） | 无 `.anm2`；32×32 像素图标 | — | 用于换肤切换按钮图标 / V2 图鉴道具格（ID 649）；Plum Flute 图标为 650，Star of Bethlehem 为 651，勿混用 |

### 5.1 Delirium 贴图与 Boss 原版的无缝兼容性实测

| 检查项 | 原版 `assets/raw/babyplum.png` | Delirium `assets/raw/skins/delirium/babyplum.png` | 结论 |
| --- | --- | --- | --- |
| 尺寸 | 512×448 | 512×448 | **完全一致**，可按同一 `XCrop/YCrop/Width/Height` 裁剪 |
| 格式 / Alpha | 8-bit RGBA，二值 Alpha，透明 144,931 / 不透明 84,445 | 8-bit RGBA，二值 Alpha，透明 144,942 / 不透明 84,434 | 同为半透明 0；仅 11 个像素由不透明变透明（0 个反向变化） |
| 908 全 327 帧越界 | — | 327/327 帧在界内，越界 **0 条** | 可无缝替换 |
| 逐帧 Alpha 一致度 | — | 283/327 帧遮罩完全相同；44 帧各少 1–2 个不透明像素（最大差 2 px） | 无缺帧、无空帧 |
| 空帧检查 | 0 个空帧 | 0 个空帧 | 全部动画/关键帧仍可见 |
| 单帧不透明像素分布 | 最小 1,439 / 最大 1,653 / 均值 1,570.13 | 最小 1,439 / 最大 1,653 / 均值 1,569.98 | 分布范围完全一致；327 帧合计 513,432 → 513,384 px（-48 px，**-0.0093%**） |
| 实际使用格 | 54 个唯一 64×64 裁剪（8×7 网格中 2 格未用） | 同 54 格布局 | 非透明有效帧分布与原版一致 |
| 调色板 | 8 色：红系 `[87,10,10]`/`[114,19,19]`/`[158,16,16]` + 灰/黑/白高光 `[0,0,0]`/`[90,84,84]`/`[153,153,153]`/`[180,169,168]`/`[255,255,255]` | 5 色：黑、灰粉、淡粉、黄 (`[255,242,0]` 空眼)、白 | 仅颜色与眼部样式变化，不影响裁剪/时序 |

**判定**：Delirium 贴图可**直接作为 `assets/raw/908.000_baby plum.anm2` 的无缝热换肤贴图**；11 个像素的透明边差与 0.0093% 的像素量差不会影响任何关键帧/裁剪/触发，M5 只需替换图集引用即可。

### 5.2 本节校验记录（临时脚本，全部位于 `%TEMP%`）

- 脚本：`C:\Users\87909\AppData\Local\Temp\opencode\skins_verify\verify_skins.py`（复用 `...\isaac_tools\isaac_vita_halve_sfx.py` 的只读 `Archive.decode`）
- 命令：`python verify_skins.py --extract --json skins_verify_report.json` → **exit 0**；报告：`...\skins_verify\skins_verify_report.json`
- 实测结果：`assets/raw/skins/` 恰为 **5 个文件**（4 PNG + 1 `.anm2`），全部与 `repentance.a` 条目 `decode` 字节逐字节一致；`afterbirthp.a` 对应 5 条同字节；4 个 PNG 签名/全部块 CRC/IHDR 8-bit RGBA/Alpha 统计/调色板均与 5A 一致；`003.225_fruity plum.anm2` 7 动画/100 帧/10 个唯一 32×32 裁剪，`FrameNum` 与图层/根 Delay 偏差 0 条，越界 0 条，2 条 `Shoot@10` 合法；Delirium 327 帧越界 0，兼容性数据见 5.1。
- 临时 pytest：`C:\Users\87909\AppData\Local\Temp\opencode\skins_verify\test_skins.py`；`python -m pytest -q` → **9 passed**（覆盖字节同源、PNG/CRC/Alpha/调色板、Delirium 327 帧兼容性、Fruity 动画/裁剪/时长/Triggers、与 Boss 动作缺口、items.xml ID 纠正、额外顺查、目录边界与本节台账一致性）。
- 边界：第五章相关操作仅向 `assets/raw/skins/` 写入 5 个文件并追加本节到 `assets/ASSET_MANIFEST.md`；未读取/修改 `src/`、`main.js`、`preload.js`、`index.html`、`data/`、`tests/`、`PROJECT_PLAN.md`、`ARCHITECTURE.md`；`assets/sprites/` 仍仅 5 个 `.gitkeep`，`assets/sfx/` 仍仅 `.gitkeep`；未执行 Git 操作，项目内无临时 `.py` / `.json` 残留。
---

## 六、全量原版道具库、无损图集与神秘礼物 / 货币 / 底座素材（`assets/raw/items/`）

> 本章为 V2 / M5.5+「全量 700+ 原版道具池 + 以撒商店房间 + 补货机重随 + 神秘礼物盲盒位 + 弹幕组合」方案升级后的素材台账，替换上一版 60 道具池的第六章并完整保留前文与第七章。仅写入 `assets/raw/items/`（`icons/`、`items_atlas.png`、`items_catalog.json`）并更新本章与 `PROJECT_PLAN.md` §4.5.6（含 §5 衔接简注）；未改动 `ARCHITECTURE.md`、`src/`、`main.js`、`preload.js`、`panel*`、`index.html`、`data/`、`tests/`、`assets/raw/shop/`、`assets/raw/skins/`、`assets/raw/tears/`、`assets/sprites/`、`assets/sfx/`。全部素材沿用**只读 ARCH000 定点解码**（`C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`；未运行 `ResourceExtractor.exe`、未联网、未执行 Git 操作）；散图与归档 `decode` 逐字节一致（零转码、零缩放、零重采样），图集为逐像素无损拼接。

### 6.0 唯一事实源、全量定位与官方文本覆盖率

| 事实源 | 归档 / 条目（0-based 索引、key） | 归档内路径 | 字节 | SHA-256 | 用途 |
| --- | --- | --- | ---: | --- | --- |
| `items.xml` | `repentance.a` #3457（`7e569143-847dd6e4`） | `resources-dlc3/items.xml` | 135,777 | `ee567ed920b1bcada61f2a2d65e48563286fe7e8bf00363ad763ac2aa3ae64b7` | 全量道具 ID / 元素类型 / gfx / 名称与描述键 |
| `items_metadata.xml` | `repentance.a` #3458（`c37450c3-497ca67e`） | `resources-dlc3/items_metadata.xml` | 54,695 | `42b3eb47a2f39d7120708ad32a790fc0c1129dd845f3cbdc969d702a5f17152e` | 721 个道具的真实 `quality`（0–4）与 `tags` |
| `stringtable.sta` | `afterbirthp.a` #10414（`8405b8e4-c0554c7b`） | `resources/stringtable.sta` | 1,386,221 | `aba03995156830947984268b76431d99415fa5fbf7e9e65e9063338cdf47ff1d` | 官方英文 / 简体中文名称与描述原文 |

- **全量道具口径（721 条记录 / 719 个去重图标）**：`items.xml` 的 `<passive>`（425）、`<active>`（170）、`<familiar>`（126）合计 **721 个合法道具**（ID 1–732，缺号 11 个：43、61、235、587、613、620、630、648、662、666、718；`<trinket>` 188 个饰品与 `<null>` 49 个副产物 / 占位节点均**排除**，避免 36/132 等重号污染）。721 个道具全部在 `items_metadata.xml` 的 `<item>`（721 条）中一一匹配到真实整数 `quality`（无缺失、无 `null`、无越界）。
- **共享图标对（如实保留 721 条 vs 719 文件）**：`items.xml` 中 `34`（active）与 `59`（passive）同为 `Collectibles_034_TheBookOfBelial.png`（同名称 / 描述 / 图标）；`577`（active）与 `656`（familiar）同为 `Collectibles_577_Damocles.png`。因此 **721 条目录记录只对应 719 个去重 32×32 PNG 文件**（`icons/` 719 个文件与 719 个唯一 `local_path` 严格 1:1；两条共享记录各自在 `items_atlas.png` 占一格、像素相同，`shared_icon_with` 标注对方 ID），不重复存文件、不伪造第 720/721 张图。
- **官方 `stringtable.sta` 本地化（本章纠偏：不再全为 null）**：全部 21 个可解码归档（`config.a` 为 version 1 LZW，不参与）中仅 `afterbirthp.a #10414` 命中 `resources/stringtable.sta`（`resources-dlc3/stringtable.sta` 不存在）。该表 XML 合法，16 个 category、3,200 个 `<key>` 元素 / 3,125 个唯一键名；`<languages>` 共 9 项（`Key` + 8 语言），`<string>` 8 列依次为 **English / Japanese / Korean / Chinese (Simple) / Russian / German / Spanish / French**（简体中文为语言 index 4，对应 `strings[3]`，简体优先）。按 `name` / `description` 的 `#KEY` 去掉 `#` 后在唯一的 `<category name="Items">` 中精确查找：所需 1,438 个键 **全部命中**（`Items` 内 1,826 键无重复）；跨 category 仅 `THE_SOUL_NAME` 与 `Players` 重名，道具 335 取 `Items` 的「灵魂」（`Players` 的「遗骸之魂」属于另一实体）。
- **中文 / 英文覆盖率**：`name_en` **721/721（100%）**、`name_zh` **721/721（100%）**、`description_en` **721/721（100%）**、`description_zh` **721/721（100%）**——全部取自 stringtable 原文，无空值、无 `null`、无臆造补写。官方中文名中 2 个为无 CJK 字符的样式名：ID 11 `1UP!`、ID 15 `<3`（后者与英文同名）；官方中文描述中 18 个为与英文相同的符号 / 数字串：18, 52, 238, 239, 271, 291, 297, 402, 469, 481, 490, 609, 619, 626, 627, 668, 689, 723。示例：ID 515 `Mystery Gift` / `神秘礼物` / `Wrapped up nice for you!` / `为你精心包装！`；ID 649 `Fruity Plum` / `甜甜糖梅宝` / `Bouncy friend` / `弹跳伙伴`；ID 650 `Plum Flute` / `糖梅溜溜笛` / `Play time!` / `游戏时间！`；ID 721 `TMTRAINER` / `错误技`。`name_en` 与 `description_en` 已由上一版「`#KEY` 规范化」升级为官方纯文本原文，原键仍保存在 `name_key` / `description_key`。
- **覆盖检索与优先级**：对 21 个可解码归档按 `key_of` 扫描 `resources-dlc3/`、`resources/` 与本地化前缀 `resources{,-dlc3}.{de,es,fr,jp,kr,ru,zh}/`。唯一 gfx 命中 1,033 条（721 个收藏品去重后 719 个图标）：采用 **719** 条、未采用但与采用版同字节 **171** 条、未采用且字节不同 **143** 条（`afterbirth.a/resources/` 34、`graphics.a/resources/` 103、`repentance_fr.a/resources.fr/` 6）；**无任何仅本地化才存在的图标**。6 个法语本地化旧副本（ID 75、137、282、358、383、654，`repentance_fr.a #64–#69`）字节均不同，按优先级不采用。优先级：`repentance.a`（`resources-dlc3/`）> `afterbirthp.a`（`resources/`）> `afterbirth.a`（`resources/`）> `graphics.a`（`resources/`）。按**唯一图标**采用的归档：`afterbirthp.a` 244、`graphics.a` 238、`repentance.a` 171、`afterbirth.a` 66；按 721 条记录计：244 / 239 / 172 / 66（共享图标对分别落在 `graphics.a` 与 `repentance.a`）。
- **原版 PNG 格式实况（如实记录）**：721 条采用命中全部为真实 PNG 签名 `89 50 4E 47 0D 0A 1A 0A`、IHDR 位深 8 / 颜色类型 6（RGBA）、尺寸 **32×32**、全部块 CRC 通过、`IEND` 收尾、可被 Pillow 解码。仅 **ID 512 `Black Hole`**（`icons/collectibles_512_blackhole.png`）保留官方 1 个尾随 `0x00` 字节（`trailing_zero_bytes: 1`，其余 0），未裁剪以保持逐字节同源。**4 个原版图标**使用 Adam7 交错编码：ID 510 `Delirious`（`icons/collectibles_510_delirious.png`）、522 `Telekinesis`（`icons/collectibles_522_telekinesis.png`）、525 `Leprosy`（`icons/collectibles_525_leprosy.png`）、527 `Mr. ME`（`icons/collectibles_527_mr_me.png`），均 32×32 RGBA 合法 PNG，解交错后逐像素无损；图集 `items_atlas.png` 为无交错纯 RGBA。低优先级旧版中 `afterbirth.a` 的 ID 18 / 74 / 109 为 32×64 旧图，均因优先级未采用。`icons/` 文件名按官方 `gfx` 转小写（其中 ID 528 为 `collectibles_528_angelic prism.png`，文件名含归档原文空格）；719 个散图共 1,573,196 B（最小 189 B、最大 22,340 B）。
- **既有核心素材未重复存**：ID 36 The Poop、132 A Lump of Coal、515 Mystery Gift、649 Fruity Plum、650 Plum Flute 的 32×32 图标全部包含在上述 719 个文件内（`core_special: true`），逐字节同源于第一章已核验版本，不再另存副本；`ui/` 5 个、`pedestal/` 4 个文件只读校验后原样保留（见 6.4）。

### 6.1 全量道具分布与分层交互（`interactive_tier`）

**Q0～Q4 × 类型 × 分层交互分布**

| 真实 quality | 全量道具 | `passive` | `active` | `familiar` | `planned_interactive` | `collectible_only` |
| :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Q0 | 51 | 23 | 17 | 11 | 12 | 39 |
| Q1 | 197 | 86 | 64 | 47 | 12 | 185 |
| Q2 | 249 | 156 | 49 | 44 | 13 | 236 |
| Q3 | 184 | 136 | 27 | 21 | 13 | 171 |
| Q4 | 40 | 24 | 13 | 3 | 12 | 28 |
| **合计** | **721** | **425** | **170** | **126** | **62** | **659** |

- **`planned_interactive` = 62 个**：完整保留上一轮 60 个精选弹幕组合 / 商店 / 彩蛋道具及其 `synergy_tag`，并响应本任务明确点名的商店元联动 `Restock`（ID 376，Q2，补 `economy`）与 `Chaos`（ID 402，Q3，补 `economy`）→ 62 个；按 quality 分布 Q0=12 / Q1=12 / Q2=13 / Q3=13 / Q4=12，`core_special` 5 个（36、132、515、649、650）。`synergy_tag` 分布：`economy` 12、`meme` 9、`multi` 9、`beam` 5、`homing` 5、`orbit` 5、`split` 5、`size` 4、`status` 4、`rapid` 3、`bounce` 1（无其它标签）。
- **`collectible_only` = 659 个**：除上述 62 个外的全部原版道具，`synergy_tag: null`，仅作全池商品（全池随机位 / 补货机重随 / 盲盒）与图鉴收藏；按 quality 分布 Q0=39 / Q1=185 / Q2=236 / Q3=171 / Q4=28。后续可按 `interactive_tier` 逐个升级为 `planned_interactive`，无需改商店刷新池结构。

**`planned_interactive` 62 个全量清单（`synergy_tag` / `core_special` / 本任务新增元联动）**

| Q | ID | name_en | name_zh | type | synergy_tag | 标记 |
| :---: | ---: | --- | --- | --- | --- | --- |
| Q3 | 1 | The Sad Onion | 悲伤洋葱 | `passive` | `rapid` | — |
| Q2 | 2 | The Inner Eye | 内眼 | `passive` | `multi` | — |
| Q3 | 3 | Spoon Bender | 弯勺魔术 | `passive` | `homing` | — |
| Q2 | 5 | My Reflection | 我的镜像 | `passive` | `homing` | — |
| Q1 | 8 | Brother Bobby | 波比兄弟 | `familiar` | `multi` | — |
| Q0 | 9 | Skatole | 粪臭素 | `passive` | `meme` | — |
| Q4 | 12 | Magic Mushroom | 魔法蘑菇 | `passive` | `size` | — |
| Q0 | 36 | The Poop | 大便 | `active` | `meme` | 核心特殊 |
| Q2 | 46 | Lucky Foot | 幸运脚 | `passive` | `economy` | — |
| Q2 | 64 | Steam Sale | Steam大促 | `passive` | `economy` | — |
| Q1 | 67 | Sister Maggy | 玛姬姐妹 | `familiar` | `multi` | — |
| Q3 | 68 | Technology | 科技 | `passive` | `beam` | — |
| Q0 | 74 | A Quarter | 25美分 | `passive` | `economy` | — |
| Q3 | 104 | The Parasite | 寄生虫 | `passive` | `split` | — |
| Q4 | 105 | The D6 | 六面骰 | `active` | `economy` | — |
| Q4 | 118 | Brimstone | 硫磺火 | `passive` | `beam` | — |
| Q3 | 132 | A Lump of Coal | 煤块 | `passive` | `size` | 核心特殊 |
| Q3 | 153 | Mutant Spider | 变异蜘蛛 | `passive` | `multi` | — |
| Q4 | 169 | Polyphemus | 巨人独眼 | `passive` | `size` | — |
| Q0 | 177 | Portable Slot | 便携式老虎机 | `active` | `economy` | — |
| Q4 | 182 | Sacred Heart | 圣心 | `passive` | `homing` | — |
| Q0 | 188 | Abel | 亚伯 | `familiar` | `multi` | — |
| Q2 | 191 | 3 Dollar Bill | 3美元纸币 | `passive` | `status` | — |
| Q2 | 202 | Midas' Touch | 弥达斯之触 | `passive` | `status` | — |
| Q3 | 221 | Rubber Cement | 橡胶胶水 | `passive` | `bounce` | — |
| Q2 | 222 | Anti-Gravity | 反重力 | `passive` | `orbit` | — |
| Q3 | 224 | Cricket's Body | 柯吉猫的身体 | `passive` | `split` | — |
| Q1 | 227 | Piggy Bank | 小猪存钱罐 | `passive` | `economy` | — |
| Q0 | 233 | Tiny Planet | 小小星球 | `passive` | `orbit` | — |
| Q3 | 237 | Death's Touch | 死神之触 | `passive` | `size` | — |
| Q4 | 245 | 20/20 | 完美视力 | `passive` | `multi` | — |
| Q2 | 257 | Fire Mind | 火焰意志 | `passive` | `status` | — |
| Q1 | 273 | Bob's Brain | 鲍勃的脑浆子 | `familiar` | `meme` | — |
| Q0 | 276 | Isaac's Heart | 以撒的心脏 | `familiar` | `meme` | — |
| Q1 | 280 | Sissy Longlegs | 长腿蛛妹妹 | `familiar` | `meme` | — |
| Q1 | 294 | Butter Bean | 棉豆 | `active` | `meme` | — |
| Q0 | 315 | Strange Attractor | 怪异磁铁 | `passive` | `orbit` | — |
| Q0 | 316 | Cursed Eye | 诅咒之眼 | `passive` | `multi` | — |
| Q2 | 330 | Soy Milk | 豆奶 | `passive` | `rapid` | — |
| Q4 | 331 | Godhead | 神性 | `passive` | `homing` | — |
| Q1 | 349 | Wooden Nickel | 木制镍币 | `active` | `economy` | — |
| Q0 | 358 | The Wiz | 蠢巫帽 | `passive` | `multi` | — |
| Q2 | 369 | Continuum | 连续统 | `passive` | `orbit` | — |
| Q2 | 376 | Restock | 补货 | `passive` | `economy` | 本次纳入元联动 |
| Q1 | 383 | Tear Detonator | 眼泪引爆器 | `active` | `split` | — |
| Q4 | 395 | Tech X | 科技X | `passive` | `beam` | — |
| Q3 | 397 | Tractor Beam | 牵引光束 | `passive` | `beam` | — |
| Q3 | 402 | Chaos | 混沌 | `passive` | `economy` | 本次纳入元联动 |
| Q2 | 418 | Fruit Cake | 水果蛋糕 | `passive` | `status` | — |
| Q0 | 504 | Brown Nugget | 棕色粪块 | `active` | `meme` | — |
| Q1 | 512 | Black Hole | 黑洞 | `active` | `orbit` | — |
| Q3 | 515 | Mystery Gift | 神秘礼物 | `active` | `economy` | 核心特殊 |
| Q4 | 531 | Haemolacria | 泪血症 | `passive` | `split` | — |
| Q2 | 532 | Lachryphagy | 食泪症 | `passive` | `split` | — |
| Q1 | 561 | Almond Milk | 杏仁奶 | `passive` | `rapid` | — |
| Q3 | 572 | Eye of the Occult | 玄秘魔眼 | `passive` | `homing` | — |
| Q1 | 649 | Fruity Plum | 甜甜糖梅宝 | `familiar` | `multi` | 核心特殊 |
| Q1 | 650 | Plum Flute | 糖梅溜溜笛 | `active` | `meme` | 核心特殊 |
| Q4 | 678 | C Section | 剖腹产 | `passive` | `beam` | — |
| Q4 | 689 | Glitched Crown | 错误王冠 | `passive` | `economy` | — |
| Q0 | 721 | TMTRAINER | 错误技 | `passive` | `meme` | — |
| Q4 | 723 | Spindown Dice | 计数二十面骰 | `active` | `economy` | — |

### 6.2 无损合并精灵图集 `assets/raw/items/items_atlas.png`

| 属性 | 值 |
| --- | --- |
| 文件路径 / 字节 / SHA-256 | `assets/raw/items/items_atlas.png` / 216,280 B / `24f7541330218657adcca05ba5126db86e980d05ac9af03228ee4bd24448a24b` |
| 尺寸 / 格式 | **1024×736**，8-bit RGBA（PNG color type 6、无交错、零尾随字节），全部块 CRC 通过 |
| 网格 / 容量 | **32 列 × 23 行** = 736 个 32×32 格；已用 **721** 格，尾部未用 **15** 格（全 RGBA `0,0,0,0`） |
| 排序与坐标 | 721 条记录按 `id` 升序排位 `rank=0..720`；`atlas_col=rank % 32`、`atlas_row=rank // 32`、`atlas_x=atlas_col*32`、`atlas_y=atlas_row*32`；行优先从左到右填入 |
| 首 / 末格 | 首条 ID 1 `The Sad Onion` → `col=0,row=0,(0,0)`；末条 ID 732 `Mom's Ring` → `col=16,row=22,(512,704)`；第 23 行 `col=17..31` 共 15 格透明留空 |
| 共享图标格 | ID 34 与 59（`col=1,row=1` / `col=25,row=1`）、ID 577 与 656（`col=29,row=17` / `col=7,row=20`）各自成格且 RGBA 完全一致 |
| 像素级核验 | 落盘后重新读取 `items_atlas.png`：**721/721 格**逐个与 32×32 散图（719 个唯一文件，含 2 对共享记录）比对，**差异像素 0、最大绝对差 0、逐像素 100% 一致**；整张画布与重建数组完全相等；15 个空余格全透明；每格 RGBA 原始字节 SHA-256 与对应散图一致 |

- **用途**：M5.5+ 商店与 721 格全图鉴只预加载这一张 216,280 B 的无损 RGBA 图集（启动一次进内存，复用一个 `Image`/纹理源），逐格按 `atlas_x/atlas_y` 切片、整数倍最近邻绘制，避免运行期读取 719 个文件与 721 次图像解码；散图仍保留作为可读源头与逐项校验基准。

### 6.3 `assets/raw/items/items_catalog.json` 字段契约（`schema_version: 2`）

> 相对上一版 60 条 `schema_version: 1` 为不兼容升级：条目 721 条、`name_*` / `description_*` 改为 `stringtable.sta` 官方英文 / 简体中文原文、新增 `description_zh` / `interactive_tier` / 图集坐标 / `shared_icon_with`，顶层新增 `atlas` 与 `stringtable_sta` 真源。

| 顶层字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema_version` / `catalog` / `generated_at` | int / string / string | 固定 `2` / `"babyplum.items"` / `"2026-12-26"` |
| `source_of_truth` | object | `items_xml`、`items_metadata_xml`、`stringtable_sta` 三份真源的归档名、0-based 条目索引、key、归档内路径、字节数、SHA-256 |
| `localization` | object | stringtable 位置、9 项语言列表 / 8 列顺序、查找规则（`Items` category 去 `#` 精确查找）、`key_collisions_outside_Items` 与 `coverage`（四项文本 721/721、中文无 CJK 名 ID、符号描述与英文相同 ID 列表） |
| `atlas` | object | 图集路径、1024×736、32 列 × 23 行、容量 736、已用 721 / 未用 15、排序公式、字节数、SHA-256、RGBA/8-bit/type 6、零尾随与 `pixel_verification`（`tiles_checked: 721`、`tile_diff_pixels: 0`、`tile_max_abs_diff: 0`、`full_canvas_equal: true`、`unused_tiles_all_transparent: true`、`standalone_files_checked: 719`） |
| `counts` | object | `total_items: 721`、`unique_icons: 719`、`shared_icon_pairs: [[34,59],[577,656]]`、`by_quality`、`by_type`、`by_interactive_tier`、`by_interactive_tier_quality`、`by_synergy_tag`、`core_special_ids`、`unique_icon_sources`、`record_sources` |
| `items` | array（721 条，按 `id` 升序） | 每条字段如下表；与 `icons/` 719 个文件通过唯一 `local_path` 集合 1:1 匹配（721 条 → 719 个唯一路径） |

| `items[]` 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | int | `items.xml` 真实道具 ID（1–732，非 trinket，721 个唯一值） |
| `type` | string | `passive` / `active` / `familiar` |
| `quality` | int（0–4） | `items_metadata.xml` 真实 `quality`；本版 721/721 全有值 |
| `name_en` / `name_zh` | string | `stringtable.sta` `Items` category 官方英文 / 简体中文名称原文（如 `Mystery Gift` / `神秘礼物`） |
| `description_en` / `description_zh` | string | 官方英文 / 简体中文描述原文（如 `Wrapped up nice for you!` / `为你精心包装！`） |
| `gfx` | string | `items.xml` 的 `gfx` 原文（如 `Collectibles_515_MysteryGift.png`） |
| `local_path` | string | 相对项目根 `assets/raw/items/icons/<gfx 小写>.png`；共享图标对路径相同 |
| `width` / `height` | int | 固定 `32` / `32` |
| `sha256` | string（64 hex） | 本地散图字节 SHA-256 = 归档解码字节 SHA-256 |
| `atlas_col` / `atlas_row` | int | 图集列（0–31）/ 行（0–22），按 id 升序排位 |
| `atlas_x` / `atlas_y` | int | 图集像素左上角 = `atlas_col*32` / `atlas_row*32` |
| `interactive_tier` | string enum | `planned_interactive`（62）或 `collectible_only`（659） |
| `synergy_tag` | string enum / null | `planned_interactive` 为 11 个标签之一；`collectible_only` 一律 `null` |
| `core_special` | bool | 仅 36、132、515、649、650 为 `true` |
| `name_key` / `description_key` | string | `items.xml` 原始 `#KEY`（保留以便回查 stringtable 原文） |
| `tags` | string | `items_metadata.xml` 的 `tags` 原文 |
| `trailing_zero_bytes` | int | `IEND` 后官方 `0x00` 尾随字节数；仅 ID 512 为 1，其余 0 |
| `shared_icon_with` | int array | 与其它道具共享同一散图时列出对方 ID；34↔59、577↔656，其余 `[]` |
| `source` | object | 采用的归档名、0-based 条目索引、key、归档内路径、前缀、字节数（可逐项复现） |

### 6.4 既有核心特殊道具 / 硬币 UI / 底座素材保持完好

**A. 核心特殊道具 5 个（均在 6.1 的 `planned_interactive` 内，`core_special: true`；不另存副本）**

| 用途 | ID | name_en / name_zh | 真实 quality / type | 本地文件（`assets/raw/items/icons/`） | 归档来源（索引 / key / 路径） | 字节 | Alpha 透/半/不 | SHA-256 |
| --- | ---: | --- | --- | --- | --- | ---: | --- | --- |
| 盲盒位主视觉（Mystery Gift） | 515 | Mystery Gift / 神秘礼物 | Q3 / `active` | `icons/collectibles_515_mysterygift.png` | `afterbirthp.a` #2015（`848456c0-893e0fdb`，`resources/gfx/items/collectibles/Collectibles_515_MysteryGift.png`） | 512 | 634/0/390 | `3f8a34f969cdd9536102ac75498b3eeeef19057531268acc4e3bec3412262bd1` |
| 歪奖彩蛋·煤块（A Lump of Coal） | 132 | A Lump of Coal / 煤块 | Q3 / `passive` | `icons/collectibles_132_alumpofcoal.png` | `graphics.a` #1054（`9d6f0c47-7caadb44`，`resources/gfx/items/collectibles/Collectibles_132_ALumpOfCoal.png`） | 2,951 | 914/0/110 | `a5a03c94d14adabe41a0fba566772cdbe7e4dbbe5eba9a9fbd60885c3337ba70` |
| 歪奖彩蛋·大便（The Poop） | 36 | The Poop / 大便 | Q0 / `active` | `icons/collectibles_036_thepoop.png` | `graphics.a` #961（`01992216-6a37e37d`，`resources/gfx/items/collectibles/Collectibles_036_ThePoop.png`） | 3,029 | 792/0/232 | `dc437bbafb7af80f54a7f1851224271fc527efd6e28ca8295252e003c0d9f3e7` |
| 糖梅专属·甜甜糖梅宝（Fruity Plum） | 649 | Fruity Plum / 甜甜糖梅宝 | Q1 / `familiar` | `icons/collectibles_649_fruityplum.png` | `repentance.a` #2189（`171cd255-87debf80`，`resources-dlc3/gfx/items/collectibles/Collectibles_649_FruityPlum.png`） | 435 | 734/0/290 | `1388e5d9c5b9dd10dd9d430d9ecf46521786ad510061eac86c9090d719f8cd5c` |
| 糖梅专属·糖梅溜溜笛（Plum Flute） | 650 | Plum Flute / 糖梅溜溜笛 | Q1 / `active` | `icons/collectibles_650_plumflute.png` | `repentance.a` #2190（`87b5856a-87bc31f5`，`resources-dlc3/gfx/items/collectibles/Collectibles_650_PlumFlute.png`） | 504 | 699/0/325 | `8f68974a8b32c3bf299c40435eff5016e2ad031e29243ae74f452977f72151b0` |

**B. 原版硬币 / 货币 UI 素材（`assets/raw/items/ui/`，5 个文件；只读核验未改动）**

| 本地文件 | 字节 | SHA-256 | 既有核验结论（沿用并复验） |
| --- | ---: | --- | --- |
| `ui/pickup_002_coin.png` | 6,484 | `fa1dd191e8171a26bac3408accd7a00c0a46581f158b2b064ba75e666d94d885` | `graphics.a #1273`；544×192 8-bit RGBA 硬币拾取图集（6 帧 + 特效），CRC 全通过、尾随 0 |
| `ui/005.021_penny.anm2` | 14,037 | `0da6694ba1dc68b210413af8f5b707de15bffe5554de3b1603ad9149ed926387` | `afterbirthp.a #361`；FPS=30，4 动画 / 38 图层帧 / 12 唯一裁剪 / 0 越界；`005.020_coin.anm2` 全归档不存在，不引用 |
| `ui/hudpickups.png` | 8,189 | `77b067d6ef9bd8bd759a9c6e9a1ccdcae60457489fafe7232da38cc9ae5fbf7c` | `repentance.a #3350`；128×128 8-bit RGBA，HUD 硬币图标 = `Idle[0]` 裁剪 `(0,0,16,16)`（推荐直接使用） |
| `ui/hudpickups.anm2` | 10,497 | `dc20619b4b439ae446903f3267f455ac30ac054444c1445b3a95041913306835` | `repentance.a #3349`；FPS=30，`Idle` 17 帧 + `Destination` 13 帧，0 越界；`Idle[0]` 即 HUD 金币 |
| `ui/coin_crops.json` | 54,364 | `9914ae454d00e6237668d89e5b3889eb152664d559fe456b92456a1a1bdde146` | 硬币裁切机器可读台账（`005.020_coin.anm2` 不存在说明、HUD 金币瓦片 SHA-256、地面硬币 `Idle` 6 帧坐标 `(32,0)/(0,16)/(32,16)/(0,32)/(32,32)/(0,0)`）；内容未改 |

**C. 原版道具底座素材（`assets/raw/items/pedestal/`，4 个文件；只读核验未改动）**

| 本地文件 | 字节 | SHA-256 | 既有核验结论（沿用并复验） |
| --- | ---: | --- | --- |
| `pedestal/005.100_collectible.anm2` | 31,463 | `037bc11c3f6f20cb59525cc6e6686d228b996f32d36e7f138865aa7c79050cff` | `afterbirthp.a #422`；FPS=30，6 动画 / 68 图层帧 / 32 唯一裁剪 / 0 越界 / 0 Triggers；`Empty` 根 Delay 与 `Alternates` 根 Delay / `itemshadow` 2 帧原版异常已记录 |
| `pedestal/levelitem_001_itemaltar.png` | 12,558 | `d90209ceead4fbbee9d613a5afd16b693e669e8d91cd6ec4b8653f78586dc5e5` | `repentance.a #2096`；256×256 8-bit RGBA 祭坛图集（与 `afterbirthp.a #2280` 同字节），CRC 全通过 |
| `pedestal/Effect_023_StarFlash.png` | 1,886 | `89b38e337e1323fa8cd01a9539f83e31856103fa42fadf02f855c540d2a7b38c` | `graphics.a #879`；128×96 8-bit RGBA 星闪图集（sparkle 层 14 帧），CRC 全通过 |
| `pedestal/pedestal_validation.json` | 56,697 | `c3d0c33efcf3aa9b24489f6ed5f4d170e889f21561292c760638abbf17bfaf1b` | 底座 6 动画 / 68 帧逐帧坐标与越界校验报告（含 4 个 Spritesheet 映射、最大裁剪终点、延迟异常）；内容未改 |

> 上述 `ui/` 5 个与 `pedestal/` 4 个文件及 `assets/raw/tears/shadow.png` 均未重写；SHA-256 与本轮只读复算一致，核心 5 个图标 SHA-256 与上一轮 §6.1 记录完全一致（36/132/515/649/650 无损坏、无重复副本）。

### 6.5 本节校验记录（临时脚本与报告，全部位于 `%TEMP%`）

- 提取 + 图集 + 校验脚本：`C:\Users\87909\AppData\Local\Temp\opencode\items_full_verify\extract_all_items.py`（只读复用 `C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`）；命令 `python extract_all_items.py` → **exit 0**；完整报告：`...\items_full_verify\items_full_report.json`（真源 SHA-256、stringtable 覆盖、1,033 条命中 / 143 条差异旧版、每格图集坐标与 SHA-256、保留素材复算）。
- 临时 pytest：`C:\Users\87909\AppData\Local\Temp\opencode\items_full_verify\test_full_items.py`；命令 `python -m pytest -q` → **10 passed**（覆盖：721 条目录与 `items.xml` / `items_metadata.xml` / `stringtable.sta` 逐项一致、官方中英文 721/721、62 `planned_interactive` + 659 `collectible_only`、`icons/` 719 文件与 719 唯一路径 1:1、721 条记录逐项按 `source` 解码归档并与磁盘字节 / SHA-256 比对、PNG 结构 / CRC / 32×32 RGBA / 尾随字节、图集 1024×736 与 721 格 100% 逐像素回读一致 / 15 透明格、共享图标对、核心 / UI / 底座保持、第六章与 §4.5.6 文档关键字、无临时文件残留）。
- 契约回归：在项目根执行 `node --test tests/contracts.test.js` → **9 pass / 0 fail**（exit 0），未破坏任何既有文档 / 目录契约断言。
- 产物清单：`assets/raw/items/` 共 **730 个文件** = `items_catalog.json`（1）+ `items_atlas.png`（1）+ `icons/` **719** 个 32×32 PNG（721 条记录，2 对共享官方图标）+ `ui/` 5 + `pedestal/` 4；全部原始散图与归档 `decode` 逐字节一致，图集逐像素无损，无转码 / 缩放 / 占位文件。
- 边界：本次仅写入 `assets/raw/items/`（`icons/`、`items_atlas.png`、`items_catalog.json`）并更新本章与 `PROJECT_PLAN.md` §4.5.6（含 §5 衔接简注）；未改动 `ARCHITECTURE.md`、`src/`、`main.js`、`preload.js`、`panel*`、`index.html`、`data/`、`tests/`、`assets/raw/shop/`、`assets/raw/skins/`、`assets/raw/tears/`、`assets/sprites/`、`assets/sfx/`；未运行 `ResourceExtractor.exe`、未执行 Git 操作；项目目录内无 `.py` / `.log` / `.tmp` / `__pycache__` 等临时文件残留。

---

## 七、以撒商店与补货机备用素材（`assets/raw/shop/`）

> 本章为 V2 / M5.5+「以撒商店房间 + 补货机重随 + 神秘礼物盲盒位」方案追加的本地备用素材，不改动前文章节。仅向 `assets/raw/shop/` 写入 22 个原始文件 + `shop_assets.json`（机器可读核验清单），并追加本章与更新 `PROJECT_PLAN.md` §4.5.6 / §5 衔接简注；未改动 `ARCHITECTURE.md`、`src/`、`main.js`、`preload.js`、`index.html`、`data/`、`tests/`、`assets/sprites/`、`assets/sfx/`。全部素材沿用**只读 ARCH000 定点解码**（`C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`；未运行 `ResourceExtractor.exe`、未联网、未执行 Git 操作），零转码、零缩放、零重采样，磁盘文件与归档 `decode` 字节逐字节一致。

### 7.0 定位结论与命名纠偏（以归档真实文件为准）

- **补货机（Restock Machine）**：归档真实 `.anm2` 是 **`006.010_restockmachine.anm2`**（无下划线；`repentance.a` 无覆盖），按优先级取 `afterbirthp.a #475`（99,023 B，覆盖 `afterbirth.a #211` 98,501 B；key `0b6bb7e3-1c3119de`）。其唯一 `<Spritesheet Path="Items\\Slots\\Slot_010_RestockMachine.png"/>` → `resources/gfx/items/slots/slot_010_restockmachine.png`（`afterbirth.a #809`，key `473e2d2c-56fbb10d`，6,413 B，全归档唯一命中）；另有 `006.001`～`006.019` 其他槽机/机器实体，未混入本章。
- **商店店主（Shopkeeper）**：**`017.000_shopkeeper.anm2` 不存在**；归档真实主店主是 **`017.001_shopkeeper.anm2`**（`afterbirthp.a #550`，11,175 B，覆盖 `afterbirth.a #247` 8,064 B；key `ec8781ab-772bb7ee`），Spritesheet `effects/Effect_000_Shopkeepers.png` → `resources/gfx/effects/effect_000_shopkeepers.png`（`graphics.a #850`，key `820bba49-2047d148`，15,156 B，全归档唯一命中）。同族可选变体 **`017.004_special shopkeeper.anm2`**（`afterbirthp.a #553`，11,182 B，key `222452ef-c30174be`）→ `effect_000_specialshopkeepers.png`（`afterbirthp.a #1710` 12,655 B 覆盖 `afterbirth.a #659` 14,878 B，key `b8daacaa-d5a0c975`）一并提取为可选特殊店主。
- **商店底图（Shop Backdrop）**：**`09_shop*.png` 不存在**；`repentance.a #2` 的 `resources-dlc3/backdrops.xml`（key `5e7af2fa-cf98e65f`，19,833 B）明确商店房间使用 `backdrop id="20" gfx="0B_Shop.png"`（`walls=1 wallvariants=5 floors=1 floorvariants=6 nfloorgfx="0B_Shop_nfloor.png"`）与 `backdrop id="28" gfx="0B_UltraGreedShop.png"`（`props="Props_12_Greed.anm2"`）。因此提取同系列真实三件：`0b_shop.png`（`afterbirthp.a #3652`，52,520 B，覆盖 `afterbirth.a #941` 65,315 B 与 `graphics.a #1620` 59,095 B）、`0b_shop_nfloor.png`（仅 `afterbirth.a #942`，14,570 B）、`0b_ultragreedshop.png`（`afterbirthp.a #3653`，52,590 B，覆盖 `afterbirth.a #943` 66,169 B）。
- **商店价签 / 特价数字（UI）**：归档无独立价签贴图；价格由**原版商店位图字体**动态渲染——`005.150_shop item.anm2`（`afterbirthp.a #424`，26,618 B，覆盖 `afterbirth.a #190` 23,178 B；key `2f22d2a0-555b9b43`，FPS=30，Version 106，`DefaultAnimation="NumbersWhite"`）引用 `items/shop/Shop_001_Bitfont.png` → `resources/gfx/items/shop/shop_001_bitfont.png`（取 `afterbirthp.a #2481`，5,249 B；`graphics.a #1284` 4,085 B 为不同字节旧版）。`shop_001_bitfont.png` 为 128×128 RGBA 位图字体（可见 `0–9`、`¢`、`$` 与心形图标）；`005.150_shop item.anm2` 定义 `NumbersWhite` / `NumbersRed`（白字常规价 / 红字特价，各 12 帧，3 层 `extra0/extra1/extra2`，层内每帧 Delay=1、合计 12）与 `Hearts`（8 帧 32×32 心形，层 `extra1`，Delay 合计 8），完整帧坐标见 `shop_assets.json` → `files["ui/005.150_shop item.anm2"].anm2`。
- **商店交互音效（SFX）**：归档中**没有带 `restock` 字样的专属音效文件**；按 `repentance.a #4177` 的 `resources-dlc3/sounds.xml`（key `1df68f5d-f91c5f36`）样本清单核实并提取 11 个真实原版 WAV（PCM S16LE 单声道 44.1 kHz，全部 RIFF/WAVE 校验通过）：投币/收银/硬币掉落拾取/购买 powerup/槽位生成/烟雾/弱强爆炸。`sounds.xml` 仅证明 SoundId 与样本路径绑定；补货机/店主实体的具体调用点未在 `isaac-ng.exe` 中逐指令确认，标为**原版候选音效**，M5 接入时按实测触发点绑定。
- **明确不存在（全归档 21 个可解码归档 × 基础/本地化前缀扫描命中 0）**：`gfx/006.010_restock_machine.anm2`、`gfx/017.000_shopkeeper.anm2`、`gfx/backdrop/09_shop.png`、`gfx/backdrop/09_shop_nfloor.png`、`gfx/backdrop/09_lshopfloor.png`（另 `gfx/005.020_coin.anm2` 仍不存在，沿用第六章结论）；清单与命中数记录在 `shop_assets.json` → `non_existent_checks`。

### 7.1 表 7A：素材核验表（`assets/raw/shop/`，PNG + `.anm2` 共 11 个原始文件）

> 7 个 PNG 全部为真实 PNG 签名、8-bit RGBA（type 6）、全部块 CRC 通过、`IEND` 结束且尾随字节 0、Pillow 可完整解码；4 个 `.anm2` 全部 XML 1.0 合法（`xml.etree.ElementTree` 解析通过）。

| 本地路径（`assets/raw/shop/`） | 类型 | 归档来源（archive #索引 / key / 归档内路径） | 分辨率 / 参数 | 通道 / 块 / 结构 | 字节 | SHA-256 | 越界检查 |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| `restock_machine/slot_010_restockmachine.png` | PNG | `afterbirth.a` #809（`473e2d2c-56fbb10d`，`resources/gfx/items/slots/slot_010_restockmachine.png`） | **160×144**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,pHYs,iCCP,cHRM,IDAT,IEND`；Alpha 透/半/不 16088/0/6952；41 色 RGB | 6,413 | `e0ea4b2697b859828e236bd504f4b877bb4d5c0f93bda6ece6c7d82e35889ae4` | `006.010_restockmachine.anm2` 唯一 Spritesheet（160×144）：全 284 帧越界 0 |
| `shopkeeper/effect_000_shopkeepers.png` | PNG | `graphics.a` #850（`820bba49-2047d148`，`resources/gfx/effects/effect_000_shopkeepers.png`） | **256×256**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,pHYs,iCCP,cHRM,IDAT,IEND`；Alpha 透/半/不 55397/0/10139；23 色 RGB | 15,156 | `30d86e4ec04718fef52a87ebdd26de9dab23a875781727ee3873e29f004510f9` | `017.001_shopkeeper.anm2` 唯一 Spritesheet（256×256）：12 帧越界 0 |
| `shopkeeper/effect_000_specialshopkeepers.png` | PNG | `afterbirthp.a` #1710（`b8daacaa-d5a0c975`，`resources/gfx/effects/effect_000_specialshopkeepers.png`） | **256×256**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,gAMA,cHRM,iCCP,pHYs,tEXt,IDAT,IEND`；Alpha 透/半/不 55351/0/10185；24 色 RGB | 12,655 | `cfe540fa77521d706f6d4190361b2a55d0f03831d368174707c393dcd1f64c00` | `017.004_special shopkeeper.anm2` 唯一 Spritesheet（256×256）：12 帧越界 0 |
| `backdrop/0b_shop.png` | PNG | `afterbirthp.a` #3652（`e4e79e16-bba61777`，`resources/gfx/backdrop/0b_shop.png`） | **520×468**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,gAMA,pHYs,tEXt,IDAT,IEND`；Alpha 透/半/不 21632/0/221728；97 色 RGB | 52,520 | `8c2fc832bb3893f150e76527e4edd7f59a1dfcacb6b866920eecda59a5d0ae5e` | 静态底图，无 `.anm2`；越界不适用 |
| `backdrop/0b_shop_nfloor.png` | PNG | `afterbirth.a` #942（`4db85c45-9c38001a`，`resources/gfx/backdrop/0b_shop_nfloor.png`） | **338×338**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,pHYs,iCCP,cHRM,IDAT,IEND`；Alpha 透/半/不 14196/0/100048；26 色 RGB | 14,570 | `21001d52045e77aae3811a0e124c7bd93c48302580ea2078660c04d1ed61bf99` | 静态底图，无 `.anm2`；越界不适用 |
| `backdrop/0b_ultragreedshop.png` | PNG | `afterbirthp.a` #3653（`122677e5-6116c4f4`，`resources/gfx/backdrop/0b_ultragreedshop.png`） | **520×468**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,gAMA,pHYs,tEXt,IDAT,IEND`；Alpha 透/半/不 32404/0/210956；96 色 RGB | 52,590 | `3a2a04ba91e4d8756874324ec42bae9e68a1fa55306148e3010f0538b11f4f42` | 静态底图，无 `.anm2`；越界不适用 |
| `ui/shop_001_bitfont.png` | PNG | `afterbirthp.a` #2481（`08f57dcf-21be5c36`，`resources/gfx/items/shop/shop_001_bitfont.png`） | **128×128**；8-bit RGBA；尾随零字节 0 | 块 `IHDR,gAMA,cHRM,iCCP,pHYs,IDAT,IEND`；Alpha 透/半/不 13733/0/2651；13 色 RGB | 5,249 | `6f0545b267f230a2e682a0513cf85d630f802d1da0274227aa8c08ed93c7ea39` | `005.150_shop item.anm2` 唯一 Spritesheet（128×128）：80 帧越界 0 |
| `restock_machine/006.010_restockmachine.anm2` | ANM2 | `afterbirthp.a` #475（`0b6bb7e3-1c3119de`，`resources/gfx/006.010_restockmachine.anm2`） | XML 1.0；FPS=30；Version 6；默认 `Idle`；12 动画 / 284 图层帧 / 21 唯一裁剪 | 事件 0=Prize, 1=Explosion, 2=CoinInsert；图层 4；root 偏差 1；含帧图层 Delay 偏差 1 | 99,023 | `047291f0a01746996161c767cda2bbb57492129bda9e5404f1399ea2f5cf0eea` | **crop_violations=0**、trigger_violations=0；最大终点 `Items/Slots/Slot_010_RestockMachine.png` 160×144 ≤ 160×144 |
| `shopkeeper/017.001_shopkeeper.anm2` | ANM2 | `afterbirthp.a` #550（`ec8781ab-772bb7ee`，`resources/gfx/017.001_shopkeeper.anm2`） | XML 1.0；FPS=30；Version 103；默认 `Shopkeeper 1`；9 动画 / 12 图层帧 / 12 唯一裁剪 | 事件 无；图层 1；root 偏差 0；含帧图层 Delay 偏差 0 | 11,175 | `d8a3abf5105ee721f72b054d51a6c9a488206dfed910b2717b7ddad30d9362a5` | **crop_violations=0**、trigger_violations=0；最大终点 `effects/Effect_000_Shopkeepers.png` 256×192 ≤ 256×256 |
| `shopkeeper/017.004_special shopkeeper.anm2` | ANM2 | `afterbirthp.a` #553（`222452ef-c30174be`，`resources/gfx/017.004_special shopkeeper.anm2`） | XML 1.0；FPS=30；Version 103；默认 `Shopkeeper 1`；9 动画 / 12 图层帧 / 12 唯一裁剪 | 事件 无；图层 1；root 偏差 0；含帧图层 Delay 偏差 0 | 11,182 | `776fb7f5ea185f191ccfc4e005fd125f845785ceb5ed235a7528ad28f52b0659` | **crop_violations=0**、trigger_violations=0；最大终点 `effects/Effect_000_SpecialShopkeepers.png` 256×192 ≤ 256×256 |
| `ui/005.150_shop item.anm2` | ANM2 | `afterbirthp.a` #424（`2f22d2a0-555b9b43`，`resources/gfx/005.150_shop item.anm2`） | XML 1.0；FPS=30；Version 106；默认 `NumbersWhite`；3 动画 / 80 图层帧 / 20 唯一裁剪 | 事件 无；图层 3；root 偏差 1；含帧图层 Delay 偏差 0 | 26,618 | `919678335980328adf94d0293d3bc5664e4774833dbea69ad33712341cfb2698` | **crop_violations=0**、trigger_violations=0；最大终点 `items/shop/Shop_001_Bitfont.png` 128×96 ≤ 128×128 |

- **`.anm2` 数据瑕疵（如实记录，M5 以 `FrameNum` / 含帧图层 Delay 合计为准）**：① `006.010_restockmachine.anm2`：`CoinInsert` 的 `FrameNum=8` 而 `RootAnimation` 单帧 `Delay=1`（根影响）；`Death` 的 `Main` 层 4 帧 Delay 合计 **6.0** ≠ `FrameNum=8`（其余层无帧）；其余 10 个动画根/含帧图层 Delay 合计均等于 `FrameNum`。② `017.001_shopkeeper.anm2` 与 `017.004_special shopkeeper.anm2`：9 个动画全部 `FrameNum` = Root Delay = 图层 Delay 合计（偏差 0），无 Triggers。③ `005.150_shop item.anm2`：`Hearts` 的 `FrameNum=8` 而 Root Delay=3（根影响）；`NumbersWhite` / `NumbersRed` 均为 FrameNum 12 = Root 12 = 三层各 12。

### 7.2 表 7A-2：商店交互音效核验表（`assets/raw/shop/sfx/`，11 个 WAV）

> 全部 11 个文件：真实 `RIFF`/`WAVE` 头（`52 49 46 46 ... 57 41 56 45`）、`fmt ` 为 PCM（format tag 1）16-bit LE 单声道 44,100 Hz、`data` 长度非零、时长 > 0、峰值与 RMS > 0（非静音）；Python `wave` 回读帧数一致。归档来源均为实际 `decode` 字节，SHA-256 与磁盘一致。

| 本地路径（`assets/raw/shop/sfx/`） | 归档来源（archive #索引 / key） | `sounds.xml` SoundId / 样本路径（`sfx/` 根） | 格式 | 时长 (s) | 帧数 / 峰值 / RMS | 字节 | SHA-256 | 用途 / 说明 |
| --- | --- | --- | --- | ---: | --- | ---: | --- | --- |
| `coin_slot.wav` | `afterbirth.a` #2431（`2433ba6a-eaf801cf`） | SoundId **24** / `Feedback/coin slot.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.541655 | 23,887 / 1.0000 / 0.1869 | 47,818 | `be1f064124ef95eb01f11370d2c760f5742a6433235b66f826a89965acaa0a18` | 投币入槽候选（SoundId 24，sounds.xml 唯一样本） |
| `coin_insert.wav` | `afterbirthp.a` #9559（`d3709c80-344a8e21`） | SoundId **45** / `V2/CoinInsert.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.817619 | 36,057 / 0.8863 / 0.1224 | 72,218 | `3221e3364a471ad487c95f6a94d57d369cd6507680da9671d20826d0fdb286b8` | 现代版投币音候选（SoundId 45，V2 样本；补货机 `CoinInsert@6` 可优先试配） |
| `cash_register.wav` | `afterbirthp.a` #9938（`da4b5a0e-a4e27e9d`） | SoundId **274** / `cash_register.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.081769 | 47,706 / 0.9999 / 0.0543 | 95,562 | `97d156b2ee9988be2cc49b63f2d3733eebe0033a79e665df9baacdba60b7a254` | 收银机 / 成交候选（SoundId 274） |
| `penny_drop.wav` | `afterbirthp.a` #9315（`d922802f-7e25e69c`） | SoundId **233** / `Feedback/penny drop 1.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.523832 | 23,101 / 0.7185 / 0.0739 | 46,892 | `d82f198b52381e7204e70b52b66337a3cde0e2419984607da7883a857c6d646a` | 硬币掉落 / 付币候选（SoundId 233；取 afterbirthp.a 当前版，覆盖 afterbirth.a #2448 不同字节旧版） |
| `penny_pickup.wav` | `afterbirthp.a` #9576（`3e91b3f8-46c5d117`） | SoundId **234** / `V2/Pickup_Penny_02.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.674921 | 29,764 / 0.3812 / 0.0822 | 59,666 | `0f96e5f7285ad496ed47b1ee31e117f6131fe656fd98e15abc04d4b5416f300c` | 拾取硬币候选（SoundId 234） |
| `powerup_1.wav` | `afterbirth.a` #2454（`bba31462-b433925d`） | SoundId **128** / `Feedback/power up1.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.974694 | 42,984 / 1.0000 / 0.2222 | 86,012 | `febabe194e23ea16702755842252ec0aaa10fd91cd747147b023c8f321880819` | 购买 / 拾取道具 powerup 变体 1（SoundId 128） |
| `powerup_3.wav` | `afterbirth.a` #2450（`0890bc24-7dcd94af`） | SoundId **129** / `Feedback/power up 3.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 2.066417 | 91,129 / 1.0000 / 0.1622 | 182,302 | `58aff06480c79291895eb92cb9da056c92a6806b4709800268f65d1b3d0287a2` | 购买 / 拾取道具 powerup 变体 3（SoundId 129 首样本） |
| `slot_spawn.wav` | `afterbirth.a` #2457（`22af1ada-8383f66f`） | SoundId **255** / `Feedback/slotspawn 0.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.428367 | 18,891 / 0.8810 / 0.2144 | 37,826 | `d6b1c4f05630cacc1d3a5941f88a516a7f19855a6b42da229e2d6ba7d5948a8a` | 槽位 / 机器出货生成候选（SoundId 255 首样本） |
| `smoke_01.wav` | `afterbirthp.a` #9560（`ecde1459-bc164110`） | SoundId **286** / `V2/EnemyAppearSmoke01.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.435261 | 19,195 / 0.9229 / 0.3007 | 38,624 | `1411b88b18436fe76ff5594078a2d580c8c3cf3f4270eb2da7a5f02083d5f19c` | 机器冒烟 / 烟雾候选（SoundId 286 首样本） |
| `explosion_weak1.wav` | `afterbirthp.a` #9272（`21609e24-305f973f`） | SoundId **183** / `explosion_weak1.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.000000 | 44,100 / 1.0000 / 0.2373 | 88,244 | `32586dc05b59028ff59054ce755dde4ad19253c2c98938f9aa32f30192a132bd` | 补货机炸机弱爆炸候选（SoundId 183 首样本） |
| `explosion_strong1.wav` | `afterbirthp.a` #9269（`67ff2419-c41918f2`） | SoundId **184** / `explosion_strong1.wav` | PCM S16LE，1 ch，44,100 Hz，16-bit | 2.408413 | 106,211 / 1.0000 / 0.2418 | 212,560 | `18e32e2b2fd8e8de4afe9645d5a63047a35d87487c7c5e0c054d5d461ad97e75` | 补货机炸机强爆炸候选（SoundId 184 首样本） |

- 说明：`sounds.xml` 中未出现 `restock` 字样；补货机运作/炸机无专属命名音效，故按上表提供已核实的通用投币、出货、烟雾与爆炸候选，**不冒充“补货机专属音效”**。`Feedback/penny pickup 1.wav`、`portableslot_*.wav`、`crookedpenny.wav` 等虽存在于其他归档，但不在 `repentance` 版 `sounds.xml` 样本表中，未纳入。

### 7.3 表 7B：补货机 / 店主 `.anm2` 动画清单及接入说明（全部 FPS=30）

**B-1 补货机 `006.010_restockmachine.anm2`**（`afterbirthp.a #475`，DefaultAnimation=`Idle`，4 层 `Main` / `Slot1` / `Slot2` / `Slot3`，事件 `0=Prize`、`1=Explosion`、`2=CoinInsert`）

| 动画 | FrameNum | Loop | 图层帧数（Main/Slot1/Slot2/Slot3） | Delay 合计（各层） | Triggers | 关键裁剪（`slot_010_restockmachine.png`） | M5 接入说明 |
| --- | ---: | :---: | --- | --- | --- | --- | --- |
| `Idle` | 1 | `true` | 1/1/1/1 | 1/1/1/1 | — | Main：`(0,0,48,48)`；Slot 唯一裁剪 3 个（16×16，x=96..144, y=0..64） | 默认待机；主底座 48×48 `(0,0)` + 三个 16×16 槽轮静态图标 |
| `Initiate` | 8 | `false` | 6/6/6/6 | 8/8/8/8 | — | Main：`(0,0,48,48)`；Slot 唯一裁剪 3 个（16×16，x=96..144, y=0..64） | 投币启动 / 抖动预备 8 tick（≈0.267 s） |
| `Wiggle` | 18 | `true` | 18/18/18/18 | 18/18/18/18 | — | Main：`(0,0,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 循环抖动 18 tick（≈0.6 s）；重随期间循环播放（Slot 层 6 个 16×16 闪烁裁剪） |
| `Prize` | 10 | `false` | 1/10/10/10 | 10/10/10/10 | `Prize@0` | Main：`(0,0,48,48)`；Slot 唯一裁剪 10 个（16×16，x=96..144, y=0..64） | 出货 / 奖励演出 10 tick；`Prize@0` 触发点，可在此结算新货架 |
| `Death` | 8 | `false` | 4/0/0/0 | 6/0/0/0 | `Explosion@0` | Main：`(48,48,48,48)` | 炸机爆炸 8 tick；`Explosion@0`；注意 Main 层 Delay 合计 6.0 小于 FrameNum 8 |
| `Broken` | 1 | `true` | 1/0/0/0 | 1/0/0/0 | — | Main：`(48,48,48,48)` | 炸机后破损冒烟循环（Main `(48,48,48,48)`）；配 `smoke_01.wav` 与冷却，冷却结束自动回 `Idle` |
| `WiggleEnd` | 7 | `false` | 7/7/7/7 | 7/7/7/7 | — | Main：`(0,0,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 抖动收尾 7 tick；切回 `Idle` 前播放 |
| `CoinJam` | 7 | `false` | 7/7/7/7 | 7/7/7/7 | — | Main：`(48,0,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 卡币 / 故障变体 1（Main `(48,0,48,48)`）7 tick |
| `CoinJam2` | 7 | `false` | 7/7/7/7 | 7/7/7/7 | — | Main：`(48,0,48,48)`、`(0,48,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 卡币变体 2（Main 首帧 `(48,0)` 后切 `(0,48)`）7 tick |
| `CoinJam3` | 7 | `false` | 7/7/7/7 | 7/7/7/7 | — | Main：`(48,0,48,48)`、`(0,96,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 卡币变体 3（Main 首帧 `(48,0)` 后切 `(0,96)`）7 tick |
| `CoinJam4` | 7 | `false` | 7/7/7/7 | 7/7/7/7 | — | Main：`(48,0,48,48)`、`(48,96,48,48)`；Slot 唯一裁剪 6 个（16×16，x=96..144, y=0..64） | 卡币变体 4（Main 首帧 `(48,0)` 后切 `(48,96)`）7 tick |
| `CoinInsert` | 8 | `false` | 8/0/0/0 | 8/0/0/0 | `CoinInsert@6` | Main：`(96,64,32,32)`、`(2,77,35,5)` | 投币 8 tick；`CoinInsert@6`；Main 6 帧 `(96,64,32,32)` + 2 帧 `(2,77,35,5)`；根 Delay=1 异常，以 FrameNum 8 / 图层 Delay 合计 8 为准 |

- 补货机核验汇总：12 动画 / **284 图层帧** / 21 唯一裁剪；全部裁剪终点 ≤ **160×144**（最大 `(160,144)` = 图集尺寸）；**crop_violations=0**；Triggers 3 条（`Prize@0`、`Explosion@0`、`CoinInsert@6`）全部合法（`event_id` 存在且 `0 ≤ AtFrame < FrameNum`）；Root Delay 异常 1 条（`CoinInsert` 1 vs 8）、含帧图层 Delay 异常 1 条（`Death.Main` 6 vs 8）。

**B-2 商店店主 `017.001_shopkeeper.anm2`**（`afterbirthp.a #550`，`CreatedBy="robot"`，Version 103，DefaultAnimation=`Shopkeeper 1`，1 层 `body`，无事件 / 无 Triggers；Spritesheet `effects/Effect_000_Shopkeepers.png` → `shopkeeper/effect_000_shopkeepers.png`）

| 动画 | FrameNum | Loop | 关键帧数 / Delay 合计 | 裁剪 `(XCrop,YCrop,Width,Height)`（均 64×64） | 接入说明 |
| --- | ---: | :---: | --- | --- | --- |
| `Shopkeeper 1` | 2 | `true` | 1 / 2 | `(0,0,64,64)` | 默认待机循环（variant 1） |
| `Shopkeeper 2` | 4 | `true` | 2 / 4 | `(64,0,64,64)`；`(128,0,64,64)` | 待机循环变体 |
| `Shopkeeper 3` | 2 | `false` | 1 / 2 | `(192,0,64,64)` | 单次店主变体帧（按实体 variant 选用后回待机） |
| `Shopkeeper 4` | 4 | `true` | 2 / 4 | `(0,64,64,64)`；`(64,64,64,64)` | 待机循环变体 |
| `Shopkeeper 5` | 4 | `true` | 2 / 4 | `(128,64,64,64)`；`(192,64,64,64)` | 待机循环变体 |
| `Shopkeeper 6` | 2 | `false` | 1 / 2 | `(0,128,64,64)` | 单次店主变体帧（按实体 variant 选用后回待机） |
| `Shopkeeper 7` | 2 | `false` | 1 / 2 | `(64,128,64,64)` | 单次店主变体帧（按实体 variant 选用后回待机） |
| `Shopkeeper 8` | 2 | `false` | 1 / 2 | `(128,128,64,64)` | 单次店主变体帧（按实体 variant 选用后回待机） |
| `Shopkeeper 9` | 2 | `false` | 1 / 2 | `(192,128,64,64)` | 单次店主变体帧（按实体 variant 选用后回待机） |

- 店主核验汇总：9 动画 / 12 图层帧 / **12 个唯一 64×64 裁剪**，覆盖图集 `256×256` 的 `0..256 × 0..192` 区域（最大终点 `256×192` ≤ 256×256）；**crop_violations=0**；所有动画 `FrameNum = Root Delay = body Delay`（偏差 0 条），无 Triggers；`Shopkeeper 1/2/4/5` 为 `Loop=true`，其余为单次。可选特殊店主 `017.004_special shopkeeper.anm2`（`afterbirthp.a #553`，11,182 B，SHA-256 `776fb7f5ea185f191ccfc4e005fd125f845785ceb5ed235a7528ad28f52b0659`）+ `effect_000_specialshopkeepers.png`（`afterbirthp.a #1710`，12,655 B，SHA-256 `cfe540fa77521d706f6d4190361b2a55d0f03831d368174707c393dcd1f64c00`，256×256）动画结构/裁剪/时序与主店主完全一致（9 动画 / 12 帧 / 0 越界），仅图集配色与造型不同（特殊商店 / 特殊种子店主）。

**B-3（附）商店价签动画 `ui/005.150_shop item.anm2`**（`afterbirthp.a #424`，DefaultAnimation=`NumbersWhite`，3 层 `extra0` / `extra1` / `extra2`，无事件；Spritesheet `items/shop/Shop_001_Bitfont.png` → `ui/shop_001_bitfont.png`）

| 动画 | FrameNum | Loop | 各层关键帧 / Delay 合计 | 裁剪（`shop_001_bitfont.png` 128×128） | M5 接入说明 |
| --- | ---: | :---: | --- | --- | --- |
| `NumbersWhite` | 12 | `false` | 12/12/12 / 12/12/12 | `(0,0,16,16)`；`(16,0,16,16)`；`(32,0,16,16)`；`(48,0,16,16)`；`(64,0,16,16)`；`(80,0,16,16)`；`(0,16,16,16)`；`(16,16,16,16)`；`(32,16,16,16)`；`(48,16,16,16)`；`(64,16,16,16)`；`(80,16,16,16)` | 白色价格数字；三层 `extra0/extra1/extra2` 各 12 帧、逐帧 Delay=1；16×16 裁剪按 `(0..80, y=0)` 再 `(0..80, y=16)` 顺序对应 `0 1 2 3 4 5 / 6 7 8 9 ¢ $`，可三槽拼任意 `15¢ / 7¢` 价格 |
| `NumbersRed` | 12 | `false` | 12/12/12 / 12/12/12 | `(0,0,16,16)`；`(16,0,16,16)`；`(32,0,16,16)`；`(48,0,16,16)`；`(64,0,16,16)`；`(80,0,16,16)`；`(0,16,16,16)`；`(16,16,16,16)`；`(32,16,16,16)`；`(48,16,16,16)`；`(64,16,16,16)`；`(80,16,16,16)` | 红色特价数字；与白色共用同一套 16×16 裁剪与 12 帧时序，但 36 个图层帧全部使用红染色 Tint `RedTint=180, GreenTint=0, BlueTint=0, AlphaTint=255`（Root 帧仍为 255/255/255）→ 渲染为红字特价 `7¢` |
| `Hearts` | 8 | `false` | 0/8/0 / 0/8/0 | `(0,32,32,32)`；`(32,32,32,32)`；`(64,32,32,32)`；`(96,32,32,32)`；`(0,64,32,32)`；`(32,64,32,32)`；`(64,64,32,32)`；`(96,64,32,32)` | 心形价格 / 血量图标 8 帧 32×32（x=0..96, y=32..64），仅 `extra1` 层有帧；根 Delay=3 异常，以 FrameNum 8 / 图层 Delay 合计 8 为准 |

- 价签动画核验汇总：3 动画 / **80 图层帧** / 20 唯一裁剪；全部裁剪终点 ≤ **128×96**（≤ 图集 128×128）；**crop_violations=0**；`NumbersWhite`/`NumbersRed` 根与图层 Delay 偏差 0，`Hearts` 根 Delay=3 vs FrameNum=8（1 条，见上）；无 Triggers。


### 7.4 本节校验记录（临时脚本与报告，全部位于 `%TEMP%`）

- 定位 / 解码 / 校验脚本：`C:\Users\87909\AppData\Local\Temp\opencode\shop_verify\discover.py`、`inspect_assets.py`、`extract_shop.py`（只读复用 `C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`）；命令 `python extract_shop.py` → **exit 0**；完整报告：`...\shop_verify\shop_verify_report.json`；机器可读清单：`assets/raw/shop/shop_assets.json`（含 22 个文件逐项 PNG / ANM2 / WAV 结构、`overlay_hits` 覆盖命中、`non_existent_checks` 与 `backdrops_xml_shop_refs`）。
- 临时 pytest：`C:\Users\87909\AppData\Local\Temp\opencode\shop_verify\test_shop.py`；命令 `python -m pytest -q` → **9 passed**（exit 0；覆盖：`assets/raw/shop/` 恰好 23 个文件、22 个原始文件逐一与归档 `decode` 字节一致且 SHA-256 匹配、7 个 PNG 签名 / 全部块 CRC / 8-bit RGBA / 尺寸 / Alpha / 零尾随、补货机 12 动画 / 284 帧 / 21 唯一裁剪 / 0 越界 / 3 条 Triggers / 2 条延迟瑕疵、主店主与特殊店主 9 动画 / 12 帧 / 12 个 64×64 裁剪 / 0 越界 / 0 延迟偏差、`backdrops.xml` id 20/28 对照、价签动画 3 动画 / 80 帧 / 20 裁剪 / `NumbersRed` 红染色 `180/0/0` / `Hearts` 根延迟异常、11 个 WAV 的 RIFF 块遍历 / PCM S16LE 单声道 44.1 kHz / 时长 / 非静音 / SoundId 对照、`sounds.xml` 无 `restock` 字样、第七章台账（表 7A / 7A-2 / 7B 关键内容、22 个原始文件 SHA-256 全量出现、`shop_assets.json` 引用）、`PROJECT_PLAN.md` §4.5.6 升级关键字与 §5 衔接简注、目录边界及第六章产物完整（70 文件））。
- 契约回归：在项目根执行 `node --test tests/contracts.test.js` → **9 pass / 0 fail**（exit 0），未破坏任何既有文档契约断言。
- 产物清单：`assets/raw/shop/` 共 **23 个文件** = `shop_assets.json`（1）+ `restock_machine/` 2（`006.010_restockmachine.anm2`、`slot_010_restockmachine.png`）+ `shopkeeper/` 4（主店主 `.anm2` + 图集、特殊店主 `.anm2` + 图集）+ `backdrop/` 3（`0b_shop.png`、`0b_shop_nfloor.png`、`0b_ultragreedshop.png`）+ `ui/` 2（`005.150_shop item.anm2`、`shop_001_bitfont.png`）+ `sfx/` 11 个 WAV；全部原始文件与归档解码字节一致，无转码 / 缩放 / 占位文件。
- 边界：本次仅写入 `assets/raw/shop/`、追加本第七章并更新 `PROJECT_PLAN.md`（§4.5.6 升级与 §5 衔接简注）；未改动 `ARCHITECTURE.md`、`src/`、`main.js`、`preload.js`、`index.html`、`data/`、`tests/`、`assets/sprites/`、`assets/sfx/`；未执行 Git 操作；项目目录内无 `.py` / `.log` / `.tmp` 等临时文件残留（`assets/sprites/` 仍仅 5 个 `.gitkeep`，`assets/sfx/` 仍仅 `.gitkeep`；第六章 `assets/raw/items/` 70 个文件保持原样）。

---

## 八、桌面实体硬币与遗嘱主题 UI 备用素材（`assets/raw/coins/` & `assets/raw/ui_theme/`）

> 本章为 **M5.1**（见 `PROJECT_PLAN.md` §4.5.7）追加，不改动前文。全部素材沿用**只读 ARCH000 定点解码**（`C:\Users\87909\AppData\Local\Temp\opencode\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`；未运行 `ResourceExtractor.exe`、未联网、未执行 Git 操作）。提取与校验阶段仅向 `assets/raw/coins/`（**14 个文件**：7 `.anm2` + 6 PNG + `coins_assets.json`）与 `assets/raw/ui_theme/`（**51 个文件**：`paper/` 34 + `hearts/` 3 + `fonts/` 13 + `ui_theme_assets.json`）写入；磁盘文件与归档重新解码**逐字节一致**，零转码、零缩放、零重采样。

### 8.0 定位口径与覆盖优先级

- **硬币唯一事实源**：`repentance.a #12` 的 `resources-dlc3/entities2.xml`（547,768 B，`anm2root="gfx/"`）；`afterbirthp.a #69` 的 `resources/entities2.xml` 中 Type 5 / Variant 20 共 7 行与之逐项一致：subtype 1 Penny → `005.021_Penny.anm2`、2 Nickel → `005.022_Nickel.anm2`、3 Dime → `005.023_Dime.anm2`、4 Double Penny → `005.024_Double Penny.anm2`、5 Lucky Penny → `005.026_Lucky Penny.anm2`、6 Sticky Nickel → `005.025_Sticky Nickel.anm2`、7 Golden Penny → `005.027_Golden Penny.anm2`。`.anm2` 在归档内的真实 basename 为全小写（`005.021_penny.anm2` 等），按 `key_of` 大小写不敏感匹配；币面 `+1¢ / +5¢ / +10¢` 为游戏规则口径（`entities2.xml` 只含 subtype / name / anm2path / preload-snd，不含面值；衍生 4 种不臆造面值，清单记 `value_cents: null`）。
- **覆盖优先级**：`repentance.a`（`resources-dlc3/`）> `afterbirthp.a`（`resources/`）> `afterbirth.a`（`resources/`）> `graphics.a`（`resources/`）。5 个标准硬币 `.anm2` 取 `afterbirthp.a #361–#365` 与 `#366`（覆盖 `afterbirth.a #158–#162`；Afterbirth 旧版 `Appear` 全部帧只裁 `(0,16,32,16)`，Afterbirth+ 已改为 6 格轮转，旧版 Sticky Nickel `Appear` 33 帧且 `Touched` 无触发，差异均已记入 `coins_assets.json` 的 `superseded_or_lower_priority_versions`）；`005.027_golden penny.anm2` 取 `repentance.a #87`（与 `afterbirthp.a #367` 同字节）；`pickup_002_coin.png` / `pickup_002_coindouble.png` 仅存于 `afterbirth.a #800/#802`（覆盖 `graphics.a #1273/#1275` 的 Rebirth 544×192 旧图集），其余 4 张贴图取 `repentance.a #2331` 或 `afterbirthp.a #2451–#2453`。
- **UI 主题检索**：`gfx/ui/` 下**没有**名为 `deathscreen.png` 的独立文件——死亡遗嘱纸面位于 `death portraits.png` 的 Page 区域 `(192,0,224,256)`（由 `repentance.a #3003` 的 `death screen.anm2` 引用）与 `deedsmenu.png` 的 DeedsPaper 区域 `(0,0,192,224)`（由 `afterbirthp.a #8028` 的 `deedsdeathscreen.anm2` 引用）；暂停便签为 `pausescreen.png` / `pausescreen_small.png` / `pausescreen_mystuff.png` 三套主纸 + 页签 `menu_mystuff.png`；心形为 `ui_hearts.anm2/.png`（`repentance.a #3449/#3450`）与 `ui_hearts_small.png`（`afterbirthp.a #8961`）；`font/` 下仅 1 个 `.ttf`（`inconsolata-bold.ttf`，`afterbirthp.a #72`）、无 `.otf/.woff`，其余全部是 **BMFont 二进制 v3** `.fnt` + `_0.png` 字形图集。归档中不存在的文件名一律不引用、不凑数。

### 表 8A：桌面实体硬币与衍生硬币（`assets/raw/coins/`，7 个 `.anm2` + 6 个 PNG + `coins_assets.json`）

| 子类型 · 硬币（面值） | 真实 `.anm2`（归档来源 / key / 字节） | 贴图（归档来源 / key / 字节） | 动画列表（`FrameNum` / `Loop` / `Triggers`） | 越界与延迟校验 | `.anm2` SHA-256 |
| --- | --- | --- | --- | --- | --- |
| 1 · **Penny 铜币（+1¢）** | `005.021_penny.anm2`（`afterbirthp.a #361`；`6a9b9e7e-bb396bfd`；14,037 B；覆盖 `afterbirth.a #158`） | `pickup_002_coin.png`（`afterbirth.a #800`；`e545819a-9225616f`；4,485 B；覆盖 `graphics.a #1273`） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14；`AppearFast` 24，`DropSound@23` | **0 越界**（38 图层帧，最大 `(256,128)` = 图集 256×128）；Root / 图层延迟偏差 **0**；Triggers 2 条均在帧范围内 | `0da6694ba1dc68b210413af8f5b707de15bffe5554de3b1603ad9149ed926387` |
| 2 · **Nickel 镍币（+5¢）** | `005.022_nickel.anm2`（`afterbirthp.a #362`；`d632196b-49e67dae`；9,885 B） | `pickup_002_coinblack.png`（`afterbirthp.a #2451`；`56f9dc97-02e62784`；5,260 B） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14 | **0 越界**（26 图层帧，最大 `(256,128)`）；延迟偏差 **0** | `5396097ac3172ee4ffe0309ada5af70d5cf041bdceb9cd6caffaa112910a431f` |
| 3 · **Dime 银币（+10¢）** | `005.023_dime.anm2`（`afterbirthp.a #363`；`e1fcccd5-49f4d4cc`；9,964 B） | `pickup_002_coinsilver.png`（`afterbirthp.a #2452`；`f185ceef-c92196e2`；5,227 B） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14 | **0 越界**（26 图层帧，最大 `(256,128)`）；延迟偏差 **0** | `afe7e2ad7b4cefeb20c18c8737d32e69379dc96b2eebbe281dfc52fa3b26ac8b` |
| 4 · Double Penny（衍生；两枚叠放） | `005.024_double penny.anm2`（`afterbirthp.a #364`；`e72adddc-b2e17b5b`；9,868 B） | `pickup_002_coindouble.png`（`afterbirth.a #802`；`c9fe8eb5-325749fa`；4,744 B；覆盖 `graphics.a #1275`） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14 | **0 越界**（26 图层帧，最大 `(256,128)`）；延迟偏差 **0** | `f9890aa5a6374702b7ebb29d90a0eca009b470c5b3c141209acf4a65829ca75a` |
| 5 · Lucky Penny（衍生） | `005.026_lucky penny.anm2`（`afterbirthp.a #366`；`2581bc6b-f0ced936`；14,044 B） | `pickup_002_lucky_penny.png`（`afterbirthp.a #2453`；`9e254d62-4d7317d1`；4,764 B） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14；`AppearFast` 24，`DropSound@23` | **0 越界**（38 图层帧，最大 `(256,128)`）；延迟偏差 **0** | `d655edf8cc447bd1336b5dea56fc0b1b08081c13272eb2eb9b673aac6189697d` |
| 6 · Sticky Nickel（衍生） | `005.025_sticky nickel.anm2`（`afterbirthp.a #365`；`3bf4ff05-e3a9afb6`；10,507 B；覆盖 `afterbirth.a #162`） | 共用 `pickup_002_coinblack.png`（`afterbirthp.a #2451`） | `Idle` 30 / Loop；`Appear` 19，`DropSound@9`；`Collect` 14；`Touched` 12，`DropSound@1` | **0 越界**（26 图层帧，最大 `(256,128)`）；**已知延迟偏差**：`Touched` `FrameNum=12`，RootAnimation Delay **1（Δ-11）**，图层 Delay 合计 **10（Δ-2）**；其余 3 动画 0 偏差 | `d3bc56d27e0d8fda0876f6272ea6723bea1c6d857bc1efc77a933fceb0f5be8d` |
| 7 · Golden Penny（衍生；FPS=45） | `005.027_golden penny.anm2`（`repentance.a #87`；`770e7830-a5e05c79`；18,519 B；与 `afterbirthp.a #367` 同字节） | `golden_penny.png`（`repentance.a #2331`；`4c5c9c4a-dbddeaf5`；2,316 B；与 `afterbirthp.a #2470` 同字节） | `Idle` 30 / Loop；`Appear` 33，`DropSound@23`；`Collect` 14；`AppearFast` 24，`DropSound@23`；`Reappear` 24，`DropSound@16` | **0 越界**（51 图层帧，最大 `(256,128)`）；**已知延迟偏差**：`Reappear` `FrameNum=24`，RootAnimation Delay **14（Δ-10）**，图层 Delay 合计 24（正常）；其余 4 动画 0 偏差 | `82286971453095bbe74fb08a3751705b2e543ebd762896d5a712c7eea5f65e2e` |

- 7 个 `.anm2` 均为单图层 `body` → 单张 256×128 贴图，`Events` 均为 `0=DropSound`；**无独立硬币光效图层或特效贴图**。除 Golden Penny（FPS=45）外其余 FPS=30；7 个 `.anm2` 裁剪越界全部为 0，除 Sticky Nickel `Touched` 与 Golden Penny `Reappear` 两处已记录偏差外，其余 RootAnimation / 图层 Delay 均等于 `FrameNum`。
- 非 Variant 20 的硬币相关特效（`002.020_coin tear.anm2`、`009.007_coin projectile.anm2`、`1000.098_coinparticle.anm2`、`293.000_ultragreedcoins.anm2`、`coin_tears_player.png`、`familiar/wisps/coin.png` 等 13 条）只在 `coins_assets.json` 的 `excluded_related_coin_effect_assets` 登记，未提取。

**表 8A-1：硬币 PNG 核验（6 张均 256×128、8-bit RGBA、PNG 签名 `89 50 4E 47 0D 0A 1A 0A`、全部块 CRC 通过且无尾随字节）**

| 本地文件（`assets/raw/coins/`） | 归档来源（索引 / key / 原路径） | 透明 / 半透明 / 不透明像素 | 非透明 RGB 种数 | 字节 | SHA-256 |
| --- | --- | --- | ---: | ---: | --- |
| `pickup_002_coin.png` | `afterbirth.a #800`（`e545819a-9225616f`；`resources/gfx/items/pick ups/pickup_002_coin.png`） | 30,986 / 108 / 1,674 | 9 | 4,485 | `df0e66e5f0c8f81549a5e5710a3161338afc7f571dcd709a3995b2e225599be0` |
| `pickup_002_coinblack.png` | `afterbirthp.a #2451`（`56f9dc97-02e62784`；`resources/gfx/items/pick ups/pickup_002_coinblack.png`） | 30,986 / 108 / 1,674 | 8 | 5,260 | `6cf0468d43d06dd354561897c1ddaade72161e4af0a9d4d6cbc8682eb8b89430` |
| `pickup_002_coinsilver.png` | `afterbirthp.a #2452`（`f185ceef-c92196e2`；`resources/gfx/items/pick ups/pickup_002_coinsilver.png`） | 30,986 / 108 / 1,674 | 8 | 5,227 | `9bf7ccb8f7c98e429a26113c7f4ad386c10330999417ae6938aaaa0c6054845f` |
| `pickup_002_coindouble.png` | `afterbirth.a #802`（`c9fe8eb5-325749fa`；`resources/gfx/items/pick ups/pickup_002_coindouble.png`） | 30,141 / 162 / 2,465 | 10 | 4,744 | `4b1a60c5f46010940287ba7e272f706f8adecc57f1a5c568425785ed052f4b92` |
| `pickup_002_lucky_penny.png` | `afterbirthp.a #2453`（`9e254d62-4d7317d1`；`resources/gfx/items/pick ups/pickup_002_lucky_penny.png`） | 30,986 / 108 / 1,674 | 10 | 4,764 | `1e31fa596e184e3c5f7491bc4e393bbf7642f549ba7b9ce26f9bf9042ad07a4e` |
| `golden_penny.png` | `repentance.a #2331`（`4c5c9c4a-dbddeaf5`；`resources-dlc3/gfx/items/pick ups/golden_penny.png`） | 30,986 / 108 / 1,674 | 10 | 2,316 | `5fcc7794c982abc7b6d2d1b1112bacb800617988eda870eed56fa11e31a110d1` |

### 表 8B：遗嘱 / 便签纸、心形图标与字体实查（`assets/raw/ui_theme/`）

#### 表 8B-1：遗嘱 / 便签纸与涂鸦 UI（`paper/`，12 `.anm2` + 22 PNG；全部 PNG 签名 / CRC 通过，`.anm2` 越界另见 8B-4）

| 类别 | 本地文件（`assets/raw/ui_theme/paper/`） | 归档来源（索引 / key） | 尺寸 / 字节 / Alpha（透明 / 半透明 / 不透明） | 说明与裁切要点 |
| --- | --- | --- | --- | --- |
| 死亡遗嘱纸·主图集 | `death portraits.png` | `repentance.a #3334`（`6981cbe4-15e1e793`） | 512×256；30,679 B；79,224 / 0 / 51,848；8 色 | **`death screen.anm2` 的 Page 层裁切 `(192,0,224,256)` 即手写遗嘱纸**（“DEAR DIARY, TODAY I DIED…I LEAVE ALL THAT I OWN TO MY CAT GUPPY…GOODBYE CRUEL WORLD XOXO”）；其余区域为角色头像与地点文字 |
| 死亡遗嘱纸·主 `.anm2` | `death screen.anm2` | `repentance.a #3003`（`1127d2a5-71732980`） | XML；428,125 B | 1 动画 `Diary`（`FrameNum=732`、`Loop=true`、1,381 图层帧、9 图层、6 张 Spritesheet），无 Triggers；→ 官方原始越界点之一（见 8B-4） |
| 遗嘱纸配套涂鸦 | `death bosses.png` / `death enemies.png` / `death items.png` / `death portraits extra.png` / `seed paper.png` | `repentance.a #3330/#3331/#3332/#3333`；`afterbirth.a #2317` | 448×1024 / 1024×2048 / 320×640 / 160×256 / 91×63；依次 96,217 / 170,827 / 70,666 / 289 / 3,476 B | Boss `64×48` 格、Enemy `64×48` 格、Items `16×16` 格；`death portraits extra.png` 40,960 像素 alpha 全 0（官方透明占位，原样保留）；`seed paper.png` 为粉色种子便签 |
| Deeds 纸面 | `deedsmenu.png` | `afterbirthp.a #8030`（`24b1171d-b550a7fc`） | 320×448；10,959 B；45,517 / 2,921 / 94,922；6 色 | 上半 `(0,0,192,224)` 四格空纸（`deedsdeathscreen.anm2` 的 DeedsPaper 层）、下半 `(0,224,320,224)` 菜单空纸（`deedsmenu.anm2` 的 Paper 层）、右上 `(192,0,80,32)` “DEEDS” 标题 |
| Deeds 配套 | `deedsdeathscreen.anm2` / `deedsmenu.anm2` / `deedscharacters.png` | `afterbirthp.a #8028/#8029/#8027` | XML 428,678 B / XML 17,394 B / 432×192 PNG（22,046 B） | Afterbirth+ Deeds 版死亡便签（新增 DeedsPaper 192×224）与角色涂鸦；`deedsmenu.anm2` 2 动画 `Idle`/`PlayerCharacter`，0 越界；`deedsdeathscreen.anm2` → 见 8B-4 |
| 暂停便签 | `pausescreen.png` + `pausescreen.anm2` / `pausescreenstats.anm2` | `afterbirthp.a #8048`（`e97b6a81-b7dbbfde`）/#8047/#8049 | 400×256；13,104 B；45,801 / 2,038 / 54,561；10 色 | 主纸 `(0,0,240,208)` 即 “PAUSED!” 手绘便签（含属性涂鸦与 OPTIONS / RESUME GAME / EXIT GAME），同图集另有 INVITE / KICK / 空白便签 / 血迹；`pausescreen.anm2` 4 动画 `Idle`/`Appear`/`Dissapear`/`Cursor`，0 越界 |
| 暂停便签·小号 | `pausescreen_small.png` + `pausescreen_small.anm2` | `afterbirthp.a #8053`（`ae01fef9-b1db2af6`）/#8052 | 400×160；27,440 B；24,218 / 2,359 / 37,423；11 色 | 主纸 `(0,0,176,96)`；→ 官方原始越界点之一（7 帧隐藏层，见 8B-4） |
| 暂停便签·My Stuff | `pausescreen_mystuff.png` + `pausescreen_mystuff.anm2` + `menu_mystuff.png` | `afterbirthp.a #8051`（`1033f5ee-a523c009`）/#8050/#8847（`a18f2ee5-b6c539f6`） | 384×288；9,397 B；30,961 / 4,007 / 75,624；14 色；`menu_mystuff.png` 128×128、5,904 B | `pausescreen_mystuff.png` 主纸 `(0,0,320,272)` + 返回纸片 `(320,0,64,64)`；`menu_mystuff.png` 为 “MY STUFF!” 便签页签（被 `pausescreen.anm2` / `pausescreen_small.anm2` 的 MyStuff 层引用） |
| 命运纸条 | `effect_024.2_fortunepaper.png` + `ui_fortunepaper.anm2` | `afterbirth.a #1905`（`a2c6003f-3a9ffa84`）；`afterbirthp.a #8943`（`28a5d584-ac57f70b`） | 300×256；7,484 B；15,797 / 4,176 / 56,827；5 色 | 三张空白手绘纸条（上 64px 短条 / 中 80px 中条 / 下 112px 长条）；`ui_fortunepaper.anm2` 3 动画 `Text`/`Text2`/`Text3` → 官方原始越界点之一（见 8B-4） |
| 其他纸条 / 提示条 | `effect_cursepaper.png`、`seedunlockpaper.png` + `seedunlockpaper.anm2`、`endingsmenupaper.png`、`popup_beige.png`、`popup_white.png`、`prompt_yesno.anm2/.png`、`prompt_yesno_small.anm2/.png` | `graphics.a #1832`；`afterbirth.a #2296` / `afterbirthp.a #8824`；`repentance.a #3365`；`afterbirthp.a #8056` / `#8058`；`afterbirthp.a #8060` / `afterbirth.a #1921`；`afterbirthp.a #8062/#8063` | 168×35；256×128；512×256；`popup_beige.png` 223×44、5,850 B（4,634 / 1 / 5,177；6 色）；`popup_white.png` 223×44、5,846 B（4,634 / 1 / 5,177；7 色）；prompt 均 512×256 | `effect_cursepaper.png` 被 `ui_streak.anm2` 的 paper 层引用而非独立菜单；`endingsmenupaper.png` 被 `endingsmenu.anm2` / `onlinestatsmenu.anm2` 引用（repentance 512×256 覆盖 afterbirthp 512×272）；**`popup_beige.png` 为米色撕纸提示条、`popup_white.png` 为同布局白色撕纸提示条**；`prompt_yesno*` 为带 “Yes / No” 的纸面确认框（0 越界） |
| 涂鸦图标 | `hudpickups.png` + `hudpickups.anm2`（技术底图 `bgblack.png`） | `repentance.a #3350`（`245275d6-0f82a4cf`）/#3349（`ae98f7df-f1bf006c`）；`graphics.a #2019` | 128×128；8,189 B；12,502 / 257 / 3,625；92 色；`bgblack.png` 120×68 RGB 纯黑 2,826 B | 硬币 / 炸弹 / 钥匙 / 心 / 电池等 16×16 手绘小图标；`hudpickups.anm2` 2 动画 `Idle` 17 帧（图层 Delay 合计 17 = FrameNum，Root Delay=3，偏差 -14）/ `Destination` 13 帧（图层 13 = FrameNum，Root Delay=1，偏差 -12），0 越界；`bgblack.png` 为暂停 `.anm2` 的 Background 层引用底图（非纸面纹理） |

#### 表 8B-2：原版心形图标（`hearts/`，3 个文件）

| 文件（`assets/raw/ui_theme/hearts/`） | 归档来源（索引 / key / 字节 / SHA-256） | 实测 |
| --- | --- | --- |
| `ui_hearts.anm2` | `repentance.a #3449`（`8064b083-54f49fd0`；19,765 B；`f69effd564d55174dde2d48980a84a78ad5054dd65c7c289d95bbcd35808ec65`） | 覆盖 `afterbirthp.a #8959` / `afterbirth.a #2347`；**24 个静态动画、每动画 1 帧（16×16；`CurseHeart` 32×32）、`FrameNum=1`、`Loop=true`、`Delay=1`**；最大裁切终点 `(112,64)` = 图集 112×64；**0 越界、0 Root/图层延迟偏差、无 Triggers**；唯一贴图 `ui_hearts.png` |
| `ui_hearts.png` | `repentance.a #3450`（`5177a9fa-243f0a0b`；6,527 B；`1128d1695f6fd96037f1622a6688fef00bb1de8665e7b8ab689e7d81c1315510`） | 112×64；8-bit RGBA；4,060 / 1,098 / 2,010；51 色；覆盖 `afterbirthp.a #8960` / `afterbirth.a #2348` / `graphics.a #2299`（80×32 旧版） |
| `ui_hearts_small.png` | `afterbirthp.a #8961`（`6abbdc1f-d2cb1786`；3,688 B；`75e4bdd09623d33aa9d99a9021825db3eed38cd343abecf7f4744ebfc9c6c352`） | 112×64；8-bit RGBA；6,060 / 337 / 771；28 色；小号/简化心形图集；**全部 19 个 v2 归档（含 7 个本地化归档）共 4,289 个 `.anm2` 解码检索 `ui_hearts_small` 0 命中**（代码直绘贴图，无配套 `.anm2`） |

24 个动画与裁切 `(XCrop,YCrop,Width,Height)`（动画定义顺序）：`RedHeartFull (0,0,16,16)`、`RedHeartHalf (16,0,16,16)`、`BlueHeartFull (0,16,16,16)`、`BlueHeartHalf (16,16,16,16)`、`BlackHeartFull (32,16,16,16)`、`BlackHeartHalf (48,16,16,16)`、`WhiteHeartHalf (48,0,16,16)`、`EmptyHeart (32,0,16,16)`、`WhiteHeartOverlay (64,0,16,16)`、`GoldHeartOverlay (64,16,16,16)`、`CoinHeartFull (80,0,16,16)`、`CoinHeartHalf (80,16,16,16)`、`CoinEmpty (96,0,16,16)`、`BoneHeartFull (64,32,16,16)`、`BoneHeartHalf (80,32,16,16)`、`BoneHeartEmpty (96,32,16,16)`、`RottenBoneHeartFull (64,48,16,16)`、`RottenBoneHeartHalf (80,48,16,16)`、`RottenHeartFull (32,48,16,16)`、`RottenHeartHalf (48,48,16,16)`、`BrokenHeart (96,48,16,16)`、`BrokenCoinHeart (48,32,16,16)`、`HolyMantle (32,32,16,16)`、`CurseHeart (0,32,32,32)`。红心满/半/空 = `RedHeartFull` / `RedHeartHalf` / `EmptyHeart`，魂心（蓝心）= `BlueHeartFull` / `BlueHeartHalf`，黑心 = `BlackHeartFull` / `BlackHeartHalf`。

#### 表 8B-3：字体实查（`fonts/`，13 个文件：1 TTF + 6 `.fnt` + 6 图集 PNG）

| 字体（本地文件） | 归档来源 | 格式 | 字形 / 图集 / 行高 / 字距 | 结论与接入建议 |
| --- | --- | --- | --- | --- |
| `inconsolata-bold.ttf`（108,360 B） | `afterbirthp.a #72`（`4ea5347a-cfc0ea8f`；sha `76a242626e1c791b6945060d7a61b5b61f6f1c6b364b6c7868a30af1ef44b623`） | **TrueType（sfnt `00010000`）**：Inconsolata Bold，18 表（`cmap/glyf/head/hhea/hmtx/loca/maxp/name…`），UPM 2048，799 字形 | — | **归档内唯一可直接被 CSS `@font-face` 加载的字体**；但为等宽无衬线、**非手绘**，只适合数字 / 调试文本，不能冒充以撒手绘标题或数字字 |
| `upheaval.fnt` + `upheaval_0.png`（21,281 B / 21,737 B） | `afterbirthp.a #93/#96`（`de3658e1-bdd0a318` / `b388960d-6e474504`） | **BMFont 二进制 v3**（`BMF\x03`，blocks 1/2/3/4） | Upheaval Pro；1,060 字形（拉丁 / 西里尔 / 数字）；512×512；lineHeight 18 / base 15；kerning 0 | 白色手绘标题字体（Canvas 直绘首选） |
| `upheavalmini.fnt` + `upheavalmini_0.png`（2,008 B / 1,381 B） | `afterbirthp.a #94/#95`（`5bffe76e-b585500b` / `c9effbda-8d310797`） | BMFont v3 | Upheaval Mini 1；96 字形；128×128；lineHeight 7 / base 6 | 小号手绘标题 / 按钮字 |
| `teammeatfont16bold.fnt` + `_0.png`（5,131 B / 22,573 B） | `afterbirthp.a #89/#90`（`22499f38-a55e7aef` / `4986ce24-32d20a5b`） | BMFont v3 | Team Meat Font X HappyZCool；251 字形（A–Z / a–z / 0–9 齐全）；512×128；lineHeight 25 / base 22 | 经典手绘马克笔粗体 16px |
| `teammeatfont20bold.fnt` + `_0.png`（5,131 B / 31,390 B） | `afterbirthp.a #91/#92`（`6b698a53-88e8935a` / `5a4debff-86cbd85a`） | BMFont v3 | 同上；251 字形；512×256；lineHeight 32 / base 28 | 手绘标题 / HUD 数字 20px |
| `pftempestasevencondensed.fnt` + `_0.png`（6,427 B / 9,700 B） | `afterbirthp.a #79/#80`（`242ca458-e894f971` / `503f9b44-9bb3f301`） | BMFont v3（含 block 5） | PF Tempesta Seven Condensed；303 字形；**25 对 kerning**；512×256；lineHeight 13 / base 11 | 像素窄体数字 / 分数 / 货币 / 箭头符号（数字与状态值首选） |
| `luaminioutlined.fnt` + `luaminioutlined_0.png`（1,983 B / 1,992 B） | `afterbirthp.a #77/#78`（`92c9663e-e3c187d7` / `d9146eaa-4eed4ed3`） | BMFont v3 | LuaMini；95 个 ASCII 字形；`outline=1`；128×128；lineHeight 12 / base 11 | 小号描边 UI 字体 |

- **仅登记未提取**（元数据见 `ui_theme_assets.json` → `fonts_detail.survey_only_not_extracted`）：`teammeatex10/12/16`（Team Meat Extended，45,974 字形；4096×2048 单页 / 3×2048×2048 三页 / 4096×4096 单页，PNG 约 4.97 / 6.55 / 9.76 MB，属正文体量非标题/数字）、`cjk/lanapixel`（19,436 字形，2048×2048，2,325 对 kerning）、`japanese/mplus_10r`（6,991 字形）、`mplus_12b`（7,233 字形）、`terminus8_0.png`（256×128；配套 `.fnt` 仅存于 `fonts.a`）；`fonts.a` 为 version 1（LZW）旧字体归档（10 条），当前 ARCH000 v0/v2 解码器不支持且条目已被 `afterbirthp.a` / `graphics.a` 覆盖，未解码未提取。
- **接入结论**：手绘 / 像素字体全部为 **BMFont 二进制 v3 `.fnt` + `_0.png` 字形图集**，CSS `@font-face` 无法直接加载；Electron 面板推荐 Canvas 2D 直读 `.fnt`（block 4 每字形 20 B：`id,x,y,w,h,xoffset,yoffset,xadvance,page,chnl`；block 5 kerning 每对 10 B），`imageSmoothingEnabled=false` + 整数倍最近邻缩放，白色字形用离屏 canvas 着色（`source-in`）；`inconsolata-bold.ttf` 可 `@font-face` 加载但仅作数字 / 调试兜底，若必须用 DOM 文本呈现手绘风则需离线将 BMFont 烘焙为 WOFF2/TTF 或预渲染 PNG。

#### 表 8B-4：如实记录的 4 个官方旧 `.anm2` 原始越界点（原始字节未改、清单未伪造 0 越界）

| 文件（`assets/raw/ui_theme/paper/`） | 裁剪越界帧数（总 / 可见 / 隐藏） | 具体位置与原因 |
| --- | --- | --- |
| `death screen.anm2`（`repentance.a #3003`） | **32 / 32 / 0**（总 1,381 帧，其余 1,349 帧 0 越界） | `Diary` 的 Enemy 层 31 帧裁切 `(962,y,64,48)`（y=0..1440 步长 48，Visible=true），`x+w=1026` 超出 `death enemies.png`（1024×2048）右缘 **2px**；空名图层（`seed paper.png`）1 帧 `(0,0,128,64)` 超出 `seed paper.png`（91×63）右缘 37px / 下缘 1px |
| `deedsdeathscreen.anm2`（`afterbirthp.a #8028`） | **31 / 31 / 0**（总 1,386 帧，其余 1,355 帧 0 越界） | 同 Enemy 层 31 帧 `(962,y,64,48)` 超出 `death enemies.png` 右缘 2px；Seed 层在此版本为 0 帧 |
| `pausescreen_small.anm2`（`afterbirthp.a #8052`） | **7 / 0 / 7**（总 112 帧） | `Menu Title` 层在 `Appear` 3 帧 + `Dissapear` 4 帧裁切 `(16,208,96,32)`，`y+h=240` 超出 `pausescreen_small.png`（400×160）下缘 80px；7 帧全部 `Visible=false`（隐藏图层陈旧裁切，永不显示），**可见帧 0 越界** |
| `ui_fortunepaper.anm2`（`afterbirthp.a #8943`） | **30 / 30 / 0**（总 30 帧） | 唯一贴图 `effect_024.2_fortunepaper.png` 实查仅 300px 宽（`afterbirth.a #1905` 300×256；`graphics.a #1830` 300×300），而 `Text (0,0,416,64)` 右缘超 116px、`Text2 (0,64,304,80)` 与 `Text3 (0,144,304,112)` 右缘各超 4px；纸条实际像素均在 x<300 内，按 300px 宽度裁切显示即可 |

- 其余 9 个 `ui_theme` `.anm2`（`deedsmenu.anm2`、`pausescreen.anm2`、`pausescreenstats.anm2`、`pausescreen_mystuff.anm2`、`seedunlockpaper.anm2`、`prompt_yesno.anm2`、`prompt_yesno_small.anm2`、`hudpickups.anm2`、`ui_hearts.anm2`）裁剪越界均为 **0**；`deedsmenu.anm2` 的 `FrameNum=0`（静态/代码驱动）以及 `pausescreen*` / `pausescreen_small` / `hudpickups` 的 RootAnimation 单帧占位偏差，均逐动画如实记录在 `ui_theme_assets.json` 的 `duration_check`（不是裁剪越界）。`death screen.anm2` 等 4 个文件的越界详情（层名、帧号、裁剪、图集尺寸、溢出像素）同样逐帧列在 `anm2_assets` → `crop_bounds.violation_details`。
- **未提取的相邻素材**：`gfx/ui/stage/death screen.anm2`（`repentance.a #3398`，332,760 B，nightmare 过场版，非主死亡界面）、`achievement/paper.png` 与 `paper_plus.png`（两者同字节 5,342 B，为成就图标而非纸面底板）、`gfx/ui/sketches*.png` / `sketch.png` / `isaacdailysketches.png` 等主菜单草图。

### 8.1 本章校验记录（临时脚本与报告，全部位于 `%TEMP%`）

- 提取脚本：`C:\Users\87909\AppData\Local\Temp\opencode\coins_ui_theme_work\extract_coins.py`、`extract_ui_theme.py`（只读复用 `...\isaac_tools\isaac_vita_halve_sfx.py` 的 `Archive.decode`）；独立校验脚本 `verify_all.py` 与 pytest `test_outputs.py`；命令 `python -m pytest test_outputs.py -q -p no:cacheprovider` → **4 passed**，`python verify_all.py` → `errors: []`。
- 实测结果：`assets/raw/coins/` 恰 **14 个文件**（13 素材 + `coins_assets.json`），`assets/raw/ui_theme/` 恰 **51 个文件**（50 素材 + `ui_theme_assets.json`）；63 个素材文件全部与归档重新解码**逐字节一致**且 `Archive.verify` 通过；36 张 PNG 独立校验签名 / 全部块 CRC / IHDR 8-bit RGBA（`bgblack.png` 为 RGB）/ Alpha 统计 / SHA-256；7 + 13 个 `.anm2` 独立解析核对动画名、`FrameNum`、`Loop`、Triggers、裁剪越界与延迟偏差；6 套 BMFont 独立解析 `.fnt`（blocks 1–5，全部字形矩形落在声明图集内）且与 `_0.png` 尺寸一致；`inconsolata-bold.ttf` 独立解析 sfnt 表、name、UPM 与字形数。
- 边界：提取与校验阶段仅向 `assets/raw/coins/`、`assets/raw/ui_theme/` 写入素材与清单，未改动项目代码、测试与其他素材目录；未运行 `ResourceExtractor.exe`、未执行 Git 操作；临时脚本与报告全部位于 `%TEMP%`，项目目录无临时文件残留。

---

## 九、开源像素中文字体（`assets/fonts/`）

> 本章为 2026-12-26 收尾增补，不改动前文。落盘仅 `assets/fonts/`（**6 个文件**，合计 **728,090 B**）；字体来自官方 GitHub Releases API 最新正式版 `TakWolf/fusion-pixel-font` 的 `12px-proportional-zh_hans` 官方 WOFF2 产物，未经转码、子集化或内部改名；未运行 `ResourceExtractor.exe`，未执行 Git 操作。

### 9.1 选型、来源与许可证

| 项目 | 实测 / 约定 |
| --- | --- |
| 选定字体 | **Fusion Pixel Font (缝合像素字体) 12px Proportional zh-Hans**（上游名 `Fusion Pixel Font (缝合像素字体)`；fontTools 读取内部 family `Fusion Pixel 12px Prop zh-Hans`、style `Regular`、PostScript `Fusion-Pixel-12px-Prop-zh-Hans-Regular`；源变体 `12px-proportional-zh_hans`） |
| 版本 | **`2026.11.10`**（GitHub Releases API `/releases/latest` 返回的最新正式版：`prerelease=false`、`draft=false`，发布时间 `2026-11-09T20:53:07Z`；与字体 name 表 ID 5 一致） |
| 官方来源 | 仓库 `https://github.com/TakWolf/fusion-pixel-font`；Release 页 `https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10`；Release API `https://api.github.com/repos/TakWolf/fusion-pixel-font/releases/latest`；下载源 `https://github.com/TakWolf/fusion-pixel-font/releases/download/2026.11.10/fusion-pixel-font-12px-proportional-otf.woff2-v2026.11.10.zip` |
| 源归档 | `fusion-pixel-font-12px-proportional-otf.woff2-v2026.11.10.zip`；**4,913,064 B**；SHA-256 `4a0bab32ebb6ca0525f87024f3adbacf409a74b0fc8373d5345c93b1b7cbb075`（与 Release API `digest` 一致）；归档成员 `fusion-pixel-12px-proportional-zh_hans.otf.woff2` 与落盘字体逐字节一致 |
| 许可证 | **SIL Open Font License, Version 1.1（SPDX：`OFL-1.1`）**；官方归档 `OFL.txt` 原样保存为 `LICENSE_FONT.txt`（4,418 B，SHA-256 `bc518cf64b8032c07690f33cc270c35c179255a6ac8efa7c165ebae7e8f76a63`）；官方归档随附的 3 份第三方字形许可原样保留在 `licenses/`，合规链完整 |
| 字体内部元数据 | `WOFF2` / `OTF/CFF`（`wOF2` + `OTTO`，14 张表）；`unitsPerEm=1200`、`usWeightClass=400`；**37,678 字形**；最优 Unicode `cmap`（Windows platform 3 / encoding 10 / format 12）**38,213 码点** |
| 容器与解析校验 | WOFF2 头 `length=694,824`、`totalSfntSize=5,140,620`、`totalCompressedSize=694,734`；`fontTools 4.62.1`（Brotli 1.2.1）完整解压并解析全部表无报错；解压后 sfnt 精确 `5,140,620 B`；**1,417 个目标非空白字符**的 CFF 轮廓全部非空；Pillow 12.3.0 / FreeType 栅格烟测通过（4,916 个墨迹像素） |

### 9.2 `assets/fonts/` 文件清单（6 个文件）

| 本地文件（`assets/fonts/`） | 字节 | SHA-256 | 说明 |
| --- | ---: | --- | --- |
| `isaac_pixel_cjk.woff2` | 694,824 | `4f0ccc75b874c97b79d0cbfa5babcd51d1fdc7da5be4ddc7f2895ccae3bc301d` | 主字体文件（官方归档成员原样提取；WOFF2 / OTF-CFF，未转码、未子集化） |
| `LICENSE_FONT.txt` | 4,418 | `bc518cf64b8032c07690f33cc270c35c179255a6ac8efa7c165ebae7e8f76a63` | 字体主许可证：官方归档 `OFL.txt` 原样保存（SIL OFL 1.1，Copyright © 2022 TakWolf） |
| `font_manifest.json` | 14,712 | `7704644a8b364d0db6c40cd50db7fe50fc911345442934e376cf7f9440c6796f` | 机器可读字体清单（字体元数据 / 官方来源 / 许可证 / 真实覆盖率 / CSS `@font-face` 摘要 / 校验记录） |
| `licenses/ark-pixel/OFL.txt` | 4,412 | `3ab41567e68e3988ba1ef16dd2644eca95ca5648ea12e7d46e6287fc0bbe5aee` | 官方归档随附第三方字形许可（Ark Pixel Font，OFL-1.1）原样保留 |
| `licenses/cubic-11/OFL.txt` | 5,364 | `2b6e5938e5cffa0b9e183bd05f8c363e174e7ebed1a0556e2855fd1707fa2188` | 官方归档随附第三方字形许可（Cubic 11 等，OFL-1.1）原样保留 |
| `licenses/galmuri/LICENSE.txt` | 4,360 | `86a3ee9495f942f0243f18c103da9faca27adb88142613edb8bb852e56c892c1` | 官方归档随附第三方字形许可（Galmuri，OFL-1.1）原样保留 |

### 9.3 真实 `cmap` 覆盖率校验（逐字核验，非文件大小拍板）

> 语料来源：只读读取本仓库 `assets/raw/items/items_catalog.json` 全部 **721 条**道具的 `name_zh` + `description_zh`，加用户指定的 21 组面板 UI 短语（51 个去重汉字/标点）及只读提取的 `panel.html` 可见文本与 `src/panel/panel.js` 字符串字面量（320 个去重 UI 汉字/标点）。目标字符定义为汉字 + 中文/CJK 标点；每个去重字符在字体最优 `cmap` 中必须映射到非 `.notdef` 且在 glyph order 中的字形。

| 语料 / 门槛 | 命中 / 去重字符 | 覆盖率 | 缺失 |
| --- | ---: | ---: | --- |
| **主门槛：`name_zh` + 面板 UI** | 1100 / 1100 | **100.00%** | 无 |
| `name_zh`（汉字 + 中文标点） | 945 / 945 | **100.00%** | 无 |
| `name_zh` 全部非空白字符（含 ASCII） | 971 / 971 | **100.00%** | 无 |
| `description_zh`（汉字 + 中文标点） | 813 / 813 | **100.00%** | 无 |
| `description_zh` 全部非空白字符（含 ASCII） | 831 / 831 | **100.00%** | 无 |
| 721 条道具全量（名称 + 描述，汉字 + 中文标点） | 1302 / 1302 | **100.00%** | 无 |
| 721 条道具全量（仅汉字） | 1297 / 1297 | **100.00%** | 无 |
| 721 条道具全量（全部非空白字符，含 ASCII） | 1334 / 1334 | **100.00%** | 无 |
| 面板 UI：用户指定 21 组短语 | 51 / 51 | **100.00%** | 无 |
| 面板 UI：`panel.html` 可见文本 + UI 属性 | 277 / 277 | **100.00%** | 无 |
| 面板 UI：`src/panel/panel.js` 字符串字面量 | 134 / 134 | **100.00%** | 无 |
| 面板 UI：实读 HTML + JS 合并 | 320 / 320 | **100.00%** | 无 |
| 面板 UI：指定短语 + 实读源码合并 | 332 / 332 | **100.00%** | 无 |
| 补充：721 条道具全量 + 面板 UI（汉字 + 中文标点） | 1385 / 1385 | **100.00%** | 无 |
| 补充：721 条道具全量非空白 + 面板 UI | 1417 / 1417 | **100.00%** | 无 |

- **结论：全部目标语料 100% 命中，缺失字清单为空（0 个缺字）**；主门槛 1100/1100 远超 ≥99% 要求；全量道具 + 面板 UI 合计 1385/1385。全部 1417 个非空白目标字符（含 ASCII）均通过 `BoundsPen` 非空轮廓核验，非仅 `cmap` 占位。
- **非目标符号提示**：面板 JS 文案中的装饰性符号 `✓` 不在该字体 `cmap`（`¢`、`×` 在），不属汉字/标点门槛；已在 `font_manifest.json` 的 `coverage.panel_ui.non_target_panel_symbols` 如实登记，并建议 CSS 字体栈保留系统回退字体。
- 以上统计的机器可读全量明细（含每类缺失字符/码点、各 `sounds` 来源文件 SHA-256、`cmap` 子表、字体表列表）见 `assets/fonts/font_manifest.json` 与 `%TEMP%\baby_plum_font_work\validation_report.json`。

### 9.4 推荐 CSS `@font-face` 与接入摘要

```css
@font-face {
  font-family: "IsaacPixelCJK";
  src: url("../../assets/fonts/isaac_pixel_cjk.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
```

- 相对 URL 从 `src/panel/panel.css` 解析为 `assets/fonts/isaac_pixel_cjk.woff2`（清单 `url_resolution_verified: true`）；推荐字体栈 `"IsaacPixelCJK", "Microsoft YaHei UI", "PingFang SC", sans-serif`；像素对齐建议使用 12px 或 12px 整数倍。`panel.css` 本任务未改动，接入时把上述声明落入其 `@font-face` 即可直接加载。
- 校验脚本与完整报告仅位于 `%TEMP%\baby_plum_font_work\`（`validate_font.py`、`validation_report.json`）；校验脚本两次运行（写入清单、逐字节复核）均通过，项目目录无临时文件。

---

## 十、主菜单纸面 UI 与纸张 / 菜单音效（`assets/raw/ui_theme/main_menu/`）

> 本章为 2026-12-26 收尾增补，不改动前文。目录共 **48 个文件**（**3,475,513 B**）：既有 **35 个文件** = 34 个主菜单 UI 原始素材（20 PNG + 14 `.anm2`）+ `main_menu_assets.json`，即撕边纸 / 图钉 / `►` 指针 / ON-OFF 像素开关 / 滑块 / 投影等；本任务新提 **13 个文件** = 12 个原版纸张 / 菜单 WAV + `sfx/ui_sfx_assets.json`。全部沿用只读 ARCH000 解码；未运行 `ResourceExtractor.exe`，未执行 Git 操作。

### 10.1 总览与目录口径

| 分组 | 文件数 | 字节 | 说明 |
| --- | ---: | ---: | --- |
| `main_menu/*.png`（主菜单 UI 贴图） | 20 | 334,765 | 撕边纸主菜单 / 设置纸面（浅粉白 + 米色暗纸）/ 标题纸框 / 角色菜单纸框 / 九宫格撕边纸 / 统计 / 图鉴 / Gamma / 控制器选择 / 确认纸框 / 图钉 / `►` 指针 / 开关 / 滑块 / 便签 / 投影 / 暗角；19 张 8-bit RGBA + 1 张 8-bit RGB（`emptyscreen.png` 480×270 全不透明） |
| `main_menu/*.anm2`（主菜单动画定义） | 14 | 213,047 | 全部 XML 合法；9 个裁剪越界 0，5 个含官方原始数据越界（共 39 帧，均为透明边距 / 外部贴图 / 陈旧文字帧，不影响可见纸面像素，详见 10.1 与 `main_menu_assets.json`）；动画时长口径以裁剪矩形与图层顺序为准 |
| `main_menu/sfx/*.wav`（原版 UI 纸张 / 菜单音效） | 12 | 913,576 | 全部 RIFF/WAVE、PCM S16LE、单声道 44.1 kHz、有效峰值 > 0 且非静音；字节与归档解码逐字节一致（见 10.3） |
| `main_menu/main_menu_assets.json`（主菜单 UI 清单） | 1 | 1,954,829 | SHA-256 `2aeaae7e6a6a4233ff021dbf51a9f2280e2765a79b1e876df8bd7416e14a1f51`；schema `baby_plum_pet.main_menu_assets.v1`；含 34 个素材逐项来源 / SHA-256、145 个逻辑路径扫描、本地化覆盖、`anm2` 逐动画裁剪与时长核验、未提取候选说明 |
| `main_menu/sfx/ui_sfx_assets.json`（音效清单） | 1 | 59,296 | schema `baby_plum_pet.ui_sfx_assets.v1`；含 12 个 WAV 的 SoundId / 样本路径 / 归档索引与 key / RIFF 头 / 时长 / 峰值 / RMS / SHA-256、发现证据与未命中项 |
| **合计** | **48** | **3,475,513** | 35 个既有文件 + 13 个新提音效文件 |

**扫描与覆盖口径（来自 `main_menu_assets.json`）**

- 扫描目录 `gfx/ui/main menu/`：基础归档（`repentance.a` / `afterbirthp.a` / `afterbirth.a` / `graphics.a`）共 260 条归档条目 → 145 个逻辑文件（98 PNG + 47 `.anm2`）；本轮提取 **20 PNG + 14 `.anm2` = 34 个素材**，`all_png_signature_and_crc_ok=true`、`all_archive_mount_checks_pass=true`、`disk_bytes_equal_archive_decode=true`。
- 本地化覆盖仅登记、不提取：10 个本地化归档（`afterbirth_jp.a`、`afterbirth_kr.a`、`afterbirthp_jp.a`、`repentance_de.a`、`repentance_es.a`、`repentance_fr.a`、`repentance_jp.a`、`repentance_kr.a`、`repentance_ru.a`、`repentance_zh.a`）共 509 条同名覆盖，涉及 106 / 145 个逻辑文件；已选 34 个素材命中 187 条本地化覆盖，均保持中性基础版（逐条见 `directory_scan[].localized_override_hits` 与 `images.*.overlay_hits`）。
- 未提取候选（`not_extracted_candidates_summary.policy`）：只取纸面底图 / 撕边纸框 / 图钉 / 指针 / 开关滑块 / 投影暗角 / 干净小纸片；不倾倒角色动画、联机 / 存档 / 种子 / 键位 / 图鉴功能菜单与草图大图集。分组：同构变体未取；功能专用/主题重叠菜单未取；非纸面素材（Logo/草图/溅渍/光标/壁纸瓦片/数字条/角色动画）；已在 ../paper/ 存在（不重复提取）；存档幻灯片画作/标记（37 个文件：36 个 256×144 画作 + 1 个 momsheartcheckmarks.png 64×16 标记）；非纸面菜单底板，不提取。全部逐条见 `directory_scan`（145 条）。
- 关键区域：`gamemenu.png` 主纸 `(0,0,480,270)` + 图钉 + `►` 指针 `(0,304,32,32)`；`optionsmenu.png` / `optionsmenudark.png` 三段九宫格纸体 + 指针 `(235,24,18,22)` + ON/OFF 像素开关（原图竖排，使用旋转 90°）+ 滑块；`titlemenu.png` 中央空白撕边纸框；`charactermenubg.png` 32×32 图钉 `(480,0,32,32)`；`statsmenu.png` / `bestiarymenu.png` / `gammamenu.png` / `controllerselectmenu.png` 均含 `►` 指针；`pageswapwidget.png` 翻页便签 + 图标/按钮；`prompt_rebirthdata.png` 导入确认纸框；`emptyscreen.png` 480×270 草稿底纸；`menushadow.png` 纸片投影；`menuoverlay.png` 480×270 暗角遮罩。
- 官方原始 `.anm2` 裁剪越界如实登记（不伪造 0 越界）：`optionsmenu.anm2` 27 帧（OnOff 透明边距列 x+w=257 超 256 右缘 1px）、`titlemenu.anm2` 8 帧（Drawing 底边透明 4px）、`controllerselectmenu.anm2` 1 帧（Drawing3 右/下各 1px 透明边距）、`seedwidget.anm2` 1 帧（Text 第 2 帧 `(0,256,140,64)` 为官方陈旧帧）、`gamemenu.anm2` 2 帧（引用未提取的外部贴图 `splashes.png` / `seedwidget.png`）；其余 9 个 `.anm2` 越界 0。裁剪越界共 39 帧，详见 `validation_summary.anm2_checks` 与 `official_raw_data_crop_overhangs`。

### 10.2 主菜单纸面 UI 原始素材清单（34 个文件：20 PNG + 14 `.anm2`）

| 本地文件（`main_menu/`） | 类型 | 归档来源（archive #索引 / key） | 字节 | 说明 / 用途 | SHA-256 |
| --- | --- | --- | ---: | --- | --- |
| `bestiarymenu.anm2` | anm2 | `afterbirthp.a` #8741（`1550ce0d-7cc6708e`） | 5,316 | 图鉴菜单 .anm2（Idle 7 tick Loop；Paper1/Paper2/Title/Cursor1/Cursor2 及 sketches.png 草图引用） | `5f099685abcd20402f28217bf1e2c7ce5c20b6b2dd96e36116e4039f464ab78d` |
| `bestiarymenu.png` | png | `afterbirthp.a` #8742（`2f313e44-89847e5d`） | 10,571 | 图鉴菜单纸面（512×256）：两张并排干净撕边纸 Paper1 (0,0,240,230)、Paper2 (240,0,230,230)，竖排标题条 (470,0,40,100)（rot=-90），30×30 指针 (480,110,30,30)（可 rot=180° 兼作左右箭头） | `83d517bba925d1d3cb47b39e0090052b0655360ff7d0fc3a067838423dfd2dfc` |
| `challengedoodles.png` | png | `afterbirthp.a` #8743（`4aed5e39-96c995ba`） | 1,280 | 挑战菜单稀疏涂鸦叠加层（128×256，透明底，仅 497 个不透明像素；被 challengemenu.anm2 的 Doodles 层引用） | `5edfc00ad923634934052ab14eaac284ec685066b7cef69bef13092034693970` |
| `challengemenucustom.anm2` | anm2 | `afterbirthp.a` #8745（`d785b948-037cb557`） | 14,012 | 自定义挑战纸框 .anm2（Main/Piece1..Piece5/Bottom/Cursor 共 8 动画，逐段定义 9-slice 纸框；其余 Sketch 层为涂鸦位置） | `41567f7b329bbfa3260d54c12c6df85d4c3fec3198f9d6bcb81f9db427d3a9c9` |
| `challengemenucustom.png` | png | `afterbirthp.a` #8746（`06882e1f-79c04d56`） | 14,084 | 自定义挑战纸框（512×512）：可纵向 9-slice 的撕边纸——“CUSTOM CHALLENGES” 顶段 (0,0,256,48) + 5 段可重复中段 Piece1..5（各 256×32，y=48..208）+ 底段 (0,208,256,48)，另含 16×16 小 ► 指针 (272,0,16,16) 与四周涂鸦 | `3ac4effbb86a52067d852ea39db51d4fbc288e5d219fa47cf7177c2eb35b864f` |
| `charactermenu.png` | png | `repentance.a` #3354（`b85fafc1-3b9610ee`） | 65,754 | 角色菜单图集（512×1024）：可用纸面部分为 “WHO AM I?” 撕边纸框 (0,0,480,270) 与左右箭头 (0,272,32,16)/(32,272,32,16)；其余 y≥288 为角色属性/文字，不属纸面素材（charactermenu.anm2 未提取，仅引用其裁剪表） | `8bfc51fa6b9d0751c93213d30f1813a0c69c1c8ac5e4513c200b2341a7048336` |
| `charactermenubg.anm2` | anm2 | `repentance.a` #3357（`b9ad8553-b984c67e`） | 12,792 | 角色菜单背景 .anm2（Idle/Face0/Face1/SwapOut/SwapIn；BG (0,0,480,270)、Pin (480,0,32,32)、PaperBit (0,270,64,48)、Paper 取 CharacterMenu.png (0,0,480,270)、BG2 取 (64/288,270,224,224)） | `975ed7b5d1b0d8bc3084d9b02c24f6f8e1524c4c469eec02fd607044a375b99e` |
| `charactermenubg.png` | png | `repentance.a` #3358（`c79124ca-9061436d`） | 8,001 | 角色菜单背景图层（512×512）：透明底 480×270 涂鸦墙纸 + 独立 32×32 图钉 (480,0,32,32) + 小撕纸片 (0,270,64,48) + 两帧 224×224 圆框小人草图 (64/288,270)（BG2 草图帧，非纸面） | `8069ac7e777a2a9c903b1d128834ecd9925037e67d1f923e6cca849c1ec6b686` |
| `controllerselectdecorations.png` | png | `afterbirth.a` #2260（`67fa418b-961a9ee0`） | 4,418 | 控制器选择涂鸦装饰（128×128，透明底）：手柄涂鸦 (1,1,112,83)、“YAY!” 手写字 (2,91,55,35) 与 “GAME!” 手写字 (59,91,70,38)（原版 Drawing3 以 rot=300 绘制） | `efb1ea0ff045f680fe6c216803a86bb4bc3c2b7d8579c305c493b70a61f9ccfa` |
| `controllerselectmenu.anm2` | anm2 | `afterbirthp.a` #8759（`2b0c264e-d2599135`） | 3,856 | 控制器选择 .anm2（Idle 1 tick；Paper (0,0,200,224)、Cursor (234,24,19,22)、Drawing1-3 取 controllerselectdecorations.png、Drawing4 (198,165,56,83)） | `53acc76b7cc32ec8d7b74af8a48a0d63ef9e1cdc0335c3191f8a47555db4bd39` |
| `controllerselectmenu.png` | png | `afterbirth.a` #2262（`10d21265-ee9dc6f0`） | 7,190 | 控制器选择纸面（256×256）：“PLUGGED IN” 撕边纸 (0,0,200,224)、► 指针 (234,24,19,22)、纸面右下圆头小人涂鸦 (198,165,56,83) | `161dcf1666ecfc77d5695aebe55b7f78c23a0d65e3493407091c3de00e28a3e5` |
| `emptyscreen.png` | png | `afterbirth.a` #2265（`9617cabb-0152153a`） | 6,307 | 草稿纸涂鸦底图（480×270 全不透明；底色 (204,190,187)，5,699 个涂鸦像素：ISaac 字样、妈妈腿、十字星、吃豆人脸等；无 .anm2，代码直用） | `5552db361e6e5e7ed6028187ddc9ef7ae945d8d7fb1c47560d48ec23045abf61` |
| `gamemenu.anm2` | anm2 | `repentance.a` #3366（`08f3ef77-cc714dfe`） | 12,068 | 主菜单 .anm2（Idle 1 tick；Main 取 (0,0,480,270)，Cursor (0,304,32,32)，Item1..Item6 词条，DailyPaper 引用 SeedWidget.png，Stain/Sketch 引用 splashes.png/sketches2.png） | `ea11d9559724c537094f365ca3642edcf4aa9747c29712bc672e31ba8f24f535` |
| `gamemenu.png` | png | `repentance.a` #3367（`6ce0da6e-eb954ded`） | 17,873 | 主菜单撕边纸场景（图钉×2 + 浅粉白撕边主纸 + 右侧米色便签 + 四周手绘涂鸦，480×270 主区）；另含 ► 三角指针与 6 组手绘菜单词条 | `1af0693d6edcabb7f35fef4c4a23e9ae02224589bf3fe08f5ed112c89f33f67a` |
| `gammamenu.anm2` | anm2 | `afterbirthp.a` #8771（`7a226ecd-46383b52`） | 10,816 | GAMMA 菜单 .anm2（Idle/Appear/Counter/Dissapear；Paper (0,0,208,160)、Cursor (235,25,18,21)、Counter 12 帧数字） | `0b3a19e19abcd901da781e75ca2f8d9022d4dd5f73e6d9103db0210f234457b7` |
| `gammamenu.png` | png | `afterbirthp.a` #8772（`fbf1c704-ceb639f9`） | 7,834 | GAMMA 设置纸面（256×256）：“GAMMA / GAMMA / EXPOSURE / OFFSET” 撕边纸 (0,0,208,160)、► 指针 (235,25,18,21)、12 帧 16×16 数字/符号计数 (208..240,48..96 步长 16) | `b7cbc50f78b4cdc83f4845e89992043862f61d9f3e650d31df300ad5fa63f94a` |
| `menuoverlay.png` | png | `graphics.a` #2225（`3a4a4b43-5dc6ac52`） | 65,424 | 径向暗角遮罩（480×270；中心 alpha=0、四角 210、上边中点 83；全半透明/全透明，无全不透明像素；无 .anm2 于 main menu 目录，被 cutscene intro/epilogue/final 引用） | `41eeac194e99e0dc370576eb9cd73175d3a8930b5e72b5c38f289800ea8c8fa9` |
| `menushadow.anm2` | anm2 | `afterbirthp.a` #8781（`6eacbcf0-fb107181`） | 1,184 | 菜单投影 .anm2（Idle 1 tick；Main 裁切 (0,0,256,149)） | `97af167de1706b62514962d8ea315a3d9cd42e818b0959199ec4fe45b7242ca4` |
| `menushadow.png` | png | `graphics.a` #2226（`bd895cc7-633b7964`） | 7,567 | 菜单纸片柔和投影（256×150；alpha 0..87 全半透明；menushadow.anm2 Main 裁切 (0,0,256,149)） | `42e3e5568ebdfd3f57c12fb750a3de3b6c734acfd7309b018337e4ad57d381b3` |
| `optionsmenu.anm2` | anm2 | `afterbirthp.a` #8794（`7be81796-92aaa38b`） | 113,604 | 设置菜单 .anm2（36 动画：PaperTop/PaperMiddle/PaperBottom 组装纸体；Cursor (235,24,18,22)；OnOff 帧0=ON (235,127,22,40)、帧1=OFF (236,74,21,39) 均 rot=90；Adjustor1 滑块帧表；各选项词条裁剪） | `97bb7512a57b31c92c7b9ec06be786b22a1f647fefcf86e1c0f9073619a1ac6c` |
| `optionsmenu.png` | png | `afterbirthp.a` #8795（`41d0faad-a47ff172`） | 19,154 | 设置菜单“OPTIONS”浅粉白纸面（256×512）：三段式撕边纸主体（PaperTop/PaperMiddle/PaperBottom）、► 三角选择指针、ON/OFF 开关（原图竖排，使用旋转 90°）、刻度条/圆点滑块（Adjustor1 圆点/刻度条 11 档）与选项文字 | `9948409df6de4789077825576ed8d47cc3acd76f6ab175112cc2fc48fb81c8ae` |
| `optionsmenudark.png` | png | `afterbirthp.a` #8796（`beea0a4f-ed4a7972`） | 18,845 | 设置菜单“OPTIONS”米色/暗纸变体（256×512；纸体主色 (199,178,154) vs optionsmenu.png 的 (233,218,223)，Alpha 掩码逐像素相同，裁剪表与 optionsmenu.anm2 通用；无独立 .anm2） | `abb49309223dc7f393c3bd9d36075b7e97c29c27904364870f8c7f1b1e5647e0` |
| `pageswapwidget.anm2` | anm2 | `repentance.a` #3371（`5bb0d924-5e6947d9`） | 2,427 | 翻页便签 .anm2（Idle 1 tick；Paper (0,0,64,48)、Icon (64,0,24,24)、Button (88,24,24,24)） | `b8a64786771ec7c784386952a031fd6f386791ee9bdfa78cdb15965ba7a83294` |
| `pageswapwidget.png` | png | `repentance.a` #3372（`67a0c27b-261c161c`） | 4,534 | 翻页小纸片组件（128×64）：折角小撕边便签 (0,0,64,48) + 24×24 图标 (64,0,24,24) + 24×24 按钮 (88,24,24,24) | `95bc9af29551075fc1ba8f36e8a5dccb1dc9ff48687a1293fb7bbbbbc625e4a3` |
| `prompt_rebirthdata.anm2` | anm2 | `afterbirthp.a` #8799（`0f8d7c40-7d74d641`） | 12,204 | 导入存档确认框 .anm2（Idle/Appear/Disappear/ShowBlank/DisappearBlank；Paper (0,0,400,192) 与空白版 (0,208,400,192)，Cursor (480,0,32,32)，事件 0=ShowText） | `f422d894b9fd1348c150c02168e6223f09e2145699606986b21954b358b50636` |
| `prompt_rebirthdata.png` | png | `repentance.a` #3373（`6d70b20a-d5dd74bf`） | 26,790 | 导入存档确认纸框（512×512）：带字纸 (0,0,400,192)（“Would you like to import your save…” + Yes/No）、同尺寸空白撕边纸 (0,208,400,192)、32×32 ► 指针 (480,0,32,32) | `ca1ae96218fde6c5b2dd691f2aba35ccedfbca549ff64cf21bfb0a3ee4d274c3` |
| `seedwidget.anm2` | anm2 | `afterbirthp.a` #8825（`6acb24da-3442eecb`） | 2,678 | 种子便签 .anm2（Idle 1 tick；Paper (0,0,144,96)、Button (0,160,48,32)、Text 两帧 (0,96)/(0,256) 140×64） | `2931203f41aa5240c836e4c0054ca159553ff5adadd3dd210f1103b0d29baf2a` |
| `seedwidget.png` | png | `afterbirthp.a` #8826（`a6256f71-0d2e7d32`） | 13,776 | 种子/每日挑战便签组件（512×256）：便签纸卡 (0,0,144,96)（gamemenu.anm2 DailyPaper 引用）、TAB 键帽图标 (0,160,48,32)（anm2 层名 Button，实图为斜放的 TAB 键帽提示，非纸片）、两段文字 (0,96,140,64)/(0,256,140,64) | `d7e5ab9c9cefb7db096add48d81ca7f3b72a230eaef0295af5939f3542cf3dc8` |
| `statsmenu.anm2` | anm2 | `afterbirthp.a` #8828（`c8119f79-5640010c`） | 11,905 | 统计菜单 .anm2（Idle 1 tick；Paper1/Paper2/Cursor/Counter(10 帧数字)/MenuItems1-4/Stats1/ExtraStats 等 14 图层） | `dcb3531b484e8b5539d8483b00b548b54209c24fc4ed2ab111741c45a9932054` |
| `statsmenu.png` | png | `afterbirthp.a` #8829（`63279230-af46f2ef`） | 16,602 | 统计菜单纸面（256×512）：两张干净空白撕边纸 Paper1 (0,0,208,224)（顶部浅灰 STATS + 小猫涂鸦）与 Paper2 (0,336,208,176)，► 指针 (234,24,19,21)，0-9 计数数字 (208..240,64..112 步长 16)，菜单文字条 | `3dde24e5d93a11fedad4d20964eba7338a0ff3a8f005fc6b6e7a89fb301fa3af` |
| `titlemenu.anm2` | anm2 | `repentance.a` #3392（`5d40c1df-3e73eda4`） | 6,544 | 标题菜单 .anm2（Idle 40 tick Loop：Background (0,0,480,272)、Drawing 8×5 tick 交替 (0,384)/(160,384)、Logo/LogoShadow 取 logo.png） | `47e896f33b5c7b6fecb10f8c5a4547ef95ba9cd601f86a012bd12a7d06981fd2` |
| `titlemenu.png` | png | `repentance.a` #3393（`5828ffd6-e8aa4787`） | 13,525 | 标题菜单纸面（480×540）：上半 (0,0,480,272) 为涂鸦墙纸 + 中央空白手绘撕边纸框；下半透明区含两幅 “PRESS START” 涂鸦 ((0,384,156,160) 与 (160,384,156,160))；Logo 另取自 logo.png（未提取） | `1aff4fdcd55da657a0d6186b6c6a7c5f9dadb357008286eb84ce4eb8c3df2a2c` |
| `winstreakwidget.anm2` | anm2 | `afterbirthp.a` #8833（`7eddbcb1-eb993c50`） | 3,641 | 连胜纸牌 .anm2（Idle/Bad/Good；Main (0,0,128,96)；Icon Good=(64,96,32,32)、Bad=(96,96,32,32)） | `7c857abe4fae33f7beb9deb8198364956bbbeb4e6ea6b586abfe1e69e5bca92c` |
| `winstreakwidget.png` | png | `repentance.a` #3386（`2129f53b-11ce7aa6`） | 5,236 | 连胜纸牌（128×128）：倾斜撕边纸 “WIN STREAK” (0,0,128,96) + 正向/负向两枚 32×32 图标（Good (64,96,32,32)、Bad (96,96,32,32)） | `a7970955af838a39f7f5ad5b986274cbfdf56b30f477d1a4b37072c70dd2db1d` |

### 10.3 原版纸张 / 菜单音效清单（`main_menu/sfx/`，12 个 WAV）

> 全部 WAV 为原版归档原始字节，零转码 / 零重采样 / 零音量归一化；独立脚本重新解码归档并逐字节对比通过。`sounds.xml` 以 `repentance.a`（`resources-dlc3/sounds.xml`，#4177，key `1df68f5d-f91c5f36`，87,180 B，722 个 `<sound>`）为准，并与 `afterbirthp.a`（#10412，key `456bfc4a-073eb293`，124,145 B，1,008 个 `<sound>`）及 `afterbirth.a`（#2643，key `456bfc4a-073eb293`，31,161 B，286 个 `<sound>`）交叉核对；SoundId / 样本路径均逐项匹配。

| 本地文件（`main_menu/sfx/`） | 类别 | SoundId | 样本路径（`sounds.xml`） | 选用归档 #索引 / key | 字节 | 时长 (s) | 有效峰值（归一化 / dBFS） | RMS | SHA-256 |
| --- | --- | ---: | --- | --- | ---: | ---: | --- | ---: | --- |
| `paper_in.wav` | `paper_in`（纸张滑入 / 摊开） | 17 | `V2/paper_in.wav` | `afterbirthp.a` #9614（`37c9e8f0-81a2f37d`） | 80,494 | 0.911451 | 0.9806 / -0.17 dBFS | 0.0544 | `f79e4dabe1261eab66746572b11c2247c5e97751ddf3bd4ba988fe81a797ed04` |
| `menu_note_appear.wav` | `paper_in`（纸张滑入 / 摊开） | 283 | `V2/Menu_NoteAppear.wav` | `afterbirthp.a` #9568（`2303b045-d7838b22`） | 83,070 | 0.898435 | 0.2179 / -13.23 dBFS | 0.0166 | `ab6c4ed7428aa21893d0fb7c5428fabef677b306e9e763786f2ab7eecc3ebc0b` |
| `paper_out.wav` | `paper_out`（纸张滑出 / 收起） | 18 | `V2/paper_out.wav` | `afterbirthp.a` #9615（`140396d1-40154f4e`） | 106,124 | 1.202041 | 0.6103 / -4.29 dBFS | 0.0478 | `4cb40aee5fb27a7c5afb3059177bad615465183642b968780884b32ee36c4ffb` |
| `menu_note_hide.wav` | `paper_out`（纸张滑出 / 收起） | 284 | `V2/Menu_NoteHide.wav` | `afterbirthp.a` #9569（`6661dda6-53d45ddb`） | 75,796 | 0.816054 | 0.1825 / -14.78 dBFS | 0.0141 | `4bf0bff1aaae657c44d8b786e4c9f70128674f8f0f83f21aeb4952f313d24503` |
| `book_page_turn.wav` | `page_turn`（书页翻动 / 撕页） | 8 | `Feedback/book page turn.wav` | `afterbirth.a` #2426（`729d31d0-a4972ca7`） | 45,032 | 0.510068 | 0.9235 / -0.69 dBFS | 0.0700 | `78e46e4dcb99ac9cb21a7849ae040bb0d716c3fa4d4b6b4724c3c338ad63a2cc` |
| `character_menu_flip_light.wav` | `page_turn`（书页翻动 / 撕页） | 569 | `CharacterMenuFlipLight.wav` | `repentance.a` #3597（`9604fac3-39a358dc`） | 146,288 | 1.614898 | 0.3519 / -9.07 dBFS | 0.0540 | `e6ac4b1f13bd5e045dc157093e62569dbe566a98142300853062b046357097c3` |
| `character_menu_flip_dark.wav` | `page_turn`（书页翻动 / 撕页） | 570 | `CharacterMenuFlipDark.wav` | `repentance.a` #3596（`06d1b14d-3ea3f44c`） | 254,100 | 2.837279 | 0.9802 / -0.17 dBFS | 0.1542 | `0c3b036d8b9ccbaaf79f7920790c3ef908953c6c50bc5491ba0470a175e41432` |
| `character_menu_rip.wav` | `page_turn`（书页翻动 / 撕页） | 571 | `CharacterMenuRip.wav` | `repentance.a` #3598（`d1fa098b-5a6899ce`） | 76,300 | 0.821655 | 0.4319 / -7.29 dBFS | 0.0269 | `6b64c35b66e221c85de6245535d9434e180bc2fafb02fb758e1c3b95c83cb02e` |
| `character_select_left.wav` | `menu_switch`（菜单选项切换 / 滚动） | 194 | `Feedback/character select left.wav` | `afterbirth.a` #2465（`9ce84e17-8bcb534e`） | 3,292 | 0.036825 | 0.9431 / -0.51 dBFS | 0.2058 | `3ffddb1b37fe438b1b3375b385155372aa12ce0696404523bd3d0c45598f42a1` |
| `character_select_right.wav` | `menu_switch`（菜单选项切换 / 滚动） | 195 | `Feedback/character select right.wav` | `afterbirth.a` #2466（`dbab66aa-cd1e8e6f`） | 3,230 | 0.036122 | 0.9135 / -0.79 dBFS | 0.1935 | `15f899d3bb35b0dcc6118da0af70548aab3bc87ea548ead1f73a13b8494a3057` |
| `menu_scroll.wav` | `menu_switch`（菜单选项切换 / 滚动） | 282 | `V2/Menu_Scroll.wav` | `afterbirthp.a` #9570（`d617bb05-2dd84a16`） | 32,976 | 0.330658 | 0.0875 / -21.16 dBFS | 0.0059 | `37eb929dc0c896991a1cbc980d240c9648f82dce561e8d14898484f3420d2912` |
| `beep.wav` | `menu_confirm`（确认 / 提示音） | 171 | `Feedback/beep.wav` | `afterbirth.a` #2463（`04caf61b-bff68a08`） | 6,874 | 0.077438 | 0.2588 / -11.74 dBFS | 0.1001 | `e8e4092a5ca8fb7c14ae8230e6f6e041f103442b887e6b5bbe51a5b7ccdc9825` |

**音效类别覆盖与如实记录**

- **纸张滑入 / 摊开（如 paper in / book page 等）**：有；文件：`paper_in.wav`, `menu_note_appear.wav`。命中原版 V2/paper_in.wav（SoundId 17）与 V2/Menu_NoteAppear.wav（SoundId 283，便签弹出）。
- **纸张滑出 / 收起（如 paper out 等）**：有；文件：`paper_out.wav`, `menu_note_hide.wav`。命中原版 V2/paper_out.wav（SoundId 18）与 V2/Menu_NoteHide.wav（SoundId 284，便签收起）。
- **书页翻动（如 page turn 等）**：有；文件：`book_page_turn.wav`, `character_menu_flip_light.wav`, `character_menu_flip_dark.wav`, `character_menu_rip.wav`。命中 Feedback/book page turn.wav（SoundId 8）与角色菜单翻页/撕页 CharacterMenuFlipLight/Dark/Rip.wav（SoundId 569/570/571）。
- **菜单选项切换 / 确认拨动（如 character select / menu / beep / click 等）**：有；文件：`character_select_left.wav`, `character_select_right.wav`, `menu_scroll.wav`, `beep.wav`。命中 Feedback/character select left/right.wav（SoundId 194/195）、V2/Menu_Scroll.wav（SoundId 282）、Feedback/beep.wav（SoundId 171，确认/提示候选）；未发现专用 confirm/click 菜单音效（clicker_static.wav 为 Clicker 道具音效，已排除）。

- **有则提、无则记无**：归档中**不存在**文件名为 `confirm` 的 UI 音效，也不存在通用 `ui_click` / `menu_click` / `button_click` 文件（`filelist.txt` 全量 18,992 行，`/sfx/` 关键词命中 34 条：`confirm` 0 条、`click` 仅 1 条且为道具音效 `resources/sfx/v2/clicker_static.wav`）。因此确认 / 拨动以 **`beep.wav`（SoundId 171）** 承接，`clicker_static.wav`（SoundId 81，Clicker 道具专属 static）已明确排除、不冒充菜单点击声；`flip_poof.wav`（856）、`LazarusFlipDead/Alive`（583/582）、`bookofshadows.wav`（1026）等仅同名混淆项，均未纳入。音效用途标注为基于已验证样本名 + SoundId 的候选绑定，未反汇编 UI 调用点。
- **来源与优先级**：`book_page_turn.wav` / `beep.wav` / `character_select_left.wav` / `character_select_right.wav` 仅存于 `afterbirth.a`（4 个）；`paper_in.wav` / `paper_out.wav` / `menu_note_appear.wav` / `menu_note_hide.wav` / `menu_scroll.wav` 取 `afterbirthp.a`（5 个）；`character_menu_flip_light.wav` / `character_menu_flip_dark.wav` / `character_menu_rip.wav` 在 `afterbirthp.a` 与 `repentance.a` 同字节双份，按优先级取 `repentance.a`（3 个；`duplicate_locations` 记录与 `afterbirthp.a` 逐字节一致）。
- **机器可读清单**：`assets/raw/ui_theme/main_menu/sfx/ui_sfx_assets.json`（59,296 B，SHA-256 `9e3e9406f647f4bda5b8f7ccc71a9057e81df9316dafb07dbad34d9776709332`；`schema=baby_plum_pet.ui_sfx_assets.v1`）。

### 10.4 主菜单与音效校验记录（临时脚本全部在 `%TEMP%`）

- 提取 + 校验脚本：`C:\Users\87909\AppData\Local\Temp\baby_plum_ui_sfx_work\extract_validate_ui_sfx.py`；独立 pytest：`...\baby_plum_ui_sfx_work\test_ui_sfx.py`；命令 `python -m pytest "%TEMP%\baby_plum_ui_sfx_work\test_ui_sfx.py" -q -p no:cacheprovider` → **5 passed**（exit 0）。报告：`%TEMP%\baby_plum_ui_sfx_work\ui_sfx_report.json`。
- 实测：sfx 目录恰 **13 个文件**（12 WAV + `ui_sfx_assets.json`），全目录 `main_menu/` 恰 **48 个文件**；12 个 WAV 全部通过 RIFF/WAVE 块遍历、PCM 16-bit LE、单声道 44.1 kHz、时长 > 0、有效峰值 > 0 且非静音校验；逐个与归档重新 `Archive.decode` 字节一致且 `Archive.verify` 为真；三处 `CharacterMenuFlip*` 双份副本逐字节一致。主菜单既有 34 个素材 + 清单的原始字节未改动。
- 边界：本任务仅向 `assets/raw/ui_theme/main_menu/sfx/` 写入 12 WAV + 1 清单，并更新 `assets/ASSET_MANIFEST.md` 与 `PROJECT_PLAN.md`；未改动 `src/`、`main.js`、`preload.js`、`panel*`、`data/`、`tests/`，未运行 `ResourceExtractor.exe`，未执行 Git 操作，项目内无临时文件残留。

---

## 十一、地下室三房间 / 双锁门 / 骰子地板 / 钥匙 / 音效 / 小地图（`assets/raw/rooms/`）

> 本章为 2026-12-26 收尾登记（只登记，不改动素材本体）。目录共 **48 个文件**（**5,299,822 B**）：47 个原始文件（21 PNG + 15 `.anm2` + 11 WAV，合计 2,104,903 B）+ `rooms_assets.json`（3,194,919 B）。全部沿用只读 ARCH000 定点解码；未运行 `ResourceExtractor.exe`，未执行 Git 操作。

### 11.1 目录总览

| 分组 | 文件数 | 子项（PNG / ANM2 / WAV） | 用途摘要 |
| --- | ---: | --- | --- |
| `doors` | 13 | 8 / 5 / 0 | 普通木门、金库/宝箱房门、商店门、骰子房门、街机房门（fallback graphics.a）、`door_16_doublelock` 双锁叠层、`grid_locks` 网格锁、`door_02b_chestroomdoor` 变体 |
| `dice_room` | 4 | 3 / 1 / 0 | 1–6 点骰子地板 `.anm2`（动画 `1..6` 各 1 帧）+ `diceroomprops.png` 256×256 + 骰子房底图 `0e_diceroom.png`（afterbirthp）+ `0e_diceroom_nfloor.png`（afterbirth.a） |
| `treasure_room` | 3 | 3 / 0 / 0 | 宝箱房复用地下室章节底图：`01_basement.png`（afterbirthp）+ `01_basement_nfloor.png` / `01_lbasementfloor.png`（afterbirth.a） |
| `pickups` | 6 | 2 / 4 / 0 | 钥匙拾取家族 4 个 `.anm2`（Key / Golden Key / Key Ring / Charged Key）+ 2 张钥匙贴图 |
| `minimap` | 6 | 3 / 3 / 0 | 现行 Repentance 小地图：`minimap1/2` 房间瓦片 + `minimap_icons` 商店/宝箱/骰子等图标（`repentance.a`） |
| `minimap_legacy` | 4 | 2 / 2 / 0 | 旧版 Afterbirth 自包含小地图（`minimap1/2` 内嵌商店币/宝箱皇冠/骰子等图标） |
| `sfx` | 11 | 0 / 0 / 11 | 钥匙拾取/掉落、金钥匙、开锁/断锁、重门开/关、金属门、D6 骰子、开箱共 11 个原版 WAV |
| **原始文件合计** | **47** | **21 / 15 / 11** | 2,104,903 B |
| `rooms_assets.json`（清单） | 1 | — | 3,194,919 B；SHA-256 `f4f201793ba7765f10646e2d4bedd98377a44c322b97e7f48931b24a52c21eed`；schema `baby_plum_pet.rooms_assets.v1` |
| **目录合计** | **48** | 21 / 15 / 11 + 1 清单 | **5,299,822 B** |

**房间与素材口径（来自 `rooms_assets.json`）**

- **门与双锁**：`door_02_treasureroomdoor.{anm2,png}` 为金色宝箱房门（afterbirthp.a）；`door_00_shopdoor.png` 商店木门、`door_00_diceroomdoor.png` 骰子房特殊门（无专属 `.anm2`）；`door_01_normaldoor.{anm2,png}` 普通木门；`door_16_doublelock.{anm2,png}` 双锁叠层 + `grid_locks.{anm2,png}` 网格锁；`door_16_doublelock.png` 仅 `graphics.a` 有图（afterbirthp 只有 `.anm2`），`door_05_arcaderoomdoor.png` 同样以 `graphics.a` 补齐；钥匙孔为图内嵌矩形，不是独立文件。
- **骰子房**：`1000.076_dice floor.anm2`（`afterbirthp.a`，动画 `1..6` 各 1 帧）配 `diceroomprops.png`（256×256，`afterbirthp.a`）；`backdrops.xml` id=24 对应底图 `0E_DiceRoom.png`（afterbirthp 覆盖）+ `0E_DiceRoom_nfloor.png`（仅 afterbirth.a）。
- **宝箱房**：`backdrops.xml` **没有**宝箱房专属底图；地下室章节的宝箱房复用第 1 章底图 id=1（`01_Basement.png` 取 afterbirthp；`01_Basement_nfloor.png` 与 `01_LBasementFloor.png` 仅 afterbirth.a）；`11_Chest.png`（id=17）是 The Chest 章节，不是宝箱房，未纳入。
- **钥匙拾取**：`entities2.xml` Type 5 / Variant 30 共 4 个 subtype：Key（1）→ `005.031_key.anm2`、Golden Key（2）→ `005.032_golden key.anm2`、Key Ring（3）→ `005.033_keyring.anm2`、Charged Key（4）→ `005.034_chargedkey.anm2`；Key / Golden Key / Key Ring 共用 `pickup_003_key.png`（64×64），Charged Key 用 `pickup_003_charged_key.png`（128×128）。
- **小地图**：现行 Repentance 数据中 `minimap1.png` / `minimap2.png` 只有房间瓦片（Frame / RoomOutline / RoomVisited / RoomUnvisited / RoomCurrent）；商店币、宝箱皇冠、骰子三图标位于 `repentance.a` 的 `minimap_icons.png`（128×160）的 `[0,0,16,16]`、`[64,0,16,16]`、`[112,0,16,16]`。旧版 `afterbirth.a` 的 `minimap1/2` 自包含这些图标（两图同矩形 `[64,48]`、`[64,64]`、`[16,128]`），原样提取至 `minimap/legacy_afterbirth/` 作备选。
- **D100 检查**：`repentance` 版 `sounds.xml` 无样本名含 `d100`；骰子重掷取 `d6_roll.wav`（`resources/sfx/the_d6_roll.wav`，SoundId 910，afterbirthp.a）；`Voiceover/Dice Shard_04.wav` 为语音，不是重掷音效。`sounds.xml` 仅证明 SoundId 与样本路径绑定，实体触发调用点未反汇编逐指令确认，标为原版候选绑定。

### 11.2 完整原始文件清单（47 个文件：21 PNG + 15 `.anm2` + 11 WAV）

| 本地文件（`rooms/`） | 类型 / 分组 | 归档来源（archive #索引 / key） | 归档路径 | 字节 | 要点 | SHA-256 |
| --- | --- | --- | --- | ---: | --- | --- |
| `doors/door_01_normaldoor.anm2` | anm2 / `doors` | `afterbirthp.a` #7543（`05c0f4e4-5dcf5c7d`） | `resources/gfx/grid/door_01_normaldoor.anm2` | 110,257 | 13 动画 / 355 图层帧 / FPS 30；裁剪越界 0；默认动画 `Opened` | `16a2118f5e514073d34882de25a67e7b327e9fcfb9b310f98f41b16e42abfb43` |
| `doors/door_01_normaldoor.png` | png / `doors` | `afterbirthp.a` #7544（`3e3c663b-5e560c38`） | `resources/gfx/grid/door_01_normaldoor.png` | 6,038 | 192×240 RGBA 8-bit；alpha 透明 40704 / 半透明 409 / 不透明 4967 px | `3b3034a697a737a2d5385f100375b0514756cab92a7831adfa18ca6559db7cb7` |
| `doors/door_02_treasureroomdoor.anm2` | anm2 / `doors` | `afterbirthp.a` #7547（`cceb6a24-527be027`） | `resources/gfx/grid/door_02_treasureroomdoor.anm2` | 108,583 | 13 动画 / 349 图层帧 / FPS 30；裁剪越界 0；默认动画 `Opened` | `2473d281a78e111d1fe3193882d4937e018f4b78805b6208aca594a4e5644405` |
| `doors/door_02_treasureroomdoor.png` | png / `doors` | `afterbirthp.a` #7548（`634d337b-99d37d06`） | `resources/gfx/grid/door_02_treasureroomdoor.png` | 6,479 | 192×240 RGBA 8-bit；alpha 透明 40545 / 半透明 428 / 不透明 5107 px | `079dc003bef0366715b599bde1cc11387cfe91b372bb4ba2153c9475e52d75f1` |
| `doors/door_00_shopdoor.png` | png / `doors` | `afterbirthp.a` #7533（`1a9312ab-45b6d976`） | `resources/gfx/grid/door_00_shopdoor.png` | 6,369 | 192×240 RGBA 8-bit；alpha 透明 40693 / 半透明 403 / 不透明 4984 px | `51b09cf7c4b34312ebd61778b254f38b59c6fde5d5ed4be97400684ba44998dd` |
| `doors/door_00_diceroomdoor.png` | png / `doors` | `afterbirthp.a` #7530（`2cf57543-4f3ab92a`） | `resources/gfx/grid/door_00_diceroomdoor.png` | 6,101 | 192×240 RGBA 8-bit；alpha 透明 40666 / 半透明 403 / 不透明 5011 px | `a5fa3339adfe45868a743c0a1eeaae0f6a269eef8ea8f46d79027be5c670d2c9` |
| `doors/door_05_arcaderoomdoor.anm2` | anm2 / `doors` | `afterbirthp.a` #7556（`7fd479fc-6ee3da09`） | `resources/gfx/grid/door_05_arcaderoomdoor.anm2` | 106,469 | 12 动画 / 341 图层帧 / FPS 30；裁剪越界 0；默认动画 `Opened` | `97d79da2377a8fa30cfa56438ed230292dd4fd11cdcc1c8b66db023b55a3c8cd` |
| `doors/door_05_arcaderoomdoor.png` | png / `doors` | `graphics.a` #1741（`22e7a853-d96bf4ec`） | `resources/gfx/grid/door_05_arcaderoomdoor.png` | 7,766 | 128×240 RGBA 8-bit；alpha 透明 25587 / 半透明 409 / 不透明 4724 px | `09c3bb5eaba26d6dae6abee0a8d251877be1f6f5dc4d027bd47ac3afe26dc5c6` |
| `doors/door_16_doublelock.anm2` | anm2 / `doors` | `afterbirthp.a` #7581（`db7cb551-4fd0638e`） | `resources/gfx/grid/door_16_doublelock.anm2` | 35,813 | 8 动画 / 98 图层帧 / FPS 30；裁剪越界 0；默认动画 `KeyOpenChain1` | `e0df8b6a99400703dd43b630f50b62f3fbb296475970a61c79792bf827261853` |
| `doors/door_16_doublelock.png` | png / `doors` | `graphics.a` #1758（`d81b4d08-09169f5d`） | `resources/gfx/grid/door_16_doublelock.png` | 5,882 | 128×240 RGBA 8-bit；alpha 透明 28345 / 半透明 54 / 不透明 2321 px | `b09df14dbeaa04efca2f750211eed900df3b7d1bf3853e51d7a82625f550182e` |
| `doors/grid_locks.anm2` | anm2 / `doors` | `afterbirthp.a` #7642（`6200c9d5-4cfbcbac`） | `resources/gfx/grid/grid_locks.anm2` | 27,953 | 6 动画 / 78 图层帧 / FPS 30；裁剪越界 0；默认动画 `Idle` | `635ada684d8e67f76438ac797c0c5343134f3d3732e52f8c3511b5b9d7d07a18` |
| `doors/grid_locks.png` | png / `doors` | `afterbirthp.a` #7643（`d46ce10c-8e4d218f`） | `resources/gfx/grid/grid_locks.png` | 8,786 | 128×224 RGBA 8-bit；alpha 透明 22250 / 半透明 1097 / 不透明 5325 px | `4151d07c053edce86ff7bda9f270ecf671ec5232661f42f785f5998b02872d59` |
| `doors/door_02b_chestroomdoor.png` | png / `doors` | `afterbirthp.a` #7551（`438d3109-3cfb2d62`） | `resources/gfx/grid/door_02b_chestroomdoor.png` | 6,504 | 192×240 RGBA 8-bit；alpha 透明 40639 / 半透明 397 / 不透明 5044 px | `d34a3daed27e044e603125645a9b33a5fe975b71d12c10233abb0c2eef2a19cc` |
| `dice_room/1000.076_dice floor.anm2` | anm2 / `dice_room` | `afterbirthp.a` #852（`974f66c1-4c5278fc`） | `resources/gfx/1000.076_dice floor.anm2` | 19,176 | 6 动画 / 39 图层帧 / FPS 30；裁剪越界 0；默认动画 `1` | `e8ae50415f699f25d7de47f1c691e0f0cc3b6ec831277f2ef86006f98cc68a75` |
| `dice_room/diceroomprops.png` | png / `dice_room` | `afterbirthp.a` #1709（`89d8030b-d9ab351a`） | `resources/gfx/effects/diceroomprops.png` | 22,816 | 256×256 RGBA 8-bit；alpha 透明 42817 / 半透明 297 / 不透明 22422 px | `be0f92904648bb25e45a902f358ffacf499b9a475c8086d0a92a54e14ee15a60` |
| `dice_room/0e_diceroom.png` | png / `dice_room` | `afterbirthp.a` #3658（`cb772911-e4102a1c`） | `resources/gfx/backdrop/0e_diceroom.png` | 35,583 | 520×468 RGBA 8-bit；alpha 透明 21632 / 半透明 0 / 不透明 221728 px | `f9a94b7f1655f1dd786f94aeb16209f991980526e0dfdf5f75a59408b8cc0875` |
| `dice_room/0e_diceroom_nfloor.png` | png / `dice_room` | `afterbirth.a` #948（`7eb45ee0-24380ea3`） | `resources/gfx/backdrop/0e_diceroom_nfloor.png` | 11,578 | 338×338 RGBA 8-bit；alpha 透明 14196 / 半透明 0 / 不透明 100048 px | `d4decf49ca8db10cfb74e11a4149e075b355a3d1608ded62aa0ebecf95929599` |
| `treasure_room/01_basement.png` | png / `treasure_room` | `afterbirthp.a` #3571（`d5621c9a-f242d0a1`） | `resources/gfx/backdrop/01_basement.png` | 38,541 | 520×468 RGBA 8-bit；alpha 透明 18928 / 半透明 0 / 不透明 224432 px | `19f507b474047c2ea708946024c3204c6fd7d0e64175154e65ee9a7433feab15` |
| `treasure_room/01_basement_nfloor.png` | png / `treasure_room` | `afterbirth.a` #913（`e9aade49-f4fcd420`） | `resources/gfx/backdrop/01_basement_nfloor.png` | 11,197 | 338×338 RGBA 8-bit；alpha 透明 14196 / 半透明 0 / 不透明 100048 px | `536ecee63540002cdc30c1c599bd9637dbdbc43ded34b30c4d485b1fe150f86b` |
| `treasure_room/01_lbasementfloor.png` | png / `treasure_room` | `afterbirth.a` #914（`669a5a28-a2ca5e15`） | `resources/gfx/backdrop/01_lbasementfloor.png` | 29,219 | 1024×364 RGBA 8-bit；alpha 透明 3640 / 半透明 0 / 不透明 369096 px | `5ab6a64a86ba759050db7fd54d799f12637ca536a7e01d653f9cbad243d50c85` |
| `pickups/005.031_key.anm2` | anm2 / `pickups` | `afterbirthp.a` #368（`4ad6887e-0e63e819`） | `resources/gfx/005.031_key.anm2` | 16,733 | 4 动画 / 46 图层帧 / FPS 30；裁剪越界 0；默认动画 `Idle` | `44f6a07cefa18fcb2706962ec081c03a5cbe30deec57c3952edbd23ac2a84763` |
| `pickups/005.032_golden key.anm2` | anm2 / `pickups` | `afterbirthp.a` #369（`0473d518-eb7adebb`） | `resources/gfx/005.032_golden key.anm2` | 16,754 | 4 动画 / 46 图层帧 / FPS 30；裁剪越界 0；默认动画 `Idle` | `78081bc4626f493e59102015c51efcd0598cd4afa1bf107cc3e819689c3c62bb` |
| `pickups/005.033_keyring.anm2` | anm2 / `pickups` | `afterbirthp.a` #370（`274f7330-d91abb05`） | `resources/gfx/005.033_keyring.anm2` | 16,770 | 4 动画 / 46 图层帧 / FPS 30；裁剪越界 0；默认动画 `Idle` | `7123f70e037697429bd101a538784e5b451f591c0eeb261b94ec197f21b9c449` |
| `pickups/005.034_chargedkey.anm2` | anm2 / `pickups` | `afterbirthp.a` #371（`19ea560f-594ef116`） | `resources/gfx/005.034_chargedkey.anm2` | 23,210 | 4 动画 / 67 图层帧 / FPS 30；裁剪越界 0；默认动画 `Idle` | `8c73babbc062436ec0359c21ae4b5f54ab37b92b339710d7a5d1bbce02d817fa` |
| `pickups/pickup_003_key.png` | png / `pickups` | `afterbirthp.a` #2455（`c52aefdb-c84d7544`） | `resources/gfx/items/pick ups/pickup_003_key.png` | 4,081 | 64×64 RGBA 8-bit；alpha 透明 2825 / 半透明 28 / 不透明 1243 px | `c709987f72e388a13fc42b2a1d033447be6edcf43e2e040846898ce4ea1873c7` |
| `pickups/pickup_003_charged_key.png` | png / `pickups` | `afterbirthp.a` #2454（`e5901c08-8b65bd5f`） | `resources/gfx/items/pick ups/pickup_003_charged_key.png` | 3,947 | 128×128 RGBA 8-bit；alpha 透明 15806 / 半透明 0 / 不透明 578 px | `1ced672475c92ed54ead36f15f91d7794c2e4b98c74a04ee77d90fb74f76bd3c` |
| `minimap/minimap1.anm2` | anm2 / `minimap` | `afterbirthp.a` #8848（`64d98728-46ef88a1`） | `resources/gfx/ui/minimap1.anm2` | 14,411 | 5 动画 / 38 图层帧 / FPS 30；裁剪越界 0；默认动画 `Frame` | `d275ee1c03021c0bf838407a82f76475cac3f75eec89b7202d2f69eadbcf3f03` |
| `minimap/minimap1.png` | png / `minimap` | `afterbirthp.a` #8849（`6fa9bfff-4a7a2384`） | `resources/gfx/ui/minimap1.png` | 6,616 | 128×256 RGBA 8-bit；alpha 透明 23346 / 半透明 2303 / 不透明 7119 px | `6a3dcad8095fa46f51d5c33381bdab36a451f33bc177f3ed63c93c17c07c2371` |
| `minimap/minimap2.anm2` | anm2 / `minimap` | `afterbirthp.a` #8850（`672eafc9-ed4717ce`） | `resources/gfx/ui/minimap2.anm2` | 14,456 | 5 动画 / 38 图层帧 / FPS 30；裁剪越界 0；默认动画 `Frame` | `499c16f0093a023274471cbd800a5141396c2ef98cb120fb2f97c9a5aa01a1b1` |
| `minimap/minimap2.png` | png / `minimap` | `afterbirthp.a` #8851（`6fbbd880-014f981d`） | `resources/gfx/ui/minimap2.png` | 7,758 | 256×256 RGBA 8-bit；alpha 透明 42397 / 半透明 0 / 不透明 23139 px | `2b25403a2c6f54db64e6dcf2daf02c6d2bc01cd5db98c7132b29a5d9097c4d03` |
| `minimap/minimap_icons.anm2` | anm2 / `minimap` | `repentance.a` #3396（`ec9405c5-e84104ec`） | `resources-dlc3/gfx/ui/minimap_icons.anm2` | 44,548 | 41 动画 / 77 图层帧 / FPS 30；裁剪越界 0；默认动画 `IconHeart` | `eb77c23fc261bf6949c6a5ab88c3f01cc494eea429b4064d4b3bcf5a5efd2748` |
| `minimap/minimap_icons.png` | png / `minimap` | `repentance.a` #3397（`9a905efc-176d5e4f`） | `resources-dlc3/gfx/ui/minimap_icons.png` | 7,309 | 128×160 RGBA 8-bit；alpha 透明 17986 / 半透明 0 / 不透明 2494 px | `6ecc8b849585a00f719df7965855efd6d2be49ae65ee7ced761acf92cd121168` |
| `minimap/legacy_afterbirth/minimap1.anm2` | anm2 / `minimap_legacy` | `afterbirth.a` #2313（`64d98728-46ef88a1`） | `resources/gfx/ui/minimap1.anm2` | 42,119 | 40 动画 / 73 图层帧 / FPS 30；裁剪越界 0；默认动画 `Frame` | `20c04113abd1b60ba8631510a04b7385262318a4d6529ede1a95f0967d31f8e3` |
| `minimap/legacy_afterbirth/minimap1.png` | png / `minimap_legacy` | `afterbirth.a` #2314（`6fa9bfff-4a7a2384`） | `resources/gfx/ui/minimap1.png` | 8,339 | 128×256 RGBA 8-bit；alpha 透明 22049 / 半透明 2306 / 不透明 8413 px | `c5a7ff0d2122d55bc575500aec6601cdce13bbcad09a254beee931091161467b` |
| `minimap/legacy_afterbirth/minimap2.anm2` | anm2 / `minimap_legacy` | `afterbirth.a` #2315（`672eafc9-ed4717ce`） | `resources/gfx/ui/minimap2.anm2` | 42,156 | 40 动画 / 73 图层帧 / FPS 30；裁剪越界 0；默认动画 `Frame` | `95e7772d3e1d38f1c4766898575c3307a6d763f29f7bff3573cbbe59b0afcf3c` |
| `minimap/legacy_afterbirth/minimap2.png` | png / `minimap_legacy` | `afterbirth.a` #2316（`6fbbd880-014f981d`） | `resources/gfx/ui/minimap2.png` | 8,410 | 256×256 RGBA 8-bit；alpha 透明 41244 / 半透明 3 / 不透明 24289 px | `8245361a2223fc0e5b7acb7004b7011c8d940767ce2a6c806cab058ebaf7e118` |
| `sfx/key_pickup.wav` | wav / `sfx` | `afterbirth.a` #2443（`c47d534c-8a419d41`） | `resources/sfx/Feedback/key pickup guantlet 4.wav` | 38,890 | 0.440431 s；PCM S16LE 1ch 44100 Hz；峰值 0.6568（-3.65 dBFS） | `6ed9d18320f05d86ff925434980048eea8be31cf81ce7bba42526898efdf1359` |
| `sfx/key_drop.wav` | wav / `sfx` | `afterbirth.a` #2442（`c42e49ef-3ff3d9ba`） | `resources/sfx/Feedback/key drop 2.wav` | 21,918 | 0.248005 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `4000208b34c5960e857241e144f92f71ec26542d6d4feda64efbb5b4c30a1a3e` |
| `sfx/golden_key_pickup.wav` | wav / `sfx` | `afterbirth.a` #2437（`5005d4e1-cc33898e`） | `resources/sfx/Feedback/golden key.wav` | 444,138 | 5.035079 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `c10569faa3dbbda4d32a22837480355d2842b283721c56df0d0c2f12833132d0` |
| `sfx/unlock.wav` | wav / `sfx` | `afterbirth.a` #2460（`6c0899eb-ebdd0478`） | `resources/sfx/Feedback/unlock.wav` | 35,560 | 0.402676 s；PCM S16LE 1ch 44100 Hz；峰值 0.9886（-0.10 dBFS） | `0531ee864bfec839cab65c3880e63a7d1fda692e74c0dc3e753a81a70fb185a1` |
| `sfx/lock_break_1.wav` | wav / `sfx` | `afterbirth.a` #2444（`ce493e7e-2053003f`） | `resources/sfx/Feedback/lock break 1.wav` | 119,188 | 1.350839 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `16609b7bd83dc79b29b2a58fe427acac651c8ae2d9b44cdadd8db9470aed247b` |
| `sfx/lock_break_3.wav` | wav / `sfx` | `afterbirth.a` #2445（`ce6d6f80-0195fcb9`） | `resources/sfx/Feedback/lock break 3.wav` | 98,824 | 1.119955 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（-0.00 dBFS） | `e44d79d64034562d180c5f77fc9c6ba9ac754ddebc9b10a42a8e9d15c18202e0` |
| `sfx/door_heavy_open.wav` | wav / `sfx` | `afterbirth.a` #2436（`91126322-3dd2e639`） | `resources/sfx/Feedback/door heavy open.wav` | 98,866 | 1.120431 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `cd0367df2757c60389b632c239b358929d004a5985f03ed9b91d9e038f032d60` |
| `sfx/door_heavy_close.wav` | wav / `sfx` | `afterbirth.a` #2435（`9dade9e6-fb96f5bf`） | `resources/sfx/Feedback/door heavy close.wav` | 123,266 | 1.397075 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `207d1bc5f81a661883db1cfdccc2bea76a64f8d8fe1ea9690268e4a0c4bfade7` |
| `sfx/metal_door_open.wav` | wav / `sfx` | `afterbirthp.a` #9572（`21152d5b-26403dc0`） | `resources/sfx/V2/MetalDoorOpen.wav` | 104,816 | 1.187211 s；PCM S16LE 1ch 44100 Hz；峰值 0.9114（-0.81 dBFS） | `a22b2fc7dffb26e1d819f5a21c9e499e8e18bb8cc06e9df4cf26f4b50701b5dc` |
| `sfx/d6_roll.wav` | wav / `sfx` | `afterbirthp.a` #10346（`afefb05d-9a037ffc`） | `resources/sfx/the_d6_roll.wav` | 87,256 | 0.943492 s；PCM S16LE 1ch 44100 Hz；峰值 0.8219（-1.70 dBFS） | `6de956eb6d87ee833f208764f383df2a4435af8b45f5d2970d312bad4f24679f` |
| `sfx/chest_open.wav` | wav / `sfx` | `afterbirth.a` #2429（`1612c319-bee4c0dc`） | `resources/sfx/Feedback/chest open 1.wav` | 43,454 | 0.492177 s；PCM S16LE 1ch 44100 Hz；峰值 1.0000（0.00 dBFS） | `153982d0299a7570c3e6b44bfb0ec1f290b52397081908149df630020b28dd24` |

### 11.3 地下室三房间音效核验表（11 个 WAV，`rooms/sfx/`）

| 本地文件（`rooms/sfx/`） | SoundId | `sounds.xml` 样本路径（`sfx/` 根） | 选用归档 #索引 / key | 格式 | 时长 (s) | 峰值 / RMS (dBFS) | 字节 | SHA-256 | 用途 / 说明 |
| --- | ---: | --- | --- | --- | ---: | --- | ---: | --- | --- |
| `key_pickup.wav` | 58 | `Feedback/key pickup guantlet 4.wav` | `afterbirth.a` #2443（`c47d534c-8a419d41`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.440431 | -3.652 / -17.780 | 38,890 | `6ed9d18320f05d86ff925434980048eea8be31cf81ce7bba42526898efdf1359` | Key pickup (SoundId 58). Base sample stored in afterbirth.a. |
| `key_drop.wav` | 59 | `Feedback/key drop 2.wav` | `afterbirth.a` #2442（`c42e49ef-3ff3d9ba`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.248005 | 0.000 / -12.932 | 21,918 | `4000208b34c5960e857241e144f92f71ec26542d6d4feda64efbb5b4c30a1a3e` | Key drop (SoundId 59). |
| `golden_key_pickup.wav` | 204 | `Feedback/golden key.wav` | `afterbirth.a` #2437（`5005d4e1-cc33898e`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 5.035079 | 0.000 / -16.928 | 444,138 | `c10569faa3dbbda4d32a22837480355d2842b283721c56df0d0c2f12833132d0` | Golden Key sample (SoundId 204); 5.035 s authored sample, per-entity call site not disassembled. |
| `unlock.wav` | 156 | `Feedback/unlock.wav` | `afterbirth.a` #2460（`6c0899eb-ebdd0478`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.402676 | -0.100 / -18.114 | 35,560 | `0531ee864bfec839cab65c3880e63a7d1fda692e74c0dc3e753a81a70fb185a1` | Unlock / key-door open (SoundId 156). |
| `lock_break_1.wav` | 229 | `Feedback/lock break 1.wav` | `afterbirth.a` #2444（`ce493e7e-2053003f`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.350839 | 0.000 / -18.144 | 119,188 | `16609b7bd83dc79b29b2a58fe427acac651c8ae2d9b44cdadd8db9470aed247b` | Lock break variant 1 (SoundId 229). |
| `lock_break_3.wav` | 229 | `Feedback/lock break 3.wav` | `afterbirth.a` #2445（`ce6d6f80-0195fcb9`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.119955 | -0.000 / -17.031 | 98,824 | `e44d79d64034562d180c5f77fc9c6ba9ac754ddebc9b10a42a8e9d15c18202e0` | Lock break variant 3 (SoundId 229). |
| `door_heavy_open.wav` | 36 | `Feedback/door heavy open.wav` | `afterbirth.a` #2436（`91126322-3dd2e639`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.120431 | 0.000 / -14.109 | 98,866 | `cd0367df2757c60389b632c239b358929d004a5985f03ed9b91d9e038f032d60` | Door heavy open (SoundId 36). |
| `door_heavy_close.wav` | 35 | `Feedback/door heavy close.wav` | `afterbirth.a` #2435（`9dade9e6-fb96f5bf`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.397075 | 0.000 / -18.343 | 123,266 | `207d1bc5f81a661883db1cfdccc2bea76a64f8d8fe1ea9690268e4a0c4bfade7` | Door heavy close (SoundId 35). |
| `metal_door_open.wav` | 47 | `V2/MetalDoorOpen.wav` | `afterbirthp.a` #9572（`21152d5b-26403dc0`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 1.187211 | -0.805 / -15.210 | 104,816 | `a22b2fc7dffb26e1d819f5a21c9e499e8e18bb8cc06e9df4cf26f4b50701b5dc` | Metal door open (SoundId 47, afterbirthp.a). |
| `d6_roll.wav` | 910 | `the_d6_roll.wav` | `afterbirthp.a` #10346（`afefb05d-9a037ffc`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.943492 | -1.703 / -27.309 | 87,256 | `6de956eb6d87ee833f208764f383df2a4435af8b45f5d2970d312bad4f24679f` | D6 roll / dice reroll (SoundId 910, afterbirthp.a only). No dedicated D100 sample exists in sounds.xml. |
| `chest_open.wav` | 22 | `Feedback/chest open 1.wav` | `afterbirth.a` #2429（`1612c319-bee4c0dc`） | PCM S16LE，1 ch，44,100 Hz，16-bit | 0.492177 | 0.000 / -7.359 | 43,454 | `153982d0299a7570c3e6b44bfb0ec1f290b52397081908149df630020b28dd24` | Treasure chest open (SoundId 22). |

### 11.4 核验摘要与临时记录

- **总校验**：47 个原始文件全部与归档重新 `decode` 逐字节一致且 `Archive.verify` 通过；`verification.files_total_raw=47`、`non_manifest_files_in_output_dir=[]`。
- **PNG（21 个）**：`all_signature_ok=true`、`all_chunk_crc_ok=true`、`all_rgba_8bit=true`、`all_alpha_present_not_fully_transparent=true`；尺寸涵盖 64×64 钥匙、128×240 门/叠层、192×240 门、256×256 道具 / 小地图、338×338 / 520×468 / 1024×364 底图等。
- **`.anm2`（15 个）**：`all_xml_well_formed=true`、`all_sheets_resolved_locally_and_sha_matched=true`、`all_animations_include_full_frame_data=true`、`total_crop_violations=0`、`all_crop_violations_zero=true`、`total_trigger_issues=0`；源文件自带的 207 条 Root/图层 Delay 与 FrameNum 偏差原样记录在 `verification.anm2.delay_mismatch_records`（如隐藏零关键帧图层、门动画分层节奏、`minimap_icons` 多帧图标、旧版 `RoomUnvisited`、钥匙 `Collect` Root 13 vs 12 等；现行 `minimap1/2` 0 偏差），未改原始数据。
- **WAV（11 个）**：`all_riff_wave_ok=true`、`all_pcm_s16le=true`、`all_mono_44100=true`、`all_nonzero_duration=true`、`all_peak_nonzero_not_silent=true`；SoundId / 样本路径在 `afterbirthp.a` / `repentance.a` 的 `sounds.xml` 核验；`d6_roll.wav` 为 D6 重掷样本，归档无 D100 专属 WAV。
- **机器可读清单**：`assets/raw/rooms/rooms_assets.json`（包含 `doors` / `dice_room` / `treasure_room` / `pickups` / `sfx` / `minimap` / `files` / `overlay_hits` / `verification` 全量字段）。
- **临时脚本与报告**：提取 / 校验脚本位于 `C:\Users\87909\AppData\Local\Temp\opencode\rooms_work\`（`build_rooms_assets.py`、`test_rooms_assets.py`、`isolation_check.json` 等），报告与中间产物全部位于 `%TEMP%`；项目内无临时文件。
- **边界**：本章仅登记既有 `assets/raw/rooms/`（48 个文件）；未改动其中任何字节，未改动 `src/`、`main.js`、`preload.js`、`panel*`、`data/`、`tests/`，未执行 Git 操作。
