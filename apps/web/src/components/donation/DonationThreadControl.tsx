import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { HeartIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { DonationConsentDialog } from "./DonationConsentDialog";
import { isDonationItemDue } from "./donationLabels";

/** How often the header rereads the queue: the server adds items as messages are sent. */
const QUEUE_REFRESH_MS = 60_000;

/**
 * Header control that turns donation on or off for the open thread, shows what it has waiting,
 * and sends what can be sent. A draft has no thread on the server yet, so it only explains when
 * donation can be turned on.
 */
export function DonationThreadControl({
  threadRef,
  draft = false,
  threadUpdatedAt = null,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft?: boolean;
  /** Changes when a message is sent or a run starts or ends, which is when items get queued. */
  readonly threadUpdatedAt?: string | null;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  // Without a thread in the input, so every thread of the environment shares one cheap read.
  const { data, refresh } = useEnvironmentQuery(
    serverEnvironment.donationState({ environmentId, input: {} }),
  );
  const allowed = useAtomValue(serverEnvironment.donationCommand.permissionAtom(environmentId));
  const runCommand = useAtomCommand(serverEnvironment.donationCommand);
  const [pending, setPending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server queues items as messages are sent and makes them sendable as time passes; no command of this client reports either
  useEffect(() => {
    if (draft) return;
    refresh();
    const timer = setInterval(() => {
      setNowMs(Date.now());
      refresh();
    }, QUEUE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [draft, refresh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server queues a message while handling it, after the send call returns; the thread changing is the first sign of that
  useEffect(() => {
    if (draft || threadUpdatedAt === null) return;
    refresh();
  }, [draft, threadUpdatedAt, refresh]);
  // An environment whose server has no donation support answers nothing: show no control.
  if (data === null) return null;

  if (draft) {
    return (
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        onClick={() =>
          toastManager.add({
            type: "info",
            title: gt`Send a first message, then turn donation on`,
            description: gt`Donation is turned on for each thread from its header, once the thread has started. Only messages you type after that are queued.`,
          })
        }
      >
        <HeartIcon aria-hidden />
        <T>Turn donation on</T>
      </Button>
    );
  }

  const enabled = data.enabledThreadIds.includes(threadId);
  const waitingHere = data.queue.filter((entry) => entry.threadId === threadId).length;
  // The thread changes after an item is queued, so its time is never earlier than "now" was then.
  const dueAt = Math.max(nowMs, threadUpdatedAt === null ? 0 : Date.parse(threadUpdatedAt));
  const ready = data.queue.filter((entry) => isDonationItemDue(entry, dueAt)).length;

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

  const sendReady = async () => {
    setPending(true);
    const result = await runCommand({ environmentId, input: { type: "queue.send" } });
    setPending(false);
    if (result._tag === "Success") {
      const report = result.value.sendReport;
      if (report?.failure === undefined) {
        toastManager.add({
          type: "success",
          title: gt`Sent ${{ count: report?.sent ?? 0 }} donated items`,
          description: gt`You can see and withdraw them in Settings → Data donation.`,
        });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not send donated items`,
          description: gt`They are still waiting on this device. Settings → Data donation shows why.`,
        });
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not send donated items`,
      description: error instanceof Error ? error.message : undefined,
    });
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {enabled ? (
        <Badge variant="success" size="sm">
          <T context="status badge: this thread is being donated">Donating</T>
        </Badge>
      ) : null}
      {ready > 0 && data.endpoint !== null ? (
        <Button
          variant="outline"
          size="xs"
          disabled={!allowed || pending}
          title={gt`Sends donated items whose waiting time has passed, from every thread.`}
          onClick={() => void sendReady()}
        >
          {gt`Send ${{ count: ready }} donations`}
        </Button>
      ) : waitingHere > 0 ? (
        <Button
          variant="ghost"
          size="xs"
          title={gt`Items from this thread wait on this device before they can be sent. See them in Settings → Data donation.`}
          render={<Link to="/settings/donation" />}
        >
          {gt`${{ count: waitingHere }} waiting`}
        </Button>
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
