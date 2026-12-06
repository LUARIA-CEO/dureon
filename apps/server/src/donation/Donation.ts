// Effect entry points for donation: called by the message intake and by the RPC handlers.
// Donation is opt-in per thread and never blocks or fails a message dispatch.

import { sendDue, withdraw, type SendReport } from "@t3tools/donation";
import type { DonationCommand, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import {
  DonationStore,
  isCollectionExcluded,
  previewThread,
  type DonationPreviewRow,
  type DonationState,
  type PastedRange,
} from "./DonationStore.ts";

const RECENT_MESSAGE_LIMIT = 200;

const store = Effect.fn("Donation.store")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return new DonationStore(config.stateDir);
});

const readThread = Effect.fn("Donation.readThread")(function* (
  threadId: ThreadId,
  roles: ReadonlyArray<"user" | "assistant">,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  // Without the registry the provider is unknown, and an unknown provider is never collected.
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderInstanceRegistry));
  const { thread, messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
    messageRoles: roles,
    recentMessageLimit: RECENT_MESSAGE_LIMIT,
  });
  const instance =
    registry === undefined ? undefined : yield* registry.getInstance(thread.providerInstanceId);
  return {
    driverKind: instance?.driverKind as string | undefined,
    messages: messages.filter((message) => !message.streaming),
  };
});

const getState = Effect.fn("Donation.getState")(function* () {
  return (yield* store()).state();
});

const acceptConsent = Effect.fn("Donation.acceptConsent")(function* () {
  const donation = yield* store();
  donation.acceptConsent();
  return donation.state();
});

const setEndpoint = Effect.fn("Donation.setEndpoint")(function* (endpoint: string | null) {
  const donation = yield* store();
  donation.setEndpoint(endpoint);
  return donation.state();
});

const setThreadEnabled = Effect.fn("Donation.setThreadEnabled")(function* (input: {
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}) {
  const donation = yield* store();
  donation.setThreadEnabled(input.threadId, input.enabled);
  return donation.state();
});

const removeQueueItem = Effect.fn("Donation.removeQueueItem")(function* (id: string) {
  const donation = yield* store();
  donation.removeQueueItem(id);
  return donation.state();
});

const preview = Effect.fn("Donation.preview")(function* (threadId: ThreadId) {
  const { driverKind, messages } = yield* readThread(threadId, ["user", "assistant"]);
  const rows: ReadonlyArray<DonationPreviewRow> = previewThread({
    threadId,
    driverKind,
    messages,
    nowMs: DateTime.toEpochMillis(yield* DateTime.now),
  });
  return { rows, excluded: isCollectionExcluded(driverKind) };
});

/** Sends queue items whose hold time has passed. Requires a configured collection endpoint. */
const sendQueued = Effect.fn("Donation.sendQueued")(function* () {
  const donation = yield* store();
  const endpoint = donation.endpoint();
  const empty: SendReport = { sent: 0, duplicates: 0, rejected: [] };
  if (endpoint === null) return { report: empty, state: donation.state() };
  // An unreachable endpoint leaves the queue untouched; the next send retries.
  const report = yield* Effect.promise(() =>
    sendDue(donation.queue, endpoint, donation.donorKey()).catch(() => empty),
  );
  return { report, state: donation.state() };
});

/** Asks the collection server to delete every record this device sent. Turning donation off does not. */
const withdrawSent = Effect.fn("Donation.withdrawSent")(function* () {
  const donation = yield* store();
  const endpoint = donation.endpoint();
  const unconfirmed = { confirmed: false, withdrawn: 0 };
  if (endpoint === null) return { report: unconfirmed, state: donation.state() };
  const report = yield* Effect.promise(() =>
    withdraw(endpoint, donation.donorKey()).then(
      (withdrawn) => ({ confirmed: true, withdrawn: withdrawn.length }),
      () => unconfirmed,
    ),
  );
  return { report, state: donation.state() };
});

export const readState = Effect.fn("Donation.readState")(function* (
  threadId: ThreadId | undefined,
) {
  const state = yield* getState();
  return threadId === undefined ? state : { ...state, preview: yield* preview(threadId) };
});

export const runCommand = Effect.fn("Donation.runCommand")(function* (command: DonationCommand) {
  switch (command.type) {
    case "consent.accept":
      return yield* acceptConsent();
    case "thread.set":
      return yield* setThreadEnabled(command);
    case "queue.remove":
      return yield* removeQueueItem(command.id);
    case "endpoint.set":
      return yield* setEndpoint(command.endpoint);
    case "queue.send": {
      const { report, state } = yield* sendQueued();
      return {
        ...state,
        sendReport: {
          sent: report.sent,
          duplicates: report.duplicates,
          rejectedCount: report.rejected.length,
        },
      };
    }
    case "sent.withdraw": {
      const { report, state } = yield* withdrawSent();
      return { ...state, withdrawReport: report };
    }
  }
});

/**
 * Called after a user message was accepted for a thread. Does nothing unless the person turned
 * donation on for this thread. Failures are swallowed: donation must never affect a dispatch.
 */
interface CaptureInput {
  readonly threadId: ThreadId;
  readonly text: string;
  readonly pastedRanges: ReadonlyArray<PastedRange>;
}

const captureAccepted = Effect.fn("Donation.captureUserMessage")(function* (input: CaptureInput) {
  const donation = yield* store();
  if (!donation.isEnabled(input.threadId)) return;
  const { driverKind, messages } = yield* readThread(input.threadId, ["assistant"]);
  donation.capture({
    threadId: input.threadId,
    text: input.text,
    pastedRanges: input.pastedRanges,
    driverKind,
    priorAssistantTexts: messages.map((message) => message.text),
    nowMs: DateTime.toEpochMillis(yield* DateTime.now),
  });
});

export const captureUserMessage = (input: CaptureInput) =>
  Effect.ignoreCause(captureAccepted(input));

export type { DonationPreviewRow, DonationState };
