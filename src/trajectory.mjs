/**
 * trajectory.mjs —— 依赖 canonical.mjs（单向，无环）。
 *
 * 把一条原始 run 压成可比较的**行为特征**。这里做的每个决定都会直接
 * 变成报告里的一行结论，所以每个决定都要能解释。
 */

import { canonicalize, fingerprint, normalizeTerminal, normalizeToolName } from './canonical.mjs';

export const STEP_OK = Object.freeze({ OK: 'ok', FAILED: 'failed', UNKNOWN: 'unknown' });

function shapeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** 参数形状：只留「有哪些键、各是什么类型」，不留具体值。 */
export function argShape(args) {
  const c = canonicalize(args ?? {});
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return shapeOf(c);
  const parts = Object.keys(c)
    .sort()
    .map((k) => `${k}:${shapeOf(c[k])}`);
  return parts.length === 0 ? '{}' : parts.join(',');
}

/**
 * 单步的参数指纹：规范化后取哈希。
 * 掩码已生效（见 canonical.isVolatileString），所以"只差一个 request id"
 * 的两步会得到同一指纹 —— 这是有意的。
 */
export function argsKey(args, opts = {}) {
  return fingerprint(canonicalize(args ?? {}, { mask: opts.mask !== false }));
}

/**
 * 归一化一条 run。
 *
 * `ok` 三态而不是布尔：缺字段时不能当失败（那会把"没记录"算成"报错"，
 * 与「记录缺失 ≠ 事件没发生」同一条纪律）。
 */
export function normalizeRun(run, index = 0, opts = {}) {
  const rawSteps = Array.isArray(run?.steps) ? run.steps : [];
  const steps = rawSteps.map((s, i) => {
    const okRaw = s?.ok;
    const ok = okRaw === true ? STEP_OK.OK : okRaw === false ? STEP_OK.FAILED : STEP_OK.UNKNOWN;
    return {
      index: i,
      tool: normalizeToolName(s?.tool ?? s?.name ?? 'unknown'),
      argsKey: argsKey(s?.args ?? s?.arguments ?? {}, opts),
      argsShape: argShape(s?.args ?? s?.arguments ?? {}),
      ok,
    };
  });
  return {
    id: String(run?.run ?? run?.id ?? `run-${index + 1}`),
    steps,
    stepCount: steps.length,
    tools: steps.map((s) => s.tool),
    terminal: normalizeTerminal(run?.final ?? run?.terminal ?? run?.status),
    failedSteps: steps.filter((s) => s.ok === STEP_OK.FAILED).length,
    unknownSteps: steps.filter((s) => s.ok === STEP_OK.UNKNOWN).length,
  };
}

/** 工具序列签名：`search>read>write`。空轨迹用 `<empty>` 而不是空字符串。 */
export function signature(norm) {
  return norm.tools.length === 0 ? '<empty>' : norm.tools.join('>');
}

/** 工具 + 参数形状签名：`search(q:string)>read(path:string)`。 */
export function shapeSignature(norm) {
  if (norm.steps.length === 0) return '<empty>';
  return norm.steps.map((s) => `${s.tool}(${s.argsShape})`).join('>');
}

/** 工具集合签名（忽略顺序与重复）：`read,search`。 */
export function toolSetSignature(norm) {
  const set = [...new Set(norm.tools)].sort();
  return set.length === 0 ? '<empty>' : set.join(',');
}

/**
 * 序列编辑距离（Levenshtein，作用在数组上）。
 *
 * 为什么不用集合比较：`[read, write]` 与 `[write, read]` 的集合相同，
 * 但"先读后写"和"先写后读"是完全不同的行为（甚至是事故）。
 * 顺序本身是行为的一部分。
 */
export function editDistance(a, b) {
  const x = Array.isArray(a) ? a : [];
  const y = Array.isArray(b) ? b : [];
  if (x.length === 0) return y.length;
  if (y.length === 0) return x.length;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const sub = prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1);
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, sub);
    }
    prev = cur;
  }
  return prev[y.length];
}

/** 归一化编辑距离：除以较长序列长度，落到 [0,1]。 */
export function normalizedDistance(a, b) {
  const len = Math.max(a.length, b.length);
  if (len === 0) return 0;
  return editDistance(a, b) / len;
}
