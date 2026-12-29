'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SCHEMA_VERSION,
  DEFAULT_ECONOMY,
  DEFAULT_BASEMENT,
  DEFAULT_POCKET_CODEX,
  DEFAULT_CONFIG,
  Storage,
  createMemoryAdapter,
  createWebStorageAdapter,
  createFileAdapter,
  normalizeConfig,
  mergeWithDefaults,
} = require('../src/core/storage.js');

const DEFAULT_JSON_PATH = path.join(__dirname, '..', 'data', 'config.default.json');

test('DEFAULT_CONFIG 与 data/config.default.json 一致，且 schema_version 为 1', () => {
  const fileConfig = JSON.parse(fs.readFileSync(DEFAULT_JSON_PATH, 'utf8'));
  assert.equal(SCHEMA_VERSION, 1);
  assert.deepEqual(DEFAULT_CONFIG, fileConfig);
  assert.deepEqual(fileConfig, {
    schema_version: 1,
    scale: 2,
    panel_size: 'small',
    muted: false,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: null,
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });
});

test('空存储 / 非法 JSON / 非对象 JSON 均回退默认配置', () => {
  for (const raw of [null, undefined, '', '   ', '{bad json', '[]', '"text"', '42', 'null']) {
    const storage = new Storage({ adapter: createMemoryAdapter(raw === null ? {} : { 'config.json': raw }) });
    assert.deepEqual(storage.load(), DEFAULT_CONFIG, `raw=${String(raw)}`);
  }
});

test('save 强制写入 schema_version: 1、补齐默认值并丢弃未知字段', () => {
  const adapter = createMemoryAdapter();
  const storage = new Storage({ adapter });

  const saved = storage.save({
    schema_version: 99,
    scale: 3,
    muted: true,
    position: { x: 120, y: 240 },
    injected: 'should be dropped',
  });

  assert.deepEqual(saved, {
    schema_version: 1,
    scale: 3,
    panel_size: 'small',
    muted: true,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: { x: 120, y: 240 },
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });

  const persisted = JSON.parse(adapter.read('config.json'));
  assert.deepEqual(persisted, saved);
  assert.equal(persisted.injected, undefined);
  assert.deepEqual(storage.load(), saved);
});

test('读取部分配置时合并默认值，类型错误回退默认值，schema_version 归一为 1', () => {
  const storage = new Storage({
    adapter: createMemoryAdapter({
      'config.json': JSON.stringify({
        schema_version: 0,
        scale: '3',
        muted: 1,
        position: { x: 10, y: 20 },
        legacy_field: true,
      }),
    }),
  });

  assert.deepEqual(storage.load(), {
    schema_version: 1,
    scale: 2,
    panel_size: 'small',
    muted: false,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: { x: 10, y: 20 },
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });

  const partial = new Storage({
    adapter: createMemoryAdapter({ 'config.json': JSON.stringify({ scale: 1 }) }),
  });
  assert.deepEqual(partial.load(), {
    schema_version: 1,
    scale: 1,
    panel_size: 'small',
    muted: false,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: null,
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });

  // 旧配置显式写入 muted: true 且缺省 sfx_volume / coin_drop_enabled：保留 muted: true 并平滑补齐新字段
  const legacyMuted = new Storage({
    adapter: createMemoryAdapter({ 'config.json': JSON.stringify({ scale: 2, muted: true }) }),
  });
  assert.deepEqual(legacyMuted.load(), {
    schema_version: 1,
    scale: 2,
    panel_size: 'small',
    muted: true,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: null,
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });

  assert.equal(normalizeConfig({ scale: Number.NaN }).scale, 2);
  assert.equal(normalizeConfig({ scale: Infinity }).scale, 2);
  assert.equal(normalizeConfig({ muted: null }).muted, false);
  assert.equal(normalizeConfig({ position: 123 }).position, null);
  assert.equal(normalizeConfig({ position: 'corner' }).position, null);
  assert.equal(normalizeConfig({ position: [1, 2] }).position, null);
  assert.deepEqual(normalizeConfig({ position: { x: 8, y: 9 } }).position, { x: 8, y: 9 });
  assert.equal(normalizeConfig('{broken').schema_version, 1);
});

test('update 保留未修改字段并持久化，非法补丁字段不破坏已有值', () => {
  const storage = new Storage({
    adapter: createMemoryAdapter({
      'config.json': JSON.stringify({ scale: 3, muted: false, position: { x: 1, y: 2 } }),
    }),
  });

  const updated = storage.update({ muted: true });
  assert.deepEqual(updated, {
    schema_version: 1,
    scale: 3,
    panel_size: 'small',
    muted: true,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: { x: 1, y: 2 },
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });
  assert.deepEqual(storage.load(), updated);

  const afterBadPatch = storage.update({ scale: 'huge', position: 123, muted: 'yes' });
  assert.equal(afterBadPatch.scale, 3);
  assert.deepEqual(afterBadPatch.position, { x: 1, y: 2 });
  assert.equal(afterBadPatch.muted, true);
  assert.equal(afterBadPatch.schema_version, 1);

  const partialPosition = storage.update({ position: { x: 50 } });
  assert.deepEqual(partialPosition.position, { x: 50, y: 2 });

  const cleared = storage.update({ position: null });
  assert.equal(cleared.position, null);
  assert.equal(storage.load().position, null);
});

test('update 在损坏配置上可用、强制 schema_version: 1、支持 position 从 null 写入对象', () => {
  const adapter = createMemoryAdapter({ 'config.json': '{broken json' });
  const storage = new Storage({ adapter });

  const created = storage.update({ position: { x: 10, y: 20 }, schema_version: 99 });
  assert.deepEqual(created, {
    schema_version: 1,
    scale: 2,
    panel_size: 'small',
    muted: false,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: { x: 10, y: 20 },
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });
  assert.deepEqual(JSON.parse(adapter.read('config.json')), created);

  const scaled = storage.update({ scale: 1 });
  assert.equal(scaled.scale, 1);
  assert.deepEqual(scaled.position, { x: 10, y: 20 });
  assert.equal(scaled.schema_version, 1);

  const forcedVersion = storage.update({ schema_version: 42 });
  assert.equal(forcedVersion.schema_version, 1);
  assert.equal(JSON.parse(adapter.read('config.json')).schema_version, 1);
});

test('update 与 normalizeConfig 对 Schema 外键及危险键做纵深防御', () => {
  const adapter = createMemoryAdapter();
  const storage = new Storage({ adapter });

  const maliciousPatch = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"x":1},"unknown":"x","muted":true}'
  );
  const updated = storage.update(maliciousPatch);
  assert.deepEqual(updated, {
    schema_version: 1,
    scale: 2,
    panel_size: 'small',
    muted: true,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: null,
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(adapter.read('config.json').includes('polluted'), false);
  assert.equal(adapter.read('config.json').includes('unknown'), false);

  const raw = JSON.parse('{"position":{"__proto__":{"polluted":true},"x":1,"y":2,"constructor":"bad"}}');
  const normalized = normalizeConfig(raw);
  assert.deepEqual(normalized.position, { x: 1, y: 2 });
  assert.equal({}.polluted, undefined);

  const positionPatch = JSON.parse('{"__proto__":{"polluted":true},"x":5,"constructor":"bad"}');
  const updatedPosition = storage.update({ position: positionPatch });
  assert.deepEqual(updatedPosition.position, { x: 5 });
  assert.equal({}.polluted, undefined);
});

test('reset 恢复默认配置并持久化', () => {
  const adapter = createMemoryAdapter();
  const storage = new Storage({ adapter });
  storage.save({ scale: 1, muted: true, position: { x: 5, y: 6 } });

  assert.deepEqual(storage.reset(), DEFAULT_CONFIG);
  assert.deepEqual(storage.load(), DEFAULT_CONFIG);
});

test('load 返回值与默认值隔离：修改结果不影响后续读取', () => {
  const storage = new Storage({ adapter: createMemoryAdapter() });
  const first = storage.load();
  first.scale = 1;
  first.position = { x: 999, y: 999 };

  assert.deepEqual(storage.load(), DEFAULT_CONFIG);
  const defaults = storage.getDefaults();
  defaults.muted = true;
  assert.equal(storage.getDefaults().muted, false);
});

test('mergeWithDefaults 支持嵌套对象深合并、数组保持默认类型', () => {
  const defaults = {
    schema_version: 1,
    nested: { a: 1, b: { c: 2, d: 3 } },
    list: [1, 2],
    flag: false,
  };
  const merged = mergeWithDefaults(defaults, {
    nested: { b: { c: 9 }, unknown: true },
    list: 'not-an-array',
    flag: true,
    extra: 'dropped',
  });

  assert.deepEqual(merged, {
    schema_version: 1,
    nested: { a: 1, b: { c: 9, d: 3 } },
    list: [1, 2],
    flag: true,
  });

  const normalized = normalizeConfig({ nested: { b: { c: 9 } }, list: [7] }, defaults);
  assert.deepEqual(normalized, {
    schema_version: 1,
    nested: { a: 1, b: { c: 9, d: 3 } },
    list: [7],
    flag: false,
  });
});

test('读取失败回退默认配置；写入失败向调用方抛出', () => {
  const readFailure = new Storage({
    adapter: {
      read() {
        throw new Error('EACCES');
      },
      write() {},
    },
  });
  assert.deepEqual(readFailure.load(), DEFAULT_CONFIG);

  const writeFailure = new Storage({
    adapter: {
      read() {
        return null;
      },
      write() {
        throw new Error('disk full');
      },
    },
  });
  assert.throws(() => writeFailure.save({ scale: 1 }), /disk full/);
});

test('构造函数校验 adapter / key / defaults', () => {
  assert.throws(() => new Storage(), TypeError);
  assert.throws(() => new Storage({ adapter: {} }), TypeError);
  assert.throws(() => new Storage({ adapter: createMemoryAdapter(), key: '' }), TypeError);
  assert.throws(() => new Storage({ adapter: createMemoryAdapter(), defaults: [] }), TypeError);
});

test('localStorage 风格适配器按前缀读写并支持完整存取', () => {
  const backing = new Map();
  const fakeLocalStorage = {
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => backing.set(key, String(value)),
    removeItem: (key) => backing.delete(key),
  };

  assert.throws(() => createWebStorageAdapter(null), TypeError);
  assert.throws(() => createWebStorageAdapter({}), TypeError);

  const adapter = createWebStorageAdapter(fakeLocalStorage);
  const storage = new Storage({ adapter });
  assert.deepEqual(storage.load(), DEFAULT_CONFIG);

  storage.save({ scale: 1, muted: true, position: { x: 50, y: 60 } });
  assert.ok(backing.has('baby_plum_pet.config.json'));
  assert.deepEqual(storage.load(), {
    schema_version: 1,
    scale: 1,
    panel_size: 'small',
    muted: true,
    sfx_volume: 3,
    tears_enabled: true,
    coin_drop_enabled: true,
    autoStart: true,
    startupFluteEnabled: true,
    hourlyChimeEnabled: true,
    sedentaryReminderEnabled: true,
    position: { x: 50, y: 60 },
    skin: 'classic',
    lastSeenReleaseNoticeVersion: '',
    disabled_interactive_ids: [],
    economy: DEFAULT_ECONOMY,
    basement: DEFAULT_BASEMENT,
    pocket_codex: DEFAULT_POCKET_CODEX,
  });
});

test('文件适配器：config.json 原子读写、跨实例恢复、损坏回退、删除回退', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-storage-'));
  const baseDir = path.join(tempRoot, 'nested', 'userData');

  try {
    assert.throws(() => createFileAdapter(null, path, baseDir), TypeError);
    assert.throws(() => createFileAdapter(fs, null, baseDir), TypeError);
    assert.throws(() => createFileAdapter(fs, path, ''), TypeError);

    const adapter = createFileAdapter(fs, path, baseDir);
    const first = new Storage({ adapter });

    // 文件不存在 → 默认配置
    assert.deepEqual(first.load(), DEFAULT_CONFIG);
    assert.equal(fs.existsSync(path.join(baseDir, 'config.json')), false);

    // 首次保存自动建目录、原子写入、无 .tmp 残留
    const saved = first.save({ scale: 3, muted: true, position: { x: 300, y: 400 } });
    const configPath = path.join(baseDir, 'config.json');
    assert.equal(fs.existsSync(configPath), true);
    assert.equal(fs.existsSync(`${configPath}.tmp`), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), saved);

    // 新实例（模拟重启）读取到持久化配置
    const second = new Storage({ adapter: createFileAdapter(fs, path, baseDir) });
    assert.deepEqual(second.load(), saved);

    // 更新后仍持久化
    const updated = second.update({ muted: false });
    assert.equal(updated.muted, false);
    assert.equal(new Storage({ adapter }).load().muted, false);

    // 文件损坏 → 回退默认配置
    fs.writeFileSync(configPath, '{not valid json', 'utf8');
    assert.deepEqual(new Storage({ adapter }).load(), DEFAULT_CONFIG);

    // 删除文件 → 回退默认配置
    adapter.remove('config.json');
    adapter.remove('config.json');
    assert.equal(fs.existsSync(configPath), false);
    assert.deepEqual(new Storage({ adapter }).load(), DEFAULT_CONFIG);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('文件适配器写入 / 替换失败时抛出原始错误并清理 .tmp 残留', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-plum-storage-fail-'));
  try {
    const failingFs = {
      ...fs,
      renameSync() {
        const error = new Error('rename failed');
        error.code = 'EPERM';
        throw error;
      },
    };
    const adapter = createFileAdapter(failingFs, path, tempRoot);
    assert.throws(() => adapter.write('config.json', '{"x":1}'), /rename failed/);
    assert.equal(fs.existsSync(path.join(tempRoot, 'config.json.tmp')), false);
    assert.equal(fs.existsSync(path.join(tempRoot, 'config.json')), false);

    // writeFileSync 本身失败时同样不留下临时文件（预先放置的残留会被清理）
    const writeFailFs = {
      ...fs,
      writeFileSync() {
        throw new Error('disk full');
      },
    };
    const adapter2 = createFileAdapter(writeFailFs, path, tempRoot);
    fs.writeFileSync(path.join(tempRoot, 'config.json.tmp'), 'stale', 'utf8');
    assert.throws(() => adapter2.write('config.json', '{"x":1}'), /disk full/);
    assert.equal(fs.existsSync(path.join(tempRoot, 'config.json.tmp')), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
