// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalFetch:off -- the test drives the plain HTTP collector like any client would.
// 수집 서버의 동작 시험. 저장소마다 같은 시험을 돌린다. 파일 저장소는 이 패키지의 시험이,
// Postgres 저장소는 그 저장소가 있는 패키지의 시험이 부른다.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { DEFAULT_THRESHOLDS, processUserInput } from "../pipeline/index.ts";
import { emptyPiiInfo } from "../pipeline/pii.ts";
import type { CollectionPolicy } from "../policy.ts";
import { DEFAULT_POLICY } from "../policy.ts";
import { OutboundQueue } from "../queue.ts";
import { recordStatus, sendDue, withdraw } from "../sender.ts";
import { createGateway } from "./gateway.ts";
import type { GatewayOptions } from "./gateway.ts";
import type { AccessEntry, Backend } from "./storage.ts";
import { Store } from "./store.ts";

export interface OpenedBackend {
  backend: Backend;
  /** 같은 자료를 새로 연다 */
  again(): Backend;
  accessLog(): Promise<AccessEntry[]>;
}

export interface SuiteHarness {
  /** 빈 저장소를 연다 */
  open(): Promise<OpenedBackend>;
  /** 관리 요청의 접근 기록에 남는 IP. 남기지 않는 저장소는 undefined */
  adminIp: string | undefined;
}

const assert: typeof NodeAssert = NodeAssert;
const DONOR = "donor-key-0123456789abcdef";

const OPEN_MODELS = [
  { modelId: "open-model-1", digest: "1".repeat(64), termsId: "open-terms@1" },
  { modelId: "open-model-2", digest: "2".repeat(64), termsId: "open-terms@2" },
].map((model) => ({ ...model, provider: "local-open-model" }));
const OPEN_POLICY: CollectionPolicy = { ...DEFAULT_POLICY, registeredModels: OPEN_MODELS };
const ADMIN = { "x-admin-token": "admin-token-0123456789" };
const CONTEXT = {
  provider: "openai",
  policy: DEFAULT_POLICY,
  consentVersion: "consent-test",
  sessionId: "s",
  thresholds: DEFAULT_THRESHOLDS,
  now: new Date(0),
};

/** 답변을 내보내도 되는 서비스에서 보낸 레코드. 새 필드는 extra로 얹는다. */
const record = (content: string, extra: Record<string, unknown> = {}) => ({
  recordType: "instruction",
  content,
  provider: "local-open-model",
  providerClass: "unrestricted",
  usageTag: "train",
  policyVersion: DEFAULT_POLICY.version,
  consentVersion: "consent-test",
  sessionId: "s",
  inputSource: { typedChars: content.length, pastedChars: 0 },
  similarityCheck: {
    method: "char-3gram-containment",
    thresholdId: DEFAULT_THRESHOLDS.id,
    unitsChecked: 1,
    unitsDropped: 0,
  },
  piiRemoved: emptyPiiInfo(),
  createdAt: new Date(0).toISOString(),
  ...extra,
});
const exchange = (content: string, modelText: string, model = OPEN_MODELS[0]!) =>
  record(content, {
    format: 2,
    modelText,
    modelId: model.modelId,
    termsId: model.termsId,
    recipients: "any",
  });
const contextOf = (turn: number, request = "write") => ({
  rules: "context-v1",
  turn,
  gap: "first",
  request,
  length: "s",
  script: "hangul",
});
const donorKey = (n: number) => `donor-${n}-0123456789abcdef`;
const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const rowsOf = (path: string) =>
  NodeFS.readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

async function listen(store: Store, options: GatewayOptions) {
  const server = createGateway(store, options);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  return { base, close: () => server.close() };
}

async function serve(store: Store, clock: () => Date, options: GatewayOptions = {}) {
  const { base, close } = await listen(store, {
    policy: OPEN_POLICY,
    adminToken: ADMIN["x-admin-token"],
    now: clock,
    ...options,
  });
  const call = async (path: string, headers: Record<string, string> = {}, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { call, close };
}

export function collectorSuite(harness: SuiteHarness): void {
  const fresh = async () => new Store((await harness.open()).backend);

  NodeTest.test(
    "queued records reach the collector, land in the right dataset version, and withdrawal excludes them",
    async () => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-collector-"));
      const store = await fresh();
      const { base: endpoint, close } = await listen(store, {});
      try {
        const queue = new OutboundQueue(NodePath.join(dir, "queue.json"), 0);
        const context = { ...CONTEXT, consentVersion: "consent-v1", sessionId: "thread-1" };
        const prior = ["서울의 인구는 약 1200만 명입니다."];
        for (const item of [
          ...processUserInput({ text: "서울 인구가 몇 명인지 알려줘" }, [], context),
          ...processUserInput({ text: "아니, 930만 명이야" }, prior, context),
        ]) {
          queue.enqueue(item, new Date(0));
        }
        const report = await sendDue(queue, endpoint, DONOR);
        assert.deepEqual([report.sent, report.duplicates, report.rejected], [2, 0, []]);
        assert.equal(report.delivered.length, 2);
        assert.equal(queue.list().length, 0);

        const train = await store.buildVersion("train", new Date(1));
        const evaluation = await store.buildVersion("eval", new Date(1));
        assert.equal(train.recordIds.length, 1);
        assert.equal(evaluation.recordIds.length, 1);

        assert.deepEqual(await withdraw(endpoint, DONOR, [...train.recordIds]), train.recordIds);
        const next = await store.buildVersion("train", new Date(2));
        assert.deepEqual(next.excluded, train.recordIds);
        assert.equal(await store.verifyLedger(), true);
      } finally {
        close();
      }
    },
  );

  NodeTest.test(
    "다른 기부자가 같은 글을 보내면 점수와 데이터셋에서 빼고, 납품 파일과 회수 목록을 만든다",
    async () => {
      const store = await fresh();
      const [a] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], CONTEXT);
      const [b] = processUserInput({ text: "로그인  화면을 고쳐줘" }, [], CONTEXT);
      const [c] = processUserInput({ text: "회원가입 폼 검증을 추가해줘" }, [], CONTEXT);
      const [first] = await store.receive(
        DONOR,
        [a, c],
        DEFAULT_POLICY,
        new Date("2026-11-03T00:00:00Z"),
      );
      const [copy] = await store.receive(
        "other-donor-0123456789",
        [b],
        DEFAULT_POLICY,
        new Date(1),
      );
      assert.equal((await store.record(copy!.recordId!))!.duplicateOf, first!.recordId);
      assert.equal((await store.record(copy!.recordId!))!.score, 0);

      const version = await store.buildVersion("train", new Date(2));
      assert.equal(version.recordIds.length, 2);
      assert.equal(version.recordIds.includes(copy!.recordId!), false);

      const delivery = await store.createDelivery(version.versionId, "연구기관 A", new Date(3));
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

      assert.deepEqual((await store.recall(delivery.deliveryId)).ids, []);
      await store.withdraw(DONOR, [first!.recordId!], new Date(4));
      const recalled = (await store.recall(delivery.deliveryId)).ids;
      assert.equal(recalled.length, 1);
      assert.equal(
        lines.some((line) => line.includes(recalled[0]!)),
        true,
      );
      // 먼저 보낸 글이 철회되면 같은 글의 다음 레코드가 데이터셋에 들어간다.
      assert.equal(
        (await store.buildVersion("train", new Date(5))).recordIds.includes(copy!.recordId!),
        true,
      );
    },
  );

  NodeTest.test(
    "중복 원본이 철회되면 가장 먼저 받은 하나만 새 원본이 되고, 같은 글은 한 번만 실린다",
    async () => {
      const opened = await harness.open();
      const store = new Store(opened.backend);
      const [text] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], CONTEXT);
      const send = async (donor: string, at: number) =>
        (await store.receive(donor, [text], DEFAULT_POLICY, new Date(at)))[0]!.recordId!;
      const original = await send(DONOR, 0);
      const second = await send("donor-b-0123456789abcdef", 1);
      const third = await send("donor-c-0123456789abcdef", 2);
      await store.withdraw(DONOR, [original], new Date(3));
      assert.equal((await store.record(second))!.duplicateOf, undefined);
      assert.equal((await store.record(second))!.score > 0, true);
      assert.equal((await store.record(third))!.duplicateOf, second);
      assert.equal((await store.record(third))!.score, 0);
      // 원본 철회 뒤에 들어온 같은 글도 새 원본을 가리킨다.
      const later = await send("donor-d-0123456789abcdef", 4);
      assert.equal((await store.record(later))!.duplicateOf, second);
      assert.deepEqual((await store.buildVersion("train", new Date(5))).recordIds, [second]);
      // 저장소를 다시 열어도 그대로다.
      const reopened = new Store(opened.again());
      assert.deepEqual((await reopened.buildVersion("train", new Date(6))).recordIds, [second]);
    },
  );

  NodeTest.test("수집 정책이 바뀌어 학습용에서 빠진 레코드도 회수 목록에 실린다", async () => {
    const store = await fresh();
    const [a] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], CONTEXT);
    const [b] = processUserInput({ text: "회원가입 폼 검증을 추가해줘" }, [], {
      ...CONTEXT,
      provider: "anthropic",
    });
    await store.receive(DONOR, [a, b], DEFAULT_POLICY, new Date(0));
    const version = await store.buildVersion("train", new Date(1));
    assert.equal(version.recordIds.length, 2);
    const delivery = await store.createDelivery(version.versionId, "연구기관 A", new Date(2));
    const lines = NodeFS.readFileSync(delivery.dataPath, "utf8").trim().split("\n");
    const idOf = (provider: string) =>
      lines
        .map((line) => JSON.parse(line) as { id: string; provider: string })
        .find((row) => row.provider === provider)!.id;

    const policy = structuredClone(DEFAULT_POLICY);
    policy.version = "2027-01-01";
    policy.classes.restricted.instruction = "eval_only";
    policy.providers.anthropic = "excluded";
    assert.equal((await store.applyPolicy(policy, new Date(3))).length, 2);
    assert.deepEqual((await store.buildVersion("train", new Date(4))).excluded, [
      ...version.recordIds,
    ]);
    const recall = await store.recall(delivery.deliveryId);
    assert.deepEqual(recall.ids, [idOf("anthropic")]);
    assert.deepEqual(recall.trainingStopped, [idOf("openai")]);
    // 정책이 바뀐 뒤 같은 버전을 다시 넘기면 맞지 않게 된 레코드는 빠진다.
    const again = await store.createDelivery(version.versionId, "연구기관 B", new Date(5));
    assert.equal(again.records, 0);
  });

  NodeTest.test("정책 표에 없는 서비스는 기기와 수집 서버 모두 수집하지 않는다", async () => {
    const store = await fresh();
    assert.deepEqual(
      processUserInput({ text: "로그인 화면을 고쳐줘" }, [], { ...CONTEXT, provider: "new-ai" }),
      [],
    );
    const [known] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], CONTEXT);
    const unknown = { ...known!, provider: "new-ai", providerClass: "restricted" };
    // 서버에 내려받은 표의 기본 분류가 느슨해도 표에 없는 서비스는 받지 않는다.
    const lenient = { ...DEFAULT_POLICY, defaultClass: "unrestricted" as const };
    assert.deepEqual(await store.receive(DONOR, [unknown], lenient, new Date(0)), [
      { accepted: false, reason: "수집 제외 사업자" },
    ]);
  });

  NodeTest.test(
    "수집 서버는 요청 수를 제한하고, 접근 기록에 기부자 IP를 남기지 않는다",
    async () => {
      const opened = await harness.open();
      const { base, close } = await listen(new Store(opened.backend), {
        adminToken: ADMIN["x-admin-token"],
        rateLimit: { perDonor: 2 },
      });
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
        const admin = await fetch(`${base}/v1/admin/deliveries`, { headers: ADMIN });
        assert.equal(admin.status, 200);
        const tooMany = await fetch(`${base}/v1/contributions`, {
          method: "POST",
          headers: { "x-donor-key": "another-donor-0123456789" },
          body: JSON.stringify({ records: Array.from({ length: 201 }, () => ({})) }),
        });
        assert.equal(tooMany.status, 413);
      } finally {
        close();
      }
      const entries = await opened.accessLog();
      assert.equal(entries.length, 5);
      assert.equal(
        entries.filter((e) => e.route === "GET /v1/me").every((e) => !("ip" in e)),
        true,
      );
      assert.equal(
        entries.find((e) => e.route === "GET /v1/admin/deliveries")?.ip,
        harness.adminIp,
      );
      assert.equal(JSON.stringify(entries).includes(DONOR), false);
    },
  );

  NodeTest.test(
    "수집 서버는 받은 글을 한 번 더 검수하고, 보낸 사람은 그 글이 어디까지 갔는지 볼 수 있다",
    async () => {
      const { backend } = await harness.open();
      const store = new Store(backend);
      const { base: endpoint, close } = await listen(store, {});
      try {
        const [clean] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], CONTEXT);
        // 기기 쪽 가리기를 거치지 않은 것처럼 보낸 글.
        const unmasked = {
          ...clean!,
          content: "담당자 번호는 010-1234-5678 이니까 문자 문구를 써줘",
        };
        const onlyNumber = { ...clean!, content: "010-1234-5678" };
        const [passed, refined, emptied] = await store.receive(
          DONOR,
          [clean, unmasked, onlyNumber],
          DEFAULT_POLICY,
          new Date("2026-12-01T00:00:00Z"),
        );
        assert.equal(passed!.review, "passed");
        assert.equal(refined!.review, "refined");
        assert.deepEqual(emptied, { accepted: false, reason: "가린 뒤 남은 글이 없다" });
        const kept = (await store.record(refined!.recordId!))!;
        assert.equal(kept.body!.content, "담당자 번호는 [전화번호] 이니까 문자 문구를 써줘");
        const ledger = await store.ledger();
        assert.equal(JSON.stringify(ledger).includes("010-1234-5678"), false);
        assert.equal(ledger.filter((e) => e.event === "refined").length, 1);

        const ids = [passed!.recordId!, refined!.recordId!];
        assert.deepEqual(
          (await recordStatus(endpoint, DONOR, ids)).map((r) => r.status),
          ["stored", "stored"],
        );
        assert.deepEqual(await recordStatus(endpoint, "other-donor-0123456789", ids), []);

        // 넘긴 뒤에 규칙이 나아져 더 가릴 것이 생기면, 다음 버전을 만들 때 가리고 회수 목록에 싣는다.
        const first = await store.buildVersion("train", new Date("2026-12-02T00:00:00Z"));
        const delivery = await store.createDelivery(
          first.versionId,
          "연구소",
          new Date("2026-12-03T00:00:00Z"),
        );
        const stale = (await store.record(passed!.recordId!))!;
        await backend.transaction("write", (tx) =>
          tx.putRecord({ ...stale, body: { content: "kim@example.com 으로 보낼 안내문을 써줘" } }),
        );
        const second = await store.buildVersion("train", new Date("2026-12-04T00:00:00Z"));
        assert.deepEqual(second.recordIds, first.recordIds);
        assert.equal(
          (await store.record(passed!.recordId!))!.body!.content,
          "[이메일] 으로 보낼 안내문을 써줘",
        );
        assert.equal((await store.recall(delivery.deliveryId)).ids.length, 1);
        assert.deepEqual(await recordStatus(endpoint, DONOR, [passed!.recordId!]), [
          { recordId: passed!.recordId!, status: "included", versionId: first.versionId },
        ]);
        assert.equal(await store.verifyLedger(), true);
      } finally {
        close();
      }
    },
  );

  NodeTest.test(
    "a model answer is stored only in the second format, from a registered model of a service that allows output",
    async () => {
      const store = await fresh();
      const answer = "kim@example.com 으로 보내면 됩니다.";
      const second = exchange("안내문을 어디로 보내야 해?", answer);
      const [leaked] = await store.receive(
        DONOR,
        [record("로그인 화면을 고쳐줘", { modelText: answer })],
        OPEN_POLICY,
        day(1),
      );
      assert.equal(leaked!.accepted, false);
      assert.match(leaked!.reason!, /제1 형식에 없는 필드: modelText/);

      // 답변 제공이 불허인 서비스는 모델을 등록해 두어도 받지 않는다.
      const closedModel = { ...OPEN_MODELS[0]!, modelId: "closed-model", provider: "openai" };
      const closed = {
        ...second,
        provider: "openai",
        providerClass: "restricted",
        modelId: "closed-model",
      };
      const refused = [{ accepted: false, reason: "답변을 받을 수 없는 서비스" }];
      assert.deepEqual(
        await store.receive(
          DONOR,
          [closed],
          { ...OPEN_POLICY, registeredModels: [...OPEN_MODELS, closedModel] },
          day(1),
        ),
        refused,
      );
      assert.deepEqual(await store.receive(DONOR, [second], DEFAULT_POLICY, day(1)), refused);

      const [stored] = await store.receive(DONOR, [second], OPEN_POLICY, day(1));
      assert.equal(stored!.review, "refined");
      const kept = (await store.record(stored!.recordId!))!;
      assert.deepEqual(
        [kept.format, kept.modelId, kept.termsId, kept.recipients],
        [2, "open-model-1", "open-terms@1", "any"],
      );
      assert.deepEqual(
        [kept.body!.content, kept.body!.modelText],
        ["안내문을 어디로 보내야 해?", "[이메일] 으로 보내면 됩니다."],
      );
    },
  );

  NodeTest.test(
    "ending a terms id deletes the answers stored under it, recalls only the answer, and keeps the score",
    async () => {
      const store = await fresh();
      const [first, second] = (
        await store.receive(
          DONOR,
          [
            exchange("표 머리글을 굵게 하려면?", "th 태그에 font-weight를 주면 됩니다."),
            exchange("목록 간격은 어떻게 줄여?", "gap 값을 줄이면 됩니다.", OPEN_MODELS[1]),
          ],
          OPEN_POLICY,
          day(1),
        )
      ).map((r) => r.recordId!);
      const version = await store.buildVersion("train", day(2));
      const delivery = await store.createDelivery(version.versionId, "연구기관 A", day(3));
      const rows = rowsOf(delivery.dataPath);
      assert.deepEqual(rows.map((row) => typeof row.modelText).sort(), ["string", "string"]);
      const before = (await store.record(first!))!.score;

      const { call, close } = await serve(store, () => day(4));
      try {
        const ended = await call("/v1/admin/terms", ADMIN, {
          termsId: "open-terms@1",
          keepDelivered: false,
        });
        assert.deepEqual(ended.body, { outputStopped: [first], removed: [] });
        // 이미 넘긴 것을 계속 써도 되는 조건이면 회수 목록에는 싣지 않고 다음 버전에서만 뺀다.
        await call("/v1/admin/terms", ADMIN, { termsId: "open-terms@2", keepDelivered: true });
        const status = await call("/v1/status", { "x-donor-key": DONOR }, { recordIds: [first] });
        assert.deepEqual(status.body.records, [
          {
            recordId: first,
            state: "confirmed",
            versionId: version.versionId,
            outputStopped: true,
          },
        ]);
      } finally {
        close();
      }
      const kept = (await store.record(first!))!;
      assert.deepEqual(
        [kept.body!.content, kept.body!.modelText],
        ["표 머리글을 굵게 하려면?", undefined],
      );
      assert.deepEqual([kept.format, kept.score, kept.scoreState], [1, before, "confirmed"]);
      assert.equal((await store.record(second!))!.body!.modelText, undefined);

      const recalled = rows.find((row) => row.modelId === "open-model-1")!.id as string;
      const recall = await store.recall(delivery.deliveryId);
      assert.deepEqual(
        [recall.ids, recall.modelTextOnly, recall.reasons],
        [[], [recalled], { [recalled]: "terms" }],
      );
      assert.equal((await store.ledger()).filter((e) => e.event === "terms_ended").length, 2);
      assert.equal(await store.verifyLedger(), true);

      const next = await store.buildVersion("train", day(5));
      assert.deepEqual(next.recordIds, version.recordIds);
      const again = await store.createDelivery(next.versionId, "연구기관 A", day(6));
      assert.equal(
        rowsOf(again.dataPath).some((row) => "modelText" in row),
        false,
      );
      const late = await store.receive(
        DONOR,
        [exchange("여백은 어떻게 줘?", "padding을 씁니다.")],
        OPEN_POLICY,
        day(7),
      );
      assert.equal(late[0]!.accepted, false);
    },
  );

  NodeTest.test(
    "withdrawing an input removes every record derived from it, following the lineage",
    async () => {
      const store = await fresh();
      const [a, b, c] = (
        await store.receive(
          DONOR,
          [
            record("회원가입 폼을 만들어줘", {
              scopes: ["derive"],
              sessionId: "sess-1",
              context: contextOf(2),
            }),
            record("먼저 요구사항을 정리해줘", {
              scopes: ["derive"],
              sessionId: "sess-1",
              context: contextOf(1),
            }),
            record("배포 절차를 알려줘"),
          ],
          OPEN_POLICY,
          day(1),
        )
      ).map((r) => r.recordId!);
      assert.deepEqual(
        (await store.utterances("sess-1")).map((r) => r.recordId),
        [b, a],
      );
      const lineage = { modelId: "open-model-1", termsId: "open-terms@1", promptVersion: "p1" };
      const { call, close } = await serve(store, () => day(2));
      let summary: string;
      try {
        const noConsent = await call("/v1/admin/derived", ADMIN, {
          ...lineage,
          inputs: [c],
          kind: "summary",
          text: "배포 절차를 묻는다.",
        });
        assert.equal(noConsent.status, 400);
        const made = await call("/v1/admin/derived", ADMIN, {
          ...lineage,
          inputs: [b, a],
          kind: "summary",
          text: "요구사항을 정리한 뒤 회원가입 폼을 만든다.",
        });
        assert.equal(made.body.usageTag, "train");
        summary = made.body.recordId as string;
      } finally {
        close();
      }
      const translated = (
        await store.addDerived(
          {
            ...lineage,
            inputs: [summary],
            kind: "translation",
            text: "Sort out the requirements, then build the sign-up form.",
          },
          day(2),
        )
      ).recordId;
      const rewritten = (
        await store.addDerived(
          {
            inputs: [b!],
            kind: "rewrite",
            text: "회원가입 폼의 요구사항을 정리해줘",
            modelId: "open-model-2",
            termsId: "open-terms@2",
            promptVersion: "p1",
          },
          day(2),
        )
      ).recordId;
      assert.equal((await store.record(summary))!.score, 0);
      assert.equal((await store.summary(DONOR)).records, 3);

      const version = await store.buildVersion("train", day(3));
      assert.equal(version.recordIds.length, 6);
      const delivery = await store.createDelivery(version.versionId, "연구기관 A", day(4));
      assert.deepEqual(
        rowsOf(delivery.dataPath)
          .filter((row) => row.derived === true)
          .map((row) => row.kind)
          .sort(),
        ["rewrite", "summary", "translation"],
      );

      // 이용 조건이 끝나면 그 모델로 만든 파생만 빠지고 입력은 남는다.
      const ended = await store.endTerms("open-terms@2", { keepDelivered: false }, day(5));
      assert.deepEqual(ended.removed, [rewritten]);
      assert.notEqual((await store.record(b!))!.body, null);
      assert.deepEqual(await store.withdraw(DONOR, [a!], day(6)), [a]);
      assert.equal((await store.record(summary))!.body, null);
      assert.equal((await store.record(translated))!.body, null);
      assert.deepEqual(Object.values((await store.recall(delivery.deliveryId)).reasons).sort(), [
        "terms",
        "withdrawn",
        "withdrawn",
        "withdrawn",
      ]);
      const next = await store.buildVersion("train", day(7));
      assert.deepEqual(next.recordIds, [b, c].sort());
      assert.deepEqual(next.excluded.sort(), [a, summary, translated, rewritten].sort());
      assert.equal((await store.ledger()).filter((e) => e.event === "derived_created").length, 3);
      assert.equal(await store.verifyLedger(), true);
    },
  );

  NodeTest.test(
    "a public version holds only records past the grace period, and anyone can look up its recall list",
    async () => {
      const store = await fresh();
      const [old] = await store.receive(
        DONOR,
        [record("달력 화면을 만들어줘", { scopes: ["public"] }), record("검색 창을 만들어줘")],
        OPEN_POLICY,
        day(1),
      );
      const [recent] = await store.receive(
        DONOR,
        [record("알림 설정을 만들어줘", { scopes: ["public"] })],
        OPEN_POLICY,
        day(21),
      );
      const { call, close } = await serve(store, () => day(32));
      try {
        const version = (await call("/v1/admin/versions", ADMIN, { purpose: "public" })).body;
        assert.deepEqual(version.recordIds, [old!.recordId]);
        assert.equal(version.expiresAt, day(32 + 180).toISOString());
        assert.equal(version.recallPath, "/v1/public/recall/public-1");

        const published = await store.publish("public-1", day(32));
        assert.equal(
          published.dataPath.endsWith(NodePath.join("public", "public-1", "data.jsonl")),
          true,
        );
        const [row] = rowsOf(published.dataPath);
        assert.equal(row!.content, "달력 화면을 만들어줘");
        const listed = (await call("/v1/versions")).body;
        assert.equal(JSON.stringify(listed).includes(row!.id as string), false);

        assert.deepEqual((await call("/v1/public/recall/public-1")).body, {
          versionId: "public-1",
          expiresAt: version.expiresAt,
          superseded: false,
          ids: [],
        });
        await store.withdraw(DONOR, [old!.recordId!], day(33));
        assert.deepEqual((await call("/v1/public/recall/public-1")).body.ids, [row!.id]);

        const next = (await call("/v1/admin/versions", ADMIN, { purpose: "public", graceDays: 0 }))
          .body;
        assert.deepEqual(next.recordIds, [recent!.recordId]);
        assert.equal((await call("/v1/public/recall/public-1")).body.superseded, true);
        assert.equal((await call("/v1/public/recall/public-2")).body.superseded, false);
        assert.equal((await call("/v1/public/recall/public-9")).status, 404);
      } finally {
        close();
      }
    },
  );

  NodeTest.test(
    "donor attributes are kept apart from records and generalized until five donors share them",
    async () => {
      const store = await fresh();
      const developer = { occupation: "developer", field: "software" };
      const { call, close } = await serve(store, () => day(2));
      try {
        const mine = { "x-donor-key": donorKey(0) };
        const profile = { ...developer, experience: "3to10y" };
        assert.deepEqual((await call("/v1/profile", mine, { profile })).body, { saved: true });
        assert.deepEqual((await call("/v1/me", mine)).body.profile, profile);
        for (const bad of [{ occupation: "astronaut" }, { nickname: "kim" }]) {
          assert.equal((await call("/v1/profile", mine, { profile: bad })).status, 400);
        }
        const other = { "x-donor-key": donorKey(7) };
        await call("/v1/profile", other, { profile });
        await call("/v1/profile", other, { profile: null });
        assert.equal((await call("/v1/me", other)).body.profile, null);
      } finally {
        close();
      }
      for (const n of [1, 2]) {
        await store.setProfile(donorKey(n), { ...developer, experience: "3to10y" });
      }
      for (const n of [3, 4, 5]) {
        await store.setProfile(donorKey(n), { ...developer, experience: "over10y" });
      }
      await store.setProfile(donorKey(6), {
        occupation: "legal",
        field: "law",
        experience: "under1y",
      });
      const stored: unknown[] = [];
      for (let n = 0; n < 8; n++) {
        const [result] = await store.receive(
          donorKey(n),
          [record(`${n + 1}번 화면을 고쳐줘`)],
          OPEN_POLICY,
          day(1),
        );
        stored.push(await store.record(result!.recordId!));
      }
      assert.equal(/developer|legal/.test(JSON.stringify(stored)), false);
      const version = await store.buildVersion("train", day(2));
      const delivery = await store.createDelivery(version.versionId, "연구기관 A", day(3));
      const rows = rowsOf(delivery.dataPath);
      // 경력까지 같은 사람은 셋씩이라 경력을 빼고, 혼자인 조합은 속성을 붙이지 않는다.
      assert.deepEqual(
        rows.flatMap((row) => (row.donor === undefined ? [] : [row.donor])),
        Array.from({ length: 6 }, () => ({ ...developer, verified: "self" })),
      );
      assert.equal(rows.length, 8);
      assert.equal(/legal|law|3to10y|over10y/.test(JSON.stringify(rows)), false);

      await store.withdraw(donorKey(0), "all", day(4));
      assert.equal(await store.profile(donorKey(0)), undefined);
    },
  );

  NodeTest.test(
    "context values outside the lists are refused, and an annotation rides along with the record it points to",
    async () => {
      const store = await fresh();
      const ref = "a1b2c3d4e5f60718";
      const send = async (donor: string, item: unknown) =>
        (await store.receive(donor, [item], OPEN_POLICY, day(1)))[0]!;
      assert.match(
        (await send(DONOR, record("표를 만들어줘", { context: contextOf(1, "secret") }))).reason!,
        /context\.request가 목록에 없는 값이다/,
      );
      const noted = record("표를 만들어줘", { context: { ...contextOf(1), note: "메모" } });
      assert.match((await send(DONOR, noted)).reason!, /context에 형식에 없는 필드: note/);
      const zeroth = record("표를 만들어줘", { context: contextOf(0) });
      assert.equal((await send(DONOR, zeroth)).accepted, false);
      const target = await send(
        DONOR,
        record("정렬 버튼을 만들어줘", { ref, context: contextOf(1) }),
      );
      assert.equal(target.accepted, true);

      const { content: _content, ...bare } = record("표시");
      const mark = {
        ...bare,
        recordType: "annotation",
        annotation: { target: ref, outcome: "solved", difficulty: "hard" },
      };
      assert.match(
        (await send(DONOR, { ...mark, content: "잘 됐다" })).reason!,
        /표시에 없는 필드: content/,
      );
      const unlisted = { ...mark, annotation: { target: ref, outcome: "great" } };
      assert.equal((await send(DONOR, unlisted)).accepted, false);
      assert.deepEqual(await send(donorKey(1), mark), {
        accepted: false,
        reason: "가리키는 레코드가 없다",
      });
      const marked = await send(DONOR, mark);
      assert.equal((await store.record(marked.recordId!))!.annotates, target.recordId);
      assert.equal((await store.record(marked.recordId!))!.score, 0);

      const version = await store.buildVersion("train", day(2));
      assert.deepEqual(version.recordIds, [target.recordId]);
      const delivery = await store.createDelivery(version.versionId, "연구기관 A", day(3));
      assert.deepEqual(rowsOf(delivery.dataPath)[0]!.annotation, {
        outcome: "solved",
        difficulty: "hard",
      });
      assert.deepEqual(await store.withdraw(DONOR, [target.recordId!], day(4)), [
        target.recordId,
        marked.recordId,
      ]);
      assert.equal((await store.record(marked.recordId!))!.body, null);
    },
  );

  NodeTest.test(
    "usage statistics carry counts only and drop combinations with fewer than five donors",
    async () => {
      const store = await fresh();
      const send = (n: number, text: string, extra?: Record<string, unknown>) =>
        store.receive(donorKey(n), [record(text, extra)], OPEN_POLICY, day(1));
      for (let n = 0; n < 5; n++) {
        await send(n, `${n + 1}번 화면을 만들어줘`, { context: contextOf(1) });
      }
      await send(0, "설정 화면도 만들어줘", { context: contextOf(2) });
      for (let n = 0; n < 4; n++) {
        await send(n, `${n + 1}번 오류를 고쳐줘`, { context: contextOf(3, "fix") });
      }
      await send(0, "맥락 없이 보낸 지시");
      const { call, close } = await serve(store, () => day(2));
      try {
        assert.equal((await call("/v1/admin/stats")).status, 403);
        const stats = await call("/v1/admin/stats", ADMIN);
        assert.deepEqual(stats.body, [
          {
            provider: "local-open-model",
            request: "write",
            month: "2026-11",
            records: 6,
            donors: 5,
          },
        ]);
      } finally {
        close();
      }
      await store.withdraw(donorKey(4), "all", day(3));
      assert.deepEqual(await store.usageStats(), []);
    },
  );

  NodeTest.test(
    "나라 표시가 붙어 온 기부자 요청은 받는 나라의 것만 지나고, 공개·관리 경로는 가리지 않는다",
    async () => {
      const store = await fresh();
      const mine = { "x-donor-key": DONOR };
      const from = (country: string) => ({ "x-vercel-ip-country": country });
      const { call, close } = await serve(store, () => day(1));
      try {
        // 같은 PC에서 돌릴 때처럼 나라 표시가 없으면 지난다.
        assert.equal((await call("/v1/me", mine)).status, 200);
        assert.equal((await call("/v1/me", { ...mine, ...from("KR") })).status, 200);
        const abroad = await call("/v1/me", { ...mine, ...from("US") });
        assert.equal(abroad.status, 403);
        assert.equal(typeof abroad.body.error, "string");
        const sent = await call("/v1/contributions", { ...mine, ...from("US") }, { records: [] });
        assert.equal(sent.status, 403);
        assert.equal((await call("/v1/policy", from("US"))).status, 200);
        assert.equal((await call("/v1/admin/stats", { ...ADMIN, ...from("US") })).status, 200);
      } finally {
        close();
      }
      const wider = await serve(store, () => day(1), { allowedCountries: ["KR", "JP"] });
      try {
        assert.equal((await wider.call("/v1/me", { ...mine, ...from("JP") })).status, 200);
        assert.equal((await wider.call("/v1/me", { ...mine, ...from("US") })).status, 403);
      } finally {
        wider.close();
      }
    },
  );

  NodeTest.test(
    "닫아 둔 서버는 새 레코드와 속성만 받지 않고, 철회·조회·관리 경로는 그대로 답한다",
    async () => {
      const store = await fresh();
      const [kept] = await store.receive(DONOR, [record("달력을 만들어줘")], OPEN_POLICY, day(1));
      const mine = { "x-donor-key": DONOR };
      const { call, close } = await serve(store, () => day(2), { receiving: false });
      try {
        const sent = await call("/v1/contributions", mine, { records: [record("표를 만들어줘")] });
        assert.equal(sent.status, 503);
        assert.equal(typeof sent.body.error, "string");
        const profile = { occupation: "developer" };
        assert.equal((await call("/v1/profile", mine, { profile })).status, 503);
        assert.deepEqual((await call("/v1/me", mine)).body, {
          records: 1,
          provisional: 1,
          confirmed: 0,
          versions: [],
          profile: null,
        });
        const status = await call("/v1/status", mine, { recordIds: [kept!.recordId] });
        assert.deepEqual(status.body.records, [{ recordId: kept!.recordId, state: "provisional" }]);
        assert.equal((await call("/v1/policy")).status, 200);
        assert.equal((await call("/v1/admin/deliveries", ADMIN)).status, 200);
        assert.equal((await call("/v1/admin/versions", ADMIN, {})).status, 200);
        const withdrawn = await call("/v1/withdraw", mine, {});
        assert.deepEqual(withdrawn.body, { withdrawn: [kept!.recordId] });
      } finally {
        close();
      }
    },
  );

  NodeTest.test("보유 기간이 지난 글은 철회처럼 지우고, 그보다 새 글은 둔다", async () => {
    const store = await fresh();
    const send = async (donor: string, text: string, at: Date) =>
      (await store.receive(donor, [record(text)], OPEN_POLICY, at))[0]!.recordId!;
    const old = await send(DONOR, "달력을 만들어줘", day(1));
    const recent = await send(DONOR, "시계를 만들어줘", day(900));
    assert.equal(await store.expire(day(1097), 1095), 1);
    assert.equal((await store.record(old))!.body, null);
    assert.equal((await store.record(recent))!.body!.content, "시계를 만들어줘");
    const events = (await store.ledger()).filter((e) => e.recordId === old).map((e) => e.event);
    assert.equal(events.includes("retention_expired"), true);
    assert.equal(events.includes("withdraw_requested"), false);
    // 지운 글의 해시는 남지 않아, 같은 글이 다시 와도 새 글로 받는다.
    const again = await send("donor-b-0123456789abcdef", "달력을 만들어줘", day(1098));
    assert.equal((await store.record(again))!.duplicateOf, undefined);
    assert.equal(await store.verifyLedger(), true);
  });

  NodeTest.test("실패한 요청은 레코드도 원장도 남기지 않는다", async () => {
    const store = await fresh();
    await assert.rejects(
      store.write(async (s) => {
        await s.receive(DONOR, [record("달력을 만들어줘")], OPEN_POLICY, day(1));
        throw new Error("도중에 실패");
      }),
      /도중에 실패/,
    );
    assert.equal((await store.summary(DONOR)).records, 0);
    assert.deepEqual(await store.ledger(), []);
    // 뒤따르는 요청은 평소대로 받는다.
    const [result] = await store.receive(DONOR, [record("달력을 만들어줘")], OPEN_POLICY, day(1));
    assert.equal(result!.accepted, true);
    assert.equal(await store.verifyLedger(), true);
  });
}
