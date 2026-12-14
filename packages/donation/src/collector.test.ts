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
import { Store, validateRecord } from "./collector/store.ts";
import { DEFAULT_THRESHOLDS, processUserInput } from "./pipeline/index.ts";
import { DEFAULT_POLICY } from "./policy.ts";
import { OutboundQueue, QUEUE_KEEP_MS } from "./queue.ts";
import { recordStatus, sendDue, withdraw } from "./sender.ts";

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

NodeTest.test(
  "중복 원본이 철회되면 가장 먼저 받은 하나만 새 원본이 되고, 같은 글은 한 번만 실린다",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-dedup-"));
    const store = new Store(dir);
    const context = {
      provider: "openai",
      policy: DEFAULT_POLICY,
      consentVersion: "consent-test",
      sessionId: "s",
      thresholds: DEFAULT_THRESHOLDS,
      now: new Date(0),
    };
    const [text] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], context);
    const send = (donor: string, at: number) =>
      store.receive(donor, [text], DEFAULT_POLICY, new Date(at))[0]!.recordId!;
    const original = send(DONOR, 0);
    const second = send("donor-b-0123456789abcdef", 1);
    const third = send("donor-c-0123456789abcdef", 2);
    store.withdraw(DONOR, [original], new Date(3));
    assert.equal(store.record(second)!.duplicateOf, undefined);
    assert.equal(store.record(second)!.score > 0, true);
    assert.equal(store.record(third)!.duplicateOf, second);
    assert.equal(store.record(third)!.score, 0);
    // 원본 철회 뒤에 들어온 같은 글도 새 원본을 가리킨다.
    const later = send("donor-d-0123456789abcdef", 4);
    assert.equal(store.record(later)!.duplicateOf, second);
    assert.deepEqual(store.buildVersion("train", new Date(5)).recordIds, [second]);
    // 저장소를 다시 열어도 그대로다.
    assert.deepEqual(new Store(dir).buildVersion("train", new Date(6)).recordIds, [second]);
  },
);

NodeTest.test("수집 정책이 바뀌어 학습용에서 빠진 레코드도 회수 목록에 실린다", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-recall-"));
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
  const [b] = processUserInput({ text: "회원가입 폼 검증을 추가해줘" }, [], {
    ...context,
    provider: "anthropic",
  });
  store.receive(DONOR, [a, b], DEFAULT_POLICY, new Date(0));
  const version = store.buildVersion("train", new Date(1));
  assert.equal(version.recordIds.length, 2);
  const delivery = store.createDelivery(version.versionId, "연구기관 A", new Date(2));
  const lines = NodeFS.readFileSync(delivery.dataPath, "utf8").trim().split("\n");
  const idOf = (provider: string) =>
    lines
      .map((line) => JSON.parse(line) as { id: string; provider: string })
      .find((row) => row.provider === provider)!.id;

  const policy = structuredClone(DEFAULT_POLICY);
  policy.version = "2027-01-01";
  policy.classes.restricted.instruction = "eval_only";
  policy.providers.anthropic = "excluded";
  assert.equal(store.applyPolicy(policy, new Date(3)).length, 2);
  assert.deepEqual(store.buildVersion("train", new Date(4)).excluded, [...version.recordIds]);
  const recall = store.recall(delivery.deliveryId);
  assert.deepEqual(recall.ids, [idOf("anthropic")]);
  assert.deepEqual(recall.trainingStopped, [idOf("openai")]);
  // 정책이 바뀐 뒤 같은 버전을 다시 넘기면 맞지 않게 된 레코드는 빠진다.
  assert.equal(store.createDelivery(version.versionId, "연구기관 B", new Date(5)).records, 0);
});

NodeTest.test("정책 표에 없는 서비스는 기기와 수집 서버 모두 수집하지 않는다", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-unknown-"));
  const store = new Store(dir);
  const context = {
    provider: "openai",
    policy: DEFAULT_POLICY,
    consentVersion: "consent-test",
    sessionId: "s",
    thresholds: DEFAULT_THRESHOLDS,
    now: new Date(0),
  };
  assert.deepEqual(
    processUserInput({ text: "로그인 화면을 고쳐줘" }, [], { ...context, provider: "new-ai" }),
    [],
  );
  const [known] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], context);
  const unknown = { ...known!, provider: "new-ai", providerClass: "restricted" };
  // 서버에 내려받은 표의 기본 분류가 느슨해도 표에 없는 서비스는 받지 않는다.
  const lenient = { ...DEFAULT_POLICY, defaultClass: "unrestricted" as const };
  assert.deepEqual(store.receive(DONOR, [unknown], lenient, new Date(0)), [
    { accepted: false, reason: "수집 제외 사업자" },
  ]);
});

NodeTest.test("검사 정보에는 기준값 숫자 대신 기준값 식별자만 담는다", () => {
  const [record] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], {
    provider: "openai",
    policy: DEFAULT_POLICY,
    consentVersion: "consent-test",
    sessionId: "s",
    thresholds: DEFAULT_THRESHOLDS,
    now: new Date(0),
  });
  assert.deepEqual(Object.keys(record!.similarityCheck).sort(), [
    "method",
    "thresholdId",
    "unitsChecked",
    "unitsDropped",
  ]);
  assert.equal(record!.similarityCheck.thresholdId, DEFAULT_THRESHOLDS.id);
  assert.deepEqual(validateRecord(record), []);
  const { thresholdId: _id, ...rest } = record!.similarityCheck;
  assert.deepEqual(validateRecord({ ...record, similarityCheck: { ...rest, threshold: 0.6 } }), [
    "유사도 검사 정보가 없다",
  ]);
  assert.deepEqual(
    validateRecord({ ...record, similarityCheck: { ...record!.similarityCheck, threshold: 0.6 } }),
    ["검사 정보에 형식에 없는 필드: threshold"],
  );
});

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

NodeTest.test(
  "수집 서버는 받은 글을 한 번 더 검수하고, 보낸 사람은 그 글이 어디까지 갔는지 볼 수 있다",
  async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-review-"));
    const store = new Store(dir);
    const server = createGateway(store);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
    try {
      const [clean] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], {
        provider: "openai",
        policy: DEFAULT_POLICY,
        consentVersion: "consent-test",
        sessionId: "s",
        thresholds: DEFAULT_THRESHOLDS,
        now: new Date(0),
      });
      // 기기 쪽 가리기를 거치지 않은 것처럼 보낸 글.
      const unmasked = {
        ...clean!,
        content: "담당자 번호는 010-1234-5678 이니까 문자 문구를 써줘",
      };
      const onlyNumber = { ...clean!, content: "010-1234-5678" };
      const [passed, refined, emptied] = store.receive(
        DONOR,
        [clean, unmasked, onlyNumber],
        DEFAULT_POLICY,
        new Date("2026-12-01T00:00:00Z"),
      );
      assert.equal(passed!.review, "passed");
      assert.equal(refined!.review, "refined");
      assert.deepEqual(emptied, { accepted: false, reason: "가린 뒤 남은 글이 없다" });
      const kept = store.record(refined!.recordId!)!;
      assert.equal(kept.body!.content, "담당자 번호는 [전화번호] 이니까 문자 문구를 써줘");
      assert.equal(JSON.stringify(store.ledger()).includes("010-1234-5678"), false);
      assert.equal(store.ledger().filter((e) => e.event === "refined").length, 1);

      const ids = [passed!.recordId!, refined!.recordId!];
      assert.deepEqual(
        (await recordStatus(endpoint, DONOR, ids)).map((r) => r.status),
        ["stored", "stored"],
      );
      assert.deepEqual(await recordStatus(endpoint, "other-donor-0123456789", ids), []);

      // 넘긴 뒤에 규칙이 나아져 더 가릴 것이 생기면, 다음 버전을 만들 때 가리고 회수 목록에 싣는다.
      const first = store.buildVersion("train", new Date("2026-12-02T00:00:00Z"));
      const delivery = store.createDelivery(
        first.versionId,
        "연구소",
        new Date("2026-12-03T00:00:00Z"),
      );
      store.record(passed!.recordId!)!.body = {
        content: "kim@example.com 으로 보낼 안내문을 써줘",
      };
      const second = store.buildVersion("train", new Date("2026-12-04T00:00:00Z"));
      assert.deepEqual(second.recordIds, first.recordIds);
      assert.equal(
        store.record(passed!.recordId!)!.body!.content,
        "[이메일] 으로 보낼 안내문을 써줘",
      );
      assert.equal(store.recall(delivery.deliveryId).ids.length, 1);
      assert.deepEqual(await recordStatus(endpoint, DONOR, [passed!.recordId!]), [
        { recordId: passed!.recordId!, status: "included", versionId: first.versionId },
      ]);
      assert.equal(store.verifyLedger(), true);
    } finally {
      server.close();
    }
  },
);

NodeTest.test("보관 기간이 지나도록 나가지 못한 항목은 보내지 않고 지운다", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-expire-"));
  const queue = new OutboundQueue(NodePath.join(dir, "queue.json"));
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
  const [belief] = processUserInput({ text: "교회 주보에 실을 글을 다듬어줘" }, [], context);
  queue.enqueue(plain!, new Date(0));
  queue.enqueue(health!, new Date(0));
  queue.approve(queue.enqueue(belief!, new Date(0)).id);
  assert.equal(queue.expire(new Date(QUEUE_KEEP_MS - 1)), 0);
  const [later] = processUserInput({ text: "표 머리글을 굵게 해줘" }, [], {
    ...context,
    now: new Date(1),
  });
  queue.enqueue(later!, new Date(1));
  assert.equal(queue.expire(new Date(QUEUE_KEEP_MS)), 3);
  assert.deepEqual(
    queue.list().map((item) => item.record.content),
    [later!.content],
  );
});
