// 1차 개인정보 제거. 형식이 정해진 식별 정보를 찾아 대체 토큰으로 바꾼다.
// 사람 이름·회사 이름 같은 개체명은 형식이 없어 이 단계에서 다루지 않는다.
//
// 찾기는 길이가 같은 정규화 사본에서 하고(전각 숫자, 여러 종류의 줄표와 공백을 한 가지로 맞춘다),
// 바꾸기는 원문에서 한다. 그래서 "０１０－１２３４－５６７８"도 "010-1234-5678"과 같이 잡힌다.

import type { PiiRemovalInfo } from "../types.ts";

type PiiKey = keyof PiiRemovalInfo;

interface Found {
  start: number;
  end: number;
}

interface Rule {
  key: PiiKey;
  token: string;
  /** 정규화 사본에서 찾을 형식. g 플래그가 있어야 한다. */
  pattern: RegExp;
  /** 형식은 맞지만 개인정보가 아닌 것을 걸러 낸다. */
  accept?: (match: string) => boolean;
}

const PII_KEYS: PiiKey[] = [
  "rrn",
  "phone",
  "email",
  "card",
  "account",
  "otherId",
  "secret",
  "url",
  "ip",
  "address",
  "path",
];

/** 문자 하나를 같은 길이의 표준 문자로 바꾼다. */
function normalizeChar(code: number): number {
  // 전각 영숫자와 기호
  if (code >= 0xff01 && code <= 0xff5e) return code - 0xfee0;
  // 여러 종류의 줄표와 빼기 기호
  if ((code >= 0x2010 && code <= 0x2015) || code === 0x2212 || code === 0xfe58 || code === 0xfe63)
    return 0x2d;
  // 폭이 다른 공백과 보이지 않는 문자. 숫자 사이에 끼워 넣어 형식을 깨는 것을 막는다.
  if (
    code === 0x00a0 ||
    code === 0x3000 ||
    code === 0x202f ||
    code === 0xfeff ||
    (code >= 0x2000 && code <= 0x200d)
  )
    return 0x20;
  return code;
}

export function normalizeForMatching(text: string): string {
  let out = "";
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const mapped = normalizeChar(code);
    if (mapped !== code) {
      out += text.slice(from, i) + String.fromCharCode(mapped);
      from = i + 1;
    }
  }
  return from === 0 ? text : out + text.slice(from);
}

const digitCount = (s: string) => s.replace(/\D/g, "").length;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const isDate = (s: string) =>
  /^(?:19|20)\d{2}[-.\s](?:0?[1-9]|1[0-2])[-.\s](?:0?[1-9]|[12]\d|3[01])(?:\D|$)/.test(s);

// 행정구역 이름. 도로명·지번 주소의 앞부분을 알아보는 데 쓴다.
const PROVINCE =
  "(?:서울|부산|대구|인천|광주|대전|울산|세종)(?:특별자치시|특별시|광역시|시)?|(?:경기|강원|충북|충남|전북|전남|경북|경남|제주|충청북|충청남|전라북|전라남|경상북|경상남)(?:특별자치도|도)?";
const CITY =
  "(?:수원|성남|의정부|안양|부천|광명|평택|동두천|안산|고양|과천|구리|남양주|오산|시흥|군포|의왕|하남|용인|파주|이천|안성|김포|화성|광주|양주|포천|여주|춘천|원주|강릉|동해|태백|속초|삼척|청주|충주|제천|천안|공주|보령|아산|서산|논산|계룡|당진|전주|군산|익산|정읍|남원|김제|목포|여수|순천|나주|광양|포항|경주|김천|안동|구미|영주|영천|상주|문경|경산|창원|진주|통영|사천|김해|밀양|거제|양산|제주|서귀포)시";
const DISTRICT = "[가-힣]{2,4}[군구]|[중동서남북]구";
const STRICT_UNIT = `(?:${PROVINCE}|${CITY})`;
const ANY_UNIT = `(?:${PROVINCE}|${CITY}|${DISTRICT})`;
const LOT = "\\d{1,5}(?:-\\d{1,5})?";
const DETAIL = "(?:[,\\s]{1,2}(?:\\d{1,4}동\\s?)?\\d{1,5}호)?(?:\\s?\\d{1,3}층)?";

// "출입구 통로 2개" 같은 보통 문장을 주소로 잘못 보지 않게, 길 이름이 아닌 낱말을 걸러 낸다.
const NOT_ROAD = new Set([
  "가로",
  "세로",
  "새로",
  "경로",
  "통로",
  "도로",
  "진로",
  "선로",
  "회로",
  "미로",
  "수로",
  "항로",
  "대로",
  "별로",
  "바로",
  "서로",
  "따로",
  "주로",
  "실로",
  "그대로",
  "이대로",
  "제대로",
  "절대로",
  "마음대로",
  "스스로",
  "새길",
  "갈길",
]);

function isRoadAddress(match: string): boolean {
  const road = /([가-힣0-9]+(?:로|길))\s?\d[\d-]*(?:번길\s?[\d-]+)?[^가-힣]*$/.exec(
    match.replace(/[,\s]{1,2}(?:\d{1,4}동\s?)?\d{1,5}호.*$/, "").replace(/\s?\d{1,3}층$/, ""),
  );
  if (!road) return true;
  const name = road[1]!;
  return !NOT_ROAD.has(name) && !name.endsWith("으로");
}

const SECRET_WORD =
  "(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|client[_ -]?secret|비밀번호|비번|암호|패스워드|토큰|인증키|시크릿)";

// 앞에 있는 규칙이 이긴다. 더 구체적인 형식을 먼저 둔다.
const RULES: Rule[] = [
  // 개인 키 블록
  {
    key: "secret",
    token: "[비밀키]",
    pattern:
      /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
  },
  // 접두어로 알아볼 수 있는 서비스 키와 토큰
  {
    key: "secret",
    token: "[비밀키]",
    pattern:
      /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abposr]-[A-Za-z0-9-]{10,}|(?:npm|hf|pypi)_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
  },
  { key: "secret", token: "[비밀키]", pattern: /(?<=\bBearer\s{1,3})[A-Za-z0-9._~+/=-]{16,}/g },
  // "비밀번호: 값", "token = 값"처럼 이름을 붙여 적은 값
  {
    key: "secret",
    token: "[비밀값]",
    pattern: new RegExp(
      `(?<=${SECRET_WORD}\\s{0,3}[:=]\\s{0,3})(?:"[^"\\n]{1,200}"|'[^'\\n]{1,200}'|[^\\s,;'"]{4,200})`,
      "gi",
    ),
  },
  // 링크와 접속 문자열. 주소 안에 계정 이름, 내부 서버 이름, 토큰이 들어 있는 일이 많다.
  {
    key: "url",
    token: "[링크]",
    pattern: /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/[^\s<>"'`]{1,2000}/g,
  },
  { key: "url", token: "[링크]", pattern: /(?<![A-Za-z0-9@.])www\.[^\s<>"'`]{3,2000}/g },
  // 주민등록번호·외국인등록번호: 생년월일 6자리 + 뒤 7자리(첫 자리 1~8)
  {
    key: "rrn",
    token: "[주민등록번호]",
    pattern:
      /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s{0,2}-?\s{0,2}[1-8]\d{6}(?!\d)/g,
  },
  // 카드번호: 16자리. 구분 기호가 있으면 그대로, 붙여 썼으면 검증 숫자가 맞을 때만.
  {
    key: "card",
    token: "[카드번호]",
    pattern: /(?<!\d)\d{4}([-\s.])\d{4}\1\d{4}\1\d{4}(?!\d)/g,
  },
  {
    key: "card",
    token: "[카드번호]",
    pattern: /(?<!\d)(?:\d{16}|3[47]\d{2}[-\s.]?\d{6}[-\s.]?\d{5})(?!\d)/g,
    accept: (m) => luhn(m.replace(/\D/g, "")),
  },
  // 전화번호: 국가번호가 붙은 형식
  {
    key: "phone",
    token: "[전화번호]",
    pattern: /(?<![\d+])\+\d{1,3}[-\s.]{0,2}\(?\d{1,4}\)?(?:[-\s.]{0,2}\d{2,4}){2,3}(?!\d)/g,
    accept: (m) => digitCount(m) >= 9,
  },
  // 휴대전화
  {
    key: "phone",
    token: "[전화번호]",
    pattern: /(?<!\d)\(?01[016789]\)?[-\s.]{0,3}\d{3,4}[-\s.]{0,3}\d{4}(?!\d)/g,
  },
  // 유선전화와 인터넷전화 (지역번호 포함)
  {
    key: "phone",
    token: "[전화번호]",
    pattern: /(?<![\d.])\(?0(?:2|[3-6][1-5]|70|50\d?)\)?[-\s.]{0,2}\d{3,4}[-\s.]{0,2}\d{4}(?!\d)/g,
  },
  // 여권번호
  {
    key: "otherId",
    token: "[여권번호]",
    pattern: /(?<![A-Za-z0-9])[MSRODG](?:\d{8}|\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/g,
  },
  // 은행 이름이나 "계좌" 뒤에 오는 번호
  {
    key: "account",
    token: "[계좌번호]",
    pattern:
      /(?<=(?:은행|뱅크|농협|수협|신협|우체국|새마을금고|계좌번호|계좌)\s{0,2}[:(]?\s{0,2})\d[\d -]{7,22}\d(?!\d)/g,
    accept: (m) => digitCount(m) >= 9,
  },
  // 줄표로 이어진 숫자 묶음 3~5개. 계좌번호, 사업자등록번호, 운전면허번호가 이 형식이다.
  {
    key: "account",
    token: "[계좌번호]",
    pattern: /(?<![\d-])\d{2,6}(?:-\d{2,8}){2,4}(?![\d-])/g,
    accept: (m) => digitCount(m) >= 9 && !isDate(m),
  },
  // 이메일. 도메인 마디가 영문이면 영문에서 끊는다. "a@b.com입니다"의 "입니다"까지 가리지 않기 위해서다.
  {
    key: "email",
    token: "[이메일]",
    pattern:
      /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}|[\p{L}\p{N}-]{1,63})(?:\.(?:[A-Za-z0-9-]{1,63}|[\p{L}\p{N}-]{1,63})){1,8}/gu,
  },
  // IP 주소
  {
    key: "ip",
    token: "[IP주소]",
    pattern: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    accept: (m) => {
      const parts = m.split(".").map(Number);
      // 0.x와 127.x는 누구의 것도 아니다. 버전 번호(1.2.3.4)와 구분할 수 없는 작은 값도 뺀다.
      return (
        parts.every((p) => p <= 255) &&
        parts[0] !== 0 &&
        parts[0] !== 127 &&
        parts.some((p) => p > 31)
      );
    },
  },
  // 도로명 주소: 행정구역 + 길 이름 + 건물번호
  {
    key: "address",
    token: "[주소]",
    pattern: new RegExp(
      `(?<![가-힣])(?:${ANY_UNIT}\\s{1,2}){1,4}(?:[가-힣0-9]{1,8}[읍면동리가]\\s{1,2})?[가-힣0-9]{1,12}(?:로|길)\\s?${LOT}(?:번길\\s?${LOT})?${DETAIL}`,
      "g",
    ),
    accept: isRoadAddress,
  },
  // 지번 주소: 시·도 또는 시 이름 + 동·리 + 번지
  {
    key: "address",
    token: "[주소]",
    pattern: new RegExp(
      `(?<![가-힣])${STRICT_UNIT}\\s{1,2}(?:(?:${DISTRICT})\\s{1,2}){0,2}[가-힣0-9]{1,8}[읍면동리가]\\s?${LOT}(?:번지)?${DETAIL}`,
      "g",
    ),
  },
  // 행정구역 없이 적은 "○○로12번길 3"
  {
    key: "address",
    token: "[주소]",
    pattern: new RegExp(
      `(?<![가-힣])[가-힣]{1,10}(?:로|길)\\s?\\d{1,4}번길\\s?${LOT}${DETAIL}`,
      "g",
    ),
  },
  // 동·호수
  { key: "address", token: "[주소]", pattern: /(?<!\d)\d{1,4}동\s?\d{1,5}호/g },
  // 파일 경로 안의 컴퓨터 사용자 이름
  {
    key: "path",
    token: "[사용자]",
    pattern: /(?<=[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2})[^\\/\s:*?"<>|]{1,64}/gi,
    accept: (m) => !/^(?:public|default|all users|shared)$/i.test(m),
  },
  {
    key: "path",
    token: "[사용자]",
    pattern: /(?<=(?<![\w.])\/(?:home|Users)\/)[^/\s:*?"<>|]{1,64}/g,
    accept: (m) => !/^(?:Shared|Public)$/.test(m),
  },
  // 남은 긴 숫자열. 붙여 쓴 계좌번호와 구분할 수 없어 함께 가린다.
  { key: "account", token: "[번호]", pattern: /(?<![\d.])\d{10,}(?![\d.])/g },
];

export function emptyPiiInfo(): PiiRemovalInfo {
  return {
    rrn: 0,
    phone: 0,
    email: 0,
    card: 0,
    account: 0,
    otherId: 0,
    secret: 0,
    url: 0,
    ip: 0,
    address: 0,
    path: 0,
  };
}

export function addPiiInfo(a: PiiRemovalInfo, b: PiiRemovalInfo): PiiRemovalInfo {
  const out = emptyPiiInfo();
  for (const key of PII_KEYS) out[key] = (a[key] ?? 0) + (b[key] ?? 0);
  return out;
}

/** 링크 끝에 붙은 문장 부호는 링크가 아니다. */
function trimTrailingPunctuation(text: string, found: Found): Found {
  let end = found.end;
  while (end > found.start && /[.,;:!?)\]}]/.test(text[end - 1]!)) end--;
  return { start: found.start, end };
}

/** 텍스트에서 개인 식별 정보를 지우고, 유형별 치환 횟수를 함께 돌려준다. */
export function removePii(text: string): { text: string; info: PiiRemovalInfo } {
  const info = emptyPiiInfo();
  const normalized = normalizeForMatching(text);
  const taken: Array<Found & { rule: Rule }> = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(normalized))) {
      if (m[0].length === 0) {
        rule.pattern.lastIndex++;
        continue;
      }
      if (rule.accept && !rule.accept(m[0])) continue;
      let found: Found = { start: m.index, end: m.index + m[0].length };
      if (rule.key === "url") found = trimTrailingPunctuation(normalized, found);
      if (found.end <= found.start) continue;
      // 먼저 잡힌 구간과 겹치면 앞 규칙을 따른다.
      if (taken.some((t) => found.start < t.end && t.start < found.end)) continue;
      taken.push({ ...found, rule });
    }
  }
  if (taken.length === 0) return { text, info };
  taken.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const t of taken) {
    out += text.slice(cursor, t.start) + t.rule.token;
    cursor = t.end;
    info[t.rule.key] += 1;
  }
  return { text: out + text.slice(cursor), info };
}
