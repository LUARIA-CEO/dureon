import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

// Providers report option names and levels in English. The common ones are shown translated;
// anything else (model-specific names) stays as the provider wrote it.
const KNOWN_OPTION_LABELS: Readonly<Record<string, string | Msg>> = {
  Reasoning: msg({ context: "model option name" })`Reasoning`,
  Effort: msg({ context: "model option name" })`Effort`,
  Speed: msg({ context: "model option name" })`Speed`,
  Thinking: msg({ context: "model option name" })`Thinking`,
  None: msg({ context: "model option level" })`None`,
  Minimal: msg({ context: "model option level" })`Minimal`,
  Low: msg({ context: "model option level" })`Low`,
  Medium: msg({ context: "model option level" })`Medium`,
  High: msg({ context: "model option level" })`High`,
  "Extra High": msg({ context: "model option level" })`Extra High`,
  Max: msg({ context: "model option level" })`Max`,
  Standard: msg({ context: "model option level" })`Standard`,
  Fast: msg({ context: "model option level" })`Fast`,
  Ultrafast: msg({ context: "model option level" })`Ultrafast`,
};

export function providerOptionLabel(label: string, resolve: MessageResolver): string {
  const known = KNOWN_OPTION_LABELS[label];
  return known === undefined ? label : resolve(known);
}
