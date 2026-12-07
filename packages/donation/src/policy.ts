// 수집 정책 표: 사업자 분류 × 데이터 유형 → 허용 용도.
// 기준은 '프론티어 AI 사업자 정책' 문서의 "수집·연결 기준"(2026-12-05)이다.
// 약관이 바뀌면 이 표의 버전을 올리고 값을 고친다. 나중에는 서버에서 내려받는다.

import type { DataType, ProviderClass, ProviderId, UsageTag } from "./types.ts";

export interface CollectionPolicy {
  version: string;
  /** 사업자 → 분류 */
  providers: Record<ProviderId, ProviderClass>;
  /** 표에 없는 사업자에 적용할 분류 */
  defaultClass: ProviderClass;
  /** 분류 × 유형 → 허용 용도 */
  classes: Record<ProviderClass, Record<DataType, UsageTag>>;
}

export const DEFAULT_POLICY: CollectionPolicy = {
  version: "2026-12-05",
  providers: {
    // 제한 사업자: 지시는 학습용, 답변에 기댄 신호는 평가용으로만
    openai: "restricted",
    anthropic: "restricted",
    google: "restricted",
    // 수집 제외: 약관이 입력 수집(xAI) 또는 서비스 데이터의 AI 활용 전반(Microsoft)을 금지한다
    xai: "excluded",
    microsoft: "excluded",
    // 제한 없는 경로
    "local-open-model": "unrestricted",
    "partner-kr": "partner",
  },
  // 약관을 확인하지 않은 서비스는 가장 제한적인 분류로 다룬다
  defaultClass: "excluded",
  classes: {
    restricted: {
      instruction: "train",
      edit_op: "eval_only",
      preference: "eval_only",
      corrective_turn: "eval_only",
    },
    excluded: {
      instruction: "excluded",
      edit_op: "excluded",
      preference: "excluded",
      corrective_turn: "excluded",
    },
    unrestricted: {
      instruction: "train",
      edit_op: "train",
      preference: "train",
      corrective_turn: "train",
    },
    partner: {
      instruction: "train",
      edit_op: "train",
      preference: "train",
      corrective_turn: "train",
    },
  },
};

export function providerClassOf(policy: CollectionPolicy, provider: ProviderId): ProviderClass {
  return policy.providers[provider.toLowerCase()] ?? policy.defaultClass;
}

/** 서비스 종류와 데이터 유형으로 허용 용도를 정한다. */
export function usageTagFor(
  policy: CollectionPolicy,
  provider: ProviderId,
  dataType: DataType,
): UsageTag {
  return policy.classes[providerClassOf(policy, provider)][dataType];
}
