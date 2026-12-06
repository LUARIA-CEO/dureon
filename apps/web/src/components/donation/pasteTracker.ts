// Remembers what was pasted into the composer since the last send, so a donating thread can
// leave pasted text out. Pasted text that was edited afterwards no longer matches and counts as typed.

const MIN_PASTE_LENGTH = 8;
const MAX_TRACKED_PASTES = 50;
const pastes: Array<string> = [];

export function recordComposerPaste(text: string): void {
  const trimmed = text.trim();
  if (trimmed.length < MIN_PASTE_LENGTH) return;
  pastes.push(trimmed);
  if (pastes.length > MAX_TRACKED_PASTES) pastes.shift();
}

/** Ranges of `messageText` that match what was pasted. Clears the record. */
export function takePastedRanges(
  messageText: string,
): ReadonlyArray<{ readonly start: number; readonly length: number }> {
  const found: Array<{ start: number; length: number }> = [];
  for (const paste of pastes.splice(0)) {
    for (let at = messageText.indexOf(paste); at !== -1; at = messageText.indexOf(paste, at + 1)) {
      found.push({ start: at, length: paste.length });
    }
  }
  found.sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; length: number }> = [];
  for (const range of found) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.start + last.length) {
      last.length = Math.max(last.length, range.start + range.length - last.start);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}
