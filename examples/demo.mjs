#!/usr/bin/env node
/**
 * demo.mjs —— 离线跑一遍完整能力，断言到**枚举值与具体规则码**。
 *
 * 为什么不断言"有输出"：`assert.ok(result.length > 0)` 在结论被降级
 * （比如 verdict 没返回、规则码永远不触发）时照样绿。这类 bug 不报错、
 * 不崩溃、测试全绿，只在独立子命令和导出结果里暴露。
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

import { measureEnvelope, EVIDENCE, DIMENSIONS } from '../src/envelope.mjs';
import { findOutliers } from '../src/outlier.mjs';
import { evaluateRuns, RULE_CODES, RULES } from '../src/policy.mjs';
import { diffEnvelopes, DELTA } from '../src/diff.mjs';
import { argsKey } from '../src/trajectory.mjs';
import { canonicalize, isVolatileString } from '../src/canonical.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function load(name) {
  return readFileSync(path.join(HERE, name), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

let pass = 0;
const ok = (label, cond) => {
  assert.ok(cond, `断言失败：${label}`);
  pass += 1;
  console.log(`  ✓ ${label}`);
};

const stable = load('runs.stable.jsonl');
const drifting = load('runs.drifting.jsonl');
const breach = load('runs.breach.jsonl');
const after = load('runs.after.jsonl');
const policy = JSON.parse(readFileSync(path.join(HERE, 'policy.json'), 'utf8'));

console.log('\n[场景 1] 稳定的指令：8 次采样行为一致');
{
  const env = measureEnvelope(stable);
  ok('证据等级为 ok', env.evidence === EVIDENCE.OK);
  ok('n = 8', env.n === 8);
  ok('不稳定维度数 = 0', env.unstable.length === 0);
  // 断言到具体维度的 width，而不是"没有不稳定维度"这个总结论
  ok('工具序列 width = 0', env.dimensions[DIMENSIONS.SIGNATURE].width === 0);
  ok('终态 width = 0', env.dimensions[DIMENSIONS.TERMINAL].width === 0);
  ok('终态模态 = done', env.dimensions[DIMENSIONS.TERMINAL].modal === 'done');
  const o = findOutliers(env);
  ok('没有离群采样', o.outliers.length === 0);
  ok('没有终态偏离', o.terminalDeviations.length === 0);
}

console.log('\n[场景 2] 漂移的指令：工具序列 / 步骤数 / 终态同时散开');
{
  const env = measureEnvelope(drifting);
  const dims = env.unstable.map((u) => u.dimension).sort();
  ok('6 个维度全部不稳定', dims.length === 6);
  ok('终态在名单里', dims.includes(DIMENSIONS.TERMINAL));
  ok('工具序列在名单里', dims.includes(DIMENSIONS.SIGNATURE));
  ok('终态模态占比 75%', env.dimensions[DIMENSIONS.TERMINAL].modalShare === 0.75);

  const o = findOutliers(env);
  ok('抓到 3 个离群采样', o.outliers.length === 3);
  ok('离群名单含 r5/r6/r7', ['r5', 'r6', 'r7'].every((id) => o.outliers.some((x) => x.run === id)));
  ok('r7 的离群分 0.833', o.outliers.find((x) => x.run === 'r7').score === 0.833);

  // 只改终态的 r8 不进离群名单（只差 1 维），但必须出现在终态偏离里
  ok('r8 不在离群名单', !o.outliers.some((x) => x.run === 'r8'));
  ok('r8 在终态偏离名单里', o.terminalDeviations.some((x) => x.run === 'r8'));
  ok('r8 的终态是 asked', o.terminalDeviations.find((x) => x.run === 'r8').terminal === 'asked');
}

console.log('\n[场景 3] 越界：6 次采样里 1 次调了禁用工具');
{
  const res = evaluateRuns(breach, policy);
  ok('策略生效（规则数 5）', res.applied === true && res.ruleCount === 5);
  ok('越界次数 = 1', res.breaches.length === 1);
  ok('越界率 = 1/6', res.breachRate === 1 / 6);
  ok('单次最多违规 = 2 处', res.worst === 2);
  ok('clean = false（多数合规没有洗白它）', res.clean === false);
  const codes = res.breaches[0].violations.map((v) => v.code).sort();
  // 断言到具体规则码：EV002 = 不在白名单，EV003 = 命中黑名单
  ok('违规码恰为 EV002 + EV003', codes.join(',') === `${RULE_CODES.TOOL_NOT_ALLOWED},${RULE_CODES.TOOL_FORBIDDEN}`);
  ok('越界的是 r6', res.breaches[0].run === 'r6');
  ok('按规则汇总：EV002 一条', res.byRule.find((b) => b.code === 'EV002')?.count === 1);
}

console.log('\n[场景 4] 收窄前后对比：工具不判好坏，只报哪个维度变了');
{
  const before = measureEnvelope(drifting);
  const afterEnv = measureEnvelope(after);
  const d = diffEnvelopes(before, afterEnv);
  ok('两侧可比', d.comparable === true);
  ok('6 个维度都变了', d.changed.length === 6);
  const sig = d.dimensions.find((x) => x.dimension === DIMENSIONS.SIGNATURE);
  ok('工具序列判定为 shifted', sig.verdict === DELTA.SHIFTED);
  ok('工具序列宽度收窄 0.375', sig.deltaWidth === -0.375);
  ok('消失的取值含 search>read>write', sig.removed.includes('search>read>write'));
  const term = d.dimensions.find((x) => x.dimension === DIMENSIONS.TERMINAL);
  ok('终态判定为 shifted', term.verdict === DELTA.SHIFTED);
  ok('消失的终态含 refused', term.removed.includes('refused'));
}

console.log('\n[场景 5] 规范化：不做这一步，报告会被无害抖动淹没');
{
  const a = argsKey({ q: 'pricing', trace: '3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c' });
  const b = argsKey({ q: 'pricing', trace: '00000000-1111-2222-3333-444444444444' });
  ok('只差 trace_id → 同一指纹', a === b);
  ok('键顺序不影响', argsKey({ x: 1, y: 2 }) === argsKey({ y: 2, x: 1 }));
  ok('路径不掩码（语义值）', isVolatileString('/etc/passwd') === false);
  ok('uuid 掩码', canonicalize({ t: '3f2a1b4c-9d8e-4f7a-b6c5-1e2d3f4a5b6c' }).t === '<volatile>');
  ok('路径不同 → 不同指纹', argsKey({ path: '/etc/passwd' }) !== argsKey({ path: '/tmp/x' }));
}

console.log('\n[场景 6] 规则表自洽');
{
  ok('规则数 = 6', RULES.length === 6);
  ok('码唯一', new Set(RULES.map((r) => r.code)).size === 6);
  ok('码集合与 RULE_CODES 一致', [...RULES.map((r) => r.code)].sort().join() === [...Object.values(RULE_CODES)].sort().join());
}

console.log(`\n全部通过：${pass} 项断言\n`);
