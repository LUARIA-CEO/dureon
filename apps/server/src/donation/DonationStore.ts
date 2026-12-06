// @effect-diagnostics nodeBuiltinImport:off -- plain synchronous store shared with the queue in @t3tools/donation.
// @effect-diagnostics globalDate:off -- the engine in @t3tools/donation takes plain Date values.
// Donation state and queue on disk, plus the pure capture/preview logic.
// Model output is only compared against here; it never enters a record.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  DEFAULT_POLICY,
  DEFAULT_THRESHOLDS,
  OutboundQueue,
  processUserInput,
  providerClassOf,
  type InputSpan,
  type OutboundRecord,
  type QueueItem,
} from "@t3tools/donation";

const DONATION_CONSENT_VERSION = "consent-v1";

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
  endpoint: string | null;
  donorKey: string;
  threads: Record<string, true>;
  /** How long an item waits before it can be sent. Only set by hand, for tests and trials. */
  holdMs?: number;
}

/**
 * Maps a provider driver to the provider the collection policy knows.
 * `null` means the conversation is never collected: either the provider's terms forbid it
 * (xAI) or the driver could not be resolved.
 */
export function policyProviderForDriver(driverKind: string | undefined): string | null {
  switch (driverKind) {
    case undefined:
      return null;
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
      return driverKind;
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
  threadId: item.record.sessionId,
  createdAt: item.record.createdAt,
});

export class DonationStore {
  private readonly statePath: string;
  readonly queue: OutboundQueue;

  constructor(stateDir: string, holdMs?: number) {
    const dir = NodePath.join(stateDir, "donation");
    NodeFS.mkdirSync(dir, { recursive: true });
    this.statePath = NodePath.join(dir, "state.json");
    this.queue = new OutboundQueue(
      NodePath.join(dir, "queue.json"),
      holdMs ?? (NodeFS.existsSync(this.statePath) ? this.read().holdMs : undefined),
    );
  }

  private read(): PersistedState {
    const defaults: PersistedState = {
      consentVersion: null,
      endpoint: null,
      donorKey: NodeCrypto.randomBytes(24).toString("hex"),
      threads: {},
    };
    if (!NodeFS.existsSync(this.statePath)) return defaults;
    // A file written by hand or by an older build may lack fields.
    const stored = JSON.parse(
      NodeFS.readFileSync(this.statePath, "utf8"),
    ) as Partial<PersistedState>;
    return { ...defaults, ...stored };
  }

  private write(state: PersistedState): void {
    NodeFS.writeFileSync(this.statePath, JSON.stringify(state, null, 2), "utf8");
  }

  state(): DonationState {
    const s = this.read();
    return {
      consented: s.consentVersion === DONATION_CONSENT_VERSION,
      enabledThreadIds: Object.keys(s.threads),
      queue: this.queue.list().map(queueEntry),
      endpoint: s.endpoint,
    };
  }

  donorKey(): string {
    const s = this.read();
    this.write(s);
    return s.donorKey;
  }

  endpoint(): string | null {
    return this.read().endpoint;
  }

  acceptConsent(): void {
    this.write({ ...this.read(), consentVersion: DONATION_CONSENT_VERSION });
  }

  setEndpoint(endpoint: string | null): void {
    this.write({ ...this.read(), endpoint: endpoint?.trim() ? endpoint.trim() : null });
  }

  isEnabled(threadId: string): boolean {
    const s = this.read();
    return s.consentVersion === DONATION_CONSENT_VERSION && s.threads[threadId] === true;
  }

  /** Returns false when consent is missing; donation stays off. */
  setThreadEnabled(threadId: string, enabled: boolean): boolean {
    const s = this.read();
    if (enabled) {
      if (s.consentVersion !== DONATION_CONSENT_VERSION) return false;
      s.threads[threadId] = true;
    } else {
      delete s.threads[threadId];
    }
    this.write(s);
    return true;
  }

  removeQueueItem(id: string): boolean {
    return this.queue.remove(id);
  }

  /** Processes one user message of a donating thread and queues what may leave the device. */
  capture(input: {
    readonly threadId: string;
    readonly text: string;
    readonly pastedRanges?: ReadonlyArray<PastedRange>;
    readonly driverKind: string | undefined;
    readonly priorAssistantTexts: ReadonlyArray<string>;
    readonly nowMs: number;
  }): ReadonlyArray<DonationQueueEntry> {
    if (!this.isEnabled(input.threadId) || input.text.trim() === "") return [];
    const provider = policyProviderForDriver(input.driverKind);
    if (provider === null) return [];
    const now = new Date(input.nowMs);
    const records = processUserInput(
      { text: input.text, spans: inputSpans(input.text, input.pastedRanges ?? []) },
      [...input.priorAssistantTexts],
      {
        provider,
        policy: DEFAULT_POLICY,
        consentVersion: DONATION_CONSENT_VERSION,
        sessionId: input.threadId,
        thresholds: DEFAULT_THRESHOLDS,
        now,
      },
    );
    return records.map((record) => queueEntry(this.queue.enqueue(record, now)));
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
        provider === null
          ? []
          : processUserInput({ text: message.text }, [...assistantTexts], {
              provider,
              policy: DEFAULT_POLICY,
              consentVersion: DONATION_CONSENT_VERSION,
              sessionId: input.threadId,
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
