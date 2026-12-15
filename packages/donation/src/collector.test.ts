// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { FileBackend } from "./collector/fileBackend.ts";
import { gatewayOptionsFromEnv } from "./collector/gateway.ts";
import type { AccessEntry } from "./collector/storage.ts";
import { Store, validateRecord } from "./collector/store.ts";
import { collectorSuite } from "./collector/suite.ts";
import { DEFAULT_THRESHOLDS, processUserInput } from "./pipeline/index.ts";
import { DEFAULT_POLICY } from "./policy.ts";
import { OutboundQueue, QUEUE_KEEP_MS } from "./queue.ts";

const assert: typeof NodeAssert = NodeAssert;
const tempDir = (name: string) =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `donation-${name}-`));

collectorSuite({
  adminIp: "127.0.0.1",
  open: async () => {
    const dir = tempDir("server");
    return {
      backend: new FileBackend(dir),
      again: () => new FileBackend(dir),
      accessLog: async () => {
        const logs = NodeFS.readdirSync(dir).filter((name) => name.startsWith("access-"));
        assert.equal(logs.length, 1);
        return NodeFS.readFileSync(NodePath.join(dir, logs[0]!), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as AccessEntry);
      },
    };
  },
});

NodeTest.test("파일 저장소는 기여자 속성을 레코드와 다른 파일에 둔다", async () => {
  const dir = tempDir("profile-files");
  const store = new Store(new FileBackend(dir));
  const [text] = processUserInput({ text: "로그인 화면을 고쳐줘" }, [], {
    provider: "openai",
    policy: DEFAULT_POLICY,
    consentVersion: "consent-test",
    sessionId: "s",
    thresholds: DEFAULT_THRESHOLDS,
    now: new Date(0),
  });
  const donor = "donor-key-0123456789abcdef";
  await store.receive(donor, [text], DEFAULT_POLICY, new Date(0));
  await store.setProfile(donor, { occupation: "developer" });
  const file = (name: string) => NodeFS.readFileSync(NodePath.join(dir, name), "utf8");
  assert.equal(file("state.json").includes("developer"), false);
  assert.equal(file("profiles.json").includes("developer"), true);
});

NodeTest.test("실행 환경 변수로 받을지와 받는 나라를 정한다", () => {
  assert.deepEqual(gatewayOptionsFromEnv({}, true), { receiving: true, allowedCountries: ["KR"] });
  assert.equal(gatewayOptionsFromEnv({}, false).receiving, false);
  assert.equal(gatewayOptionsFromEnv({ COLLECTOR_OPEN: "true" }, false).receiving, true);
  assert.equal(gatewayOptionsFromEnv({ COLLECTOR_OPEN: "false" }, true).receiving, false);
  assert.deepEqual(
    gatewayOptionsFromEnv({ COLLECTOR_ALLOWED_COUNTRIES: "kr, jp" }, true).allowedCountries,
    ["KR", "JP"],
  );
  const token = "admin-token-0123456789";
  assert.equal(gatewayOptionsFromEnv({ DONATION_ADMIN_TOKEN: token }, true).adminToken, token);
});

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
