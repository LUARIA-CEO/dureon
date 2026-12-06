// Remembers what was pasted into the composer, so a donating thread can leave pasted text out.
// It keeps hashes of 6-character pieces rather than the text: a paste that was edited afterwards
// still matches everywhere except right at the edit, and a draft restored later still matches.

const GRAM = 6;
const MAX_GRAMS = 60_000;
const STORAGE_KEY = "donation.pastedGrams.v1";

export interface PastedRange {
  readonly start: number;
  readonly length: number;
}

let grams: Array<number> | null = null;
let known = new Set<number>();

function hash(text: string, from: number): number {
  let h = 0x811c9dc5;
  for (let i = from; i < from + GRAM; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

function load(): Array<number> {
  if (grams !== null) return grams;
  grams = [];
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      grams = stored.filter((value): value is number => typeof value === "number");
    }
  } catch {
    // Unreadable storage only means earlier pastes are forgotten.
  }
  known = new Set(grams);
  return grams;
}

export function recordComposerPaste(text: string): void {
  const compact = text.replace(/\s+/g, "");
  if (compact.length < GRAM) return;
  let list = load();
  for (let i = 0; i + GRAM <= compact.length; i++) {
    const value = hash(compact, i);
    if (known.has(value)) continue;
    known.add(value);
    list.push(value);
  }
  if (list.length > MAX_GRAMS) {
    list = list.slice(-MAX_GRAMS);
    grams = list;
    known = new Set(list);
  }
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // A full or blocked storage keeps the record for this session only.
  }
}

/** Ranges of `messageText` that were pasted. Whitespace does not count for or against a match. */
export function findPastedRanges(messageText: string): ReadonlyArray<PastedRange> {
  load();
  if (known.size === 0) return [];
  const positions: Array<number> = [];
  let compact = "";
  for (let i = 0; i < messageText.length; i++) {
    const char = messageText[i]!;
    if (/\s/.test(char)) continue;
    positions.push(i);
    compact += char;
  }
  const pasted = new Uint8Array(compact.length);
  for (let i = 0; i + GRAM <= compact.length; i++) {
    if (known.has(hash(compact, i))) pasted.fill(1, i, i + GRAM);
  }
  const ranges: Array<{ start: number; length: number }> = [];
  for (let i = 0; i < compact.length; i++) {
    if (pasted[i] !== 1) continue;
    let end = i;
    while (end + 1 < compact.length && pasted[end + 1] === 1) end++;
    ranges.push({ start: positions[i]!, length: positions[end]! + 1 - positions[i]! });
    i = end;
  }
  return ranges;
}

/**
 * Pasted ranges of the text that is sent. `composerText` is what the person left in the composer;
 * anything the app put around it in `outgoingText` was not typed, so it counts as pasted too.
 */
export function outgoingPastedRanges(
  composerText: string,
  outgoingText: string,
): ReadonlyArray<PastedRange> {
  const at = composerText === "" ? -1 : outgoingText.indexOf(composerText);
  if (at === -1) return [{ start: 0, length: outgoingText.length }];
  const end = at + composerText.length;
  return [
    ...(at > 0 ? [{ start: 0, length: at }] : []),
    ...findPastedRanges(composerText).map((range) => ({ ...range, start: range.start + at })),
    ...(end < outgoingText.length ? [{ start: end, length: outgoingText.length - end }] : []),
  ];
}

/** For tests: forget every recorded paste. */
export function resetPasteRecord(): void {
  grams = [];
  known = new Set();
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}
