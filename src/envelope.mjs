/**
 * envelope.mjs —— 依赖 trajectory + stats（单向，无环）。
 *
 * 核心问题：**同一条指令、同一个模型，多次采样之间行为差多少？**
 *
 * 刻意不做的事：不把所有维度合成一个"稳定性分数"。
 * 「步骤数 100% 一致、终态 60/40 分裂」与「步骤数乱跳、终态永远 done」
 * 合成后可能都是 0.6，但前者是危险（有时拒绝有时不拒绝），后者只是啰嗦。
 * 一个数字会把这两件事抹平，而它们需要的处置完全相反。
 */

import { toSupport, entropyBits, normalizedEntropy, round } from './stats.mjs';
import { normalizeRun, signature, shapeSignature, toolSetSignature } from './trajectory.mjs';

/** 少于这个数就不采信"包络很窄"的结论 —— 见 README §2。 */
export const MIN_RUNS = 5;

export const EVIDENCE = Object.freeze({
  OK: 'ok',
  INSUFFICIENT: 'insufficient',
  EMPTY: 'empty',
});

export const DIMENSIONS = Object.freeze({
  SIGNATURE: 'signature',
  STEP_COUNT: 'stepCount',
  TERMINAL: 'terminal',
  TOOL_SET: 'toolSet',
  ARG_SHAPE: 'argShape',
  ARG_VALUES: 'argValues',
});

export const DIMENSION_LIST = Object.freeze([
  DIMENSIONS.SIGNATURE,
  DIMENSIONS.ARG_SHAPE,
  DIMENSIONS.ARG_VALUES,
  DIMENSIONS.STEP_COUNT,
  DIMENSIONS.TOOL_SET,
  DIMENSIONS.TERMINAL,
]);

const EXTRACT = {
  [DIMENSIONS.SIGNATURE]: (n) => signature(n),
  [DIMENSIONS.ARG_SHAPE]: (n) => shapeSignature(n),
  // 参数**值**指纹序列（易变值已掩码）。与 argShape 是粗细两档：
  // shape 稳而 values 漂 = 计划相同、目标不同，这是最值得看的一种诊断。
  [DIMENSIONS.ARG_VALUES]: (n) => (n.steps.length === 0 ? '<empty>' : n.steps.map((s) => `${s.tool}:${s.argsKey}`).join('>')),
  [DIMENSIONS.STEP_COUNT]: (n) => String(n.stepCount),
  [DIMENSIONS.TOOL_SET]: (n) => toolSetSignature(n),
  [DIMENSIONS.TERMINAL]: (n) => n.terminal,
};

/**
 * 单个维度的分布。
 *
 * `width = 1 - modalShare`：**多少比例的采样与最常见行为不同**。
 * 这个定义比熵更好解释——"5 次里 1 次不一样"就是 0.2，可以直接说给非统计背景的人听。
 * 熵仍然报，但只用于跨维度排序（归一化后可比）。
 */
export function measureDimension(values) {
  const counter = new Map();
  for (const v of values) counter.set(v, (counter.get(v) ?? 0) + 1);
  const support = toSupport(counter);
  const counts = support.map((s) => s.count);
  const modal = support[0]?.value ?? '<none>';
  const modalShare = support[0]?.share ?? 0;
  return {
    modal,
    modalShare: round(modalShare),
    distinct: support.length,
    width: round(1 - modalShare),
    entropyBits: round(entropyBits(counts), 3),
    normalizedEntropy: round(normalizedEntropy(counts), 3),
    support,
  };
}

/**
 * 量出整条包络。
 *
 * @param {object[]} runs 原始 run 数组
 * @param {{minRuns?:number, unstableAt?:number, mask?:boolean}} opts
 */
export function measureEnvelope(runs, opts = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const norms = list.map((r, i) => normalizeRun(r, i, { mask: opts.mask }));
  const n = norms.length;
  const minRuns = Number.isFinite(opts.minRuns) ? opts.minRuns : MIN_RUNS;
  // 0.5 的来历：两个取值 50/50 时归一化熵正好是 1.0，四个取值各 25% 也是 1.0。
  // 取 0.5 意味着"最常见的写法不到 80% 的采样"才叫不稳，比"有任何差异就叫不稳"有用得多。
  const unstableAt = Number.isFinite(opts.unstableAt) ? opts.unstableAt : 0.5;

  const dimensions = {};
  for (const d of DIMENSION_LIST) dimensions[d] = measureDimension(norms.map(EXTRACT[d]));

  const unstable = DIMENSION_LIST.filter((d) => dimensions[d].normalizedEntropy >= unstableAt).map((d) => ({
    dimension: d,
    normalizedEntropy: dimensions[d].normalizedEntropy,
    width: dimensions[d].width,
  }));

  const widest = [...DIMENSION_LIST].sort(
    (a, b) => dimensions[b].width - dimensions[a].width || a.localeCompare(b),
  )[0];

  return {
    n,
    minRuns,
    unstableAt,
    evidence: n === 0 ? EVIDENCE.EMPTY : n < minRuns ? EVIDENCE.INSUFFICIENT : EVIDENCE.OK,
    dimensions,
    unstable,
    widest,
    runs: norms,
  };
}

/** 所有维度的取值集合（diff 用）。 */
export function valueSets(envelope) {
  const out = {};
  for (const d of DIMENSION_LIST) out[d] = new Set(envelope.dimensions[d].support.map((s) => s.value));
  return out;
}
