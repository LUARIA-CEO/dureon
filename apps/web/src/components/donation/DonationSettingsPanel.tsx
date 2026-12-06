import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DonationCommand,
  DonationFailure,
  DonationSendReport,
  DonationWithdrawReport,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { toastManager } from "../ui/toast";
import { DONATION_RECORD_TYPE_LABELS, DONATION_USAGE_LABELS } from "./donationLabels";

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
  const [report, setReport] = useState<DonationSendReport | null>(null);
  const [withdrawal, setWithdrawal] = useState<DonationWithdrawReport | null>(null);
  const state = query.data;
  const refreshState = query.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server queues records as turns are sent, which no command of this client reports
  useEffect(() => {
    refreshState();
  }, [refreshState]);

  const run = async (input: DonationCommand) => {
    setPending(true);
    const result = await runCommand({ environmentId, input });
    setPending(false);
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
      gt`Take back your consent? Donation turns off for every thread and everything waiting on this device is removed.`,
      { variant: "destructive" },
    );
    if (confirmed) await run({ type: "consent.revoke" });
  };
  const send = async () => {
    const sent = await run({ type: "queue.send" });
    if (sent !== null) setReport(sent.sendReport ?? null);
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
  return (
    <>
      <SettingsSection
        id="donation-queue"
        title={gt`Waiting to be sent`}
        description={
          <T>
            Nothing here has left this device. Each item can be sent only after the time shown, and
            you can delete it any time before it is sent.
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
                <T context="table column: the time from which an item can be sent">Can be sent</T>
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
                    <span className="line-clamp-4 wrap-anywhere whitespace-pre-wrap" dir="auto">
                      {entry.summary}
                    </span>
                  </TableCell>
                  <TableCell>{entry.provider}</TableCell>
                  <TableCell>{formatDateTimeTimestamp(entry.heldUntil, timestampFormat)}</TableCell>
                  <TableCell>
                    <Button
                      variant="destructive-outline"
                      size="xs"
                      disabled={!allowed || pending}
                      aria-label={gt`Delete this item: ${{ content: entry.summary.slice(0, 60) }}`}
                      onClick={() => void run({ type: "queue.remove", id: entry.id })}
                    >
                      <T context="button: deletes one item waiting to be sent">Delete</T>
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
              : gt`Where donated items are sent. Nothing is sent while this is empty.`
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
          title={gt`Send what can be sent`}
          description={
            report === null
              ? gt`Sends the items whose waiting time has passed. Nothing is sent until you press this.`
              : sendReportText(report)
          }
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!allowed || pending || state.endpoint === null || state.queue.length === 0}
              onClick={() => void send()}
            >
              <T>Send what can be sent</T>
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
      <SettingsSection id="donation-consent" title={gt`Consent`}>
        <SettingsRow
          title={
            state.consentedAt === null
              ? gt`You have not agreed to donate`
              : gt`You agreed on ${{ date: formatDateTimeTimestamp(state.consentedAt, timestampFormat) }}`
          }
          description={gt`Taking consent back turns donation off for every thread and removes everything waiting on this device. What was already sent stays on the server until you withdraw it.`}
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
          thread with donation on queues only text you typed yourself; AI answers and pasted text
          are never sent. Queued items stay on this device until you send them from this page.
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
