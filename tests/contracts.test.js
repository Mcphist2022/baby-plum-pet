'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const readText = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
const readJson = (relativePath) => JSON.parse(readText(relativePath));

const FROZEN_EVENTS = [
  'pet:single_click',
  'pet:triple_click',
  'pet:long_press',
  'pet:flick',
  'pet:drag_start',
  'pet:drag_end',
  'pet:state_change',
  'bullet:spawn',
  'pomodoro:finish',
  'hud:toggle',
];

test('package.json 配置入口、启动脚本与 Electron 依赖', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.main, 'main.js');
  assert.equal(pkg.scripts.start, 'electron .');
  assert.equal(typeof pkg.scripts.test, 'string');
  assert.ok(pkg.devDependencies && pkg.devDependencies.electron, 'electron devDependency missing');
});

test('.gitignore 忽略 node_modules/、dist/、config.json', () => {
  const lines = readText('.gitignore').split(/\r?\n/).map((line) => line.trim());
  for (const expected of ['node_modules/', 'dist/', 'config.json']) {
    assert.ok(lines.includes(expected), `.gitignore missing ${expected}`);
  }
});

test('M0 目录结构与占位文件齐全', () => {
  const files = [
    'ARCHITECTURE.md',
    'PROJECT_PLAN.md',
    '.gitignore',
    'package.json',
    'main.js',
    'preload.js',
    'index.html',
    'data/skills.json',
    'data/config.default.json',
    'src/core/event_bus.js',
    'src/core/storage.js',
    'src/core/audio.js',
    'src/engine/renderer.js',
    'src/engine/bullet_pool.js',
    'src/engine/debug_hud.js',
    'src/pet/state_machine.js',
    'src/pet/input_router.js',
    'src/pet/sprite_loader.js',
    'src/features/flute_mode.js',
    'src/features/pomodoro.js',
    'src/features/context_menu.js',
  ];
  for (const relativePath of files) {
    assert.equal(fs.existsSync(path.join(ROOT, relativePath)), true, `missing file: ${relativePath}`);
  }

  const assetDirs = [
    'assets/raw',
    'assets/sprites/idle',
    'assets/sprites/slam',
    'assets/sprites/spin',
    'assets/sprites/bounce',
    'assets/sprites/wave',
    'assets/sfx',
  ];
  for (const dir of assetDirs) {
    assert.equal(fs.existsSync(path.join(ROOT, dir)), true, `missing dir: ${dir}`);
    assert.equal(fs.existsSync(path.join(ROOT, dir, '.gitkeep')), true, `missing .gitkeep in ${dir}`);
  }
});

test('main.js / preload.js / index.html 为 M0 占位且写明职责', () => {
  const mainJs = readText('main.js');
  assert.match(mainJs, /M0 占位/);
  assert.match(mainJs, /M1 实现/);
  assert.match(mainJs, /托盘/);
  assert.match(mainJs, /F9/);

  const preloadJs = readText('preload.js');
  assert.match(preloadJs, /contextBridge/);
  assert.match(preloadJs, /禁止暴露原始 ipcRenderer/);

  const html = readText('index.html');
  assert.match(html, /M0 占位/);
  assert.match(html, /Canvas/);
});

test('data/skills.json 初始参数完整：180 硬上限、水迹 3 秒、三大招式', () => {
  const skills = readJson('data/skills.json');
  assert.equal(skills.schema_version, 1);

  assert.equal(skills.gesture.drag_threshold_px, 5);
  assert.equal(skills.gesture.long_press_ms, 500);
  assert.equal(skills.gesture.multi_click_window_ms, 240);
  assert.equal(skills.gesture.flick_window_ms, 100);
  assert.ok(skills.gesture.flick_speed_threshold_px_s > 0);

  assert.equal(skills.bullet_pool.max_bullets, 180);
  assert.equal(skills.bullet_pool.recycle_policy, 'oldest');
  assert.equal(skills.bullet_pool.water_stain.enabled, true);
  assert.equal(skills.bullet_pool.water_stain.fade_ms, 3000);

  const { slam, spin, bounce } = skills.skills;
  assert.equal(slam.trigger_event, 'pet:single_click');
  assert.deepEqual(slam.rings.map((ring) => ring.name), ['inner', 'outer']);
  assert.ok(slam.rings[1].speed_px_s > slam.rings[0].speed_px_s, 'outer ring must be faster than inner');
  assert.equal(slam.water_stain, true);
  assert.ok(slam.rings.every((ring) => ring.count > 0 && ring.speed_px_s > 0 && ring.spawn_radius_px > 0));

  assert.equal(spin.trigger_event, 'pet:triple_click');
  assert.equal(spin.duration_ms, 1500);
  assert.ok(spin.emit_interval_ms > 0 && spin.angle_step_deg > 0 && spin.bullet_speed_px_s > 0);

  assert.deepEqual(bounce.trigger_events, ['pet:long_press', 'pet:flick']);
  assert.equal(bounce.duration_ms, 5000);
  assert.equal(bounce.wall_bounce, true);
  assert.equal(bounce.stop_on_single_click, true);
  assert.ok(bounce.spray_count > 0 && bounce.spray_speed_px_s > 0 && bounce.spray_cone_deg > 0);

  const { DEFAULT_IDLE_ACTIONS_CONFIG, MICRO_EXPRESSION_IDS } = require('../src/pet/state_machine.js');
  assert.ok(skills.idle_actions && typeof skills.idle_actions === 'object', 'idle_actions config missing');
  assert.deepEqual(skills.idle_actions.pool, [...MICRO_EXPRESSION_IDS]);
  assert.equal(skills.idle_actions.wait_min_ms, 270000);
  assert.equal(skills.idle_actions.wait_max_ms, 330000);
  assert.equal(skills.idle_actions.wait_min_ms, DEFAULT_IDLE_ACTIONS_CONFIG.wait_min_ms);
  assert.equal(skills.idle_actions.wait_max_ms, DEFAULT_IDLE_ACTIONS_CONFIG.wait_max_ms);
  assert.equal(skills.idle_actions.duration_min_ms, DEFAULT_IDLE_ACTIONS_CONFIG.duration_min_ms);
  assert.equal(skills.idle_actions.duration_max_ms, DEFAULT_IDLE_ACTIONS_CONFIG.duration_max_ms);
  assert.equal(skills.idle_actions.feed_happy_duration_ms, DEFAULT_IDLE_ACTIONS_CONFIG.feed_happy_duration_ms);
  assert.equal(skills.idle_actions.feed_happy_sfx, 'flute');
});

test('skills.json 中引用的触发事件均在冻结事件清单内', () => {
  const skills = readJson('data/skills.json');
  const { slam, spin, bounce } = skills.skills;
  const referenced = [slam.trigger_event, spin.trigger_event, ...bounce.trigger_events];
  for (const eventName of referenced) {
    assert.ok(FROZEN_EVENTS.includes(eventName), `unregistered trigger event: ${eventName}`);
  }
});

test('ARCHITECTURE.md 包含 10 个冻结事件与关键边界约定', () => {
  const doc = readText('ARCHITECTURE.md');
  for (const eventName of FROZEN_EVENTS) {
    assert.ok(doc.includes(eventName), `ARCHITECTURE.md missing event: ${eventName}`);
  }
  assert.match(doc, /features\/.*禁止直接操作 Canvas 或调用 `main\.js`/);
  assert.match(doc, /所有招式与弹幕数值从本文件读取/);
  assert.match(doc, /严禁包含业务逻辑/);
  assert.match(doc, /imageSmoothingEnabled = false/);
  assert.match(doc, /image-rendering: pixelated/);
  assert.match(doc, /schema_version/);
  assert.match(doc, /成功发起播放即返回 `true`/);
  assert.match(doc, /加载 \/ 播放路径永不抛错/);
});

test('PROJECT_PLAN.md 完整保留 V1 节点、验收标准与防失控备忘录', () => {
  const doc = readText('PROJECT_PLAN.md');
  const requiredPhrases = [
    '架构定调',
    '单全屏锁定画布',
    '逻辑双层',
    '弹幕特效层',
    '实体交互层',
    '拖拽只改内存坐标',
    'DPI 拖拽抖动',
    '双窗口坐标偏移',
    'M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6',
    'event_bus.js',
    'storage.js',
    'schema_version: 1',
    'skills.json',
    'config.default.json',
    'Git 基准提交',
    '系统托盘',
    '重置位置',
    '小半径转圈圈',
    '纯几何距离',
    '失焦',
    '定时兜底',
    '碰撞圈',
    '状态名',
    '鼠标坐标',
    'THROUGH',
    'CAPTURE',
    'FPS',
    'DPI 缩放比',
    '高分屏无黑底白边',
    '底层窗口点击正常',
    '快速划过 20 次不锁死穿透',
    '托盘退出无僵尸进程',
    '拖拽（位移大于 5px，限制不出屏）',
    '100ms',
    'pet:flick',
    '500ms',
    'pet:long_press',
    '350ms',
    'pet:single_click',
    'pet:triple_click',
    'F9 日志逐项测试 5 次准确率 100%',
    '无拖拽误触大坐',
    '固定对象池',
    '硬上限熔断',
    '默认 180 颗',
    '最老泪弹',
    '3 秒淡出红色水迹',
    '内圈慢速 + 外圈快速两圈红泪',
    '螺旋泪弹',
    '全屏四边反射',
    '反方向喷泪弹',
    '持续 5 秒或单击刹停',
    '高分屏中心与水迹对齐',
    '边缘反弹不抽搐',
    '连放 2 分钟 FPS 不低于 50 且内存平稳',
    '和平饶恕',
    '糖梅溜溜笛',
    '收起/召唤',
    '番茄钟弹幕轰炸',
    '10秒测试/25分/45分/取消',
    '5 秒连点 20 下隐藏击破彩蛋',
    '炸弹幕',
    '烟雾隐藏',
    '3 秒复活',
    '低延迟音效模块',
    '缺文件静默跳过不报错',
    '1x/2x/3x 缩放',
    '静音',
    '放过它',
    '退出',
    'config.json',
    '全链路实机 Dry-Run',
    '空音效目录零报错',
    '重启配置保留',
    '启动预加载内存',
    '严禁运行期读盘',
    '缺图回退占位图',
    'imageSmoothingEnabled = false',
    'image-rendering: pixelated',
    '1x / 2x / 3x',
    '切换零闪烁',
    '删单组素材不崩溃',
    '全屏切屏 / 锁屏唤醒 / 1 小时挂机压测',
    'electron-builder',
    'Windows NSIS 安装版',
    'electron-updater',
    '架构防崩四铁律',
    '事件总线解耦',
    '参数全走 JSON',
    '存档自带 `schema_version`',
    '契约先行',
    '可控 Vibe 工作流',
    '每过节点 Git commit',
    'S/L 大法',
    '修 3 轮仍乱立刻回档',
    'M1～M4 死守纯色占位图',
    '逻辑与美术彻底分离',
    '常开 F9 调试 HUD',
    '弹幕硬上限熔断阀',
    '工程交付三条红线',
    '端到端 Dry-Run 绝不封板',
    '免死金牌',
    'DPI、穿透、托盘、异常兜底、配置重启',
    '横向全量扫查',
    'V2 / V3',
    '橡胶水泥',
    '弯勺',
    '寄生虫',
    '突变蜘蛛',
    '硫磺火',
    '天使 / 恶魔路线',
    '桌面硬币 / 红心',
    '主动道具槽',
  ];

  for (const phrase of requiredPhrases) {
    assert.ok(doc.includes(phrase), `PROJECT_PLAN.md missing phrase: ${phrase}`);
  }
});

test('所有 src 模块可被 Node 加载，占位模块暴露契约类', () => {
  const modules = [
    ['src/core/event_bus.js', 'EventBus'],
    ['src/core/storage.js', 'Storage'],
    ['src/core/audio.js', 'AudioManager'],
    ['src/engine/renderer.js', 'Renderer'],
    ['src/engine/bullet_pool.js', 'BulletPool'],
    ['src/engine/debug_hud.js', 'DebugHud'],
    ['src/pet/state_machine.js', 'PetStateMachine'],
    ['src/pet/input_router.js', 'InputRouter'],
    ['src/pet/sprite_loader.js', 'SpriteLoader'],
    ['src/features/flute_mode.js', 'FluteMode'],
    ['src/features/pomodoro.js', 'Pomodoro'],
    ['src/features/context_menu.js', 'ContextMenu'],
  ];

  for (const [relativePath, exportName] of modules) {
    const loaded = require(path.join(ROOT, relativePath));
    assert.equal(typeof loaded[exportName], 'function', `${relativePath} should export ${exportName}`);
  }
});
