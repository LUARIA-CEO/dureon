// @effect-diagnostics extendsNativeError:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버의 규칙(store.ts)이 저장소에 바라는 것. 파일 저장소와 Postgres 저장소가 이 경계를 구현한다.
// 저장소는 기부자나 식별자로 좁혀 행을 돌려주기만 하고, 무엇을 받고 빼고 지울지는 규칙이 정한다.

import type { CollectionPolicy } from "../policy.ts";
import type {
  ConsentScope,
  ContextInfo,
  DataType,
  DonorProfile,
  RecipientScope,
  TransferFormat,
  UsageTag,
} from "../types.ts";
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

/** 납품 목록의 한 줄. salt와 레코드 식별자는 없다 */
export interface DeliverySummary {
  deliveryId: string;
  versionId: string;
  recipient: string;
  createdAt: string;
  records: number;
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
    | "retention_expired"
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

export interface UsageStat {
  provider: string;
  request: string;
  month: string;
  records: number;
  donors: number;
}

/** 효력을 잃은 이용 조건. keepDelivered이면 이미 넘긴 것은 회수하지 않는다 */
export interface EndedTerms {
  endedAt: string;
  keepDelivered: boolean;
}

/** 접근 기록 한 줄. 기부자 요청에는 ip가 없다. Postgres 저장소는 관리 요청의 ip도 남기지 않는다 */
export interface AccessEntry {
  at: string;
  route: string;
  status: number;
  ip?: string;
}

/**
 * 레코드를 좁히는 조건. 준 조건을 모두 채우는 레코드를 받은 차례대로 돌려준다. 색인이 있는 칸만
 * 조건으로 두고, 그 밖의 판단은 규칙이 한다.
 */
export interface RecordQuery {
  ids?: readonly string[];
  pseudonym?: string;
  /** 철회되지 않은 것만 */
  active?: true;
  usageTag?: UsageTag;
  provider?: string;
  recordType?: StoredRecord["recordType"];
  ref?: string;
  sessionId?: string;
  duplicateOf?: readonly string[];
  /** 이 레코드들에 붙은 표시이거나 이 레코드들을 입력으로 한 파생 */
  dependsOn?: readonly string[];
  termsId?: string;
  lineageTermsId?: string;
  /** 이 시각보다 먼저 받은 것만 */
  receivedBefore?: string;
}

/** 이 레코드가 기대는 레코드. 표시는 가리키는 레코드, 파생은 계보의 입력이다. */
export const dependsOn = (r: StoredRecord): string[] =>
  r.lineage?.inputs ?? (r.annotates === undefined ? [] : [r.annotates]);

/** 이용 양상 통계에서 요청을 묶는 값. 맥락 정보 없이 온 레코드는 unknown이다. */
export const requestOf = (r: StoredRecord): string => r.context?.request ?? "unknown";

/**
 * 한 트랜잭션 안의 저장소. 돌려준 레코드는 사본이어서, 고친 것은 putRecord로 다시 넣어야 남는다.
 */
export interface Tx {
  /** 기부자 키의 해시 → 가명 식별자. 레코드·원장과 따로 둔다 */
  pseudonym(keyHash: string): Promise<string | undefined>;
  putPseudonym(keyHash: string, pseudonym: string): Promise<void>;
  /** 가명 식별자 → 기여자 속성 정보. 레코드에는 적지 않는다 */
  profiles(pseudonyms: readonly string[]): Promise<Map<string, DonorProfile>>;
  putProfile(pseudonym: string, profile: DonorProfile | undefined): Promise<void>;

  records(query: RecordQuery): Promise<StoredRecord[]>;
  putRecord(record: StoredRecord): Promise<void>;
  /** 철회되지 않은 레코드에 있는 서비스·유형·허용 용도의 조합 */
  usageGroups(): Promise<Array<Pick<StoredRecord, "provider" | "recordType" | "usageTag">>>;
  /** 철회되지 않은 이 유형의 레코드를 서비스, 요청 유형, 받은 달로 묶어 센 수 */
  usageCounts(recordTypes: readonly DataType[]): Promise<UsageStat[]>;

  /** 정규화한 글의 해시 → 그 글을 처음 보낸 레코드 */
  contentOwner(contentKey: string): Promise<string | undefined>;
  putContentOwner(contentKey: string, recordId: string): Promise<void>;
  /** 한 레코드가 처음 보낸 것으로 돼 있던 글을 다른 레코드의 것으로 옮긴다 */
  moveContent(fromRecordId: string, toRecordId: string): Promise<void>;
  /** 이 레코드들이 처음 보낸 것으로 돼 있는 글의 해시를 지운다 */
  dropContent(recordIds: readonly string[]): Promise<void>;

  endedTerms(): Promise<Map<string, EndedTerms>>;
  putEndedTerms(termsId: string, ended: EndedTerms): Promise<void>;

  /** 만든 차례대로 */
  versions(): Promise<VersionManifest[]>;
  versionIds(purpose: VersionManifest["purpose"]): Promise<string[]>;
  version(versionId: string): Promise<VersionManifest | undefined>;
  /** publicSalt는 누구나 보는 버전 목록에 실리지 않게 매니페스트와 따로 둔다 */
  putVersion(manifest: VersionManifest, publicSalt?: string): Promise<void>;
  publicSalt(versionId: string): Promise<string | undefined>;

  deliveries(): Promise<DeliverySummary[]>;
  delivery(deliveryId: string): Promise<Delivery | undefined>;
  putDelivery(delivery: Delivery): Promise<void>;

  /** 원장의 마지막 줄. 다음 줄이 이 해시를 이어받는다 */
  ledgerTail(): Promise<Pick<LedgerEntry, "seq" | "hash"> | undefined>;
  appendLedger(entries: readonly LedgerEntry[]): Promise<void>;
  ledger(): Promise<LedgerEntry[]>;

  /** 관리자가 바꿔 넣은 수집 정책. 없으면 서버에 들어 있는 기본 표를 쓴다 */
  policy(): Promise<CollectionPolicy | undefined>;
  putPolicy(policy: CollectionPolicy): Promise<void>;
}

export interface Backend {
  /**
   * 요청 하나를 트랜잭션 하나로 돌린다. write는 한 번에 하나만 돈다. 원장의 해시 사슬, 같은 글
   * 판정, 철회와 파생의 계보가 모두 앞 요청이 끝난 모습을 봐야 한다. read는 한 시점의 모습을 본다.
   */
  transaction<T>(mode: "read" | "write", work: (tx: Tx) => Promise<T>): Promise<T>;
  /** 접근 기록을 남긴다. 요청의 트랜잭션과 따로 남는다 */
  logAccess(entry: AccessEntry): Promise<void>;
  /** 납품·공개 파일을 쓰고 그 경로를 돌려준다. 둘 곳이 없는 저장소는 거절한다 */
  writeRelease(
    folder: readonly string[],
    data: string,
    datasheet: string,
  ): Promise<{ dataPath: string; datasheetPath: string }>;
  /** 예전 자료에서, 철회됐는데 아직 같은 글의 원본으로 가리켜지는 레코드. 열 때 한 번 승격한다 */
  readonly staleOriginals?: readonly string[];
}

/** 규칙이 요청을 받아들이지 않을 때 던진다. 게이트웨이는 이 글을 400으로 답한다. */
export class InputError extends Error {}
