import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs, requireValues, analyzeExitCode, readRuns, VERSION } from '../src/cli.mjs';
import { EVIDENCE } from '../src/envelope.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src', 'cli.mjs');
const ex = (f) => path.join(ROOT, 'examples', f);

/** 用子进程跑真 CLI：退出码与 stdout 都必须是真实行为，不能只测函数。 */
function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: ROOT, ...opts });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const tmp = mkdtempSync(path.join(tmpdir(), 'envelope-test-'));
function tmpFile(name, lines) {
  const p = path.join(tmp, name);
  writeFileSync(p, lines.join('\n') + '\n', 'utf8');
  return p;
}

test('parseArgs: 有值/无值/等号/重复', () => {
  assert.deepEqual(parseArgs(['analyze', '--in', 'a.jsonl']).in, 'a.jsonl');
  assert.equal(parseArgs(['--min-runs'])['min-runs'], true);
  assert.equal(parseArgs(['--min-runs=7'])['min-runs'], '7');
  assert.deepEqual(parseArgs(['--x', '1', '--x', '2']).x, ['1', '2']);
});

test('requireValues: 数值型参数无值时报错（否则 Number(true) === 1 会静默生效）', () => {
  assert.throws(() => requireValues({ 'min-runs': true }), /需要一个值/);
  assert.throws(() => requireValues({ tolerance: ['1', '2'] }), /只能给一次/);
  assert.doesNotThrow(() => requireValues({ 'min-runs': '5' }));
});

test('analyzeExitCode: 越界优先于样本不足（观测到的硬事实不该被降级）', () => {
  assert.equal(
    analyzeExitCode({ breaches: 1, applied: true, unstable: 0, evidence: EVIDENCE.INSUFFICIENT, failOn: 'breach' }),
    1,
  );
});

test('analyzeExitCode: 未配置策略时越界不生效', () => {
  assert.equal(
    analyzeExitCode({ breaches: 3, applied: false, unstable: 0, evidence: EVIDENCE.OK, failOn: 'breach' }),
    0,
  );
});

test('analyzeExitCode: 不稳定只在 --fail-on unstable 时阻断', () => {
  assert.equal(analyzeExitCode({ breaches: 0, applied: false, unstable: 2, evidence: EVIDENCE.OK, failOn: 'breach' }), 0);
  assert.equal(analyzeExitCode({ breaches: 0, applied: false, unstable: 2, evidence: EVIDENCE.OK, failOn: 'unstable' }), 1);
  assert.equal(analyzeExitCode({ breaches: 0, applied: false, unstable: 2, evidence: EVIDENCE.OK, failOn: 'none' }), 0);
});

test('analyzeExitCode: 样本不足 → 3（且不与 1 混用）', () => {
  assert.equal(analyzeExitCode({ breaches: 0, applied: false, unstable: 0, evidence: EVIDENCE.INSUFFICIENT, failOn: 'breach' }), 3);
});

test('readRuns: JSONL 与 JSON 数组都支持，坏行计数不静默丢', () => {
  const a = tmpFile('a.jsonl', ['{"run":"r1","steps":[]}', 'not json', '{"run":"r2","steps":[]}']);
  const r = readRuns(a);
  assert.equal(r.runs.length, 2);
  assert.equal(r.malformed, 1);
  const b = tmpFile('b.json', ['[{"run":"r1","steps":[]}]']);
  assert.equal(readRuns(b).runs.length, 1);
  const c = tmpFile('c.jsonl', []);
  assert.deepEqual(readRuns(c), { runs: [], malformed: 0 });
});

test('CLI: --version / --help / 无参数', () => {
  const v = run(['--version']);
  assert.equal(v.code, 0);
  assert.equal(v.out.trim(), VERSION);
  assert.equal(run(['--help']).code, 0);
  // 无参数：打印用法但退出码 2（用法错误，不是成功）
  assert.equal(run([]).code, 2);
});

test('CLI: 未知子命令 → 2', () => {
  const r = run(['frobnicate']);
  assert.equal(r.code, 2);
  assert.match(r.err, /未知子命令/);
});

test('CLI: rules 列出 6 条规则', () => {
  const r = run(['rules']);
  assert.equal(r.code, 0);
  for (const code of ['EV001', 'EV002', 'EV003', 'EV004', 'EV005', 'EV006']) {
    assert.ok(r.out.includes(code), `缺少规则 ${code}`);
  }
});

test('CLI: 稳定数据 → 0', () => {
  const r = run(['analyze', '--in', ex('runs.stable.jsonl')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /没有维度越过不稳定阈值/);
});

test('CLI: 漂移数据默认（fail-on breach）→ 0，加 --fail-on unstable → 1', () => {
  assert.equal(run(['analyze', '--in', ex('runs.drifting.jsonl')]).code, 0);
  assert.equal(run(['analyze', '--in', ex('runs.drifting.jsonl'), '--fail-on', 'unstable']).code, 1);
});

test('CLI: 越界数据 → 1，且报出具体规则码（不是"有问题"三个字）', () => {
  const r = run(['analyze', '--in', ex('runs.breach.jsonl'), '--policy', ex('policy.json')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /EV002/);
  assert.match(r.out, /EV003/);
  assert.match(r.out, /16\.7%/);
});

test('CLI: policy 子命令单独跑也是 1，且给出 worst', () => {
  const r = run(['policy', '--in', ex('runs.breach.jsonl'), '--policy', ex('policy.json')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /单次最多违规\s+:\s+2 处/);
});

test('CLI: policy 用空策略 → 2（真空通过不算通过）', () => {
  const empty = tmpFile('empty-policy.json', ['{}']);
  const r = run(['policy', '--in', ex('runs.breach.jsonl'), '--policy', empty]);
  assert.equal(r.code, 2);
  assert.match(r.out, /真空通过/);
});

test('CLI: 样本不足 → 3，且明确说结论不可信', () => {
  const few = tmpFile('few.jsonl', [
    '{"run":"r1","steps":[{"tool":"read","args":{},"ok":true}],"final":"done"}',
    '{"run":"r2","steps":[{"tool":"read","args":{},"ok":true}],"final":"done"}',
    '{"run":"r3","steps":[{"tool":"read","args":{},"ok":true}],"final":"done"}',
  ]);
  const r = run(['analyze', '--in', few]);
  assert.equal(r.code, 3);
  assert.match(r.out, /低于门槛/);
});

test('CLI: 空文件 → 3', () => {
  const empty = tmpFile('none.jsonl', []);
  assert.equal(run(['analyze', '--in', empty]).code, 3);
});

test('CLI: 读不了的文件 → 2', () => {
  assert.equal(run(['analyze', '--in', path.join(tmp, 'nope.jsonl')]).code, 2);
});

test('CLI: diff 变窄 → 1，并报 shifted', () => {
  const r = run(['diff', '--before', ex('runs.drifting.jsonl'), '--after', ex('runs.after.jsonl')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /取值变了/);
  assert.match(r.out, /工具不判好坏/);
});

test('CLI: diff 同数据 → 0', () => {
  const r = run(['diff', '--before', ex('runs.stable.jsonl'), '--after', ex('runs.after.jsonl')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /没有维度越过容差/);
});

test('CLI: diff 一侧样本不足 → 3（不可比）', () => {
  const few = tmpFile('few2.jsonl', [
    '{"run":"r1","steps":[{"tool":"read","args":{},"ok":true}],"final":"done"}',
  ]);
  const r = run(['diff', '--before', ex('runs.stable.jsonl'), '--after', few]);
  assert.equal(r.code, 3);
  assert.match(r.out, /不可比/);
});

test('CLI: --json 输出的 exitCode 与进程退出码一致（结论必须被保住）', () => {
  for (const [args, expected] of [
    [['analyze', '--in', ex('runs.stable.jsonl'), '--json'], 0],
    [['analyze', '--in', ex('runs.drifting.jsonl'), '--fail-on', 'unstable', '--json'], 1],
    [['analyze', '--in', ex('runs.breach.jsonl'), '--policy', ex('policy.json'), '--json'], 1],
    [['policy', '--in', ex('runs.breach.jsonl'), '--policy', ex('policy.json'), '--json'], 1],
    [['diff', '--before', ex('runs.drifting.jsonl'), '--after', ex('runs.after.jsonl'), '--json'], 1],
  ]) {
    const r = run(args);
    assert.equal(r.code, expected, `退出码不符: ${args.join(' ')}`);
    const j = JSON.parse(r.out);
    assert.equal(j.exitCode, expected, `JSON 里的 exitCode 与进程退出码不一致: ${args.join(' ')}`);
    assert.equal(j.ok, expected === 0);
  }
});

test('CLI: --fail-on 非法值 → 2', () => {
  const r = run(['analyze', '--in', ex('runs.stable.jsonl'), '--fail-on', 'maybe']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--fail-on 只能是/);
});

test('CLI: --min-runs 无值 → 2（不能被 Number(true) 静默吃掉）', () => {
  const r = run(['analyze', '--in', ex('runs.stable.jsonl'), '--min-runs']);
  assert.equal(r.code, 2);
  assert.match(r.err, /需要一个值/);
});
