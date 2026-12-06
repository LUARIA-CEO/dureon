import { beforeEach, expect, it } from "vite-plus/test";
import {
  findPastedRanges,
  outgoingPastedRanges,
  recordComposerPaste,
  resetPasteRecord,
} from "./pasteTracker";

beforeEach(resetPasteRecord);

const typedOf = (text: string, ranges: ReadonlyArray<{ start: number; length: number }>) => {
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.start);
    cursor = range.start + range.length;
  }
  return out + text.slice(cursor);
};

it("finds pasted text in the message and still finds it after a send", () => {
  const pasted = "다른 곳에서 복사해 온 문단입니다.";
  recordComposerPaste(pasted);
  const text = `요약해줘: ${pasted} 그리고 한 번 더 ${pasted}`;
  const ranges = findPastedRanges(text);
  expect(ranges).toEqual([
    { start: 6, length: pasted.length },
    { start: text.lastIndexOf(pasted), length: pasted.length },
  ]);
  expect(findPastedRanges(text)).toEqual(ranges);
});

it("keeps a paste that was edited afterwards out, apart from the edit itself", () => {
  recordComposerPaste("붙여넣은 뒤에 고친 문장이고 뒤에도 긴 내용이 이어집니다.");
  const text = "붙여넣은 뒤에 내가직접 고친 문장이고 뒤에도 긴 내용이 이어집니다.";
  expect(typedOf(text, findPastedRanges(text)).trim()).toBe("내가직접");
});

it("matches a paste whose line breaks and spacing changed in the editor", () => {
  recordComposerPaste("첫째 줄입니다\n둘째 줄입니다");
  const text = "첫째 줄입니다 둘째  줄입니다";
  expect(findPastedRanges(text)).toEqual([{ start: 0, length: text.length }]);
});

it("counts text the app put around the composer text as not typed", () => {
  expect(outgoingPastedRanges("직접 쓴 질문", "Ultrathink:\n직접 쓴 질문")).toEqual([
    { start: 0, length: 12 },
  ]);
  expect(outgoingPastedRanges("", "앱이 넣은 문구")).toEqual([{ start: 0, length: 8 }]);
  expect(outgoingPastedRanges("직접 쓴 질문", "직접 쓴 질문")).toEqual([]);
});
