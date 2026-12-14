// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버의 저장소 (참조 구현).
// 기여 레코드, 가명 식별자, 이력 원장, 데이터셋 버전을 파일로 관리한다.
// 실제 운영에서는 데이터베이스와 접근 통제로 바꾼다. 점수 가중치는 자리만 잡아 둔 값이다.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { CollectionPolicy } from "../policy.ts";
import { usageTagFor } from "../policy.ts";
import type { DataType, OutboundRecord, UsageTag } from "../types.ts";
import { reviewBody } from "./review.ts";

/** held는 검증을 통과하지 못해 데이터셋 버전에 넣지 않고 둔 상태다. */
export type ScoreState = "provisional" | "confirmed" | "held" | "cancelled" | "adjusted";

export interface StoredRecord {
  recordId: string;
  pseudonym: string;
  recordType: DataType;
  provider: string;
  usageTag: UsageTag;
  policyVersion: string;
  consentVersion: string;
  /** 정제된 내용. 철회하면 지운다 */
  body: { content?: string | undefined; editOp?: unknown; preference?: unknown } | null;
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
    | "usage_changed";
  at: string;
  recordId?: string;
  versionId?: string;
  prevHash: string;
  hash: string;
}

export interface VersionManifest {
  versionId: string;
  purpose: "train" | "eval";
  createdAt: string;
  previousVersionId: string | null;
  recordIds: string[];
  /** 정렬한 레코드 식별자 전체의 해시 */
  digest: string;
  /** 직전 버전에는 있었으나 이번 버전에서 빠진 레코드 */
  excluded: string[];
}

interface State {
  records: Record<string, StoredRecord>;
  versions: VersionManifest[];
  /** 정규화한 글의 해시 → 그 글을 처음 보낸 레코드 */
  contentIndex: Record<string, string>;
  deliveries: Delivery[];
}

const ALLOWED_KEYS = new Set([
  "recordType",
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
const TYPES: DataType[] = ["instruction", "edit_op", "preference", "corrective_turn"];
// 자리만 잡아 둔 값. 실제 가중치는 공개하지 않는다.
const TYPE_WEIGHT: Record<DataType, number> = {
  instruction: 1,
  corrective_turn: 2,
  preference: 2,
  edit_op: 3,
};

const sha = (s: string) => NodeCrypto.createHash("sha256").update(s).digest("hex");
const normalizeText = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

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
  return errors;
}

export class Store {
  private readonly dir: string;
  private state: State;
  /** 기부자 키 ↔ 가명 식별자. 레코드·원장과 다른 파일에 둔다. 이 항목을 지우면 연결이 끊긴다 */
  private identity: Record<string, string>;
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
      ...this.load<Partial<State>>("state.json", {}),
    };
    this.identity = this.load<Record<string, string>>("identity.json", {});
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
    NodeFS.writeFileSync(
      NodePath.join(this.dir, "state.json"),
      JSON.stringify(this.state, null, 2),
      "utf8",
    );
    NodeFS.writeFileSync(
      NodePath.join(this.dir, "identity.json"),
      JSON.stringify(this.identity, null, 2),
      "utf8",
    );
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
      // 기기에서 거른 글을 서버가 한 번 더 검수한다. 저장되는 것은 검수를 지난 내용뿐이다.
      const review = reviewBody({ content: r.content, editOp: r.editOp, preference: r.preference });
      if (!review.ok) return { accepted: false, reason: review.reason };
      const body = review.body;
      // 같은 글을 두 사람이 보내도 각자의 레코드가 되게 가명 식별자를 함께 넣는다.
      const recordId = sha(JSON.stringify([pseudonym, r.recordType, r.provider, body]));
      if (this.state.records[recordId]) return { accepted: false, recordId, reason: "duplicate" };
      // 남이 먼저 보낸 글을 그대로 다시 보내면 받기는 하되 점수와 데이터셋에서 뺀다.
      const contentKey = contentKeyOf(r.recordType, body);
      const first = this.state.records[this.state.contentIndex[contentKey] ?? ""];
      const duplicateOf = first && !first.withdrawnAt ? first.recordId : undefined;
      if (duplicateOf === undefined) this.state.contentIndex[contentKey] = recordId;
      this.state.records[recordId] = {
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
   * 점수는 버전 목록에 처음 실릴 때 한 번 확정된다.
   */
  buildVersion(purpose: "train" | "eval", now: Date): VersionManifest {
    const wanted: UsageTag = purpose === "train" ? "train" : "eval_only";
    const now_ = now.toISOString();
    const recordIds = Object.values(this.state.records)
      .filter(
        (r) => r.usageTag === wanted && !r.withdrawnAt && r.body && r.duplicateOf === undefined,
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

  /** 철회. 내용을 지우고 점수 상태를 갱신한다. 다음 버전부터 빠지고 제외 목록에 실린다. */
  withdraw(donorKey: string, recordIds: string[] | "all", now: Date): string[] {
    const pseudonym = this.pseudonymFor(donorKey);
    const now_ = now.toISOString();
    const targets = Object.values(this.state.records).filter(
      (r) =>
        r.pseudonym === pseudonym &&
        !r.withdrawnAt &&
        (recordIds === "all" || recordIds.includes(r.recordId)),
    );
    for (const r of targets) {
      this.log({ pseudonym, event: "withdraw_requested", at: now_, recordId: r.recordId });
      r.withdrawnAt = now_;
      r.body = null;
      this.log({ pseudonym, event: "content_deleted", at: now_, recordId: r.recordId });
      if (r.scoreState === "provisional" || r.scoreState === "held") {
        r.scoreState = "cancelled";
        this.log({ pseudonym, event: "score_cancelled", at: now_, recordId: r.recordId });
      } else if (r.scoreState === "confirmed") {
        r.scoreState = "adjusted";
        this.log({ pseudonym, event: "score_adjusted", at: now_, recordId: r.recordId });
      }
    }
    this.promoteDuplicatesOf(targets.map((r) => r.recordId));
    this.save();
    return targets.map((r) => r.recordId);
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
    for (const r of Object.values(this.state.records)) {
      if (r.withdrawnAt) continue;
      const tag = serverUsageTag(policy, r.provider, r.recordType);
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
  ): Array<{ recordId: string; state: ScoreState; versionId?: string }> {
    const pseudonym = this.pseudonymFor(donorKey);
    return recordIds.flatMap((id) => {
      const r = this.state.records[id];
      if (!r || r.pseudonym !== pseudonym) return [];
      return [
        {
          recordId: id,
          state: r.scoreState,
          ...(r.confirmedIn === undefined ? {} : { versionId: r.confirmedIn }),
        },
      ];
    });
  }

  versions(): VersionManifest[] {
    return this.state.versions;
  }

  /** 납품용 식별자. 납품마다 salt가 달라 두 납품을 맞대어 같은 기부자나 레코드를 찾을 수 없다. */
  private releaseId(delivery: Pick<Delivery, "salt">, recordId: string): string {
    return NodeCrypto.createHmac("sha256", delivery.salt)
      .update(recordId)
      .digest("hex")
      .slice(0, 32);
  }

  /**
   * 데이터셋 버전 하나를 받는 곳에 넘길 파일로 만든다. 가명 식별자, 레코드 식별자, 받은 날짜는
   * 넣지 않고 받은 달만 넣는다. 이미 철회된 레코드와 허용 용도가 바뀌어 이 버전에 맞지 않게 된
   * 레코드는 뺀다.
   */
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
    const lines: string[] = [];
    const count = (map: Record<string, number>, key: string) => (map[key] = (map[key] ?? 0) + 1);
    const byType: Record<string, number> = {};
    const byProvider: Record<string, number> = {};
    const byMonth: Record<string, number> = {};
    const byConsent: Record<string, number> = {};
    const byPolicy: Record<string, number> = {};
    let withdrawn = 0;
    let usageChanged = 0;
    for (const id of version.recordIds) {
      const r = this.state.records[id];
      if (!r || r.withdrawnAt || !r.body) {
        withdrawn++;
        continue;
      }
      if (!allowedIn(version.purpose, r.usageTag)) {
        usageChanged++;
        continue;
      }
      delivery.recordIds.push(id);
      const month = r.receivedAt.slice(0, 7);
      count(byType, r.recordType);
      count(byProvider, r.provider);
      count(byMonth, month);
      count(byConsent, r.consentVersion);
      count(byPolicy, r.policyVersion);
      lines.push(
        JSON.stringify({
          id: this.releaseId(delivery, id),
          recordType: r.recordType,
          usageTag: r.usageTag,
          provider: r.provider,
          receivedMonth: month,
          ...r.body,
        }),
      );
    }
    const out = NodePath.join(this.dir, "deliveries", delivery.deliveryId);
    NodeFS.mkdirSync(out, { recursive: true });
    const dataPath = NodePath.join(out, "data.jsonl");
    const datasheetPath = NodePath.join(out, "datasheet.json");
    NodeFS.writeFileSync(dataPath, lines.length ? lines.join("\n") + "\n" : "", "utf8");
    const datasheet = {
      deliveryId: delivery.deliveryId,
      versionId,
      purpose: version.purpose,
      versionDigest: version.digest,
      recipient: delivery.recipient,
      createdAt: delivery.createdAt,
      records: lines.length,
      leftOutAsWithdrawn: withdrawn,
      leftOutAsUsageChanged: usageChanged,
      byRecordType: byType,
      byProvider,
      byReceivedMonth: byMonth,
      byConsentVersion: byConsent,
      byPolicyVersion: byPolicy,
      notes: [
        "사람이 입력창에 직접 쓴 글과 수정만 담았다. AI 답변과 붙여넣은 글은 기부자 기기에서 뺐다.",
        "개인정보는 기부자 기기에서 형식으로 알아볼 수 있는 것을 가렸고, 수집 서버가 받을 때와 이 버전을 만들 때 같은 방식으로 다시 가렸다. 라벨 없는 이름처럼 형식이 없는 것은 남을 수 있다.",
        "id는 이 납품에서만 쓰는 값이다. 기부자 식별자와 수집 서버의 레코드 식별자는 들어 있지 않다.",
        "기부자가 철회하거나 수집 정책이 바뀌어 더 쓸 수 없게 되거나, 넘긴 뒤에 수집 서버가 더 가린 것이 생기면 회수 목록의 ids에 id가 실린다. 받은 곳은 그 레코드를 지우고, 지운 뒤 만든 모델부터 쓰지 않는다.",
        "수집 정책이 바뀌어 평가에만 쓸 수 있게 된 레코드는 회수 목록의 trainingStopped에 실린다. 받은 곳은 그 레코드를 학습에 쓰지 않는다.",
        "usageTag가 eval_only인 레코드는 평가에만 쓴다.",
      ],
    };
    NodeFS.writeFileSync(datasheetPath, JSON.stringify(datasheet, null, 2), "utf8");
    this.state.deliveries.push(delivery);
    this.save();
    return { deliveryId: delivery.deliveryId, records: lines.length, dataPath, datasheetPath };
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
   * 회수 목록. ids는 납품한 뒤 철회됐거나 허용 용도가 수집 제외로 바뀌었거나 서버가 더 가린
   * 레코드로, 받은 곳이 지울 것이다. trainingStopped는 학습 허용에서 평가 한정으로 바뀌어 다음 학습용 버전에서 빠진
   * 레코드로, 받은 곳이 학습에 더 쓰지 않을 것이다.
   */
  recall(deliveryId: string): {
    deliveryId: string;
    recipient: string;
    ids: string[];
    trainingStopped: string[];
  } {
    const delivery = this.state.deliveries.find((d) => d.deliveryId === deliveryId);
    if (!delivery) throw new Error(`없는 납품: ${deliveryId}`);
    const purpose =
      this.state.versions.find((v) => v.versionId === delivery.versionId)?.purpose ?? "train";
    const ids: string[] = [];
    const trainingStopped: string[] = [];
    for (const id of delivery.recordIds) {
      const r = this.state.records[id];
      const staleCopy = r?.refinedAt !== undefined && r.refinedAt > delivery.createdAt;
      if (!r || r.withdrawnAt || r.usageTag === "excluded" || staleCopy) {
        ids.push(this.releaseId(delivery, id));
      } else if (!allowedIn(purpose, r.usageTag))
        trainingStopped.push(this.releaseId(delivery, id));
    }
    return { deliveryId, recipient: delivery.recipient, ids, trainingStopped };
  }

  /** 접근 기록을 둘 곳. */
  get directory(): string {
    return this.dir;
  }

  record(recordId: string): StoredRecord | undefined {
    return this.state.records[recordId];
  }
}
