// @effect-diagnostics nodeBuiltinImport:off -- plain synchronous store shared with the queue in @t3tools/donation.
// @effect-diagnostics globalDate:off -- the engine in @t3tools/donation takes plain Date values.
// Donation state and queue on disk, plus the pure capture/preview logic.
// Model output is only compared against here; it never enters a record.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  checkEndpoint,
  DEFAULT_POLICY,
  DEFAULT_THRESHOLDS,
  OutboundQueue,
  processUserInput,
  providerClassOf,
  readJsonFile,
  writeJsonFile,
  type InputSpan,
  type OutboundRecord,
  type QueueItem,
} from "@t3tools/donation";

/** Bump when the consent text changes what a person agrees to; everyone is then asked again. */
export const DONATION_CONSENT_VERSION = "consent-v2";
/** Prior agent replies a message is compared against. Older ones are rarely quoted back. */
const MAX_PRIOR_ASSISTANT_TEXTS = 30;

export interface DonationRecordSummary {
  readonly recordType: OutboundRecord["recordType"];
  readonly usageTag: OutboundRecord["usageTag"];
  readonly summary: string;
}

export interface DonationQueueEntry extends DonationRecordSummary {
  readonly id: string;
  readonly heldUntil: string;
  readonly provider: string;
  readonly threadId: string;
  readonly createdAt: string;
}

export interface DonationState {
  readonly consented: boolean;
  readonly consentVersion: string;
  readonly consentedAt: string | null;
  readonly enabledThreadIds: ReadonlyArray<string>;
  readonly queue: ReadonlyArray<DonationQueueEntry>;
  readonly endpoint: string | null;
}

export interface DonationPreviewRow {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly records: ReadonlyArray<DonationRecordSummary>;
}

export interface PastedRange {
  readonly start: number;
  readonly length: number;
}

/** Splits `text` into typed and pasted spans. Ranges outside the text are clipped. */
function inputSpans(text: string, pastedRanges: ReadonlyArray<PastedRange>): Array<InputSpan> {
  const spans: Array<InputSpan> = [];
  let cursor = 0;
  for (const range of [...pastedRanges].sort((a, b) => a.start - b.start)) {
    const start = Math.max(cursor, Math.min(range.start, text.length));
    const end = Math.min(text.length, range.start + range.length);
    if (end <= start) continue;
    if (start > cursor) spans.push({ start: cursor, length: start - cursor, source: "typed" });
    spans.push({ start, length: end - start, source: "pasted" });
    cursor = end;
  }
  if (cursor < text.length)
    spans.push({ start: cursor, length: text.length - cursor, source: "typed" });
  return spans;
}

export interface DonationMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

interface PersistedState {
  consentVersion: string | null;
  consentedAt: string | null;
  endpoint: string | null;
  /** Thread id to the random session id sent in its place. `true` comes from an older build. */
  threads: Record<string, string | true>;
  /** How long an item waits before it can be sent. Only set by hand, for tests and trials. */
  holdMs?: number;
  /** Written by older builds; moved into the key file on first use. */
  donorKey?: string;
}

/**
 * Maps a provider driver to the provider the collection policy knows. Only drivers whose provider
 * and terms were checked are listed. `null` means the conversation is never collected: a driver
 * that can route to several providers, or one nobody checked, must not default to "allowed".
 */
export function policyProviderForDriver(driverKind: string | undefined): string | null {
  switch (driverKind) {
    case "codex":
      return "openai";
    case "claudeAgent":
      return "anthropic";
    case "antigravity":
      return "google";
    case "grok":
    case "cursor":
      return "xai";
    default:
      return null;
  }
}

function summarizeRecord(record: OutboundRecord): DonationRecordSummary {
  const op = record.editOp;
  const summary =
    record.content ??
    (op === undefined
      ? JSON.stringify(record.preference ?? {})
      : op.op === "replace"
        ? `@${op.position} -${op.targetLength} => ${op.newText ?? ""}`
        : op.op === "insert"
          ? `@${op.position} + ${op.newText ?? ""}`
          : `@${op.position} -${op.targetLength}`);
  return { recordType: record.recordType, usageTag: record.usageTag, summary };
}

const queueEntry = (item: QueueItem): DonationQueueEntry => ({
  ...summarizeRecord(item.record),
  id: item.id,
  heldUntil: item.heldUntil,
  provider: item.record.provider,
  threadId: item.threadId ?? item.record.sessionId,
  createdAt: item.record.createdAt,
});

const priorTexts = (texts: ReadonlyArray<string>) => texts.slice(-MAX_PRIOR_ASSISTANT_TEXTS);

/** A slash command is an instruction to the app, not something the person wrote for the model. */
const isSlashCommand = (text: string) => /^\s*\/[A-Za-z][\w:-]*(?:\s|$)/.test(text);

export class DonationStore {
  private readonly statePath: string;
  private readonly keysPath: string;
  readonly queue: OutboundQueue;

  constructor(stateDir: string, holdMs?: number) {
    const dir = NodePath.join(stateDir, "donation");
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.statePath = NodePath.join(dir, "state.json");
    this.keysPath = NodePath.join(dir, "keys.json");
    this.queue = new OutboundQueue(NodePath.join(dir, "queue.json"), holdMs ?? this.read().holdMs);
  }

  private read(): PersistedState {
    const defaults: PersistedState = {
      consentVersion: null,
      consentedAt: null,
      endpoint: null,
      threads: {},
    };
    // A file written by hand or by an older build may lack fields; an unreadable one is set
    // aside by readJsonFile, which leaves donation off until the person consents again.
    const stored = readJsonFile(this.statePath);
    return typeof stored === "object" && stored !== null
      ? { ...defaults, ...(stored as Partial<PersistedState>) }
      : defaults;
  }

  private write(state: PersistedState): void {
    writeJsonFile(this.statePath, state);
  }

  state(): DonationState {
    const s = this.read();
    const consented = s.consentVersion === DONATION_CONSENT_VERSION;
    return {
      consented,
      consentVersion: DONATION_CONSENT_VERSION,
      consentedAt: consented ? s.consentedAt : null,
      enabledThreadIds: consented ? Object.keys(s.threads) : [],
      queue: this.queue.list().map(queueEntry),
      endpoint: s.endpoint,
    };
  }

  /**
   * The key that lets the collection server group, and later withdraw, what this device sent.
   * Each server gets its own, so two servers cannot tell that the same device wrote to both.
   */
  donorKey(endpoint: string): string {
    const origin = checkEndpoint(endpoint).origin;
    const stored = readJsonFile(this.keysPath);
    const keys: Record<string, string> =
      typeof stored === "object" && stored !== null
        ? { ...(stored as Record<string, string>) }
        : {};
    const existing = keys[origin];
    if (typeof existing === "string" && existing.length >= 16) return existing;
    const state = this.read();
    // An older build kept one key in the state file; it belongs to the server it was used with.
    const key = state.donorKey ?? NodeCrypto.randomBytes(24).toString("hex");
    keys[origin] = key;
    writeJsonFile(this.keysPath, keys);
    if (state.donorKey !== undefined) {
      const { donorKey: _moved, ...rest } = state;
      this.write(rest);
    }
    return key;
  }

  endpoint(): string | null {
    return this.read().endpoint;
  }

  /** Returns false when `version` is not the consent text this build shows. */
  acceptConsent(version: string, nowMs: number): boolean {
    if (version !== DONATION_CONSENT_VERSION) return false;
    const s = this.read();
    // Threads turned on under an earlier consent text do not carry over to this one.
    const threads = s.consentVersion === DONATION_CONSENT_VERSION ? s.threads : {};
    this.write({
      ...s,
      consentVersion: DONATION_CONSENT_VERSION,
      consentedAt: new Date(nowMs).toISOString(),
      threads,
    });
    this.dropStale();
    return true;
  }

  /** Takes consent back: every thread goes off and everything still waiting is removed. */
  revokeConsent(): void {
    this.write({ ...this.read(), consentVersion: null, consentedAt: null, threads: {} });
    this.clearQueue();
  }

  /** Returns false, and keeps the saved address, when `endpoint` is not one records may go to. */
  setEndpoint(endpoint: string | null): boolean {
    const trimmed = endpoint?.trim() ?? "";
    if (trimmed !== "") {
      try {
        checkEndpoint(trimmed);
      } catch {
        return false;
      }
    }
    this.write({ ...this.read(), endpoint: trimmed === "" ? null : trimmed });
    return true;
  }

  isEnabled(threadId: string): boolean {
    const s = this.read();
    return s.consentVersion === DONATION_CONSENT_VERSION && s.threads[threadId] !== undefined;
  }

  /**
   * Returns false when consent is missing; donation stays off. Turning a thread off also removes
   * what it still had waiting: "do not donate this conversation" covers what has not left yet.
   */
  setThreadEnabled(threadId: string, enabled: boolean): boolean {
    const s = this.read();
    if (enabled) {
      if (s.consentVersion !== DONATION_CONSENT_VERSION) return false;
      if (typeof s.threads[threadId] !== "string") s.threads[threadId] = NodeCrypto.randomUUID();
      this.write(s);
      return true;
    }
    delete s.threads[threadId];
    this.write(s);
    this.forgetThread(threadId);
    return true;
  }

  removeQueueItem(id: string): boolean {
    return this.queue.remove(id);
  }

  /** Removes what a thread has waiting, e.g. because it was turned off or deleted. */
  forgetThread(threadId: string): number {
    return this.queue.removeWhere((item) => (item.threadId ?? item.record.sessionId) === threadId);
  }

  /** Removes what was queued from these messages, e.g. because they were edited or cancelled. */
  forgetMessages(messageIds: ReadonlyArray<string>): number {
    if (messageIds.length === 0) return 0;
    const ids = new Set(messageIds);
    return this.queue.removeWhere(
      (item) => item.messageId !== undefined && ids.has(item.messageId),
    );
  }

  /** Removes items collected under a consent text the person has not agreed to in this build. */
  dropStale(): number {
    return this.queue.removeWhere(
      (item) => item.record.consentVersion !== DONATION_CONSENT_VERSION,
    );
  }

  queuedThreadIds(): ReadonlyArray<string> {
    return [...new Set(this.queue.list().map((item) => item.threadId ?? item.record.sessionId))];
  }

  clearQueue(): number {
    return this.queue.removeWhere(() => true);
  }

  /** Processes one user message of a donating thread and queues what may leave the device. */
  capture(input: {
    readonly threadId: string;
    readonly messageId?: string;
    readonly text: string;
    readonly pastedRanges?: ReadonlyArray<PastedRange>;
    readonly driverKind: string | undefined;
    readonly priorAssistantTexts: ReadonlyArray<string>;
    readonly nowMs: number;
  }): ReadonlyArray<DonationQueueEntry> {
    if (!this.isEnabled(input.threadId) || input.text.trim() === "") return [];
    if (isSlashCommand(input.text)) return [];
    const provider = policyProviderForDriver(input.driverKind);
    if (provider === null) return [];
    const state = this.read();
    let sessionId = state.threads[input.threadId];
    if (typeof sessionId !== "string") {
      sessionId = NodeCrypto.randomUUID();
      state.threads[input.threadId] = sessionId;
      this.write(state);
    }
    const now = new Date(input.nowMs);
    const records = processUserInput(
      { text: input.text, spans: inputSpans(input.text, input.pastedRanges ?? []) },
      priorTexts(input.priorAssistantTexts),
      {
        provider,
        policy: DEFAULT_POLICY,
        consentVersion: DONATION_CONSENT_VERSION,
        sessionId,
        thresholds: DEFAULT_THRESHOLDS,
        now,
      },
    );
    return records.map((record) =>
      queueEntry(this.queue.enqueue(record, now, input.threadId, input.messageId)),
    );
  }
}

/** What donating this thread would have sent, computed without queueing or sending anything. */
export function previewThread(input: {
  readonly threadId: string;
  readonly driverKind: string | undefined;
  readonly messages: ReadonlyArray<DonationMessage>;
  readonly nowMs: number;
}): ReadonlyArray<DonationPreviewRow> {
  const provider = policyProviderForDriver(input.driverKind);
  const now = new Date(input.nowMs);
  const assistantTexts: Array<string> = [];
  const rows: Array<DonationPreviewRow> = [];
  for (const message of input.messages) {
    if (message.role === "assistant") {
      assistantTexts.push(message.text);
      rows.push({ role: "assistant", text: message.text, records: [] });
    } else if (message.role === "user") {
      const records =
        provider === null || isSlashCommand(message.text)
          ? []
          : processUserInput({ text: message.text }, priorTexts(assistantTexts), {
              provider,
              policy: DEFAULT_POLICY,
              consentVersion: DONATION_CONSENT_VERSION,
              sessionId: "preview",
              thresholds: DEFAULT_THRESHOLDS,
              now,
            });
      rows.push({ role: "user", text: message.text, records: records.map(summarizeRecord) });
    }
  }
  return rows;
}

/** Whether the collection policy excludes this driver's provider entirely. */
export function isCollectionExcluded(driverKind: string | undefined): boolean {
  const provider = policyProviderForDriver(driverKind);
  return provider === null || providerClassOf(DEFAULT_POLICY, provider) === "excluded";
}
