import type { GeminiModel, ThinkingLevel } from '../types/talk';

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  return `${diffMonths}mo ago`;
}

export function createId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function computeComposerLayout(
  scrollHeight: number,
  borderHeight = 2,
  minHeight = 36,
  maxHeight = 180
): { heightPx: number; overflowY: 'hidden' | 'auto' } {
  const naturalHeight = Math.max(minHeight, Math.ceil(scrollHeight + borderHeight));
  if (naturalHeight > maxHeight) {
    return { heightPx: maxHeight, overflowY: 'auto' };
  }
  return { heightPx: naturalHeight, overflowY: 'hidden' };
}

export function supportsXhighThinking(model: GeminiModel): boolean {
  return model === 'gemini-4-hydrogen';
}

export function normalizeThinkingLevelForModel(
  level: ThinkingLevel,
  model: GeminiModel
): ThinkingLevel {
  if (level === 'xhigh' && !supportsXhighThinking(model)) {
    return 'high';
  }
  return level;
}

const BARE_LATEX_SYMBOL_CMDS = [
  'times',
  'div',
  'cdot',
  'pm',
  'neq',
  'leq',
  'geq',
  'approx',
  'Omega',
  'mu',
  'alpha',
  'beta',
  'gamma',
  'Delta',
  'Sigma',
] as const;

function isBareMathCharNoSpace(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 40 || // (
    code === 41 || // )
    code === 91 || // [
    code === 93 || // ]
    code === 94 || // ^
    code === 42 || // *
    code === 47 || // /
    code === 46 || // .
    code === 43 || // +
    code === 45 || // -
    code === 37 // %
  );
}

function isBareMathRightChar(code: number): boolean {
  return isBareMathCharNoSpace(code) || code === 61; // '='
}

function isBareMathWhitespace(code: number): boolean {
  return code === 32 || code === 9;
}

function readSingleBraceGroupEnd(str: string, start: number): number {
  if (start >= str.length || str.charCodeAt(start) !== 123 /* '{' */) return -1;
  let i = start + 1;
  while (i < str.length) {
    const ch = str.charCodeAt(i);
    if (ch === 123 /* '{' */) return -1;
    if (ch === 125 /* '}' */) {
      return i > start + 1 ? i + 1 : -1;
    }
    i++;
  }
  return -1;
}

function matchBareLatexCommandAt(str: string, backslashIdx: number): number {
  if (backslashIdx + 1 >= str.length) return -1;
  if (str.startsWith('frac{', backslashIdx + 1)) {
    const g1End = readSingleBraceGroupEnd(str, backslashIdx + 5);
    if (g1End !== -1) {
      const g2End = readSingleBraceGroupEnd(str, g1End);
      if (g2End !== -1) return g2End;
    }
  }
  if (str.startsWith('sqrt{', backslashIdx + 1)) {
    const gEnd = readSingleBraceGroupEnd(str, backslashIdx + 5);
    if (gEnd !== -1) return gEnd;
  }
  for (const cmd of BARE_LATEX_SYMBOL_CMDS) {
    if (str.startsWith(cmd, backslashIdx + 1)) {
      return backslashIdx + 1 + cmd.length;
    }
  }
  return -1;
}

function countChar(str: string, targetCode: number): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === targetCode) count++;
  }
  return count;
}

const BARE_LATEX_LEFT_FUNCS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'log',
  'ln',
  'exp',
  'lim',
  'max',
  'min',
  'mod',
  'abs',
  'det',
  'deg',
  'rad',
]);

function isLikelyEnglishProseWord(token: string): boolean {
  if (token.length < 2) return false;
  if (!/^[A-Za-z]+$/.test(token)) return false;
  // Uppercase abbreviations/variables like HR, SV, CO, AC, DC are math/circuit variables
  if (token === token.toUpperCase()) return false;
  if (BARE_LATEX_LEFT_FUNCS.has(token.toLowerCase())) return false;
  return true;
}

export interface PlainOrMathSpan {
  kind: 'text' | 'math';
  value: string;
}

export function splitPlainTextWithBareLatex(chunk: string): PlainOrMathSpan[] {
  if (!chunk) return [];
  if (!chunk.includes('\\')) {
    return [{ kind: 'text', value: chunk }];
  }

  const out: PlainOrMathSpan[] = [];
  const pushText = (val: string) => {
    if (!val) return;
    const prev = out[out.length - 1];
    if (prev && prev.kind === 'text') {
      prev.value += val;
    } else {
      out.push({ kind: 'text', value: val });
    }
  };
  const cleanPlain = (raw: string) => raw.replace(/\\([!?.#*_~|\\])/g, '$1');
  let cursor = 0;
  let searchFrom = 0;
  const len = chunk.length;

  while (searchFrom < len) {
    const slashIdx = chunk.indexOf('\\', searchFrom);
    if (slashIdx === -1) break;
    const cmdEnd = matchBareLatexCommandAt(chunk, slashIdx);
    if (cmdEnd === -1) {
      searchFrom = slashIdx + 1;
      continue;
    }

    // Linear bounded left scan down to `cursor`, stopping before English prose words
    let exprStart = slashIdx;
    while (exprStart > cursor) {
      let tokEnd = exprStart;
      while (tokEnd > cursor && isBareMathCharNoSpace(chunk.charCodeAt(tokEnd - 1))) {
        tokEnd--;
      }
      if (tokEnd < exprStart) {
        const tok = chunk.slice(tokEnd, exprStart);
        if (tokEnd === slashIdx || !isLikelyEnglishProseWord(tok)) {
          exprStart = tokEnd;
          continue;
        }
        break;
      }
      if (chunk.charCodeAt(exprStart - 1) === 32) {
        let spaceStart = exprStart - 1;
        while (spaceStart > cursor && chunk.charCodeAt(spaceStart - 1) === 32) {
          spaceStart--;
        }
        if (spaceStart > cursor && chunk.charCodeAt(spaceStart - 1) === 61 /* '=' */) {
          exprStart = spaceStart;
          break;
        }
        let prevTokStart = spaceStart;
        while (prevTokStart > cursor && isBareMathCharNoSpace(chunk.charCodeAt(prevTokStart - 1))) {
          prevTokStart--;
        }
        const prevTok = chunk.slice(prevTokStart, spaceStart);
        if (!prevTok || isLikelyEnglishProseWord(prevTok)) {
          break;
        }
        exprStart = prevTokStart;
        continue;
      }
      break;
    }
    // Check for optional `lhs = ` immediately before exprStart
    if (exprStart > cursor && chunk.charCodeAt(exprStart - 1) === 61 /* '=' */) {
      let lhsEnd = exprStart - 1;
      while (lhsEnd > cursor && isBareMathWhitespace(chunk.charCodeAt(lhsEnd - 1))) {
        lhsEnd--;
      }
      let lhsStart = lhsEnd;
      while (lhsStart > cursor && isBareMathCharNoSpace(chunk.charCodeAt(lhsStart - 1))) {
        lhsStart--;
      }
      if (lhsStart < lhsEnd) {
        exprStart = lhsStart;
      }
    }
    while (exprStart < slashIdx && isBareMathWhitespace(chunk.charCodeAt(exprStart))) {
      exprStart++;
    }

    // Linear forward scan across trailing math tokens (zero backtracking)
    let exprEnd = cmdEnd;
    while (exprEnd < len) {
      let probe = exprEnd;
      while (probe < len && isBareMathWhitespace(chunk.charCodeAt(probe))) {
        probe++;
      }
      let tokenEnd = probe;
      while (tokenEnd < len && isBareMathRightChar(chunk.charCodeAt(tokenEnd))) {
        tokenEnd++;
      }
      if (tokenEnd > probe) {
        exprEnd = tokenEnd;
      } else {
        break;
      }
    }

    let trimmedExpr = chunk.slice(exprStart, exprEnd).replace(/[.,;:!?]+$/, '');
    while (trimmedExpr.startsWith('(')) {
      if (countChar(trimmedExpr, 40) > countChar(trimmedExpr, 41)) {
        const afterDrop = trimmedExpr.slice(1);
        const afterTrim = afterDrop.trimStart();
        exprStart += 1 + (afterDrop.length - afterTrim.length);
        trimmedExpr = afterTrim;
      } else {
        break;
      }
    }
    while (trimmedExpr.endsWith(')')) {
      if (countChar(trimmedExpr, 41) > countChar(trimmedExpr, 40)) {
        trimmedExpr = trimmedExpr.slice(0, -1).trimEnd();
      } else {
        break;
      }
    }

    let wrappedInParens = false;
    if (trimmedExpr.startsWith('(') && trimmedExpr.endsWith(')')) {
      let depth = 0;
      let balancedOuter = true;
      for (let k = 0; k < trimmedExpr.length - 1; k++) {
        if (trimmedExpr[k] === '(') depth++;
        else if (trimmedExpr[k] === ')') depth--;
        if (depth === 0 && k < trimmedExpr.length - 1) {
          balancedOuter = false;
          break;
        }
      }
      if (balancedOuter) wrappedInParens = true;
    }

    if (exprStart > cursor) {
      pushText(cleanPlain(chunk.slice(cursor, exprStart)));
    }

    if (wrappedInParens) {
      pushText('(');
      out.push({ kind: 'math', value: trimmedExpr.slice(1, -1).trim() });
      pushText(')');
    } else if (trimmedExpr) {
      out.push({ kind: 'math', value: trimmedExpr });
    }

    const advanceTo = Math.max(cmdEnd, exprStart + trimmedExpr.length);
    cursor = advanceTo;
    searchFrom = advanceTo;
  }

  if (cursor < len) {
    pushText(cleanPlain(chunk.slice(cursor)));
  }
  return out;
}
