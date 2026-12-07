// 공통 타입 정의.
// 원칙: 서버로 나가는 형식(OutboundRecord)에는 모델 출력 문자열을 담는 필드가 없다.

/** AI 서비스 사업자 식별자. 예: 'openai', 'anthropic', 'google', 'xai', 'microsoft' */
export type ProviderId = string;

/** 사업자 분류. 수집 정책 표의 행에 해당한다. */
export type ProviderClass = "restricted" | "excluded" | "unrestricted" | "partner";

/** 기여 데이터의 유형. */
export type DataType = "instruction" | "edit_op" | "preference" | "corrective_turn";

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

/**
 * 전송 형식. 서버로 나갈 수 있는 유일한 형태다.
 * 모델 출력 문자열을 담는 필드를 두지 않는다.
 */
export interface OutboundRecord {
  recordType: DataType;
  /** 사용자가 쓴 텍스트 (instruction, corrective_turn) */
  content?: string;
  editOp?: EditOpRecord;
  preference?: PreferenceContent;
  provider: ProviderId;
  providerClass: ProviderClass;
  usageTag: "train" | "eval_only";
  policyVersion: string;
  consentVersion: string;
  /** 대화 식별자가 아니다. 기부를 켤 때 기기에서 새로 뽑는 임의 값이라 계정과 이어지지 않는다 */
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
  /** 이 시각 전에는 전송 대상이 아니다. 그사이 사용자가 확인하고 지울 수 있다 */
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
