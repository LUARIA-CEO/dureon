// @effect-diagnostics nodeBuiltinImport:off -- the test drives plain Node APIs.
// @effect-diagnostics globalDate:off -- the collector takes plain dates.
// @effect-diagnostics globalFetch:off -- the test drives the plain HTTP collector like any client would.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { DEFAULT_POLICY } from "@t3tools/donation";
import { createGateway } from "@t3tools/donation/collector";
import type { AccessEntry, StoredRecord } from "@t3tools/donation/collector/storage";
import { Store } from "@t3tools/donation/collector/store";
import { collectorSuite } from "@t3tools/donation/collector/suite";
import * as Pg from "pg";
import { startPglite } from "./pgliteServer.ts";
import { ensureSchema, PostgresBackend, TABLES } from "./postgres.ts";

const assert: typeof NodeAssert = NodeAssert;
const DONOR = "donor-key-0123456789abcdef";
const ADMIN = { "x-admin-token": "admin-token-0123456789" };

const database = await startPglite();
const pool = new Pg.Pool({ connectionString: database.url, max: 1 });
await ensureSchema(pool);
NodeTest.after(async () => {
  await pool.end();
  await database.stop();
});

const empty = () => pool.query(`TRUNCATE ${TABLES.join(", ")} RESTART IDENTITY`);
const instruction = (content: string) => ({
  recordType: "instruction",
  content,
  provider: "openai",
  providerClass: "restricted",
  usageTag: "train",
  policyVersion: DEFAULT_POLICY.version,
  consentVersion: "consent-test",
  sessionId: "s",
  inputSource: { typedChars: content.length, pastedChars: 0 },
  similarityCheck: { method: "char-3gram-containment", thresholdId: "t", unitsChecked: 1 },
  piiRemoved: { total: 0 },
  createdAt: new Date(0).toISOString(),
});

collectorSuite({
  adminIp: undefined,
  open: async () => {
    await empty();
    const releaseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "collector-pg-"));
    return {
      backend: new PostgresBackend(pool, { releaseDir }),
      again: () => new PostgresBackend(pool, { releaseDir }),
      accessLog: async () =>
        (await pool.query<AccessEntry>("SELECT at, route, status FROM access_log ORDER BY id"))
          .rows,
    };
  },
});

NodeTest.test("표 만들기는 자료가 있어도 다시 돌릴 수 있다", async () => {
  await empty();
  const store = new Store(new PostgresBackend(pool));
  const [kept] = await store.receive(
    DONOR,
    [instruction("달력을 만들어줘")],
    DEFAULT_POLICY,
    new Date(0),
  );
  await ensureSchema(pool);
  await ensureSchema(pool);
  assert.equal((await store.record(kept!.recordId!))!.body!.content, "달력을 만들어줘");
  assert.equal(await store.verifyLedger(), true);
  await store.withdraw(DONOR, [kept!.recordId!], new Date(1));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM content_index")).rows[0].n, 0);
  const open = await pool.query(
    "SELECT relname FROM pg_class WHERE relname = ANY ($1) AND relkind = 'r' AND NOT relrowsecurity",
    [TABLES],
  );
  assert.deepEqual(open.rows, []);
});

NodeTest.test(
  "파일을 둘 곳이 없는 서버는 납품을 만들지 않고 납품 기록도 남기지 않는다",
  async () => {
    await empty();
    const store = new Store(new PostgresBackend(pool));
    await store.receive(DONOR, [instruction("달력을 만들어줘")], DEFAULT_POLICY, new Date(0));
    const version = await store.buildVersion("train", new Date(1));
    const server = createGateway(store, { adminToken: ADMIN["x-admin-token"] });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
    try {
      const made = await fetch(`${base}/v1/admin/deliveries`, {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ versionId: version.versionId, recipient: "연구기관 A" }),
      });
      assert.equal(made.status, 400);
      assert.match(((await made.json()) as { error: string }).error, /납품 파일을 둘 곳이 없다/);
      const listed = await fetch(`${base}/v1/admin/deliveries`, { headers: ADMIN });
      assert.deepEqual(await listed.json(), []);
    } finally {
      server.close();
    }
  },
);

NodeTest.test(
  "Postgres가 글자로 받지 못하는 문자가 든 글과 식별자도 요청을 깨뜨리지 않는다",
  async () => {
    await empty();
    const store = new Store(new PostgresBackend(pool));
    const content = "표 머리글을 굵게\u0000 해줘";
    const [kept] = await store.receive(DONOR, [instruction(content)], DEFAULT_POLICY, new Date(0));
    assert.equal(kept!.accepted, true);
    assert.equal((await store.record(kept!.recordId!))!.body!.content, content);
    assert.deepEqual(await store.status(DONOR, ["\u0000", kept!.recordId!]), [
      { recordId: kept!.recordId!, state: "provisional" },
    ]);
  },
);

NodeTest.test("한 요청에서 고친 레코드가 많아도 받은 차례를 지켜 모두 넣는다", async () => {
  await empty();
  const backend = new PostgresBackend(pool);
  const ids = Array.from({ length: 1201 }, (_, n) => `${(n * 7919) % 1201}`.padStart(8, "0"));
  const row = (recordId: string): StoredRecord => ({
    recordId,
    pseudonym: "p",
    recordType: "instruction",
    provider: "openai",
    usageTag: "train",
    policyVersion: "v",
    consentVersion: "c",
    body: { content: "글" },
    scoreState: "provisional",
    score: 1,
    receivedAt: new Date(0).toISOString(),
  });
  await backend.transaction("write", async (tx) => {
    for (const id of ids) await tx.putRecord(row(id));
  });
  const stored = await backend.transaction("read", (tx) => tx.records({ pseudonym: "p" }));
  assert.deepEqual(
    stored.map((r) => r.recordId),
    ids,
  );
});
