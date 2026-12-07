// 민감할 수 있는 내용 표시. 개인정보 보호법 제23조의 민감정보(건강, 성생활, 사상·신념,
// 정치적 견해, 범죄 경력, 유전·생체 정보, 인종·민족)를 가리키는 낱말을 찾는다.
// 표시는 이 기기의 대기 목록에서만 쓴다. 서버로 가는 레코드에는 주제 표시를 만들지 않는다.
// 표시된 항목은 기부자가 직접 허락하기 전까지 보내지 않는다. 낱말로 찾으므로 놓치는 것도 있다.

import type { OutboundRecord, SensitiveTopic } from "../types.ts";

export const SENSITIVE_TOPICS: SensitiveTopic[] = [
  "health",
  "sexuality",
  "belief",
  "politics",
  "crime",
  "biometric",
  "ethnicity",
];

const TOPIC_PATTERNS: Record<SensitiveTopic, RegExp> = {
  health:
    /(?:진단(?:서|명|받|을\s?받)|처방(?:전|받|약)|복용|투약|우울증|공황\s?장애|불안\s?장애|조현병|양극성|치매|항암|암\s?(?:진단|수술|투병|환자)|당뇨|고혈압|임신|출산|낙태|정신(?:과|건강의학과)|입원|수술(?:을|받|했|후)|장애\s?(?:등급|인\s?등록|판정)|난임|불임|성병|HIV|에이즈|자살|자해|(?:알코올|약물|도박)\s?중독|진료\s?기록|진료(?:비|를\s?받|받)|치료(?:비|를\s?받|받)|병원비|약값|약제비|통원|외래\s?진료|건강\s?검진)/i,
  sexuality:
    /(?:성적\s?지향|동성애|게이(?![트밍지머])|레즈비언|양성애|트랜스젠더|성전환|성관계|성생활|커밍아웃|LGBT|퀴어)/i,
  belief:
    /(?:종교|신앙|신자(?!유)|기독교|천주교|불교|이슬람|무슬림|개종|세례|교회|성당|사찰|예배|미사(?![일리])|신천지|무신론)/,
  politics:
    /(?:정당\s?가입|당원|지지\s?(?:하는\s?)?정당|투표(?:했어|했다|했습니다|하러)|국민의힘|더불어민주당|민주당|정의당|진보당|조국혁신당|개혁신당|노동조합|노조\s?(?:가입|원|활동)|파업\s?참여|탄핵\s?(?:찬성|반대))/,
  crime:
    /(?:전과\s?(?:자|기록|[0-9]|가\s?있|가\s?없)|범죄\s?경력|체포|구속(?:됐|되었|영장|수감)|기소|수사(?:를|받|대상)|재판(?:을|중|받)|벌금형|징역|집행\s?유예|고소(?:당|했|장)|피의자|피고인|음주\s?운전|마약)/,
  biometric:
    /(?:유전자\s?검사|DNA\s?검사|유전\s?정보|지문\s?(?:정보|데이터)|홍채|안면\s?인식\s?(?:정보|데이터)|정맥\s?인식)/i,
  ethnicity: /(?:인종|(?<!배달의)민족|조선족|탈북|귀화|혼혈|다문화\s?가정)/,
};

/** 글에서 민감할 수 있는 주제를 찾는다. 없으면 빈 배열. */
export function detectSensitive(text: string): SensitiveTopic[] {
  return SENSITIVE_TOPICS.filter((topic) => TOPIC_PATTERNS[topic].test(text));
}

/** 레코드에 담긴 사람이 쓴 글에서 민감할 수 있는 주제를 찾는다. */
export function sensitiveTopicsOf(record: OutboundRecord): SensitiveTopic[] {
  return detectSensitive(
    [record.content, record.editOp?.newText, record.preference?.reason]
      .filter((text) => text !== undefined)
      .join("\n"),
  );
}
