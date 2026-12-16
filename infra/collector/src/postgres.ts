// 수집 서버의 Postgres 저장소. 레코드, 가명 대응표, 속성, 버전, 납품, 원장이 모두 행이고,
// 조회는 기부자나 식별자로 좁힌다. 규칙은 @t3tools/donation의 store.ts 하나뿐이다.
// 시각은 ISO 8601(UTC) 글자로 둔다. 규칙이 글자 순서로 견주고, 원장의 해시가 그 글자를 담는다.

import { writeReleaseFiles } from "@t3tools/donation/collector/fileBackend";
import { dependsOn, InputError, requestOf } from "@t3tools/donation/collector/storage";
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
} from "@t3tools/donation/collector/storage";
import type { CollectionPolicy, DataType, DonorProfile } from "@t3tools/donation";
import * as Pg from "pg";

/** 쓰는 요청을 한 줄로 세우는 잠금의 번호. 이 데이터베이스에서 이 서버만 쓰는 임의의 값이다. */
const WRITE_LOCK = "7403912660121";
const MAX_ROWS_PER_STATEMENT = 500;
const MAX_ROUTE_CHARS = 200;

export const TABLES = [
  "donor_identity",
  "donor_profiles",
  "records",
  "content_index",
  "ended_terms",
  "dataset_versions",
  "deliveries",
  "ledger",
  "settings",
  "access_log",
];

// doc는 jsonb가 아니라 json이다. 넣은 글자 그대로 두어 파일 저장소와 같은 모양으로 읽힌다.
// 접근 기록에는 주소를 둘 칸이 없다.
// 관리형 Postgres(Supabase 등)는 public 표를 REST로도 내보낸다. 행 수준 보안을 켜 두면 정책이 없어 그 길로는
// 아무것도 읽거나 쓰지 못한다. 표의 주인으로 붙는 이 서버는 영향을 받지 않는다. 이미 켜진 표는 건드리지 않는다.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS donor_identity (
  key_hash text PRIMARY KEY,
  pseudonym text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS donor_profiles (
  pseudonym text PRIMARY KEY,
  profile json NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  record_id text PRIMARY KEY,
  seq bigserial,
  pseudonym text NOT NULL,
  record_type text NOT NULL,
  provider text NOT NULL,
  usage_tag text NOT NULL,
  active boolean NOT NULL,
  ref text,
  session_id text,
  request text NOT NULL,
  received_at text NOT NULL,
  duplicate_of text,
  terms_id text,
  lineage_terms_id text,
  depends_on text[] NOT NULL,
  doc json NOT NULL
);
CREATE INDEX IF NOT EXISTS records_donor ON records (pseudonym, ref);
CREATE INDEX IF NOT EXISTS records_usage ON records (usage_tag, provider, record_type) WHERE active;
CREATE INDEX IF NOT EXISTS records_session ON records (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS records_duplicate ON records (duplicate_of) WHERE duplicate_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS records_depends ON records USING gin (depends_on);
CREATE TABLE IF NOT EXISTS content_index (
  content_key text PRIMARY KEY,
  record_id text NOT NULL
);
CREATE INDEX IF NOT EXISTS content_index_record ON content_index (record_id);
CREATE TABLE IF NOT EXISTS ended_terms (
  terms_id text PRIMARY KEY,
  ended_at text NOT NULL,
  keep_delivered boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS dataset_versions (
  version_id text PRIMARY KEY,
  seq serial,
  purpose text NOT NULL,
  manifest json NOT NULL,
  public_salt text
);
CREATE TABLE IF NOT EXISTS deliveries (
  delivery_id text PRIMARY KEY,
  seq serial,
  version_id text NOT NULL,
  recipient text NOT NULL,
  created_at text NOT NULL,
  salt text NOT NULL,
  records integer NOT NULL,
  record_ids json NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  seq integer PRIMARY KEY,
  hash text NOT NULL,
  line text NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value json NOT NULL
);
CREATE TABLE IF NOT EXISTS access_log (
  id bigserial PRIMARY KEY,
  at text NOT NULL,
  route text NOT NULL,
  status integer NOT NULL
);
DO $rls$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r'
      AND NOT c.relrowsecurity AND c.relname = ANY (ARRAY[${TABLES.map((table) => `'${table}'`).join(", ")}])
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END
$rls$;
`;

const RECORD_COLUMNS = [
  "pseudonym",
  "record_type",
  "provider",
  "usage_tag",
  "active",
  "ref",
  "session_id",
  "request",
  "received_at",
  "duplicate_of",
  "terms_id",
  "lineage_terms_id",
  "depends_on",
  "doc",
];
// 여러 행을 JSON 배열 하나로 넘겨 한 문장으로 넣는다. doc는 글자로 넘겨야 NUL 문자가 든 글도 들어간다.
const UPSERT_RECORDS = `
INSERT INTO records (record_id, ${RECORD_COLUMNS.join(", ")})
SELECT x.record_id, x.pseudonym, x.record_type, x.provider, x.usage_tag, x.active, x.ref,
  x.session_id, x.request, x.received_at, x.duplicate_of, x.terms_id, x.lineage_terms_id,
  ARRAY(SELECT json_array_elements_text(x.depends_on)), x.doc::json
FROM json_to_recordset($1::json) AS x(
  ord integer, record_id text, pseudonym text, record_type text, provider text, usage_tag text,
  active boolean, ref text, session_id text, request text, received_at text, duplicate_of text,
  terms_id text, lineage_terms_id text, depends_on json, doc text)
ORDER BY x.ord
ON CONFLICT (record_id) DO UPDATE SET
  ${RECORD_COLUMNS.map((column) => `${column} = excluded.${column}`).join(", ")}`;

const recordRow = (r: StoredRecord) => ({
  record_id: r.recordId,
  pseudonym: r.pseudonym,
  record_type: r.recordType,
  provider: r.provider,
  usage_tag: r.usageTag,
  active: !r.withdrawnAt,
  ref: r.ref,
  session_id: r.sessionId,
  request: requestOf(r),
  received_at: r.receivedAt,
  duplicate_of: r.duplicateOf,
  terms_id: r.termsId,
  lineage_terms_id: r.lineage?.termsId,
  depends_on: dependsOn(r),
  doc: JSON.stringify(r),
});

/** 표와 색인을 만든다. 이미 있으면 그대로 둔다. 차가운 시작이 겹쳐도 한 번에 하나만 돈다. */
export async function ensureSchema(pool: Pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`BEGIN; SELECT pg_advisory_xact_lock(${WRITE_LOCK}); ${SCHEMA} COMMIT;`);
    client.release();
  } catch (error) {
    client.release(true);
    throw error;
  }
}

/** DATABASE_URL(없으면 POSTGRES_URL)로 연결 풀을 만든다. DATABASE_CA_CERT(PEM)가 있으면 그 인증 기관으로 서버를 확인한다. */
export function poolFromEnv(env: Record<string, string | undefined>): Pg.Pool {
  // 빈 값으로 잡혀 있는 변수는 없는 것으로 본다.
  const connectionString = env.DATABASE_URL || env.POSTGRES_URL;
  if (!connectionString) throw new Error("DATABASE_URL이나 POSTGRES_URL이 있어야 한다");
  const config: Pg.PoolConfig = { connectionString, max: 3, connectionTimeoutMillis: 10_000 };
  const ca = env.DATABASE_CA_CERT;
  if (ca) {
    // 자체 인증 기관을 쓰는 곳(Supabase 등)은 그 인증서로 서버를 확인한다. pg는 주소의 sslmode가
    // ssl 설정을 덮어쓰므로 주소에서는 뺀다.
    const url = new URL(connectionString);
    url.searchParams.delete("sslmode");
    config.connectionString = url.toString();
    config.ssl = { ca, rejectUnauthorized: true };
  }
  const pool = new Pg.Pool(config);
  // 쉬던 연결이 끊겨도 프로세스를 죽이지 않는다. 다음 요청이 새로 잇는다.
  pool.on("error", () => undefined);
  return pool;
}

class PostgresTx implements Tx {
  private readonly client: Pg.PoolClient;
  /** 아직 보내지 않은 레코드 행. 다음 문장을 보내기 전에 한꺼번에 넣는다 */
  private readonly dirty = new Map<string, ReturnType<typeof recordRow>>();

  constructor(client: Pg.PoolClient) {
    this.client = client;
  }

  async flush(): Promise<void> {
    const rows = [...this.dirty.values()];
    this.dirty.clear();
    for (let from = 0; from < rows.length; from += MAX_ROWS_PER_STATEMENT) {
      const batch = rows.slice(from, from + MAX_ROWS_PER_STATEMENT);
      await this.client.query(UPSERT_RECORDS, [
        JSON.stringify(batch.map((row, ord) => ({ ord, ...row }))),
      ]);
    }
  }

  private async rows<Row extends Pg.QueryResultRow>(text: string, params: unknown[] = []) {
    await this.flush();
    return (await this.client.query<Row>(text, params)).rows;
  }

  async pseudonym(keyHash: string): Promise<string | undefined> {
    const [row] = await this.rows<{ pseudonym: string }>(
      "SELECT pseudonym FROM donor_identity WHERE key_hash = $1",
      [keyHash],
    );
    return row?.pseudonym;
  }

  async putPseudonym(keyHash: string, pseudonym: string): Promise<void> {
    await this.rows("INSERT INTO donor_identity (key_hash, pseudonym) VALUES ($1, $2)", [
      keyHash,
      pseudonym,
    ]);
  }

  async profiles(pseudonyms: readonly string[]): Promise<Map<string, DonorProfile>> {
    const rows = await this.rows<{ pseudonym: string; profile: DonorProfile }>(
      "SELECT pseudonym, profile FROM donor_profiles WHERE pseudonym = ANY($1::text[])",
      [pseudonyms],
    );
    return new Map(rows.map((row) => [row.pseudonym, row.profile]));
  }

  async putProfile(pseudonym: string, profile: DonorProfile | undefined): Promise<void> {
    if (profile === undefined) {
      await this.rows("DELETE FROM donor_profiles WHERE pseudonym = $1", [pseudonym]);
      return;
    }
    await this.rows(
      `INSERT INTO donor_profiles (pseudonym, profile) VALUES ($1, $2::json)
       ON CONFLICT (pseudonym) DO UPDATE SET profile = excluded.profile`,
      [pseudonym, JSON.stringify(profile)],
    );
  }

  async records(q: RecordQuery): Promise<StoredRecord[]> {
    // 요청에서 온 식별자에 Postgres가 글자로 받지 못하는 것이 섞여 있을 수 있다. 그런 레코드는 없다.
    const ids = q.ids?.filter((id) => !id.includes("\u0000"));
    if ([ids, q.duplicateOf, q.dependsOn].some((list) => list?.length === 0)) return [];
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (condition: (param: string) => string, value: unknown) => {
      if (value === undefined) return;
      params.push(value);
      where.push(condition(`$${params.length}`));
    };
    add((p) => `record_id = ANY(${p}::text[])`, ids);
    add((p) => `pseudonym = ${p}`, q.pseudonym);
    if (q.active) where.push("active");
    add((p) => `usage_tag = ${p}`, q.usageTag);
    add((p) => `provider = ${p}`, q.provider);
    add((p) => `record_type = ${p}`, q.recordType);
    add((p) => `ref = ${p}`, q.ref);
    add((p) => `session_id = ${p}`, q.sessionId);
    add((p) => `duplicate_of = ANY(${p}::text[])`, q.duplicateOf);
    add((p) => `depends_on && ${p}::text[]`, q.dependsOn);
    add((p) => `terms_id = ${p}`, q.termsId);
    add((p) => `lineage_terms_id = ${p}`, q.lineageTermsId);
    add((p) => `received_at < ${p}`, q.receivedBefore);
    const rows = await this.rows<{ doc: StoredRecord }>(
      `SELECT doc FROM records WHERE ${where.join(" AND ") || "true"} ORDER BY seq`,
      params,
    );
    return rows.map((row) => row.doc);
  }

  async putRecord(record: StoredRecord): Promise<void> {
    this.dirty.set(record.recordId, recordRow(record));
  }

  usageGroups() {
    return this.rows<Pick<StoredRecord, "provider" | "recordType" | "usageTag">>(
      `SELECT DISTINCT provider, record_type AS "recordType", usage_tag AS "usageTag"
       FROM records WHERE active`,
    );
  }

  usageCounts(recordTypes: readonly DataType[]) {
    return this.rows<UsageStat>(
      `SELECT provider, request, left(received_at, 7) AS month,
         count(*)::integer AS records, count(DISTINCT pseudonym)::integer AS donors
       FROM records WHERE active AND record_type = ANY($1::text[])
       GROUP BY provider, request, left(received_at, 7)`,
      [recordTypes],
    );
  }

  async contentOwner(contentKey: string): Promise<string | undefined> {
    const [row] = await this.rows<{ record_id: string }>(
      "SELECT record_id FROM content_index WHERE content_key = $1",
      [contentKey],
    );
    return row?.record_id;
  }

  async putContentOwner(contentKey: string, recordId: string): Promise<void> {
    await this.rows(
      `INSERT INTO content_index (content_key, record_id) VALUES ($1, $2)
       ON CONFLICT (content_key) DO UPDATE SET record_id = excluded.record_id`,
      [contentKey, recordId],
    );
  }

  async dropContent(recordIds: readonly string[]): Promise<void> {
    if (recordIds.length === 0) return;
    await this.rows("DELETE FROM content_index WHERE record_id = ANY($1::text[])", [recordIds]);
  }

  async moveContent(fromRecordId: string, toRecordId: string): Promise<void> {
    await this.rows("UPDATE content_index SET record_id = $2 WHERE record_id = $1", [
      fromRecordId,
      toRecordId,
    ]);
  }

  async endedTerms(): Promise<Map<string, EndedTerms>> {
    const rows = await this.rows<{ terms_id: string; ended_at: string; keep_delivered: boolean }>(
      "SELECT terms_id, ended_at, keep_delivered FROM ended_terms",
    );
    return new Map(
      rows.map((row) => [
        row.terms_id,
        { endedAt: row.ended_at, keepDelivered: row.keep_delivered },
      ]),
    );
  }

  async putEndedTerms(termsId: string, ended: EndedTerms): Promise<void> {
    await this.rows(
      `INSERT INTO ended_terms (terms_id, ended_at, keep_delivered) VALUES ($1, $2, $3)
       ON CONFLICT (terms_id) DO UPDATE
         SET ended_at = excluded.ended_at, keep_delivered = excluded.keep_delivered`,
      [termsId, ended.endedAt, ended.keepDelivered],
    );
  }

  async versions(): Promise<VersionManifest[]> {
    const rows = await this.rows<{ manifest: VersionManifest }>(
      "SELECT manifest FROM dataset_versions ORDER BY seq",
    );
    return rows.map((row) => row.manifest);
  }

  async versionIds(purpose: VersionManifest["purpose"]): Promise<string[]> {
    const rows = await this.rows<{ version_id: string }>(
      "SELECT version_id FROM dataset_versions WHERE purpose = $1 ORDER BY seq",
      [purpose],
    );
    return rows.map((row) => row.version_id);
  }

  async version(versionId: string): Promise<VersionManifest | undefined> {
    const [row] = await this.rows<{ manifest: VersionManifest }>(
      "SELECT manifest FROM dataset_versions WHERE version_id = $1",
      [versionId],
    );
    return row?.manifest;
  }

  async putVersion(manifest: VersionManifest, publicSalt?: string): Promise<void> {
    await this.rows(
      `INSERT INTO dataset_versions (version_id, purpose, manifest, public_salt)
       VALUES ($1, $2, $3::json, $4)`,
      [manifest.versionId, manifest.purpose, JSON.stringify(manifest), publicSalt ?? null],
    );
  }

  async publicSalt(versionId: string): Promise<string | undefined> {
    const [row] = await this.rows<{ public_salt: string | null }>(
      "SELECT public_salt FROM dataset_versions WHERE version_id = $1",
      [versionId],
    );
    return row?.public_salt ?? undefined;
  }

  deliveries() {
    return this.rows<Omit<Delivery, "salt" | "recordIds"> & { records: number }>(
      `SELECT delivery_id AS "deliveryId", version_id AS "versionId", recipient,
         created_at AS "createdAt", records
       FROM deliveries ORDER BY seq`,
    );
  }

  async delivery(deliveryId: string): Promise<Delivery | undefined> {
    const [row] = await this.rows<Delivery>(
      `SELECT delivery_id AS "deliveryId", version_id AS "versionId", recipient,
         created_at AS "createdAt", salt, record_ids AS "recordIds"
       FROM deliveries WHERE delivery_id = $1`,
      [deliveryId],
    );
    return row;
  }

  async putDelivery(d: Delivery): Promise<void> {
    await this.rows(
      `INSERT INTO deliveries
         (delivery_id, version_id, recipient, created_at, salt, records, record_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7::json)`,
      [
        d.deliveryId,
        d.versionId,
        d.recipient,
        d.createdAt,
        d.salt,
        d.recordIds.length,
        JSON.stringify(d.recordIds),
      ],
    );
  }

  async ledgerTail(): Promise<Pick<LedgerEntry, "seq" | "hash"> | undefined> {
    const [row] = await this.rows<Pick<LedgerEntry, "seq" | "hash">>(
      "SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1",
    );
    return row;
  }

  /** 줄은 만든 글자 그대로 둔다. 해시가 칸의 차례까지 담고 있어 다시 만든 글자로는 검증할 수 없다. */
  async appendLedger(entries: readonly LedgerEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const rows = entries.map((e) => ({ seq: e.seq, hash: e.hash, line: JSON.stringify(e) }));
    await this.rows(
      `INSERT INTO ledger (seq, hash, line)
       SELECT x.seq, x.hash, x.line
       FROM json_to_recordset($1::json) AS x(seq integer, hash text, line text)`,
      [JSON.stringify(rows)],
    );
  }

  async ledger(): Promise<LedgerEntry[]> {
    const rows = await this.rows<{ line: string }>("SELECT line FROM ledger ORDER BY seq");
    return rows.map((row) => JSON.parse(row.line) as LedgerEntry);
  }

  async policy(): Promise<CollectionPolicy | undefined> {
    const [row] = await this.rows<{ value: CollectionPolicy }>(
      "SELECT value FROM settings WHERE key = 'policy'",
    );
    return row?.value;
  }

  async putPolicy(policy: CollectionPolicy): Promise<void> {
    await this.rows(
      `INSERT INTO settings (key, value) VALUES ('policy', $1::json)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [JSON.stringify(policy)],
    );
  }
}

// 쓰는 요청은 잠금을 얻은 뒤의 문장마다 새로 읽어야 앞 요청이 끝난 모습을 본다. 그래서 READ
// COMMITTED다. 쓰다 멈춘 함수가 잠금을 쥔 채 남지 않게, 쉬는 트랜잭션은 서버가 끊는다.
const BEGIN_WRITE = `
BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '15s';
SET LOCAL idle_in_transaction_session_timeout = '60s';
SELECT pg_advisory_xact_lock(${WRITE_LOCK});`;
const BEGIN_READ = "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";

export class PostgresBackend implements Backend {
  private readonly pool: Pg.Pool;
  private readonly releaseDir: string | undefined;

  /** releaseDir은 납품·공개 파일을 둘 이 컴퓨터의 폴더다. 서버리스 함수에는 없다. */
  constructor(pool: Pg.Pool, options: { releaseDir?: string } = {}) {
    this.pool = pool;
    this.releaseDir = options.releaseDir;
  }

  private async begin(mode: "read" | "write"): Promise<Pg.PoolClient> {
    for (let attempt = 0; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query(mode === "write" ? BEGIN_WRITE : BEGIN_READ);
        return client;
      } catch (error) {
        client.release(true);
        // 얼어 있던 인스턴스의 풀에는 끊긴 연결이 남아 있을 수 있다. 아직 한 일이 없으니 한 번 더 잇는다.
        // 서버가 답한 오류(잠금을 기다리다 시간이 다 된 때 등)는 다시 해도 같으므로 그대로 올린다.
        if (attempt > 0 || error instanceof Pg.DatabaseError) throw error;
      }
    }
  }

  async transaction<T>(mode: "read" | "write", work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.begin(mode);
    try {
      const tx = new PostgresTx(client);
      const result = await work(tx);
      await tx.flush();
      await client.query("COMMIT");
      client.release();
      return result;
    } catch (error) {
      const broken = await client.query("ROLLBACK").then(
        () => false,
        () => true,
      );
      client.release(broken);
      throw error;
    }
  }

  async logAccess(entry: AccessEntry): Promise<void> {
    await this.pool.query("INSERT INTO access_log (at, route, status) VALUES ($1, $2, $3)", [
      entry.at,
      entry.route.slice(0, MAX_ROUTE_CHARS),
      entry.status,
    ]);
  }

  async writeRelease(
    folder: readonly string[],
    data: string,
    datasheet: string,
  ): Promise<{ dataPath: string; datasheetPath: string }> {
    if (this.releaseDir === undefined) {
      throw new InputError("이 서버에는 납품 파일을 둘 곳이 없다. 납품 도구(deliver)로 만든다");
    }
    return writeReleaseFiles(this.releaseDir, folder, data, datasheet);
  }
}
