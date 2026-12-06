// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalFetch:off -- the test drives the plain HTTP collector like any client would.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { createGateway } from "./collector/gateway.ts";
import { Store } from "./collector/store.ts";
import { DEFAULT_THRESHOLDS, processUserInput } from "./pipeline/index.ts";
import { DEFAULT_POLICY } from "./policy.ts";
import { OutboundQueue } from "./queue.ts";
import { sendDue, withdraw } from "./sender.ts";

const assert: typeof NodeAssert = NodeAssert;
const DONOR = "donor-key-0123456789abcdef";

NodeTest.test(
  "queued records reach the collector, land in the right dataset version, and withdrawal excludes them",
  async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-collector-"));
    const store = new Store(NodePath.join(dir, "server"));
    const server = createGateway(store);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
    try {
      const queue = new OutboundQueue(NodePath.join(dir, "queue.json"), 0);
      const context = {
        provider: "openai",
        policy: DEFAULT_POLICY,
        consentVersion: "consent-v1",
        sessionId: "thread-1",
        thresholds: DEFAULT_THRESHOLDS,
        now: new Date(0),
      };
      const prior = ["서울의 인구는 약 1200만 명입니다."];
      for (const record of [
        ...processUserInput({ text: "서울 인구가 몇 명인지 알려줘" }, [], context),
        ...processUserInput({ text: "아니, 930만 명이야" }, prior, context),
      ]) {
        queue.enqueue(record, new Date(0));
      }
      const report = await sendDue(queue, endpoint, DONOR);
      assert.deepEqual([report.sent, report.duplicates, report.rejected], [2, 0, []]);
      assert.equal(report.delivered.length, 2);
      assert.equal(queue.list().length, 0);

      const train = store.buildVersion("train", new Date(1));
      const evaluation = store.buildVersion("eval", new Date(1));
      assert.equal(train.recordIds.length, 1);
      assert.equal(evaluation.recordIds.length, 1);

      assert.deepEqual(await withdraw(endpoint, DONOR, [...train.recordIds]), train.recordIds);
      const next = store.buildVersion("train", new Date(2));
      assert.deepEqual(next.excluded, train.recordIds);
      assert.equal(store.verifyLedger(), true);
    } finally {
      server.close();
    }
  },
);

NodeTest.test("민감할 수 있는 항목은 허락하기 전까지 보내지 않는다", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-queue-"));
  const queue = new OutboundQueue(NodePath.join(dir, "queue.json"), 0);
  const context = {
    provider: "openai",
    policy: DEFAULT_POLICY,
    consentVersion: "consent-test",
    sessionId: "s",
    thresholds: DEFAULT_THRESHOLDS,
    now: new Date(0),
  };
  const [plain] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], context);
  const [health] = processUserInput({ text: "우울증 진단을 받았는데 일정표를 짜줘" }, [], context);
  queue.enqueue(plain!, new Date(0));
  const flagged = queue.enqueue(health!, new Date(0));
  assert.deepEqual(flagged.sensitive, ["health"]);
  assert.equal("sensitive" in flagged.record, false);
  assert.equal(queue.due(new Date(1)).length, 1);
  assert.equal(queue.approve(flagged.id), true);
  assert.equal(queue.due(new Date(1)).length, 2);
});

NodeTest.test(
  "다른 기부자가 같은 글을 보내면 점수와 데이터셋에서 빼고, 납품 파일과 회수 목록을 만든다",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-delivery-"));
    const store = new Store(dir);
    const context = {
      provider: "openai",
      policy: DEFAULT_POLICY,
      consentVersion: "consent-test",
      sessionId: "s",
      thresholds: DEFAULT_THRESHOLDS,
      now: new Date(0),
    };
    const [a] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], context);
    const [b] = processUserInput({ text: "로그인  화면을 고쳐줘" }, [], context);
    const [c] = processUserInput({ text: "회원가입 폼 검증을 추가해줘" }, [], context);
    const [first] = store.receive(DONOR, [a, c], DEFAULT_POLICY, new Date("2026-11-03T00:00:00Z"));
    const [copy] = store.receive("other-donor-0123456789", [b], DEFAULT_POLICY, new Date(1));
    assert.equal(store.record(copy!.recordId!)!.duplicateOf, first!.recordId);
    assert.equal(store.record(copy!.recordId!)!.score, 0);

    const version = store.buildVersion("train", new Date(2));
    assert.equal(version.recordIds.length, 2);
    assert.equal(version.recordIds.includes(copy!.recordId!), false);

    const delivery = store.createDelivery(version.versionId, "연구기관 A", new Date(3));
    const lines = NodeFS.readFileSync(delivery.dataPath, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    const row = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(Object.keys(row).sort(), [
      "content",
      "id",
      "provider",
      "receivedMonth",
      "recordType",
      "usageTag",
    ]);
    assert.equal(lines.join("").includes(first!.recordId!), false);
    const sheet = JSON.parse(NodeFS.readFileSync(delivery.datasheetPath, "utf8")) as {
      records: number;
    };
    assert.equal(sheet.records, 2);

    assert.deepEqual(store.recall(delivery.deliveryId).ids, []);
    store.withdraw(DONOR, [first!.recordId!], new Date(4));
    const recalled = store.recall(delivery.deliveryId).ids;
    assert.equal(recalled.length, 1);
    assert.equal(
      lines.some((line) => line.includes(recalled[0]!)),
      true,
    );
    // 먼저 보낸 글이 철회되면 같은 글의 다음 레코드가 데이터셋에 들어간다.
    assert.equal(
      store.buildVersion("train", new Date(5)).recordIds.includes(copy!.recordId!),
      true,
    );
  },
);

NodeTest.test("수집 서버는 요청 수를 제한하고, 접근 기록에 기부자 IP를 남기지 않는다", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-gateway-"));
  const store = new Store(dir);
  const server = createGateway(store, {
    adminToken: "admin-token-0123456789",
    rateLimit: { perDonor: 2 },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  try {
    const me = () => fetch(`${base}/v1/me`, { headers: { "x-donor-key": DONOR } });
    const ok = await me();
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ok.headers.get("cache-control"), "no-store");
    await me();
    const limited = await me();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    const admin = await fetch(`${base}/v1/admin/deliveries`, {
      headers: { "x-admin-token": "admin-token-0123456789" },
    });
    assert.equal(admin.status, 200);
    const tooMany = await fetch(`${base}/v1/contributions`, {
      method: "POST",
      headers: { "x-donor-key": "another-donor-0123456789" },
      body: JSON.stringify({ records: Array.from({ length: 201 }, () => ({})) }),
    });
    assert.equal(tooMany.status, 413);
  } finally {
    server.close();
  }
  const logs = NodeFS.readdirSync(dir).filter((name) => name.startsWith("access-"));
  assert.equal(logs.length, 1);
  const entries = NodeFS.readFileSync(NodePath.join(dir, logs[0]!), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(entries.length, 5);
  assert.equal(
    entries.filter((e) => e.route === "GET /v1/me").every((e) => !("ip" in e)),
    true,
  );
  assert.equal(entries.find((e) => e.route === "GET /v1/admin/deliveries")?.ip, "127.0.0.1");
  assert.equal(JSON.stringify(entries).includes(DONOR), false);
});
