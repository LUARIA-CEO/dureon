// 이름·회사는 형식이 없어 호칭·직함·라벨·법인 표기가 붙은 것만 알아본다. 문장 속에 그냥 나온
// 이름은 남으므로 기부자가 대기 목록에서 한 번 더 확인한다. 찾기는 길이가 같은 정규화 사본
// (전각 숫자, 줄표·공백 종류를 맞춤)에서 하고 바꾸기는 원문에서 한다.

import type { PiiRemovalInfo } from "../types.ts";

export type PiiKey = keyof PiiRemovalInfo;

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
  /** 찾은 글 가운데 앞에서부터 가릴 길이. 뒤에 붙은 조사를 남기는 데 쓴다. */
  keep?: (match: string) => number;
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
  "name",
  "company",
  "plate",
  "birthDate",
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
// 건물 이름("한빛아파트")과 동·호수, 층
const DETAIL =
  "(?:[,\\s]{1,2}[가-힣A-Za-z0-9]{1,15}(?:아파트|빌라|오피스텔|맨션|타워|빌딩|하이츠|캐슬|자이|래미안|푸르지오|힐스테이트))?(?:[,\\s]{1,2}(?:\\d{1,4}동\\s?)?\\d{1,5}호)?(?:\\s?\\d{1,3}층)?";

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

// 성씨. 두 글자 성을 먼저 둔다.
const SURNAME =
  "(?:남궁|황보|제갈|선우|독고|사공|서문|동방|[김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반라왕금옥육인맹제모탁국어은편용예경봉])";
const TWO_CHAR_SURNAME = "(?:남궁|황보|제갈|선우|독고|사공|서문|동방)";
// 이름 뒤에 붙는 직함
const JOB_TITLE =
  "(?:선생|교수|박사|대표|사장|회장|부장|차장|과장|대리|사원|주임|팀장|실장|본부장|이사|상무|전무|원장|의원|위원|변호사|회계사|세무사|노무사|기자|작가|감독|선수|의사|간호사|매니저|고객|주무관|사무관|조교|강사|연구원|책임|수석|선임|소장|여사)";
// 이름 앞에 오는 라벨. "담당자: 박지우", "수령인 양지섭", "받는 분 유채원"
const NAME_LABEL =
  "(?:이름|성함|성명|담당자|작성자|작성인|신청자|신청인|보호자|수신인|수신자|수령인|발신인|발신자|받는 ?(?:사람|분)|보내는 ?(?:사람|분)|고객명|고객|환자명|환자|예약자|대표자|대표|명의자|예금주|피보험자|보험수익자|계약자|가입자|구매자|주문자|판매자|소유자|임차인|임대인|사용자|리포터)";
// 성씨 글자로 시작하는 호칭·직함·일상어. 이름이 아니다.
const NOT_NAME = new Set(
  (
    "고객 고객사 선생 선배 선임 선수 부모 부처 부인 부사장 부회장 부원장 부총장 부대표 부교수 사장 사모 사원 사위 사무장 사무관 사부 " +
    "이사 이사장 이모 이번 이전 이후 이상 이하 이름 이제 이미 이런 이것 이건 이장 장모 장인 장관 장군 고모 조부모 조카 조상 조교 조교수 조리사 조합장 " +
    "어머 여사 강사 기사 기자 기관장 원장 원감 원사 소장 소위 소령 방장 반장 국장 국회 차장 차관 부장 주임 주인 주무관 주치의 임금 공주 왕자 " +
    "신부 신입 도사 도지사 도련 서방 박사 노무사 변호사 마음 정말 정부 정교수 한국인 한의사 전체 전부 전무 전임 전문가 문제 안내 성공 성함 성명 " +
    "담당 구독 구매 구청장 손님 하나 하나님 하사 우리 남편 남자 여자 여러분 연구원 위원 인사 인턴 경비 기장 지점장 지배인 지원 지원자 진행 방문 " +
    "방문자 공무원 공급자 사용자 사업자 배우 배우자 명의 명인 명장 용사 편집장 표준 민원 주민 국민 " +
    // 라벨("고객", "사용자", "대표") 뒤에 자주 오는 낱말
    "정보 정의 정책 경험 경로 인증 문의 문서 설정 이미지 이용 이용자 권한 변경 성별 연락처 연령 주소 주문 전화 전화번호 " +
    "유형 이메일 이력 명단 기록 조회 선택 지원 평가 서명 소개 나이 사람 상담 계정 목록 번호 화면 경로 요청 동의 " +
    "현장 현재 현황 만족도 반응 센터 관리 관리자 입력 아이디 행동 여정 구분 전용 대상 기준 단위 상품 사진 하단 상단 노출 우선 연동"
  ).split(" "),
);
const ONE_CHAR_PARTICLE = /[은는이가을를의와과도로에]$/;
// "정보를"처럼 낱말에 조사가 붙은 것도 이름이 아니다.
const notName = (m: string) =>
  !NOT_NAME.has(m) && !(ONE_CHAR_PARTICLE.test(m) && NOT_NAME.has(m.slice(0, -1)));

// 회사·기관 이름 뒤에 붙은 조사는 남긴다.
const TRAILING_PARTICLE =
  // "로", "이", "가"처럼 이름 끝 글자로도 흔한 것("온새미로")은 떼지 않는다.
  /(?:입니다|이에요|예요|에서|에게|께서|한테|으로|이랑|하고|은|는|을|를|의|에|님)$/;
function withoutParticle(match: string): number {
  const m = TRAILING_PARTICLE.exec(match);
  return m && match.length - m[0].length >= 2 ? match.length - m[0].length : match.length;
}
const CORP_FORM = "(?:주식회사|유한회사|유한책임회사|합자회사|합명회사|사단법인|재단법인|협동조합)";
const CORP_MARK = "(?:㈜|\\(주\\)|\\(유\\)|\\(사\\)|\\(재\\))";
const CORP_NAME = "[가-힣A-Za-z0-9&·]{1,20}";
// "우리 회사 주식회사 다온푸드"의 "회사 주식회사"처럼 법인 표기 앞의 보통 낱말
const NOT_COMPANY =
  /^(?:회사|상호|상호명|회사명|우리|저희|거래처|고객사|협력사|외주사|법인|업체|소속|해당|신규|모든|각|이|그|새|한)\s/;

// 자동차 번호판의 가운데 글자
const PLATE_LETTER =
  "[가나다라마거너더러머버서어저고노도로모보소오조구누두루무부수우주아바사자배하허호]";

const SECRET_WORD =
  "(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|client[_ -]?secret|비밀번호|비번|암호|패스워드|토큰|인증키|시크릿)";

// "token = getToken()", "password: process.env.DB_PASSWORD"는 값이 아니라 코드다.
const notCodeValue = (m: string) =>
  !/^[A-Za-z_$][\w$.]*\(/.test(m) &&
  !/^(?:process\.env|import\.meta|os\.environ|env\.|\$\{)/.test(m);

// 수집 서버가 같은 규칙을 한 번 더 돌린다. 이미 가린 표시를 다시 가리면 "더 가렸다"로 잘못 남는다.
const notMaskToken = (m: string) => !/^["']?\[[^\]\s[]{1,12}\]["']?$/.test(m);

// 앞에 있는 규칙이 이긴다. 더 구체적인 형식을 먼저 둔다.
const RULES: Rule[] = [
  // 개인 키 블록
  {
    key: "secret",
    token: "[비밀키]",
    pattern:
      /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
  },
  // 링크와 접속 문자열. 주소 안에 계정 이름, 내부 서버 이름, 토큰이 들어 있는 일이 많아 통째로 가린다.
  {
    key: "url",
    token: "[링크]",
    pattern: /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/[^\s<>"'`]{1,2000}/g,
  },
  { key: "url", token: "[링크]", pattern: /(?<![A-Za-z0-9@.])www\.[^\s<>"'`]{3,2000}/g },
  // 접두어로 알아볼 수 있는 서비스 키와 토큰
  {
    key: "secret",
    token: "[비밀키]",
    pattern:
      /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abposr]-[A-Za-z0-9-]{10,}|(?:npm|hf|pypi)_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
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
    accept: (m) => notCodeValue(m) && notMaskToken(m),
  },
  // "비밀번호는 qwer1234!", "비번 sunflower0412"처럼 조사나 띄어쓰기로 이어 적은 값.
  // 낱말과 섞이지 않게 숫자나 기호가 든 값만 본다.
  {
    key: "secret",
    token: "[비밀값]",
    pattern: new RegExp(
      `(?<=${SECRET_WORD}\\s{0,3}(?:은|는|이|가|을|를|도)?\\s{1,3})[^\\s,;'"가-힣]{6,200}`,
      "gi",
    ),
    accept: (m) => /[0-9]/.test(m) && /[A-Za-z]/.test(m) && notCodeValue(m),
  },
  // 라벨이 붙은 생년월일. 라벨 없는 날짜는 생일인지 알 수 없어 남긴다.
  {
    key: "birthDate",
    token: "[생년월일]",
    pattern:
      /(?<=(?:생년월일|출생년월일|출생일|생일|주민(?:등록)?번호 ?앞자리|DOB|dob|[Bb]irth(?: ?[Dd]ate|day)?|[Dd]ate of [Bb]irth)["']?\s{0,2}(?:은|는|이|을|를|:|=)?\s{0,2}["']?)(?:(?:19|20)?\d{2}\s?[-./년]\s?\d{1,2}\s?[-./월]\s?\d{1,2}일?|(?:19|20)\d{6}|\d{6}|\d{1,2}월\s?\d{1,2}일)/g,
  },
  // "95년 2월 8일생", "880512생"
  {
    key: "birthDate",
    token: "[생년월일]",
    pattern:
      /(?<!\d)(?:(?:19|20)?\d{2}\s?[-./년]\s?\d{1,2}\s?[-./월]\s?\d{1,2}일?|(?:19|20)?\d{6})(?=생(?!산|성|활|각|명|기|겼|긴|길|존|방))/g,
  },
  // 라벨이 붙은 사번·학번·회원번호
  {
    key: "otherId",
    token: "[식별번호]",
    pattern:
      /(?<=(?:사번|사원번호|학번|회원번호|고객번호|직원번호|환자번호|수험번호|군번)\s{0,2}(?:은|는|:|=)?\s{0,2})[A-Za-z0-9-]{4,20}(?![A-Za-z0-9])/g,
  },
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
  // 자동차 번호판: "12가 3456", "서울12가3456". 뒤에 단위가 붙은 숫자("10주 5000원")는 뺀다.
  {
    key: "plate",
    token: "[차량번호]",
    pattern: new RegExp(
      `(?<![가-힣0-9])(?:(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)\\s?)?\\d{2,3}\\s?${PLATE_LETTER}\\s?\\d{4}(?!\\d)(?![원개번명건회년시분초점일월주달배만천억장권대위차])`,
      "g",
    ),
  },
  // 운전면허번호: 지역 번호(11~28) + 2 + 6 + 2자리
  {
    key: "otherId",
    token: "[운전면허번호]",
    pattern: /(?<![\d-])(?:1[1-9]|2[0-8])-\d{2}-\d{6}-\d{2}(?![\d-])/g,
  },
  // 사업자등록번호: 3-2-5자리. 개인 사업자는 사람을 가리킨다.
  {
    key: "otherId",
    token: "[사업자등록번호]",
    pattern: /(?<![\d-])\d{3}-\d{2}-\d{5}(?![\d-])/g,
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
      // 0.x와 127.x는 누구의 것도 아니다. 버전 번호(1.2.3.4)와 구분할 수 없는 작은 값도 빼되,
      // 사내망 주소(10.x)는 작은 값이어도 가린다.
      return (
        parts.every((p) => p <= 255) &&
        parts[0] !== 0 &&
        parts[0] !== 127 &&
        (parts.some((p) => p > 31) || (parts[0] === 10 && parts.slice(1).some((p) => p > 9)))
      );
    },
  },
  // IPv6. 시각(12:30:45)이나 MAC 주소와 섞이지 않게 "::"로 줄였거나 마디가 8개인 것만 본다.
  {
    key: "ip",
    token: "[IP주소]",
    pattern: /(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{1,4}(?![\w:.])/g,
    accept: (m) =>
      (m.includes("::") || m.split(":").length === 8) &&
      m !== "::1" &&
      !/^[0:]*1?$/.test(m) &&
      !/^[A-Za-z_]+::/.test(m),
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
      `(?<![가-힣])${STRICT_UNIT}\\s{1,2}(?:${ANY_UNIT}\\s{1,2}){0,3}[가-힣0-9]{1,8}[읍면동리가]\\s?${LOT}(?:번지)?${DETAIL}`,
      "g",
    ),
  },
  // 영문 주소: "45 Teheran-ro 8-gil, Gangnam-gu, Seoul"
  {
    key: "address",
    token: "[주소]",
    pattern:
      /(?:(?:Apt|Unit|Suite|Room|#)\.?\s?\d{1,5}(?:-\d{1,5})?,?\s)?\d{1,5}(?:-\d{1,5})?,?\s[A-Z][a-z]+(?:-[a-z]+)*-(?:ro|gil|daero)(?:\s\d{1,3}(?:beon)?-gil)?(?:,?\s[A-Z][a-z]+(?:-[a-z]+)*-(?:gu|si|gun|do|dong|eup|myeon))*(?:,?\s(?:Seoul|Busan|Incheon|Daegu|Daejeon|Gwangju|Ulsan|Sejong|Jeju))?/g,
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
    pattern: /(?<=(?<![\w.])(?:\/mnt\/[a-z])?\/(?:home|Users)\/)[^/\s:*?"<>|]{1,64}/g,
    accept: (m) => !/^(?:Shared|Public)$/.test(m),
  },
  // 사람 이름: "김민수님", "김민수 씨", "김민수부장", "남궁민 대표"
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(`(?<![가-힣])${SURNAME}[가-힣]{1,2}(?=(?:${JOB_TITLE}|님|씨(?!앗)))`, "g"),
    accept: notName,
  },
  // 띄어 쓴 직함 앞의 세 글자 이름. 두 글자 낱말("이번 대표")은 이름으로 보지 않는다.
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(
      `(?<![가-힣])(?:${TWO_CHAR_SURNAME}[가-힣]{1,2}|${SURNAME}[가-힣]{2})(?=\\s(?:${JOB_TITLE}|씨(?!앗)|님))`,
      "g",
    ),
    accept: notName,
  },
  // 라벨 뒤의 이름: "이름은 김민수입니다", "담당자: 박지우", "수령인 양지섭"
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(
      `(?<=${NAME_LABEL}\\s{0,2}(?:은|는|이|가|:|=)?\\s{0,2})(?:${TWO_CHAR_SURNAME}[가-힣]{1,2}|${SURNAME}[가-힣]{1,2})(?=(?:입니다|이에요|예요|이고|이며|이야|야|이라고|라고|이다|님|씨|이|가|은|는|의|에게|께|도|와|과|랑|요)?(?![가-힣]))`,
      "g",
    ),
    accept: notName,
  },
  // 영문 이름: 라벨 뒤, 따옴표 안의 user.name, 자기소개, 님·씨 앞
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(
      `(?<=(?:(?:[Nn]ame|NAME|[Aa]uthor|[Rr]eporter|${NAME_LABEL})["']?\\s{0,2}(?:은|는|이|가|:|=)?\\s{0,2}["']?|(?:I'm|I am|[Mm]y name is|저는?|제 이름은)\\s{1,2}))[A-Z][a-z]+(?:\\s[A-Z][a-z]+){1,2}`,
      "g",
    ),
    accept: (m) => !/^(?:The|This|That|It|Not|Just|So|Very|Sure|Here|Going|Trying|Using)\b/.test(m),
  },
  {
    key: "name",
    token: "[이름]",
    pattern: /(?<![A-Za-z])[A-Z][a-z]+\s[A-Z][a-z]+(?=\s?(?:님|씨))/g,
  },
  // SQL·코드 안의 이름 값: name = '이수빈'
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(
      `(?<=[Nn]ame["'\\]]?\\s{0,2}[:=]{1,2}\\s{0,2}["'])${SURNAME}[가-힣]{1,3}(?=["'])`,
      "g",
    ),
  },
  // 자기소개: "저는 김민수입니다", "저 엄태희인데요"
  {
    key: "name",
    token: "[이름]",
    pattern: new RegExp(
      `(?<=(?:저는|나는|저|전|난|제 이름은|내 이름은)\\s{1,2})(?:${TWO_CHAR_SURNAME}[가-힣]{1,2}|${SURNAME}[가-힣]{1,2})(?=(?:입니다|이에요|예요|이고요?|인데요?|라고 합니다|이라고 합니다|라고 해요|이라고 해요)(?![가-힣]))`,
      "g",
    ),
    accept: notName,
  },
  // 회사·기관: 법인 표기가 붙은 이름. 뒤에 오는 "(주)"는 이름에 붙여 쓴 것만 본다.
  // 띄어 쓴 "상호 (주)하늘…"은 앞에 붙은 표기다.
  {
    key: "company",
    token: "[회사]",
    pattern: new RegExp(`${CORP_NAME}(?:\\s?${CORP_FORM}|${CORP_MARK})`, "g"),
    accept: (m) => !NOT_COMPANY.test(m),
  },
  {
    key: "company",
    token: "[회사]",
    pattern: new RegExp(
      `(?<![가-힣A-Za-z0-9&·])(?:${CORP_FORM}|${CORP_MARK})\\s?${CORP_NAME}`,
      "g",
    ),
    keep: withoutParticle,
  },
  // 회사 이름에만 쓰이는 끝말: "블루웨이브랩스", "씨앤엘파트너스", "미래로직스"
  {
    key: "company",
    token: "[회사]",
    pattern:
      /(?<![가-힣])[가-힣]{2,10}(?:파트너스|랩스|로직스|소프트(?!웨어|하게|한)|솔루션즈|네트웍스|홀딩스|컴퍼니|코퍼레이션|인터내셔널)/g,
    keep: withoutParticle,
  },
  {
    key: "company",
    token: "[회사]",
    pattern:
      /(?<![A-Za-z])[A-Z][a-z]+(?:\s[A-Z][a-z]+)?\s(?:Systems|Labs|Technologies|Bio|Biotech|Solutions|Partners|Holdings|Networks|Logistics|Pharma|Games|Ventures|Capital)\b/g,
  },
  {
    key: "company",
    token: "[회사]",
    pattern:
      /(?<![A-Za-z0-9])[A-Z][A-Za-z0-9&]*(?:[ -][A-Z][A-Za-z0-9&]*){0,3},? (?:Inc|Corp|Corporation|Co|Ltd|LLC|GmbH|Limited|Pte)\b\.?/g,
  },
  // 남은 긴 숫자열. 붙여 쓴 계좌번호와 구분할 수 없어 함께 가린다.
  // UUID·해시 안의 숫자 마디는 뺀다.
  { key: "account", token: "[번호]", pattern: /(?<![\dA-Za-z.-])\d{10,}(?![\dA-Za-z.])/g },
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
    name: 0,
    company: 0,
    plate: 0,
    birthDate: 0,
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

/** 가릴 구간. 원문 기준 위치와 유형, 바꿔 넣을 표시다. */
export interface PiiMatch {
  start: number;
  end: number;
  key: PiiKey;
  token: string;
}

/** 텍스트에서 가릴 구간을 찾아 앞에서부터 차례로 돌려준다. 겹치는 구간은 없다. */
export function findPii(text: string): PiiMatch[] {
  const normalized = normalizeForMatching(text);
  const taken: PiiMatch[] = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(normalized))) {
      if (m[0].length === 0) {
        rule.pattern.lastIndex++;
        continue;
      }
      if (rule.accept && !rule.accept(m[0])) continue;
      let found: Found = {
        start: m.index,
        end: m.index + (rule.keep ? rule.keep(m[0]) : m[0].length),
      };
      if (rule.key === "url") found = trimTrailingPunctuation(normalized, found);
      if (found.end <= found.start) continue;
      // 먼저 잡힌 구간과 겹치면 앞 규칙을 따른다.
      if (taken.some((t) => found.start < t.end && t.start < found.end)) continue;
      taken.push({ ...found, key: rule.key, token: rule.token });
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/** 텍스트에서 개인 식별 정보를 지우고, 유형별 치환 횟수를 함께 돌려준다. */
export function removePii(text: string): { text: string; info: PiiRemovalInfo } {
  const info = emptyPiiInfo();
  const taken = findPii(text);
  if (taken.length === 0) return { text, info };
  let out = "";
  let cursor = 0;
  for (const t of taken) {
    out += text.slice(cursor, t.start) + t.token;
    cursor = t.end;
    info[t.key] += 1;
  }
  return { text: out + text.slice(cursor), info };
}
