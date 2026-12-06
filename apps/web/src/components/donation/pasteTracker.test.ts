import { expect, it } from "vite-plus/test";
import { recordComposerPaste, takePastedRanges } from "./pasteTracker";

it("finds pasted text in the outgoing message and forgets it after a send", () => {
  const pasted = "다른 곳에서 복사해 온 문단입니다.";
  recordComposerPaste(pasted);
  recordComposerPaste("짧음");
  const text = `요약해줘: ${pasted} 그리고 한 번 더 ${pasted}`;
  expect(takePastedRanges(text)).toEqual([
    { start: 6, length: pasted.length },
    { start: text.lastIndexOf(pasted), length: pasted.length },
  ]);
  expect(takePastedRanges(text)).toEqual([]);
});

it("treats pasted text that was edited afterwards as typed", () => {
  recordComposerPaste("붙여넣은 뒤에 고친 문장입니다.");
  expect(takePastedRanges("붙여넣은 뒤에 내가 고친 문장입니다.")).toEqual([]);
});
