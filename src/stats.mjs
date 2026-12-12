/**
 * stats.mjs —— 纯叶子模块：零内部 import。
 *
 * 只放"不依赖任何业务概念"的描述统计量。所有函数对空数组/单元素都返回确定值，
 * 不抛异常 —— 调用方（envelope.mjs）用 n 门槛决定这些数字能不能被采信，
 * 而不是靠函数抛错来传递"样本不够"。
 */

export function mean(xs) {
  if (!Array.isArray(xs) || xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** 样本标准差（n-1）。n < 2 时返回 0，不返回 NaN。 */
export function stdev(xs) {
  if (!Array.isArray(xs) || xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return Math.sqrt(s / (xs.length - 1));
}

export function median(xs) {
  if (!Array.isArray(xs) || xs.length === 0) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 === 1 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/**
 * MAD（中位绝对偏差）。
 *
 * 为什么离群判定用 median + MAD 而不是 mean + stdev：
 * 一个真正的离群点会把 mean 拉向自己、把 stdev 撑大，于是"离群点自己
 * 把门槛抬高了"，判定反而失效。median/MAD 的崩溃点是 50%，扛得住。
 */
export function mad(xs) {
  if (!Array.isArray(xs) || xs.length === 0) return 0;
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

/**
 * 香农熵，单位 bit。
 * @param {number[]} counts 各取值的出现次数（不是概率）
 */
export function entropyBits(counts) {
  if (!Array.isArray(counts) || counts.length === 0) return 0;
  let total = 0;
  for (const c of counts) total += c;
  if (total <= 0) return 0;
  let h = 0;
  for (const c of counts) {
    if (c <= 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * 归一化熵：entropy / log2(k)，k = **实际出现的**类别数（不是理论类别数）。
 *
 * 为什么必须归一化：5 个不同签名里全是唯一值时，熵 = log2(5) = 2.32 bit；
 * 而 2 个不同签名全是唯一值时熵只有 1 bit。不归一化会把"类别多"直接
 * 当成"不稳定"，于是长轨迹永远比短轨迹更"不稳"——那是维度设计差异，不是行为差异。
 *
 * 边界：k <= 1 时返回 0（只有一个取值 ⇒ 完全确定）。
 */
export function normalizedEntropy(counts) {
  const k = (counts ?? []).filter((c) => c > 0).length;
  if (k <= 1) return 0;
  return entropyBits(counts) / Math.log2(k);
}

export function round(x, digits = 4) {
  if (!Number.isFinite(x)) return 0;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

/**
 * 把「值 → 次数」的 Map 转成按次数降序（同次数按值字典序）的 support 数组。
 * 排序显式定义，不依赖 Map 插入顺序 —— 否则同一份数据两次运行报告顺序会变。
 */
export function toSupport(counter) {
  const rows = [...counter.entries()].map(([value, count]) => ({ value, count }));
  rows.sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
  let total = 0;
  for (const r of rows) total += r.count;
  for (const r of rows) r.share = total > 0 ? r.count / total : 0;
  return rows;
}
