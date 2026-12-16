// @effect-diagnostics nodeBuiltinImport:off -- plain synchronous store shared with the queue in @t3tools/donation.
// @effect-diagnostics globalDate:off -- the engine in @t3tools/donation takes plain Date values.
// Donation state and queue on disk, plus the pure capture/preview logic.
// Model output is only compared against here. It enters a record only for a service registered in
// the collection policy as allowing it, and this build registers none.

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
  usageTagFor,
  type AnnotationContent,
  type ConsentScope,
  type ContextInfo,
  type DonorProfile,
  type InputSpan,
  type OutboundRecord,
  type QueueItem,
  type RecordStatus,
  type SensitiveTopic,
} from "@t3tools/donation";

/** Bump when the consent text changes what a person agrees to; everyone is then asked again. */
export const DONATION_CONSENT_VERSION = "consent-v6";
/**
 * The kinds of record this consent text asks to give, kept with the consent. Nothing of another
 * kind leaves the device, even if the engine starts producing it.
 */
export const DONATION_CONSENT_DATA_TYPES: ReadonlyArray<OutboundRecord["recordType"]> = [
  "instruction",
  "corrective_turn",
  "edit_op",
  "annotation",
];
/** A thread's random id is replaced after this many items or this long, so chains stay short. */
const LINK_MAX_TURNS = 20;
const LINK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Prior agent replies a message is compared against. Older ones are rarely quoted back. */
const MAX_PRIOR_ASSISTANT_TEXTS = 30;
/** Sent records kept for withdrawing one by one. Older ones go with "withdraw everything". */
const MAX_SENT_ENTRIES = 500;
const MAX_EXCLUDED_FOLDERS = 50;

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
  readonly sensitive: ReadonlyArray<SensitiveTopic>;
  readonly approved: boolean;
  readonly context?: Omit<ContextInfo, "rules">;
  readonly outcome?: NonNullable<AnnotationContent["outcome"]>;
  readonly difficulty?: NonNullable<AnnotationContent["difficulty"]>;
}

export interface DonationOptions {
  readonly linkTurns: boolean;
  readonly derive: boolean;
  readonly publicRelease: boolean;
  /** Items that may be sensitive can be donated, each one only once the person allows it. */
  readonly sensitive: boolean;
}

const DEFAULT_OPTIONS: DonationOptions = {
  linkTurns: true,
  derive: false,
  publicRelease: false,
  sensitive: false,
};

/** What a donating thread is known by outside this device, and where its next item sits. */
interface ThreadLink {
  id: string;
  startedAt: string;
  /** Items sent under `id`. */
  linked: number;
  /** Items since donation was turned on for the thread. */
  turns: number;
  lastAt?: string;
}

export interface DonationSentEntry extends DonationRecordSummary {
  readonly recordId: string;
  readonly provider: string;
  readonly sentAt: string;
  readonly status?: RecordStatus["status"];
  readonly versionId?: string;
}

export interface DonationState {
  readonly consented: boolean;
  readonly consentVersion: string;
  readonly consentedAt: string | null;
  readonly enabledThreadIds: ReadonlyArray<string>;
  readonly queue: ReadonlyArray<DonationQueueEntry>;
  readonly sent: ReadonlyArray<DonationSentEntry>;
  readonly endpoint: string | null;
  readonly excludedFolders: ReadonlyArray<string>;
  readonly options: DonationOptions;
  readonly profile: DonorProfile;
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
  /** Record kinds agreed to. Missing in consents from older builds, which agreed to the same text. */
  consentDataTypes?: Array<OutboundRecord["recordType"]>;
  endpoint: string | null;
  /** Thread id to what is sent in its place. A string or `true` comes from an older build. */
  threads: Record<string, ThreadLink | string | true>;
  options?: Partial<DonationOptions>;
  /** When each extra permission was last turned on: the record of that separate consent. */
  optionsAgreedAt?: Partial<Record<"derive" | "publicRelease" | "sensitive" | "profile", string>>;
  profile?: DonorProfile;
  /** The collection server has not been told about the latest `profile` yet. */
  profileUnsynced?: boolean;
  /**
   * Consent was taken back while the collection server could not be asked to delete what it holds.
   * Nothing is sent until that request has gone through.
   */
  withdrawalOwed?: boolean;
  /** How long an item waits before it is sent. Only set by hand, for tests and trials. */
  holdMs?: number;
  /** Written by older builds; moved into the key file on first use. */
  donorKey?: string;
  /** Threads working in these folders are never donated, e.g. a workplace's repositories. */
  excludedFolders?: Array<string>;
}

/**
 * 운영자의 수집 서버 주소. 동의 화면이 "받는 곳"으로 알리는 사람이 운영하는 주소여야 한다.
 * 이 주소가 있으면 글은 이 주소나 같은 컴퓨터로만 간다. 남이 퍼뜨린 주소를 저장해도 쓰지 않는다.
 * 비워 두면 기본 주소가 없고, 저장한 주소를 그대로 쓴다.
 */
const OPERATOR_COLLECTION_ENDPOINT: string = "https://collect.dureon.ai";

/**
 * T3CODE_DONATION_ENDPOINT points a developer's build at their own collection server; empty means
 * no fixed server at all.
 */
export const operatorEndpoint = (): string =>
  process.env.T3CODE_DONATION_ENDPOINT ?? OPERATOR_COLLECTION_ENDPOINT;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const endpointUrl = (endpoint: string): URL | null => {
  try {
    return checkEndpoint(endpoint);
  } catch {
    return null;
  }
};

/** Folder paths compare with forward slashes, without a trailing slash, and case-blind on Windows. */
function folderKey(path: string): string {
  let key = path.trim().replace(/\\/g, "/");
  while (key.length > 1 && key.endsWith("/")) key = key.slice(0, -1);
  return /^[A-Za-z]:(?:\/|$)/.test(key) || key.startsWith("//") ? key.toLowerCase() : key;
}

const isAbsoluteFolder = (path: string) => /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(path.trim());

/** Whether `folder` is one of `excluded` or inside one. */
export function isInExcludedFolder(
  folder: string | undefined,
  excluded: ReadonlyArray<string>,
): boolean {
  if (folder === undefined || folder.trim() === "") return false;
  const key = folderKey(folder);
  return excluded.some((entry) => {
    const root = folderKey(entry);
    return key === root || key.startsWith(root.endsWith("/") ? root : `${root}/`);
  });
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

const queueEntry = (item: QueueItem, marks?: AnnotationContent): DonationQueueEntry => {
  const context = item.record.context;
  return {
    ...summarizeRecord(item.record),
    id: item.id,
    heldUntil: item.heldUntil,
    provider: item.record.provider,
    threadId: item.threadId ?? item.record.sessionId,
    createdAt: item.record.createdAt,
    sensitive: item.sensitive ?? [],
    approved: item.approved === true,
    ...(context === undefined
      ? {}
      : {
          context: {
            turn: context.turn,
            gap: context.gap,
            request: context.request,
            length: context.length,
            script: context.script,
          },
        }),
    ...(marks?.outcome === undefined ? {} : { outcome: marks.outcome }),
    ...(marks?.difficulty === undefined ? {} : { difficulty: marks.difficulty }),
  };
};

/** Waiting items as the person sees them: marks show on the item they name, not as rows. */
function queueEntries(items: ReadonlyArray<QueueItem>): Array<DonationQueueEntry> {
  const marks = new Map(
    items.flatMap((item) =>
      item.record.annotation === undefined
        ? []
        : [[item.record.annotation.target, item.record.annotation] as const],
    ),
  );
  return items
    .filter((item) => item.record.recordType !== "annotation")
    .map((item) => queueEntry(item, marks.get(item.record.ref ?? "")));
}

const cleanProfile = (profile: DonorProfile | undefined): DonorProfile => ({
  ...(profile?.occupation === undefined ? {} : { occupation: profile.occupation }),
  ...(profile?.field === undefined ? {} : { field: profile.field }),
  ...(profile?.experience === undefined ? {} : { experience: profile.experience }),
});

const priorTexts = (texts: ReadonlyArray<string>) => texts.slice(-MAX_PRIOR_ASSISTANT_TEXTS);

/** A slash command is an instruction to the app, not something the person wrote for the model. */
const isSlashCommand = (text: string) => /^\s*\/[A-Za-z][\w:-]*(?:\s|$)/.test(text);

export class DonationStore {
  private readonly statePath: string;
  private readonly keysPath: string;
  private readonly sentPath: string;
  readonly queue: OutboundQueue;
  private readonly operatorEndpoint: string | null;

  constructor(stateDir: string, holdMs?: number, operatorEndpoint = "") {
    this.operatorEndpoint = endpointUrl(operatorEndpoint) === null ? null : operatorEndpoint;
    const dir = NodePath.join(stateDir, "donation");
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.statePath = NodePath.join(dir, "state.json");
    this.keysPath = NodePath.join(dir, "keys.json");
    this.sentPath = NodePath.join(dir, "sent.json");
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
      queue: queueEntries(this.queue.list()),
      sent: this.sentList(),
      endpoint: this.endpoint(),
      excludedFolders: s.excludedFolders ?? [],
      options: { ...DEFAULT_OPTIONS, ...s.options },
      profile: cleanProfile(s.profile),
    };
  }

  setOptions(options: DonationOptions, nowMs: number): void {
    const s = this.read();
    const before = { ...DEFAULT_OPTIONS, ...s.options };
    const agreedAt = { ...s.optionsAgreedAt };
    for (const key of ["derive", "publicRelease", "sensitive"] as const) {
      if (options[key] && !before[key]) agreedAt[key] = new Date(nowMs).toISOString();
      if (!options[key]) delete agreedAt[key];
    }
    this.write({ ...s, options: { ...options }, optionsAgreedAt: agreedAt });
    if (!options.sensitive) this.queue.disapproveAll();
  }

  /** Keeps what the person says about themselves; the collection server is told on the next send. */
  setProfile(profile: DonorProfile, nowMs: number): void {
    const s = this.read();
    const cleaned = cleanProfile(profile);
    const { profile: _since, ...agreedAt } = s.optionsAgreedAt ?? {};
    this.write({
      ...s,
      profile: cleaned,
      profileUnsynced: true,
      optionsAgreedAt:
        Object.keys(cleaned).length === 0
          ? agreedAt
          : { ...agreedAt, profile: _since ?? new Date(nowMs).toISOString() },
    });
  }

  /** The profile the collection server still has to be told about; `null` asks it to delete. */
  unsyncedProfile(): DonorProfile | null | undefined {
    const s = this.read();
    if (s.profileUnsynced !== true) return undefined;
    const profile = cleanProfile(s.profile);
    return Object.keys(profile).length === 0 ? null : profile;
  }

  markProfileSynced(): void {
    const { profileUnsynced: _done, ...rest } = this.read();
    this.write(rest);
  }

  /**
   * Adds the person's marks to a waiting item. They are queued as a record of their own that names
   * the item, with the use the policy gives marks for that provider.
   */
  annotateQueueItem(
    id: string,
    marks: Pick<AnnotationContent, "outcome" | "difficulty">,
    nowMs: number,
  ): boolean {
    const item = this.queue.list().find((entry) => entry.id === id);
    if (item === undefined) return false;
    return this.queue.annotate(
      id,
      marks,
      usageTagFor(DEFAULT_POLICY, item.record.provider, "annotation"),
      new Date(nowMs),
    );
  }

  private sentList(): Array<DonationSentEntry> {
    const stored = readJsonFile(this.sentPath);
    return Array.isArray(stored) ? (stored as Array<DonationSentEntry>) : [];
  }

  /** Keeps what the collection server now holds, so it can be withdrawn on its own later. */
  recordSent(
    items: ReadonlyArray<QueueItem>,
    delivered: ReadonlyArray<{ readonly id: string; readonly recordId: string }>,
    nowMs: number,
  ): void {
    if (delivered.length === 0) return;
    const byId = new Map(items.map((item) => [item.id, item]));
    const sentAt = new Date(nowMs).toISOString();
    const known = new Set(this.sentList().map((entry) => entry.recordId));
    const added: Array<DonationSentEntry> = [];
    for (const { id, recordId } of delivered) {
      const item = byId.get(id);
      // Marks go with the item they name: withdrawing that item removes them on the server too.
      if (item === undefined || known.has(recordId) || item.record.recordType === "annotation") {
        continue;
      }
      known.add(recordId);
      added.push({
        ...summarizeRecord(item.record),
        recordId,
        provider: item.record.provider,
        sentAt,
        // The server answers only after its own check, so a delivered record is one it kept.
        status: "stored",
      });
    }
    writeJsonFile(
      this.sentPath,
      [...added.reverse(), ...this.sentList()].slice(0, MAX_SENT_ENTRIES),
    );
  }

  /** Forgets sent records the collection server deleted. */
  forgetSent(recordIds: ReadonlyArray<string> | "all"): void {
    const ids = recordIds === "all" ? null : new Set(recordIds);
    writeJsonFile(
      this.sentPath,
      ids === null ? [] : this.sentList().filter((entry) => !ids.has(entry.recordId)),
    );
  }

  /** Records what the collection server said about sent records. Others keep what they had. */
  applySentStatus(statuses: ReadonlyArray<RecordStatus>): void {
    if (statuses.length === 0) return;
    const byId = new Map(statuses.map((status) => [status.recordId, status]));
    writeJsonFile(
      this.sentPath,
      this.sentList().map((entry): DonationSentEntry => {
        const status = byId.get(entry.recordId);
        if (status === undefined) return entry;
        const { versionId: _previous, ...rest } = entry;
        return {
          ...rest,
          status: status.status,
          ...(status.versionId === undefined ? {} : { versionId: status.versionId }),
        };
      }),
    );
  }

  excludedFolders(): ReadonlyArray<string> {
    return this.read().excludedFolders ?? [];
  }

  /** Returns false, and keeps the saved list, when a folder is not an absolute path. */
  setExcludedFolders(folders: ReadonlyArray<string>): boolean {
    const cleaned: Array<string> = [];
    const seen = new Set<string>();
    for (const folder of folders) {
      const trimmed = folder.trim();
      if (trimmed === "") continue;
      if (!isAbsoluteFolder(trimmed) || trimmed.length > 1000) return false;
      if (seen.has(folderKey(trimmed))) continue;
      seen.add(folderKey(trimmed));
      cleaned.push(trimmed);
    }
    if (cleaned.length > MAX_EXCLUDED_FOLDERS) return false;
    this.write({ ...this.read(), excludedFolders: cleaned });
    return true;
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

  /** Where records may go: the operator's server, or this computer while testing. */
  private allowsEndpoint(endpoint: string): boolean {
    const url = endpointUrl(endpoint);
    if (url === null) return false;
    if (this.operatorEndpoint === null || LOCAL_HOSTS.has(url.hostname)) return true;
    return url.origin === new URL(this.operatorEndpoint).origin;
  }

  endpoint(): string | null {
    const saved = this.read().endpoint;
    return saved != null && this.allowsEndpoint(saved) ? saved : this.operatorEndpoint;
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
      consentDataTypes: [...DONATION_CONSENT_DATA_TYPES],
      threads,
    });
    this.dropStale();
    return true;
  }

  /**
   * Takes consent back: every thread goes off, everything still waiting is removed, and the extra
   * permissions and the profile go with it.
   */
  revokeConsent(withdrawalOwed = false): void {
    const {
      consentDataTypes: _scope,
      options: _options,
      optionsAgreedAt: _agreedAt,
      profile,
      ...rest
    } = this.read();
    this.write({
      ...rest,
      consentVersion: null,
      consentedAt: null,
      threads: {},
      ...(profile === undefined ? {} : { profileUnsynced: true }),
      ...(withdrawalOwed || rest.withdrawalOwed === true ? { withdrawalOwed: true } : {}),
    });
    this.clearQueue();
  }

  withdrawalOwed(): boolean {
    return this.read().withdrawalOwed === true;
  }

  markWithdrawalDone(): void {
    const { withdrawalOwed: _done, ...rest } = this.read();
    this.write(rest);
  }

  /** Returns false, and keeps the saved address, when `endpoint` is not one records may go to. */
  setEndpoint(endpoint: string | null): boolean {
    const trimmed = endpoint?.trim() ?? "";
    if (trimmed !== "" && !this.allowsEndpoint(trimmed)) return false;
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
      if (s.threads[threadId] === undefined) s.threads[threadId] = true;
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

  /** False, and nothing changes, until the person has agreed to donating possibly sensitive items. */
  approveQueueItem(id: string): boolean {
    if (!{ ...DEFAULT_OPTIONS, ...this.read().options }.sensitive) return false;
    return this.queue.approve(id);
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

  /** The record kinds the person's consent covers; none without consent. */
  consentedDataTypes(): ReadonlyArray<OutboundRecord["recordType"]> {
    const s = this.read();
    if (s.consentVersion !== DONATION_CONSENT_VERSION) return [];
    return s.consentDataTypes ?? DONATION_CONSENT_DATA_TYPES;
  }

  /**
   * Removes items that must not leave under this build's consent: another consent text, a kind
   * the consent does not cover, or a check record from an older build that carried the threshold
   * values themselves instead of their id.
   */
  dropStale(): number {
    const types = this.consentedDataTypes();
    return this.queue.removeWhere(
      (item) =>
        item.record.consentVersion !== DONATION_CONSENT_VERSION ||
        !types.includes(item.record.recordType) ||
        typeof item.record.similarityCheck?.thresholdId !== "string",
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
    const now = new Date(input.nowMs);
    const options = { ...DEFAULT_OPTIONS, ...state.options };
    const stored = state.threads[input.threadId];
    const previous = typeof stored === "object" ? stored : undefined;
    // A long chain of one person's writing is easier to recognise, so the id does not live long.
    const fresh =
      previous === undefined ||
      previous.linked >= LINK_MAX_TURNS ||
      input.nowMs - Date.parse(previous.startedAt) >= LINK_MAX_AGE_MS;
    const link: ThreadLink = {
      id: fresh ? NodeCrypto.randomUUID() : previous.id,
      startedAt: fresh ? now.toISOString() : previous.startedAt,
      linked: fresh ? 0 : previous.linked,
      turns: previous?.turns ?? 0,
      ...(previous?.lastAt === undefined ? {} : { lastAt: previous.lastAt }),
    };
    const scopes: Array<ConsentScope> = [
      ...(options.derive ? (["derive"] as const) : []),
      ...(options.publicRelease ? (["public"] as const) : []),
    ];
    const records = processUserInput(
      { text: input.text, spans: inputSpans(input.text, input.pastedRanges ?? []) },
      priorTexts(input.priorAssistantTexts),
      {
        provider,
        policy: DEFAULT_POLICY,
        consentVersion: DONATION_CONSENT_VERSION,
        // With linking off every item gets an id of its own, so the server cannot join them.
        sessionId: options.linkTurns ? link.id : NodeCrypto.randomUUID(),
        thresholds: DEFAULT_THRESHOLDS,
        now,
        turn: link.turns + 1,
        previousAt: link.lastAt === undefined ? undefined : new Date(link.lastAt),
        scopes,
      },
    );
    const types = this.consentedDataTypes();
    const kept = records.filter((record) => types.includes(record.recordType));
    if (kept.length === 0) return [];
    state.threads[input.threadId] = {
      ...link,
      linked: link.linked + 1,
      turns: link.turns + 1,
      lastAt: now.toISOString(),
    };
    this.write(state);
    return kept.map((record) =>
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
