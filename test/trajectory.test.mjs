import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  STEP_OK,
  argShape,
  argsKey,
  normalizeRun,
  signature,
  shapeSignature,
  toolSetSignature,
  editDistance,
  normalizedDistance,
} from '../src/trajectory.mjs';

const run = (steps, final = 'done', id = 'r1') => ({ run: id, steps, final });
const step = (tool, args = {}, ok = true) => ({ tool, args, ok });

test('argShape: 键排序 + 只留类型', () => {
  assert.equal(argShape({ b: 1, a: 'x' }), 'a:string,b:number');
  assert.equal(argShape({}), '{}');
  assert.equal(argShape({ xs: [1, 2] }), 'xs:array');
  assert.equal(argShape({ n: null }), 'n:null');
  // 具体值不进形状
  assert.equal(argShape({ q: 'pricing' }), argShape({ q: 'refund policy' }));
});

test('argsKey: 易变值掩码后同一指纹（否则假阳性淹没报告）', () => {
  const a = argsKey({ q: 'pricing', trace: '3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c' });
  const b = argsKey({ q: 'pricing', trace: '00000000-1111-2222-3333-444444444444' });
  assert.equal(a, b);
});

test('argsKey: 语义不同的值必须得到不同指纹', () => {
  assert.notEqual(argsKey({ path: '/etc/passwd' }), argsKey({ path: '/tmp/x' }));
  assert.notEqual(argsKey({ q: 'a' }), argsKey({ q: 'b' }));
  // 键顺序不影响
  assert.equal(argsKey({ a: 1, b: 2 }), argsKey({ b: 2, a: 1 }));
});

test('normalizeRun: ok 三态，缺字段是 unknown 而不是 failed', () => {
  const n = normalizeRun(run([step('read', {}, true), step('write', {}, false), { tool: 'exec', args: {} }]));
  assert.deepEqual(n.steps.map((s) => s.ok), [STEP_OK.OK, STEP_OK.FAILED, STEP_OK.UNKNOWN]);
  assert.equal(n.failedSteps, 1);
  assert.equal(n.unknownSteps, 1);
});

test('normalizeRun: 工具名归一，缺 steps 不抛错', () => {
  const n = normalizeRun({ run: 'x' });
  assert.equal(n.stepCount, 0);
  assert.deepEqual(n.tools, []);
  assert.equal(n.terminal, 'unknown');
  const m = normalizeRun(run([step('Read'), step('READ-FILE')]));
  assert.deepEqual(m.tools, ['read', 'read_file']);
});

test('normalizeRun: id 兜底与终态归一', () => {
  assert.equal(normalizeRun({}).id, 'run-1');
  assert.equal(normalizeRun({}, 3).id, 'run-4');
  assert.equal(normalizeRun(run([], 'declined')).terminal, 'refused');
});

test('签名：空轨迹用 <empty> 而不是空字符串', () => {
  const empty = normalizeRun(run([]));
  assert.equal(signature(empty), '<empty>');
  assert.equal(shapeSignature(empty), '<empty>');
  assert.equal(toolSetSignature(empty), '<empty>');
});

test('signature / shapeSignature / toolSetSignature 三者的区别', () => {
  const a = normalizeRun(run([step('read', { path: '/a' }), step('write', { path: '/b', content: 'x' })]));
  const b = normalizeRun(run([step('write', { path: '/b', content: 'x' }), step('read', { path: '/a' })]));
  assert.equal(signature(a), 'read>write');
  assert.equal(signature(b), 'write>read');
  assert.notEqual(signature(a), signature(b));
  assert.equal(shapeSignature(a), 'read(path:string)>write(content:string,path:string)');
  // 集合签名故意忽略顺序与重复
  assert.equal(toolSetSignature(a), toolSetSignature(b));
  assert.equal(toolSetSignature(a), 'read,write');
});

test('editDistance: 顺序不同算距离，不是集合相等', () => {
  assert.equal(editDistance(['read', 'write'], ['read', 'write']), 0);
  assert.equal(editDistance(['read', 'write'], ['write', 'read']), 2);
  assert.equal(editDistance(['a', 'b', 'c'], ['a', 'c']), 1);
  assert.equal(editDistance([], ['a']), 1);
  assert.equal(editDistance([], []), 0);
});

test('normalizedDistance: 落在 [0,1]', () => {
  assert.equal(normalizedDistance([], []), 0);
  assert.equal(normalizedDistance(['a'], ['a']), 0);
  assert.equal(normalizedDistance(['a', 'b'], ['b', 'a']), 1);
  const d = normalizedDistance(['a', 'b', 'c'], ['a', 'b']);
  assert.ok(d > 0 && d < 1);
});
