import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { DonationPreviewRow, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
  const preview = query.data?.preview ?? null;

  const accept = async () => {
    setSaving(true);
    setFailure(null);
    let result = await runCommand({ environmentId, input: { type: "consent.accept" } });
    if (result._tag === "Success") {
      result = await runCommand({
        environmentId,
        input: { type: "thread.set", threadId, enabled: true },
      });
    }
    setSaving(false);
    if (result._tag === "Success") {
      onClose();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    setFailure(error instanceof Error ? error.message : gt`Could not turn donation on.`);
  };

  const excluded = preview?.excluded === true;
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
                Each message of this thread is on the left. What donating it would send is on the
                right.
              </T>
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          {preview === null ? (
            <p className="text-muted-foreground text-sm">
              {query.error ?? gt`Loading the preview…`}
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
                <li>
                  <T>Only the right column leaves this device. AI answers are never sent.</T>
                </li>
                <li>
                  <T>
                    Items marked Training are used to train and evaluate Korean language models.
                    Items marked Evaluation are used for evaluation only.
                  </T>
                </li>
                <li>
                  <T>
                    After you agree, threads with donation on add items to the queue without asking
                    for each one. You can delete them before they are sent.
                  </T>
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
                disabled={!allowed || saving || preview === null}
              >
                <T>Agree and turn donation on</T>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
