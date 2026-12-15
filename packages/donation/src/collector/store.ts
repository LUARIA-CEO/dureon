// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버의 저장소 (참조 구현).
// 기여 레코드, 가명 식별자, 이력 원장, 데이터셋 버전을 파일로 관리한다.
// 실제 운영에서는 데이터베이스와 접근 통제로 바꾼다. 점수 가중치는 자리만 잡아 둔 값이다.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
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
  ConsentScope,
  ContextInfo,
  DataType,
  DonorProfile,
  OutboundRecord,
  RecipientScope,
  TransferFormat,
  UsageTag,
} from "../types.ts";
import { reviewBody } from "./review.ts";
import type { ReviewBody } from "./review.ts";

/** held는 검증을 통과하지 못해 데이터셋 버전에 넣지 않고 둔 상태다. */
export type ScoreState = "provisional" | "confirmed" | "held" | "cancelled" | "adjusted";

export type DerivedKind = "response" | "summary" | "rewrite" | "translation" | "eval_item";

/** 계보. 파생 레코드가 어느 레코드로부터 어느 모델로 만들어졌는지 적는다. */
export interface Lineage {
  inputs: string[];
  modelId: string;
  termsId: string;
  promptVersion: string;
}

export interface DerivedInput extends Lineage {
  kind: DerivedKind;
  text: string;
}

export interface StoredRecord {
  recordId: string;
  /** 파생 레코드는 기부자가 없어 빈 값이다 */
  pseudonym: string;
  recordType: DataType | "derived";
  provider: string;
  usageTag: UsageTag;
  policyVersion: string;
  consentVersion: string;
  /** 정제된 내용. 철회하면 지운다. 답변과 파생 글은 사람이 쓴 칸과 다른 modelText에 둔다 */
  body: ReviewBody | null;
  scoreState: ScoreState;
  score: number;
  /** 처음 포함된 데이터셋 버전. 확정은 이때 한 번만 일어난다 */
  confirmedIn?: string;
  receivedAt: string;
  withdrawnAt?: string;
  /** 다른 기부자가 먼저 보낸 같은 글. 점수가 없고 데이터셋 버전에 넣지 않는다 */
  duplicateOf?: string;
  /** 서버가 마지막으로 검수한 때. 그때 더 가린 것이 있으면 refinedAt에도 적는다 */
  reviewedAt?: string;
  refinedAt?: string;
  format?: TransferFormat;
  termsId?: string;
  ref?: string;
  context?: ContextInfo;
  /** 세션 연결 식별자. 같은 대화의 사용자 발화를 순서대로 잇는 데 쓴다 */
  sessionId?: string;
  scopes?: ConsentScope[];
  modelId?: string;
  recipients?: RecipientScope;
  /** 표시(annotation)가 가리키는 레코드. 표시는 그 레코드가 실릴 때 딸려 간다 */
  annotates?: string;
  /** 이용 조건이 끝나 답변을 지운 때. 사람이 쓴 글은 남는다 */
  outputStoppedAt?: string;
  kind?: DerivedKind;
  lineage?: Lineage;
  /** 기부자의 철회가 아니라 이 이용 조건이 끝나서 빠진 파생 레코드다 */
  endedTermsId?: string;
}

/** 데이터셋 버전을 한 곳에 넘긴 기록. salt는 납품용 식별자를 다시 만들어 회수 목록을 낼 때 쓴다 */
export interface Delivery {
  deliveryId: string;
  versionId: string;
  recipient: string;
  createdAt: string;
  salt: string;
  recordIds: string[];
}

export interface LedgerEntry {
  seq: number;
  pseudonym: string;
  event:
    | "received"
    | "refined"
    | "held"
    | "included_confirmed"
    | "included"
    | "withdraw_requested"
    | "content_deleted"
    | "excluded"
    | "score_cancelled"
    | "score_adjusted"
    | "usage_changed"
    | "terms_ended"
    | "derived_created";
  at: string;
  recordId?: string;
  versionId?: string;
  termsId?: string;
  lineage?: Lineage;
  prevHash: string;
  hash: string;
}

export interface VersionManifest {
  versionId: string;
  purpose: "train" | "eval" | "public";
  createdAt: string;
  previousVersionId: string | null;
  recordIds: string[];
  /** 정렬한 레코드 식별자 전체의 해시 */
  digest: string;
  /** 직전 버전에는 있었으나 이번 버전에서 빠진 레코드 */
  excluded: string[];
  /** 공개용 버전에만 있다. 이날이 지나면 새 버전으로 바꿔 쓴다 */
  expiresAt?: string;
  /** 공개용 버전에만 있다. 받은 사람을 알 수 없어 회수 목록을 이 경로에서 찾아보게 한다 */
  recallPath?: string;
}

export type RecallReason = "withdrawn" | "policy" | "refined" | "terms";

export interface UsageStat {
  provider: string;
  request: string;
  month: string;
  records: number;
  donors: number;
}

interface State {
  records: Record<string, StoredRecord>;
  versions: VersionManifest[];
  /** 정규화한 글의 해시 → 그 글을 처음 보낸 레코드 */
  contentIndex: Record<string, string>;
  deliveries: Delivery[];
  /** 효력을 잃은 이용 조건. keepDelivered이면 이미 넘긴 것은 회수하지 않는다 */
  endedTerms: Record<string, { endedAt: string; keepDelivered: boolean }>;
  /** 누구나 보는 버전 목록에 실리지 않게 매니페스트와 따로 둔다. 새면 공개본의 줄이 레코드와 이어진다 */
  publicSalts: Record<string, string>;
}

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

export class Store {
  private readonly dir: string;
  private state: State;
  /** 기부자 키 ↔ 가명 식별자. 레코드·원장과 다른 파일에 둔다. 이 항목을 지우면 연결이 끊긴다 */
  private identity: Record<string, string>;
  /** 가명 식별자 → 기여자 속성 정보. 레코드에는 적지 않고 넘길 때만 가명 식별자로 찾아 붙인다 */
  private profiles: Record<string, DonorProfile>;
  private lastHash = "0".repeat(64);
  private seq = 0;

  constructor(dir: string) {
    this.dir = dir;
    NodeFS.mkdirSync(dir, { recursive: true });
    // 예전 형식의 파일에는 뒤에 생긴 칸이 없다.
    this.state = {
      records: {},
      versions: [],
      contentIndex: {},
      deliveries: [],
      endedTerms: {},
      publicSalts: {},
      ...this.load<Partial<State>>("state.json", {}),
    };
    this.identity = this.load<Record<string, string>>("identity.json", {});
    this.profiles = this.load<Record<string, DonorProfile>>("profiles.json", {});
    // 승격이 생기기 전에 철회된 원본을 가리키는 레코드가 남아 있을 수 있다.
    this.promoteDuplicatesOf(
      Object.values(this.state.records)
        .filter((r) => r.withdrawnAt)
        .map((r) => r.recordId),
    );
    for (const e of this.ledger()) {
      this.lastHash = e.hash;
      this.seq = e.seq;
    }
  }

  private load<T>(name: string, fallback: T): T {
    const p = NodePath.join(this.dir, name);
    return NodeFS.existsSync(p) ? (JSON.parse(NodeFS.readFileSync(p, "utf8")) as T) : fallback;
  }

  private save(): void {
    const files = {
      "state.json": this.state,
      "identity.json": this.identity,
      "profiles.json": this.profiles,
    };
    for (const [name, value] of Object.entries(files)) {
      NodeFS.writeFileSync(NodePath.join(this.dir, name), JSON.stringify(value, null, 2), "utf8");
    }
  }

  /** 이력 원장: 추가만 한다. 각 항목은 직전 항목의 해시를 담는다. 내용과 계정 정보는 적지 않는다. */
  private log(e: Omit<LedgerEntry, "seq" | "prevHash" | "hash">): void {
    const base = { seq: ++this.seq, ...e, prevHash: this.lastHash };
    const entry: LedgerEntry = { ...base, hash: sha(JSON.stringify(base)) };
    this.lastHash = entry.hash;
    NodeFS.appendFileSync(
      NodePath.join(this.dir, "ledger.jsonl"),
      JSON.stringify(entry) + "\n",
      "utf8",
    );
  }

  ledger(): LedgerEntry[] {
    const p = NodePath.join(this.dir, "ledger.jsonl");
    if (!NodeFS.existsSync(p)) return [];
    return NodeFS.readFileSync(p, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
  }

  /** 원장의 해시 사슬이 이어져 있는지 확인한다. */
  verifyLedger(): boolean {
    let prev = "0".repeat(64);
    for (const e of this.ledger()) {
      const { hash, ...base } = e;
      if (e.prevHash !== prev || sha(JSON.stringify(base)) !== hash) return false;
      prev = hash;
    }
    return true;
  }

  private pseudonymFor(donorKey: string): string {
    const key = sha(donorKey);
    return (this.identity[key] ??= NodeCrypto.randomBytes(16).toString("hex"));
  }

  /** 기여 레코드를 받는다. */
  receive(
    donorKey: string,
    records: unknown[],
    policy: CollectionPolicy,
    now: Date,
  ): Array<{
    accepted: boolean;
    recordId?: string;
    reason?: string;
    review?: "passed" | "refined";
  }> {
    const pseudonym = this.pseudonymFor(donorKey);
    const results = records.map((raw) => {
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
        if (!output.allowed || !registered || this.state.endedTerms[r.termsId ?? ""]) {
          return { accepted: false, reason: "답변을 받을 수 없는 서비스" };
        }
      }
      let annotates: string | undefined;
      if (r.recordType === "annotation") {
        annotates = Object.values(this.state.records).find(
          (t) =>
            t.pseudonym === pseudonym &&
            !t.withdrawnAt &&
            t.annotates === undefined &&
            t.ref === r.annotation?.target,
        )?.recordId;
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
      if (this.state.records[recordId]) return { accepted: false, recordId, reason: "duplicate" };
      let duplicateOf: string | undefined;
      if (annotates === undefined) {
        // 남이 먼저 보낸 글을 그대로 다시 보내면 받기는 하되 점수와 데이터셋에서 뺀다.
        const contentKey = contentKeyOf(r.recordType, body);
        const first = this.state.records[this.state.contentIndex[contentKey] ?? ""];
        duplicateOf = first && !first.withdrawnAt ? first.recordId : undefined;
        if (duplicateOf === undefined) this.state.contentIndex[contentKey] = recordId;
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
      this.state.records[recordId] = stored;
      this.log({ pseudonym, event: "received", at: now.toISOString(), recordId });
      if (review.refined) {
        this.log({ pseudonym, event: "refined", at: now.toISOString(), recordId });
      }
      return {
        accepted: true,
        recordId,
        review: review.refined ? ("refined" as const) : ("passed" as const),
      };
    });
    this.save();
    return results;
  }

  /**
   * 데이터셋 버전을 만든다. 학습용에는 학습 허용 레코드만, 평가용에는 평가 한정 레코드만 넣는다.
   * 공개용에는 학습 허용이고 공개를 따로 허락했으며 받은 지 유예 기간이 지난 레코드만 넣는다.
   * 점수는 버전 목록에 처음 실릴 때 한 번 확정된다.
   */
  buildVersion(
    purpose: VersionManifest["purpose"],
    now: Date,
    opts: { graceDays?: number } = {},
  ): VersionManifest {
    const wanted: UsageTag = purpose === "eval" ? "eval_only" : "train";
    const now_ = now.toISOString();
    // 유예 기간은 공개되기 전에 기부자가 철회할 시간이다.
    const publicBefore = new Date(
      now.getTime() - (opts.graceDays ?? PUBLIC_GRACE_DAYS) * DAY_MS,
    ).toISOString();
    const recordIds = Object.values(this.state.records)
      .filter(
        (r) =>
          r.usageTag === wanted &&
          !r.withdrawnAt &&
          r.body &&
          r.duplicateOf === undefined &&
          r.annotates === undefined,
      )
      .filter(
        (r) =>
          purpose !== "public" ||
          (r.scopes?.includes("public") === true && r.receivedAt <= publicBefore),
      )
      .filter((r) => this.verify(r, now_))
      .map((r) => r.recordId)
      .sort();
    const previous = [...this.state.versions].reverse().find((v) => v.purpose === purpose) ?? null;
    const versionId = `${purpose}-${this.state.versions.filter((v) => v.purpose === purpose).length + 1}`;
    const included = new Set(recordIds);
    const manifest: VersionManifest = {
      versionId,
      purpose,
      createdAt: now_,
      previousVersionId: previous?.versionId ?? null,
      recordIds,
      digest: sha(recordIds.join("\n")),
      excluded: previous ? previous.recordIds.filter((id) => !included.has(id)) : [],
    };
    if (purpose === "public") {
      manifest.expiresAt = new Date(now.getTime() + PUBLIC_VALID_DAYS * DAY_MS).toISOString();
      manifest.recallPath = `/v1/public/recall/${versionId}`;
      this.state.publicSalts[versionId] = NodeCrypto.randomBytes(32).toString("hex");
    }
    for (const id of recordIds) {
      const r = this.state.records[id]!;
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
    for (const id of manifest.excluded) {
      const r = this.state.records[id]!;
      this.log({ pseudonym: r.pseudonym, event: "excluded", at: now_, recordId: id, versionId });
    }
    this.state.versions.push(manifest);
    this.save();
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
   * 파생 레코드도 계보를 따라 함께 지운다. endedTermsId를 주면 기부자의 철회가 아니라 이용 조건이
   * 끝나서 빼는 것이다.
   */
  private erase(roots: StoredRecord[], at: string, endedTermsId?: string): StoredRecord[] {
    const dependents = new Map<string, StoredRecord[]>();
    for (const r of Object.values(this.state.records)) {
      for (const id of r.lineage?.inputs ?? (r.annotates === undefined ? [] : [r.annotates])) {
        const list = dependents.get(id);
        if (list) list.push(r);
        else dependents.set(id, [r]);
      }
    }
    const erased: StoredRecord[] = [];
    const queue = [...roots];
    for (let i = 0; i < queue.length; i++) {
      const r = queue[i]!;
      const { pseudonym, recordId } = r;
      if (r.withdrawnAt) {
        // 이용 조건 때문에 빠졌던 파생도 그 입력이 철회되면 철회로 회수한다.
        if (endedTermsId !== undefined || r.endedTermsId === undefined) continue;
        delete r.endedTermsId;
      } else {
        if (endedTermsId !== undefined) {
          r.endedTermsId = endedTermsId;
          this.log({ pseudonym, event: "terms_ended", at, recordId, termsId: endedTermsId });
        } else if (i < roots.length) {
          this.log({ pseudonym, event: "withdraw_requested", at, recordId });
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
      queue.push(...(dependents.get(recordId) ?? []));
    }
    this.promoteDuplicatesOf(erased.map((r) => r.recordId));
    return erased;
  }

  /**
   * 철회. 내용을 지우고 점수 상태를 갱신한다. 다음 버전부터 빠지고 제외 목록에 실린다.
   * 전부 철회하면 기여자 속성 정보도 지운다.
   */
  withdraw(donorKey: string, recordIds: string[] | "all", now: Date): string[] {
    const pseudonym = this.pseudonymFor(donorKey);
    const targets = Object.values(this.state.records).filter(
      (r) =>
        r.pseudonym === pseudonym &&
        !r.withdrawnAt &&
        (recordIds === "all" || recordIds.includes(r.recordId)),
    );
    const erased = this.erase(targets, now.toISOString());
    if (recordIds === "all") delete this.profiles[pseudonym];
    this.save();
    // 함께 빠진 파생 레코드는 기부자의 레코드가 아니므로 답에 넣지 않는다.
    return erased.filter((r) => r.pseudonym === pseudonym).map((r) => r.recordId);
  }

  /**
   * 철회된 원본을 가리키던 레코드 가운데 가장 먼저 받은 하나만 새 원본으로 올리고 점수를 다시
   * 매긴다. 나머지는 새 원본을 가리키게 해서 같은 글이 한 버전에 두 번 실리지 않게 한다.
   */
  private promoteDuplicatesOf(withdrawnIds: string[]): void {
    const withdrawn = new Set(withdrawnIds);
    if (withdrawn.size === 0) return;
    const byOriginal = new Map<string, StoredRecord[]>();
    for (const r of Object.values(this.state.records)) {
      if (r.withdrawnAt || r.duplicateOf === undefined || !withdrawn.has(r.duplicateOf)) continue;
      byOriginal.set(r.duplicateOf, [...(byOriginal.get(r.duplicateOf) ?? []), r]);
    }
    for (const [originalId, copies] of byOriginal) {
      copies.sort(
        (a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.recordId.localeCompare(b.recordId),
      );
      const [next, ...rest] = copies;
      delete next!.duplicateOf;
      next!.score = TYPE_WEIGHT[next!.recordType];
      for (const r of rest) r.duplicateOf = next!.recordId;
      for (const [key, id] of Object.entries(this.state.contentIndex)) {
        if (id === originalId) this.state.contentIndex[key] = next!.recordId;
      }
    }
  }

  /** 수집 정책이 바뀌면 저장된 레코드의 허용 용도를 다시 정한다. 바뀐 레코드의 식별자를 돌려준다. */
  applyPolicy(policy: CollectionPolicy, now: Date): string[] {
    const changed: string[] = [];
    // 파생 레코드는 입력보다 뒤에 저장되므로, 입력의 새 허용 용도가 먼저 정해진다.
    for (const r of Object.values(this.state.records)) {
      if (r.withdrawnAt) continue;
      const tag =
        r.recordType === "derived"
          ? this.derivedUsageTag(r.lineage?.inputs ?? [])
          : serverUsageTag(policy, r.provider, r.recordType);
      if (tag !== r.usageTag) {
        r.usageTag = tag;
        r.policyVersion = policy.version;
        changed.push(r.recordId);
        this.log({
          pseudonym: r.pseudonym,
          event: "usage_changed",
          at: now.toISOString(),
          recordId: r.recordId,
        });
      }
    }
    this.save();
    return changed;
  }

  /** 파생 레코드의 허용 용도는 입력들 가운데 가장 제한적인 값이다. */
  private derivedUsageTag(inputs: string[]): UsageTag {
    return strictest(inputs.map((id) => this.state.records[id]?.usageTag ?? "excluded"));
  }

  /**
   * 파생 레코드를 넣는다. 서버가 등록 모델로 만든 글이고 점수가 없다. 입력은 모두 철회되지 않았고
   * 파생을 허락한 레코드여야 한다. 계보를 남겨, 입력이 철회되면 따라서 빠지게 한다.
   */
  addDerived(input: DerivedInput, now: Date): { recordId: string; usageTag: UsageTag } {
    const { inputs, kind, text, modelId, termsId, promptVersion } = input;
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_DERIVED_INPUTS) {
      throw new Error("inputs가 없다");
    }
    if (!DERIVED_KINDS.includes(kind)) throw new Error("kind가 올바르지 않다");
    if (typeof text !== "string" || !text.trim()) throw new Error("text가 없다");
    if (!isText(modelId, 200) || !isText(termsId, 80) || !isText(promptVersion, 80)) {
      throw new Error("modelId, termsId, promptVersion이 있어야 한다");
    }
    if (this.state.endedTerms[termsId]) throw new Error(`효력을 잃은 이용 조건: ${termsId}`);
    const sources = inputs.map((id) => {
      const r = this.state.records[String(id)];
      if (!r || r.withdrawnAt || !r.body) throw new Error(`없거나 철회된 입력: ${String(id)}`);
      if (!r.scopes?.includes("derive"))
        throw new Error(`파생을 허락하지 않은 입력: ${r.recordId}`);
      return r;
    });
    const review = reviewBody({ modelText: text });
    if (!review.ok) throw new Error(review.reason);
    const lineage: Lineage = {
      inputs: sources.map((r) => r.recordId),
      modelId,
      termsId,
      promptVersion,
    };
    const recordId = sha(JSON.stringify(["derived", kind, lineage, review.body]));
    if (this.state.records[recordId]) throw new Error("이미 있는 파생 레코드");
    const at = now.toISOString();
    const usageTag = this.derivedUsageTag(lineage.inputs);
    this.state.records[recordId] = {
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
    };
    this.log({ pseudonym: "", event: "derived_created", at, recordId, lineage });
    this.save();
    return { recordId, usageTag };
  }

  /** 같은 세션 연결 식별자로 온, 사람이 쓴 글이 있는 레코드를 순번대로 돌려준다. */
  utterances(sessionId: string): StoredRecord[] {
    const turnOf = (r: StoredRecord) => r.context?.turn ?? CONTEXT_MAX_TURN + 1;
    return Object.values(this.state.records)
      .filter((r) => r.sessionId === sessionId && !r.withdrawnAt && r.body?.content !== undefined)
      .sort((a, b) => turnOf(a) - turnOf(b) || a.receivedAt.localeCompare(b.receivedAt));
  }

  /**
   * 이용 조건이 바뀌거나 효력을 잃었다. 그 조건으로 받은 답변을 지우고 레코드를 제1 형식으로
   * 낮춘다. 사람이 쓴 글은 남고, 기여자 탓이 아니므로 점수는 그대로다. 그 조건이 계보에 있는 파생
   * 레코드는 통째로 뺀다. 답변이 없는 제1 형식 레코드는 회수할 것이 없어 건드리지 않는다.
   */
  endTerms(
    termsId: string,
    opts: { keepDelivered: boolean },
    now: Date,
  ): { outputStopped: string[]; removed: string[] } {
    const at = now.toISOString();
    this.state.endedTerms[termsId] = { endedAt: at, keepDelivered: opts.keepDelivered };
    const outputStopped: string[] = [];
    const derived: StoredRecord[] = [];
    for (const r of Object.values(this.state.records)) {
      if (r.withdrawnAt || !r.body) continue;
      if (r.lineage?.termsId === termsId) derived.push(r);
      else if (r.format === 2 && r.termsId === termsId) {
        const { modelText: _modelText, ...written } = r.body;
        r.body = written;
        r.format = 1;
        r.outputStoppedAt = at;
        outputStopped.push(r.recordId);
        this.log({
          pseudonym: r.pseudonym,
          event: "terms_ended",
          at,
          recordId: r.recordId,
          termsId,
        });
      }
    }
    const removed = this.erase(derived, at, termsId).map((r) => r.recordId);
    this.save();
    return { outputStopped, removed };
  }

  /** 기여자 속성 정보를 저장한다. 선택 사항이고 목록에서 고른 값뿐이다. 비우면 지운다. */
  setProfile(donorKey: string, profile: unknown): void {
    if (typeof profile !== "object" || Array.isArray(profile)) {
      throw new Error("profile이 올바르지 않다");
    }
    const given = (profile ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(given)) {
      if (!listed(PROFILE_LISTS.get(k) ?? [], v))
        throw new Error(`profile.${k}가 목록에 없는 값이다`);
    }
    const pseudonym = this.pseudonymFor(donorKey);
    if (Object.keys(given).length === 0) delete this.profiles[pseudonym];
    else this.profiles[pseudonym] = given as DonorProfile;
    this.save();
  }

  profile(donorKey: string): DonorProfile | undefined {
    return this.profiles[this.pseudonymFor(donorKey)];
  }

  /**
   * 한 묶음에 붙일 기여자 속성. 그 묶음에 레코드가 실리는 사람들 가운데 같은 조합을 가진 사람이
   * K_ANONYMITY명 미만이면 경력, 분야, 직업 순으로 하나씩 빼며 다시 센다. 끝까지 모자라면 붙이지
   * 않는다. 이미 정해진 사람은 정해진 값으로만 세므로, 내보내는 조합마다 그 수 이상이 된다.
   */
  private donorAttributes(pseudonyms: Set<string>): Map<string, DonorProfile> {
    const pending = new Map<string, DonorProfile>();
    for (const p of pseudonyms) {
      const profile = this.profiles[p];
      if (profile) pending.set(p, { ...profile });
    }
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
  summary(donorKey: string): {
    records: number;
    provisional: number;
    confirmed: number;
    versions: string[];
  } {
    const pseudonym = this.pseudonymFor(donorKey);
    const mine = Object.values(this.state.records).filter((r) => r.pseudonym === pseudonym);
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
  status(
    donorKey: string,
    recordIds: string[],
  ): Array<{ recordId: string; state: ScoreState; versionId?: string; outputStopped?: true }> {
    const pseudonym = this.pseudonymFor(donorKey);
    return recordIds.flatMap((id) => {
      const r = this.state.records[id];
      if (!r || r.pseudonym !== pseudonym) return [];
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
  usageStats(): UsageStat[] {
    const groups = new Map<string, { records: number; donors: Set<string> }>();
    for (const r of Object.values(this.state.records)) {
      if (r.withdrawnAt || r.recordType === "annotation" || r.recordType === "derived") continue;
      const key = JSON.stringify([
        r.provider,
        r.context?.request ?? "unknown",
        r.receivedAt.slice(0, 7),
      ]);
      const group = groups.get(key) ?? { records: 0, donors: new Set<string>() };
      group.records++;
      group.donors.add(r.pseudonym);
      groups.set(key, group);
    }
    return [...groups]
      .filter(([, group]) => group.donors.size >= K_ANONYMITY)
      .map(([key, group]) => {
        const [provider, request, month] = JSON.parse(key) as [string, string, string];
        return { provider, request, month, records: group.records, donors: group.donors.size };
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }

  versions(): VersionManifest[] {
    return this.state.versions;
  }

  /**
   * 데이터셋 버전 하나를 넘길 파일로 쓴다. 가명 식별자, 레코드 식별자, 받은 날짜는 넣지 않고 받은
   * 달만 넣는다. 이미 철회된 레코드와 허용 용도가 바뀌어 이 버전에 맞지 않게 된 레코드는 뺀다.
   */
  private release(
    version: VersionManifest,
    salt: string,
    out: string,
    head: Record<string, unknown>,
    notes: string[],
  ): { recordIds: string[]; dataPath: string; datasheetPath: string } {
    const kept: StoredRecord[] = [];
    let withdrawn = 0;
    let usageChanged = 0;
    for (const id of version.recordIds) {
      const r = this.state.records[id];
      if (!r || r.withdrawnAt || !r.body) withdrawn++;
      else if (!allowedIn(version.purpose, r.usageTag)) usageChanged++;
      else kept.push(r);
    }
    const included = new Set(kept.map((r) => r.recordId));
    // 표시는 가리키는 레코드가 실릴 때만, 그 표시도 이 버전의 용도와 공개 범위에 맞을 때만 딸려 간다.
    const marks = new Map<string, Omit<AnnotationContent, "target">>();
    for (const a of Object.values(this.state.records)) {
      if (a.annotates === undefined || !included.has(a.annotates) || !a.body?.annotation) continue;
      if (!allowedIn(version.purpose, a.usageTag)) continue;
      if (version.purpose === "public" && !a.scopes?.includes("public")) continue;
      const { target: _target, ...mark } = a.body.annotation;
      marks.set(a.annotates, { ...marks.get(a.annotates), ...mark });
    }
    const donors = this.donorAttributes(new Set(kept.map((r) => r.pseudonym)));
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
    NodeFS.mkdirSync(out, { recursive: true });
    const dataPath = NodePath.join(out, "data.jsonl");
    const datasheetPath = NodePath.join(out, "datasheet.json");
    NodeFS.writeFileSync(dataPath, lines.length ? lines.join("\n") + "\n" : "", "utf8");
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
    NodeFS.writeFileSync(datasheetPath, JSON.stringify(datasheet, null, 2), "utf8");
    return { recordIds: kept.map((r) => r.recordId), dataPath, datasheetPath };
  }

  /** 데이터셋 버전 하나를 받는 곳에 넘길 파일로 만든다. */
  createDelivery(
    versionId: string,
    recipient: string,
    now: Date,
  ): { deliveryId: string; records: number; dataPath: string; datasheetPath: string } {
    const version = this.state.versions.find((v) => v.versionId === versionId);
    if (!version) throw new Error(`없는 버전: ${versionId}`);
    const name = recipient.trim();
    if (!name || name.length > 200) throw new Error("받는 곳 이름이 없다");
    const delivery: Delivery = {
      deliveryId: `d-${now.toISOString().slice(0, 10)}-${NodeCrypto.randomBytes(4).toString("hex")}`,
      versionId,
      recipient: name,
      createdAt: now.toISOString(),
      salt: NodeCrypto.randomBytes(32).toString("hex"),
      recordIds: [],
    };
    const { recordIds, dataPath, datasheetPath } = this.release(
      version,
      delivery.salt,
      NodePath.join(this.dir, "deliveries", delivery.deliveryId),
      { deliveryId: delivery.deliveryId, recipient: name, createdAt: delivery.createdAt },
      DELIVERY_NOTES,
    );
    delivery.recordIds = recordIds;
    this.state.deliveries.push(delivery);
    this.save();
    return { deliveryId: delivery.deliveryId, records: recordIds.length, dataPath, datasheetPath };
  }

  /**
   * 공개용 버전을 누구나 받을 파일로 만든다. 받는 곳이 없으므로 납품 기록을 남기지 않고, 그 버전의
   * salt로 공개용 식별자를 붙인다. 다시 만들어도 식별자가 같아 회수 목록과 어긋나지 않는다.
   */
  publish(
    versionId: string,
    now: Date,
  ): { versionId: string; records: number; dataPath: string; datasheetPath: string } {
    const version = this.state.versions.find((v) => v.versionId === versionId);
    const salt = this.state.publicSalts[versionId];
    if (!version || version.purpose !== "public" || salt === undefined) {
      throw new Error(`없는 공개용 버전: ${versionId}`);
    }
    const { recordIds, dataPath, datasheetPath } = this.release(
      version,
      salt,
      NodePath.join(this.dir, "public", versionId),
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
  deliveries(): Array<{
    deliveryId: string;
    versionId: string;
    recipient: string;
    createdAt: string;
    records: number;
  }> {
    return this.state.deliveries.map((d) => ({
      deliveryId: d.deliveryId,
      versionId: d.versionId,
      recipient: d.recipient,
      createdAt: d.createdAt,
      records: d.recordIds.length,
    }));
  }

  /**
   * 넘긴 묶음에서 거둘 것. ids는 넘긴 뒤 철회됐거나 허용 용도가 수집 제외로 바뀌었거나 서버가 더
   * 가렸거나 이용 조건이 끝나 빠진 레코드로, 받은 곳이 지울 것이다. trainingStopped는 학습 허용에서
   * 평가 한정으로 바뀐 레코드, modelTextOnly는 이용 조건이 끝나 답변만 지울 레코드다.
   */
  private recalled(
    release: Pick<Delivery, "salt" | "createdAt" | "recordIds">,
    purpose: VersionManifest["purpose"],
  ): {
    ids: string[];
    trainingStopped: string[];
    modelTextOnly: string[];
    reasons: Record<string, RecallReason>;
  } {
    const keptByTerms = (termsId: string | undefined) =>
      this.state.endedTerms[termsId ?? ""]?.keepDelivered === true;
    // 딸려 간 표시만 따로 철회되면 그 표시가 붙은 줄을 통째로 거둔다. 다음 버전에는 표시 없이 실린다.
    const markWithdrawn = new Set<string>();
    for (const a of Object.values(this.state.records)) {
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
      const r = this.state.records[recordId];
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
  recall(deliveryId: string): {
    deliveryId: string;
    recipient: string;
    ids: string[];
    trainingStopped: string[];
    modelTextOnly: string[];
    reasons: Record<string, RecallReason>;
  } {
    const delivery = this.state.deliveries.find((d) => d.deliveryId === deliveryId);
    if (!delivery) throw new Error(`없는 납품: ${deliveryId}`);
    const purpose =
      this.state.versions.find((v) => v.versionId === delivery.versionId)?.purpose ?? "train";
    return { deliveryId, recipient: delivery.recipient, ...this.recalled(delivery, purpose) };
  }

  /**
   * 공개용 버전의 회수 목록. 받은 사람을 알 수 없어 누구나 찾아볼 수 있게 한다. 학습에 더 쓸 수
   * 없게 됐거나 답변만 지울 레코드도 따로 알릴 길이 없으므로 통째로 ids에 싣는다.
   */
  publicRecall(
    versionId: string,
  ): { versionId: string; expiresAt: string; superseded: boolean; ids: string[] } | undefined {
    const index = this.state.versions.findIndex((v) => v.versionId === versionId);
    const version = this.state.versions[index];
    const salt = this.state.publicSalts[versionId];
    if (!version || version.purpose !== "public" || salt === undefined) return undefined;
    const { ids, trainingStopped, modelTextOnly } = this.recalled(
      { salt, createdAt: version.createdAt, recordIds: version.recordIds },
      "public",
    );
    return {
      versionId,
      expiresAt: version.expiresAt ?? version.createdAt,
      superseded: this.state.versions.slice(index + 1).some((v) => v.purpose === "public"),
      ids: [...new Set([...ids, ...trainingStopped, ...modelTextOnly])],
    };
  }

  /** 접근 기록을 둘 곳. */
  get directory(): string {
    return this.dir;
  }

  record(recordId: string): StoredRecord | undefined {
    return this.state.records[recordId];
  }
}
