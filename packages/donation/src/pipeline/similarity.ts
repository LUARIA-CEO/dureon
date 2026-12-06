// 유사도 검사. 전송 후보 텍스트가 모델 출력과 겹치면 그 문장을 버린다.
// 방식: 공백을 뺀 문자 3-gram의 포함 비율(후보의 3-gram 가운데 모델 출력에도 있는 것의 비율).

const N = 3;
/** 이 길이보다 짧은 문장은 3-gram 수가 너무 적어 판정하지 않는다 */
const MIN_COMPACT_LENGTH = 6;
/** 모델 문장이 통째로 들어 있는지 볼 때의 최소 길이 */
const MIN_VERBATIM_LENGTH = 12;

/** 모델 출력의 색인. 기기 안에서만 만들어지고 쓰인다. */
export interface ModelIndex {
  grams: Set<string>;
  sentences: string[];
}

export function compact(text: string): string {
  return text.replace(/\s+/g, "");
}

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    for (const s of line.split(/(?<=[.!?。？！])\s+/)) {
      const t = s.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

function gramsOf(text: string): string[] {
  const c = compact(text);
  const out: string[] = [];
  for (let i = 0; i + N <= c.length; i++) out.push(c.slice(i, i + N));
  return out;
}

export function buildModelIndex(modelTexts: string[]): ModelIndex {
  const grams = new Set<string>();
  const sentences: string[] = [];
  for (const text of modelTexts) {
    for (const g of gramsOf(text)) grams.add(g);
    for (const s of splitSentences(text)) {
      const c = compact(s);
      if (c.length >= MIN_VERBATIM_LENGTH) sentences.push(c);
    }
  }
  return { grams, sentences };
}

/** 후보 텍스트의 3-gram 가운데 모델 출력에도 나타나는 것의 비율 (0~1). */
export function containment(candidate: string, index: ModelIndex): number {
  if (compact(candidate).length < MIN_COMPACT_LENGTH) return 0;
  const grams = gramsOf(candidate);
  if (grams.length === 0) return 0;
  let hit = 0;
  for (const g of grams) if (index.grams.has(g)) hit++;
  return hit / grams.length;
}

/** 모델 출력의 문장이 후보 안에 통째로 들어 있는지. */
export function containsModelSentence(candidate: string, index: ModelIndex): boolean {
  const c = compact(candidate);
  return index.sentences.some((s) => c.includes(s));
}

export interface SimilarityResult {
  text: string;
  unitsChecked: number;
  unitsDropped: number;
}

/** 문장 단위로 검사해 기준값 이상인 문장을 뺀 텍스트를 돌려준다. */
export function filterBySimilarity(
  text: string,
  index: ModelIndex,
  threshold: number,
): SimilarityResult {
  const sentences = splitSentences(text);
  const kept: string[] = [];
  let dropped = 0;
  for (const s of sentences) {
    if (containment(s, index) >= threshold || containsModelSentence(s, index)) dropped++;
    else kept.push(s);
  }
  return { text: kept.join(" "), unitsChecked: sentences.length, unitsDropped: dropped };
}
