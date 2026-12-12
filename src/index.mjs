/**
 * index.mjs —— 公开 API。数量由 README 声明，对账脚本会实跑 import 核对。
 */

export {
  MASK,
  isVolatileString,
  canonicalize,
  stableStringify,
  fingerprint,
  normalizeTerminal,
  normalizeToolName,
} from './canonical.mjs';

export {
  STEP_OK,
  argShape,
  argsKey,
  normalizeRun,
  signature,
  shapeSignature,
  toolSetSignature,
  editDistance,
  normalizedDistance,
} from './trajectory.mjs';

export {
  mean,
  stdev,
  median,
  mad,
  entropyBits,
  normalizedEntropy,
  round,
  toSupport,
} from './stats.mjs';

export {
  MIN_RUNS,
  EVIDENCE,
  DIMENSIONS,
  DIMENSION_LIST,
  measureDimension,
  measureEnvelope,
  valueSets,
} from './envelope.mjs';

export { OUTLIER_SCORE, findOutliers } from './outlier.mjs';

export {
  RULE_CODES,
  RULES,
  SEVERITY,
  policyRuleCount,
  checkPolicy,
  evaluateRuns,
} from './policy.mjs';

export { DELTA, totalVariationDistance, diffEnvelopes } from './diff.mjs';

export { renderEnvelope, renderPolicy, renderDiff, renderRules } from './report.mjs';

export { VERSION, parseArgs, requireValues, readRuns, analyzeExitCode, main } from './cli.mjs';
