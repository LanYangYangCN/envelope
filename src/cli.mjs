#!/usr/bin/env node
/**
 * cli.mjs —— 命令行入口。
 *
 * 退出码语义（README §5 的表必须与此一致，对账脚本会检查）：
 *   0  通过
 *   1  发现问题（越界 / 不稳定，按 --fail-on 决定）
 *   2  用法错误
 *   3  证据不可信（采样太少 / 空输入 / 文件读不了）
 *
 * 不用 process.exit()：管道场景下 Node 可能丢掉尚未 flush 的 stdout。
 * 统一用 process.exitCode + 自然退出。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { measureEnvelope, EVIDENCE, MIN_RUNS } from './envelope.mjs';
import { findOutliers } from './outlier.mjs';
import { evaluateRuns, RULES } from './policy.mjs';
import { diffEnvelopes } from './diff.mjs';
import { renderEnvelope, renderPolicy, renderDiff, renderRules } from './report.mjs';

export const VERSION = '0.1.0';

const USAGE = `envelope ${VERSION} —— 同一指令多次采样的行为包络

用法：
  envelope analyze --in <runs.jsonl> [--policy p.json] [--min-runs 5]
                   [--unstable-at 0.5] [--fail-on breach|unstable|none] [--json]
  envelope diff    --before <a.jsonl> --after <b.jsonl> [--tolerance 0.1] [--json]
  envelope policy  --in <runs.jsonl> --policy <p.json>
  envelope rules
  envelope --version | --help

退出码：0 通过 · 1 发现问题 · 2 用法错误 · 3 证据不可信`;

const NUMERIC_FLAGS = new Set(['min-runs', 'unstable-at', 'tolerance']);

function fail(msg) {
  process.stderr.write(`envelope: ${msg}\n`);
  process.stderr.write(`试一下 envelope --help\n`);
  process.exitCode = 2;
}

/** 只接受字符串或数字。`Number(true) === 1` 会让 `--budget` 无值静默变成 1。 */
function intArg(value, name) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${name} 需要一个数字`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${name} 需要整数，收到 "${value}"`);
  return n;
}

function numArg(value, name) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${name} 需要一个数字`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} 需要数字，收到 "${value}"`);
  return n;
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      let val = eq >= 0 ? a.slice(eq + 1) : undefined;
      if (val === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          val = next;
          i += 1;
        } else {
          val = true;
        }
      }
      // 重复的同名参数聚成数组（`--code A --code B`），否则后者覆盖前者
      if (out[key] === undefined) out[key] = val;
      else if (Array.isArray(out[key])) out[key].push(val);
      else out[key] = [out[key], val];
      continue;
    }
    out._.push(a);
  }
  return out;
}

/** 数值型参数不允许"无值"（`--min-runs` 后面没跟数字）。 */
export function requireValues(args) {
  for (const k of NUMERIC_FLAGS) {
    const v = args[k];
    if (v === true) throw new Error(`--${k} 需要一个值`);
    if (Array.isArray(v)) throw new Error(`--${k} 只能给一次`);
  }
}

/** 读 JSONL（一行一条）或 JSON 数组。空行跳过；坏行计数而不是静默丢弃。 */
export function readRuns(file) {
  const text = readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (trimmed.length === 0) return { runs: [], malformed: 0 };
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('JSON 顶层必须是数组');
    return { runs: arr, malformed: 0 };
  }
  const runs = [];
  let malformed = 0;
  for (const line of trimmed.split('\n')) {
    const l = line.trim();
    if (l.length === 0) continue;
    try {
      runs.push(JSON.parse(l));
    } catch {
      malformed += 1;
    }
  }
  return { runs, malformed };
}

function readPolicy(file) {
  const p = JSON.parse(readFileSync(file, 'utf8'));
  if (p === null || typeof p !== 'object' || Array.isArray(p)) {
    throw new Error('策略文件必须是 JSON 对象');
  }
  return p;
}

/**
 * analyze 的退出码。
 * 越界是**观测到的硬事实**，优先于"样本不足"这个不确定性 ——
 * 1 次采样越界也是越界，不该因为样本少就被降级成"不可信"。
 */
export function analyzeExitCode({ breaches, applied, unstable, evidence, failOn }) {
  if (applied && breaches > 0) return 1;
  if (evidence !== EVIDENCE.OK) return 3;
  if (failOn === 'unstable' && unstable > 0) return 1;
  return 0;
}

// ── analyze ───────────────────────────────────────────────────────────────
function cmdAnalyze(args) {
  const file = args.in;
  if (typeof file !== 'string') return fail('analyze 需要 --in <runs.jsonl>');

  let loaded;
  try {
    loaded = readRuns(file);
  } catch (err) {
    return fail(`读不了 ${file}: ${err.message}`);
  }
  if (loaded.runs.length === 0) {
    process.stderr.write(`envelope: ${file} 里没有任何采样记录，无法量包络\n`);
    process.exitCode = 3;
    return;
  }

  let policy = {};
  if (typeof args.policy === 'string') {
    try {
      policy = readPolicy(args.policy);
    } catch (err) {
      return fail(`读不了策略 ${args.policy}: ${err.message}`);
    }
  }

  let minRuns = MIN_RUNS;
  let unstableAt = 0.5;
  try {
    requireValues(args);
    if (args['min-runs'] !== undefined) minRuns = intArg(args['min-runs'], '--min-runs');
    if (args['unstable-at'] !== undefined) unstableAt = numArg(args['unstable-at'], '--unstable-at');
  } catch (err) {
    return fail(err.message);
  }
  const failOn = typeof args['fail-on'] === 'string' ? args['fail-on'] : 'breach';
  if (!['breach', 'unstable', 'none'].includes(failOn)) {
    return fail(`--fail-on 只能是 breach / unstable / none，收到 ${failOn}`);
  }

  const env = measureEnvelope(loaded.runs, { minRuns, unstableAt });
  const outliers = findOutliers(env);
  const pol = typeof args.policy === 'string' ? evaluateRuns(loaded.runs, policy) : null;
  const code = analyzeExitCode({
    breaches: pol ? pol.breaches.length : 0,
    applied: pol ? pol.applied : false,
    unstable: env.unstable.length,
    evidence: env.evidence,
    failOn,
  });

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: code === 0,
          exitCode: code,
          n: env.n,
          malformed: loaded.malformed,
          evidence: env.evidence,
          unstable: env.unstable,
          widest: env.widest,
          dimensions: env.dimensions,
          outliers: outliers.outliers,
          policy: pol ? { applied: pol.applied, ruleCount: pol.ruleCount, breachRate: pol.breachRate, worst: pol.worst, byRule: pol.byRule } : null,
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    if (loaded.malformed > 0) process.stdout.write(`（另有 ${loaded.malformed} 行无法解析，已跳过）\n`);
    process.stdout.write(renderEnvelope(env, outliers, pol));
  }
  process.exitCode = code;
}

// ── diff ──────────────────────────────────────────────────────────────────
function cmdDiff(args) {
  if (typeof args.before !== 'string' || typeof args.after !== 'string') {
    return fail('diff 需要 --before <a.jsonl> --after <b.jsonl>');
  }
  let a;
  let b;
  try {
    a = readRuns(args.before);
    b = readRuns(args.after);
  } catch (err) {
    return fail(`读不了输入: ${err.message}`);
  }
  let tolerance = 0.1;
  try {
    requireValues(args);
    if (args.tolerance !== undefined) tolerance = numArg(args.tolerance, '--tolerance');
  } catch (err) {
    return fail(err.message);
  }

  const before = measureEnvelope(a.runs);
  const after = measureEnvelope(b.runs);
  const d = diffEnvelopes(before, after, { tolerance });

  // 任一侧不可比 → 3：宽度差异在小样本下被系统性压低，结论不值得信
  const code = d.comparable ? (d.changed.length > 0 ? 1 : 0) : 3;

  if (args.json) {
    process.stdout.write(JSON.stringify({ ok: code === 0, exitCode: code, ...d }, null, 2) + '\n');
  } else {
    process.stdout.write(renderDiff(d));
  }
  process.exitCode = code;
}

// ── policy ────────────────────────────────────────────────────────────────
function cmdPolicy(args) {
  if (typeof args.in !== 'string') return fail('policy 需要 --in <runs.jsonl>');
  if (typeof args.policy !== 'string') return fail('policy 需要 --policy <p.json>');
  let loaded;
  let policy;
  try {
    loaded = readRuns(args.in);
    policy = readPolicy(args.policy);
  } catch (err) {
    return fail(`读不了输入: ${err.message}`);
  }
  if (loaded.runs.length === 0) {
    process.stderr.write('envelope: 没有采样记录，无法判定\n');
    process.exitCode = 3;
    return;
  }
  const res = evaluateRuns(loaded.runs, policy);
  const code = !res.applied ? 2 : res.clean ? 0 : 1;
  if (args.json) process.stdout.write(JSON.stringify({ ok: code === 0, exitCode: code, ...res }, null, 2) + '\n');
  else process.stdout.write(renderPolicy(res));
  process.exitCode = code;
}

// ── main ──────────────────────────────────────────────────────────────────
export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.help || args._.length === 0) {
    process.stdout.write(`${USAGE}\n`);
    if (args._.length === 0 && !args.help) process.exitCode = 2;
    return;
  }
  const cmd = args._[0];
  switch (cmd) {
    case 'analyze':
      return cmdAnalyze(args);
    case 'diff':
      return cmdDiff(args);
    case 'policy':
      return cmdPolicy(args);
    case 'rules':
      process.stdout.write(renderRules(RULES));
      return;
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return;
    case 'help':
      process.stdout.write(`${USAGE}\n`);
      return;
    default:
      return fail(`未知子命令 ${cmd}`);
  }
}

// 直接调用才执行 main()：否则 `import './cli.mjs'` 会触发真实参数解析与退出码，
// 测试结果取决于谁先 import —— 这类互相污染极难定位。
const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();

export { RULES };
