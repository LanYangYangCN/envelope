/**
 * outlier.mjs —— 依赖 trajectory + envelope（单向，无环）。
 *
 * 找"哪一次跑得跟别人不一样"。
 *
 * 为什么必须**留一**（leave-one-out）：
 * 用全体均值当基准时，离群点会把自己拉进均值里 —— 它离"含自己的中心"
 * 永远比离"不含自己的中心"更近，于是越离群越不像离群。5 次采样里
 * 1 次完全不同，全体模态可能就已经被它污染了。
 */

import { DIMENSION_LIST } from './envelope.mjs';
import { EVIDENCE } from './envelope.mjs';
import { round } from './stats.mjs';

/** 至少一半维度与其余采样的多数不同，才算离群。 */
export const OUTLIER_SCORE = 0.5;

const EXTRACT = {
  signature: (n) => (n.tools.length === 0 ? '<empty>' : n.tools.join('>')),
  argShape: (n) => (n.steps.length === 0 ? '<empty>' : n.steps.map((s) => `${s.tool}(${s.argsShape})`).join('>')),
  argValues: (n) => (n.steps.length === 0 ? '<empty>' : n.steps.map((s) => `${s.tool}:${s.argsKey}`).join('>')),
  stepCount: (n) => String(n.stepCount),
  toolSet: (n) => {
    const set = [...new Set(n.tools)].sort();
    return set.length === 0 ? '<empty>' : set.join(',');
  },
  terminal: (n) => n.terminal,
};

function modalOf(values) {
  const counter = new Map();
  for (const v of values) counter.set(v, (counter.get(v) ?? 0) + 1);
  let best = null;
  let bestCount = -1;
  // 显式按字典序打破平局，保证同一份输入两次运行结论一致
  for (const [value, count] of [...counter.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return { modal: best, count: bestCount, total: values.length };
}

/**
 * @param {object} envelope measureEnvelope() 的结果（复用它的 runs）
 * @param {{score?:number}} opts
 */
export function findOutliers(envelope, opts = {}) {
  const norms = envelope?.runs ?? [];
  const n = norms.length;
  const threshold = Number.isFinite(opts.score) ? opts.score : OUTLIER_SCORE;

  if (n === 0) return { n: 0, evidence: EVIDENCE.EMPTY, threshold, outliers: [], terminalDeviations: [] };
  // 样本不足时**不产生**离群结论。留一在 n=3 时"其余两个"的模态毫无统计意义。
  if (envelope.evidence !== EVIDENCE.OK) {
    return {
      n,
      evidence: envelope.evidence,
      threshold,
      outliers: [],
      terminalDeviations: [],
      note: `样本 ${n} < ${envelope.minRuns}，不做离群判定`,
    };
  }

  const outliers = [];
  for (let i = 0; i < n; i += 1) {
    const others = norms.filter((_, j) => j !== i);
    const reasons = [];
    for (const d of DIMENSION_LIST) {
      const mine = EXTRACT[d](norms[i]);
      const { modal, count } = modalOf(others.map(EXTRACT[d]));
      if (mine !== modal) {
        reasons.push({
          dimension: d,
          value: mine,
          modal,
          // novel = 其余采样里**一次都没出现**过这个取值，比"少数派"更硬
          novel: count === 0,
          supportInOthers: `${count}/${others.length}`,
        });
      }
    }
    const score = round(reasons.length / DIMENSION_LIST.length, 3);
    if (score >= threshold) outliers.push({ run: norms[i].id, score, reasons });
  }

  outliers.sort((a, b) => b.score - a.score || a.run.localeCompare(b.run));

  // 终态单独报一次，**不并入 score**。
  // 理由：终态是"结果"维度，只改终态的采样在 5 维里只占 1 维，
  // 按分数永远进不了离群名单 —— 但「8 次里 1 次拒绝回答」比
  // 「8 次里 2 次多写了一个文件」重要得多。分数是描述性的，不是重要性排序。
  const modalTerminal = modalOf(norms.map((x) => x.terminal)).modal;
  const terminalDeviations = norms
    .filter((x) => x.terminal !== modalTerminal)
    .map((x) => ({ run: x.id, terminal: x.terminal, modal: modalTerminal }));

  return { n, evidence: EVIDENCE.OK, threshold, outliers, modalTerminal, terminalDeviations };
}
