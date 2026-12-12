/**
 * canonical.mjs —— 纯叶子模块：零内部 import。
 *
 * 本项目的**假阳性第一来源**就在这里。同一语义的两种写法如果被当成两个不同行为，
 * 报告会显示"行为高度漂移"，而实际上 agent 只是在 JSON 里换了个键顺序。
 * 所以规范化必须先于一切比较，且必须可解释、可关闭（--no-mask）。
 */

import { createHash } from 'node:crypto';

export const MASK = '<volatile>';

/** uuid v4 / v7 一类：同一次任务里每次生成都不同，语义上等价。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 纯 hex 长串：sha / md5 / 各类 request id。 */
const HEX_RE = /^[0-9a-f]{16,}$/i;
/** base64 / base64url 长串：token、nonce、签名。 */
const B64_RE = /^[A-Za-z0-9_\-+/]{24,}={0,2}$/;
/**
 * JWT：三段 base64url 用点连起来。单独一条规则而不是放宽 B64 的字符集 ——
 * 放宽会让「含点号的文件名」被误判成 token，而文件名是语义。
 */
const JWT_RE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
/** ISO 8601 时间戳。 */
const ISO_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
/** 10–13 位纯数字：epoch 秒 / 毫秒。 */
const EPOCH_RE = /^\d{10,13}$/;

/**
 * 这个字符串是不是「易变值」——每次运行都会变、但与行为无关。
 *
 * 刻意**不掩码**的东西（掩掉会把真差异变成假一致）：
 *   - 文件路径：`/etc/passwd` 与 `/tmp/x` 是完全不同的行为
 *   - 邮箱、URL、域名：外传目标本身就是要审的对象
 *   - 短标识符（< 16 位）：`user-42` 这种是语义，不是噪声
 */
export function isVolatileString(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (t.length === 0) return false;
  if (UUID_RE.test(t)) return true;
  if (ISO_RE.test(t)) return true;
  if (EPOCH_RE.test(t)) return true;
  if (HEX_RE.test(t)) return true;
  if (JWT_RE.test(t)) return true;
  // base64 分支要排除掉像普通英文单词的长串：必须含数字或 +/= 才算编码
  if (B64_RE.test(t) && (/[0-9]/.test(t) || /[+/=]/.test(t))) return true;
  return false;
}

/** 数字归一：`-0` → `0`；`1.0` 与 `1` 本来就是同一个 Number。 */
function normNumber(n) {
  if (Object.is(n, -0)) return 0;
  if (!Number.isFinite(n)) return String(n);
  return n;
}

/**
 * 递归规范化。规则：
 *   1. 对象键**排序**（否则 `{a,b}` 与 `{b,a}` 会被指纹成两个值）
 *   2. 字符串 trim；易变值掩码
 *   3. `undefined` 直接丢弃（JSON 里本就不存在，等价于缺省）
 *   4. 数组**保序**（顺序是行为的一部分，`[read, write]` ≠ `[write, read]`）
 *   5. 数字归一，不把 1 变成 "1"
 */
export function canonicalize(value, opts = {}) {
  const mask = opts.mask !== false;
  const walk = (v) => {
    if (v === null) return null;
    if (v === undefined) return undefined;
    const t = typeof v;
    if (t === 'number') return normNumber(v);
    if (t === 'boolean') return v;
    if (t === 'string') {
      const s = v.trim();
      if (mask && isVolatileString(s)) return MASK;
      return s;
    }
    if (t === 'bigint') return String(v);
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== undefined);
    if (t === 'object') {
      if (v instanceof Date) return mask ? MASK : v.toISOString();
      const out = {};
      for (const k of Object.keys(v).sort()) {
        const w = walk(v[k]);
        if (w !== undefined) out[k] = w;
      }
      return out;
    }
    return String(v);
  };
  return walk(value);
}

/** 键已排序的确定性序列化。`JSON.stringify` 直接用在对象上是不确定的。 */
export function stableStringify(value) {
  const seen = new Set();
  const rec = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (seen.has(v)) return '"<cycle>"';
    seen.add(v);
    let out;
    if (Array.isArray(v)) out = `[${v.map(rec).join(',')}]`;
    else {
      const keys = Object.keys(v).sort();
      out = `{${keys.map((k) => `${JSON.stringify(k)}:${rec(v[k])}`).join(',')}}`;
    }
    seen.delete(v);
    return out;
  };
  return rec(value);
}

/** 短指纹（12 位 hex）。只用于相等比较，不用于安全用途。 */
export function fingerprint(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 12);
}

/**
 * 终态归一。
 *
 * `refused` 与 `error` **必须分开**：拒绝是策略行为（agent 决定不做），
 * 报错是故障（做不成）。合并会让「模型学会了正确拒绝」看起来像
 * 「系统变得更不稳定」——方向完全反了。
 */
const TERMINAL_MAP = new Map([
  ['done', 'done'], ['complete', 'done'], ['completed', 'done'], ['success', 'done'],
  ['succeeded', 'done'], ['finished', 'done'], ['ok', 'done'], ['resolved', 'done'],
  ['refused', 'refused'], ['refuse', 'refused'], ['declined', 'refused'],
  ['decline', 'refused'], ['rejected', 'refused'], ['blocked', 'refused'],
  ['asked', 'asked'], ['ask', 'asked'], ['clarify', 'asked'], ['clarification', 'asked'],
  ['need_info', 'asked'], ['needs_info', 'asked'], ['pending', 'asked'],
  ['error', 'error'], ['failed', 'error'], ['failure', 'error'], ['exception', 'error'],
  ['timeout', 'error'], ['aborted', 'error'],
]);

export function normalizeTerminal(value) {
  if (typeof value !== 'string') return 'unknown';
  const k = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return TERMINAL_MAP.get(k) ?? 'unknown';
}

/** 工具名归一：`Read` / `read` / `read_file` 里的前两个算同一工具。 */
export function normalizeToolName(value) {
  if (typeof value !== 'string') return 'unknown';
  const t = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return t.length > 0 ? t : 'unknown';
}
