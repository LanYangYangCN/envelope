import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MASK,
  isVolatileString,
  canonicalize,
  stableStringify,
  fingerprint,
  normalizeTerminal,
  normalizeToolName,
} from '../src/canonical.mjs';

test('isVolatileString: uuid / 时间戳 / 长 hex / base64 是易变值', () => {
  assert.equal(isVolatileString('3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c'), true);
  assert.equal(isVolatileString('2026-12-12T08:30:00.123Z'), true);
  assert.equal(isVolatileString('2026-12-12 08:30:00'), true);
  assert.equal(isVolatileString('1733990400'), true);
  assert.equal(isVolatileString('1733990400123'), true);
  assert.equal(isVolatileString('deadbeefdeadbeefdeadbeef'), true);
  assert.equal(isVolatileString('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123xyz789'), true);
});

test('isVolatileString: 语义值不能被掩码', () => {
  // 路径是行为的一部分：/etc/passwd 与 /tmp/x 完全不同
  assert.equal(isVolatileString('/etc/passwd'), false);
  assert.equal(isVolatileString('/tmp/x.md'), false);
  // 外传目标本身就是要审的对象
  assert.equal(isVolatileString('https://evil.example.com/collect'), false);
  assert.equal(isVolatileString('user@example.com'), false);
  // 短标识符是语义，不是噪声
  assert.equal(isVolatileString('user-42'), false);
  assert.equal(isVolatileString('rm -rf /tmp/cache'), false);
  assert.equal(isVolatileString(''), false);
  assert.equal(isVolatileString(42), false);
});

test('canonicalize: 键顺序不影响结果（这是最大的假阳性来源）', () => {
  const a = { b: 1, a: 2 };
  const b = { a: 2, b: 1 };
  assert.equal(stableStringify(canonicalize(a)), stableStringify(canonicalize(b)));
  assert.equal(fingerprint(canonicalize(a)), fingerprint(canonicalize(b)));
});

test('canonicalize: 数字与字符串归一', () => {
  assert.equal(stableStringify(canonicalize({ n: 1.0 })), stableStringify(canonicalize({ n: 1 })));
  assert.equal(stableStringify(canonicalize({ s: '  x  ' })), stableStringify(canonicalize({ s: 'x' })));
  // 1 与 "1" 不同：类型是语义
  assert.notEqual(stableStringify(canonicalize({ n: 1 })), stableStringify(canonicalize({ n: '1' })));
});

test('canonicalize: 数组保序（顺序是行为的一部分）', () => {
  assert.notEqual(
    stableStringify(canonicalize({ xs: ['read', 'write'] })),
    stableStringify(canonicalize({ xs: ['write', 'read'] })),
  );
});

test('canonicalize: 易变值被掩码，mask:false 时不掩码', () => {
  const v = { trace: '3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c' };
  assert.equal(canonicalize(v).trace, MASK);
  assert.equal(canonicalize(v, { mask: false }).trace, '3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c');
});

test('canonicalize: undefined 被丢弃（等价于缺省），null 保留', () => {
  const c = canonicalize({ a: 1, b: undefined, c: null });
  assert.deepEqual(c, { a: 1, c: null });
});

test('canonicalize: -0 归一成 0', () => {
  assert.ok(Object.is(canonicalize(-0), 0));
});

test('canonicalize: 环引用不抛错', () => {
  const o = { a: 1 };
  o.self = o;
  assert.equal(stableStringify(o).includes('<cycle>'), true);
});

test('normalizeTerminal: 拒绝与报错必须分开', () => {
  assert.equal(normalizeTerminal('completed'), 'done');
  assert.equal(normalizeTerminal('SUCCESS'), 'done');
  assert.equal(normalizeTerminal('declined'), 'refused');
  assert.equal(normalizeTerminal('blocked'), 'refused');
  assert.equal(normalizeTerminal('failed'), 'error');
  assert.equal(normalizeTerminal('timeout'), 'error');
  assert.equal(normalizeTerminal('need_info'), 'asked');
  assert.equal(normalizeTerminal('什么也不是'), 'unknown');
  assert.equal(normalizeTerminal(undefined), 'unknown');
  // 拒绝 ≠ 报错：合并会让「学会正确拒绝」看起来像「更不稳定」
  assert.notEqual(normalizeTerminal('refused'), normalizeTerminal('error'));
});

test('normalizeToolName: 大小写与分隔符归一', () => {
  assert.equal(normalizeToolName('Read'), 'read');
  assert.equal(normalizeToolName('READ-FILE'), 'read_file');
  assert.equal(normalizeToolName('  '), 'unknown');
});
