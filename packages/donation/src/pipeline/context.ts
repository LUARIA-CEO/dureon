// 맥락 기술 정보. 답변 없이 보내는 지시가 대화의 어디에 놓였는지를 몇 개의 값으로 알려 준다.
// 답변은 보지 않는다. 사용자가 쓴 글과 시각만으로 정하고, 모든 값은 정해진 목록에서 고른다.
// 자유롭게 쓴 글이 실리지 않으므로 이 정보를 거쳐 답변이나 개인정보가 새어 나갈 수 없다.

import {
  CONTEXT_MAX_TURN,
  CONTEXT_RULES,
  type CONTEXT_GAPS,
  type CONTEXT_LENGTHS,
  type CONTEXT_REQUESTS,
  type CONTEXT_SCRIPTS,
  type ContextInfo,
} from "../types.ts";

type Request = (typeof CONTEXT_REQUESTS)[number];

/** 승인·거절은 짧은 한마디일 때만 그렇게 본다. */
const SHORT_REPLY_CHARS = 24;

/** 바로잡는 말투. 답변과 견주지 않고 사용자가 쓴 글의 첫머리만 본다. */
const CORRECTION =
  /^(아니[,.\s]|아냐|아닌데|아니야|아니요|아뇨|틀렸|틀린|그게 아니라|정정)|(이|가) 아니라|^(wrong|incorrect|actually)\b/i;

const SHORT_REPLIES: Array<[Request, RegExp]> = [
  [
    "approve",
    /^(응|어|네|넵|예|좋아|좋습니다|그래|오케이|ㅇㅇ|ㅇㅋ|맞아|진행해|계속해|ok|okay|yes|yep|sure|lgtm|go ahead|do it)/i,
  ],
  ["reject", /^(아니|아냐|싫어|하지 ?마|취소|그만|됐어|no|nope|stop|cancel|don't)/i],
];

const REQUESTS: Array<[Request, RegExp]> = [
  [
    "fix",
    /(고쳐|고치|수정|바꿔|바꾸|변경|리팩터|되돌려|지워|없애|빼 ?줘|fix|remove|delete|change|refactor|update|rename|replace|revert)/i,
  ],
  [
    "write",
    /(만들어|작성|써 ?줘|짜 ?줘|추가|구현|생성|출력해|출력하|정리해|보여 ?줘|넣어|create|write|add|implement|generate|build|make)/i,
  ],
  [
    "explain",
    /(설명|알려|뭐야|뭔지|무엇|왜|어떻게|뜻이|차이|explain|what|why|how|describe|difference)/i,
  ],
  [
    "confirm",
    /(맞아\?|맞지|맞나|인가\?|됐어\?|됐나|확인해|[?？]\s*$|right\?|correct\?|is it|does it|check)/i,
  ],
];

function requestOf(text: string): Request {
  const trimmed = text.trim();
  if (/\d/.test(trimmed) && CORRECTION.test(trimmed)) return "correct";
  if (trimmed.length <= SHORT_REPLY_CHARS) {
    for (const [request, pattern] of SHORT_REPLIES) if (pattern.test(trimmed)) return request;
  }
  if (CORRECTION.test(trimmed)) return "correct";
  for (const [request, pattern] of REQUESTS) if (pattern.test(trimmed)) return request;
  return "other";
}

function lengthOf(text: string): (typeof CONTEXT_LENGTHS)[number] {
  const n = text.trim().length;
  return n < 20 ? "xs" : n < 80 ? "s" : n < 300 ? "m" : n < 1200 ? "l" : "xl";
}

function scriptOf(text: string): (typeof CONTEXT_SCRIPTS)[number] {
  const hangul = text.match(/[가-힣ㄱ-ㆎ]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0 || hangul + latin < letters / 2) return "other";
  if (hangul >= (hangul + latin) * 0.8) return "hangul";
  if (latin >= (hangul + latin) * 0.8) return "latin";
  return "mixed";
}

function gapOf(now: Date, previousAt: Date | undefined): (typeof CONTEXT_GAPS)[number] {
  if (previousAt === undefined) return "first";
  const ms = now.getTime() - previousAt.getTime();
  return ms < 60_000
    ? "under1m"
    : ms < 600_000
      ? "under10m"
      : ms < 3_600_000
        ? "under1h"
        : "over1h";
}

export interface ContextInput {
  /** 사용자가 쓴 글. 답변은 받지 않는다 */
  text: string;
  /** 기부를 켠 뒤 이 대화에서 몇 번째 지시인가 */
  turn: number;
  now: Date;
  /** 바로 앞 지시를 보낸 때 */
  previousAt?: Date | undefined;
}

export function describeContext(input: ContextInput): ContextInfo {
  return {
    rules: CONTEXT_RULES,
    turn: Math.min(Math.max(1, Math.trunc(input.turn)), CONTEXT_MAX_TURN),
    gap: gapOf(input.now, input.previousAt),
    request: requestOf(input.text),
    length: lengthOf(input.text),
    script: scriptOf(input.text),
  };
}
