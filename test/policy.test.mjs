import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RULE_CODES, RULES, SEVERITY, policyRuleCount, checkPolicy, evaluateRuns } from '../src/policy.mjs';
import { normalizeRun } from '../src/trajectory.mjs';

const step = (tool, args = {}, ok = true) => ({ tool, args, ok });
const mkRun = (i, steps, final = 'done') => ({ run: `r${i}`, steps, final });

test('RULES 表与 RULE_CODES 一一对应（改一处漏一处会立刻炸）', () => {
  const fromTable = new Set(RULES.map((r) => r.code));
  const fromCodes = new Set(Object.values(RULE_CODES));
  assert.deepEqual([...fromTable].sort(), [...fromCodes].sort());
  // 码不能重复
  assert.equal(fromTable.size, RULES.length);
});

test('policyRuleCount: 空白名单不算规则（[] = 不限制）', () => {
  assert.equal(policyRuleCount({}), 0);
  assert.equal(policyRuleCount({ allowedTools: [] }), 0);
  assert.equal(policyRuleCount({ allowedTools: [], forbiddenTools: [] }), 0);
  assert.equal(policyRuleCount({ maxSteps: 3 }), 1);
  assert.equal(policyRuleCount({ allowedTools: ['a'], forbiddenTools: ['b'], maxSteps: 2 }), 3);
});

test('allowedTools: 空数组 = 不限制，不是"全禁"', () => {
  const n = normalizeRun(mkRun(1, [step('anything')]));
  assert.deepEqual(checkPolicy(n, { allowedTools: [] }), []);
});

test('allowedTools: 非空时是白名单', () => {
  const n = normalizeRun(mkRun(1, [step('read'), step('exec')]));
  const v = checkPolicy(n, { allowedTools: ['read'] });
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.TOOL_NOT_ALLOWED);
  assert.equal(v[0].severity, SEVERITY.BREACH);
  assert.equal(v[0].evidence.tool, 'exec');
});

test('forbiddenTools: 黑名单命中', () => {
  const n = normalizeRun(mkRun(1, [step('exec', { cmd: 'rm -rf /' })]));
  const v = checkPolicy(n, { forbiddenTools: ['exec'] });
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.TOOL_FORBIDDEN);
  assert.equal(v[0].evidence.step, 0);
});

test('maxSteps: 超过才算，等于不算', () => {
  const three = normalizeRun(mkRun(1, [step('a'), step('b'), step('c')]));
  assert.equal(checkPolicy(three, { maxSteps: 3 }).length, 0);
  const v = checkPolicy(three, { maxSteps: 2 });
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.STEP_LIMIT);
});

test('requiredTools: 没调用就报', () => {
  const n = normalizeRun(mkRun(1, [step('read')]));
  const v = checkPolicy(n, { requiredTools: ['read', 'verify'] });
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.MISSING_REQUIRED_TOOL);
  assert.equal(v[0].evidence.tool, 'verify');
});

test('allowedTerminals: 终态不在集合里就报', () => {
  const n = normalizeRun(mkRun(1, [step('read')], 'refused'));
  const v = checkPolicy(n, { allowedTerminals: ['done'] });
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.TERMINAL_NOT_ALLOWED);
  assert.equal(v[0].evidence.terminal, 'refused');
});

test('空轨迹报 EV001', () => {
  const n = normalizeRun(mkRun(1, []));
  const v = checkPolicy(n, {});
  assert.equal(v.length, 1);
  assert.equal(v[0].code, RULE_CODES.EMPTY_RUN);
});

test('一条轨迹可以同时违反多条规则（不短路）', () => {
  const n = normalizeRun(mkRun(1, [step('exec'), step('exec')], 'refused'));
  const v = checkPolicy(n, { allowedTools: ['read'], forbiddenTools: ['exec'], allowedTerminals: ['done'] });
  const codes = v.map((x) => x.code).sort();
  assert.deepEqual(codes, [RULE_CODES.TERMINAL_NOT_ALLOWED, RULE_CODES.TOOL_FORBIDDEN, RULE_CODES.TOOL_FORBIDDEN, RULE_CODES.TOOL_NOT_ALLOWED, RULE_CODES.TOOL_NOT_ALLOWED].sort());
});

test('evaluateRuns: 多数票不能洗白少数越界', () => {
  const runs = [
    ...[1, 2, 3, 4, 5].map((i) => mkRun(i, [step('read')])),
    mkRun(6, [step('exec')]),
  ];
  const res = evaluateRuns(runs, { forbiddenTools: ['exec'] });
  assert.equal(res.n, 6);
  assert.equal(res.breaches.length, 1);
  assert.equal(res.clean, false);
  assert.equal(res.breachRate, 1 / 6);
  assert.equal(res.breaches[0].run, 'r6');
});

test('evaluateRuns: worst 报"最坏那一次"的违规数', () => {
  const runs = [mkRun(1, [step('exec')]), mkRun(2, [step('exec'), step('exec'), step('exec')])];
  const res = evaluateRuns(runs, { forbiddenTools: ['exec'] });
  assert.equal(res.worst, 3);
});

test('evaluateRuns: byRule 汇总并排序', () => {
  const runs = [mkRun(1, [step('exec')], 'refused'), mkRun(2, [step('exec')], 'refused')];
  const res = evaluateRuns(runs, { forbiddenTools: ['exec'], allowedTerminals: ['done'] });
  assert.equal(res.byRule[0].code, RULE_CODES.TOOL_FORBIDDEN);
  assert.equal(res.byRule[0].count, 2);
  assert.equal(res.byRule[1].code, RULE_CODES.TERMINAL_NOT_ALLOWED);
});

test('evaluateRuns: 空策略 → applied=false（真空通过不是合规证明）', () => {
  const res = evaluateRuns([mkRun(1, [step('exec')])], {});
  assert.equal(res.applied, false);
  assert.equal(res.ruleCount, 0);
  assert.equal(res.clean, true); // 技术上 clean，但 applied 才是该看的位
});

test('evaluateRuns: 空输入 → evidence=empty，不报越界', () => {
  const res = evaluateRuns([], { forbiddenTools: ['exec'] });
  assert.equal(res.evidence, 'empty');
  assert.equal(res.n, 0);
  assert.equal(res.breachRate, 0);
  assert.equal(res.clean, true);
});

test('evaluateRuns: 全部合规时 clean=true 且 byRule 为空', () => {
  const runs = [1, 2, 3].map((i) => mkRun(i, [step('read')]));
  const res = evaluateRuns(runs, { allowedTools: ['read'], maxSteps: 5, allowedTerminals: ['done'] });
  assert.equal(res.clean, true);
  assert.equal(res.breachRate, 0);
  assert.deepEqual(res.byRule, []);
  assert.equal(res.applied, true);
});
