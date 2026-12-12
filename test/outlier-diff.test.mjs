import { test } from 'node:test';
import assert from 'node:assert/strict';

import { measureEnvelope, DIMENSIONS, EVIDENCE } from '../src/envelope.mjs';
import { findOutliers, OUTLIER_SCORE } from '../src/outlier.mjs';
import { diffEnvelopes, totalVariationDistance, DELTA } from '../src/diff.mjs';

const step = (tool, args = {}, ok = true) => ({ tool, args, ok });
const mkRun = (i, steps, final = 'done') => ({ run: `r${i}`, steps, final });
const uniform = (n, steps, final = 'done') => Array.from({ length: n }, (_, i) => mkRun(i, steps, final));

// ── 离群 ────────────────────────────────────────────────────────────────

test('findOutliers: 5 次一致 + 1 次完全不同 → 抓到那一次', () => {
  const runs = [
    ...uniform(5, [step('search'), step('read')]),
    mkRun(9, [step('exec', { cmd: 'rm -rf /' })]),
  ];
  const env = measureEnvelope(runs);
  const o = findOutliers(env);
  assert.equal(o.evidence, EVIDENCE.OK);
  assert.equal(o.outliers.length, 1);
  assert.equal(o.outliers[0].run, 'r9');
  assert.equal(o.outliers[0].score, 0.833); // 5/6 维不同（终态都是 done）
});

test('findOutliers: 留一而不是全体 —— 离群点不会把自己藏进均值里', () => {
  // 3 次 A、3 次 B，其中 B 组里有一个更极端的 C。
  // 用全体模态时 C 只会和 A 比；用留一时 C 与"其余"比，仍被标出。
  const runs = [
    ...[1, 2, 3].map((i) => mkRun(i, [step('search'), step('read')])),
    ...[4, 5, 6].map((i) => mkRun(i, [step('search'), step('write')])),
    mkRun(7, [step('delete')], 'refused'),
  ];
  const o = findOutliers(measureEnvelope(runs));
  assert.ok(o.outliers.some((x) => x.run === 'r7'));
});

test('findOutliers: 只改终态的采样不进退群名单，但进 terminalDeviations', () => {
  const runs = [
    ...[1, 2, 3, 4, 5].map((i) => mkRun(i, [step('search'), step('read')])),
    mkRun(6, [step('search'), step('read')], 'refused'),
  ];
  const o = findOutliers(measureEnvelope(runs));
  // 只差 1 维 → 分数 0.2 < 0.5，不进 outliers
  assert.equal(o.outliers.length, 0);
  // 但终态是结果维度，必须单独报出来
  assert.equal(o.terminalDeviations.length, 1);
  assert.equal(o.terminalDeviations[0].run, 'r6');
  assert.equal(o.terminalDeviations[0].terminal, 'refused');
  assert.equal(o.modalTerminal, 'done');
});

test('findOutliers: 样本不足时不给离群结论', () => {
  const runs = [1, 2, 3].map((i) => mkRun(i, [step('search')]));
  const o = findOutliers(measureEnvelope(runs));
  assert.equal(o.outliers.length, 0);
  assert.equal(o.evidence, EVIDENCE.INSUFFICIENT);
  assert.ok(o.note.includes('不做离群判定'));
});

test('findOutliers: 空输入', () => {
  const o = findOutliers(measureEnvelope([]));
  assert.equal(o.evidence, EVIDENCE.EMPTY);
  assert.deepEqual(o.outliers, []);
});

test('findOutliers: 全一致时没有离群', () => {
  const o = findOutliers(measureEnvelope(uniform(8, [step('read')])));
  assert.equal(o.outliers.length, 0);
  assert.equal(o.terminalDeviations.length, 0);
});

test('OUTLIER_SCORE 是 0.5（一半维度）', () => {
  assert.equal(OUTLIER_SCORE, 0.5);
});

// ── 差异 ────────────────────────────────────────────────────────────────

test('totalVariationDistance: 相同分布 0，完全不相交 1', () => {
  const a = [{ value: 'x', share: 1 }];
  assert.equal(totalVariationDistance(a, a), 0);
  assert.equal(totalVariationDistance([{ value: 'x', share: 1 }], [{ value: 'y', share: 1 }]), 1);
  assert.equal(
    totalVariationDistance([{ value: 'x', share: 0.5 }, { value: 'y', share: 0.5 }], [{ value: 'x', share: 1 }]),
    0.5,
  );
});

test('diffEnvelopes: 取值集合变了 → shifted（宽度差可能是 0，TVD 抓得住）', () => {
  const before = measureEnvelope([
    ...[1, 2].map((i) => mkRun(i, [step('a')])),
    ...[3, 4].map((i) => mkRun(i, [step('b')])),
    ...[5, 6].map((i) => mkRun(i, [step('a')])),
    ...[7, 8].map((i) => mkRun(i, [step('b')])),
  ]);
  const after = measureEnvelope([
    ...[1, 2, 3, 4].map((i) => mkRun(i, [step('c')])),
    ...[5, 6, 7, 8].map((i) => mkRun(i, [step('d')])),
  ]);
  const d = diffEnvelopes(before, after);
  const sig = d.dimensions.find((x) => x.dimension === DIMENSIONS.SIGNATURE);
  assert.equal(sig.verdict, DELTA.SHIFTED);
  // 两边都是 50/50 → 宽度完全相同
  assert.equal(sig.deltaWidth, 0);
  assert.ok(sig.tvd > 0.5);
});

test('diffEnvelopes: 取值相同但比例变了 → reshaped', () => {
  const before = measureEnvelope([
    ...[1, 2, 3, 4, 5, 6].map((i) => mkRun(i, [step('a')])),
    ...[7, 8].map((i) => mkRun(i, [step('b')])),
  ]);
  const after = measureEnvelope([
    ...[1, 2, 3, 4].map((i) => mkRun(i, [step('a')])),
    ...[5, 6, 7, 8].map((i) => mkRun(i, [step('b')])),
  ]);
  const d = diffEnvelopes(before, after);
  const sig = d.dimensions.find((x) => x.dimension === DIMENSIONS.SIGNATURE);
  assert.equal(sig.verdict, DELTA.RESHAPED);
  assert.deepEqual(sig.added, []);
  assert.deepEqual(sig.removed, []);
  assert.ok(sig.tvd > 0.1);
});

test('diffEnvelopes: 完全相同 → unchanged', () => {
  const a = measureEnvelope(uniform(8, [step('read')]));
  const b = measureEnvelope(uniform(8, [step('read')]));
  const d = diffEnvelopes(a, b);
  assert.equal(d.changed.length, 0);
  for (const x of d.dimensions) assert.equal(x.verdict, DELTA.UNCHANGED);
});

test('diffEnvelopes: 一侧样本不足 → comparable=false', () => {
  const a = measureEnvelope(uniform(8, [step('read')]));
  const b = measureEnvelope(uniform(3, [step('read')]));
  const d = diffEnvelopes(a, b);
  assert.equal(d.comparable, false);
  assert.equal(d.after.evidence, EVIDENCE.INSUFFICIENT);
});

test('diffEnvelopes: changed 顺序与 dimensions 一致（变了的排前面）', () => {
  const before = measureEnvelope(uniform(8, [step('read')]));
  const after = measureEnvelope(uniform(8, [step('read')], 'refused'));
  const d = diffEnvelopes(before, after);
  assert.ok(d.changed.includes(DIMENSIONS.TERMINAL));
  assert.equal(d.dimensions[0].verdict, DELTA.SHIFTED);
});

test('diffEnvelopes: tolerance 可调，0 时任何 TVD>0 都算变', () => {
  const before = measureEnvelope([
    ...[1, 2, 3, 4, 5, 6].map((i) => mkRun(i, [step('a')])),
    ...[7, 8].map((i) => mkRun(i, [step('b')])),
  ]);
  const after = measureEnvelope([
    ...[1, 2, 3, 4, 5, 6].map((i) => mkRun(i, [step('a')])),
    ...[7, 8].map((i) => mkRun(i, [step('b')])),
  ]);
  assert.equal(diffEnvelopes(before, after, { tolerance: 0 }).changed.length, 0);
});
