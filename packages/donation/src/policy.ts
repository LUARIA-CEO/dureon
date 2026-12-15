// 수집 정책 표: 사업자 분류 × 데이터 유형 → 허용 용도.
// 기준은 '프론티어 AI 사업자 정책' 문서의 "수집·연결 기준"이고, 2026-12-15에 약관을 다시 확인했다.
// 약관이 바뀌면 이 표의 버전을 올리고 값을 고친다. 나중에는 서버에서 내려받는다.

import type { DataType, ProviderClass, ProviderId, RecipientScope, UsageTag } from "./types.ts";

/** 답변 본문을 함께 보내도 되는지. 분류마다 정한다. */
export interface OutputRule {
  allowed: boolean;
  /** 답변을 받을 수 있는 곳의 범위 */
  recipients?: RecipientScope;
}

/** 답변을 내보내도 된다고 이용 조건을 확인해 등록한 모델. 이름이 아니라 파일 요약값으로 알아본다. */
export interface RegisteredModel {
  modelId: string;
  /** 모델 파일의 SHA-256 */
  digest: string;
  provider: ProviderId;
  termsId: string;
}

export interface CollectionPolicy {
  version: string;
  /** 사업자 → 분류 */
  providers: Record<ProviderId, ProviderClass>;
  /** 표에 없는 사업자에 적용할 분류 */
  defaultClass: ProviderClass;
  /** 분류 × 유형 → 허용 용도 */
  classes: Record<ProviderClass, Record<DataType, UsageTag>>;
  /** 분류 → 답변 제공 규칙. 적지 않은 분류는 답변을 내보내지 않는다 */
  outputs?: Partial<Record<ProviderClass, OutputRule>>;
  /** 사업자 → 확인한 이용 조건의 식별자. 이용 조건의 내용이 바뀌면 새 식별자를 준다 */
  terms?: Record<ProviderId, string>;
  registeredModels?: RegisteredModel[];
}

export const DEFAULT_POLICY: CollectionPolicy = {
  version: "2026-12-15",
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
      // 결과에 대한 표시는 답변을 전제로 하므로 선호와 같이 다룬다
      annotation: "eval_only",
    },
    excluded: {
      instruction: "excluded",
      edit_op: "excluded",
      preference: "excluded",
      corrective_turn: "excluded",
      annotation: "excluded",
    },
    unrestricted: {
      instruction: "train",
      edit_op: "train",
      preference: "train",
      corrective_turn: "train",
      annotation: "train",
    },
    partner: {
      instruction: "train",
      edit_op: "train",
      preference: "train",
      corrective_turn: "train",
      annotation: "train",
    },
  },
  outputs: {
    restricted: { allowed: false },
    excluded: { allowed: false },
    // 가중치가 공개되고 출력 이용에 제한이 없는 모델을 내 컴퓨터에서 돌린 경우
    unrestricted: { allowed: true, recipients: "any" },
    // 운영자와 약정을 맺은 사업자의 서비스. 답변은 그 사업자에게만 간다
    partner: { allowed: true, recipients: "provider-only" },
  },
  terms: {
    openai: "openai-terms@2026-12-15",
    anthropic: "anthropic-terms@2026-12-15",
    google: "google-terms@2026-12-15",
  },
  // 등록한 모델이 없으면 어떤 답변도 나가지 않는다
  registeredModels: [],
};

/** 이 서비스의 답변을 내보내도 되는지. 표에 없으면 내보내지 않는다. */
export function outputRuleFor(policy: CollectionPolicy, provider: ProviderId): OutputRule {
  return policy.outputs?.[providerClassOf(policy, provider)] ?? { allowed: false };
}

/** 이 서비스에 적용되는 이용 조건의 식별자. 확인한 이용 조건이 없으면 없다. */
export function termsIdFor(policy: CollectionPolicy, provider: ProviderId): string | undefined {
  return policy.terms?.[provider.toLowerCase()];
}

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
