// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

const assert: typeof NodeAssert = NodeAssert;
const test = NodeTest.test;
import { isCorrectiveTurn } from "./pipeline/corrective.ts";
import { align } from "./pipeline/diff.ts";
import { DEFAULT_THRESHOLDS, MAX_INPUT_CHARS, processUserInput } from "./pipeline/index.ts";
import { removePii } from "./pipeline/pii.ts";
import { buildModelIndex, containment, filterBySimilarity } from "./pipeline/similarity.ts";
import { DEFAULT_POLICY, usageTagFor } from "./policy.ts";

test("수정 연산: 수정 전 문자열 없이 치환과 삽입이 나온다", () => {
  const before = "서울의 인구는 약 1200만 명";
  const after = "서울의 인구는 약 930만 명(2025년 기준)";
  const al = align(before, after);
  assert.ok(al);
  assert.deepEqual(al.ops, [
    {
      op: "replace",
      position: 10,
      targetLength: 4,
      newText: "930",
      category: "numeric_correction",
    },
    { op: "insert", position: 17, targetLength: 0, newText: "(2025년 기준)", category: "addition" },
  ]);
  // 치환되어 없어진 모델 문자열은 어디에도 없다.
  assert.ok(!JSON.stringify(al.ops).includes("1200"));
  assert.equal(al.innerOps, 1);
});

test("수정 연산: 똑같이 다시 넣으면 연산이 없다", () => {
  const al = align("한강은 서울을 가로지른다.", "한강은 서울을 가로지른다.");
  assert.ok(al);
  assert.equal(al.ratio, 1);
  assert.equal(al.ops.length, 0);
});

test("수정 연산: 삭제는 위치와 길이만 남는다", () => {
  const al = align("오늘은 매우 아주 덥다", "오늘은 덥다");
  assert.ok(al);
  assert.deepEqual(al.ops, [{ op: "delete", position: 4, targetLength: 5, category: "deletion" }]);
});

test("개인정보 제거: 전화번호, 이메일, 주민등록번호, 카드, 계좌", () => {
  const src =
    "연락처는 010-1234-5678이고 메일은 hong.gd@example.com, 주민번호 900101-1234567, " +
    "카드 1234-5678-9012-3456, 계좌 110-123-456789, 사무실 02-345-6789.";
  const { text, info } = removePii(src);
  assert.ok(!/\d{3,}/.test(text), text);
  assert.ok(!text.includes("example.com"));
  assert.deepEqual(
    { rrn: info.rrn, phone: info.phone, email: info.email, card: info.card, account: info.account },
    { rrn: 1, phone: 2, email: 1, card: 1, account: 1 },
  );
});

const masked = (src: string) => removePii(src).text;

test("개인정보 제거: 전각 숫자, 다른 줄표, 띄어쓰기, 붙여 쓴 번호도 가린다", () => {
  for (const src of [
    "０１０－１２３４－５６７８",
    "010–1234–5678",
    "010 1234 5678",
    "01012345678",
    "010\u200b1234\u200b5678",
    "(02) 1234-5678",
    "02)123-4567",
    "0212345678",
    "+82 10-1234-5678",
  ]) {
    assert.equal(masked(src), "[전화번호]", src);
  }
  assert.equal(masked("900101 - 1234567"), "[주민등록번호]");
  assert.equal(masked("９００１０１－１２３４５６７"), "[주민등록번호]");
  assert.equal(masked("4111111111111111"), "[카드번호]");
  assert.equal(masked("1234 5678 9012 3456"), "[카드번호]");
  assert.equal(masked("국민은행 123456 78 901234"), "국민은행 [계좌번호]");
  assert.ok(!/\d{4,}/.test(masked("신한 110123456789")));
  assert.equal(masked("홍길동@한글.한국"), "[이메일]");
  assert.equal(masked("메일은 hong@example.com입니다."), "메일은 [이메일]입니다.");
});

test("개인정보 제거: 주소, 링크, 비밀값, 경로의 사용자 이름, IP", () => {
  assert.equal(masked("주소는 서울특별시 강남구 테헤란로 152, 301호야"), "주소는 [주소]야");
  assert.equal(masked("성남시 판교로228번길 15"), "[주소]");
  assert.equal(masked("부산 해운대구 우동 1408-1"), "[주소]");
  assert.equal(masked("101동 1203호"), "[주소]");
  assert.equal(masked("https://example.com/u/hong?token=abc 를 봐."), "[링크] 를 봐.");
  assert.equal(masked("postgres://admin:pw@db.internal:5432/app"), "[링크]");
  assert.equal(masked("키는 sk-ant-api03-abcdefghijklmnopqrstuvwxyz"), "키는 [비밀키]");
  assert.equal(masked("ghp_abcdefghijklmnopqrstuvwxyz123456"), "[비밀키]");
  assert.equal(masked("비밀번호: hunter2!!"), "비밀번호: [비밀값]");
  assert.equal(masked('token = "abc def"'), "token = [비밀값]");
  assert.equal(
    masked("C:\\Users\\honggildong\\Desktop\\a.txt"),
    "C:\\Users\\[사용자]\\Desktop\\a.txt",
  );
  assert.equal(masked("/home/gildong/project"), "/home/[사용자]/project");
  assert.equal(masked("서버는 192.168.0.12"), "서버는 [IP주소]");
});

test("개인정보 제거: 날짜, 버전, 보통 문장은 건드리지 않는다", () => {
  for (const src of [
    "2025-12-05에 배포했어",
    "버전 1.2.3.4와 10.0.22621.1",
    "발생시 세로 3줄로, 반드시 가로 2칸. 출입구 통로 2개.",
    "비밀번호 재설정 화면을 고쳐줘",
    "이슈 12345를 봐줘",
    "C:/Users/Public/a.txt",
  ]) {
    assert.equal(masked(src), src);
  }
});

test("개인정보 제거: 한 가지 글자만 길게 이어진 입력도 처리한다", () => {
  // 형식 검사가 글자 수의 제곱으로 느려지면 이 테스트가 눈에 띄게 오래 걸린다.
  for (const unit of ["a", " ", "1", "a@", "12-", "가나 다시 ", "1."]) {
    const src = unit.repeat(Math.floor(MAX_INPUT_CHARS / unit.length));
    assert.equal(typeof removePii(src).text, "string");
  }
});

const context = {
  provider: "openai",
  policy: DEFAULT_POLICY,
  consentVersion: "consent-test",
  sessionId: "session",
  thresholds: DEFAULT_THRESHOLDS,
  now: new Date(0),
};
const ANSWER = "서울의 인구는 약 1200만 명입니다. 대한민국의 수도이며 한강이 도시를 가로지릅니다.";

test("수집 범위: 붙여넣은 글만 있으면 아무것도 만들지 않는다", () => {
  const text = "다른 곳에서 복사해 온 긴 문단입니다.";
  const spans = [{ start: 0, length: text.length, source: "pasted" as const }];
  assert.deepEqual(processUserInput({ text, spans }, [], context), []);
  // 답변을 통째로 붙여넣고 고친 척해도, 고친 글자가 붙여넣은 것이면 남지 않는다.
  const edited = ANSWER.replace("1200", "930");
  assert.deepEqual(
    processUserInput(
      { text: edited, spans: [{ start: 0, length: edited.length, source: "pasted" }] },
      [ANSWER],
      context,
    ),
    [],
  );
});

test("수집 범위: 붙여넣은 답변에서 직접 고친 글자만 수정 연산으로 남는다", () => {
  const edited = ANSWER.replace("1200", "930");
  const at = edited.indexOf("930");
  const records = processUserInput(
    {
      text: edited,
      spans: [
        { start: 0, length: at, source: "pasted" },
        { start: at, length: 3, source: "typed" },
        { start: at + 3, length: edited.length - at - 3, source: "pasted" },
      ],
    },
    [ANSWER],
    context,
  );
  assert.deepEqual(
    records.map((r) => [r.recordType, r.editOp?.newText]),
    [["edit_op", "930"]],
  );
  assert.ok(!JSON.stringify(records).includes("한강"));
});

test("수집 범위: 짧은 답은 수정본으로 보지 않고, 너무 긴 입력은 처리하지 않는다", () => {
  const records = processUserInput(
    { text: "네, 고마워." },
    ["네, 알겠습니다. 다음 단계로 갑니다."],
    context,
  );
  assert.deepEqual(
    records.map((r) => r.recordType),
    ["instruction"],
  );
  assert.deepEqual(processUserInput({ text: "가".repeat(MAX_INPUT_CHARS + 1) }, [], context), []);
});

test("개인정보 제거: 일반 숫자는 건드리지 않는다", () => {
  const { text } = removePii("서울 인구는 930만 명이고 2025년 기준이다.");
  assert.equal(text, "서울 인구는 930만 명이고 2025년 기준이다.");
});

test("유사도 검사: 모델 출력과 겹치는 문장만 빠진다", () => {
  const index = buildModelIndex(["대한민국의 수도는 서울이며 한강이 도시를 가로지릅니다."]);
  assert.ok(containment("대한민국의 수도는 서울이며 한강이 도시를 가로지릅니다.", index) >= 0.99);
  const r = filterBySimilarity(
    "부산의 인구도 알려줘. 대한민국의 수도는 서울이며 한강이 도시를 가로지릅니다.",
    index,
    0.6,
  );
  assert.equal(r.text, "부산의 인구도 알려줘.");
  assert.equal(r.unitsChecked, 2);
  assert.equal(r.unitsDropped, 1);
});

test("정책 표: 사업자와 유형에 따라 허용 용도가 정해진다", () => {
  const p = DEFAULT_POLICY;
  assert.equal(usageTagFor(p, "openai", "instruction"), "train");
  assert.equal(usageTagFor(p, "anthropic", "edit_op"), "eval_only");
  assert.equal(usageTagFor(p, "google", "corrective_turn"), "eval_only");
  assert.equal(usageTagFor(p, "xai", "instruction"), "excluded");
  assert.equal(usageTagFor(p, "microsoft", "instruction"), "excluded");
  assert.equal(usageTagFor(p, "local-open-model", "edit_op"), "train");
  // 표에 없는 서비스는 제한 사업자와 같게 다룬다.
  assert.equal(usageTagFor(p, "some-new-service", "instruction"), "train");
  assert.equal(usageTagFor(p, "some-new-service", "preference"), "eval_only");
});

test("교정성 턴 판별", () => {
  const prev = "서울의 인구는 약 1200만 명입니다.";
  assert.equal(isCorrectiveTurn("아니, 930만 명이야", prev), true);
  assert.equal(isCorrectiveTurn("인구가 아니라 면적을 물어본 거야", prev), true);
  assert.equal(isCorrectiveTurn("고마워, 이제 부산도 알려줘", prev), false);
  assert.equal(isCorrectiveTurn("아니, 930만 명이야", undefined), false);
});
