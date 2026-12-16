// Effect entry points for donation: called by the message intake and by the RPC handlers.
// Donation is opt-in per thread and never blocks or fails a message dispatch.

import {
  recordStatus,
  saveProfile,
  SendError,
  sendDue,
  withdraw,
  type SendFailure,
  type SendReport,
} from "@t3tools/donation";
import type {
  DonationCommand,
  DonationCommandResult,
  DonationFailure,
  OrchestrationV2StoredEvent,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  DonationStore,
  isCollectionExcluded,
  isInExcludedFolder,
  previewThread,
  type DonationPreviewRow,
  type DonationState,
  operatorEndpoint,
  type PastedRange,
} from "./DonationStore.ts";

/** Agent replies a new message is compared against. */
const CAPTURE_MESSAGE_LIMIT = 30;
/** Messages shown in the consent dialog's example. */
const PREVIEW_MESSAGE_LIMIT = 40;

const store = Effect.fn("Donation.store")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return new DonationStore(config.stateDir, undefined, operatorEndpoint());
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
  // A worktree can live outside the project folder, so both are checked against excluded folders.
  const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectStore.ProjectStoreV2));
  const project =
    projects === undefined
      ? undefined
      : Option.getOrUndefined(
          yield* projects
            .get(thread.projectId, { includeDeleted: true })
            .pipe(Effect.orElseSucceed(() => Option.none())),
        );
  return {
    driverKind: usesOwnProvider ? (instance?.driverKind as string | undefined) : undefined,
    messages: messages.filter((message) => !message.streaming),
    folders: [thread.worktreePath, project?.workspaceRoot].filter(
      (folder): folder is string => typeof folder === "string" && folder !== "",
    ),
  };
});

const inExcludedFolder = (folders: ReadonlyArray<string>, excluded: ReadonlyArray<string>) =>
  folders.some((folder) => isInExcludedFolder(folder, excluded));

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
    // 화면이 가진 대기 목록은 늦을 수 있으므로, 지운 개수는 서버가 센다.
    const queueCleared = donation
      .state()
      .queue.filter((entry) => entry.threadId === input.threadId).length;
    donation.setThreadEnabled(input.threadId, false);
    return { ...donation.state(), queueCleared };
  }
  if (!donation.state().consented) {
    return { ...donation.state(), refused: "not-consented" as const };
  }
  // The server decides, so no client can turn donation on for a provider that rules it out.
  // A thread that cannot be read has no known provider, which is never collected either.
  const thread = yield* readThread(input.threadId, ["assistant"], 1).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (isCollectionExcluded(thread?.driverKind)) {
    return { ...donation.state(), refused: "provider-excluded" as const };
  }
  if (inExcludedFolder(thread?.folders ?? [], donation.excludedFolders())) {
    return { ...donation.state(), refused: "folder-excluded" as const };
  }
  donation.setThreadEnabled(input.threadId, true);
  return donation.state();
});

const preview = Effect.fn("Donation.preview")(function* (threadId: ThreadId) {
  const { driverKind, messages, folders } = yield* readThread(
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
  return {
    rows,
    excluded: isCollectionExcluded(driverKind),
    folderExcluded: inExcludedFolder(folders, (yield* store()).excludedFolders()),
  };
});

/**
 * Removes waiting items that must not leave: outdated consent, a thread that no longer exists, or
 * a possibly sensitive item nobody allowed in time.
 */
const dropUnsendable = Effect.fn("Donation.dropUnsendable")(function* (donation: DonationStore) {
  let dropped =
    donation.dropStale() + donation.queue.expire(DateTime.toDateUtc(yield* DateTime.now));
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

/**
 * Sends queue items whose hold time has passed. The collection server checks each one again and
 * answers what it kept. Requires a configured collection endpoint.
 */
/**
 * Tells the collection server what the person now says about themselves, or to delete it. A failed
 * attempt is tried again with the next sending.
 */
const syncProfile = Effect.fn("Donation.syncProfile")(function* (donation: DonationStore) {
  const endpoint = donation.endpoint();
  const profile = donation.unsyncedProfile();
  if (endpoint === null || profile === undefined) return;
  const synced = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => saveProfile(endpoint, donation.donorKey(endpoint), profile))
      .then(
        () => true,
        () => false,
      ),
  );
  if (synced) donation.markProfileSynced();
});

/**
 * Finishes a withdrawal of consent the collection server could not be told about at the time.
 * Returns why it is still owed, if it is.
 */
const settleOwedWithdrawal = Effect.fn("Donation.settleOwedWithdrawal")(function* (
  donation: DonationStore,
) {
  if (!donation.withdrawalOwed()) return undefined;
  const endpoint = donation.endpoint();
  if (endpoint === null) return { code: "endpoint-missing" as const };
  const failure = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => withdraw(endpoint, donation.donorKey(endpoint)))
      .then(
        () => undefined,
        (error: unknown) => wireFailure(sendFailureOf(error)),
      ),
  );
  if (failure !== undefined) return failure;
  donation.forgetSent("all");
  donation.markWithdrawalDone();
  return undefined;
});

const sendQueued = Effect.fn("Donation.sendQueued")(function* () {
  const donation = yield* store();
  const droppedCount = yield* dropUnsendable(donation);
  const base = { sent: 0, duplicates: 0, rejectedCount: 0, rejectedReasons: [], droppedCount };
  // Deleting what an earlier consent sent comes first, or it would take the new items with it.
  const owed = yield* settleOwedWithdrawal(donation);
  if (owed !== undefined) {
    return { ...donation.state(), sendReport: { ...base, failure: owed } };
  }
  yield* syncProfile(donation);
  const endpoint = donation.endpoint();
  if (endpoint === null) {
    return {
      ...donation.state(),
      sendReport: { ...base, failure: { code: "endpoint-missing" as const } },
    };
  }
  const now = DateTime.toDateUtc(yield* DateTime.now);
  const items = donation.queue.list();
  // sendDue reports an unreachable server instead of throwing; unanswered items stay queued.
  const report = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => sendDue(donation.queue, endpoint, donation.donorKey(endpoint), now))
      .catch((error: unknown): SendReport => ({
        sent: 0,
        duplicates: 0,
        rejected: [],
        delivered: [],
        failure: sendFailureOf(error),
      })),
  );
  donation.recordSent(items, report.delivered, now.getTime());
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
 * Asks the collection server to delete records this device sent. Without `recordIds` that is every
 * record, and what is still waiting here is removed too, even when the server cannot be reached.
 */
const withdrawSent = Effect.fn("Donation.withdrawSent")(function* (
  recordIds: ReadonlyArray<string> | undefined,
) {
  const donation = yield* store();
  const queueCleared = recordIds === undefined ? donation.clearQueue() : 0;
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
      .then(() =>
        withdraw(
          endpoint,
          donation.donorKey(endpoint),
          recordIds === undefined ? undefined : [...recordIds],
        ),
      )
      .then(
        (withdrawn) => {
          // A record the server no longer has is gone either way; only a failed request keeps it.
          donation.forgetSent(recordIds ?? "all");
          return { confirmed: true, withdrawn: withdrawn.length, queueCleared };
        },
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

/** How often waiting items are looked at. An item leaves within this long after its hold time. */
const AUTO_SEND_INTERVAL = Duration.minutes(1);

/**
 * Sends what is due without being asked: consent covers sending what passed the on-device check
 * without a confirmation per item. Reads no thread while nothing is due.
 */
const sendAutomatically = Effect.fn("Donation.sendAutomatically")(function* () {
  const donation = yield* store();
  const now = DateTime.toDateUtc(yield* DateTime.now);
  donation.queue.expire(now);
  if (donation.endpoint() === null) return;
  if (donation.queue.due(now).length === 0 || !donation.state().consented) {
    // Taking consent or the profile back must reach the server even when nothing else goes out.
    if ((yield* settleOwedWithdrawal(donation)) === undefined) yield* syncProfile(donation);
    return;
  }
  yield* sendQueued();
});

/** Runs for as long as the server does. A failed round is logged and tried again next time. */
export const autoSendLoop = sendAutomatically().pipe(
  Effect.catchCause((cause) => Effect.logWarning("Donation auto-send failed", { cause })),
  Effect.repeat(Schedule.spaced(AUTO_SEND_INTERVAL)),
);

/** Sent records the collection server is asked about at once; it answers at most this many. */
const SENT_STATUS_LIMIT = 500;

/**
 * Asks the collection server what became of the records this device sent. An unreachable server
 * leaves what was last known.
 */
const refreshSent = Effect.fn("Donation.refreshSent")(function* () {
  const donation = yield* store();
  const endpoint = donation.endpoint();
  const recordIds = donation
    .state()
    .sent.slice(0, SENT_STATUS_LIMIT)
    .map((entry) => entry.recordId);
  if (endpoint === null || recordIds.length === 0) return donation.state();
  const statuses = yield* Effect.promise(() =>
    Promise.resolve()
      .then(() => recordStatus(endpoint, donation.donorKey(endpoint), recordIds))
      .catch(() => []),
  );
  donation.applySentStatus(statuses);
  return donation.state();
});

/** Turns donation off for threads that work in an excluded folder, removing what they had waiting. */
const turnOffExcludedThreads = Effect.fn("Donation.turnOffExcludedThreads")(function* (
  donation: DonationStore,
) {
  const excluded = donation.excludedFolders();
  for (const threadId of donation.state().enabledThreadIds) {
    const folders = yield* readThread(threadId as ThreadId, ["assistant"], 1).pipe(
      Effect.map((thread) => thread.folders),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    if (inExcludedFolder(folders, excluded)) donation.setThreadEnabled(threadId, false);
  }
  return donation.state();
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
    case "consent.revoke": {
      // Taking consent back also asks for what was sent to be deleted. If the collection server
      // cannot be reached now, the request is owed and made again before anything else is sent.
      const hadSent = donation.state().sent.length > 0;
      const withdrawn = yield* withdrawSent(undefined);
      const report = withdrawn.withdrawReport;
      const serverMissing = "failure" in report && report.failure.code === "endpoint-missing";
      donation.revokeConsent(!report.confirmed && (hadSent || !serverMissing));
      return { ...donation.state(), withdrawReport: report };
    }
    case "thread.set":
      return yield* setThreadEnabled(command);
    case "queue.remove":
      donation.removeQueueItem(command.id);
      return donation.state();
    case "queue.approve":
      if (!donation.state().options.sensitive) {
        return { ...donation.state(), refused: "sensitive-not-agreed" as const };
      }
      donation.approveQueueItem(command.id);
      return donation.state();
    case "queue.annotate":
      donation.annotateQueueItem(
        command.id,
        {
          ...(command.outcome === undefined ? {} : { outcome: command.outcome }),
          ...(command.difficulty === undefined ? {} : { difficulty: command.difficulty }),
        },
        yield* nowMs,
      );
      return donation.state();
    case "options.set":
      if (!donation.state().consented) {
        return { ...donation.state(), refused: "not-consented" as const };
      }
      donation.setOptions(command.options, yield* nowMs);
      return donation.state();
    case "profile.set":
      if (!donation.state().consented) {
        return { ...donation.state(), refused: "not-consented" as const };
      }
      donation.setProfile(command.profile, yield* nowMs);
      return donation.state();
    case "folders.set":
      if (!donation.setExcludedFolders(command.folders)) {
        return { ...donation.state(), refused: "folders-invalid" as const };
      }
      return yield* turnOffExcludedThreads(donation);
    case "endpoint.set":
      return donation.setEndpoint(command.endpoint)
        ? donation.state()
        : { ...donation.state(), refused: "endpoint-invalid" as const };
    case "queue.send":
      return yield* sendQueued();
    case "sent.refresh":
      return yield* refreshSent();
    case "sent.withdraw":
      return yield* withdrawSent(command.recordIds);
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
  const { driverKind, messages, folders } = yield* readThread(
    input.threadId,
    ["assistant"],
    CAPTURE_MESSAGE_LIMIT,
  );
  if (inExcludedFolder(folders, donation.excludedFolders())) return;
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
