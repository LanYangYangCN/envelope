import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * docs.test.mjs —— README 的示例输出必须与**真跑结果**逐行一致。
 *
 * 为什么要有这个文件：README 的示例是手写粘贴的，代码改一次就可能过期，
 * 而"过期文档"比"没文档"更糟 —— 读者会照着它得出错误结论。
 * 反过来，这条铁律也救过实现：照着 README 复现输出对不上时，
 * 往往说明实现有 bug，而不是文档写错。
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

function runCli(args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return (r.stdout ?? '').trimEnd();
}

/** 取 README 里某段代码块（```text ... ```）。 */
function codeBlockAfter(needle) {
  const i = README.indexOf(needle);
  assert.ok(i >= 0, `README 里找不到锚点：${needle}`);
  const fence = README.indexOf('```text', i);
  assert.ok(fence >= 0, `锚点 ${needle} 后面没有代码块`);
  const bodyStart = README.indexOf('\n', fence) + 1;
  const bodyEnd = README.indexOf('```', bodyStart);
  assert.ok(bodyEnd > bodyStart, `锚点 ${needle} 的代码块没有闭合`);
  return README.slice(bodyStart, bodyEnd).trimEnd();
}

test('README 示例 a：漂移数据的 analyze 输出逐行一致', () => {
  const real = runCli(['analyze', '--in', 'examples/runs.drifting.jsonl', '--fail-on', 'unstable']);
  const documented = codeBlockAfter('**a) 漂移数据**');
  assert.equal(documented, real);
});

test('README 示例 b：越界数据的 analyze 输出逐行一致', () => {
  const real = runCli(['analyze', '--in', 'examples/runs.breach.jsonl', '--policy', 'examples/policy.json']);
  const documented = codeBlockAfter('**b) 越界数据**');
  assert.equal(documented, real);
});

test('README 示例 c：diff 输出逐行一致', () => {
  const real = runCli(['diff', '--before', 'examples/runs.drifting.jsonl', '--after', 'examples/runs.after.jsonl']);
  const documented = codeBlockAfter('**c) 前后对比**');
  assert.equal(documented, real);
});

test('README 的 rules 输出与真跑一致', () => {
  const real = runCli(['rules']);
  for (const code of ['EV001', 'EV002', 'EV003', 'EV004', 'EV005', 'EV006']) {
    assert.ok(real.includes(code), `rules 输出缺少 ${code}`);
    assert.ok(README.includes(`\`${code}\``), `README 规则表缺少 ${code}`);
  }
});

test('README 声明的命令都能真跑（不是写着好看）', () => {
  // 逐个跑 README §4 命令表里的子命令，至少要能退出 0/1/3 而不是 2
  for (const [args, allowed] of [
    [['analyze', '--in', 'examples/runs.stable.jsonl'], [0]],
    [['diff', '--before', 'examples/runs.stable.jsonl', '--after', 'examples/runs.after.jsonl'], [0]],
    [['policy', '--in', 'examples/runs.breach.jsonl', '--policy', 'examples/policy.json'], [1]],
    [['rules'], [0]],
  ]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.ok(allowed.includes(r.status), `${args.join(' ')} 退出码 ${r.status}，期望 ${allowed.join('/')}`);
  }
});

test('README 的掩码实测数字与 mask-impact 真跑一致', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mask-impact.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  const out = r.stdout;
  // README §2.3 声称：掩码关时 width 0.875、取值 8 种；掩码开时 width 0、取值 1 种
  assert.match(out, /掩码开\s+argValues\s+width 0\s+归一熵 0\s+取值 1 种\s+不稳定维度 0/);
  assert.match(out, /掩码关\s+argValues\s+width 0\.875\s+归一熵 1\s+取值 8 种\s+不稳定维度 1/);
  assert.ok(README.includes('87.5%'), 'README 里应写着 87.5% 这个实测数字');
});

test('README 的导出数与用例数写法能被对账脚本解析', () => {
  assert.match(README, /当前用例\s+\*\*\d+\*\*\s+个/);
  assert.match(README, /当前公开导出\s+\*\*\d+\*\*\s+个/);
});

test('README 必须包含近邻披露表（三个仓库名都要在）', () => {
  for (const repo of ['kphatak001/agent-envelope', 'Mehul-bisht-0/Driftbench', 'jacksonjp0311-gif/AI-Agent-Reliability-Statistical-Correction']) {
    assert.ok(README.includes(repo), `README 缺少近邻披露：${repo}`);
  }
});
