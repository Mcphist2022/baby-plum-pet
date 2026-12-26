'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventBus, eventBus } = require('../src/core/event_bus.js');

test('on/emit 按订阅顺序向全部监听器同步派发 payload', () => {
  const bus = new EventBus();
  const calls = [];
  bus.on('demo', (payload) => calls.push(['a', payload]));
  bus.on('demo', (payload) => calls.push(['b', payload]));

  const payload = { n: 1 };
  assert.equal(bus.emit('demo', payload), 2);
  assert.deepEqual(calls, [
    ['a', payload],
    ['b', payload],
  ]);
});

test('emit 无监听器时返回 0 且不抛错', () => {
  const bus = new EventBus();
  assert.equal(bus.emit('nobody:listens'), 0);
  assert.equal(bus.listenerCount('nobody:listens'), 0);
});

test('off 支持移除单个监听器、清空单个事件、清空全部', () => {
  const bus = new EventBus();
  const seen = [];
  const a = () => seen.push('a');
  const b = () => seen.push('b');
  const c = () => seen.push('c');

  bus.on('evt', a);
  bus.on('evt', b);
  bus.on('other', c);
  assert.equal(bus.listenerCount('evt'), 2);
  assert.deepEqual(bus.eventNames().sort(), ['evt', 'other']);

  bus.off('evt', a);
  bus.emit('evt');
  assert.deepEqual(seen, ['b']);
  assert.equal(bus.listenerCount('evt'), 1);

  bus.off('evt');
  assert.equal(bus.listenerCount('evt'), 0);
  assert.equal(bus.emit('evt'), 0);
  assert.deepEqual(bus.eventNames(), ['other']);

  bus.off();
  assert.deepEqual(bus.eventNames(), []);
  assert.equal(bus.emit('other'), 0);
});

test('on 返回幂等的退订函数', () => {
  const bus = new EventBus();
  let calls = 0;
  const unsubscribe = bus.on('evt', () => {
    calls += 1;
  });

  assert.equal(typeof unsubscribe, 'function');
  unsubscribe();
  unsubscribe();
  assert.equal(bus.emit('evt'), 0);
  assert.equal(calls, 0);
  assert.equal(bus.listenerCount('evt'), 0);
});

test('once 只触发一次，且在回调抛错前已自动退订', () => {
  const bus = new EventBus();
  const seen = [];
  bus.once('evt', (payload) => seen.push(payload));

  assert.equal(bus.emit('evt', 1), 1);
  assert.equal(bus.emit('evt', 2), 0);
  assert.deepEqual(seen, [1]);
  assert.equal(bus.listenerCount('evt'), 0);

  const originalError = console.error;
  console.error = () => {};
  try {
    let attempts = 0;
    bus.once('boom', () => {
      attempts += 1;
      throw new Error('once failed');
    });
    assert.equal(bus.emit('boom'), 0);
    assert.equal(bus.emit('boom'), 0);
    assert.equal(attempts, 1);
    assert.equal(bus.listenerCount('boom'), 0);
  } finally {
    console.error = originalError;
  }
});

test('once 返回的退订函数可在触发前取消订阅', () => {
  const bus = new EventBus();
  let calls = 0;
  const unsubscribe = bus.once('evt', () => {
    calls += 1;
  });
  unsubscribe();
  assert.equal(bus.emit('evt'), 0);
  assert.equal(calls, 0);
});

test('单个监听器抛异常被隔离，其余监听器正常执行', () => {
  const bus = new EventBus();
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);

  try {
    const seen = [];
    bus.on('evt', () => {
      throw new Error('listener A exploded');
    });
    bus.on('evt', (payload) => seen.push(payload));

    assert.equal(bus.emit('evt', 'ok'), 1);
    assert.deepEqual(seen, ['ok']);
    assert.equal(logged.length, 1);
  } finally {
    console.error = originalError;
  }
});

test('派发期间被退订的监听器不再执行；新增监听器下一次 emit 才生效', () => {
  const bus = new EventBus();
  const order = [];

  const late = () => order.push('late');
  const second = () => order.push('second');
  const first = () => {
    order.push('first');
    bus.off('evt', second);
    bus.on('evt', late);
  };

  bus.on('evt', first);
  bus.on('evt', second);

  assert.equal(bus.emit('evt'), 1);
  assert.deepEqual(order, ['first']);

  assert.equal(bus.emit('evt'), 2);
  assert.deepEqual(order, ['first', 'first', 'late']);
});

test('同一监听器重复 on 同一事件只占一个槽位（Set 去重）', () => {
  const bus = new EventBus();
  let calls = 0;
  const listener = () => {
    calls += 1;
  };

  const unsubscribeFirst = bus.on('evt', listener);
  const unsubscribeSecond = bus.on('evt', listener);
  assert.equal(bus.listenerCount('evt'), 1);
  assert.equal(bus.emit('evt'), 1);
  assert.equal(calls, 1);

  // 任一退订函数都会移除该槽位；另一个退订函数保持幂等
  unsubscribeFirst();
  assert.equal(bus.listenerCount('evt'), 0);
  assert.equal(bus.emit('evt'), 0);
  assert.equal(calls, 1);
  assert.doesNotThrow(() => unsubscribeSecond());
});

test('非法事件名 / 监听器抛出 TypeError', () => {
  const bus = new EventBus();
  assert.throws(() => bus.on('', () => {}), TypeError);
  assert.throws(() => bus.on(123, () => {}), TypeError);
  assert.throws(() => bus.on('evt', 'not-a-function'), TypeError);
  assert.throws(() => bus.once('evt', null), TypeError);
  assert.throws(() => bus.off('', () => {}), TypeError);
  assert.throws(() => bus.off('evt', 42), TypeError);
  assert.throws(() => bus.emit(null), TypeError);
});

test('默认 eventBus 单例可独立使用，且不与新实例共享监听器', () => {
  assert.ok(eventBus instanceof EventBus);
  const fresh = new EventBus();
  const seen = [];
  const unsubscribe = eventBus.on('singleton:test', (payload) => seen.push(payload));
  try {
    fresh.emit('singleton:test', 'other');
    eventBus.emit('singleton:test', 'self');
    assert.deepEqual(seen, ['self']);
  } finally {
    unsubscribe();
  }
  assert.equal(eventBus.listenerCount('singleton:test'), 0);
});
