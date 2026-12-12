#!/usr/bin/env node
/**
 * mask-impact.mjs —— 量「易变值掩码」到底救了多少假阳性。
 *
 * 这是本项目最容易写错也最难自证的一处：掩码是启发式规则，说它有用不算数，
 * 必须给出**同一份数据在掩码开/关下的具体数字**。
 *
 * 运行：npm run mask-impact [-- <file.jsonl>]
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureEnvelope, DIMENSIONS } from '../src/envelope.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] ?? path.join(ROOT, 'examples', 'runs.stable.jsonl');
const runs = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

const on = measureEnvelope(runs, { mask: true });
const off = measureEnvelope(runs, { mask: false });
const d = DIMENSIONS.ARG_VALUES;

console.log(`文件：${path.relative(ROOT, file)}（${runs.length} 次采样）`);
console.log('');
console.log(`  掩码开  argValues  width ${on.dimensions[d].width}  归一熵 ${on.dimensions[d].normalizedEntropy}  取值 ${on.dimensions[d].distinct} 种  不稳定维度 ${on.unstable.length}`);
console.log(`  掩码关  argValues  width ${off.dimensions[d].width}  归一熵 ${off.dimensions[d].normalizedEntropy}  取值 ${off.dimensions[d].distinct} 种  不稳定维度 ${off.unstable.length}`);
console.log('');
const delta = off.dimensions[d].width - on.dimensions[d].width;
if (delta > 0) {
  console.log(`  掩码把 argValues 的 width 压低了 ${delta.toFixed(4)}，`);
  console.log(`  即 ${(delta * 100).toFixed(1)}% 的采样是「只差易变 id」却被当成不同行为的假阳性。`);
} else {
  console.log('  这份数据里掩码没有改变结论（没有易变值，或易变值不影响取值）。');
}
