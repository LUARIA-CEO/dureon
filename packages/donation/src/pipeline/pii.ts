// 1차 개인정보 제거. 형식이 정해진 식별 정보를 정규식으로 찾아 대체 토큰으로 바꾼다.
// 사람 이름·기관 이름 같은 개체명은 이 단계에서 다루지 않는다(다음 단계의 과제).

import type { PiiRemovalInfo } from "../types.ts";

interface Rule {
  key: keyof PiiRemovalInfo;
  pattern: RegExp;
  token: string;
}

// 순서가 중요하다. 더 구체적인 형식을 먼저 지운다.
const RULES: Rule[] = [
  // 주민등록번호: 앞 6자리 + 뒤 7자리(첫 자리 1~8)
  { key: "rrn", pattern: /(?<!\d)\d{6}[-\s]?[1-8]\d{6}(?!\d)/g, token: "[주민등록번호]" },
  // 카드번호: 4자리 네 묶음
  { key: "card", pattern: /(?<!\d)(?:\d{4}[-\s]){3}\d{4}(?!\d)/g, token: "[카드번호]" },
  // 휴대전화
  {
    key: "phone",
    pattern: /(?<!\d)01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}(?!\d)/g,
    token: "[전화번호]",
  },
  // 유선전화 (지역번호 포함)
  { key: "phone", pattern: /(?<!\d)0\d{1,2}[-\s.]\d{3,4}[-\s.]\d{4}(?!\d)/g, token: "[전화번호]" },
  // 계좌번호: 하이픈으로 이어진 숫자 묶음 3~4개
  {
    key: "account",
    pattern: /(?<!\d)\d{2,6}-\d{2,6}-\d{2,8}(?:-\d{1,3})?(?!\d)/g,
    token: "[계좌번호]",
  },
  // 이메일
  { key: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, token: "[이메일]" },
];

export function emptyPiiInfo(): PiiRemovalInfo {
  return { rrn: 0, phone: 0, email: 0, card: 0, account: 0 };
}

export function addPiiInfo(a: PiiRemovalInfo, b: PiiRemovalInfo): PiiRemovalInfo {
  return {
    rrn: a.rrn + b.rrn,
    phone: a.phone + b.phone,
    email: a.email + b.email,
    card: a.card + b.card,
    account: a.account + b.account,
  };
}

/** 텍스트에서 개인 식별 정보를 지우고, 유형별 치환 횟수를 함께 돌려준다. */
export function removePii(text: string): { text: string; info: PiiRemovalInfo } {
  const info = emptyPiiInfo();
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, () => {
      info[rule.key] += 1;
      return rule.token;
    });
  }
  return { text: out, info };
}
