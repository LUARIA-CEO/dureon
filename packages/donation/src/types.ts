// 공통 타입 정의.
// 원칙: 전송 형식은 둘이다. 제1 형식에는 모델 출력 문자열을 담는 필드가 없다. 제2 형식은 답변을
// 내보내도 된다고 이용 조건을 확인한 서비스의 대화에만 쓰고, 그 이용 조건의 식별자를 함께 담는다.

/** AI 서비스 사업자 식별자. 예: 'openai', 'anthropic', 'google', 'xai', 'microsoft' */
export type ProviderId = string;

/** 사업자 분류. 수집 정책 표의 행에 해당한다. */
export type ProviderClass = "restricted" | "excluded" | "unrestricted" | "partner";

/** 기여 데이터의 유형. annotation은 기부자가 대기 중인 항목에 덧붙인 표시다. */
export type DataType = "instruction" | "edit_op" | "preference" | "corrective_turn" | "annotation";

/** 전송 형식. 1은 답변 없이, 2는 답변과 이용 조건 식별자를 함께 담는다. */
export type TransferFormat = 1 | 2;

/** 답변을 받을 수 있는 곳의 범위. 그 답변을 만든 모델의 이용 조건이 정한다. */
export type RecipientScope = "any" | "provider-only" | "contracted" | "research";

/** 허용 용도. train = 학습 허용, eval_only = 평가 한정, excluded = 수집 제외 */
export type UsageTag = "train" | "eval_only" | "excluded";

/** 입력 구간의 출처. 입력창에서 타이핑했는지 붙여넣었는지를 구간별로 기록한다. */
export interface InputSpan {
  start: number;
  length: number;
  source: "typed" | "pasted";
}

/** 입력창에서 받은 사용자 지시. spans가 없으면 전체를 타이핑으로 본다. */
export interface UserInput {
  text: string;
  spans?: InputSpan[];
}

/** 대화의 한 턴. 기기 안에서만 쓰인다. */
export interface Turn {
  role: "user" | "model";
  text: string;
}

/**
 * 수정 연산 레코드.
 * 수정 전 텍스트(모델이 쓴 문자열)는 담지 않는다. 위치와 길이, 사용자가 새로 쓴 글만 남긴다.
 */
export interface EditOpRecord {
  op: "insert" | "delete" | "replace";
  /** 수정 전 텍스트 안에서의 문자 오프셋 */
  position: number;
  /** 삭제되거나 치환된 구간의 길이. 삽입이면 0 */
  targetLength: number;
  /** 사용자가 새로 쓴 텍스트. 삭제 연산에는 없다 */
  newText?: string;
  /** 수정 유형 분류 코드 */
  category: "numeric_correction" | "term_replacement" | "addition" | "deletion";
}

/** 선호 레코드의 내용. 답변 문자열은 담지 않는다. */
export interface PreferenceContent {
  chosenIndex: number;
  candidateCount: number;
  regenerateCount: number;
  reason?: string;
}

/** 유사도 검사 수행 결과 요약 (검사 정보). */
export interface SimilarityCheckInfo {
  method: "char-3gram-containment";
  /** 검사에 쓴 기준값 묶음의 식별자. 기준값 숫자는 기기 밖으로 보내지 않는다 */
  thresholdId: string;
  unitsChecked: number;
  unitsDropped: number;
}

/** 개인정보 제거 수행 기록. 유형별 치환 횟수만 남긴다. */
export interface PiiRemovalInfo {
  rrn: number;
  phone: number;
  email: number;
  card: number;
  account: number;
  /** 여권번호처럼 주민등록번호가 아닌 신분 번호 */
  otherId: number;
  /** 비밀번호, 서비스 키, 토큰 */
  secret: number;
  url: number;
  ip: number;
  address: number;
  /** 파일 경로 안의 컴퓨터 사용자 이름 */
  path: number;
  /** 호칭·직함·라벨로 알아본 사람 이름 */
  name: number;
  /** 법인 표기로 알아본 회사·기관 이름 */
  company: number;
  /** 자동차 번호판 */
  plate: number;
  /** 라벨이 붙은 생년월일 */
  birthDate: number;
}

export const CONTEXT_RULES = "context-v1";
export const CONTEXT_GAPS = ["first", "under1m", "under10m", "under1h", "over1h"] as const;
export const CONTEXT_REQUESTS = [
  "explain",
  "write",
  "fix",
  "confirm",
  "correct",
  "approve",
  "reject",
  "other",
] as const;
export const CONTEXT_LENGTHS = ["xs", "s", "m", "l", "xl"] as const;
export const CONTEXT_SCRIPTS = ["hangul", "latin", "mixed", "other"] as const;
/** 순번은 이 값까지만 센다. 아주 긴 대화의 뒤쪽은 모두 같은 값이 된다. */
export const CONTEXT_MAX_TURN = 200;

/**
 * 맥락 기술 정보. 답변 없이는 뜻을 알기 어려운 짧은 지시가 대화의 어디에 놓였는지 알려 준다.
 * 답변을 보지 않고 사용자가 쓴 글과 시각만으로 정하며, 모든 값은 정해진 목록에서 고른다.
 */
export interface ContextInfo {
  rules: typeof CONTEXT_RULES;
  /** 기부를 켠 뒤 이 대화에서 몇 번째로 보낸 지시인가 */
  turn: number;
  /** 바로 앞 지시와의 시간 간격 */
  gap: (typeof CONTEXT_GAPS)[number];
  request: (typeof CONTEXT_REQUESTS)[number];
  length: (typeof CONTEXT_LENGTHS)[number];
  script: (typeof CONTEXT_SCRIPTS)[number];
}

export const ANNOTATION_OUTCOMES = ["solved", "partly", "unsolved"] as const;
export const ANNOTATION_DIFFICULTIES = ["easy", "normal", "hard"] as const;

/** 기부자가 덧붙인 표시. 자유롭게 쓴 글은 없고 목록에서 고른 값뿐이다. */
export interface AnnotationContent {
  /** 표시가 가리키는 레코드의 ref */
  target: string;
  outcome?: (typeof ANNOTATION_OUTCOMES)[number];
  difficulty?: (typeof ANNOTATION_DIFFICULTIES)[number];
}

/** 기부자가 따로 허락한 쓰임. derive는 서버가 이 글로 파생 데이터를 만드는 것, public은 공개 데이터셋에 싣는 것이다. */
export type ConsentScope = "derive" | "public";

/** 서버로 나갈 수 있는 유일한 형태다. */
export interface OutboundRecord {
  recordType: DataType;
  /** 없으면 제1 형식이다 */
  format?: TransferFormat;
  /** 이 레코드에 적용되는 서비스 이용 조건의 식별자. 이용 조건이 바뀌면 이 값으로 찾아 뺀다 */
  termsId?: string;
  /** 기기가 붙인 임의 값. 표시(annotation)가 이 값으로 레코드를 가리킨다 */
  ref?: string;
  context?: ContextInfo;
  annotation?: AnnotationContent;
  scopes?: ConsentScope[];
  /** 제2 형식에서만 쓴다. 답변을 내보내도 되는 서비스의 답변 본문 */
  modelText?: string;
  /** 제2 형식에서만 쓴다. 답변을 만든 모델과 그 답변을 받을 수 있는 곳 */
  modelId?: string;
  recipients?: RecipientScope;
  /** 사용자가 쓴 텍스트 (instruction, corrective_turn) */
  content?: string;
  editOp?: EditOpRecord;
  preference?: PreferenceContent;
  provider: ProviderId;
  providerClass: ProviderClass;
  usageTag: "train" | "eval_only";
  policyVersion: string;
  consentVersion: string;
  /**
   * 세션 연결 식별자. 대화 식별자가 아니라 기부를 켤 때 기기에서 새로 뽑는 임의 값이라 계정과
   * 이어지지 않는다. 정해진 횟수나 시간이 지나면 바뀌고, 기부자가 연결을 끄면 레코드마다 다르다
   */
  sessionId: string;
  inputSource: { typedChars: number; pastedChars: number };
  similarityCheck: SimilarityCheckInfo;
  piiRemoved: PiiRemovalInfo;
  createdAt: string;
}

/** 민감할 수 있는 주제. 이 기기의 대기 목록에서만 쓰고 서버로 보내지 않는다. */
export type SensitiveTopic =
  | "health"
  | "sexuality"
  | "belief"
  | "politics"
  | "crime"
  | "biometric"
  | "ethnicity";

/** 전송 대기 큐의 항목. */
export interface QueueItem {
  id: string;
  /** 이 시각 전에는 전송 대상이 아니다. 그사이 사용자가 지울 수 있다 */
  heldUntil: string;
  /** 이 항목이 나온 대화. 끈 대화의 대기분을 거두는 데만 쓰고 서버로 보내지 않는다 */
  threadId?: string;
  /** 이 항목이 나온 메시지. 대기 중에 고치거나 취소한 메시지의 항목을 거두는 데만 쓴다 */
  messageId?: string;
  /** 민감할 수 있는 주제. 있으면 approved가 될 때까지 보내지 않는다 */
  sensitive?: SensitiveTopic[];
  /** 기부자가 민감할 수 있는 항목을 보내도 된다고 했다 */
  approved?: boolean;
  record: OutboundRecord;
}

export const PROFILE_OCCUPATIONS = [
  "developer",
  "designer",
  "planner",
  "researcher",
  "educator",
  "student",
  "office",
  "medical",
  "legal",
  "creator",
  "other",
] as const;
export const PROFILE_FIELDS = [
  "software",
  "data",
  "science",
  "engineering",
  "business",
  "finance",
  "health",
  "law",
  "education",
  "arts",
  "public",
  "other",
] as const;
export const PROFILE_EXPERIENCES = ["under1y", "1to3y", "3to10y", "over10y"] as const;

/**
 * 기여자 속성 정보. 선택 사항이고 본인이 밝힌 값이다. 레코드와 따로 보관하며, 같은 값을 가진
 * 사람이 적으면 넘기기 전에 더 넓은 값으로 바꾸거나 뺀다.
 */
export interface DonorProfile {
  occupation?: (typeof PROFILE_OCCUPATIONS)[number];
  field?: (typeof PROFILE_FIELDS)[number];
  experience?: (typeof PROFILE_EXPERIENCES)[number];
}
