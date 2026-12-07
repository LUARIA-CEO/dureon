import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "./useLocalStorage";

const HiddenNavigationEntries = Schema.Array(Schema.Literals(OPTIONAL_NAVIGATION_ENTRIES));
// Dureon starts with only Settings; pull requests, issues and usage can be turned on in Settings.
const DEFAULT_HIDDEN_ENTRIES: typeof HiddenNavigationEntries.Type = [
  ...OPTIONAL_NAVIGATION_ENTRIES,
];

export function useHiddenNavigationEntries() {
  return useLocalStorage(
    "t3code.hiddenNavigationEntries",
    DEFAULT_HIDDEN_ENTRIES,
    HiddenNavigationEntries,
  );
}
