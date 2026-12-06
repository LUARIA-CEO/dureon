import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

const assert: typeof NodeAssert = NodeAssert;
const test = NodeTest.test;
import { isCorrectiveTurn } from "./pipeline/corrective.ts";
import { align } from "./pipeline/diff.ts";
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
  assert.deepEqual(info, { rrn: 1, phone: 2, email: 1, card: 1, account: 1 });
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
