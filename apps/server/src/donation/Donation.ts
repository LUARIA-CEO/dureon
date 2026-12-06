// Effect entry points for donation: called by the message intake and by the RPC handlers.
// Donation is opt-in per thread and never blocks or fails a message dispatch.

import { SendError, sendDue, withdraw, type SendFailure, type SendReport } from "@t3tools/donation";
import type {
  DonationCommand,
  DonationCommandResult,
  DonationFailure,
  OrchestrationV2StoredEvent,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  DonationStore,
  isCollectionExcluded,
  previewThread,
  type DonationPreviewRow,
  type DonationState,
  type PastedRange,
} from "./DonationStore.ts";

/** Agent replies a new message is compared against. */
const CAPTURE_MESSAGE_LIMIT = 30;
/** Messages shown in the consent dialog's example. */
const PREVIEW_MESSAGE_LIMIT = 40;

const store = Effect.fn("Donation.store")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return new DonationStore(config.stateDir);
});

const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

const readThread = Effect.fn("Donation.readThread")(function* (
  threadId: ThreadId,
  roles: ReadonlyArray<"user" | "assistant">,
  recentMessageLimit: number,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  // Without the registry the provider is unknown, and an unknown provider is never collected.
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderInstanceRegistry));
  const { thread, messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
    messageRoles: roles,
    recentMessageLimit,
  });
  const instance =
    registry === undefined ? undefined : yield* registry.getInstance(thread.providerInstanceId);
  const providers = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const status =
    providers === undefined
      ? undefined
      : (yield* providers.getProviders).find(
          (provider) => provider.instanceId === thread.providerInstanceId,
        );
  // A custom endpoint, gateway or cloud reseller (Azure, Bedrock) is a different provider from
  // the driver's own, under terms nobody checked. Treat it like an unknown provider.
  const usesOwnProvider =
    status !== undefined &&
    status.auth.endpoint === undefined &&
    status.auth.type !== "customEndpoint" &&
    status.auth.type !== "bedrock";
  return {
    driverKind: usesOwnProvider ? (instance?.driverKind as string | undefined) : undefined,
    messages: messages.filter((message) => !message.streaming),
  };
});

const sendFailureOf = (error: unknown): SendFailure =>
  error instanceof SendError ? error.failure : { code: "network" };

const wireFailure = (failure: SendFailure): DonationFailure =>
  failure.status === undefined
    ? { code: failure.code }
    : { code: failure.code, status: failure.status };

const setThreadEnabled = Effect.fn("Donation.setThreadEnabled")(function* (input: {
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}) {
  const donation = yield* store();
  if (!input.enabled) {
    donation.setThreadEnabled(input.threadId, false);
    return donation.state();
  }
  if (!donation.state().consented) {
    return { ...donation.state(), refused: "not-consented" as const };
  }
  // The server decides, so no client can turn donation on for a provider that rules it out.
  // A thread that cannot be read has no known provider, which is never collected either.
  const driverKind = yield* readThread(input.threadId, ["assistant"], 1).pipe(
    Effect.map((thread) => thread.driverKind),
    Effect.orElseSucceed(() => undefined),
  );
  if (isCollectionExcluded(driverKind)) {
    return { ...donation.state(), refused: "provider-excluded" as const };
  }
  donation.setThreadEnabled(input.threadId, true);
  return donation.state();
});

const preview = Effect.fn("Donation.preview")(function* (threadId: ThreadId) {
  const { driverKind, messages } = yield* readThread(
    threadId,
    ["user", "assistant"],
    PREVIEW_MESSAGE_LIMIT,
  );
  const rows: ReadonlyArray<DonationPreviewRow> = previewThread({
    threadId,
    driverKind,
    messages,
    nowMs: yield* nowMs,
  });
  return { rows, excluded: isCollectionExcluded(driverKind) };
});

/** Removes waiting items that must not leave: outdated consent, or a thread that no longer exists. */
const dropUnsendable = Effect.fn("Donation.dropUnsendable")(function* (donation: DonationStore) {
  let dropped = donation.dropStale();
  const threads = yield* ThreadManagement.ThreadManagementService;
  for (const threadId of donation.queuedThreadIds()) {
    const gone = yield* threads.getThreadRecords(threadId as ThreadId, []).pipe(
      Effect.as(false),
      // Any other failure leaves the thread's items alone; they are checked again next time.
      Effect.catch((error) =>
        Effect.succeed(
          Predicate.hasProperty(error, "cause") &&
            Predicate.hasProperty(error.cause, "_tag") &&
            error.cause._tag === "ProjectionStoreThreadNotFoundError",
        ),
      ),
    );
    if (gone) dropped += donation.forgetThread(threadId);
  }
  return dropped;
});

/** Sends queue items whose hold time has passed. Requires a configured collection endpoint. */
const sendQueued = Effect.fn("Donation.sendQueued")(function* () {
  const donation = yield* store();
  const droppedCount = yield* dropUnsendable(donation);
  const endpoint = donation.endpoint();
  const base = { sent: 0, duplicates: 0, rejectedCount: 0, rejectedReasons: [], droppedCount };
  if (endpoint === null) {
    return {
      ...donation.state(),
      sendReport: { ...base, failure: { code: "endpoint-missing" as const } },
    };
  }
  const now = DateTime.toDateUtc(yield* DateTime.now);
  // sendDue reports an unreachable server instead of throwing; unanswered items stay queued.
  const report = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => sendDue(donation.queue, endpoint, donation.donorKey(endpoint), now))
      .catch((error: unknown): SendReport => ({
        sent: 0,
        duplicates: 0,
        rejected: [],
        failure: sendFailureOf(error),
      })),
  );
  return {
    ...donation.state(),
    sendReport: {
      ...base,
      sent: report.sent,
      duplicates: report.duplicates,
      rejectedCount: report.rejected.length,
      rejectedReasons: [...new Set(report.rejected.map((item) => item.reason))].slice(0, 5),
      ...(report.failure === undefined ? {} : { failure: wireFailure(report.failure) }),
    },
  };
});

/**
 * Asks the collection server to delete every record this device sent, and removes what is still
 * waiting here. The queue is emptied even when the server cannot be reached.
 */
const withdrawSent = Effect.fn("Donation.withdrawSent")(function* () {
  const donation = yield* store();
  const queueCleared = donation.clearQueue();
  const endpoint = donation.endpoint();
  if (endpoint === null) {
    return {
      ...donation.state(),
      withdrawReport: {
        confirmed: false,
        withdrawn: 0,
        queueCleared,
        failure: { code: "endpoint-missing" as const },
      },
    };
  }
  const report = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => withdraw(endpoint, donation.donorKey(endpoint)))
      .then(
        (withdrawn) => ({ confirmed: true, withdrawn: withdrawn.length, queueCleared }),
        (error: unknown) => ({
          confirmed: false,
          withdrawn: 0,
          queueCleared,
          failure: wireFailure(sendFailureOf(error)),
        }),
      ),
  );
  return { ...donation.state(), withdrawReport: report };
});

export const readState = Effect.fn("Donation.readState")(function* (
  threadId: ThreadId | undefined,
) {
  const state = (yield* store()).state();
  return threadId === undefined ? state : { ...state, preview: yield* preview(threadId) };
});

export const runCommand = Effect.fn("Donation.runCommand")(function* (
  command: DonationCommand,
): Effect.fn.Return<
  DonationCommandResult,
  Effect.Error<ReturnType<typeof readThread>>,
  Effect.Services<ReturnType<typeof readThread>> | ServerConfig.ServerConfig
> {
  const donation = yield* store();
  switch (command.type) {
    case "consent.accept":
      return donation.acceptConsent(command.version, yield* nowMs)
        ? donation.state()
        : { ...donation.state(), refused: "consent-outdated" as const };
    case "consent.revoke":
      donation.revokeConsent();
      return donation.state();
    case "thread.set":
      return yield* setThreadEnabled(command);
    case "queue.remove":
      donation.removeQueueItem(command.id);
      return donation.state();
    case "endpoint.set":
      return donation.setEndpoint(command.endpoint)
        ? donation.state()
        : { ...donation.state(), refused: "endpoint-invalid" as const };
    case "queue.send":
      return yield* sendQueued();
    case "sent.withdraw":
      return yield* withdrawSent();
  }
});

interface CaptureInput {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly text: string;
  readonly pastedRanges: ReadonlyArray<PastedRange>;
}

const captureAccepted = Effect.fn("Donation.captureUserMessage")(function* (input: CaptureInput) {
  const donation = yield* store();
  if (!donation.isEnabled(input.threadId)) return;
  const { driverKind, messages } = yield* readThread(
    input.threadId,
    ["assistant"],
    CAPTURE_MESSAGE_LIMIT,
  );
  donation.capture({
    threadId: input.threadId,
    messageId: input.messageId,
    text: input.text,
    pastedRanges: input.pastedRanges,
    driverKind,
    priorAssistantTexts: messages.map((message) => message.text),
    nowMs: yield* nowMs,
  });
});

/**
 * Called after a user message was accepted for a thread. Does nothing unless the person turned
 * donation on for this thread. Failures are swallowed: donation must never affect a dispatch.
 */
export const captureUserMessage = (input: CaptureInput) =>
  Effect.ignoreCause(captureAccepted(input));

/**
 * Called after a queued message was edited or cancelled. What was queued from the earlier text is
 * removed; the edited text is not collected, because nothing says which part of it was typed.
 */
export const forgetChangedMessages = (events: ReadonlyArray<OrchestrationV2StoredEvent>) =>
  Effect.ignoreCause(
    Effect.gen(function* () {
      const messageIds = events.flatMap(({ event }) =>
        event.type === "message.updated"
          ? [event.payload.id]
          : event.type === "run.updated"
            ? [event.payload.userMessageId]
            : [],
      );
      if (messageIds.length > 0) (yield* store()).forgetMessages(messageIds);
    }),
  );

export type { DonationPreviewRow, DonationState };
