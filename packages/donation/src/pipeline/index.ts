// 기기 안 처리 파이프라인.
// 사용자 입력 하나를 받아, 서버로 나갈 수 있는 레코드(OutboundRecord)만 만들어 돌려준다.
// 모델 출력은 비교에만 쓰이고 어떤 레코드에도 들어가지 않는다.

import type { CollectionPolicy } from "../policy.ts";
import { providerClassOf, usageTagFor } from "../policy.ts";
import type {
  DataType,
  InputSpan,
  OutboundRecord,
  PiiRemovalInfo,
  PreferenceContent,
  ProviderId,
  SimilarityCheckInfo,
  UserInput,
} from "../types.ts";
import { isCorrectiveTurn } from "./corrective.ts";
import { bestAlignment } from "./diff.ts";
import { addPiiInfo, emptyPiiInfo, removePii } from "./pii.ts";
import {
  buildModelIndex,
  containment,
  containsModelSentence,
  filterBySimilarity,
} from "./similarity.ts";

export interface Thresholds {
  /** 이 기준값 묶음의 식별자. 검사 정보에는 숫자 대신 이 값만 담아 보낸다 */
  id: string;
  /** 중복 비율이 이 값 이상이면 수정본으로 본다 */
  revisionLow: number;
  /**
   * 중복 비율이 이 값 이상이면 모델 출력을 그대로 다시 넣은 것으로 보고 버린다.
   * 긴 답변에서 숫자 하나만 고친 경우도 살리기 위해 기본값은 1.0(완전 일치)이다.
   */
  revisionHigh: number;
  /** 유사도가 이 값 이상인 문장은 버린다 */
  similarity: number;
}

/** 이보다 긴 입력은 처리하지 않는다. 사람이 한 번에 쳐서 넣는 글의 길이가 아니다. */
export const MAX_INPUT_CHARS = 50_000;
/** 수정본으로 보려면 모델 출력과 겹치는 낱말이 이만큼은 있어야 한다. "네, 고마워." 같은 짧은 답을 거른다. */
const MIN_REVISION_WORDS = 3;

// 임시 값이다. 엔진 프로토타입의 측정 결과가 나오면 고친다.
// 값을 바꾸면 id도 바꾼다. 서버는 id로 어느 기준값으로 검사했는지 안다.
export const DEFAULT_THRESHOLDS: Thresholds = {
  id: "thresholds-v1",
  revisionLow: 0.4,
  revisionHigh: 1.0,
  similarity: 0.6,
};

export interface PipelineContext {
  provider: ProviderId;
  policy: CollectionPolicy;
  consentVersion: string;
  sessionId: string;
  thresholds: Thresholds;
  now: Date;
}

function normalizeSpans(input: UserInput): InputSpan[] {
  if (!input.spans || input.spans.length === 0) {
    return [{ start: 0, length: input.text.length, source: "typed" }];
  }
  return [...input.spans].sort((x, y) => x.start - y.start);
}

/** 구간 [from, to) 안에 붙여넣은 글자(공백 제외)가 있는지. */
function hasPastedChars(text: string, spans: InputSpan[], from: number, to: number): boolean {
  for (const s of spans) {
    if (s.source !== "pasted") continue;
    const a = Math.max(from, s.start);
    const b = Math.min(to, s.start + s.length);
    if (a < b && /\S/.test(text.slice(a, b))) return true;
  }
  return false;
}

function baseRecord(
  ctx: PipelineContext,
  recordType: DataType,
  usageTag: "train" | "eval_only",
  inputSource: { typedChars: number; pastedChars: number },
  similarityCheck: SimilarityCheckInfo,
  piiRemoved: PiiRemovalInfo,
): OutboundRecord {
  return {
    recordType,
    provider: ctx.provider,
    providerClass: providerClassOf(ctx.policy, ctx.provider),
    usageTag,
    policyVersion: ctx.policy.version,
    consentVersion: ctx.consentVersion,
    sessionId: ctx.sessionId,
    inputSource,
    similarityCheck,
    piiRemoved,
    createdAt: ctx.now.toISOString(),
  };
}

function simInfo(thresholdId: string, checked: number, dropped: number): SimilarityCheckInfo {
  return {
    method: "char-3gram-containment",
    thresholdId,
    unitsChecked: checked,
    unitsDropped: dropped,
  };
}

/**
 * 사용자 입력을 처리한다.
 * @param modelTexts 같은 세션에서 이 입력보다 앞선 모델 출력들 (기기 안에만 있다)
 */
export function processUserInput(
  input: UserInput,
  modelTexts: string[],
  ctx: PipelineContext,
): OutboundRecord[] {
  // 수집 제외 사업자는 아무것도 만들지 않는다.
  if (providerClassOf(ctx.policy, ctx.provider) === "excluded") return [];
  if (input.text.length > MAX_INPUT_CHARS) return [];

  const spans = normalizeSpans(input);
  const inputSource = { typedChars: 0, pastedChars: 0 };
  for (const s of spans) {
    if (s.source === "typed") inputSource.typedChars += s.length;
    else inputSource.pastedChars += s.length;
  }

  // 직접 친 글이 없으면 만들 것이 없다.
  if (inputSource.typedChars === 0) return [];

  const index = buildModelIndex(modelTexts);
  const th = ctx.thresholds;

  // 1) 수정본인지 본다: 앞선 모델 출력을 고쳐서 다시 넣은 입력인가.
  if (modelTexts.length > 0) {
    const al = bestAlignment(modelTexts, input.text);
    if (
      al &&
      (al.ratio >= th.revisionHigh || (al.ratio >= th.revisionLow && al.ops.length === 0))
    ) {
      // 모델 출력을 그대로 다시 넣었다. 사람이 쓴 것이 없으므로 버린다.
      return [];
    }
    // 정렬 구간 안쪽을 고친 경우만 수정본이다. 인용 앞뒤에 글을 덧붙인 것은 일반 지시로 처리한다.
    if (
      al &&
      al.ratio >= th.revisionLow &&
      al.innerOps > 0 &&
      al.matchedWords >= MIN_REVISION_WORDS
    ) {
      const tag = usageTagFor(ctx.policy, ctx.provider, "edit_op");
      if (tag === "excluded") return [];
      const records: OutboundRecord[] = [];
      let checked = 0;
      let dropped = 0;
      const prepared: Array<{ op: (typeof al.ops)[number]; pii: PiiRemovalInfo }> = [];
      for (const [k, op] of al.ops.entries()) {
        if (op.newText === undefined) {
          prepared.push({ op, pii: emptyPiiInfo() });
          continue;
        }
        // 새 글에 붙여넣은 글자가 섞였으면 직접 쓴 것이라고 할 수 없으므로 연산째로 뺀다.
        const [from, to] = al.candidateRanges[k]!;
        if (hasPastedChars(input.text, spans, from, to)) continue;
        checked++;
        if (
          containment(op.newText, index) >= th.similarity ||
          containsModelSentence(op.newText, index)
        ) {
          dropped++;
          continue;
        }
        const cleaned = removePii(op.newText);
        prepared.push({ op: { ...op, newText: cleaned.text }, pii: cleaned.info });
      }
      for (const p of prepared) {
        const rec = baseRecord(
          ctx,
          "edit_op",
          tag,
          inputSource,
          simInfo(th.id, checked, dropped),
          p.pii,
        );
        rec.editOp = p.op;
        records.push(rec);
      }
      return records;
    }
  }

  // 2) 일반 지시: 타이핑한 구간만 남긴다. 붙여넣은 구간은 출처를 알 수 없으므로 뺀다.
  const typedText = spans
    .filter((s) => s.source === "typed")
    .map((s) => input.text.slice(s.start, s.start + s.length))
    .join(" ")
    .trim();
  if (!typedText) return [];

  const sim = filterBySimilarity(typedText, index, th.similarity);
  const cleaned = removePii(sim.text);
  const content = cleaned.text.trim();
  if (!content) return [];

  const recordType: DataType = isCorrectiveTurn(typedText, modelTexts[modelTexts.length - 1])
    ? "corrective_turn"
    : "instruction";
  const tag = usageTagFor(ctx.policy, ctx.provider, recordType);
  if (tag === "excluded") return [];

  const rec = baseRecord(
    ctx,
    recordType,
    tag,
    inputSource,
    simInfo(th.id, sim.unitsChecked, sim.unitsDropped),
    cleaned.info,
  );
  rec.content = content;
  return [rec];
}

/** 선택·재생성 기록에서 선호 레코드를 만든다. 답변 문자열은 받지도 담지도 않는다. */
export function processPreference(
  pref: PreferenceContent,
  modelTexts: string[],
  ctx: PipelineContext,
): OutboundRecord | null {
  const tag = usageTagFor(ctx.policy, ctx.provider, "preference");
  if (tag === "excluded") return null;
  const index = buildModelIndex(modelTexts);
  let reason: string | undefined;
  let pii = emptyPiiInfo();
  let checked = 0;
  let dropped = 0;
  if (pref.reason) {
    const sim = filterBySimilarity(pref.reason, index, ctx.thresholds.similarity);
    checked = sim.unitsChecked;
    dropped = sim.unitsDropped;
    const cleaned = removePii(sim.text);
    pii = addPiiInfo(pii, cleaned.info);
    reason = cleaned.text.trim() || undefined;
  }
  const rec = baseRecord(
    ctx,
    "preference",
    tag,
    { typedChars: pref.reason?.length ?? 0, pastedChars: 0 },
    simInfo(ctx.thresholds.id, checked, dropped),
    pii,
  );
  rec.preference = {
    chosenIndex: pref.chosenIndex,
    candidateCount: pref.candidateCount,
    regenerateCount: pref.regenerateCount,
    ...(reason ? { reason } : {}),
  };
  return rec;
}
