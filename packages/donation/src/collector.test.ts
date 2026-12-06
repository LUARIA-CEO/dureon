// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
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
      assert.deepEqual(await sendDue(queue, endpoint, DONOR), {
        sent: 2,
        duplicates: 0,
        rejected: [],
      });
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
