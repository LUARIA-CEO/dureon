// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버의 규칙 (참조 구현).
// 기여 레코드, 가명 식별자, 이력 원장, 데이터셋 버전을 다룬다. 자료는 저장소 경계(storage.ts) 뒤에
// 있고, 요청 하나가 트랜잭션 하나다. 점수 가중치는 자리만 잡아 둔 값이다.

import * as NodeCrypto from "node:crypto";
import type { CollectionPolicy } from "../policy.ts";
import { outputRuleFor, usageTagFor } from "../policy.ts";
import {
  ANNOTATION_DIFFICULTIES,
  ANNOTATION_OUTCOMES,
  CONTEXT_GAPS,
  CONTEXT_LENGTHS,
  CONTEXT_MAX_TURN,
  CONTEXT_REQUESTS,
  CONTEXT_RULES,
  CONTEXT_SCRIPTS,
  PROFILE_EXPERIENCES,
  PROFILE_FIELDS,
  PROFILE_OCCUPATIONS,
} from "../types.ts";
import type {
  AnnotationContent,
  DataType,
  DonorProfile,
  OutboundRecord,
  RecipientScope,
  UsageTag,
} from "../types.ts";
import { reviewBody } from "./review.ts";
import { dependsOn, InputError } from "./storage.ts";
import type {
  AccessEntry,
  Backend,
  Delivery,
  DeliverySummary,
  DerivedKind,
  LedgerEntry,
  Lineage,
  ScoreState,
  StoredRecord,
  Tx,
  UsageStat,
  VersionManifest,
} from "./storage.ts";

export interface DerivedInput extends Lineage {
  kind: DerivedKind;
  text: string;
}

export type RecallReason = "withdrawn" | "policy" | "refined" | "terms";

/** 같은 속성 조합이나 같은 통계 조합에 이 수보다 적은 사람이 있으면 내보내지 않는다. */
export const K_ANONYMITY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const PUBLIC_GRACE_DAYS = 30;
const PUBLIC_VALID_DAYS = 180;
const MAX_DERIVED_INPUTS = 200;

const ALLOWED_KEYS = new Set([
  "recordType",
  "format",
  "termsId",
  "ref",
  "context",
  "annotation",
  "scopes",
  "modelText",
  "modelId",
  "recipients",
  "content",
  "editOp",
  "preference",
  "provider",
  "providerClass",
  "usageTag",
  "policyVersion",
  "consentVersion",
  "sessionId",
  "inputSource",
  "similarityCheck",
  "piiRemoved",
  "createdAt",
]);
const SIMILARITY_KEYS = new Set(["method", "thresholdId", "unitsChecked", "unitsDropped"]);
const TYPES: DataType[] = ["instruction", "edit_op", "preference", "corrective_turn", "annotation"];
const FORMAT2_KEYS = ["modelText", "modelId", "recipients"];
const RECIPIENTS: RecipientScope[] = ["any", "provider-only", "contracted", "research"];
const CONTEXT_LISTS: Record<string, readonly string[]> = {
  gap: CONTEXT_GAPS,
  request: CONTEXT_REQUESTS,
  length: CONTEXT_LENGTHS,
  script: CONTEXT_SCRIPTS,
};
const CONTEXT_KEYS = new Set(["rules", "turn", ...Object.keys(CONTEXT_LISTS)]);
const ANNOTATION_KEYS = new Set(["target", "outcome", "difficulty"]);
const PROFILE_LISTS = new Map<string, readonly string[]>([
  ["occupation", PROFILE_OCCUPATIONS],
  ["field", PROFILE_FIELDS],
  ["experience", PROFILE_EXPERIENCES],
]);
const DERIVED_KINDS: DerivedKind[] = ["response", "summary", "rewrite", "translation", "eval_item"];
// 자리만 잡아 둔 값. 실제 가중치는 공개하지 않는다. 표시와 파생 레코드는 점수가 없다.
const TYPE_WEIGHT: Record<StoredRecord["recordType"], number> = {
  instruction: 1,
  corrective_turn: 2,
  preference: 2,
  edit_op: 3,
  annotation: 0,
  derived: 0,
};
const STRICTNESS: Record<UsageTag, number> = { train: 0, eval_only: 1, excluded: 2 };

const sha = (s: string) => NodeCrypto.createHash("sha256").update(s).digest("hex");
const normalizeText = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= max;
const isRef = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8,64}$/.test(v);
const listed = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const strictest = (tags: UsageTag[]): UsageTag =>
  tags.reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a), "train");

/**
 * 서버가 매기는 허용 용도. 정책 표에 없는 서비스는 내려받은 표의 기본 분류와 상관없이 가장
 * 제한적인 수집 제외로 본다. 약관을 확인하지 않은 서비스다.
 */
const serverUsageTag = (policy: CollectionPolicy, provider: string, type: DataType): UsageTag =>
  policy.providers[provider.toLowerCase()] === undefined
    ? "excluded"
    : usageTagFor(policy, provider, type);

/** 이 용도로 만든 버전에 아직 실려도 되는 허용 용도인가. 학습 허용은 평가에도 쓸 수 있다. */
const allowedIn = (purpose: VersionManifest["purpose"], tag: UsageTag) =>
  tag === "train" || (purpose === "eval" && tag === "eval_only");

/** 납품용 식별자. 납품마다 salt가 달라 두 납품을 맞대어 같은 기부자나 레코드를 찾을 수 없다. */
const releaseId = (salt: string, recordId: string) =>
  NodeCrypto.createHmac("sha256", salt).update(recordId).digest("hex").slice(0, 32);

/** 띄어쓰기·대소문자·전각 문자만 다른 글을 같은 글로 본다. */
function contentKeyOf(recordType: DataType, body: NonNullable<StoredRecord["body"]>): string {
  return sha(
    JSON.stringify([
      recordType,
      body.content === undefined ? null : normalizeText(body.content),
      body.editOp ?? null,
      body.preference ?? null,
    ]),
  );
}

/** 맥락 기술 정보에는 자유롭게 쓴 글이 없다. 목록에 없는 값이나 모르는 칸이 있으면 받지 않는다. */
function contextErrors(context: unknown): string[] {
  if (typeof context !== "object" || context === null) return ["context가 올바르지 않다"];
  const c = context as Record<string, unknown>;
  const errors: string[] = [];
  for (const k of Object.keys(c)) {
    if (!CONTEXT_KEYS.has(k)) errors.push(`context에 형식에 없는 필드: ${k}`);
  }
  if (c.rules !== CONTEXT_RULES) errors.push("context.rules가 올바르지 않다");
  if (!Number.isInteger(c.turn) || Number(c.turn) < 1 || Number(c.turn) > CONTEXT_MAX_TURN) {
    errors.push("context.turn이 올바르지 않다");
  }
  for (const [k, list] of Object.entries(CONTEXT_LISTS)) {
    if (!listed(list, c[k])) errors.push(`context.${k}가 목록에 없는 값이다`);
  }
  return errors;
}

function annotationErrors(r: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const a = r.annotation as Record<string, unknown> | null | undefined;
  if (typeof a !== "object" || a === null) return ["annotation이 없다"];
  for (const k of Object.keys(a)) {
    if (!ANNOTATION_KEYS.has(k)) errors.push(`annotation에 형식에 없는 필드: ${k}`);
  }
  if (!isRef(a.target)) errors.push("annotation.target이 올바르지 않다");
  if (a.outcome !== undefined && !listed(ANNOTATION_OUTCOMES, a.outcome)) {
    errors.push("annotation.outcome이 목록에 없는 값이다");
  }
  if (a.difficulty !== undefined && !listed(ANNOTATION_DIFFICULTIES, a.difficulty)) {
    errors.push("annotation.difficulty가 목록에 없는 값이다");
  }
  if (a.outcome === undefined && a.difficulty === undefined)
    errors.push("annotation에 표시가 없다");
  for (const k of ["content", "editOp", "preference", "modelText"]) {
    if (r[k] !== undefined) errors.push(`표시에 없는 필드: ${k}`);
  }
  return errors;
}

/** 전송 형식 검사. 형식에 없는 필드가 있거나 검사 정보가 없으면 받지 않는다. */
export function validateRecord(rec: unknown): string[] {
  const errors: string[] = [];
  if (typeof rec !== "object" || rec === null) return ["레코드가 객체가 아니다"];
  const r = rec as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!ALLOWED_KEYS.has(k)) errors.push(`형식에 없는 필드: ${k}`);
  if (!TYPES.includes(r.recordType as DataType)) errors.push("recordType이 올바르지 않다");
  if (r.usageTag !== "train" && r.usageTag !== "eval_only") errors.push("usageTag가 없다");
  if (typeof r.provider !== "string" || !r.provider) errors.push("provider가 없다");
  if (typeof r.policyVersion !== "string") errors.push("policyVersion이 없다");
  if (typeof r.consentVersion !== "string" || !r.consentVersion) errors.push("동의 기록이 없다");
  const sim = r.similarityCheck as Record<string, unknown> | undefined;
  if (
    typeof sim !== "object" ||
    sim === null ||
    typeof sim.unitsChecked !== "number" ||
    typeof sim.thresholdId !== "string" ||
    !sim.thresholdId
  ) {
    errors.push("유사도 검사 정보가 없다");
  } else {
    // 기준값은 식별자로만 받는다. 숫자가 실려 오면 형식에 맞지 않는 레코드다.
    for (const k of Object.keys(sim)) {
      if (!SIMILARITY_KEYS.has(k)) errors.push(`검사 정보에 형식에 없는 필드: ${k}`);
    }
  }
  if (!r.piiRemoved) errors.push("개인정보 제거 기록이 없다");
  const t = r.recordType;
  if (
    (t === "instruction" || t === "corrective_turn") &&
    (typeof r.content !== "string" || !r.content)
  ) {
    errors.push("content가 없다");
  }
  if (t === "edit_op" && typeof r.editOp !== "object") errors.push("editOp가 없다");
  if (t === "preference" && typeof r.preference !== "object") errors.push("preference가 없다");
  if (r.format !== undefined && r.format !== 1 && r.format !== 2) {
    errors.push("format이 올바르지 않다");
  }
  if (r.format === 2) {
    if (typeof r.modelText !== "string" || !r.modelText) errors.push("modelText가 없다");
    if (!isText(r.modelId, 200)) errors.push("modelId가 없다");
    if (r.termsId === undefined) errors.push("termsId가 없다");
    if (r.recipients !== undefined && !listed(RECIPIENTS, r.recipients)) {
      errors.push("recipients가 올바르지 않다");
    }
  } else {
    // 낡았거나 손댄 클라이언트가 답변을 실어 보내도 제1 형식으로는 저장되지 않게 한다.
    for (const k of FORMAT2_KEYS) if (r[k] !== undefined) errors.push(`제1 형식에 없는 필드: ${k}`);
  }
  if (r.termsId !== undefined && !isText(r.termsId, 80)) errors.push("termsId가 올바르지 않다");
  if (r.ref !== undefined && !isRef(r.ref)) errors.push("ref가 올바르지 않다");
  if (
    r.scopes !== undefined &&
    !(Array.isArray(r.scopes) && r.scopes.every((s) => s === "derive" || s === "public"))
  ) {
    errors.push("scopes가 올바르지 않다");
  }
  if (r.context !== undefined) errors.push(...contextErrors(r.context));
  if (t === "annotation") errors.push(...annotationErrors(r));
  else if (r.annotation !== undefined) errors.push("annotation은 표시 레코드에만 쓴다");
  return errors;
}

const RELEASE_NOTES = [
  "content, editOp, preference는 사람이 입력창에 직접 쓴 글과 수정이다. 붙여넣은 글은 기부자 기기에서 뺐다.",
  "AI 답변은 modelText 칸에만 있다. 답변을 내보내도 된다고 이용 조건을 확인한 모델의 답변 가운데 누구에게나 줄 수 있는 것만 담았다.",
  "derived가 true인 줄은 사람이 쓴 글이 아니라, 파생에 동의한 글을 입력으로 수집 서버가 등록 모델로 만든 글이다.",
  "개인정보는 기부자 기기에서 형식으로 알아볼 수 있는 것을 가렸고, 수집 서버가 받을 때와 이 버전을 만들 때 같은 방식으로 다시 가렸다. 라벨 없는 이름처럼 형식이 없는 것은 남을 수 있다.",
  "id는 이 묶음에서만 쓰는 값이다. 기부자 식별자와 수집 서버의 레코드 식별자는 들어 있지 않다.",
  `donor는 기부자가 스스로 밝힌 속성이다. 이 묶음에서 같은 조합을 가진 사람이 ${K_ANONYMITY}명 미만이면 더 넓은 값으로 바꾸거나 뺐다.`,
  "usageTag가 eval_only인 레코드는 평가에만 쓴다.",
];
const DELIVERY_NOTES = [
  "기부자가 철회하거나 수집 정책이 바뀌어 더 쓸 수 없게 되거나, 넘긴 뒤에 수집 서버가 더 가린 것이 생기면 회수 목록의 ids에 id가 실린다. 받은 곳은 그 레코드를 지우고, 지운 뒤 만든 모델부터 쓰지 않는다.",
  "수집 정책이 바뀌어 평가에만 쓸 수 있게 된 레코드는 회수 목록의 trainingStopped에 실린다. 받은 곳은 그 레코드를 학습에 쓰지 않는다.",
  "답변의 이용 조건이 끝난 레코드는 회수 목록의 modelTextOnly에 실린다. 받은 곳은 그 레코드의 modelText만 지운다. 항목별 사유는 reasons에 있다.",
];
const PUBLIC_NOTES = [
  "공개를 따로 허락한 기부자의 글 가운데, 받은 뒤 유예 기간이 지나도록 철회되지 않은 것만 담았다.",
  "쓰는 사람은 recallPath의 회수 목록을 주기적으로 확인해 ids에 실린 레코드를 지우고, expiresAt이 지났거나 superseded가 true이면 새 버전으로 바꿔 쓴다.",
];

/** 사람이 쓴 요청이 실리는 유형. 표시와 파생 레코드는 요청이 아니다. */
const REQUEST_TYPES: DataType[] = ["instruction", "edit_op", "preference", "corrective_turn"];

type Pending = Omit<LedgerEntry, "seq" | "prevHash" | "hash">;

/** 트랜잭션 하나 안에서 도는 규칙. 레코드를 고치면 putRecord로 다시 넣는다. */
class Rules {
  private readonly tx: Tx;
  private readonly backend: Backend;
  private readonly pending: Pending[] = [];

  constructor(tx: Tx, backend: Backend) {
    this.tx = tx;
    this.backend = backend;
  }

  /** 이력 원장에 적을 줄을 모아 둔다. 내용과 계정 정보는 적지 않는다. */
  private log(e: Pending): void {
    this.pending.push(e);
  }

  /** 모아 둔 줄을 원장에 잇는다. 추가만 하고, 각 줄은 직전 줄의 해시를 담는다. */
  async flushLedger(): Promise<void> {
    if (this.pending.length === 0) return;
    const tail = await this.tx.ledgerTail();
    let seq = tail?.seq ?? 0;
    let prevHash = tail?.hash ?? "0".repeat(64);
    const entries = this.pending.splice(0).map((e) => {
      const base = { seq: ++seq, ...e, prevHash };
      const entry: LedgerEntry = { ...base, hash: sha(JSON.stringify(base)) };
      prevHash = entry.hash;
      return entry;
    });
    await this.tx.appendLedger(entries);
  }

  ledger(): Promise<LedgerEntry[]> {
    return this.tx.ledger();
  }

  /** 원장의 해시 사슬이 이어져 있는지 확인한다. */
  async verifyLedger(): Promise<boolean> {
    let prev = "0".repeat(64);
    for (const e of await this.tx.ledger()) {
      const { hash, ...base } = e;
      if (e.prevHash !== prev || sha(JSON.stringify(base)) !== hash) return false;
      prev = hash;
    }
    return true;
  }

  /** 조회와 철회는 가명 식별자를 새로 만들지 않는다. 처음 보는 키면 가진 레코드가 없다. */
  private knownPseudonym(donorKey: string): Promise<string | undefined> {
    return this.tx.pseudonym(sha(donorKey));
  }

  private async pseudonymFor(donorKey: string): Promise<string> {
    const key = sha(donorKey);
    const known = await this.tx.pseudonym(key);
    if (known !== undefined) return known;
    const pseudonym = NodeCrypto.randomBytes(16).toString("hex");
    await this.tx.putPseudonym(key, pseudonym);
    return pseudonym;
  }

  private async byId(recordIds: readonly string[]): Promise<Map<string, StoredRecord>> {
    return new Map((await this.tx.records({ ids: recordIds })).map((r) => [r.recordId, r]));
  }

  policy(): Promise<CollectionPolicy | undefined> {
    return this.tx.policy();
  }

  /** 관리자가 넣은 정책 표를 앞으로 받을 때 쓰게 둔다. 형식이 깨진 표는 받지 않는다. */
  async setPolicy(policy: CollectionPolicy): Promise<void> {
    const table = (value: unknown) => typeof value === "object" && value !== null;
    if (
      typeof policy.version !== "string" ||
      typeof policy.defaultClass !== "string" ||
      !table(policy.providers) ||
      !table(policy.classes)
    ) {
      throw new InputError("정책 표가 올바르지 않다");
    }
    await this.tx.putPolicy(policy);
  }

  /** 기여 레코드를 받는다. */
  async receive(
    donorKey: string,
    records: unknown[],
    policy: CollectionPolicy,
    now: Date,
  ): Promise<
    Array<{
      accepted: boolean;
      recordId?: string;
      reason?: string;
      review?: "passed" | "refined";
    }>
  > {
    const pseudonym = await this.pseudonymFor(donorKey);
    const results = [];
    // 한 묶음 안에서도 앞 레코드가 뒤 레코드의 중복 판정과 표시 대상이 되므로 차례로 받는다.
    for (const raw of records) results.push(await this.receiveOne(pseudonym, raw, policy, now));
    return results;
  }

  private async receiveOne(pseudonym: string, raw: unknown, policy: CollectionPolicy, now: Date) {
    const errors = validateRecord(raw);
    if (errors.length) return { accepted: false, reason: errors.join("; ") };
    const r = raw as OutboundRecord;
    // 서버의 정책 표로 다시 판정하고, 더 제한적인 쪽을 따른다.
    const serverTag = serverUsageTag(policy, r.provider, r.recordType);
    if (serverTag === "excluded") return { accepted: false, reason: "수집 제외 사업자" };
    const usageTag: UsageTag =
      serverTag === "eval_only" || r.usageTag === "eval_only" ? "eval_only" : "train";
    const output = outputRuleFor(policy, r.provider);
    if (r.format === 2) {
      // 답변은 서버의 정책 표가 허용하고, 같은 서비스·이용 조건으로 등록된 모델의 것만 받는다.
      const provider = r.provider.toLowerCase();
      const registered = policy.registeredModels?.some(
        (m) =>
          m.modelId === r.modelId &&
          m.provider.toLowerCase() === provider &&
          m.termsId === r.termsId,
      );
      if (!output.allowed || !registered || (await this.tx.endedTerms()).has(r.termsId ?? "")) {
        return { accepted: false, reason: "답변을 받을 수 없는 서비스" };
      }
    }
    let annotates: string | undefined;
    if (r.recordType === "annotation") {
      const target = r.annotation?.target;
      const mine = target === undefined ? [] : await this.tx.records({ pseudonym, ref: target });
      annotates = mine.find((t) => !t.withdrawnAt && t.annotates === undefined)?.recordId;
      if (annotates === undefined) return { accepted: false, reason: "가리키는 레코드가 없다" };
    }
    // 기기에서 거른 글을 서버가 한 번 더 검수한다. 저장되는 것은 검수를 지난 내용뿐이다.
    const review = reviewBody({
      content: r.content,
      editOp: r.editOp,
      preference: r.preference,
      ...(r.format === 2 ? { modelText: r.modelText } : {}),
      ...(r.annotation === undefined ? {} : { annotation: r.annotation }),
    });
    if (!review.ok) return { accepted: false, reason: review.reason };
    const body = review.body;
    // 같은 글을 두 사람이 보내도 각자의 레코드가 되게 가명 식별자를 함께 넣는다.
    const recordId = sha(JSON.stringify([pseudonym, r.recordType, r.provider, body]));
    if ((await this.byId([recordId])).has(recordId)) {
      return { accepted: false, recordId, reason: "duplicate" };
    }
    let duplicateOf: string | undefined;
    if (annotates === undefined) {
      // 남이 먼저 보낸 글을 그대로 다시 보내면 받기는 하되 점수와 데이터셋에서 뺀다.
      const contentKey = contentKeyOf(r.recordType, body);
      const ownerId = await this.tx.contentOwner(contentKey);
      const first = ownerId === undefined ? undefined : (await this.byId([ownerId])).get(ownerId);
      duplicateOf = first && !first.withdrawnAt ? first.recordId : undefined;
      if (duplicateOf === undefined) await this.tx.putContentOwner(contentKey, recordId);
    }
    const stored: StoredRecord = {
      recordId,
      pseudonym,
      recordType: r.recordType,
      provider: r.provider,
      usageTag,
      policyVersion: policy.version,
      consentVersion: r.consentVersion,
      body,
      scoreState: "provisional",
      score: duplicateOf === undefined ? TYPE_WEIGHT[r.recordType] : 0,
      receivedAt: now.toISOString(),
      ...(duplicateOf === undefined ? {} : { duplicateOf }),
      reviewedAt: now.toISOString(),
      ...(review.refined ? { refinedAt: now.toISOString() } : {}),
    };
    if (r.format !== undefined) stored.format = r.format;
    if (r.termsId !== undefined) stored.termsId = r.termsId;
    if (r.ref !== undefined) stored.ref = r.ref;
    if (r.context !== undefined) stored.context = r.context;
    if (isText(r.sessionId, 80)) stored.sessionId = r.sessionId;
    if (r.scopes?.length) stored.scopes = [...new Set(r.scopes)];
    if (annotates !== undefined) stored.annotates = annotates;
    if (r.format === 2 && r.modelId !== undefined) {
      stored.modelId = r.modelId;
      // 받을 수 있는 곳은 서버의 정책 표가 정하고, 기기가 더 좁게 적어 보냈으면 그쪽을 따른다.
      const scope = output.recipients ?? "provider-only";
      stored.recipients = scope === "any" ? (r.recipients ?? scope) : scope;
    }
    await this.tx.putRecord(stored);
    this.log({ pseudonym, event: "received", at: now.toISOString(), recordId });
    if (review.refined) {
      this.log({ pseudonym, event: "refined", at: now.toISOString(), recordId });
    }
    return {
      accepted: true,
      recordId,
      review: review.refined ? ("refined" as const) : ("passed" as const),
    };
  }

  /**
   * 데이터셋 버전을 만든다. 학습용에는 학습 허용 레코드만, 평가용에는 평가 한정 레코드만 넣는다.
   * 공개용에는 학습 허용이고 공개를 따로 허락했으며 받은 지 유예 기간이 지난 레코드만 넣는다.
   * 점수는 버전 목록에 처음 실릴 때 한 번 확정된다.
   */
  async buildVersion(
    purpose: VersionManifest["purpose"],
    now: Date,
    opts: { graceDays?: number } = {},
  ): Promise<VersionManifest> {
    const wanted: UsageTag = purpose === "eval" ? "eval_only" : "train";
    const now_ = now.toISOString();
    // 유예 기간은 공개되기 전에 기부자가 철회할 시간이다.
    const publicBefore = new Date(
      now.getTime() - (opts.graceDays ?? PUBLIC_GRACE_DAYS) * DAY_MS,
    ).toISOString();
    const candidates = (await this.tx.records({ active: true, usageTag: wanted }))
      .filter((r) => r.body && r.duplicateOf === undefined && r.annotates === undefined)
      .filter(
        (r) =>
          purpose !== "public" ||
          (r.scopes?.includes("public") === true && r.receivedAt <= publicBefore),
      );
    const kept = new Map(
      candidates.filter((r) => this.verify(r, now_)).map((r) => [r.recordId, r]),
    );
    const recordIds = [...kept.keys()].sort();
    const sameKind = await this.tx.versionIds(purpose);
    const previousId = sameKind.at(-1);
    const previous = previousId === undefined ? undefined : await this.tx.version(previousId);
    const versionId = `${purpose}-${sameKind.length + 1}`;
    const manifest: VersionManifest = {
      versionId,
      purpose,
      createdAt: now_,
      previousVersionId: previous?.versionId ?? null,
      recordIds,
      digest: sha(recordIds.join("\n")),
      excluded: previous ? previous.recordIds.filter((id) => !kept.has(id)) : [],
    };
    let publicSalt: string | undefined;
    if (purpose === "public") {
      manifest.expiresAt = new Date(now.getTime() + PUBLIC_VALID_DAYS * DAY_MS).toISOString();
      manifest.recallPath = `/v1/public/recall/${versionId}`;
      publicSalt = NodeCrypto.randomBytes(32).toString("hex");
    }
    for (const id of recordIds) {
      const r = kept.get(id)!;
      if (r.scoreState === "provisional") {
        r.scoreState = "confirmed";
        r.confirmedIn = versionId;
        this.log({
          pseudonym: r.pseudonym,
          event: "included_confirmed",
          at: now_,
          recordId: id,
          versionId,
        });
      } else {
        this.log({ pseudonym: r.pseudonym, event: "included", at: now_, recordId: id, versionId });
      }
    }
    // 검증은 실리지 않은 레코드에도 검수한 때와 보류 상태를 남긴다.
    for (const r of candidates) await this.tx.putRecord(r);
    const left = await this.byId(manifest.excluded);
    for (const id of manifest.excluded) {
      const pseudonym = left.get(id)!.pseudonym;
      this.log({ pseudonym, event: "excluded", at: now_, recordId: id, versionId });
    }
    await this.tx.putVersion(manifest, publicSalt);
    return manifest;
  }

  /**
   * 데이터셋 버전에 넣기 전의 검증. 받은 뒤에 규칙이 나아졌을 수 있으므로 지금의 규칙으로 다시
   * 검수한다. 더 가릴 것이 있으면 가린 내용으로 바꾸고, 남는 글이 없으면 이번 버전에서 뺀다.
   */
  private verify(r: StoredRecord, at: string): boolean {
    const review = reviewBody(r.body!);
    r.reviewedAt = at;
    if (!review.ok) {
      if (r.scoreState === "provisional") {
        r.scoreState = "held";
        this.log({ pseudonym: r.pseudonym, event: "held", at, recordId: r.recordId });
      }
      return false;
    }
    if (review.refined) {
      r.body = review.body;
      r.refinedAt = at;
      this.log({ pseudonym: r.pseudonym, event: "refined", at, recordId: r.recordId });
    }
    if (r.scoreState === "held") r.scoreState = "provisional";
    return true;
  }

  /**
   * 레코드의 내용을 지우고 점수 상태를 갱신한다. 그 레코드에 붙은 표시와 그 레코드를 입력으로 한
   * 파생 레코드도 계보를 따라 한 단계씩 함께 지운다. endedTermsId를 주면 기부자의 철회가 아니라
   * 이용 조건이 끝나서 빼는 것이다. 지운 글은 해시도 남기지 않는다. 짧은 글은 해시만으로도
   * 그 글이 있었는지 맞춰 볼 수 있기 때문이다.
   */
  private async erase(
    roots: StoredRecord[],
    at: string,
    endedTermsId?: string,
    cause: "withdraw_requested" | "retention_expired" = "withdraw_requested",
  ): Promise<StoredRecord[]> {
    const erased: StoredRecord[] = [];
    let level = roots;
    for (let depth = 0; level.length > 0; depth++) {
      const followed: string[] = [];
      for (const r of level) {
        const { pseudonym, recordId } = r;
        if (r.withdrawnAt) {
          // 이용 조건 때문에 빠졌던 파생도 그 입력이 철회되면 철회로 회수한다.
          if (endedTermsId !== undefined || r.endedTermsId === undefined) continue;
          delete r.endedTermsId;
        } else {
          if (endedTermsId !== undefined) {
            r.endedTermsId = endedTermsId;
            this.log({ pseudonym, event: "terms_ended", at, recordId, termsId: endedTermsId });
          } else if (depth === 0) {
            this.log({ pseudonym, event: cause, at, recordId });
          }
          r.withdrawnAt = at;
          r.body = null;
          this.log({ pseudonym, event: "content_deleted", at, recordId });
          if (r.scoreState === "provisional" || r.scoreState === "held") {
            r.scoreState = "cancelled";
            this.log({ pseudonym, event: "score_cancelled", at, recordId });
          } else if (r.scoreState === "confirmed") {
            r.scoreState = "adjusted";
            this.log({ pseudonym, event: "score_adjusted", at, recordId });
          }
          erased.push(r);
        }
        await this.tx.putRecord(r);
        followed.push(recordId);
      }
      // 두 입력에 함께 기대는 레코드는 두 번 나오지만, 두 번째에는 이미 지워져 있어 건너뛴다.
      const dependents = await this.tx.records({ dependsOn: followed });
      level = followed.flatMap((id) => dependents.filter((d) => dependsOn(d).includes(id)));
    }
    const erasedIds = erased.map((r) => r.recordId);
    await this.promoteDuplicatesOf(erasedIds);
    await this.tx.dropContent(erasedIds);
    return erased;
  }

  /** 보유 기간이 지난 레코드를 철회와 같은 방식으로 지운다. 지운 레코드의 수를 돌려준다. */
  async expire(now: Date, retentionDays: number): Promise<number> {
    const receivedBefore = new Date(now.getTime() - retentionDays * DAY_MS).toISOString();
    const due = await this.tx.records({ active: true, receivedBefore });
    const erased = await this.erase(due, now.toISOString(), undefined, "retention_expired");
    return erased.length;
  }

  /**
   * 철회. 내용을 지우고 점수 상태를 갱신한다. 다음 버전부터 빠지고 제외 목록에 실린다.
   * 전부 철회하면 기여자 속성 정보도 지운다.
   */
  async withdraw(donorKey: string, recordIds: string[] | "all", now: Date): Promise<string[]> {
    const pseudonym = await this.knownPseudonym(donorKey);
    if (pseudonym === undefined) return [];
    const targets = await this.tx.records({
      pseudonym,
      active: true,
      ...(recordIds === "all" ? {} : { ids: recordIds }),
    });
    const erased = await this.erase(targets, now.toISOString());
    if (recordIds === "all") await this.tx.putProfile(pseudonym, undefined);
    // 함께 빠진 파생 레코드는 기부자의 레코드가 아니므로 답에 넣지 않는다.
    return erased.filter((r) => r.pseudonym === pseudonym).map((r) => r.recordId);
  }

  /**
   * 철회된 원본을 가리키던 레코드 가운데 가장 먼저 받은 하나만 새 원본으로 올리고 점수를 다시
   * 매긴다. 나머지는 새 원본을 가리키게 해서 같은 글이 한 버전에 두 번 실리지 않게 한다.
   */
  async promoteDuplicatesOf(withdrawnIds: readonly string[]): Promise<void> {
    if (withdrawnIds.length === 0) return;
    const byOriginal = new Map<string, StoredRecord[]>();
    for (const r of await this.tx.records({ active: true, duplicateOf: withdrawnIds })) {
      byOriginal.set(r.duplicateOf!, [...(byOriginal.get(r.duplicateOf!) ?? []), r]);
    }
    for (const [originalId, copies] of byOriginal) {
      copies.sort(
        (a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.recordId.localeCompare(b.recordId),
      );
      const [next, ...rest] = copies;
      delete next!.duplicateOf;
      next!.score = TYPE_WEIGHT[next!.recordType];
      for (const r of rest) r.duplicateOf = next!.recordId;
      for (const r of copies) await this.tx.putRecord(r);
      await this.tx.moveContent(originalId, next!.recordId);
    }
  }

  /** 수집 정책이 바뀌면 저장된 레코드의 허용 용도를 다시 정한다. 바뀐 레코드의 식별자를 돌려준다. */
  async applyPolicy(policy: CollectionPolicy, now: Date): Promise<string[]> {
    const changed: string[] = [];
    const retag = async (r: StoredRecord, tag: UsageTag) => {
      r.usageTag = tag;
      r.policyVersion = policy.version;
      await this.tx.putRecord(r);
      changed.push(r.recordId);
      this.log({
        pseudonym: r.pseudonym,
        event: "usage_changed",
        at: now.toISOString(),
        recordId: r.recordId,
      });
    };
    // 기부받은 레코드의 허용 용도는 서비스와 유형으로 정해지므로, 바뀌는 조합의 레코드만 읽는다.
    for (const { provider, recordType, usageTag } of await this.tx.usageGroups()) {
      if (recordType === "derived") continue;
      const tag = serverUsageTag(policy, provider, recordType);
      if (tag === usageTag) continue;
      const group = await this.tx.records({ active: true, provider, recordType, usageTag });
      for (const r of group) await retag(r, tag);
    }
    // 파생 레코드는 입력보다 뒤에 저장되므로, 받은 차례로 보면 입력의 새 허용 용도가 먼저 정해진다.
    for (const r of await this.tx.records({ active: true, recordType: "derived" })) {
      const inputs = await this.byId(r.lineage?.inputs ?? []);
      const tag = strictest(
        (r.lineage?.inputs ?? []).map((id) => inputs.get(id)?.usageTag ?? "excluded"),
      );
      if (tag !== r.usageTag) await retag(r, tag);
    }
    return changed;
  }

  /**
   * 파생 레코드를 넣는다. 서버가 등록 모델로 만든 글이고 점수가 없다. 입력은 모두 철회되지 않았고
   * 파생을 허락한 레코드여야 한다. 계보를 남겨, 입력이 철회되면 따라서 빠지게 한다.
   */
  async addDerived(
    input: DerivedInput,
    now: Date,
  ): Promise<{ recordId: string; usageTag: UsageTag }> {
    const { inputs, kind, text, modelId, termsId, promptVersion } = input;
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_DERIVED_INPUTS) {
      throw new InputError("inputs가 없다");
    }
    if (!DERIVED_KINDS.includes(kind)) throw new InputError("kind가 올바르지 않다");
    if (typeof text !== "string" || !text.trim()) throw new InputError("text가 없다");
    if (!isText(modelId, 200) || !isText(termsId, 80) || !isText(promptVersion, 80)) {
      throw new InputError("modelId, termsId, promptVersion이 있어야 한다");
    }
    if ((await this.tx.endedTerms()).has(termsId)) {
      throw new InputError(`효력을 잃은 이용 조건: ${termsId}`);
    }
    const stored = await this.byId(inputs.map(String));
    const sources = inputs.map((id) => {
      const r = stored.get(String(id));
      if (!r || r.withdrawnAt || !r.body) throw new InputError(`없거나 철회된 입력: ${String(id)}`);
      if (!r.scopes?.includes("derive")) {
        throw new InputError(`파생을 허락하지 않은 입력: ${r.recordId}`);
      }
      return r;
    });
    const review = reviewBody({ modelText: text });
    if (!review.ok) throw new InputError(review.reason);
    const lineage: Lineage = {
      inputs: sources.map((r) => r.recordId),
      modelId,
      termsId,
      promptVersion,
    };
    const recordId = sha(JSON.stringify(["derived", kind, lineage, review.body]));
    if ((await this.byId([recordId])).has(recordId)) throw new InputError("이미 있는 파생 레코드");
    const at = now.toISOString();
    // 파생 레코드의 허용 용도는 입력들 가운데 가장 제한적인 값이다.
    const usageTag = strictest(sources.map((r) => r.usageTag));
    await this.tx.putRecord({
      recordId,
      pseudonym: "",
      recordType: "derived",
      provider: "derived",
      usageTag,
      policyVersion: sources[0]!.policyVersion,
      consentVersion: sources[0]!.consentVersion,
      body: review.body,
      scoreState: "provisional",
      score: 0,
      receivedAt: at,
      reviewedAt: at,
      // 모든 입력이 허락한 쓰임만 물려받는다.
      scopes: (["derive", "public"] as const).filter((s) =>
        sources.every((r) => r.scopes?.includes(s)),
      ),
      modelId,
      kind,
      lineage,
    });
    this.log({ pseudonym: "", event: "derived_created", at, recordId, lineage });
    return { recordId, usageTag };
  }

  /** 같은 세션 연결 식별자로 온, 사람이 쓴 글이 있는 레코드를 순번대로 돌려준다. */
  async utterances(sessionId: string): Promise<StoredRecord[]> {
    const turnOf = (r: StoredRecord) => r.context?.turn ?? CONTEXT_MAX_TURN + 1;
    return (await this.tx.records({ sessionId, active: true }))
      .filter((r) => r.body?.content !== undefined)
      .sort((a, b) => turnOf(a) - turnOf(b) || a.receivedAt.localeCompare(b.receivedAt));
  }

  /**
   * 이용 조건이 바뀌거나 효력을 잃었다. 그 조건으로 받은 답변을 지우고 레코드를 제1 형식으로
   * 낮춘다. 사람이 쓴 글은 남고, 기여자 탓이 아니므로 점수는 그대로다. 그 조건이 계보에 있는 파생
   * 레코드는 통째로 뺀다. 답변이 없는 제1 형식 레코드는 회수할 것이 없어 건드리지 않는다.
   */
  async endTerms(
    termsId: string,
    opts: { keepDelivered: boolean },
    now: Date,
  ): Promise<{ outputStopped: string[]; removed: string[] }> {
    const at = now.toISOString();
    await this.tx.putEndedTerms(termsId, { endedAt: at, keepDelivered: opts.keepDelivered });
    const outputStopped: string[] = [];
    for (const r of await this.tx.records({ active: true, termsId })) {
      if (!r.body || r.lineage?.termsId === termsId || r.format !== 2) continue;
      const { modelText: _modelText, ...written } = r.body;
      r.body = written;
      r.format = 1;
      r.outputStoppedAt = at;
      await this.tx.putRecord(r);
      outputStopped.push(r.recordId);
      this.log({
        pseudonym: r.pseudonym,
        event: "terms_ended",
        at,
        recordId: r.recordId,
        termsId,
      });
    }
    const derived = (await this.tx.records({ active: true, lineageTermsId: termsId })).filter(
      (r) => r.body,
    );
    const removed = (await this.erase(derived, at, termsId)).map((r) => r.recordId);
    return { outputStopped, removed };
  }

  /** 기여자 속성 정보를 저장한다. 선택 사항이고 목록에서 고른 값뿐이다. 비우면 지운다. */
  async setProfile(donorKey: string, profile: unknown): Promise<void> {
    if (typeof profile !== "object" || Array.isArray(profile)) {
      throw new InputError("profile이 올바르지 않다");
    }
    const given = (profile ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(given)) {
      if (!listed(PROFILE_LISTS.get(k) ?? [], v)) {
        throw new InputError(`profile.${k}가 목록에 없는 값이다`);
      }
    }
    const pseudonym = await this.pseudonymFor(donorKey);
    const empty = Object.keys(given).length === 0;
    await this.tx.putProfile(pseudonym, empty ? undefined : (given as DonorProfile));
  }

  async profile(donorKey: string): Promise<DonorProfile | undefined> {
    const pseudonym = await this.knownPseudonym(donorKey);
    return pseudonym === undefined
      ? undefined
      : (await this.tx.profiles([pseudonym])).get(pseudonym);
  }

  /**
   * 한 묶음에 붙일 기여자 속성. 그 묶음에 레코드가 실리는 사람들 가운데 같은 조합을 가진 사람이
   * K_ANONYMITY명 미만이면 경력, 분야, 직업 순으로 하나씩 빼며 다시 센다. 끝까지 모자라면 붙이지
   * 않는다. 이미 정해진 사람은 정해진 값으로만 세므로, 내보내는 조합마다 그 수 이상이 된다.
   */
  private async donorAttributes(pseudonyms: Set<string>): Promise<Map<string, DonorProfile>> {
    const pending = await this.tx.profiles([...pseudonyms]);
    const settled = new Map<string, DonorProfile>();
    const keyOf = (p: DonorProfile) =>
      JSON.stringify([p.occupation ?? null, p.field ?? null, p.experience ?? null]);
    for (const drop of [undefined, "experience", "field", "occupation"] as const) {
      const counts = new Map<string, number>();
      for (const profile of pending.values()) if (drop !== undefined) delete profile[drop];
      for (const profile of [...settled.values(), ...pending.values()]) {
        counts.set(keyOf(profile), (counts.get(keyOf(profile)) ?? 0) + 1);
      }
      for (const [pseudonym, profile] of pending) {
        if (Object.keys(profile).length === 0) pending.delete(pseudonym);
        else if ((counts.get(keyOf(profile)) ?? 0) >= K_ANONYMITY) {
          settled.set(pseudonym, profile);
          pending.delete(pseudonym);
        }
      }
    }
    return settled;
  }

  /** 기부자 본인에게 보여 줄 집계. */
  async summary(donorKey: string): Promise<{
    records: number;
    provisional: number;
    confirmed: number;
    versions: string[];
  }> {
    const pseudonym = await this.knownPseudonym(donorKey);
    const mine = pseudonym === undefined ? [] : await this.tx.records({ pseudonym });
    return {
      records: mine.filter((r) => !r.withdrawnAt).length,
      provisional: mine
        .filter((r) => r.scoreState === "provisional")
        .reduce((s, r) => s + r.score, 0),
      confirmed: mine.filter((r) => r.scoreState === "confirmed").reduce((s, r) => s + r.score, 0),
      versions: [...new Set(mine.map((r) => r.confirmedIn).filter((v): v is string => !!v))],
    };
  }

  /** 기부자 본인이 보낸 레코드의 상태. 남의 레코드와 없는 레코드는 답에서 빠진다. */
  async status(
    donorKey: string,
    recordIds: string[],
  ): Promise<
    Array<{ recordId: string; state: ScoreState; versionId?: string; outputStopped?: true }>
  > {
    const pseudonym = await this.knownPseudonym(donorKey);
    if (pseudonym === undefined) return [];
    const mine = new Map(
      (await this.tx.records({ ids: recordIds, pseudonym })).map((r) => [r.recordId, r]),
    );
    return recordIds.flatMap((id) => {
      const r = mine.get(id);
      if (!r) return [];
      return [
        {
          recordId: id,
          state: r.scoreState,
          ...(r.confirmedIn === undefined ? {} : { versionId: r.confirmedIn }),
          // 이용 조건이 바뀌어 답변 부분의 제공이 멈췄다. 사람이 쓴 글은 그대로다.
          ...(r.outputStoppedAt === undefined ? {} : { outputStopped: true as const }),
        },
      ];
    });
  }

  /**
   * 이용 양상 통계. 철회되지 않은 기여를 서비스, 요청 유형, 받은 달로 묶어 수만 센다. 내용은 싣지
   * 않고, 기부자가 K_ANONYMITY명 미만인 조합은 뺀다. 표시와 파생 레코드는 요청이 아니라 세지 않는다.
   */
  async usageStats(): Promise<UsageStat[]> {
    return (await this.tx.usageCounts(REQUEST_TYPES))
      .filter((group) => group.donors >= K_ANONYMITY)
      .map(({ provider, request, month, records, donors }) => ({
        provider,
        request,
        month,
        records,
        donors,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }

  versions(): Promise<VersionManifest[]> {
    return this.tx.versions();
  }

  /**
   * 데이터셋 버전 하나를 넘길 파일로 쓴다. 가명 식별자, 레코드 식별자, 받은 날짜는 넣지 않고 받은
   * 달만 넣는다. 이미 철회된 레코드와 허용 용도가 바뀌어 이 버전에 맞지 않게 된 레코드는 뺀다.
   */
  private async release(
    version: VersionManifest,
    salt: string,
    folder: readonly string[],
    head: Record<string, unknown>,
    notes: string[],
  ): Promise<{ recordIds: string[]; dataPath: string; datasheetPath: string }> {
    const stored = await this.byId(version.recordIds);
    const kept: StoredRecord[] = [];
    let withdrawn = 0;
    let usageChanged = 0;
    for (const id of version.recordIds) {
      const r = stored.get(id);
      if (!r || r.withdrawnAt || !r.body) withdrawn++;
      else if (!allowedIn(version.purpose, r.usageTag)) usageChanged++;
      else kept.push(r);
    }
    const included = new Set(kept.map((r) => r.recordId));
    // 표시는 가리키는 레코드가 실릴 때만, 그 표시도 이 버전의 용도와 공개 범위에 맞을 때만 딸려 간다.
    const marks = new Map<string, Omit<AnnotationContent, "target">>();
    for (const a of await this.tx.records({ dependsOn: [...included] })) {
      if (a.annotates === undefined || !included.has(a.annotates) || !a.body?.annotation) continue;
      if (!allowedIn(version.purpose, a.usageTag)) continue;
      if (version.purpose === "public" && !a.scopes?.includes("public")) continue;
      const { target: _target, ...mark } = a.body.annotation;
      marks.set(a.annotates, { ...marks.get(a.annotates), ...mark });
    }
    const donors = await this.donorAttributes(new Set(kept.map((r) => r.pseudonym)));
    const count = (map: Record<string, number>, key: string) => (map[key] = (map[key] ?? 0) + 1);
    const byType: Record<string, number> = {};
    const byProvider: Record<string, number> = {};
    const byMonth: Record<string, number> = {};
    const byConsent: Record<string, number> = {};
    const byPolicy: Record<string, number> = {};
    const lines = kept.map((r) => {
      const month = r.receivedAt.slice(0, 7);
      count(byType, r.recordType);
      count(byProvider, r.provider);
      count(byMonth, month);
      count(byConsent, r.consentVersion);
      count(byPolicy, r.policyVersion);
      const { modelText, ...written } = r.body ?? {};
      // 받는 곳이 답변을 받을 수 있는 범위에 드는지 여기서는 확인할 수 없다. 그래서 기부자가 보낸
      // 답변은 누구에게나 줄 수 있는 것만 싣는다. 파생 글은 서버가 등록 모델로 만든 것이라 싣는다.
      const output = modelText !== undefined && (r.lineage !== undefined || r.recipients === "any");
      const mark = marks.get(r.recordId);
      const donor = donors.get(r.pseudonym);
      return JSON.stringify({
        id: releaseId(salt, r.recordId),
        recordType: r.recordType,
        usageTag: r.usageTag,
        provider: r.provider,
        receivedMonth: month,
        ...written,
        // 답변 없이 가는 글이 대화의 어디에 있었는지. 사용자가 쓴 글과 시각만으로 정한 값이다.
        ...(r.context === undefined ? {} : { context: r.context }),
        ...(output ? { modelText, modelId: r.modelId } : {}),
        ...(r.kind === undefined ? {} : { derived: true, kind: r.kind }),
        ...(mark === undefined ? {} : { annotation: mark }),
        ...(donor === undefined ? {} : { donor: { ...donor, verified: "self" } }),
      });
    });
    const datasheet = {
      ...head,
      versionId: version.versionId,
      purpose: version.purpose,
      versionDigest: version.digest,
      records: lines.length,
      leftOutAsWithdrawn: withdrawn,
      leftOutAsUsageChanged: usageChanged,
      byRecordType: byType,
      byProvider,
      byReceivedMonth: byMonth,
      byConsentVersion: byConsent,
      byPolicyVersion: byPolicy,
      notes: [...RELEASE_NOTES, ...notes],
    };
    const paths = await this.backend.writeRelease(
      folder,
      lines.length ? lines.join("\n") + "\n" : "",
      JSON.stringify(datasheet, null, 2),
    );
    return { recordIds: kept.map((r) => r.recordId), ...paths };
  }

  /** 데이터셋 버전 하나를 받는 곳에 넘길 파일로 만든다. */
  async createDelivery(
    versionId: string,
    recipient: string,
    now: Date,
  ): Promise<{ deliveryId: string; records: number; dataPath: string; datasheetPath: string }> {
    const version = await this.tx.version(versionId);
    if (!version) throw new InputError(`없는 버전: ${versionId}`);
    const name = recipient.trim();
    if (!name || name.length > 200) throw new InputError("받는 곳 이름이 없다");
    const delivery: Delivery = {
      deliveryId: `d-${now.toISOString().slice(0, 10)}-${NodeCrypto.randomBytes(4).toString("hex")}`,
      versionId,
      recipient: name,
      createdAt: now.toISOString(),
      salt: NodeCrypto.randomBytes(32).toString("hex"),
      recordIds: [],
    };
    const { recordIds, dataPath, datasheetPath } = await this.release(
      version,
      delivery.salt,
      ["deliveries", delivery.deliveryId],
      { deliveryId: delivery.deliveryId, recipient: name, createdAt: delivery.createdAt },
      DELIVERY_NOTES,
    );
    delivery.recordIds = recordIds;
    await this.tx.putDelivery(delivery);
    return { deliveryId: delivery.deliveryId, records: recordIds.length, dataPath, datasheetPath };
  }

  /**
   * 공개용 버전을 누구나 받을 파일로 만든다. 받는 곳이 없으므로 납품 기록을 남기지 않고, 그 버전의
   * salt로 공개용 식별자를 붙인다. 다시 만들어도 식별자가 같아 회수 목록과 어긋나지 않는다.
   */
  async publish(
    versionId: string,
    now: Date,
  ): Promise<{ versionId: string; records: number; dataPath: string; datasheetPath: string }> {
    const version = await this.tx.version(versionId);
    const salt = await this.tx.publicSalt(versionId);
    if (!version || version.purpose !== "public" || salt === undefined) {
      throw new InputError(`없는 공개용 버전: ${versionId}`);
    }
    const { recordIds, dataPath, datasheetPath } = await this.release(
      version,
      salt,
      ["public", versionId],
      {
        publishedAt: now.toISOString(),
        expiresAt: version.expiresAt,
        recallPath: version.recallPath,
      },
      PUBLIC_NOTES,
    );
    return { versionId, records: recordIds.length, dataPath, datasheetPath };
  }

  /** 납품 목록. salt와 레코드 식별자는 빼고 보여 준다. */
  deliveries(): Promise<DeliverySummary[]> {
    return this.tx.deliveries();
  }

  /**
   * 넘긴 묶음에서 거둘 것. ids는 넘긴 뒤 철회됐거나 허용 용도가 수집 제외로 바뀌었거나 서버가 더
   * 가렸거나 이용 조건이 끝나 빠진 레코드로, 받은 곳이 지울 것이다. trainingStopped는 학습 허용에서
   * 평가 한정으로 바뀐 레코드, modelTextOnly는 이용 조건이 끝나 답변만 지울 레코드다.
   */
  private async recalled(
    release: Pick<Delivery, "salt" | "createdAt" | "recordIds">,
    purpose: VersionManifest["purpose"],
  ): Promise<{
    ids: string[];
    trainingStopped: string[];
    modelTextOnly: string[];
    reasons: Record<string, RecallReason>;
  }> {
    const ended = await this.tx.endedTerms();
    const keptByTerms = (termsId: string | undefined) =>
      ended.get(termsId ?? "")?.keepDelivered === true;
    const stored = await this.byId(release.recordIds);
    // 딸려 간 표시만 따로 철회되면 그 표시가 붙은 줄을 통째로 거둔다. 다음 버전에는 표시 없이 실린다.
    const markWithdrawn = new Set<string>();
    for (const a of await this.tx.records({ dependsOn: release.recordIds })) {
      if (
        a.annotates !== undefined &&
        a.withdrawnAt !== undefined &&
        a.withdrawnAt > release.createdAt &&
        a.receivedAt <= release.createdAt
      ) {
        markWithdrawn.add(a.annotates);
      }
    }
    const ids: string[] = [];
    const trainingStopped: string[] = [];
    const modelTextOnly: string[] = [];
    const reasons: Record<string, RecallReason> = {};
    const whole = (id: string, reason: RecallReason) => {
      ids.push(id);
      reasons[id] = reason;
    };
    for (const recordId of release.recordIds) {
      const r = stored.get(recordId);
      const id = releaseId(release.salt, recordId);
      if (!r || r.withdrawnAt) {
        if (r?.endedTermsId === undefined) whole(id, "withdrawn");
        else if (!keptByTerms(r.endedTermsId)) whole(id, "terms");
      } else if (markWithdrawn.has(recordId)) whole(id, "withdrawn");
      else if (r.usageTag === "excluded") whole(id, "policy");
      else if (r.refinedAt !== undefined && r.refinedAt > release.createdAt) whole(id, "refined");
      else {
        if (!allowedIn(purpose, r.usageTag)) {
          trainingStopped.push(id);
          reasons[id] = "policy";
        }
        const stopped = r.outputStoppedAt !== undefined && r.outputStoppedAt > release.createdAt;
        // 답변을 실어 보낸 것은 누구에게나 줄 수 있는 답변뿐이었다.
        if (stopped && r.recipients === "any" && !keptByTerms(r.termsId)) {
          modelTextOnly.push(id);
          reasons[id] = "terms";
        }
      }
    }
    return { ids, trainingStopped, modelTextOnly, reasons };
  }

  /** 회수 목록. 받은 곳에 알릴 납품용 식별자와 항목별 사유다. */
  async recall(deliveryId: string): Promise<{
    deliveryId: string;
    recipient: string;
    ids: string[];
    trainingStopped: string[];
    modelTextOnly: string[];
    reasons: Record<string, RecallReason>;
  }> {
    const delivery = await this.tx.delivery(deliveryId);
    if (!delivery) throw new InputError(`없는 납품: ${deliveryId}`);
    const purpose = (await this.tx.version(delivery.versionId))?.purpose ?? "train";
    return {
      deliveryId,
      recipient: delivery.recipient,
      ...(await this.recalled(delivery, purpose)),
    };
  }

  /**
   * 공개용 버전의 회수 목록. 받은 사람을 알 수 없어 누구나 찾아볼 수 있게 한다. 학습에 더 쓸 수
   * 없게 됐거나 답변만 지울 레코드도 따로 알릴 길이 없으므로 통째로 ids에 싣는다.
   */
  async publicRecall(
    versionId: string,
  ): Promise<
    { versionId: string; expiresAt: string; superseded: boolean; ids: string[] } | undefined
  > {
    const version = await this.tx.version(versionId);
    const salt = await this.tx.publicSalt(versionId);
    if (!version || version.purpose !== "public" || salt === undefined) return undefined;
    const { ids, trainingStopped, modelTextOnly } = await this.recalled(
      { salt, createdAt: version.createdAt, recordIds: version.recordIds },
      "public",
    );
    return {
      versionId,
      expiresAt: version.expiresAt ?? version.createdAt,
      superseded: (await this.tx.versionIds("public")).at(-1) !== versionId,
      ids: [...new Set([...ids, ...trainingStopped, ...modelTextOnly])],
    };
  }

  async record(recordId: string): Promise<StoredRecord | undefined> {
    return (await this.byId([recordId])).get(recordId);
  }
}

/**
 * 수집 서버의 자료. 메서드 하나가 트랜잭션 하나다. 한 요청에서 여러 규칙을 묶어야 하면 read나
 * write에 함수를 넘긴다.
 */
export class Store {
  private readonly backend: Backend;
  private opened: Promise<void> | undefined;

  constructor(backend: Backend) {
    this.backend = backend;
  }

  private open(): Promise<void> {
    const stale = this.backend.staleOriginals ?? [];
    // 승격이 생기기 전에 철회된 원본을 가리키는 레코드가 예전 자료에 남아 있을 수 있다.
    this.opened ??=
      stale.length === 0
        ? Promise.resolve()
        : this.backend.transaction("write", (tx) =>
            new Rules(tx, this.backend).promoteDuplicatesOf(stale),
          );
    return this.opened;
  }

  async read<T>(work: (rules: Rules) => Promise<T>): Promise<T> {
    await this.open();
    return this.backend.transaction("read", (tx) => work(new Rules(tx, this.backend)));
  }

  async write<T>(work: (rules: Rules) => Promise<T>): Promise<T> {
    await this.open();
    return this.backend.transaction("write", async (tx) => {
      const rules = new Rules(tx, this.backend);
      const result = await work(rules);
      await rules.flushLedger();
      return result;
    });
  }

  /** 접근 기록을 남긴다. 남기지 못해도 요청은 처리한다 */
  logAccess(entry: AccessEntry): Promise<void> {
    return this.backend.logAccess(entry).catch(() => undefined);
  }

  receive = (...a: Parameters<Rules["receive"]>) => this.write((s) => s.receive(...a));
  withdraw = (...a: Parameters<Rules["withdraw"]>) => this.write((s) => s.withdraw(...a));
  expire = (...a: Parameters<Rules["expire"]>) => this.write((s) => s.expire(...a));
  setProfile = (...a: Parameters<Rules["setProfile"]>) => this.write((s) => s.setProfile(...a));
  buildVersion = (...a: Parameters<Rules["buildVersion"]>) =>
    this.write((s) => s.buildVersion(...a));
  applyPolicy = (...a: Parameters<Rules["applyPolicy"]>) => this.write((s) => s.applyPolicy(...a));
  addDerived = (...a: Parameters<Rules["addDerived"]>) => this.write((s) => s.addDerived(...a));
  endTerms = (...a: Parameters<Rules["endTerms"]>) => this.write((s) => s.endTerms(...a));
  createDelivery = (...a: Parameters<Rules["createDelivery"]>) =>
    this.write((s) => s.createDelivery(...a));

  publish = (...a: Parameters<Rules["publish"]>) => this.read((s) => s.publish(...a));
  status = (...a: Parameters<Rules["status"]>) => this.read((s) => s.status(...a));
  summary = (...a: Parameters<Rules["summary"]>) => this.read((s) => s.summary(...a));
  profile = (...a: Parameters<Rules["profile"]>) => this.read((s) => s.profile(...a));
  utterances = (...a: Parameters<Rules["utterances"]>) => this.read((s) => s.utterances(...a));
  usageStats = () => this.read((s) => s.usageStats());
  versions = () => this.read((s) => s.versions());
  deliveries = () => this.read((s) => s.deliveries());
  recall = (...a: Parameters<Rules["recall"]>) => this.read((s) => s.recall(...a));
  publicRecall = (...a: Parameters<Rules["publicRecall"]>) =>
    this.read((s) => s.publicRecall(...a));
  record = (...a: Parameters<Rules["record"]>) => this.read((s) => s.record(...a));
  ledger = () => this.read((s) => s.ledger());
  verifyLedger = () => this.read((s) => s.verifyLedger());
}
