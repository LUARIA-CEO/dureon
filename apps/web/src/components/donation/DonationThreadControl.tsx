import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { HeartIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { DonationConsentDialog } from "./DonationConsentDialog";

/** Header control that turns donation on or off for the open thread and shows when it is on. */
export function DonationThreadControl({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  // Without a thread in the input, so every thread of the environment shares one cheap read.
  const { data } = useEnvironmentQuery(
    serverEnvironment.donationState({ environmentId, input: {} }),
  );
  const allowed = useAtomValue(serverEnvironment.donationCommand.permissionAtom(environmentId));
  const runCommand = useAtomCommand(serverEnvironment.donationCommand);
  const [pending, setPending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  // An environment whose server has no donation support answers nothing: show no control.
  if (data === null) return null;
  const enabled = data.enabledThreadIds.includes(threadId);

  const setEnabled = async (next: boolean) => {
    setPending(true);
    const result = await runCommand({
      environmentId,
      input: { type: "thread.set", threadId, enabled: next },
    });
    setPending(false);
    if (result._tag === "Success") {
      // The server refuses a thread whose provider rules collection out; the dialog says why.
      const waiting = result.value.queueCleared ?? 0;
      if (result.value.refused !== undefined) setDialogOpen(true);
      else if (!next && waiting > 0) {
        toastManager.add({
          type: "info",
          title: gt`Donation is off for this thread`,
          description: gt`Its ${{ count: waiting }} waiting items were removed from this device.`,
        });
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: next ? gt`Could not turn donation on` : gt`Could not turn donation off`,
      description: error instanceof Error ? error.message : undefined,
    });
  };

  const turnOn = async () => {
    if (!data.consented) {
      setDialogOpen(true);
      return;
    }
    await setEnabled(true);
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {enabled ? (
        <Badge variant="success" size="sm">
          <T context="status badge: this thread is being donated">Donating</T>
        </Badge>
      ) : null}
      <Button
        variant={enabled ? "ghost" : "outline"}
        size="xs"
        disabled={!allowed || pending}
        aria-pressed={enabled}
        onClick={() => void (enabled ? setEnabled(false) : turnOn())}
      >
        {enabled ? null : <HeartIcon aria-hidden />}
        {enabled ? <T>Turn donation off</T> : <T>Turn donation on</T>}
      </Button>
      {dialogOpen ? (
        <DonationConsentDialog threadRef={threadRef} onClose={() => setDialogOpen(false)} />
      ) : null}
    </div>
  );
}
