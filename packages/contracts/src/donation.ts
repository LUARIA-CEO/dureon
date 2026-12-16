import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

/**
 * What one donated record carries. Model output is not part of it: answers leave the device only
 * for a service whose terms were checked to allow it, and no such service is registered yet.
 */
export const DonationRecordSummary = Schema.Struct({
  recordType: Schema.Literals([
    "instruction",
    "edit_op",
    "preference",
    "corrective_turn",
    "annotation",
  ]),
  usageTag: Schema.Literals(["train", "eval_only"]),
  summary: Schema.String,
});
export type DonationRecordSummary = typeof DonationRecordSummary.Type;

/** Topics of sensitive personal information (Korean PIPA art. 23) a waiting item seems to touch. */
export const DonationSensitiveTopic = Schema.Literals([
  "health",
  "sexuality",
  "belief",
  "politics",
  "crime",
  "biometric",
  "ethnicity",
]);
export type DonationSensitiveTopic = typeof DonationSensitiveTopic.Type;

/** How the person rated the outcome of the exchange an item came from. Picked from a list. */
export const DonationOutcome = Schema.Literals(["solved", "partly", "unsolved"]);
export type DonationOutcome = typeof DonationOutcome.Type;
export const DonationDifficulty = Schema.Literals(["easy", "normal", "hard"]);
export type DonationDifficulty = typeof DonationDifficulty.Type;

/**
 * Sent with an item in place of the answer it reacts to: where the item sat in the conversation.
 * Every value comes from a fixed list and is worked out without reading any answer.
 */
export const DonationContext = Schema.Struct({
  turn: Schema.Number,
  gap: Schema.Literals(["first", "under1m", "under10m", "under1h", "over1h"]),
  request: Schema.Literals([
    "explain",
    "write",
    "fix",
    "confirm",
    "correct",
    "approve",
    "reject",
    "other",
  ]),
  length: Schema.Literals(["xs", "s", "m", "l", "xl"]),
  script: Schema.Literals(["hangul", "latin", "mixed", "other"]),
});
export type DonationContext = typeof DonationContext.Type;

/**
 * A record waiting on this device. It is sent without being asked once `heldUntil` has passed, and
 * can be removed until then.
 */
export const DonationQueueEntry = Schema.Struct({
  ...DonationRecordSummary.fields,
  id: Schema.String,
  heldUntil: Schema.String,
  provider: Schema.String,
  threadId: Schema.String,
  createdAt: Schema.String,
  /** Never leaves the device. A flagged item is not sent until `approved`. */
  sensitive: Schema.Array(DonationSensitiveTopic),
  approved: Schema.Boolean,
  context: Schema.optionalKey(DonationContext),
  /** Marks the person added to this item. They go out as a record of their own that names it. */
  outcome: Schema.optionalKey(DonationOutcome),
  difficulty: Schema.optionalKey(DonationDifficulty),
});
export type DonationQueueEntry = typeof DonationQueueEntry.Type;

/** A record the collection server holds, kept on this device so it can be withdrawn on its own. */
export const DonationSentEntry = Schema.Struct({
  ...DonationRecordSummary.fields,
  recordId: Schema.String,
  provider: Schema.String,
  sentAt: Schema.String,
  /**
   * What the collection server last said about the record: kept after its own check, part of a
   * dataset version, or held back by the check made before a version. Absent in older entries.
   */
  status: Schema.optionalKey(Schema.Literals(["stored", "included", "held"])),
  /** The dataset version the record first became part of. */
  versionId: Schema.optionalKey(Schema.String),
});

/** What the person chose to say about themselves. Optional, self-declared, picked from lists. */
export const DonationProfile = Schema.Struct({
  occupation: Schema.optionalKey(
    Schema.Literals([
      "developer",
      "designer",
      "planner",
      "researcher",
      "educator",
      "student",
      "office",
      "medical",
      "legal",
      "creator",
      "other",
    ]),
  ),
  field: Schema.optionalKey(
    Schema.Literals([
      "software",
      "data",
      "science",
      "engineering",
      "business",
      "finance",
      "health",
      "law",
      "education",
      "arts",
      "public",
      "other",
    ]),
  ),
  experience: Schema.optionalKey(Schema.Literals(["under1y", "1to3y", "3to10y", "over10y"])),
});
export type DonationProfile = typeof DonationProfile.Type;

/** Choices beyond the consent itself. Each can be changed at any time. */
export const DonationOptions = Schema.Struct({
  /** Items of one thread carry the same random id, so their order can be put back together. */
  linkTurns: Schema.Boolean,
  /** The server may make summaries, rewrites or translations from the person's items. */
  derive: Schema.Boolean,
  /** Items may go into a dataset published to anyone. */
  publicRelease: Schema.Boolean,
  /** Items that may be sensitive can be donated, each one only once the person allows it. */
  sensitive: Schema.Boolean,
});
export type DonationOptions = typeof DonationOptions.Type;
export type DonationSentEntry = typeof DonationSentEntry.Type;

export const DonationState = Schema.Struct({
  consented: Schema.Boolean,
  /** The consent text this server asks for; `consent.accept` must name it. */
  consentVersion: Schema.String,
  consentedAt: Schema.NullOr(Schema.String),
  enabledThreadIds: Schema.Array(Schema.String),
  queue: Schema.Array(DonationQueueEntry),
  /** Newest first. Older records can still be withdrawn with everything else. */
  sent: Schema.Array(DonationSentEntry),
  endpoint: Schema.NullOr(Schema.String),
  /** Threads working in these folders are never donated. */
  excludedFolders: Schema.Array(Schema.String),
  options: DonationOptions,
  profile: DonationProfile,
});
export type DonationState = typeof DonationState.Type;

/** One message of a thread next to the records donating it would send; none for an agent's reply. */
export const DonationPreviewRow = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  records: Schema.Array(DonationRecordSummary),
});
export type DonationPreviewRow = typeof DonationPreviewRow.Type;

export const DonationPreview = Schema.Struct({
  rows: Schema.Array(DonationPreviewRow),
  /** The thread's provider does not allow collection, so nothing of it is ever queued. */
  excluded: Schema.Boolean,
  /** The thread works in a folder the person excluded from donation. */
  folderExcluded: Schema.Boolean,
});
export type DonationPreview = typeof DonationPreview.Type;

export const DonationGetStateInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
});
export type DonationGetStateInput = typeof DonationGetStateInput.Type;

export const DonationGetStateResult = Schema.Struct({
  ...DonationState.fields,
  /** Present when the request named a thread. */
  preview: Schema.optionalKey(DonationPreview),
});
export type DonationGetStateResult = typeof DonationGetStateResult.Type;

export const DonationCommand = Schema.Union([
  Schema.Struct({ type: Schema.Literal("consent.accept"), version: Schema.String }),
  /** Turns every thread off and removes everything still waiting on this device. */
  Schema.Struct({ type: Schema.Literal("consent.revoke") }),
  Schema.Struct({
    type: Schema.Literal("thread.set"),
    threadId: ThreadId,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("queue.remove"), id: Schema.String }),
  /** Lets an item flagged as possibly sensitive be sent. */
  Schema.Struct({ type: Schema.Literal("queue.approve"), id: Schema.String }),
  /** Sets the marks on a waiting item; leaving both out removes them. */
  Schema.Struct({
    type: Schema.Literal("queue.annotate"),
    id: Schema.String,
    outcome: Schema.optionalKey(DonationOutcome),
    difficulty: Schema.optionalKey(DonationDifficulty),
  }),
  Schema.Struct({ type: Schema.Literal("options.set"), options: DonationOptions }),
  /** Replaces what the person says about themselves; an empty profile removes it everywhere. */
  Schema.Struct({ type: Schema.Literal("profile.set"), profile: DonationProfile }),
  /** Replaces the excluded folders; threads in them are turned off and their items removed. */
  Schema.Struct({ type: Schema.Literal("folders.set"), folders: Schema.Array(Schema.String) }),
  Schema.Struct({ type: Schema.Literal("endpoint.set"), endpoint: Schema.NullOr(Schema.String) }),
  /** Sends what is due now instead of waiting for the next automatic sending. */
  Schema.Struct({ type: Schema.Literal("queue.send") }),
  /** Asks the collection server what became of the records sent from this device. */
  Schema.Struct({ type: Schema.Literal("sent.refresh") }),
  /**
   * Asks the collection server to delete what this device sent. Without `recordIds` that is
   * everything, and the queue is emptied too.
   */
  Schema.Struct({
    type: Schema.Literal("sent.withdraw"),
    recordIds: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
]);
export type DonationCommand = typeof DonationCommand.Type;

/** Why the collection server could not be reached or understood. */
export const DonationFailure = Schema.Struct({
  code: Schema.Literals([
    "endpoint-missing",
    "endpoint-invalid",
    "network",
    "timeout",
    "server",
    "response-invalid",
  ]),
  /** The HTTP status when `code` is "server". */
  status: Schema.optionalKey(Schema.Number),
});
export type DonationFailure = typeof DonationFailure.Type;

export const DonationSendReport = Schema.Struct({
  sent: Schema.Number,
  duplicates: Schema.Number,
  /** Items the server refused. They were removed: sending them again would be refused again. */
  rejectedCount: Schema.Number,
  rejectedReasons: Schema.Array(Schema.String),
  /** Items removed unsent because their thread is gone or their consent text is outdated. */
  droppedCount: Schema.Number,
  /** Set when sending stopped early; what was not answered is still waiting. */
  failure: Schema.optionalKey(DonationFailure),
});
export type DonationSendReport = typeof DonationSendReport.Type;

/** `confirmed` is false when the collection server did not answer, so nothing counts as withdrawn. */
export const DonationWithdrawReport = Schema.Struct({
  confirmed: Schema.Boolean,
  withdrawn: Schema.Number,
  /** Items that were still waiting on this device and were removed with the withdrawal. */
  queueCleared: Schema.Number,
  failure: Schema.optionalKey(DonationFailure),
});
export type DonationWithdrawReport = typeof DonationWithdrawReport.Type;

export const DonationCommandResult = Schema.Struct({
  ...DonationState.fields,
  /** Set when the command changed nothing, with the reason. */
  refused: Schema.optionalKey(
    Schema.Literals([
      "consent-outdated",
      "not-consented",
      "provider-excluded",
      "folder-excluded",
      "endpoint-invalid",
      "folders-invalid",
      "sensitive-not-agreed",
    ]),
  ),
  /** Present after `thread.set` turns a thread off: how many of its waiting items were removed. */
  queueCleared: Schema.optionalKey(Schema.Number),
  /** Present after `queue.send`. */
  sendReport: Schema.optionalKey(DonationSendReport),
  /** Present after `sent.withdraw`. */
  withdrawReport: Schema.optionalKey(DonationWithdrawReport),
});
export type DonationCommandResult = typeof DonationCommandResult.Type;
