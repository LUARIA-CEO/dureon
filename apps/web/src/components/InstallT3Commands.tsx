import { T } from "gt-react";
import { CLI_INSTALL_PS1_URL, CLI_INSTALL_SH_URL } from "~/branding";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: install `t3`, then run `command`. Both installers are shown
 * because the browser showing this is often not the computer being set up.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  // Without installer addresses of this fork's own, only the command is shown.
  const hasInstaller = Boolean(CLI_INSTALL_SH_URL && CLI_INSTALL_PS1_URL);
  return (
    <div className={cn("space-y-2", className)}>
      {hasInstaller ? (
        <>
          <p className="text-xs text-muted-foreground">macOS, Linux</p>
          <CommandBlock command={`curl -fsSL ${CLI_INSTALL_SH_URL} | sh`} />
          <p className="text-xs text-muted-foreground">Windows (PowerShell)</p>
          <CommandBlock command={`irm ${CLI_INSTALL_PS1_URL} | iex`} />
          <p className="text-xs text-muted-foreground">
            <T>Then</T>
          </p>
        </>
      ) : null}
      <CommandBlock command={command} />
      {hasInstaller ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Skip the install if you already have <code className="font-mono">t3</code>. If{" "}
            <code className="font-mono">t3</code> is not found after installing, add the folder the
            installer names to your PATH.
          </T>
        </p>
      ) : null}
    </div>
  );
}
