/**
 * diff.mjs —— 依赖 envelope + stats（单向，无环）。
 *
 * 比较「改 prompt 之前」与「之后」两批采样的包络。
 *
 * **本项目不判谁更好。** 包络变窄既可能是"更可控"（好事），也可能是
 * "多样性丢失 / 被过度约束"（坏事）——同一份数据，两种解读都成立，
 * 取决于你要的是什么。工具只报事实：哪个维度变了、怎么变的、变了多少。
 * 判优劣需要业务意图，那是调用方的事。
 */

import { DIMENSION_LIST } from './envelope.mjs';
import { EVIDENCE } from './envelope.mjs';
import { round } from './stats.mjs';

export const DELTA = Object.freeze({
  SHIFTED: 'shifted',
  RESHAPED: 'reshaped',
  UNCHANGED: 'unchanged',
});

/**
 * 总变差距离（TVD）：0.5 × Σ|p₁(v) − p₂(v)|，落在 [0,1]。
 *
 * 为什么不用「宽度之差」当主指标：50/50 分裂 vs 60/40 分裂的宽度差是 0.1，
 * 但 50/50（A,B）vs 50/50（C,D）的宽度差是 **0**，而那是完全换了一套行为。
 * TVD 能同时抓到"比例变了"和"取值变了"。
 */
export function totalVariationDistance(supportA, supportB) {
  const pa = new Map((supportA ?? []).map((s) => [s.value, s.share]));
  const pb = new Map((supportB ?? []).map((s) => [s.value, s.share]));
  const keys = new Set([...pa.keys(), ...pb.keys()]);
  let acc = 0;
  for (const k of keys) acc += Math.abs((pa.get(k) ?? 0) - (pb.get(k) ?? 0));
  return round(acc / 2, 4);
}

/**
 * @param {object} before measureEnvelope() 结果
 * @param {object} after  同上
 * @param {{tolerance?:number}} opts
 */
export function diffEnvelopes(before, after, opts = {}) {
  const tol = Number.isFinite(opts.tolerance) ? opts.tolerance : 0.1;
  const comparable = before?.evidence === EVIDENCE.OK && after?.evidence === EVIDENCE.OK;

  const dimensions = DIMENSION_LIST.map((d) => {
    const b = before.dimensions[d];
    const a = after.dimensions[d];
    const valuesBefore = new Set(b.support.map((s) => s.value));
    const valuesAfter = new Set(a.support.map((s) => s.value));
    const added = [...valuesAfter].filter((v) => !valuesBefore.has(v)).sort();
    const removed = [...valuesBefore].filter((v) => !valuesAfter.has(v)).sort();
    const tvd = totalVariationDistance(b.support, a.support);

    let verdict;
    if (added.length > 0 || removed.length > 0) verdict = DELTA.SHIFTED;
    else if (tvd > tol) verdict = DELTA.RESHAPED;
    else verdict = DELTA.UNCHANGED;

    return {
      dimension: d,
      verdict,
      tvd,
      deltaWidth: round(a.width - b.width, 4),
      before: { modal: b.modal, modalShare: b.modalShare, width: b.width, distinct: b.distinct },
      after: { modal: a.modal, modalShare: a.modalShare, width: a.width, distinct: a.distinct },
      added,
      removed,
    };
  });

  // 顺序显式定义：变了的排前面，同状态按维度固定顺序
  const order = { [DELTA.SHIFTED]: 0, [DELTA.RESHAPED]: 1, [DELTA.UNCHANGED]: 2 };
  const sorted = [...dimensions].sort(
    (x, y) => order[x.verdict] - order[y.verdict] || x.dimension.localeCompare(y.dimension),
  );

  return {
    comparable,
    tolerance: tol,
    before: { n: before.n, evidence: before.evidence },
    after: { n: after.n, evidence: after.evidence },
    dimensions: sorted,
    changed: sorted.filter((d) => d.verdict !== DELTA.UNCHANGED).map((d) => d.dimension),
  };
}
