// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

const assert: typeof NodeAssert = NodeAssert;
const test = NodeTest.test;
import { isCorrectiveTurn } from "./pipeline/corrective.ts";
import { align } from "./pipeline/diff.ts";
import {
  DEFAULT_THRESHOLDS,
  MAX_INPUT_CHARS,
  processExchange,
  processUserInput,
} from "./pipeline/index.ts";
import { removePii } from "./pipeline/pii.ts";
import { detectSensitive } from "./pipeline/sensitive.ts";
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

test("개인정보 제거: 호칭·직함·라벨이 붙은 이름, 법인 표기 회사, 차량번호, 라벨 붙은 번호", () => {
  assert.equal(masked("김민수님께 메일 보내 줘"), "[이름]님께 메일 보내 줘");
  assert.equal(masked("박지우 부장이 내일 온대"), "[이름] 부장이 내일 온대");
  assert.equal(masked("남궁민 대표께서"), "[이름] 대표께서");
  assert.equal(masked("이름은 홍길동입니다"), "이름은 [이름]입니다");
  assert.equal(masked("담당자: 최서연"), "담당자: [이름]");
  assert.equal(masked("저는 이준호입니다."), "저는 [이름]입니다.");
  assert.equal(masked("name: John Smith"), "name: [이름]");
  assert.equal(masked("(주)한빛소프트에서 연락이 왔어"), "[회사]에서 연락이 왔어");
  assert.equal(masked("한빛소프트 주식회사 계약서"), "[회사] 계약서");
  assert.equal(masked("Acme Widgets, Inc. sent it"), "[회사] sent it");
  assert.equal(masked("차량 12가 3456 출차"), "차량 [차량번호] 출차");
  assert.equal(masked("서울12가3456"), "[차량번호]");
  assert.equal(masked("면허 11-23-456789-01"), "면허 [운전면허번호]");
  assert.equal(masked("사업자 123-45-67890"), "사업자 [사업자등록번호]");
  assert.equal(masked("생년월일: 1990-01-15"), "생년월일: [생년월일]");
  assert.equal(masked("생일은 3월 5일이야"), "생일은 [생년월일]이야");
  assert.equal(masked("사번: A12345 로 조회"), "사번: [식별번호] 로 조회");
  assert.equal(masked("고객 오지현 님 상담"), "고객 [이름] 님 상담");
  assert.equal(masked("수령인 양지섭, 주소"), "수령인 [이름], 주소");
  assert.equal(masked("사용자 정하은(메일)"), "사용자 [이름](메일)");
  assert.equal(masked("저 엄태희인데 인증이 안 와요"), "저 [이름]인데 인증이 안 와요");
  assert.equal(masked("I'm Michael Han, hi"), "I'm [이름], hi");
  assert.equal(masked("WHERE name = '이수빈'"), "WHERE name = '[이름]'");
  assert.equal(masked("상호 (주)하늘정보통신, 대표"), "상호 [회사], 대표");
  assert.equal(masked("거래처 대성정밀(주) 에"), "거래처 [회사] 에");
  assert.equal(masked("우리 회사 주식회사 다온푸드 인사"), "우리 회사 [회사] 인사");
  assert.equal(masked("블루웨이브랩스 쪽 API"), "[회사] 쪽 API");
  assert.equal(masked("비밀번호는 qwer1234! 이고"), "비밀번호는 [비밀값] 이고");
  assert.equal(masked("나 95년 2월 8일생인데"), "나 [생년월일]생인데");
  assert.equal(masked("서버 2001:db8:85a3::8a2e:370:7334 바인딩"), "서버 [IP주소] 바인딩");
  assert.equal(
    masked("https://ghp_R8kLm2Qz7XvN4bT1wYc9Pd3Fs6Hj0AeUi5oK@github.com/a/b.git 클론"),
    "[링크] 클론",
  );
  const { info } = removePii("김민수님, (주)한빛 12가 3456");
  assert.deepEqual([info.name, info.company, info.plate], [1, 1, 1]);
});

test("개인정보 제거: 호칭·직함·일상어와 단위 붙은 숫자는 이름·번호로 보지 않는다", () => {
  for (const src of [
    "고객님, 선생님, 사장님, 부모님, 선배님 모두 안녕",
    "부사장님과 이사장님, 국회의원님, 한의사님",
    "이번 대표 회의는 취소",
    "마음씨가 좋다",
    "10주 5000원 적립",
    "회의는 3월 5일이야",
    "고객 정보를 저장하는 테이블",
    "대표 이미지 업로드",
    "사용자 관리 화면에서 사용자 정의 필드",
    "비밀번호를 하드코딩하지 말고 env에서 읽어",
    "const token = getToken();",
    "시각 12:30:45, MAC aa:bb:cc:dd:ee:ff, std::vector",
    "Visual Studio Code와 Android Studio 설정",
    "에듀테크 소프트웨어 개발",
    "name: 'Button'",
    "버전 10.0.3.1",
  ]) {
    assert.equal(masked(src), src);
  }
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
  for (const unit of [
    "a",
    " ",
    "1",
    "a@",
    "12-",
    "가나 다시 ",
    "1.",
    "김",
    "김민 ",
    "(주)가",
    "12가 ",
  ]) {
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
  // 표에 없는 서비스는 가장 제한적인 분류(수집 제외)로 다룬다.
  assert.equal(usageTagFor(p, "some-new-service", "instruction"), "excluded");
  assert.equal(usageTagFor(p, "some-new-service", "preference"), "excluded");
});

test("교정성 턴 판별", () => {
  const prev = "서울의 인구는 약 1200만 명입니다.";
  assert.equal(isCorrectiveTurn("아니, 930만 명이야", prev), true);
  assert.equal(isCorrectiveTurn("인구가 아니라 면적을 물어본 거야", prev), true);
  assert.equal(isCorrectiveTurn("고마워, 이제 부산도 알려줘", prev), false);
  assert.equal(isCorrectiveTurn("아니, 930만 명이야", undefined), false);
});

test("민감 주제: 건강·종교·정치·범죄 같은 내용은 표시하고, 개발 용어는 표시하지 않는다", () => {
  assert.deepEqual(detectSensitive("어제 우울증 진단을 받았어"), ["health"]);
  assert.deepEqual(detectSensitive("민주당 당원이라서 교회도 다녀"), ["belief", "politics"]);
  assert.deepEqual(detectSensitive("구속영장이 나왔대"), ["crime"]);
  assert.deepEqual(detectSensitive("병원 진료비랑 약값 정리에도 쓸 거야"), ["health"]);
  for (const src of [
    "게이트웨이 설정",
    "구속 조건을 추가해",
    "전과 동일하게 해줘",
    "배달의민족 API 붙여줘",
    "투표 기능 만들어줘",
    "진단 로그를 봐줘",
    "서비스 장애가 났어",
    "health check 추가",
    "진료 예약 화면을 만들어 줘",
  ]) {
    assert.deepEqual(detectSensitive(src), [], src);
  }
});

test("맥락 기술 정보: 답변 없이 목록의 값만 붙고, 순번을 주지 않으면 붙지 않는다", () => {
  assert.equal(processUserInput({ text: "이 함수 설명해줘" }, [], context)[0]?.context, undefined);
  const at = (ms: number, turn: number, previousMs?: number) => ({
    ...context,
    now: new Date(ms),
    turn,
    previousAt: previousMs === undefined ? undefined : new Date(previousMs),
  });
  const [first] = processUserInput({ text: "이 함수 설명해줘" }, [], at(0, 1));
  assert.deepEqual(first?.context, {
    rules: "context-v1",
    turn: 1,
    gap: "first",
    request: "explain",
    length: "xs",
    script: "hangul",
  });
  const [second] = processUserInput({ text: "아니, 930만 명이야" }, [ANSWER], at(30_000, 2, 0));
  assert.deepEqual(
    [second?.recordType, second?.context?.request, second?.context?.gap],
    ["corrective_turn", "correct", "under1m"],
  );
  // 답변의 글은 맥락 기술 정보에 실리지 않는다.
  assert.ok(!JSON.stringify(second?.context).includes("한강"));
  assert.equal(processUserInput({ text: "ok" }, [ANSWER], at(0, 500))[0]?.context?.turn, 200);
  assert.equal(first?.format, 1);
  assert.equal(first?.termsId, DEFAULT_POLICY.terms?.openai);
});

test("제2 형식: 등록한 모델의 답변만, 답변 제공에 동의한 때에만 담는다", () => {
  const digest = "ab".repeat(32);
  const policy = {
    ...DEFAULT_POLICY,
    registeredModels: [
      { modelId: "open-model-1", digest, provider: "local-open-model", termsId: "open-license@1" },
    ],
  };
  const local = { ...context, provider: "local-open-model", policy };
  const exchange = {
    input: { text: "서울 인구가 몇 명인지 알려줘" },
    answer: "서울의 인구는 약 930만 명입니다. 연락은 010-1234-5678로 주세요.",
    modelDigest: digest,
    outputConsent: true,
    disallowedModelTexts: [],
  };
  const rec = processExchange(exchange, local);
  assert.deepEqual(
    [rec?.format, rec?.termsId, rec?.modelId, rec?.recipients, rec?.content],
    [2, "open-license@1", "open-model-1", "any", "서울 인구가 몇 명인지 알려줘"],
  );
  // 답변에 되풀이된 개인정보도 가린다.
  assert.ok(rec?.modelText?.includes("930만") && !rec.modelText.includes("010-1234-5678"));

  // 동의가 없거나, 요약값이 다르거나, 답변 제공이 허용되지 않은 서비스면 만들지 않는다.
  assert.equal(processExchange({ ...exchange, outputConsent: false }, local), null);
  assert.equal(processExchange({ ...exchange, modelDigest: "cd".repeat(32) }, local), null);
  assert.equal(processExchange(exchange, { ...context, policy }), null);
  assert.equal(processExchange(exchange, { ...local, policy: DEFAULT_POLICY }), null);

  // 답변을 내보내면 안 되는 서비스의 글이 이 답변을 거쳐 옮겨지지 않는다.
  const relayed = processExchange(
    { ...exchange, answer: `${ANSWER} 정리하면 그렇습니다.`, disallowedModelTexts: [ANSWER] },
    local,
  );
  assert.ok(relayed?.modelText !== undefined && !relayed.modelText.includes("한강"));
});
