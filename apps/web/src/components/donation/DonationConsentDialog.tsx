import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { DonationPreviewRow, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { DONATION_OPERATOR, PRIVACY_POLICY_URL, TERMS_URL } from "~/legalLinks";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { DONATION_RECORD_TYPE_LABELS, DONATION_USAGE_LABELS } from "./donationLabels";

function PreviewTable({ rows }: { readonly rows: ReadonlyArray<DonationPreviewRow> }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Table className="table-fixed" aria-label={gt`What donating this thread sends`}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-1/2">
            <T>Original conversation</T>
          </TableHead>
          <TableHead className="w-1/2">
            <T>What goes to the server</T>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={2} className="text-center whitespace-normal">
              <span className="text-muted-foreground">
                <T>This thread has no messages yet.</T>
              </span>
            </TableCell>
          </TableRow>
        ) : (
          rows.map((row, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- preview rows have no id and never reorder
            <TableRow key={index}>
              <TableCell className="align-top whitespace-normal">
                <span className="block text-muted-foreground">
                  {row.role === "user"
                    ? gt({ context: "who wrote a message: the person using the app" })`You`
                    : gt({ context: "who wrote a message: the AI agent" })`AI`}
                </span>
                <span className="line-clamp-6 wrap-anywhere whitespace-pre-wrap" dir="auto">
                  {row.text}
                </span>
              </TableCell>
              <TableCell className="align-top whitespace-normal">
                {row.role === "assistant" ? (
                  <span className="text-muted-foreground">
                    <T>Not sent (AI answer)</T>
                  </span>
                ) : row.records.length === 0 ? (
                  <span className="text-muted-foreground">
                    <T>Nothing to send</T>
                  </span>
                ) : (
                  <ul className="space-y-2">
                    {row.records.map((record, recordIndex) => (
                      // oxlint-disable-next-line react/no-array-index-key -- records of one message have no id and never reorder
                      <li key={recordIndex} className="space-y-1">
                        <span className="flex flex-wrap gap-1">
                          <Badge variant="info" size="sm">
                            {m(DONATION_RECORD_TYPE_LABELS[record.recordType])}
                          </Badge>
                          <Badge variant="outline" size="sm">
                            {m(DONATION_USAGE_LABELS[record.usageTag])}
                          </Badge>
                        </span>
                        <span
                          className="line-clamp-6 block wrap-anywhere whitespace-pre-wrap"
                          dir="auto"
                        >
                          {record.summary}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}

/**
 * Shows what donating the thread would send and takes the person's consent. A thread whose
 * provider does not allow collection gets the reason instead, and cannot be turned on.
 */
export function DonationConsentDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const query = useEnvironmentQuery(
    serverEnvironment.donationState({ environmentId, input: { threadId } }),
    useMessages(),
  );
  const allowed = useAtomValue(serverEnvironment.donationCommand.permissionAtom(environmentId));
  const runCommand = useAtomCommand(serverEnvironment.donationCommand, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const preview = query.data?.preview ?? null;

  const accept = async () => {
    setSaving(true);
    setFailure(null);
    let result = await runCommand({
      environmentId,
      input: { type: "consent.accept", version: query.data?.consentVersion ?? "" },
    });
    if (result._tag === "Success" && result.value.refused === undefined) {
      result = await runCommand({
        environmentId,
        input: { type: "thread.set", threadId, enabled: true },
      });
    }
    setSaving(false);
    if (result._tag === "Success") {
      if (result.value.refused === undefined) onClose();
      else if (
        result.value.refused === "provider-excluded" ||
        result.value.refused === "folder-excluded"
      )
        query.refresh();
      else setFailure(gt`What you agree to has changed. Close this and open it again.`);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    setFailure(error instanceof Error ? error.message : gt`Could not turn donation on.`);
  };

  const folderExcluded = preview?.folderExcluded === true;
  const excluded = preview?.excluded === true || folderExcluded;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {excluded ? (
              <T>This thread cannot be donated</T>
            ) : (
              <T>Check before turning donation on</T>
            )}
          </DialogTitle>
          {excluded ? null : (
            <DialogDescription>
              <T>
                This is an example made from this thread&apos;s earlier messages: each message is on
                the left, and what donating a message like it would send is on the right. Only
                messages you send after turning donation on are collected. The example cannot tell
                which parts of an earlier message were pasted, so it shows them too. When a message
                is really collected, pasted text is left out.
              </T>
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          {preview === null ? (
            <p className="text-muted-foreground text-sm">
              {query.error ?? gt`Loading the preview…`}
            </p>
          ) : folderExcluded ? (
            <p className="text-sm">
              <T>
                This thread works in a folder you excluded from donation in Settings, so donation
                stays off for it. Remove the folder from that list to donate from it.
              </T>
            </p>
          ) : excluded ? (
            <p className="text-sm">
              <T>
                Conversations with this agent are not collected under its provider&apos;s terms, so
                donation stays off for this thread.
              </T>
            </p>
          ) : (
            <>
              <PreviewTable rows={preview.rows} />
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground text-sm">
                <li className="text-foreground">
                  <T>
                    Your items go to <Var>{DONATION_OPERATOR}</Var>, the person who runs this
                    service. They are kept for 3 years from the day they arrive and then deleted. An
                    item you withdraw is deleted right away.
                  </T>
                </li>
                <li>
                  <T>
                    Only what you type into the message box is collected. AI answers, attachments
                    and earlier messages are never sent. Pasted text is left out, except that a
                    paste shorter than six characters cannot be told apart from typing.
                  </T>
                </li>
                <li>
                  <T>
                    Phone numbers, e-mail and street addresses, ID, card, account and car plate
                    numbers, links, passwords and keys are masked on this device, and the collection
                    server masks them once more when an item arrives. Names are masked when a title
                    or label comes with them, and companies when a legal form does. Other names can
                    stay, so do not donate conversations about other people. A masked item is still
                    handled as personal information.
                  </T>
                </li>
                <li>
                  <T>
                    Items that may be about health, sex life, beliefs, politics, crime, genetics or
                    ethnicity are marked and held back. Agreeing here does not cover them: they are
                    sent only if you turn on the separate choice for them in Settings → Data
                    donation and then allow each one. One you do not allow within 7 days is deleted.
                  </T>
                </li>
                <li>
                  <T>
                    Each item also carries the AI provider&apos;s name, the time, how many
                    characters were typed and pasted, how many things were masked or left out, and a
                    random ID for this thread that is replaced after 20 messages or a day. A random
                    key for this device goes with each sending so that you can withdraw later. Your
                    account, the thread&apos;s title and file names are not sent.
                  </T>
                </li>
                <li>
                  <T>
                    Because the AI&apos;s answer is not sent, each item also says where it sat in
                    the conversation: which message it was, how long after the one before, what kind
                    of request it is, how long it is and whether it is in Korean or English. These
                    are picked from fixed lists by looking only at what you wrote. You can also mark
                    how an item turned out and how hard it was; a mark is sent with it.
                  </T>
                </li>
                <li>
                  <T>
                    Items marked Training are used to train and evaluate Korean language models.
                    Items marked Evaluation are used for evaluation only. The operator provides them
                    to companies and research institutes building such models, and may be paid for
                    it. Donors are not paid, and this is not a donation for tax purposes, so no
                    receipt is given.
                  </T>
                </li>
                <li>
                  <T>
                    Who receives the items is not decided yet. Nothing is provided to anyone until
                    this screen names who receives it and you agree again.
                  </T>
                </li>
                <li>
                  <T>
                    People may read some items to check quality. They see only what is shown on the
                    right, never who sent it.
                  </T>
                </li>
                <li>
                  <T>
                    After you agree, what passes the automatic check on this device is sent on its
                    own about 10 minutes after you write it, without asking for each item. Until
                    then you can delete it, and turning donation off for a thread removes what it
                    has waiting. After that you can ask to have it deleted in Settings → Data
                    donation.
                  </T>
                </li>
                <li>
                  <T>
                    Making new data from your items, putting them in a public dataset and telling
                    your occupation are separate choices in Settings → Data donation. All are off
                    until you turn them on.
                  </T>
                </li>
                <li>
                  <T>
                    You do not have to agree. Without donation the app works the same, and you can
                    take your consent back at any time.
                  </T>{" "}
                  <a
                    className="underline underline-offset-2"
                    href={PRIVACY_POLICY_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    <T>Privacy policy</T>
                  </a>
                  {" · "}
                  <a
                    className="underline underline-offset-2"
                    href={TERMS_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    <T>Terms of use</T>
                  </a>
                </li>
              </ul>
            </>
          )}
          {failure === null ? null : (
            <p role="alert" className="text-destructive text-xs">
              {failure}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          {excluded ? (
            <Button variant="outline" size="sm" onClick={onClose}>
              <T>Close</T>
            </Button>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                onClick={() => void accept()}
                disabled={!allowed || saving || preview === null || !confirmed}
              >
                <T>Agree and turn donation on</T>
              </Button>
              <label className="flex cursor-pointer items-start gap-2 text-sm sm:order-first sm:basis-full">
                <span className="mt-0.5 flex">
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(checked) => setConfirmed(checked === true)}
                  />
                </span>
                <span>
                  <T>
                    I am 14 or older and live in Korea, where I am using this now. I will donate
                    only what I am free to share, and will turn donation off for work secrets and
                    other people&apos;s private matters.
                  </T>
                </span>
              </label>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
