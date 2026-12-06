// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { DonationStore, policyProviderForDriver, previewThread } from "./DonationStore.ts";

const ASSISTANT =
  "서울의 인구는 약 1200만 명입니다. 대한민국의 수도이며 한강이 도시를 가로지릅니다.";

const newStore = () =>
  new DonationStore(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "donation-store-")));

it("queues nothing until the person consents and turns the thread on", () => {
  const store = newStore();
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
  store.acceptConsent();
  expect(store.setThreadEnabled("thread-1", true)).toBe(true);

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

  store.setThreadEnabled("thread-1", false);
  expect(capture("thread-1")).toEqual([]);
  expect(store.state().queue).toHaveLength(1);
});

it("keeps model output out of the queue and tags answer-dependent signals for evaluation only", () => {
  const store = newStore();
  store.acceptConsent();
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
  store.acceptConsent();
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
  store.acceptConsent();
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
