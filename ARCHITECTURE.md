# 糖梅宝宝桌宠 · 架构契约（ARCHITECTURE.md）

> **文档性质**：本文件是给所有协作者（人类与 AI / 反重力）的**模块边界契约**，优先级高于实现习惯。写代码前先读本文件；需要突破边界时，先修改本文件并说明理由，再改代码与测试。
>
> **适用范围**：V1（M0～M6）。V2/V3 的扩展只能通过本契约预留的事件与 JSON 参数接入，不得在 V1 模块中预埋未登记的调用。

---

## 1. 架构总览

### 1.1 技术形态

- **Electron + HTML5 Canvas**：主进程管理窗口、托盘、全局快捷键与配置持久化；渲染进程只有一张全屏锁定 Canvas 与事件驱动的逻辑模块。
- **单全屏锁定画布**：一个覆盖主屏的透明、无边框、置顶、不占任务栏窗口；窗口从不移动、不缩放；宠物坐标只是画布内的逻辑坐标。
- **逻辑双层**：
  1. **弹幕特效层（FX 层）**：水迹 → 泪弹 → 烟雾 / 炸弹幕等特效。
  2. **实体交互层（Entity 层）**：糖梅宝宝（M1～M4 纯色像素占位圆，M5 真像素精灵）、糖梅溜溜笛等可交互实体。
  3. 调试 HUD 仅在 F9 开启时绘制在最上层，只读诊断，不属于业务层。
- **拖拽只改内存坐标，不移动系统窗口**：拖拽只更新渲染进程里宠物的逻辑坐标；不调用任何系统窗口移动 API。
- **收益**：彻底规避 Windows 高分屏 DPI 拖拽抖动与“宠物窗口 + 弹幕窗口”双窗口坐标偏移；鼠标穿透仅由纯几何距离驱动。

### 1.2 坐标系与 DPI 契约

- 所有模块（输入、状态机、弹幕、水迹、精灵定位）只使用**逻辑坐标**：单位 CSS 像素，原点在主屏左上角，x 向右、y 向下。
- 物理像素换算只在 `renderer.js` 一处发生：`canvas.width = Math.round(logicalWidth * dpr)`，`ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`；其他模块禁止乘 `devicePixelRatio`。
- 鼠标事件坐标统一换算为逻辑坐标后传递；宠物中心、弹幕出生点、水迹中心、碰撞圈必须使用同一逻辑坐标系。
- 缩放倍率（`scale`: 1 / 1.5 / 2 / 3）只作用于精灵/占位图尺寸与绘制，不改变逻辑坐标体系；跟班皮肤（32×32）通过 `data/skins.json` 的 `sprite_normalize_scale` 与 Boss 皮肤（64×64）在相同体型档位下对齐视觉体量、碰撞半径 `hitRadius`、地面投影与四边夹紧边距。

### 1.3 进程边界概览

| 进程 / 上下文 | 入口 | 只做什么 | 绝不做什么 |
| --- | --- | --- | --- |
| 主进程 | `main.js` | 全屏主画布窗口、独立控制面板子窗口（`panel.html`）、托盘、全局 F9、执行穿透开关、配置读写代理、跨窗口状态/命令中转、退出清理 | 游戏逻辑、弹幕物理、DOM/Canvas、拖拽计算 |
| 主画布预加载 | `preload.js` | `contextBridge` 白名单 IPC 转发（`window.babyPlum`） | 暴露原始 `ipcRenderer` / `fs` / `require`、业务判断 |
| 控制面板预加载 | `panel_preload.js` | `contextBridge` 白名单 IPC 转发（`window.babyPlumPanel`，仅只读状态/资源快照与命令转发） | 暴露原始 `ipcRenderer` / `fs` / `require`、直接读写磁盘 |
| 主画布渲染进程 | `index.html` + `src/**` | 输入识别、状态机、弹幕池、功能模块、Canvas 绘制 | 绕过事件总线直接互调、直接访问 Node 文件系统 |
| 独立控制面板进程 | `panel.html` + `src/panel/**` | 纯以撒像素纸面宽屏控制面板（4 实装 Tab：养成与互动 / 换肤与体型 / 专注定时 / 系统设置）、动态头像、纸张/菜单音效与实时倒计时、向主进程发命令 | 直接读写 `config.json`、直接操作主画布 DOM/Canvas、干预主画布 `PassThroughController` |
| 3-Agent 只读采集服务 | `src/services/agent_quota.js`（仅主进程加载） | 只读探测白名单 3-Agent（反重力 / Codex / DeepSeek Harness）与本地回环兜底，输出动态活跃列表快照；凭据/CSRF 仅内存使用 | 任何凭据/CSRF 落盘、打印日志或下发渲染层；阻塞主进程或产生未捕获异常 |

渲染进程安全基线（主画布与独立面板双窗口均强制）：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；主画布通过 `window.babyPlum`、面板通过 `window.babyPlumPanel` 白名单 API 与主进程通信。

---

## 2. 模块边界契约（单一职责与禁止事项）

> 总原则：**每个文件只有一个改变的理由。** 下方列出的“禁止事项”与“职责”同等重要，评审时逐条核对。

### 2.1 根目录

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `package.json` | 项目元数据、`npm start`（`electron .`）、`npm test`、Electron 开发依赖 | 不写业务配置；不在 `scripts` 内嵌业务逻辑 |
| `.gitignore` | 忽略 `node_modules/`、`dist/`、`config.json` | 不忽略 `data/`、`assets/` 等交付资产 |
| `.npmrc` | 声明可用的 npm 镜像源（`registry`）；无 Electron 二进制缓存的环境安装 / 首次启动前可设环境变量 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` | 不放认证 token；不硬编码机器私有路径 |
| `main.js` | **M1 实现**：创建全屏透明无边框置顶不占任务栏窗口；系统托盘（重置位置 / 退出）；全局 F9；执行渲染进程请求的穿透切换；经 `storage.js` 读写 `userData/config.json`；退出清理 | **禁止**写游戏 / 弹幕 / 状态机业务；禁止操作 Canvas/DOM；禁止用移动窗口实现拖拽 |
| `preload.js` | **M1 实现**：`contextBridge.exposeInMainWorld('babyPlum', api)`，白名单转发穿透、配置读写、退出、托盘重置、F9 通知等 IPC | **禁止**暴露原始 `ipcRenderer`、`fs`、`require`；禁止承载业务逻辑或解释事件语义 |
| `index.html` | **M1 实现**：全屏 Canvas、像素化 CSS、按顺序加载 `src/` 脚本、实例化组合根 | 禁止内联大段业务 JS；禁止直接访问 Node API |
| `ARCHITECTURE.md` | 本契约：模块边界、事件清单、数据契约、状态机与渲染约定 | 未更新本文件不得新增全局事件或跨模块直接调用 |
| `PROJECT_PLAN.md` | V1 节点计划（M0～M6）、验收标准、开发备忘录 | 不替代本契约的接口细节 |

### 2.2 `data/`（唯一参数源）

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `data/skills.json` | **所有招式、弹幕、硬币掉落与养成数值的唯一来源**：手势阈值、对象池硬上限（180）、水迹淡出（3000ms）、大坐 / 螺旋旋转 / 台球反弹参数；M4 定时/彩蛋/饶恕参数；M5.1 `coins`（硬币池上限 12、15s 过期、台球镍/银概率与幸运加成）与 `economy`（离线保底 30、签到/补给/定时发币）参数 | **禁止**在 JS 中硬编码弹幕/硬币/经济数值；改数值不得改逻辑 |
| `data/config.default.json` | 用户配置默认值与 Schema：`schema_version: 1`、`scale: 2`、`muted: true`、`tears_enabled: true`、`position: null`、`skin: "classic"`、`economy: { coins, xp, level, vitality, fullness, mood, luck, last_checkin_date, checkin_streak, total_coins_earned, last_care_ts }`（旧版 `panel_theme` 由 `storage.js` 静默忽略） | 禁止放招式数值；禁止缺失 `schema_version` |
| `data/skins.json` | **M5/M5.1 皮肤与体型档位清单**：声明 4 套皮肤（`classic` / `delirium` / `fruity` / `delirium_fruity`）图集/动画路径、`tear_theme`（`'red' | 'white' | 'purple'`）、`sprite_normalize_scale`、预览裁切与 4 档通用体型（`1` / `1.5` / `2` / `3`） | 禁止在代码内硬编码皮肤路径、泪弹色系与归一化倍率 |

### 2.3 `src/core/`（基础层，零业务）

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `src/core/event_bus.js` | 轻量发布 / 订阅：`on` / `once` / `off` / `emit`、退订函数、监听器异常隔离、同步派发 | 禁止内置任何业务事件名；禁止依赖 DOM、Canvas、Electron、fs；禁止异步延迟派发造成时序不确定 |
| `src/core/storage.js` | 配置读写：强制 `schema_version: 1`、按默认值深合并、类型守卫、损坏 / 缺失回退默认值、未知字段丢弃；提供内存 / localStorage / 原子文件写入适配器 | 禁止直接依赖 Electron / DOM / 固定文件路径；禁止包含业务规则（scale 合法值由菜单与消费方校验）；禁止把损坏配置抛错到启动链路 |
| `src/core/audio.js` | 音效名 → 文件映射、懒加载缓存、静音、`play` / `preload` / `stopAll`；**加载 / 播放路径永不抛错**：未注册、静音、工厂异常、返回无效实例、`play()` 同步抛错均静默返回 `false`；成功发起播放即返回 `true`，`play()` 返回的 rejected Promise（缺文件 / 自动播放被拦截 / 解码失败）在内部吞掉，不产生未处理拒绝；同名重注册为不同文件时失效旧缓存；`register` 非法参数或 `registerAll` 中非法条目抛 `TypeError`（仅编程错误，`registerAll` 非对象清单视为空操作） | 加载 / 播放路径禁止抛错；禁止感知招式语义；禁止硬编码音效清单（由配置或调用方注册） |
| `src/core/economy.js` | **M5.1 纯函数经济与养成账本规则**：自然日签到防重、金币加减防负数、补给扣费校验、离线温和衰减（保底 `30`、不扣金币不锁招式）、等级经验与定时发币换算；供主进程单一账本调用与单测复用 | 禁止直接操作磁盘、Electron、DOM 或 Canvas；不直接持有全局可变状态 |
| `src/core/pocket_catalog.js` | **v1.0.2 口袋图鉴只读加载器**：只读解析外置 `v102/pocket/pocket_catalog.json`（22 正位塔罗 + 22 逆位塔罗 + 13 色药丸 + 50 药丸效果 + 黑桃 A 裁切框并兼容旧版 `ui_cardfronts.anm2` 兜底解析），提供 `sanitizePocketCodex`、`isReverseTarotUnlocked`、`recordTarotCollection` 与药丸效果确定性 13 色哈希；老用户缺扩展素材时静默返回 `null`（`ready: false`），零抛错 | 禁止操作 Electron、DOM、Canvas 或读取除 `pocket_catalog.json` / `ui_cardfronts.anm2` 外的二进制文件 |
| `src/core/v102_drops.js` | **v1.0.2 全局单掉落互斥轮盘判定引擎（Batch 3）**：严格实现单动作最多掉落 1 件（单次掷骰互斥区间 + 拦截不顺延 + 命中特殊必抑普通币）；彻底移除 `dragging` 掉落权；三大招式（`slam`/`spin`/`bounce`）含金硬币/幸运硬币/卡牌/药丸占位/红笑脸炸弹；6 种自主待机动作走同套正面区间不含炸弹；喂食开心（`happy`）100% 进 50% 卡牌 / 50% 药丸专属池；含金硬币 8% 终止折算模拟 | 禁止操作 Electron、DOM、Canvas 或 `fs`；拖拽、系统态、轻提醒、被炸弹飞与 `fromCard: true` 卡牌衍生动作严禁参与掉落 |
| `src/core/card_effects.js` | **v1.0.2 Batch 3 44 张正/逆位塔罗牌效果表与临时特效控制器**：完整定义正位 `1..22` 与逆位 `56..77` 共 44 张卡的安全可复原经济/演出映射与核真翻牌音效；提供 `PetTempEffectController` 管理临时缩放与光环/滤镜（到期 100% 复原，不污染持久化存档） | 禁止操作 Electron、DOM、Canvas 或 `fs`；卡牌衍生招式/炸弹必须携带 `fromCard: true` 严防二次掉落套娃 |

### 2.4 `src/engine/`（绘制与弹幕引擎）

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `src/engine/renderer.js` | 单画布尺寸 / DPR 管理、清屏、按固定顺序绘制弹幕特效层与实体交互层、调试 HUD 叠层；设置 `imageSmoothingEnabled = false`；只消费传入的帧数据 | **严禁包含业务逻辑**：不判断招式、不算弹幕轨迹 / 碰撞、不识别手势、不读写配置、不订阅业务事件、不访问 fs / Electron；不修改传入数据 |
| `src/engine/bullet_pool.js` | 固定对象池（预分配、零运行期新建）、硬上限熔断（`bullet_pool.max_bullets`，默认 180，超限按 `recycle_policy: "oldest"` 回收最老泪弹）、实体级 `colorTheme`（`'red' | 'white' | 'purple'`，复用重置归 `'red'`）、泪弹运动、四边镜面反射、水迹淡出、发布 `bullet:spawn` | 禁止操作 Canvas / DOM；禁止处理手势、菜单、托盘；禁止绕过硬上限；禁止硬编码数值（全部读 `data/skills.json`） |
| `src/engine/coin_pool.js` | **M5.1 / v1.0.2 桌面实体硬币固定对象池**：预分配上限 `12` 枚（铜币 `+1¢` / 镍币 `+5¢` / 银币 `+10¢` / 金硬币 `+1¢` 8% 消失 92% 闪现重生 + 12s 闲置淡出 / 幸运硬币 `+1¢` + 当日幸运 `+1`），工作区夹紧落点、`Appear` → `Idle` → `Collect` 动画与拾取音效、点击拾取与收起/退出清场；支持确定性 RNG 注入 | 禁止操作 Canvas / DOM / Electron / `fs`；禁止直接修改持久化余额（入账须经主进程账本） |
| `src/engine/bomb_pool.js` | **v1.0.2 超级即爆炸弹（红笑脸）引擎**：管理红笑脸炸弹（同屏 ≤ 1）、2600ms 倒计时追踪光标平滑转向、全屏/静音/饶恕态即时静默销毁、引爆特效与 3000ms 地面焦痕线性淡出、命中糖梅宝宝触发不扣状态不套娃的滑稽弹飞 | **严禁注册任何鼠标命中区**（100% 鼠标穿透）；禁止操作 Canvas / DOM / Electron / `fs` |
| `src/engine/card_pool.js` | **v1.0.2 Batch 3 桌面塔罗牌对象池与翻牌横幅引擎**：预分配同屏上限 ≤ 3 张桌面塔罗牌（`Appear` 35 帧落地柔和纸张音 → `Idle` 25s 存活末 3s 闪烁淡出 → 左键点击 `Collect` 16 帧 + 3.2s 羊皮纸双行翻牌横幅 + 非交互粒子池 ≤ 36）；执行未集齐 22 正位前永不出逆位、集齐后 50:50 正/逆抽取门控 | 禁止操作 Canvas / DOM / Electron / `fs`；禁止直接修改持久化存档 |
| `src/engine/debug_hud.js` | F9 调试 HUD：订阅 `hud:toggle`，只读绘制碰撞圈、状态名、鼠标坐标、穿透状态 `THROUGH` / `CAPTURE`、FPS、DPI 缩放比、M2 手势日志 | 禁止修改游戏状态、触发招式、参与命中判定、读写配置；禁止承载业务逻辑 |

### 2.5 `src/pet/`（宠物实体逻辑）

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `src/pet/state_machine.js` | 宠物状态（`idle` / `dragging` / `slam` / `spin` / `bounce` / `spared` / `hidden`）与合法迁移；订阅手势事件并决定行为；发布 `pet:state_change` | 禁止操作 Canvas / DOM；禁止直接调用 renderer / bullet_pool / features 的内部方法；禁止直接处理原始指针事件；禁止读盘与硬编码数值 |
| `src/pet/input_router.js` | **M2 实现**：原始指针事件 → 5 种手势（拖拽 / 甩飞 / 长按 / 单击 / 三连击）纯几何识别；阈值读 `gesture` 段；只经事件总线广播 `pet:drag_start` / `pet:drag_end` / `pet:flick` / `pet:long_press` / `pet:single_click` / `pet:triple_click` | 禁止直接触发招式、操作 Canvas、移动系统窗口、调用 `main.js`、读写配置；禁止拖拽期间误发单击 / 长按 |
| `src/pet/sprite_loader.js` | **M5 实现**：启动时一次性预加载 `assets/sprites/{idle,slam,spin,bounce,wave}/` 到内存；缺组回退纯色占位图；只向渲染器提供内存帧描述 | **严禁运行期读盘**或网络加载；禁止动画状态机与业务判定；禁止操作 Canvas |

### 2.6 `src/features/`（可插拔功能）

> **铁律：`features/` 禁止直接操作 Canvas 或调用 `main.js`（也不得直接 `require('electron')`），只能订阅 / 发布 `event_bus.js`。** 所有落盘、退出、改渲染状态等诉求一律发事件，由组合根或主进程代理执行。

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `src/features/flute_mode.js` | **M4 实现**：和平饶恕 / 右下角糖梅溜溜笛的收起与召唤；仅通过事件总线表达状态请求与结果 | 禁止直接操作 Canvas、调用 `main.js`、实例化 Renderer / BulletPool、硬编码坐标时长 |
| `src/features/pomodoro.js` | **M4 实现**：番茄钟 10 秒测试 / 25 分钟 / 45 分钟 / 取消；请求弹幕轰炸；结束发布 `pomodoro:finish` | 禁止直接操作 Canvas、调用 `main.js`、直接驱动弹幕池内部；禁止硬编码时长与弹幕参数 |
| `src/features/context_menu.js` | **M4 实现**：右键菜单（1x / 2x / 3x 缩放、静音、番茄钟、放过它、退出）；菜单动作全部转为事件总线消息 | 禁止直接操作 Canvas、调用 `main.js`、直接写配置文件、直接退出进程 |

### 2.7 `assets/`、`tests/`

| 路径 | 单一职责 | 禁止事项 |
| --- | --- | --- |
| `assets/raw/` | 原始下载素材、精灵大图归档（不直接被运行期加载） | 运行期代码不得直接读取此目录 |
| `assets/sprites/{idle,slam,spin,bounce,wave}/` | 按状态分组的构建后精灵帧，M5 启动预加载 | 不得跨组混放；不得在运行期追加加载 |
| `assets/sfx/` | 音效文件（允许为空目录；为空时 `audio.js` 全程静默） | 代码不得假设音效文件必然存在 |
| `tests/` | Node 原生测试（`node --test`）：事件总线、配置、音效兜底、数据 / 契约校验 | 禁止被生产代码 `require`；禁止依赖真实 Electron 窗口（实机验收另做） |

### 2.8 模块格式约定

- 所有 `src/**/*.js` 采用 UMD 风格：Node.js 下 `module.exports`，浏览器下挂载到 `window.BabyPlum.<Name>`，便于单测与无打包运行。
- Node 引用：`const { EventBus } = require('../core/event_bus.js')`；浏览器引用：`window.BabyPlum.EventBus`。同一模块只保留一份实现。
- 浏览器全局命名：`window.BabyPlum.EventBus`（类）/ `window.BabyPlum.eventBus`（单例）；`window.BabyPlum.AudioManager`（类）/ `window.BabyPlum.audio`（单例）；`window.BabyPlum.Storage`（类）/ `window.BabyPlum.storage`（Storage 模块 API 对象，含 `Storage`、`normalizeConfig`、适配器工厂等）；`engine/`、`pet/`、`features/` 占位类挂在 `window.BabyPlum.<ClassName>`。
- 浏览器加载顺序（M1 写入 `index.html`）：`core/event_bus.js` → `core/audio.js` → `core/storage.js` → `engine/*` → `pet/*` → `features/*` → 组合根启动脚本。

---

## 3. 依赖方向与通信规则

```
                     ┌──────────────────────────────────────────────┐
   main.js ◄─IPC─► preload.js ◄─window.babyPlum─► index.html（组合根）
                                                        │
              ┌─────────────────────────────────────────┼─────────────────────────┐
              ▼                                         ▼                         ▼
          src/pet/*                                 src/engine/*             src/features/*
              │                                         │                         │
              └──────────────► src/core/* ◄─────────────┴─────────────────────────┘
                        (event_bus.js / storage.js / audio.js)
              ▲
              │  只读参数（启动时加载一次，运行期不读盘）
          data/skills.json、data/config.default.json
```

**硬性规则**

1. **只能向下依赖 core**：`engine/`、`pet/`、`features/` 之间禁止互相 `require` 或直接调用方法；跨模块协作一律 `eventBus.emit(...)`，需要响应时 `eventBus.on(...)`。
2. **`features/` → 仅事件总线**：`features/*` 只允许依赖 `core/event_bus.js`（及启动时注入的只读配置对象），禁止引用 `engine/`、`pet/`、`main.js`、`preload.js`、Canvas、DOM 绘制 API、Electron。
3. **`renderer.js` 纯绘制**：禁止引用 `features/`、`state_machine.js`、`event_bus.js`（可不订阅任何业务事件）；每帧数据由组合根传入。
4. **`main.js` 零业务**：主进程只执行通用桌面能力（窗口 / 托盘 / 快捷键 / 穿透 / 配置持久化），不理解“大坐”“螺旋”等概念。
5. **组合根是唯一装配点**：`index.html` 对应的启动脚本负责加载配置、构造各模块、把模块接到事件总线上；模块自身不在顶层产生副作用（除 singleton 实例化）。
6. **配置加载一次**：`data/skills.json` 与 `data/config.default.json` 在启动时读入并冻结（M5 素材同理），运行期禁止读盘；技能参数通过构造参数 / 只读对象注入。
7. **事件载荷只读**：订阅者不得修改收到的 payload 对象；需要派生数据时自行复制。

---

## 4. 全局事件命名清单（V1 冻结）

> 以下 10 个事件名是 V1 的**冻结契约**，大小写、冒号与下划线不得改动，不得新增同义别名。所有时间戳 `timestamp` 均为 `performance.now()` 毫秒；所有坐标、速度单位分别为逻辑 CSS 像素与 CSS 像素 / 秒。

| 事件名 | 发布者 | 订阅者 | 触发时机 | payload 契约 |
| --- | --- | --- | --- | --- |
| `pet:drag_start` | `input_router.js` | `state_machine.js`、`debug_hud.js` | 指针按下后位移首次超过 `drag_threshold_px`（5px） | `{ x, y, pointerId, timestamp }`（x/y 为当前指针逻辑坐标） |
| `pet:drag_end` | `input_router.js` | `state_machine.js`、`debug_hud.js` | 拖拽中指针抬起或取消（甩飞场景先于 `pet:flick` 广播） | `{ x, y, pointerId, timestamp }`（最终位置，已夹紧在屏幕内） |
| `pet:flick` | `input_router.js` | `state_machine.js`、`debug_hud.js` | 松手前 `flick_window_ms`（100ms）内瞬时速度超过阈值（无论是否进入拖拽；若进入拖拽，在 `pet:drag_end` 之后广播） | `{ x, y, vx, vy, speed, timestamp }`（速度向量与速率，单位 px/s） |
| `pet:long_press` | `input_router.js` | `state_machine.js`、`debug_hud.js` | 位移 ≤ 5px 且按住满 `long_press_ms`（500ms），每次按压仅一次 | `{ x, y, timestamp }` |
| `pet:single_click` | `input_router.js` | `state_machine.js`、`debug_hud.js` | `multi_click_window_ms`（350ms）窗口内恰好 1 次有效点击 | `{ x, y, timestamp }` |
| `pet:triple_click` | `input_router.js` | `state_machine.js`、`debug_hud.js` | 350ms 窗口内累计 3 次有效点击（同时抑制本轮单击） | `{ x, y, clickCount: 3, timestamp }` |
| `pet:state_change` | `state_machine.js` | 组合根（采集帧数据传给渲染器）、`debug_hud.js`、`features/*` | 状态机完成一次合法迁移 | `{ from, to, timestamp }`（`from`/`to` 为状态名） |
| `bullet:spawn` | `bullet_pool.js` | 组合根（采集帧数据传给渲染器）、`debug_hud.js`、后续道具扩展 | 任意泪弹 / 炸弹 / 特效弹幕实际入池时 | `{ type, x, y, vx, vy, radius, source, timestamp }`（`source` 为招式或功能名，如 `slam` / `spin` / `bounce` / `pomodoro` / `egg`） |
| `pomodoro:finish` | `pomodoro.js` | 组合根（采集帧数据传给渲染器）、`state_machine.js`、`debug_hud.js` | 番茄钟倒计时自然归零（不含取消） | `{ mode, duration_ms, timestamp }`（`mode`: `test` / `25m` / `45m`） |
| `hud:toggle` | 主进程全局 F9 → `preload.js` → 渲染进程组合根 | `debug_hud.js` | 用户按下全局 F9 或 HUD 切换入口 | `{ visible, timestamp }`（`visible` 为切换后的目标显隐状态） |

**事件补充规则**

- 事件监听器必须容忍 payload 缺失字段（调试或异常路径下不崩溃）。
- 同一事件多订阅者时，不依赖订阅顺序表达业务优先级；优先级由 `state_machine.js` 内部显式仲裁。
- 事件广播为同步调用；监听器抛出的异常由 `event_bus.js` 隔离，禁止在监听器里做长耗时同步操作。
- 同一监听器对同一事件重复 `on` 只占一个槽位（内部 `Set` 去重），任一退订函数都会移除该槽位；`emit` 遍历订阅快照并跳过派发期间被 `off` 的监听器，派发期间新 `on` 的监听器从下一次 `emit` 起生效（极端重入：同一函数在派发期间先 `off` 再 `on` 会重新进入当前快照的调用路径，业务不得依赖此顺序）。
- **新增全局事件流程**：先在本表登记（名称、发布者、订阅者、payload），再写实现与测试。

**M4 已登记扩展事件（在 10 个冻结事件之外，供 M4 可插拔功能与组合根协作）**

| 事件名 | 发布者 | 订阅者 | 触发时机与 payload 契约 |
| --- | --- | --- | --- |
| `flute:collapse` | `context_menu.js` / 组合根 | `flute_mode.js`、`state_machine.js` | 请求和平饶恕收起（`{ timestamp }`） |
| `flute:summon` | `flute_mode.js` / `context_menu.js` / 组合根 | `flute_mode.js`、`state_machine.js` | 请求吹响溜溜笛召回（`{ reason?, timestamp }`） |
| `pomodoro:start` | `context_menu.js` / 组合根 | `pomodoro.js` | 启动番茄钟（`{ mode: 'test' \| '25m' \| '45m', timestamp }`） |
| `pomodoro:cancel` | `context_menu.js` / 组合根 | `pomodoro.js` | 取消番茄钟（`{ timestamp }`） |
| `egg:defeat` | 预留（M4.1 已移除 5 秒 20 连击触发，保留底层待命） | `state_machine.js`、`debug_hud.js` | 预留给后续以撒道具/彩蛋逻辑显式触发击破演出（`{ x, y, timestamp }`） |
| `pet:hide` / `pet:revive` | `state_machine.js` | 组合根、`debug_hud.js` | 彩蛋烟雾隐藏与 3 秒后降落复活通知（`{ reason?, timestamp }`） |
| `scale:change` | `context_menu.js` / 控制面板 → 组合根 | 组合根 | 切换 `1` / `1.5` / `2` / `3` 通用体型倍率（`{ scale: 1 \| 1.5 \| 2 \| 3, timestamp }`） |
| `skin:change` | `context_menu.js` / 控制面板 → 组合根 | 组合根 | 热切换 4 套皮肤（`{ skin: 'classic' \| 'delirium' \| 'fruity' \| 'delirium_fruity', timestamp }`） |
| `skill:trigger` | 控制面板 → 组合根 | `state_machine.js` | 从面板一键触发招式（`{ skill: 'slam' \| 'spin' \| 'bounce', timestamp }`，仅 `idle` 态响应，严格守卫招式互斥） |
| `pomodoro:start` | `context_menu.js` / 控制面板 → 组合根 | `pomodoro.js` | 启动定时倒计时（`{ mode: 'test' \| '25m' \| '45m' \| 'custom', minutes?: number, timestamp }`；自定义分钟数整数校验 `1..180`） |
| `audio:play` | `state_machine.js`、`flute_mode.js` | 组合根 → `audio.js` | 请求播放注册音效槽位（`{ name: 'slam'\|'spin'\|'bounce'\|'flute'\|'bye'\|'defeat', timestamp }`） |
| `config:change_request` / `config:changed` | `context_menu.js` / 组合根 | 组合根 → 主进程 `storage.js` | 请求持久化配置补丁 / 配置生效广播（`{ patch, immediate?, timestamp }` / `{ config, timestamp }`） |
| `app:quit_request` / `tray:reset_position` | `context_menu.js` / 托盘 | 组合根、`state_machine.js` | 请求优雅退出（含挥手与硬超时兜底）/ 重置位置到屏幕中央 |
| `bounce:stop` | 组合根 / `state_machine.js` | `debug_hud.js` | 台球反弹刹停通知（可选诊断） |

**M5.1 重构已登记扩展事件（皮肤三件套变色、桌面硬币掉落拾取、双击小羊皮纸、泪弹开关与金币养成）**

| 事件名 | 发布者 | 订阅者 | 触发时机与 payload 契约 |
| --- | --- | --- | --- |
| `pet:double_click` | `input_router.js` | 组合根、`debug_hud.js` | 350ms 连击窗口到期累计恰好 2 次有效点击时（`{ x, y, clickCount: 2, timestamp }`）；用于唤出 / 收起主画布纯穿透小羊皮纸 3-Agent 看板 |
| `coin:spawn` | `coin_pool.js` / 组合根 | `debug_hud.js`、后续扩展 | 桌面物理硬币入池时（`{ kind: 'penny' \| 'nickel' \| 'dime' \| 'golden' \| 'lucky', value, x, y, source, timestamp }`） |
| `coin:collect` | `coin_pool.js` / 组合根 | 组合根 → 主进程账本、`debug_hud.js` | 玩家左键拾取桌面硬币时（`{ kind, value, x, y, disappeared?, teleportedTo?, timestamp }`；指针事件直接消费，绝不传给 `input_router.js`） |
| `pet:idle_action` | `state_machine.js` | 组合根（`v102_drops.js`） | 糖梅宝宝在纯待机态触发 6 种自主待机动作时（`{ actionId, durationMs, timestamp }`） |
| `bomb:spawn` / `bomb:explode` | `bomb_pool.js` | 组合根、`debug_hud.js` | 超级即爆炸弹生成 / 引爆时（`{ x, y, hitPet?, timestamp }`；全屏/静音/饶恕态静默拦截不发布 `bomb:explode`） |
| `economy:updated` | 主进程 → 组合根 / 面板 | 组合根（刷新 `luck` 与面板状态）、`debug_hud.js` | 主进程账本完成任意金币/签到/喂养/定时发币变更并原子落盘后广播只读快照（`{ economy, reason?, deltaCoins?, message?, timestamp }`） |
| `care:action` | 面板 → 主进程 | 主进程 `economy.js` + `storage.js` | 面板发起每日签到或金币补给动作（`{ type: 'checkin' \| 'supply', supplyId?, timestamp }`；余额与防重全部在主进程校验） |

---

## 5. 数据契约

### 5.1 `data/config.default.json` 与运行期 `config.json`

| 字段 | 类型 | 默认值 | 说明与约束 |
| --- | --- | --- | --- |
| `schema_version` | number | `1` | 必须为 `1`；每次保存由 `storage.js` 强制写回；未来迁移据此判断 |
| `scale` | number | `2` | 允许值 `1` / `1.5` / `2` / `3`（迷你 / 小巧 / 标准 / 巨大，向后兼容旧版 `1`/`2`/`3`）；控制 4 套皮肤的通用体型倍率与碰撞半径/阴影/夹紧边距 |
| `muted` | boolean | `true` | 全局静音（默认开启，由用户手动取消静音；同时控制宠物与控制面板纸张/菜单音效） |
| `tears_enabled` | boolean | `true` | **M5.1 重构**：泪弹特效开关；关闭后仅拦截泪弹/水花/脚下渍并瞬时清屏，完整保留宠物动作、音效与桌面硬币掉落 |
| `position` | object \| null | `null` | `null` 表示使用默认待机位置；否则为 `{ x, y }` 逻辑坐标（CSS px） |
| `skin` | string | `"classic"` | 允许值 `'classic'` / `'delirium'` / `'fruity'` / `'delirium_fruity'`；旧版缺失该字段自动补默认 `'classic'`，缺图自动安全回退 `'classic'` |
| `economy` | object | `{ coins: 0, xp: 0, level: 1, vitality: 80, fullness: 80, mood: 80, luck: 0, daily_luck: 0, daily_luck_date: "", last_checkin_date: "", checkin_streak: 0, total_coins_earned: 0, last_care_ts: 0 }` | **M5.1 / v1.0.2 以撒金币养成单一账本**：平滑兼容旧版 `schema_version: 1` 配置自动补齐；`daily_luck`（`0~10`）与 `daily_luck_date`（`YYYY-MM-DD` 本地自然日）在读取/结算/面板快照前自动跨零点清零，并并入 `effectiveLuck` 展示；所有金币与幸运值变更仅允许在 `main.js` 经 `economy.js` + `storage.js` 校验并原子落盘 |
| `pocket_codex` | object | `{ collected_tarot_ids: [], collected_reverse_tarot_ids: [], collected_pill_color_ids: [], collected_pill_effect_ids: [] }` | **v1.0.2 Batch 3 口袋图鉴持久收集册**：三处同步白名单化（`config.default.json` / `storage.js` / `main.js` `sanitizeBusinessConfig`）；正位塔罗 `1..22`、逆位塔罗 `56..77`、药丸外形 `1..15`（预留）、药丸效果 `0..49`（预留）；集齐全部 22 张正位自动解锁逆位自然掉落与逆位图鉴 |

### 5.3 M5 / M5.1 重构：纯以撒宽屏控制面板、不抢焦点主画布与 3-Agent 看板 IPC 契约

- **主宠物窗口防抢焦点 / 全屏视频防暂停黑屏铁律**：主全屏透明宠物窗口强制设置 `focusable: false`，启动与展示只允许使用 `showInactive()`，任何手势、台球运动、硬币拾取、小羊皮纸开关或控制面板关闭均禁止对主宠物窗口调用 `focus()` / `show()` 或反复重设 `setAlwaysOnTop()`，彻底消除 Windows `WS_EX_NOACTIVATE` 缺失与 DWM 合成层重排导致的浏览器全屏视频暂停/黑屏；F9 调试 HUD 由主进程 `globalShortcut` 与面板开关双轨触发，不受主窗口不可聚焦影响。
- **单一事实源原则**：`main.js` + `storage.js` 为持久化配置与金币养成账本的唯一事实源；所有金币增减、自然日签到与补给扣费仅允许在 `main.js` 经 `economy.js` + `storage.js` 校验并原子落盘；主画布与面板进程只读消费同步快照，严禁直接读写磁盘或直接篡改余额。
- **跨窗口隔离与多目标穿透优先级**：面板为独立无边框紧凑以撒像素窗口（`panel.html` + `panel_preload.js`，496×332，纯以撒像素纸面 6 Tab 固定顺序：`养成` / `换肤` / `定时` / `地下室` / `图鉴` / `设置`，「设置」严格置底，`transparent: true`、`frame: false`、`alwaysOnTop: true`、`skipTaskbar: true`、`resizable: false`、`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`）；独立「图鉴」页签采用居中三入口目录（道具图鉴 `死亡证明` `xx/720`、卡牌图鉴 `黑桃 A` `xx/44`、药丸图鉴 `全蓝药丸` `xx/50`），68 核心态下道具图鉴照常可用、卡牌与药丸入口置灰温和提示；「地下室」回归纯粹房间玩法（商店 / 宝箱房 / 骰子房 / 一键刷新）；启动时预创建隐藏（`show: false`），弹出时根据宠物/溜溜笛坐标定位并夹紧在主屏 `workArea` 内，带弹出保护窗（220ms）防失焦竞态闪退；面板打开期间主画布保持 `THROUGH`，不抢焦点、不锁死桌面穿透、不中断正在播放的自主招式。主画布双击弹出的小羊皮纸 3-Agent 看板直接画在全屏主画布宠物旁（自动避开四边与任务栏），100% 鼠标穿透、不进入命中集合。主画布 `PassThroughController` 支持有限多目标捕获 `[activePetOrFlute, ...activeCoins, ...activeCards]`，左键点击优先级严格为**硬币/卡牌拾取 > 宠物手势**（命中拾取物直接消费事件，绝不透传至 `input_router.js`）。
- **登记 IPC 通道**：
  - 主画布 → 主进程：`baby-plum:open-panel`（请求就近弹出/聚焦面板）、`baby-plum:sync-panel-state`（推送运行态只读快照）、`baby-plum:economy-earn`（上报硬币拾取/金硬币折算/幸运硬币加幸运/定时完成事件，由主进程校验并原子加币落盘）、`baby-plum:get-agent-quota`（拉取主进程 3-Agent 动态活跃额度只读快照，严禁包含任何凭据或 CSRF Token）、`baby-plum:get-fullscreen-status`（1000ms TTL 缓存查询当前系统全屏独占/演示状态，供超级即爆炸弹防打扰守卫复用）、`baby-plum:get-pocket-catalog`（读取内存缓存的 `pocket_catalog` 序列化快照，68 核心态返回 `{ ready: false, catalog: null }`）、`baby-plum:pocket-collect-card`（原子结算桌面塔罗牌拾取：点亮 `pocket_codex` + 应用安全封顶微奖励 + 广播双窗刷新）。
  - 主进程 → 主画布（仅隔离调试开关）：`baby-plum:dev-trigger`（仅当 `BABY_PLUM_ENABLE_DEV_TRIGGERS=1` 时启用，绑定 `F6` 金硬币 / `F7` 幸运硬币 / `F8` 红笑脸炸弹 / `Shift+F6` 正位塔罗 / `Shift+F7` 逆位塔罗，绝不占用 `F9`/`F11`；生产默认不注册任何快捷键或监听）与 `baby-plum:dev-trigger-result`（回传调试触发坐标或拦截原因）。
  - 面板 → 主进程：`baby-plum:panel-get-state`（拉取最新只读状态快照，含 `tearsEnabled`、`economy`、`basement`、`pocket_codex`、`deathCertificateSprite`、`pocketCatalogReady`）、`baby-plum:panel-get-assets`（读取启动期已缓存在内存的皮肤/动画/纸面 UI/心形/硬币/卡牌/药丸/纸张音效资源包，零读盘）、`baby-plum:get-pocket-catalog`（读取内存缓存的塔罗/药丸/黑桃 A 图鉴快照）、`baby-plum:panel-command`（发送白名单控制指令：`skill:trigger` / `skin:set` / `scale:set` / `mute:set` / `tears:set` / `care:checkin` / `care:supply` / `pomodoro:start` / `pomodoro:start-custom` / `pomodoro:cancel` / `flute:collapse` / `flute:summon` / `reset-position` / `hud:toggle` / `quit`）、`baby-plum:panel-hide`（隐藏面板）。
  - 主进程 → 面板：`baby-plum:panel-state-update`（只读状态更新推送，含 `tearsEnabled`、`economy`、`basement`、`pocket_codex`、`importState` 与操作反馈提示）。其中 `importState` 透传核心/扩展素材分级检测字段：`assetsMissing`（等同于 `coreMissing`，仅核心 68 项缺失时为 `true`）、`coreMissing`、`extendedMissing`、`missingTier`（`'none' | 'extended' | 'core'`）、`extendedMissingCount`、`missingCount`、`totalAssets`。
- **v1.0.2 扩展资产路径与 `pocket_catalog.json` Schema**：
  - `CORE_REQUIRED_FILES`（68 项）与 `V102_EXTENDED_FILES`（37 项：金/幸运硬币 4、超级即爆炸弹 7、塔罗牌正/逆位 8、药丸 2、扩展音效 15 含 4 个卡牌核真音效 `card_flip_light`/`card_flip_dark`/`card_holy`/`card_unholy`、重建图鉴 `v102/pocket/pocket_catalog.json` 1）共同构成 `ALL_ACTIVE_FILES`（105 项），老用户仅含 68 项核心资产时全部加载器（`loadAssetBundleOnce`、`scanSfxBundleOnce`、`loadPocketCatalogOnce`）平滑返回 `null`/未就绪态且不亮红标。
  - `v102/pocket/pocket_catalog.json` Schema：`{ schema_version: 1, catalog: "babyplum.pocket", meta: { version: 1, tarot_count: 22, reverse_tarot_count: 22, pill_color_count: 13, pill_effect_count: 50 }, icons: { ace_of_spades: { anim: "36_AceOfSpades", crop } }, ace_of_spades_crop: crop, tarot_cards: [{ id, order, reversed: false, hud_anim, crop, name_en, name_zh, description_en, description_zh }], reverse_tarot_cards: [...], pill_colors: [{ color_id, key, name_zh, pickup_crop, hud_crop }], pill_effects: [{ id, order, name_en, name_zh, description_en, description_zh, effect_class, polarity: 'positive' | 'negative' | 'neutral' }] }`。
  - 主进程 → 主画布：`baby-plum:context-menu-action`（统一转发面板与托盘动作，经组合根转为事件总线消息）、`baby-plum:economy-updated`（推送主进程校验落盘后的最新只读 `economy` 快照）、`baby-plum:play-ui-sfx`（通知播放纸张滑入/滑出等 UI 音效，受静音总开关控制）。

**读写规则（由 `src/core/storage.js` 实现并受测试约束）**

- 读取：适配器异常、文件不存在、JSON 语法损坏、顶层非对象 → 全部回退默认配置，不抛错。
- 合并：以默认配置为 Schema 深合并；缺失字段补默认；类型不符（如 `scale: "big"`、`muted: 1`、`scale: NaN`）回退默认；默认值为 `null` 的字段视为“可空对象”，只接受 `null` 或普通对象（其余类型回退 `null`）；未知字段丢弃；`schema_version` 始终写为 `1`。
- 补丁更新（`Storage.update(patch)`）：保留当前配置中未修改的字段；补丁里类型非法的字段被忽略（保留当前值）；`position: null` 可显式清空位置；Schema 之外的键（含 `__proto__` / `constructor` / `prototype`）一律忽略，不进入中间结果；结果仍按上述规则归一化后保存。
- `position` 的 `x` / `y` 数值合法性（有限数字）与屏幕夹紧由写入方 / 消费方（M1 主进程与拖拽逻辑）负责校验；`storage.js` 只保证顶层类型为 `null` 或普通对象，不承担业务校验。
- 写入：先归一化再以 `JSON.stringify(config, null, 2)` 序列化；文件适配器通过同目录 `.tmp` + `rename` 原子替换；写入失败向调用方抛出（由主进程处理），读取失败永不抛出。
- 运行期 `config.json` 位于 Electron `userData` 目录，已被 `.gitignore` 忽略；仓库内只保留 `data/config.default.json`。
- 渲染进程不直接读盘：配置读取 / 保存经 `preload.js` 白名单 API 委托主进程，由主进程调用 `storage.js`（内存 / localStorage 适配器仅用于测试或纯前端调试）。

### 5.2 `data/skills.json`

顶层结构：`schema_version`（1）、`gesture`、`bullet_pool`、`skills`。**所有招式与弹幕数值从本文件读取**，代码中不得出现等价魔法数字。

| 路径 | 初始值 | 说明 |
| --- | --- | --- |
| `gesture.drag_threshold_px` | `5` | 拖拽启动位移阈值（px） |
| `gesture.long_press_ms` | `500` | 长按触发时长（ms） |
| `gesture.multi_click_window_ms` | `350` | 单击 / 三连击聚簇窗口（ms） |
| `gesture.flick_window_ms` | `100` | 甩飞瞬时速度采样窗口（ms） |
| `gesture.flick_speed_threshold_px_s` | `900` | 甩飞速率阈值（px/s） |
| `bullet_pool.max_bullets` | `180` | **弹幕硬上限熔断阀**；任何招式 / 番茄钟 / 彩蛋不得绕过 |
| `bullet_pool.recycle_policy` | `"oldest"` | 超限时回收最老泪弹 |
| `bullet_pool.bullet_radius_px` | `6` | 泪弹基础半径 |
| `bullet_pool.water_stain.enabled` | `true` | 是否生成水迹 |
| `bullet_pool.water_stain.fade_ms` | `3000` | 水迹淡出时长（ms） |
| `bullet_pool.water_stain.radius_px` | `10` | 水迹初始半径 |
| `skills.slam` | `trigger_event: "pet:single_click"`；`rings`: inner（12 颗、140 px/s、出生半径 90）+ outer（20 颗、280 px/s、出生半径 130）；`water_stain: true` | 大坐：内圈慢速 + 外圈快速两圈红泪 + 水迹 |
| `skills.spin` | `trigger_event: "pet:triple_click"`；`duration_ms: 1500`；`emit_interval_ms: 50`；`angle_step_deg: 17`；`bullet_speed_px_s: 220` | 螺旋旋转：1.5 秒递增角度螺旋泪弹 |
| `skills.bounce` | `trigger_events: ["pet:long_press", "pet:flick"]`；`duration_ms: 5000`；`bullet_speed_px_s: 320`；`wall_bounce: true`；`spray_count: 6`；`spray_speed_px_s: 240`；`spray_cone_deg: 90`；`stop_on_single_click: true` | 台球反弹：全屏四边反射 + 反方向喷泪弹，持续 5 秒或单击刹停 |

**M4 参数登记（已写入 `data/skills.json`）**：`pomodoro`（`modes: { test: 10000, 25m: 1500000, 45m: 2700000 }`、`alert_bounce_ms: 3000`、`alert_follow_slam: true`）、`egg`（`click_count: 20`、`window_ms: 5000`、`burst_bullet_count: 18`、`smoke_duration_ms: 650`、`revive_delay_ms: 3000`）、`flute`（`icon_size_px: 48`、`margin_right_px: 24`、`margin_bottom_px: 24`、`hit_padding_px: 8`、`quit_timeout_ms: 2200`）、`sfx.slots`（6 槽位清单）。

---

## 6. 状态机与交互优先级契约

### 6.1 V1 状态集合

| 状态 | 含义 | 进入来源 | 退出目标 |
| --- | --- | --- | --- |
| `idle` | 待机：纯色像素占位圆（M5 后为精灵）原地小半径转圈圈 | 初始状态、招式结束、复活、召唤 | `dragging` / `slam` / `spin` / `bounce` / `spared` / `hidden` |
| `dragging` | 拖拽中：仅更新内存坐标并夹紧在屏幕内 | `pet:drag_start` | `idle`（`pet:drag_end`） |
| `slam` | 大坐招式播放中 | `pet:single_click`（非 `bounce`/`spared`/`hidden` 状态） | `idle` |
| `spin` | 螺旋旋转播放中（1.5 秒） | `pet:triple_click` | `idle` |
| `bounce` | 台球反弹进行中（最长 5 秒） | `pet:long_press` / `pet:flick` | `idle`（5 秒到期或单击刹停） |
| `spared` | 和平饶恕：收起为右下角糖梅溜溜笛，不响应攻击手势 | 右键「放过它」 | `idle`（点击溜溜笛召唤） |
| `hidden` | 击破彩蛋：烟雾隐藏，3 秒后复活 | 5 秒内连点 20 下 | `idle`（3 秒计时结束） |

规则：每次迁移必须发布 `pet:state_change`；同状态不重复发布；任何未登记迁移视为 Bug。

### 6.2 手势与招式仲裁（防冲突）

- **拖拽优先**：位移超过 5px 后进入拖拽，本次按压不再产生单击 / 长按；松手时先广播 `pet:drag_end`，若松手前 100ms 瞬时速度超过阈值再广播 `pet:flick`（随后进入 `bounce`）。拖拽与甩飞均不产生单击事件，绝不误触大坐。
- **三连击吞单击**：350ms 窗口聚簇为 3 次点击时只发布 `pet:triple_click`，不发布 `pet:single_click`。
- **长按不点击**：达到 500ms 即发布 `pet:long_press`，抬起时不再计入单击。
- **`bounce` 状态中的单击 = 刹停**：`state_machine.js` 在 `bounce` 状态收到 `pet:single_click` 时只执行刹停，**不触发大坐**。
- **`spared` / `hidden` 状态**：忽略 `pet:single_click` / `pet:triple_click` / `pet:long_press` / `pet:flick`；`spared` 仅响应溜溜笛点击召唤，`hidden` 仅等待复活计时。
- **招式互斥**：同一时刻只有一个主动招式状态（`slam` / `spin` / `bounce`）；新招式请求由状态机按上表决定接受、忽略或替换，禁止两个招式同时写弹幕池。

---

## 7. 渲染契约

1. **单画布双层顺序**：清屏 → 弹幕特效层（水迹 → 泪弹 → 烟雾 / 炸弹幕）→ 实体交互层（溜溜笛 → 糖梅宝宝）→ 调试 HUD（仅 F9 开启）。每帧顺序固定，不允许模块各自 `requestAnimationFrame` 抢画。
2. **`renderer.js` 严禁包含业务逻辑**：它只接收一帧的只读数据（实体帧描述、弹幕池快照 / 活跃列表、水迹、HUD 诊断数据）并绘制；不得根据状态名自行计算位移、触发新弹幕或改变游戏数据。
3. **像素无损**：`ctx.imageSmoothingEnabled = false` 在每次 resize 后重设；CSS `image-rendering: pixelated`；缩放倍率 1x / 2x / 3x 使用整数倍。
4. **M1～M4 占位图**：纯色像素占位圆（含碰撞圆）表达全部状态；M5 真像素素材通过 `sprite_loader.js` 启动预加载后注入，缺组时回退到同一套占位图绘制路径。
5. **零闪烁切换**：精灵 / 占位帧均为预加载内存对象；切换状态只换帧引用，不在切换时创建 Image、读文件或改变画布尺寸。
6. **HUD 只读与手势脉冲圈收敛**：`debug_hud.js` 只读绘制，数据每帧由渲染循环传入；HUD 显隐只由 `hud:toggle` 控制。4 种手势脉冲彩圈（单击/三连击/长按/甩飞，即 `pet.feedback` 外扩光环）仅在 F9 调试 HUD 开启时由 `renderer.js` 渲染（通过 `frame.debugHudVisible` 或 `debugHud.isVisible()` 单向透传），默认常态下不绘制，且不影响招式触发与动作动画。

---

## 8. 错误处理与兜底契约

| 场景 | 约定行为 | 负责模块 |
| --- | --- | --- |
| 监听器抛异常 | 捕获并 `console.error`，不影响同一事件其他监听器，`emit` 返回成功数 | `event_bus.js` |
| 配置文件缺失 / 非法 JSON / 字段类型错误 / 适配器读取异常 | 回退默认配置，补齐 `schema_version: 1`，不阻塞启动 | `storage.js` |
| 配置写入失败 | 向调用方抛出，由主进程决定重试或提示，不静默丢配置 | `storage.js` → `main.js` |
| 音效文件缺失 / 播放被策略拦截 / 解码失败（`play()` 返回 rejected Promise） | 已发起播放时 `play()` 返回 `true`，rejection 在内部吞掉，不产生未处理拒绝；未注册、静音、工厂异常、返回无效实例、`play()` 同步抛错等同步失败返回 `false`；加载 / 播放路径永不抛错，空 `assets/sfx/` 目录零报错 | `audio.js` |
| 单个精灵组缺失 / 加载失败（M5） | 仅该组回退占位图，其余组正常，不崩溃 | `sprite_loader.js` → `renderer.js` |
| 弹幕达到硬上限 180 | 熔断：回收最老泪弹后再入池，对象池规模恒定 | `bullet_pool.js` |
| 穿透状态可能锁死 | 失焦立即强制穿透 + 定时看门狗强制穿透 | 渲染进程几何判定 + `main.js` 执行 |
| 托盘退出 | 注销全局快捷键 → 销毁托盘 → 关闭窗口 → 退出应用，无僵尸进程 | `main.js` |

**禁止**：`catch` 后静默吞掉配置写入错误、窗口创建错误或致命启动错误；静默兜底只允许用于音效、非关键素材、损坏配置读取与调试数据。

---

## 9. 变更流程（契约先行）

1. 先改本文件：新增 / 修改事件、payload、状态、数据字段、模块边界，必须先在 `ARCHITECTURE.md` 登记。
2. 再改 `data/*.json` 与测试（`tests/` 覆盖新契约），最后写实现。
3. 每个里程碑（M0～M6）验收通过后独立 Git 提交；M6 打 `v1.0.0` 标签。
4. 出现一处有效 Bug，按“同类暗雷横向全量扫查”原则排查同类路径，并在测试中补回归用例。
5. V2 / V3 扩展（以撒道具协同、天使 / 恶魔路线、桌面硬币 / 红心 / 主动道具槽）只能新增事件订阅者与 JSON 配置，不得破坏本文件的 10 个冻结事件与模块依赖方向。
