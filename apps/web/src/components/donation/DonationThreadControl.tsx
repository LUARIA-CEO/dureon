import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { DonationConsentDialog } from "./DonationConsentDialog";

/** Whether the thread's provider rules out collection, or null when the answer does not arrive. */
const readCollectionExcluded = ({ environmentId, threadId }: ScopedThreadRef) =>
  Effect.runPromise(
    AtomRegistry.getResult(
      appAtomRegistry,
      serverEnvironment.donationState({ environmentId, input: { threadId } }),
      { suspendOnWaiting: true },
    ).pipe(
      Effect.map((state) => state.preview?.excluded ?? null),
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );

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
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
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
    setPending(true);
    const excluded = await readCollectionExcluded(threadRef);
    setPending(false);
    if (excluded === null) {
      toastManager.add({ type: "error", title: gt`Could not turn donation on` });
      return;
    }
    if (excluded) {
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
        variant="ghost"
        size="xs"
        disabled={!allowed || pending}
        onClick={() => void (enabled ? setEnabled(false) : turnOn())}
      >
        {enabled ? <T>Turn donation off</T> : <T>Turn donation on</T>}
      </Button>
      {dialogOpen ? (
        <DonationConsentDialog threadRef={threadRef} onClose={() => setDialogOpen(false)} />
      ) : null}
    </div>
  );
}
