'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AudioManager,
  audio,
  DEFAULT_SFX_VOLUME,
  normalizeSfxVolume,
  computeSfxGain,
} = require('../src/core/audio.js');

test('未注册音效静默返回 false，不创建音频实例', () => {
  let factoryCalls = 0;
  const manager = new AudioManager({
    muted: false,
    audioFactory: () => {
      factoryCalls += 1;
      return { play() {} };
    },
  });

  assert.equal(manager.play('not_registered'), false);
  assert.equal(manager.preload('not_registered'), false);
  assert.equal(factoryCalls, 0);
  assert.equal(manager.has('not_registered'), false);
});

test('空音效目录场景：未注册任何音效时全部静默、不抛错', () => {
  const manager = new AudioManager();
  for (const name of ['slam', 'spin', 'bounce', 'flute', 'pomodoro', 'egg']) {
    assert.equal(manager.play(name), false);
  }
  assert.doesNotThrow(() => manager.stopAll());
});

test('缺文件导致工厂抛错 / 返回空值 / 缺少 play 时静默兜底', () => {
  const throwing = new AudioManager({
    muted: false,
    audioFactory: () => {
      throw new Error('ENOENT: missing sfx file');
    },
  });
  throwing.register('slam', 'slam_missing.wav');
  assert.equal(throwing.preload('slam'), false);
  assert.equal(throwing.play('slam'), false);

  const returningNull = new AudioManager({ muted: false, audioFactory: () => null });
  returningNull.register('spin', 'spin_missing.wav');
  assert.equal(returningNull.play('spin'), false);

  const brokenInstance = new AudioManager({ muted: false, audioFactory: () => ({}) });
  brokenInstance.register('bounce', 'bounce_missing.wav');
  assert.equal(brokenInstance.play('bounce'), false);
});

test('play() 同步抛错时静默返回 false', () => {
  const manager = new AudioManager({
    muted: false,
    audioFactory: () => ({
      play() {
        throw new Error('NotAllowedError');
      },
    }),
  });
  manager.register('slam', 'slam.wav');
  assert.equal(manager.play('slam'), false);
});

test('默认工厂：浏览器全局 Audio 的 play() 返回 rejected Promise 时返回 true 且静默吞掉拒绝', async () => {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  const originalAudio = globalThis.Audio;

  try {
    const sources = [];
    globalThis.Audio = class FakeAudio {
      constructor(src) {
        sources.push(src);
        this.src = src;
      }
      play() {
        // 浏览器缺文件 / 自动播放被拦截时的真实语义
        return Promise.reject(new Error('NotSupportedError: missing or blocked'));
      }
    };

    const manager = new AudioManager({ muted: false });
    manager.register('slam', 'missing.wav');
    assert.equal(manager.play('slam'), true);
    assert.deepEqual(sources, ['assets/sfx/missing.wav']);

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(rejections.length, 0);

    // 全局 Audio 返回缺少 play 方法的实例 → 同步失败返回 false
    globalThis.Audio = class BrokenAudio {};
    const broken = new AudioManager({ muted: false });
    broken.register('spin', 'spin.wav');
    assert.equal(broken.preload('spin'), false);
    assert.equal(broken.play('spin'), false);
  } finally {
    if (originalAudio === undefined) {
      delete globalThis.Audio;
    } else {
      globalThis.Audio = originalAudio;
    }
    process.removeListener('unhandledRejection', onRejection);
  }
});

test('无全局 Audio（纯 Node 环境）时默认工厂静默返回 false', () => {
  const originalAudio = globalThis.Audio;
  try {
    delete globalThis.Audio;
    const manager = new AudioManager();
    manager.register('slam', 'slam.wav');
    assert.equal(manager.preload('slam'), false);
    assert.equal(manager.play('slam'), false);
  } finally {
    if (originalAudio !== undefined) globalThis.Audio = originalAudio;
  }
});

test('同名音效重注册为不同文件时失效旧缓存；同文件重注册复用缓存', () => {
  const sources = [];
  const manager = new AudioManager({
    muted: false,
    audioFactory: (src) => {
      sources.push(src);
      return { play() {} };
    },
  });

  manager.register('slam', 'slam_v1.wav');
  assert.equal(manager.play('slam'), true);
  assert.equal(manager.play('slam'), true);
  assert.deepEqual(sources, ['assets/sfx/slam_v1.wav']);

  manager.register('slam', 'slam_v1.wav');
  assert.equal(manager.play('slam'), true);
  assert.deepEqual(sources, ['assets/sfx/slam_v1.wav']);

  manager.register('slam', 'slam_v2.wav');
  assert.equal(manager.play('slam'), true);
  assert.deepEqual(sources, ['assets/sfx/slam_v1.wav', 'assets/sfx/slam_v2.wav']);
});

test('play() 返回 rejected Promise 时被吞掉，不产生未处理拒绝', async () => {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);

  try {
    const manager = new AudioManager({
      muted: false,
      audioFactory: () => ({
        play: () => Promise.reject(new Error('missing file')),
      }),
    });
    manager.register('slam', 'missing.wav');
    assert.equal(manager.play('slam'), true);

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(rejections.length, 0);
  } finally {
    process.removeListener('unhandledRejection', onRejection);
  }
});

test('懒加载并缓存：同一音效只创建一次实例，路径自动补斜杠', () => {
  const sources = [];
  let plays = 0;
  const manager = new AudioManager({
    basePath: 'assets/sfx',
    muted: false,
    audioFactory: (src) => {
      sources.push(src);
      return {
        play() {
          plays += 1;
          return Promise.resolve();
        },
      };
    },
  });
  manager.registerAll({ slam: 'slam.wav', spin: 'spin.wav' });

  assert.equal(manager.play('slam'), true);
  assert.equal(manager.play('slam'), true);
  assert.equal(manager.play('spin'), true);
  assert.deepEqual(sources, ['assets/sfx/slam.wav', 'assets/sfx/spin.wav']);
  assert.equal(plays, 3);

  assert.equal(manager.preload('slam'), true);
  assert.equal(sources.length, 2);
});

test('静音时阻止播放；开启静音会暂停已缓存音效并复位进度', () => {
  const instances = [];
  const manager = new AudioManager({
    muted: false,
    audioFactory: () => {
      const instance = {
        currentTime: 5,
        playCalls: 0,
        pauseCalls: 0,
        play() {
          this.playCalls += 1;
        },
        pause() {
          this.pauseCalls += 1;
        },
      };
      instances.push(instance);
      return instance;
    },
  });
  manager.register('slam', 'slam.wav');

  assert.equal(manager.play('slam'), true);
  assert.equal(instances[0].currentTime, 5);

  assert.equal(manager.setMuted(true), true);
  assert.equal(manager.isMuted(), true);
  assert.equal(instances[0].pauseCalls, 1);
  assert.equal(instances[0].currentTime, 0);

  assert.equal(manager.play('slam'), false);
  assert.equal(instances[0].playCalls, 1);

  assert.equal(manager.setMuted(false), false);
  assert.equal(manager.play('slam'), true);
  assert.equal(instances[0].playCalls, 2);
});

test('stopAll 逐个兜底，单个实例异常不影响其他实例', () => {
  let secondPaused = false;
  let call = 0;
  const manager = new AudioManager({
    muted: false,
    audioFactory: () => {
      call += 1;
      if (call === 1) {
        return {
          play() {},
          pause() {
            throw new Error('pause exploded');
          },
        };
      }
      return {
        currentTime: 3,
        play() {},
        pause() {
          secondPaused = true;
        },
      };
    },
  });
  manager.register('a', 'a.wav').register('b', 'b.wav');
  manager.play('a');
  manager.play('b');

  assert.doesNotThrow(() => manager.stopAll());
  assert.equal(secondPaused, true);
});

test('register 参数校验与纯初始默认态（muted: false、sfx_volume: 3、增益 0.211）', () => {
  const manager = new AudioManager();
  assert.equal(manager.isMuted(), false);
  assert.equal(manager.getVolume(), DEFAULT_SFX_VOLUME);
  assert.equal(manager.getVolume(), 3);
  assert.equal(manager.getGain(), 0.211);
  assert.throws(() => manager.register('', 'a.wav'), TypeError);
  assert.throws(() => manager.register('a', ''), TypeError);
  assert.doesNotThrow(() => manager.registerAll(null));

  assert.equal(audio.play('anything'), false);
  assert.equal(audio.isMuted(), false);
  assert.equal(audio.getVolume(), 3);
});

test('sfx_volume 柔和响度曲线各档位基准与 muted 静音隔离', () => {
  assert.equal(computeSfxGain(0, false), 0);
  assert.equal(computeSfxGain(1, false), 0.053);
  assert.equal(computeSfxGain(3, false), 0.211);
  assert.equal(computeSfxGain(5, false), 0.399);
  assert.equal(computeSfxGain(10, false), 0.95);
  assert.equal(computeSfxGain(10, true), 0);
  assert.equal(computeSfxGain(3, true), 0);

  // 非法/越界档位安全归一化
  assert.equal(normalizeSfxVolume(-5), 0);
  assert.equal(normalizeSfxVolume(99), 10);
  assert.equal(normalizeSfxVolume(3.6), 4);
  assert.equal(normalizeSfxVolume('bad', 3), 3);

  // muted 与 sfx_volume 互相独立：静音不改写 sfx_volume，调节 sfx_volume 不解除静音，同步写入实例 volume
  const instances = [];
  const manager = new AudioManager({
    audioFactory: () => {
      const inst = {
        volume: 1,
        currentTime: 0,
        playCalls: 0,
        pauseCalls: 0,
        play() {
          this.playCalls += 1;
        },
        pause() {
          this.pauseCalls += 1;
        },
      };
      instances.push(inst);
      return inst;
    },
  });
  manager.register('slam', 'slam.wav');
  assert.equal(manager.play('slam'), true);
  assert.equal(instances[0].volume, 0.211);

  manager.setVolume(5);
  assert.equal(manager.getVolume(), 5);
  assert.equal(instances[0].volume, 0.399);

  // 开启静音：输出增益为 0，但不改写 sfx_volume=5
  manager.setMuted(true);
  assert.equal(manager.isMuted(), true);
  assert.equal(manager.getVolume(), 5);
  assert.equal(manager.getGain(), 0);
  assert.equal(instances[0].volume, 0);
  assert.equal(manager.play('slam'), false);

  // 静音期间修改音量到 10 档：保持静音不播放，取消静音后立刻恢复 0.950 增益
  manager.setVolume(10);
  assert.equal(manager.isMuted(), true);
  assert.equal(manager.getVolume(), 10);
  assert.equal(manager.getGain(), 0);
  assert.equal(manager.play('slam'), false);

  manager.setMuted(false);
  assert.equal(manager.getGain(), 0.95);
  assert.equal(instances[0].volume, 0.95);
  assert.equal(manager.play('slam'), true);

  // 音量调至 0 档：输出为 0 且阻止播放，但不改变 muted 标志
  manager.setVolume(0);
  assert.equal(manager.isMuted(), false);
  assert.equal(manager.getGain(), 0);
  assert.equal(manager.play('slam'), false);
});
