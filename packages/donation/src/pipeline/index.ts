// 기기 안 처리 파이프라인.
// 사용자 입력 하나를 받아, 서버로 나갈 수 있는 레코드(OutboundRecord)만 만들어 돌려준다.
// 모델 출력은 비교에만 쓰이고 제1 형식의 레코드에는 들어가지 않는다. 답변을 담는 제2 형식은
// processExchange 한 곳에서만 만들고, 조건이 하나라도 맞지 않으면 만들지 않는다.

import type { CollectionPolicy } from "../policy.ts";
import { outputRuleFor, providerClassOf, termsIdFor, usageTagFor } from "../policy.ts";
import type {
  ConsentScope,
  DataType,
  InputSpan,
  OutboundRecord,
  PiiRemovalInfo,
  PreferenceContent,
  ProviderId,
  SimilarityCheckInfo,
  UserInput,
} from "../types.ts";
import { describeContext } from "./context.ts";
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
  /** 기부를 켠 뒤 이 대화에서 몇 번째 지시인가. 주면 맥락 기술 정보를 붙인다 */
  turn?: number;
  /** 바로 앞 지시를 보낸 때 */
  previousAt?: Date | undefined;
  /** 기부자가 따로 허락한 쓰임 */
  scopes?: ConsentScope[];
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
  const termsId = termsIdFor(ctx.policy, ctx.provider);
  return {
    recordType,
    format: 1,
    ...(termsId === undefined ? {} : { termsId }),
    ...(ctx.scopes === undefined || ctx.scopes.length === 0 ? {} : { scopes: [...ctx.scopes] }),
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
  const records = buildRecords(input, modelTexts, ctx);
  if (ctx.turn === undefined || records.length === 0) return records;
  // 맥락 기술 정보는 답변을 보지 않고 사용자가 쓴 글과 시각만으로 정한다.
  const context = describeContext({
    text: input.text,
    turn: ctx.turn,
    now: ctx.now,
    previousAt: ctx.previousAt,
  });
  return records.map((record) => ({ ...record, context }));
}

function buildRecords(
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

/** 답변을 함께 보내려면 갖춰야 하는 것. 하나라도 없으면 제2 형식을 만들지 않는다. */
export interface ExchangeInput {
  input: UserInput;
  /** 이 지시에 이어진 답변 본문. 도구 실행 결과나 읽어 들인 파일 내용은 넣지 않는다 */
  answer: string;
  /** 답변을 만든 모델의 파일 요약값(SHA-256). 모델 이름만으로는 등록 모델로 보지 않는다 */
  modelDigest: string;
  /** 기부자가 답변 제공에 따로 동의했는가 */
  outputConsent: boolean;
  /** 같은 대화에서 답변을 내보내면 안 되는 서비스가 쓴 글. 겹치는 부분을 빼는 데만 쓴다 */
  disallowedModelTexts: string[];
}

/**
 * 제2 형식: 사용자가 쓴 지시와 그에 이어진 답변을 함께 담는다. 수집 정책이 이 서비스의 답변 제공을
 * 허용하고, 모델이 요약값으로 등록 모델과 일치하고, 기부자가 답변 제공에 동의한 때에만 만든다.
 * 그렇지 않으면 null이고, 호출한 쪽은 제1 형식(processUserInput)으로 처리한다.
 */
export function processExchange(
  exchange: ExchangeInput,
  ctx: PipelineContext,
): OutboundRecord | null {
  const rule = outputRuleFor(ctx.policy, ctx.provider);
  if (!rule.allowed || !exchange.outputConsent) return null;
  const model = ctx.policy.registeredModels?.find(
    (m) =>
      m.digest.toLowerCase() === exchange.modelDigest.toLowerCase() &&
      m.provider.toLowerCase() === ctx.provider.toLowerCase(),
  );
  if (model === undefined) return null;
  const { input } = exchange;
  if (input.text.length > MAX_INPUT_CHARS || exchange.answer.length > MAX_INPUT_CHARS) return null;

  const spans = normalizeSpans(input);
  const inputSource = { typedChars: 0, pastedChars: 0 };
  for (const s of spans) {
    if (s.source === "typed") inputSource.typedChars += s.length;
    else inputSource.pastedChars += s.length;
  }
  if (inputSource.typedChars === 0) return null;
  // 붙여넣은 구간은 남이 쓴 글일 수 있으므로 제2 형식에서도 뺀다.
  const typedText = spans
    .filter((s) => s.source === "typed")
    .map((s) => input.text.slice(s.start, s.start + s.length))
    .join(" ")
    .trim();

  // 답변을 내보내면 안 되는 서비스의 글이 이 답변을 거쳐 옮겨지지 않게, 양쪽에서 겹치는 부분을 뺀다.
  const index = buildModelIndex(exchange.disallowedModelTexts);
  const th = ctx.thresholds;
  const userSim = filterBySimilarity(typedText, index, th.similarity);
  const answerSim = filterBySimilarity(exchange.answer, index, th.similarity);
  const user = removePii(userSim.text);
  const answer = removePii(answerSim.text);
  const content = user.text.trim();
  const modelText = answer.text.trim();
  if (!content || !modelText) return null;

  const tag = usageTagFor(ctx.policy, ctx.provider, "instruction");
  if (tag === "excluded") return null;
  const rec = baseRecord(
    ctx,
    "instruction",
    tag,
    inputSource,
    simInfo(
      th.id,
      userSim.unitsChecked + answerSim.unitsChecked,
      userSim.unitsDropped + answerSim.unitsDropped,
    ),
    addPiiInfo(user.info, answer.info),
  );
  rec.format = 2;
  rec.termsId = model.termsId;
  rec.content = content;
  rec.modelText = modelText;
  rec.modelId = model.modelId;
  rec.recipients = rule.recipients ?? "provider-only";
  if (ctx.turn !== undefined) {
    rec.context = describeContext({
      text: input.text,
      turn: ctx.turn,
      now: ctx.now,
      previousAt: ctx.previousAt,
    });
  }
  return rec;
}
