// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics globalDate:off -- the queue in @t3tools/donation takes plain Date values.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  DONATION_CONSENT_DATA_TYPES,
  DONATION_CONSENT_VERSION,
  DonationStore,
  isInExcludedFolder,
  policyProviderForDriver,
  previewThread,
} from "./DonationStore.ts";

const ASSISTANT =
  "서울의 인구는 약 1200만 명입니다. 대한민국의 수도이며 한강이 도시를 가로지릅니다.";

const newDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-store-"));
const newStore = () => new DonationStore(newDir());
const consent = (store: DonationStore) => store.acceptConsent(DONATION_CONSENT_VERSION, 0);

it("queues nothing until the person consents and turns the thread on", () => {
  const dir = newDir();
  const store = new DonationStore(dir);
  const capture = (threadId: string) =>
    store.capture({
      threadId,
      text: "서울 인구가 몇 명인지 알려줘",
      driverKind: "codex",
      priorAssistantTexts: [],
      nowMs: 0,
    });

  expect(capture("thread-1")).toEqual([]);
  expect(store.setThreadEnabled("thread-1", true)).toBe(false);
  expect(store.consentedDataTypes()).toEqual([]);
  consent(store);
  expect(store.setThreadEnabled("thread-1", true)).toBe(true);
  // The consent record names the kinds of record agreed to, next to the text version and time.
  expect(store.consentedDataTypes()).toEqual(DONATION_CONSENT_DATA_TYPES);
  const saved = JSON.parse(
    NodeFS.readFileSync(NodePath.join(dir, "donation", "state.json"), "utf8"),
  ) as Record<string, unknown>;
  expect(saved.consentDataTypes).toEqual(DONATION_CONSENT_DATA_TYPES);

  expect(capture("thread-2")).toEqual([]);
  const queued = capture("thread-1");
  expect(
    queued.map(({ recordType, usageTag, summary, provider }) => ({
      recordType,
      usageTag,
      summary,
      provider,
    })),
  ).toEqual([
    {
      recordType: "instruction",
      usageTag: "train",
      summary: "서울 인구가 몇 명인지 알려줘",
      provider: "openai",
    },
  ]);

  // The id that leaves the device is a random one, not the thread id.
  expect(JSON.stringify(store.queue.list().map((item) => item.record))).not.toContain("thread-1");

  // Turning the thread off also takes back what it still had waiting.
  store.setThreadEnabled("thread-1", false);
  expect(capture("thread-1")).toEqual([]);
  expect(store.state().queue).toHaveLength(0);
});

it("drops waiting items when consent is outdated, revoked, or their message changed", () => {
  const store = newStore();
  expect(store.acceptConsent("consent-v0", 0)).toBe(false);
  expect(store.state().consented).toBe(false);
  consent(store);
  store.setThreadEnabled("a", true);
  store.setThreadEnabled("b", true);
  const capture = (threadId: string, messageId: string) =>
    store.capture({
      threadId,
      messageId,
      text: "직접 쓴 질문입니다",
      driverKind: "codex",
      priorAssistantTexts: [],
      nowMs: 0,
    });
  capture("a", "m1");
  capture("a", "m2");
  capture("b", "m3");
  expect(store.forgetMessages(["m1"])).toBe(1);
  expect(store.forgetThread("b")).toBe(1);
  expect(store.state().queue.map((entry) => entry.threadId)).toEqual(["a"]);

  // An item collected under another consent text never leaves.
  const stale = store.queue.list()[0]!;
  store.queue.enqueue({ ...stale.record, consentVersion: "consent-v0" }, new Date(0), "a");
  expect(store.dropStale()).toBe(1);
  // Nor does a kind the consent does not cover, or a check record carrying the threshold itself.
  store.queue.enqueue({ ...stale.record, recordType: "preference" }, new Date(0), "a");
  const { thresholdId: _id, ...withoutId } = stale.record.similarityCheck;
  store.queue.enqueue(
    { ...stale.record, similarityCheck: { ...withoutId, threshold: 0.6 } as never },
    new Date(0),
    "a",
  );
  expect(store.dropStale()).toBe(2);
  expect(store.queue.list()).toHaveLength(1);

  store.revokeConsent();
  expect(store.state()).toMatchObject({ consented: false, enabledThreadIds: [], queue: [] });
  consent(store);
  expect(store.isEnabled("a")).toBe(false);
});

it("refuses unsafe endpoints and keeps one donor key per collection server", () => {
  const store = newStore();
  expect(store.setEndpoint("http://example.com")).toBe(false);
  expect(store.setEndpoint("https://user:pw@example.com")).toBe(false);
  expect(store.setEndpoint("not a url")).toBe(false);
  expect(store.endpoint()).toBeNull();
  expect(store.setEndpoint(" https://collect.example/api ")).toBe(true);
  expect(store.endpoint()).toBe("https://collect.example/api");

  const key = store.donorKey("https://collect.example/api");
  expect(store.donorKey("https://collect.example/other")).toBe(key);
  expect(store.donorKey("https://elsewhere.example")).not.toBe(key);
});

it("sends only to the operator's server or this computer once an operator address is built in", () => {
  const dir = newDir();
  new DonationStore(dir).setEndpoint("https://elsewhere.example");
  const store = new DonationStore(dir, undefined, "https://collect.example");
  // An address saved before, or handed around by someone else, is not used.
  expect(store.endpoint()).toBe("https://collect.example");
  expect(store.setEndpoint("https://elsewhere.example")).toBe(false);
  expect(store.setEndpoint("http://localhost:8787")).toBe(true);
  expect(store.endpoint()).toBe("http://localhost:8787");
  expect(store.setEndpoint(null)).toBe(true);
  expect(store.state().endpoint).toBe("https://collect.example");
});

it("starts over instead of failing when a stored file is unreadable", () => {
  const dir = newDir();
  const first = new DonationStore(dir);
  consent(first);
  first.setThreadEnabled("t", true);
  NodeFS.writeFileSync(NodePath.join(dir, "donation", "state.json"), "{ broken", "utf8");
  NodeFS.writeFileSync(NodePath.join(dir, "donation", "queue.json"), "[ broken", "utf8");
  const second = new DonationStore(dir);
  expect(second.state()).toMatchObject({ consented: false, enabledThreadIds: [], queue: [] });
});

it("skips slash commands and drivers nobody checked", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("t", true);
  const capture = (text: string, driverKind: string) =>
    store.capture({ threadId: "t", text, driverKind, priorAssistantTexts: [], nowMs: 0 });
  expect(capture("/compact keep recent errors", "codex")).toEqual([]);
  for (const driverKind of ["opencode", "pi", "kiro", "some-new-driver"]) {
    expect(policyProviderForDriver(driverKind)).toBeNull();
    expect(capture("수집되면 안 되는 질문", driverKind)).toEqual([]);
  }
});

it("keeps model output out of the queue and tags answer-dependent signals for evaluation only", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("t", true);
  const capture = (text: string) =>
    store.capture({
      threadId: "t",
      text,
      driverKind: "claudeAgent",
      priorAssistantTexts: [ASSISTANT],
      nowMs: 0,
    });

  expect(capture(ASSISTANT)).toEqual([]);
  expect(capture("아니, 930만 명이야")[0]).toMatchObject({
    recordType: "corrective_turn",
    usageTag: "eval_only",
  });
  const edits = capture(
    "서울의 인구는 약 930만 명입니다(2025년 기준). 대한민국의 수도이며 한강이 도시를 가로지릅니다.",
  );
  expect(edits.map((entry) => entry.recordType)).toEqual(["edit_op", "edit_op"]);
  expect(edits.every((entry) => entry.usageTag === "eval_only")).toBe(true);

  const dump = JSON.stringify(store.state().queue);
  expect(dump).not.toContain("1200");
  expect(dump).not.toContain("한강이 도시를 가로지릅니다");
});

it("never collects from xAI drivers or from a provider it cannot resolve", () => {
  expect(policyProviderForDriver("grok")).toBe("xai");
  expect(policyProviderForDriver("cursor")).toBe("xai");
  expect(policyProviderForDriver(undefined)).toBeNull();

  const store = newStore();
  consent(store);
  store.setThreadEnabled("t", true);
  for (const driverKind of ["grok", "cursor", undefined]) {
    expect(
      store.capture({
        threadId: "t",
        text: "수집되면 안 되는 질문",
        driverKind,
        priorAssistantTexts: [],
        nowMs: 0,
      }),
    ).toEqual([]);
  }
});

it("previews what a thread would send without queueing anything", () => {
  const rows = previewThread({
    threadId: "t",
    driverKind: "codex",
    nowMs: 0,
    messages: [
      { role: "user", text: "서울 인구가 몇 명인지 알려줘. 내 번호는 010-1234-5678이야." },
      { role: "assistant", text: ASSISTANT },
      { role: "user", text: "아니, 930만 명이야" },
    ],
  });
  expect(
    rows.map((row) => row.records.map((record) => `${record.recordType}/${record.usageTag}`)),
  ).toEqual([["instruction/train"], [], ["corrective_turn/eval_only"]]);
  expect(rows[0]?.records[0]?.summary).toBe(
    "서울 인구가 몇 명인지 알려줘. 내 번호는 [전화번호]이야.",
  );
});

it("leaves pasted ranges out and keeps what was typed around them", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("t", true);
  const typed = "이 글을 세 줄로 요약해줘: ";
  const pasted = "다른 곳에서 복사해 온 긴 문단입니다. 출처를 알 수 없습니다.";
  const queued = store.capture({
    threadId: "t",
    text: typed + pasted,
    pastedRanges: [{ start: typed.length, length: pasted.length }],
    driverKind: "codex",
    priorAssistantTexts: [],
    nowMs: 0,
  });
  expect(queued.map((entry) => entry.summary)).toEqual(["이 글을 세 줄로 요약해줘:"]);
  expect(
    store.capture({
      threadId: "t",
      text: pasted,
      pastedRanges: [{ start: 0, length: pasted.length + 50 }],
      driverKind: "codex",
      priorAssistantTexts: [],
      nowMs: 0,
    }),
  ).toEqual([]);
});

it("holds sensitive items until approved, and remembers what was sent until it is withdrawn", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("t", true);
  const [entry] = store.capture({
    threadId: "t",
    text: "우울증 진단을 받았는데 회사에 알려야 할까",
    driverKind: "codex",
    priorAssistantTexts: [],
    nowMs: 0,
  });
  expect(entry).toMatchObject({ sensitive: ["health"], approved: false });
  expect(store.queue.due(new Date(8.64e7))).toHaveLength(0);
  // Allowing one item needs the separate agreement first, and taking it back undoes the allowing.
  expect(store.approveQueueItem(entry!.id)).toBe(false);
  const agree = (sensitive: boolean) =>
    store.setOptions({ ...store.state().options, sensitive }, 0);
  agree(true);
  expect(store.approveQueueItem(entry!.id)).toBe(true);
  agree(false);
  expect(store.state().queue[0]).toMatchObject({ approved: false });
  agree(true);
  expect(store.approveQueueItem(entry!.id)).toBe(true);
  expect(store.state().queue[0]).toMatchObject({ approved: true });

  const items = store.queue.list();
  store.recordSent(items, [{ id: entry!.id, recordId: "r1" }], 1000);
  store.recordSent(items, [{ id: entry!.id, recordId: "r1" }], 2000);
  expect(store.state().sent).toEqual([
    expect.objectContaining({
      recordId: "r1",
      provider: "openai",
      sentAt: "1970-01-01T00:00:01.000Z",
      status: "stored",
    }),
  ]);
  store.applySentStatus([
    { recordId: "r1", status: "included", versionId: "train-1" },
    { recordId: "unknown", status: "held" },
  ]);
  expect(store.state().sent).toEqual([
    expect.objectContaining({ recordId: "r1", status: "included", versionId: "train-1" }),
  ]);
  store.forgetSent(["r1"]);
  expect(store.state().sent).toEqual([]);
});

it("keeps excluded folders absolute and matches the folders inside them", () => {
  const store = newStore();
  expect(store.setExcludedFolders(["relative/path"])).toBe(false);
  expect(store.setExcludedFolders(["C:\\Work\\", "c:/work", " /home/me/job ", ""])).toBe(true);
  expect(store.excludedFolders()).toEqual(["C:\\Work\\", "/home/me/job"]);
  const excluded = store.excludedFolders();
  expect(isInExcludedFolder("c:/work/app", excluded)).toBe(true);
  expect(isInExcludedFolder("C:\\Workshop", excluded)).toBe(false);
  expect(isInExcludedFolder("/home/me/job", excluded)).toBe(true);
  expect(isInExcludedFolder("/home/me/JOB", excluded)).toBe(false);
  expect(isInExcludedFolder(undefined, excluded)).toBe(false);
});

it("links a thread's items with a short-lived random id, or not at all when linking is off", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("thread-1", true);
  const capture = (text: string, nowMs: number) =>
    store.capture({
      threadId: "thread-1",
      text,
      driverKind: "codex",
      priorAssistantTexts: [],
      nowMs,
    });
  const sessions = () => store.queue.list().map((item) => item.record.sessionId);

  capture("서울 인구가 몇 명인지 알려줘", 0);
  capture("부산 인구도 알려줘", 30_000);
  expect(new Set(sessions()).size).toBe(1);
  expect(store.state().queue.map((entry) => [entry.context?.turn, entry.context?.gap])).toEqual([
    [1, "first"],
    [2, "under1m"],
  ]);

  // A day later the id is a new one, while the message count carries on.
  capture("대구 인구도 알려줘", 25 * 60 * 60 * 1000);
  expect(new Set(sessions()).size).toBe(2);
  expect(store.state().queue[2]?.context?.turn).toBe(3);

  store.setOptions({ linkTurns: false, derive: true, publicRelease: false, sensitive: false }, 0);
  capture("광주 인구도 알려줘", 25 * 60 * 60 * 1000 + 1000);
  capture("대전 인구도 알려줘", 25 * 60 * 60 * 1000 + 2000);
  expect(new Set(sessions()).size).toBe(4);
  expect(store.queue.list().map((item) => item.record.scopes)).toEqual([
    undefined,
    undefined,
    undefined,
    ["derive"],
    ["derive"],
  ]);
});

it("sends a person's marks as a record naming the item, and drops them with the item", () => {
  const store = newStore();
  consent(store);
  store.setThreadEnabled("thread-1", true);
  const [entry] = store.capture({
    threadId: "thread-1",
    text: "서울 인구가 몇 명인지 알려줘",
    driverKind: "codex",
    priorAssistantTexts: [],
    nowMs: 0,
  });
  expect(store.annotateQueueItem(entry!.id, { outcome: "solved" }, 1000)).toBe(true);
  expect(store.annotateQueueItem(entry!.id, { outcome: "partly", difficulty: "hard" }, 2000)).toBe(
    true,
  );

  // The person sees one row carrying the marks; two records wait underneath.
  expect(store.state().queue.map(({ outcome, difficulty }) => [outcome, difficulty])).toEqual([
    ["partly", "hard"],
  ]);
  const [item, mark] = store.queue.list();
  expect(mark?.record).toMatchObject({
    recordType: "annotation",
    usageTag: "eval_only",
    annotation: { target: item?.record.ref, outcome: "partly", difficulty: "hard" },
  });
  expect(mark?.record.content).toBeUndefined();

  store.removeQueueItem(entry!.id);
  expect(store.queue.list()).toEqual([]);
});

it("keeps the profile until it is taken back, and asks the server to delete it then", () => {
  const store = newStore();
  consent(store);
  expect(store.unsyncedProfile()).toBeUndefined();
  store.setProfile({ occupation: "developer", field: "software" }, 0);
  expect(store.unsyncedProfile()).toEqual({ occupation: "developer", field: "software" });
  store.markProfileSynced();
  expect(store.unsyncedProfile()).toBeUndefined();

  store.revokeConsent();
  expect(store.state().profile).toEqual({});
  expect(store.unsyncedProfile()).toBeNull();
});
