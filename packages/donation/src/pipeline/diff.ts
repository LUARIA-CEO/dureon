// 수정본 식별과 수정 연산 추출.
// 모델 출력(수정 전 텍스트)과 사용자 입력을 토큰 단위로 정렬해, 어디를 어떻게 고쳤는지를
// 수정 전 문자열 없이 표현한다.

import type { EditOpRecord } from "../types.ts";

interface Token {
  t: string;
  start: number;
  end: number;
}

/** 숫자, 한글, 영문, 그 밖의 기호를 각각 토큰으로 나눈다. 공백은 토큰으로 삼지 않는다. */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const re = /\d+|[가-힣]+|[A-Za-z]+|[^\s]/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ t: m[0], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export interface Alignment {
  /** 중복 비율: 2 × 일치 문자 수 / (정렬 구간 문자 수 + 후보 문자 수). 공백 제외 */
  ratio: number;
  /** 수정 전 텍스트에서 정렬된 구간의 시작과 끝 오프셋 */
  regionStart: number;
  regionEnd: number;
  ops: EditOpRecord[];
  /** ops와 같은 순서로, 각 연산의 새 글이 후보 안에서 차지하는 구간. 삭제는 빈 구간이다. */
  candidateRanges: Array<[number, number]>;
  /** 일치한 토큰 가운데 글자나 숫자로 된 것의 수. 문장 부호만 겹친 짧은 답을 걸러 내는 데 쓴다. */
  matchedWords: number;
  /**
   * 정렬 구간 안쪽에서 나온 연산의 수.
   * 0이면 모델 출력을 인용하고 앞뒤에 글을 덧붙였을 뿐이므로 수정본으로 보지 않는다.
   */
  innerOps: number;
}

/** 정렬 계산을 포기하는 크기. 기기에서 도는 것을 전제로 상한을 둔다. */
const MAX_CELLS = 2_000_000;
/** 입력 하나를 처리하면서 모든 모델 턴에 쓰는 정렬 계산의 합계 상한. */
const MAX_TOTAL_CELLS = 8_000_000;
/** 후보 토큰 가운데 이 비율도 안 겹치는 모델 턴은 정렬하지 않는다. */
const MIN_TOKEN_OVERLAP = 0.2;

function classify(deleted: string, inserted: string): EditOpRecord["category"] {
  if (!deleted) return "addition";
  if (!inserted) return "deletion";
  if (/\d/.test(deleted) && /\d/.test(inserted)) return "numeric_correction";
  return "term_replacement";
}

/** 구간 [from, to)에서 앞뒤 공백을 뺀 범위를 구한다. */
function trimRange(text: string, from: number, to: number): [number, number] {
  let a = from;
  let b = to;
  while (a < b && /\s/.test(text[a]!)) a++;
  while (b > a && /\s/.test(text[b - 1]!)) b--;
  return [a, b];
}

/**
 * 모델 텍스트와 후보를 정렬한다. 일치하는 토큰이 하나도 없으면 null.
 * 돌려주는 수정 연산에는 수정 전 텍스트의 문자열이 들어가지 않는다.
 */
export function align(modelText: string, candidate: string): Alignment | null {
  return alignTokens(modelText, tokenize(modelText), candidate, tokenize(candidate));
}

function alignTokens(
  modelText: string,
  a: Token[],
  candidate: string,
  b: Token[],
): Alignment | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) return null;

  // 최장 공통 부분열 (토큰 단위)
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i]!.t === b[j]!.t
          ? dp[(i + 1) * w + j + 1]! + 1
          : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i]!.t === b[j]!.t) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
    else j++;
  }
  if (pairs.length === 0) return null;

  const first = pairs[0]!;
  const last = pairs[pairs.length - 1]!;
  const regionStart = a[first[0]]!.start;
  const regionEnd = a[last[0]]!.end;

  let matchedChars = 0;
  let matchedWords = 0;
  for (const [ai] of pairs) {
    matchedChars += a[ai]!.t.length;
    if (/[\p{L}\p{N}]/u.test(a[ai]!.t)) matchedWords++;
  }
  let regionChars = 0;
  for (let k = first[0]; k <= last[0]; k++) regionChars += a[k]!.t.length;
  let candChars = 0;
  for (const tok of b) candChars += tok.t.length;
  const ratio = (2 * matchedChars) / (regionChars + candChars);

  const ops: EditOpRecord[] = [];
  const candidateRanges: Array<[number, number]> = [];
  const pushOp = (aFrom: number, aTo: number, bFrom: number, bTo: number): boolean => {
    const [da, db] = trimRange(modelText, aFrom, aTo);
    const [ia, ib] = trimRange(candidate, bFrom, bTo);
    const deleted = modelText.slice(da, db); // 분류에만 쓰고 레코드에는 넣지 않는다
    const inserted = candidate.slice(ia, ib);
    if (!deleted && !inserted) return false;
    const category = classify(deleted, inserted);
    if (!deleted) {
      ops.push({ op: "insert", position: aFrom, targetLength: 0, newText: inserted, category });
    } else if (!inserted) {
      ops.push({ op: "delete", position: da, targetLength: db - da, category });
    } else {
      ops.push({ op: "replace", position: da, targetLength: db - da, newText: inserted, category });
    }
    candidateRanges.push([ia, ib]);
    return true;
  };

  // 정렬 구간 앞에 사용자가 덧붙인 글
  pushOp(regionStart, regionStart, 0, b[first[1]]!.start);
  // 일치 토큰 사이의 차이
  let innerOps = 0;
  for (let k = 0; k + 1 < pairs.length; k++) {
    const [ai, bi] = pairs[k]!;
    const [aj, bj] = pairs[k + 1]!;
    if (pushOp(a[ai]!.end, a[aj]!.start, b[bi]!.end, b[bj]!.start)) innerOps++;
  }
  // 정렬 구간 뒤에 사용자가 덧붙인 글
  pushOp(regionEnd, regionEnd, b[last[1]]!.end, candidate.length);

  return { ratio, regionStart, regionEnd, ops, candidateRanges, matchedWords, innerOps };
}

/** 여러 모델 턴 가운데 후보와 가장 많이 겹치는 정렬을 고른다. */
export function bestAlignment(modelTexts: string[], candidate: string): Alignment | null {
  const b = tokenize(candidate);
  if (b.length === 0) return null;
  let best: Alignment | null = null;
  let budget = MAX_TOTAL_CELLS;
  // 고쳐 쓰는 대상은 대개 최근 답변이므로 뒤에서부터 본다.
  for (let k = modelTexts.length - 1; k >= 0 && budget > 0; k--) {
    const text = modelTexts[k]!;
    const a = tokenize(text);
    const known = new Set(a.map((tok) => tok.t));
    let shared = 0;
    for (const tok of b) if (known.has(tok.t)) shared++;
    if (shared / b.length < MIN_TOKEN_OVERLAP) continue;
    const cells = a.length * b.length;
    if (cells > budget) continue;
    budget -= cells;
    const al = alignTokens(text, a, candidate, b);
    if (al && (!best || al.ratio > best.ratio)) best = al;
  }
  return best;
}
