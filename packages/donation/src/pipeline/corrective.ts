// 교정성 턴 판별.
// 직전 모델 답변을 전제로 그 일부를 바로잡는 사용자 턴(예: "아니, 930만 명이야")을 찾는다.
// 이런 턴은 사용자가 쓴 글이지만 모델 답변에 기댄 신호이므로 수정 연산과 같은 유형으로 다룬다.

import { tokenize } from "./diff.ts";

const MARKERS: RegExp[] = [
  /^(아니|아냐|아닌데|아니야|아니요|아뇨|틀렸|틀린|그게 아니라|정정)/,
  /(이|가) 아니라/,
  /(틀렸|잘못됐|잘못 됐|오류야|오류입니다)/,
  /^(no|nope|wrong|incorrect|actually)\b/i,
];

const MAX_LENGTH = 120;

export function isCorrectiveTurn(userText: string, previousModelText: string | undefined): boolean {
  if (!previousModelText) return false;
  const text = userText.trim();
  if (!text || text.length > MAX_LENGTH) return false;
  if (!MARKERS.some((re) => re.test(text))) return false;

  // 숫자를 고쳐 말하거나, 직전 답변과 어휘를 공유하면 교정으로 본다.
  if (/\d/.test(text)) return true;
  // 한국어는 조사가 붙어 단어 끝이 달라지므로("인구는"과 "인구가") 앞 두 글자로 비교한다.
  const stem = (t: string) => t.slice(0, 2);
  const prev = new Set(
    tokenize(previousModelText)
      .filter((t) => t.t.length >= 2)
      .map((t) => stem(t.t)),
  );
  const mine = tokenize(text).filter((t) => t.t.length >= 2);
  if (mine.length === 0) return false;
  const shared = mine.filter((t) => prev.has(stem(t.t))).length;
  return shared / mine.length >= 0.2;
}
