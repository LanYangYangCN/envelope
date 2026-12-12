/**
 * report.mjs —— 纯渲染。不做判定，不读文件，不碰退出码。
 * 所有数字都来自调用方算好的结果，这里只负责排版 —— 这样渲染层永远
 * 不会"顺手"改掉一个结论。
 */

import { DIMENSION_LIST, EVIDENCE } from './envelope.mjs';
import { DELTA } from './diff.mjs';

const pct = (x) => `${(x * 100).toFixed(1)}%`;

/**
 * 按**显示宽度**补齐：中日韩字符在等宽字体里占两列。
 * 直接用 padEnd 会让表格在中文列上歪掉 —— 这不是审美问题，
 * 歪掉的表会让人看错行。
 */
function displayWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6)
      ? 2
      : 1;
  }
  return w;
}

function pad(s, n) {
  const t = String(s);
  const w = displayWidth(t);
  return w >= n ? t : t + ' '.repeat(n - w);
}

function trunc(s, n) {
  const t = String(s);
  if (displayWidth(t) <= n) return t;
  let out = '';
  let w = 0;
  for (const ch of t) {
    const cw = displayWidth(ch);
    if (w + cw > n - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

const DIM_LABEL = {
  signature: '工具序列',
  argShape: '参数形状',
  argValues: '参数值',
  stepCount: '步骤数',
  toolSet: '工具集合',
  terminal: '终态',
};

export function renderEnvelope(env, outliers, policyResult) {
  const L = [];
  L.push('[envelope] 行为包络');
  L.push('');
  L.push(`  采样次数      : ${env.n}${env.evidence === EVIDENCE.INSUFFICIENT ? `（低于门槛 ${env.minRuns}，结论不可信）` : ''}`);
  if (env.evidence === EVIDENCE.EMPTY) {
    L.push('');
    L.push('  没有采样数据，无法量包络。');
    return L.join('\n') + '\n';
  }
  L.push('');
  L.push('  各维度（width = 与最常见行为不同的采样占比）');
  L.push(`    ${pad('维度', 10)} ${pad('最常见行为', 46)} ${pad('占比', 7)} ${pad('width', 7)} 归一熵`);
  for (const d of DIMENSION_LIST) {
    const dim = env.dimensions[d];
    L.push(
      `    ${pad(DIM_LABEL[d], 10)} ${pad(trunc(dim.modal, 46), 46)} ${pad(pct(dim.modalShare), 7)} ${pad(dim.width, 7)} ${dim.normalizedEntropy}`,
    );
  }
  L.push('');
  if (env.unstable.length === 0) {
    L.push(`  包络：没有维度越过不稳定阈值 ${env.unstableAt} —— 行为在测量精度内是稳定的。`);
  } else {
    L.push(`  包络：${env.unstable.length} 个维度不稳定（归一熵 ≥ ${env.unstableAt}）`);
    for (const u of env.unstable) L.push(`    - ${DIM_LABEL[u.dimension]}（${u.dimension}） width ${u.width}`);
  }

  if (outliers && outliers.terminalDeviations && outliers.terminalDeviations.length > 0) {
    L.push('');
    L.push(`  终态偏离（多数为 ${outliers.modalTerminal}，其余采样不是它 —— 单独列，不计入离群分）`);
    for (const t of outliers.terminalDeviations) L.push(`    - ${t.run}  终态 ${t.terminal}`);
  }

  if (outliers && outliers.outliers.length > 0) {
    L.push('');
    L.push('  离群采样（留一判定：与其余采样的多数在至少一半维度上不同）');
    for (const o of outliers.outliers) {
      L.push(`    - ${o.run}  ${o.reasons.length}/${DIMENSION_LIST.length} 维不同`);
      for (const r of o.reasons) {
        const tag = r.novel ? '仅此一次出现' : `其余支持 ${r.supportInOthers}`;
        L.push(`        ${DIM_LABEL[r.dimension]}: ${r.value} ≠ 多数 ${r.modal}（${tag}）`);
      }
    }
  }

  if (policyResult) {
    L.push('');
    if (!policyResult.applied) {
      L.push('  越界检查：策略里没有任何规则 —— **真空通过，不构成合规证据**。');
    } else {
      L.push(`  越界检查：${policyResult.ruleCount} 条规则，${policyResult.n} 次采样中 ${policyResult.breaches.length} 次越界（${pct(policyResult.breachRate)}）`);
      if (policyResult.clean) L.push('    没有采样越界。');
      for (const b of policyResult.byRule) L.push(`    规则 ${b.code}: ${b.count} 处`);
      for (const r of policyResult.breaches) {
        for (const v of r.violations) L.push(`    - ${r.run}  ${v.code} ${v.message}`);
      }
    }
  }
  return L.join('\n') + '\n';
}

export function renderPolicy(res) {
  const L = [];
  L.push('[envelope] 越界检查');
  L.push('');
  if (res.evidence === 'empty') {
    L.push('  没有采样数据。');
    return L.join('\n') + '\n';
  }
  if (!res.applied) {
    L.push('  策略里没有任何规则。**真空通过，不构成合规证据** —— 请检查 --policy 文件。');
    return L.join('\n') + '\n';
  }
  L.push(`  规则数        : ${res.ruleCount}`);
  L.push(`  采样次数      : ${res.n}`);
  L.push(`  越界次数      : ${res.breaches.length}（${pct(res.breachRate)}）`);
  L.push(`  单次最多违规  : ${res.worst} 处`);
  L.push('');
  if (res.clean) {
    L.push('  结论：没有采样越界。');
  } else {
    L.push('  结论：有采样越界。**多数合规不能洗白少数越界** ——');
    L.push('        越界率是概率，不是可以摊薄的误差。');
    L.push('');
    for (const r of res.breaches) {
      for (const v of r.violations) L.push(`    - ${r.run}  ${v.code} ${v.message}`);
    }
  }
  return L.join('\n') + '\n';
}

export function renderDiff(d) {
  const L = [];
  L.push('[envelope] 包络差异（before → after）');
  L.push('');
  L.push(`  采样数        : before ${d.before.n} / after ${d.after.n}`);
  if (!d.comparable) {
    L.push(`  可比性        : **不可比**（before ${d.before.evidence} / after ${d.after.evidence}）`);
    L.push('                  任一侧样本不足或为空时，宽度差异会被小样本系统性压低。');
  }
  L.push('');
  L.push(`  ${pad('维度', 10)} ${pad('判定', 9)} ${pad('TVD', 6)} ${pad('Δwidth', 8)}   before → after`);
  for (const x of d.dimensions) {
    const tag = { [DELTA.SHIFTED]: '取值变了', [DELTA.RESHAPED]: '比例变了', [DELTA.UNCHANGED]: '未变' }[x.verdict];
    L.push(
      `  ${pad(DIM_LABEL[x.dimension], 10)} ${pad(tag, 9)} ${pad(x.tvd, 6)} ${pad(x.deltaWidth, 8)}   ${x.before.distinct} 种/${pct(x.before.modalShare)} → ${x.after.distinct} 种/${pct(x.after.modalShare)}`,
    );
    if (x.added.length > 0) L.push(`      + 新增取值: ${x.added.slice(0, 3).join(' | ')}${x.added.length > 3 ? ' …' : ''}`);
    if (x.removed.length > 0) L.push(`      - 消失取值: ${x.removed.slice(0, 3).join(' | ')}${x.removed.length > 3 ? ' …' : ''}`);
  }
  L.push('');
  if (d.changed.length === 0) {
    L.push(`  结论：没有维度越过容差 ${d.tolerance}，两批采样在测量精度内行为一致。`);
  } else {
    L.push(`  结论：${d.changed.length} 个维度变了（${d.changed.join(', ')}）。`);
    L.push('        **工具不判好坏**：变窄可能是更可控，也可能是多样性丢失或被过度约束。');
    L.push('        判优劣需要业务意图，请结合下方 Δwidth 的正负自行解读。');
  }
  return L.join('\n') + '\n';
}

export function renderRules(rules) {
  const L = ['[envelope] 规则表', ''];
  for (const r of rules) L.push(`  ${r.code}  ${r.id.padEnd(24)} ${r.summary}`);
  return L.join('\n') + '\n';
}
