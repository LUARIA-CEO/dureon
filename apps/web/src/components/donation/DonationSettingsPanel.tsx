import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DonationCommand,
  DonationFailure,
  DonationOptions,
  DonationQueueEntry,
  DonationSendReport,
  DonationSentEntry,
  DonationWithdrawReport,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, type Msg } from "gt-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  DONATION_DIFFICULTY_LABELS,
  DONATION_EXPERIENCE_LABELS,
  DONATION_FIELD_LABELS,
  DONATION_GAP_LABELS,
  DONATION_LENGTH_LABELS,
  DONATION_OCCUPATION_LABELS,
  DONATION_OUTCOME_LABELS,
  DONATION_RECORD_TYPE_LABELS,
  DONATION_REQUEST_LABELS,
  DONATION_SCRIPT_LABELS,
  DONATION_SENSITIVE_LABELS,
  DONATION_USAGE_LABELS,
  donationProviderName,
  isDonationItemDue,
} from "./donationLabels";

const NOT_PICKED = "";

/** A list to pick one value from, with a first entry that picks nothing. */
function PickOne<Value extends string>({
  label,
  none,
  value,
  labels,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly none: string;
  readonly value: Value | undefined;
  readonly labels: Readonly<Record<Value, string | Msg>>;
  readonly disabled: boolean;
  readonly onPick: (value: Value | undefined) => void;
}) {
  const m = useMessages();
  const values = Object.keys(labels) as Array<Value>;
  return (
    <Select
      value={value ?? NOT_PICKED}
      disabled={disabled}
      onValueChange={(next) => onPick(values.find((candidate) => candidate === next))}
    >
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label}>
        <SelectValue>{value === undefined ? none : m(labels[value])}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem value={NOT_PICKED}>{none}</SelectItem>
        {values.map((candidate) => (
          <SelectItem key={candidate} value={candidate}>
            {m(labels[candidate])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function DonationEnvironmentSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useEnvironmentQuery(
    serverEnvironment.donationState({ environmentId, input: {} }),
    m,
  );
  const allowed = useAtomValue(serverEnvironment.donationCommand.permissionAtom(environmentId));
  const runCommand = useAtomCommand(serverEnvironment.donationCommand);
  const [pending, setPending] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState<string | null>(null);
  const [endpointRefused, setEndpointRefused] = useState(false);
  const [foldersDraft, setFoldersDraft] = useState<string | null>(null);
  const [foldersRefused, setFoldersRefused] = useState(false);
  const [report, setReport] = useState<DonationSendReport | null>(null);
  const [withdrawal, setWithdrawal] = useState<DonationWithdrawReport | null>(null);
  const state = query.data;
  const refreshState = query.refresh;
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server queues records as turns are sent and sends them on its own as time passes; no command of this client reports either
  useEffect(() => {
    refreshState();
    const timer = setInterval(() => {
      setNowMs(Date.now());
      refreshState();
    }, 60_000);
    return () => clearInterval(timer);
  }, [refreshState]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what became of sent items is known only to the collection server, which is asked once when the page opens
  useEffect(() => {
    if (allowed) void runCommand({ environmentId, input: { type: "sent.refresh" } });
  }, [allowed, environmentId, runCommand]);

  const run = async (input: DonationCommand) => {
    setPending(true);
    const result = await runCommand({ environmentId, input });
    setPending(false);
    setNowMs(Date.now());
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update data donation`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  };
  const saveEndpoint = async () => {
    if (endpointDraft === null) return;
    const saved = await run({ type: "endpoint.set", endpoint: endpointDraft.trim() || null });
    if (saved === null) return;
    setEndpointRefused(saved.refused === "endpoint-invalid");
    if (saved.refused === undefined) setEndpointDraft(null);
  };
  const saveFolders = async () => {
    if (foldersDraft === null) return;
    const saved = await run({ type: "folders.set", folders: foldersDraft.split(/\r?\n/) });
    if (saved === null) return;
    setFoldersRefused(saved.refused === "folders-invalid");
    if (saved.refused === undefined) setFoldersDraft(null);
  };
  const failureText = (failure: DonationFailure) => {
    switch (failure.code) {
      case "endpoint-missing":
        return gt`Set the collection server address first.`;
      case "endpoint-invalid":
        return gt`The collection server address is not valid. It must start with https://.`;
      case "network":
        return gt`Could not reach the collection server.`;
      case "timeout":
        return gt`The collection server took too long to answer.`;
      case "server":
        return gt`The collection server answered with an error (${{ status: failure.status ?? 0 }}).`;
      case "response-invalid":
        return gt`The collection server's answer could not be read.`;
    }
  };
  const sendReportText = (sendReport: DonationSendReport) =>
    [
      gt`Sent ${{ sent: sendReport.sent }}, already received ${{ duplicates: sendReport.duplicates }}, refused ${{ rejected: sendReport.rejectedCount }}.`,
      sendReport.rejectedReasons.length > 0
        ? gt`Refused items were removed. Reason: ${{ reasons: sendReport.rejectedReasons.join("; ") }}`
        : null,
      sendReport.droppedCount > 0
        ? gt`${{ count: sendReport.droppedCount }} items were removed unsent because their thread was deleted or what you agreed to has changed.`
        : null,
      sendReport.failure === undefined
        ? null
        : gt`${{ reason: failureText(sendReport.failure) }} What was not sent is still waiting.`,
    ]
      .filter((part) => part !== null)
      .join(" ");
  const withdrawalText = (withdrawReport: DonationWithdrawReport) =>
    withdrawReport.confirmed
      ? gt`The collection server deleted ${{ withdrawn: withdrawReport.withdrawn }} items, and ${{ cleared: withdrawReport.queueCleared }} waiting items were removed from this device.`
      : gt`${{ reason: withdrawReport.failure === undefined ? "" : failureText(withdrawReport.failure) }} Nothing was withdrawn from the server. ${{ cleared: withdrawReport.queueCleared }} waiting items were removed from this device.`;
  const revokeConsent = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Take back your consent? Donation turns off for every thread, everything waiting on this device is removed, and the collection server is asked to delete everything sent from this device. This cannot be undone.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await run({ type: "consent.revoke" });
    if (result !== null) setWithdrawal(result.withdrawReport ?? null);
  };
  const sentStatusText = (entry: DonationSentEntry) => {
    switch (entry.status) {
      case "stored":
        return gt({ context: "status of a sent item: the server checked and keeps it" })`Kept`;
      case "included":
        return gt({
          context: "status of a sent item: it is part of a dataset version",
        })`In dataset ${{ version: entry.versionId ?? "" }}`;
      case "held":
        return gt({
          context: "status of a sent item: a later check held it back from datasets",
        })`Held back`;
      case undefined:
        return "";
    }
  };
  const contextText = (context: NonNullable<DonationQueueEntry["context"]>) =>
    [
      gt({
        context: "which message of the thread a donated item is, counted since donation was on",
      })`message ${{ turn: context.turn }}`,
      m(DONATION_GAP_LABELS[context.gap]),
      m(DONATION_REQUEST_LABELS[context.request]),
      m(DONATION_LENGTH_LABELS[context.length]),
      m(DONATION_SCRIPT_LABELS[context.script]),
    ].join(" · ");
  const setOption = (change: Partial<DonationOptions>) => {
    if (state !== null) void run({ type: "options.set", options: { ...state.options, ...change } });
  };
  const send = async () => {
    const sent = await run({ type: "queue.send" });
    if (sent !== null) setReport(sent.sendReport ?? null);
  };

  const withdrawOne = async (recordId: string, summary: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Ask the collection server to delete this item? This cannot be undone. "${{ content: summary.slice(0, 200) }}"`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await run({ type: "sent.withdraw", recordIds: [recordId] });
    if (result !== null) setWithdrawal(result.withdrawReport ?? null);
  };

  const withdrawSent = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Ask the collection server to delete everything sent from this device, and remove everything waiting here? This cannot be undone.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await run({ type: "sent.withdraw" });
    if (result !== null) setWithdrawal(result.withdrawReport ?? null);
  };

  if (state === null) {
    return (
      <p className="px-3 text-muted-foreground text-sm sm:px-4">
        {query.error ?? gt`Loading data donation…`}
      </p>
    );
  }
  const endpoint = endpointDraft ?? state.endpoint ?? "";
  const readyCount = state.queue.filter((entry) => isDonationItemDue(entry, nowMs)).length;
  const nextHeldUntil = state.queue
    .filter((entry) => entry.sensitive.length === 0 || entry.approved)
    .map((entry) => entry.heldUntil)
    .toSorted()[0];
  const sendStatus =
    state.endpoint === null
      ? gt`No collection server is set, so nothing is sent. Items waiting here are deleted after 7 days.`
      : readyCount > 0
        ? gt`${{ count: readyCount }} items are due and go out with the next sending.`
        : nextHeldUntil !== undefined
          ? gt`The next item goes out at ${{ time: formatDateTimeTimestamp(nextHeldUntil, timestampFormat) }}.`
          : state.queue.length > 0
            ? gt`What is waiting may be sensitive. Allow an item above to send it.`
            : null;
  return (
    <>
      <SettingsSection
        id="donation-queue"
        title={gt`Waiting to be sent`}
        description={
          <T>
            Nothing here has left this device. Each item passed the automatic check and is sent on
            its own at the time shown; you can delete it before then. An item that may be sensitive
            waits until you allow it, and is deleted after 7 days if you do not.
          </T>
        }
      >
        <Table aria-label={gt`Items waiting to be sent`}>
          <TableHeader>
            <TableRow>
              <TableHead>
                <T context="table column: the kind of donated record">Type</T>
              </TableHead>
              <TableHead>
                <T context="table column: what a donated record may be used for">Use</T>
              </TableHead>
              <TableHead>
                <T>Content that goes to the server</T>
              </TableHead>
              <TableHead>
                <T context="table column: the AI provider the conversation was with">AI</T>
              </TableHead>
              <TableHead>
                <T context="table column: the time at which an item is sent automatically">
                  Goes out
                </T>
              </TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {state.queue.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center whitespace-normal">
                  <span className="text-muted-foreground">
                    <T>Nothing is waiting to be sent.</T>
                  </span>
                </TableCell>
              </TableRow>
            ) : (
              state.queue.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>{m(DONATION_RECORD_TYPE_LABELS[entry.recordType])}</TableCell>
                  <TableCell>{m(DONATION_USAGE_LABELS[entry.usageTag])}</TableCell>
                  <TableCell className="w-full whitespace-normal">
                    {entry.sensitive.length > 0 ? (
                      <span className="mb-1 flex flex-wrap items-center gap-1">
                        {entry.sensitive.map((topic) => (
                          <Badge key={topic} variant="warning" size="sm">
                            {m(DONATION_SENSITIVE_LABELS[topic])}
                          </Badge>
                        ))}
                        <span className="text-muted-foreground text-xs">
                          {entry.approved ? (
                            <T>You allowed this to be sent.</T>
                          ) : (
                            <T>May be sensitive. Not sent until you allow it.</T>
                          )}
                        </span>
                      </span>
                    ) : null}
                    <span className="line-clamp-4 wrap-anywhere whitespace-pre-wrap" dir="auto">
                      {entry.summary}
                    </span>
                    {entry.context === undefined ? null : (
                      <span className="mt-1 block text-muted-foreground text-xs">
                        <T>Sent with it:</T> {contextText(entry.context)}
                      </span>
                    )}
                    <span className="mt-1.5 flex flex-wrap gap-1.5">
                      <span className="max-w-60 min-w-36 flex-1">
                        <PickOne
                          label={gt`How it turned out: ${{ content: entry.summary.slice(0, 60) }}`}
                          none={gt({
                            context: "no outcome picked for a donated item",
                          })`Outcome: not marked`}
                          value={entry.outcome}
                          labels={DONATION_OUTCOME_LABELS}
                          disabled={!allowed || pending}
                          onPick={(outcome) =>
                            void run({
                              type: "queue.annotate",
                              id: entry.id,
                              ...(outcome === undefined ? {} : { outcome }),
                              ...(entry.difficulty === undefined
                                ? {}
                                : { difficulty: entry.difficulty }),
                            })
                          }
                        />
                      </span>
                      <span className="max-w-60 min-w-36 flex-1">
                        <PickOne
                          label={gt`How hard it was: ${{ content: entry.summary.slice(0, 60) }}`}
                          none={gt({
                            context: "no difficulty picked for a donated item",
                          })`Difficulty: not marked`}
                          value={entry.difficulty}
                          labels={DONATION_DIFFICULTY_LABELS}
                          disabled={!allowed || pending}
                          onPick={(difficulty) =>
                            void run({
                              type: "queue.annotate",
                              id: entry.id,
                              ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
                              ...(difficulty === undefined ? {} : { difficulty }),
                            })
                          }
                        />
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>{donationProviderName(entry.provider)}</TableCell>
                  <TableCell>
                    {entry.sensitive.length > 0 && !entry.approved
                      ? gt({
                          context: "when a possibly sensitive item is sent: only once allowed",
                        })`When allowed`
                      : state.endpoint === null
                        ? "-"
                        : formatDateTimeTimestamp(entry.heldUntil, timestampFormat)}
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {entry.sensitive.length > 0 && !entry.approved ? (
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={!allowed || pending}
                          aria-label={gt`Allow sending this item: ${{ content: entry.summary.slice(0, 60) }}`}
                          onClick={() => void run({ type: "queue.approve", id: entry.id })}
                        >
                          <T context="button: allows one sensitive item to be sent">Allow</T>
                        </Button>
                      ) : null}
                      <Button
                        variant="destructive-outline"
                        size="xs"
                        disabled={!allowed || pending}
                        aria-label={gt`Delete this item: ${{ content: entry.summary.slice(0, 60) }}`}
                        onClick={() => void run({ type: "queue.remove", id: entry.id })}
                      >
                        <T context="button: deletes one item waiting to be sent">Delete</T>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SettingsSection>
      <SettingsSection
        id="donation-sent"
        title={gt`Items sent`}
        description={
          <T>
            What the collection server checked once more and keeps from this device. You can ask it
            to delete any item.
          </T>
        }
      >
        <Table aria-label={gt`Items sent`}>
          <TableHeader>
            <TableRow>
              <TableHead>
                <T context="table column: the kind of donated record">Type</T>
              </TableHead>
              <TableHead>
                <T>Content the server received</T>
              </TableHead>
              <TableHead>
                <T context="table column: the AI provider the conversation was with">AI</T>
              </TableHead>
              <TableHead>
                <T context="table column: when an item was sent">Sent at</T>
              </TableHead>
              <TableHead>
                <T context="table column: what became of a sent item on the server">Status</T>
              </TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {state.sent.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center whitespace-normal">
                  <span className="text-muted-foreground">
                    <T>Nothing has been sent from this device.</T>
                  </span>
                </TableCell>
              </TableRow>
            ) : (
              state.sent.map((entry) => (
                <TableRow key={entry.recordId}>
                  <TableCell>{m(DONATION_RECORD_TYPE_LABELS[entry.recordType])}</TableCell>
                  <TableCell className="w-full whitespace-normal">
                    <span className="line-clamp-4 wrap-anywhere whitespace-pre-wrap" dir="auto">
                      {entry.summary}
                    </span>
                  </TableCell>
                  <TableCell>{donationProviderName(entry.provider)}</TableCell>
                  <TableCell>{formatDateTimeTimestamp(entry.sentAt, timestampFormat)}</TableCell>
                  <TableCell>{sentStatusText(entry)}</TableCell>
                  <TableCell>
                    <Button
                      variant="destructive-outline"
                      size="xs"
                      disabled={!allowed || pending || state.endpoint === null}
                      aria-label={gt`Withdraw this item: ${{ content: entry.summary.slice(0, 60) }}`}
                      onClick={() => void withdrawOne(entry.recordId, entry.summary)}
                    >
                      <T context="button: asks the server to delete one sent item">Withdraw</T>
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SettingsSection>
      <SettingsSection id="donation-sending" title={gt`Sending`}>
        <SettingsRow
          title={gt`Collection server address`}
          description={
            endpointRefused
              ? gt`That address was not saved. It must start with https://.`
              : gt`Where donated items are sent. Nothing is sent while this is empty. Enter only an address announced on the operator's own site: whoever runs that address receives your items.`
          }
          control={
            <div className="flex w-full items-center gap-2 sm:w-96">
              <Input
                type="url"
                aria-label={gt`Collection server address`}
                value={endpoint}
                disabled={!allowed}
                aria-invalid={endpointRefused}
                onChange={(event) => {
                  setEndpointRefused(false);
                  setEndpointDraft(event.currentTarget.value);
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!allowed || pending || endpointDraft === null}
                onClick={() => void saveEndpoint()}
              >
                <T>Save</T>
              </Button>
            </div>
          }
        />
        <SettingsRow
          title={gt`Automatic sending`}
          description={
            report === null
              ? [
                  gt`Items are sent on their own when their time comes. The collection server checks each one again and keeps only what passes.`,
                  sendStatus,
                ]
                  .filter((part) => part !== null)
                  .join(" ")
              : sendReportText(report)
          }
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!allowed || pending || state.endpoint === null || readyCount === 0}
              onClick={() => void send()}
            >
              <T>Send now</T>
            </Button>
          }
        />
        <SettingsRow
          title={gt`Withdraw what was sent`}
          description={
            withdrawal === null
              ? gt`Asks the collection server to delete everything sent from this device, and removes everything still waiting here.`
              : withdrawalText(withdrawal)
          }
          control={
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={
                !allowed || pending || (state.endpoint === null && state.queue.length === 0)
              }
              onClick={() => void withdrawSent()}
            >
              <T>Withdraw everything</T>
            </Button>
          }
        />
      </SettingsSection>
      <SettingsSection
        id="donation-extras"
        title={gt`Give more (optional)`}
        description={
          <T>
            Everything here is up to you and can be changed at any time. A change applies to what
            you write from then on.
          </T>
        }
      >
        <SettingsRow
          title={gt`AI answers`}
          description={gt`Not sent. An answer may only be sent for an AI whose terms allow it, such as an open model running on your own computer, and you would be asked first. No such AI is registered yet.`}
          control={
            <Badge variant="outline" size="sm">
              <T context="state of a setting: AI answers are not sent">Off</T>
            </Badge>
          }
        />
        <SettingsRow
          title={gt`Keep a thread's messages in order`}
          description={gt`Messages from one thread carry the same random ID so their order can be put back together. The ID is not the thread's and is replaced after 20 messages or a day. Turn this off and every message stands alone.`}
          control={
            <Switch
              checked={state.options.linkTurns}
              disabled={!allowed || pending || !state.consented}
              onCheckedChange={(checked) => setOption({ linkTurns: Boolean(checked) })}
              aria-label={gt`Keep a thread's messages in order`}
            />
          }
        />
        <SettingsRow
          title={gt`Let new data be made from my items`}
          description={gt`The operator may have an AI write summaries, rewrites or translations of your items and add them to the dataset. If you withdraw an item, what was made from it is removed too.`}
          control={
            <Switch
              checked={state.options.derive}
              disabled={!allowed || pending || !state.consented}
              onCheckedChange={(checked) => setOption({ derive: Boolean(checked) })}
              aria-label={gt`Let new data be made from my items`}
            />
          }
        />
        <SettingsRow
          title={gt`Allow a public dataset`}
          description={gt`Your items may go into a dataset anyone can download, no sooner than 30 days after you send them. Once published, a withdrawn item is taken out of the next edition and put on a removal list, but copies already downloaded cannot be taken back.`}
          control={
            <Switch
              checked={state.options.publicRelease}
              disabled={!allowed || pending || !state.consented}
              onCheckedChange={(checked) => setOption({ publicRelease: Boolean(checked) })}
              aria-label={gt`Allow a public dataset`}
            />
          }
        />
        <SettingsRow
          title={gt`About me`}
          description={gt`Tell who wrote the items, in broad terms only. It is kept apart from your items, is your own word, and is widened or left out when few donors share it. Pick "Not given" to remove it.`}
          control={
            <div className="flex w-full flex-col gap-2 sm:w-56">
              <PickOne
                label={gt`Occupation`}
                none={gt({ context: "no occupation picked" })`Occupation: not given`}
                value={state.profile.occupation}
                labels={DONATION_OCCUPATION_LABELS}
                disabled={!allowed || pending || !state.consented}
                onPick={(occupation) => {
                  const { occupation: _previous, ...rest } = state.profile;
                  void run({
                    type: "profile.set",
                    profile: occupation === undefined ? rest : { ...rest, occupation },
                  });
                }}
              />
              <PickOne
                label={gt`Field`}
                none={gt({ context: "no field of work picked" })`Field: not given`}
                value={state.profile.field}
                labels={DONATION_FIELD_LABELS}
                disabled={!allowed || pending || !state.consented}
                onPick={(field) => {
                  const { field: _previous, ...rest } = state.profile;
                  void run({
                    type: "profile.set",
                    profile: field === undefined ? rest : { ...rest, field },
                  });
                }}
              />
              <PickOne
                label={gt`Experience`}
                none={gt({ context: "no years of experience picked" })`Experience: not given`}
                value={state.profile.experience}
                labels={DONATION_EXPERIENCE_LABELS}
                disabled={!allowed || pending || !state.consented}
                onPick={(experience) => {
                  const { experience: _previous, ...rest } = state.profile;
                  void run({
                    type: "profile.set",
                    profile: experience === undefined ? rest : { ...rest, experience },
                  });
                }}
              />
            </div>
          }
        />
      </SettingsSection>
      <SettingsSection id="donation-folders" title={gt`Folders never donated`}>
        <SettingsRow
          title={gt`Excluded folders`}
          description={
            foldersRefused
              ? gt`Not saved. Write one full folder path per line, such as C:/Work or /home/me/work.`
              : gt`Threads working in these folders or inside them cannot turn donation on, and turn off when you add their folder. One full path per line, such as your workplace's repositories.`
          }
          control={
            <div className="flex w-full flex-col items-end gap-2 sm:w-96">
              <Textarea
                aria-label={gt`Excluded folders`}
                value={foldersDraft ?? state.excludedFolders.join("\n")}
                disabled={!allowed}
                aria-invalid={foldersRefused}
                rows={3}
                onChange={(event) => {
                  setFoldersRefused(false);
                  setFoldersDraft(event.currentTarget.value);
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!allowed || pending || foldersDraft === null}
                onClick={() => void saveFolders()}
              >
                <T>Save</T>
              </Button>
            </div>
          }
        />
      </SettingsSection>
      <SettingsSection id="donation-consent" title={gt`Consent`}>
        <SettingsRow
          title={
            state.consentedAt === null
              ? gt`You have not agreed to donate`
              : gt`You agreed on ${{ date: formatDateTimeTimestamp(state.consentedAt, timestampFormat) }}`
          }
          description={gt`Taking consent back turns donation off for every thread, removes everything waiting on this device, and asks the collection server to delete what you sent. If the server cannot be reached, it is asked again on its own before anything else is sent.`}
          control={
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={!allowed || pending || !state.consented}
              onClick={() => void revokeConsent()}
            >
              <T>Take consent back</T>
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}

export function DonationSettingsPanel() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      <p className="px-3 text-muted-foreground text-sm sm:px-4">
        <T>
          Donation is off until you turn it on for a thread, from that thread&apos;s header. A
          thread with donation on collects only text you typed yourself; AI answers are never sent
          and pasted text is left out. Each item is checked on this device and sent on its own about
          10 minutes after you write it, and the collection server checks it once more before
          keeping it.
        </T>
      </p>
      {environment ? (
        <DonationEnvironmentSettings
          key={environment.environmentId}
          environmentId={environment.environmentId}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
