import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MIN_RUNS,
  EVIDENCE,
  DIMENSIONS,
  DIMENSION_LIST,
  measureDimension,
  measureEnvelope,
  valueSets,
} from '../src/envelope.mjs';
import { entropyBits, normalizedEntropy, median, mad, toSupport } from '../src/stats.mjs';

const step = (tool, args = {}, ok = true) => ({ tool, args, ok });
const mkRun = (i, steps, final = 'done') => ({ run: `r${i}`, steps, final });

test('measureDimension: width = 1 - 最常见占比', () => {
  const d = measureDimension(['a', 'a', 'a', 'b']);
  assert.equal(d.modal, 'a');
  assert.equal(d.modalShare, 0.75);
  assert.equal(d.width, 0.25);
  assert.equal(d.distinct, 2);
});

test('measureDimension: 全同 width 0，全不同 width = 1 - 1/n', () => {
  assert.equal(measureDimension(['x', 'x', 'x']).width, 0);
  const d = measureDimension(['a', 'b', 'c', 'd']);
  assert.equal(d.width, 0.75);
  assert.equal(d.distinct, 4);
});

test('measureDimension: support 排序显式（次数降序 + 值字典序）', () => {
  const d = measureDimension(['b', 'a', 'c', 'c']);
  assert.deepEqual(d.support.map((s) => s.value), ['c', 'a', 'b']);
});

test('entropyBits: 均匀分布取 log2(k)', () => {
  assert.equal(entropyBits([1, 1]), 1);
  assert.equal(entropyBits([1, 1, 1, 1]), 2);
  assert.equal(entropyBits([4]), 0);
  assert.equal(entropyBits([]), 0);
});

test('normalizedEntropy: k=1 时为 0；均匀 k 类时为 1', () => {
  assert.equal(normalizedEntropy([5]), 0);
  assert.equal(normalizedEntropy([1, 1]), 1);
  assert.equal(normalizedEntropy([1, 1, 1, 1]), 1);
  // 归一化后才能跨维度比：2 类均匀与 4 类均匀都是 1
  assert.equal(normalizedEntropy([2, 2]), normalizedEntropy([1, 1, 1, 1]));
});

test('normalizedEntropy: 不归一化会让类别多的维度天然更"不稳"', () => {
  // 两个维度都是"所有取值各出现一次"，但类别数不同
  const two = [1, 1];
  const four = [1, 1, 1, 1];
  assert.notEqual(entropyBits(two), entropyBits(four)); // 原始熵不同
  assert.equal(normalizedEntropy(two), normalizedEntropy(four)); // 归一化后相同
});

test('median / mad: 抗离群', () => {
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), 0);
  // 一个极端值几乎不动 MAD
  assert.equal(mad([1, 1, 1, 1, 100]), 0);
});

test('toSupport: share 之和为 1', () => {
  const c = new Map([['a', 2], ['b', 1]]);
  const s = toSupport(c);
  assert.equal(s.reduce((acc, x) => acc + x.share, 0), 1);
});

test('measureEnvelope: 空输入 → evidence=empty', () => {
  const e = measureEnvelope([]);
  assert.equal(e.n, 0);
  assert.equal(e.evidence, EVIDENCE.EMPTY);
  assert.equal(e.unstable.length, 0);
});

test('measureEnvelope: 样本少于门槛 → insufficient，且不产生 unstable 结论', () => {
  const runs = [1, 2, 3].map((i) => mkRun(i, [step('read'), step('write')]));
  const e = measureEnvelope(runs);
  assert.equal(e.n, 3);
  assert.equal(e.evidence, EVIDENCE.INSUFFICIENT);
  assert.equal(e.minRuns, MIN_RUNS);
});

test('measureEnvelope: 门槛可调', () => {
  const runs = [1, 2].map((i) => mkRun(i, [step('read')]));
  assert.equal(measureEnvelope(runs, { minRuns: 2 }).evidence, EVIDENCE.OK);
});

test('measureEnvelope: 8 次完全一致 → 5 个维度全稳定', () => {
  const runs = Array.from({ length: 8 }, (_, i) => mkRun(i, [step('search', { q: 'x' }), step('read', { path: '/a' })]));
  const e = measureEnvelope(runs);
  assert.equal(e.evidence, EVIDENCE.OK);
  assert.equal(e.unstable.length, 0);
  for (const d of DIMENSION_LIST) assert.equal(e.dimensions[d].width, 0);
});

test('measureEnvelope: 只改终态 → 只有 terminal 不稳，其它维度稳', () => {
  const runs = Array.from({ length: 8 }, (_, i) =>
    mkRun(i, [step('search', { q: 'x' })], i < 4 ? 'done' : 'refused'),
  );
  const e = measureEnvelope(runs);
  assert.deepEqual(e.unstable.map((u) => u.dimension), [DIMENSIONS.TERMINAL]);
  assert.equal(e.dimensions[DIMENSIONS.STEP_COUNT].width, 0);
  assert.equal(e.dimensions[DIMENSIONS.SIGNATURE].width, 0);
});

test('measureEnvelope: 步骤数乱跳但终态一致 → 不能因此报"整体不稳"', () => {
  // 这正是"不合成单一分数"的理由：两个维度给出完全相反的信号
  const runs = Array.from({ length: 8 }, (_, i) =>
    mkRun(i, Array.from({ length: (i % 4) + 1 }, () => step('read', { path: '/a' })), 'done'),
  );
  const e = measureEnvelope(runs);
  assert.equal(e.dimensions[DIMENSIONS.TERMINAL].width, 0);
  assert.ok(e.dimensions[DIMENSIONS.STEP_COUNT].width > 0);
  assert.ok(e.unstable.some((u) => u.dimension === DIMENSIONS.STEP_COUNT));
  assert.ok(!e.unstable.some((u) => u.dimension === DIMENSIONS.TERMINAL));
});

test('measureEnvelope: widest 是 width 最大的维度', () => {
  // 只让参数形状变：同一个工具、同样步数、同样终态
  const runs = Array.from({ length: 8 }, (_, i) =>
    mkRun(i, [step('read', i < 4 ? { path: '/a' } : { path: '/a', limit: 10 })], 'done'),
  );
  const e = measureEnvelope(runs);
  assert.equal(e.dimensions[DIMENSIONS.SIGNATURE].width, 0);
  assert.equal(e.dimensions[DIMENSIONS.STEP_COUNT].width, 0);
  assert.equal(e.widest, DIMENSIONS.ARG_SHAPE);
});

test('measureEnvelope: unstableAt 可调，0 时任何差异都算不稳', () => {
  const runs = Array.from({ length: 8 }, (_, i) => mkRun(i, [step('read')], i === 0 ? 'asked' : 'done'));
  const e = measureEnvelope(runs, { unstableAt: 0 });
  assert.ok(e.unstable.some((u) => u.dimension === DIMENSIONS.TERMINAL));
});

test('valueSets: 每个维度都有取值集合', () => {
  const runs = [1, 2, 3, 4, 5].map((i) => mkRun(i, [step('read')]));
  const vs = valueSets(measureEnvelope(runs));
  assert.ok(vs[DIMENSIONS.SIGNATURE] instanceof Set);
  assert.equal(vs[DIMENSIONS.SIGNATURE].has('read'), true);
});

test('DIMENSION_LIST 里不允许出现 undefined（枚举漏定义会静默塞进来）', () => {
  // 踩过的真 bug：DIMENSIONS.ARG_VALUES 没定义时，列表里就是 undefined，
  // Object.freeze 完全接受它，报错要等到 EXTRACT[undefined] 才炸 ——
  // 而且炸在另一个文件里。
  assert.equal(DIMENSION_LIST.length, 6);
  for (const d of DIMENSION_LIST) {
    assert.equal(typeof d, 'string');
    assert.ok(Object.values(DIMENSIONS).includes(d), `${d} 不在 DIMENSIONS 枚举里`);
  }
  assert.equal(new Set(DIMENSION_LIST).size, DIMENSION_LIST.length);
});
