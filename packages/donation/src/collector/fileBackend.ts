// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// 파일 저장소. 같은 PC에서 돌리는 개발·시험용이다. 전부 메모리에 올려 두고 요청이 끝날 때마다
// 데이터 폴더의 JSON 파일로 쓴다. 운영 배포는 Postgres 저장소를 쓴다.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { CollectionPolicy } from "../policy.ts";
import type { DonorProfile } from "../types.ts";
import { dependsOn, requestOf } from "./storage.ts";
import type {
  AccessEntry,
  Backend,
  Delivery,
  EndedTerms,
  LedgerEntry,
  RecordQuery,
  StoredRecord,
  Tx,
  UsageStat,
  VersionManifest,
} from "./storage.ts";

interface StateFile {
  records: Record<string, StoredRecord>;
  versions: VersionManifest[];
  contentIndex: Record<string, string>;
  deliveries: Delivery[];
  endedTerms: Record<string, EndedTerms>;
  publicSalts: Record<string, string>;
}

const mapOf = <T>(value: Record<string, T> | undefined) => new Map(Object.entries(value ?? {}));

/** 납품·공개 파일을 한 폴더 아래에 쓴다. */
export function writeReleaseFiles(
  root: string,
  folder: readonly string[],
  data: string,
  datasheet: string,
): { dataPath: string; datasheetPath: string } {
  const out = NodePath.join(root, ...folder);
  NodeFS.mkdirSync(out, { recursive: true });
  const dataPath = NodePath.join(out, "data.jsonl");
  const datasheetPath = NodePath.join(out, "datasheet.json");
  NodeFS.writeFileSync(dataPath, data, "utf8");
  NodeFS.writeFileSync(datasheetPath, datasheet, "utf8");
  return { dataPath, datasheetPath };
}

function matcher(q: RecordQuery): (r: StoredRecord) => boolean {
  const duplicateOf = q.duplicateOf && new Set(q.duplicateOf);
  const targets = q.dependsOn && new Set(q.dependsOn);
  return (r) =>
    (q.pseudonym === undefined || r.pseudonym === q.pseudonym) &&
    (!q.active || !r.withdrawnAt) &&
    (q.usageTag === undefined || r.usageTag === q.usageTag) &&
    (q.provider === undefined || r.provider === q.provider) &&
    (q.recordType === undefined || r.recordType === q.recordType) &&
    (q.ref === undefined || r.ref === q.ref) &&
    (q.sessionId === undefined || r.sessionId === q.sessionId) &&
    (duplicateOf === undefined ||
      (r.duplicateOf !== undefined && duplicateOf.has(r.duplicateOf))) &&
    (targets === undefined || dependsOn(r).some((id) => targets.has(id))) &&
    (q.termsId === undefined || r.termsId === q.termsId) &&
    (q.lineageTermsId === undefined || r.lineage?.termsId === q.lineageTermsId) &&
    (q.receivedBefore === undefined || r.receivedAt < q.receivedBefore);
}

export class FileBackend implements Backend {
  private readonly dir: string;
  private records = new Map<string, StoredRecord>();
  /** 받은 차례. 식별자로 고른 레코드도 받은 차례대로 돌려주는 데 쓴다 */
  private order = new Map<string, number>();
  private versionList: VersionManifest[] = [];
  private contentIndex = new Map<string, string>();
  private deliveryList: Delivery[] = [];
  private ended = new Map<string, EndedTerms>();
  private publicSalts = new Map<string, string>();
  /** 기부자 키 ↔ 가명 식별자. 레코드·원장과 다른 파일에 둔다 */
  private identity = new Map<string, string>();
  /** 가명 식별자 → 기여자 속성 정보. 레코드와 다른 파일에 둔다 */
  private profileMap = new Map<string, DonorProfile>();
  private tail: Pick<LedgerEntry, "seq" | "hash"> | undefined;
  /** 파일로 쓰지 않는다. 서버를 다시 띄우면 들어 있는 기본 표로 돌아간다 */
  private currentPolicy: CollectionPolicy | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  readonly staleOriginals: readonly string[];

  constructor(dir: string) {
    this.dir = dir;
    NodeFS.mkdirSync(dir, { recursive: true });
    this.load();
    const stale = new Set<string>();
    for (const r of this.records.values()) {
      if (r.withdrawnAt || r.duplicateOf === undefined) continue;
      if (this.records.get(r.duplicateOf)?.withdrawnAt) stale.add(r.duplicateOf);
    }
    this.staleOriginals = [...stale];
  }

  private read<T>(name: string, fallback: T): T {
    const p = NodePath.join(this.dir, name);
    return NodeFS.existsSync(p) ? (JSON.parse(NodeFS.readFileSync(p, "utf8")) as T) : fallback;
  }

  /** 파일에서 다시 읽는다. 실패한 요청이 메모리에 남긴 것을 버릴 때도 쓴다. */
  private load(): void {
    // 예전 형식의 파일에는 뒤에 생긴 칸이 없다.
    const state = this.read<Partial<StateFile>>("state.json", {});
    this.records = mapOf(state.records);
    this.order = new Map([...this.records.keys()].map((id, index) => [id, index]));
    this.versionList = state.versions ?? [];
    this.contentIndex = mapOf(state.contentIndex);
    this.deliveryList = state.deliveries ?? [];
    this.ended = mapOf(state.endedTerms);
    this.publicSalts = mapOf(state.publicSalts);
    this.identity = mapOf(this.read<Record<string, string>>("identity.json", {}));
    this.profileMap = mapOf(this.read<Record<string, DonorProfile>>("profiles.json", {}));
    const last = this.readLedger().at(-1);
    this.tail = last && { seq: last.seq, hash: last.hash };
  }

  private readLedger(): LedgerEntry[] {
    const p = NodePath.join(this.dir, "ledger.jsonl");
    if (!NodeFS.existsSync(p)) return [];
    return NodeFS.readFileSync(p, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
  }

  private save(ledger: readonly LedgerEntry[]): void {
    const state: StateFile = {
      records: Object.fromEntries(this.records),
      versions: this.versionList,
      contentIndex: Object.fromEntries(this.contentIndex),
      deliveries: this.deliveryList,
      endedTerms: Object.fromEntries(this.ended),
      publicSalts: Object.fromEntries(this.publicSalts),
    };
    const files = {
      "state.json": state,
      "identity.json": Object.fromEntries(this.identity),
      "profiles.json": Object.fromEntries(this.profileMap),
    };
    for (const [name, value] of Object.entries(files)) {
      NodeFS.writeFileSync(NodePath.join(this.dir, name), JSON.stringify(value, null, 2), "utf8");
    }
    if (ledger.length > 0) {
      NodeFS.appendFileSync(
        NodePath.join(this.dir, "ledger.jsonl"),
        ledger.map((entry) => JSON.stringify(entry) + "\n").join(""),
        "utf8",
      );
    }
  }

  transaction<T>(mode: "read" | "write", work: (tx: Tx) => Promise<T>): Promise<T> {
    const run = async () => {
      const ledger: LedgerEntry[] = [];
      const policy = { value: this.currentPolicy };
      try {
        const result = await work(this.tx(mode, ledger, policy));
        if (mode === "write") {
          this.save(ledger);
          this.tail = ledger.at(-1) ?? this.tail;
          this.currentPolicy = policy.value;
        }
        return result;
      } catch (error) {
        if (mode === "write") this.load();
        throw error;
      }
    };
    // 요청이 서로 끼어들지 않게 한 줄로 세운다.
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private tx(
    mode: "read" | "write",
    ledger: LedgerEntry[],
    policy: { value: CollectionPolicy | undefined },
  ): Tx {
    const writing = () => {
      if (mode === "read") throw new Error("읽기 트랜잭션에서는 쓸 수 없다");
    };
    return {
      pseudonym: async (keyHash) => this.identity.get(keyHash),
      putPseudonym: async (keyHash, pseudonym) => {
        writing();
        this.identity.set(keyHash, pseudonym);
      },
      profiles: async (pseudonyms) => {
        const found = new Map<string, DonorProfile>();
        for (const p of pseudonyms) {
          const profile = this.profileMap.get(p);
          if (profile) found.set(p, { ...profile });
        }
        return found;
      },
      putProfile: async (pseudonym, profile) => {
        writing();
        if (profile === undefined) this.profileMap.delete(pseudonym);
        else this.profileMap.set(pseudonym, { ...profile });
      },

      records: async (query) => {
        const picked = query.ids
          ? [...new Set(query.ids)]
              .flatMap((id) => this.records.get(id) ?? [])
              .sort((a, b) => this.order.get(a.recordId)! - this.order.get(b.recordId)!)
          : [...this.records.values()];
        return picked.filter(matcher(query)).map((r) => structuredClone(r));
      },
      putRecord: async (record) => {
        writing();
        if (!this.order.has(record.recordId)) this.order.set(record.recordId, this.order.size);
        this.records.set(record.recordId, structuredClone(record));
      },
      usageGroups: async () => {
        const groups = new Map<
          string,
          Pick<StoredRecord, "provider" | "recordType" | "usageTag">
        >();
        for (const { withdrawnAt, provider, recordType, usageTag } of this.records.values()) {
          if (withdrawnAt) continue;
          groups.set(JSON.stringify([provider, recordType, usageTag]), {
            provider,
            recordType,
            usageTag,
          });
        }
        return [...groups.values()];
      },
      usageCounts: async (recordTypes) => {
        const groups = new Map<string, UsageStat & { seen: Set<string> }>();
        for (const r of this.records.values()) {
          if (r.withdrawnAt || !recordTypes.some((type) => type === r.recordType)) continue;
          const stat = {
            provider: r.provider,
            request: requestOf(r),
            month: r.receivedAt.slice(0, 7),
          };
          const key = JSON.stringify(stat);
          const group = groups.get(key) ?? { ...stat, records: 0, donors: 0, seen: new Set() };
          group.records++;
          group.seen.add(r.pseudonym);
          groups.set(key, group);
        }
        return [...groups.values()].map(({ seen, ...stat }) => ({ ...stat, donors: seen.size }));
      },

      contentOwner: async (contentKey) => this.contentIndex.get(contentKey),
      putContentOwner: async (contentKey, recordId) => {
        writing();
        this.contentIndex.set(contentKey, recordId);
      },
      moveContent: async (fromRecordId, toRecordId) => {
        writing();
        for (const [key, id] of this.contentIndex) {
          if (id === fromRecordId) this.contentIndex.set(key, toRecordId);
        }
      },
      dropContent: async (recordIds) => {
        writing();
        const gone = new Set(recordIds);
        for (const [key, id] of this.contentIndex) {
          if (gone.has(id)) this.contentIndex.delete(key);
        }
      },

      endedTerms: async () => new Map(this.ended),
      putEndedTerms: async (termsId, ended) => {
        writing();
        this.ended.set(termsId, ended);
      },

      versions: async () => structuredClone(this.versionList),
      versionIds: async (purpose) =>
        this.versionList.filter((v) => v.purpose === purpose).map((v) => v.versionId),
      version: async (versionId) =>
        structuredClone(this.versionList.find((v) => v.versionId === versionId)),
      putVersion: async (manifest, publicSalt) => {
        writing();
        this.versionList.push(structuredClone(manifest));
        if (publicSalt !== undefined) this.publicSalts.set(manifest.versionId, publicSalt);
      },
      publicSalt: async (versionId) => this.publicSalts.get(versionId),

      deliveries: async () =>
        this.deliveryList.map((d) => ({
          deliveryId: d.deliveryId,
          versionId: d.versionId,
          recipient: d.recipient,
          createdAt: d.createdAt,
          records: d.recordIds.length,
        })),
      delivery: async (deliveryId) =>
        structuredClone(this.deliveryList.find((d) => d.deliveryId === deliveryId)),
      putDelivery: async (delivery) => {
        writing();
        this.deliveryList.push(structuredClone(delivery));
      },

      ledgerTail: async () => ledger.at(-1) ?? this.tail,
      appendLedger: async (entries) => {
        writing();
        ledger.push(...entries);
      },
      ledger: async () => [...this.readLedger(), ...ledger],

      policy: async () => policy.value,
      putPolicy: async (next) => {
        writing();
        policy.value = next;
      },
    };
  }

  async logAccess(entry: AccessEntry): Promise<void> {
    NodeFS.appendFileSync(
      NodePath.join(this.dir, `access-${entry.at.slice(0, 7)}.jsonl`),
      JSON.stringify(entry) + "\n",
      "utf8",
    );
  }

  async writeRelease(
    folder: readonly string[],
    data: string,
    datasheet: string,
  ): Promise<{ dataPath: string; datasheetPath: string }> {
    return writeReleaseFiles(this.dir, folder, data, datasheet);
  }
}
