// 기부 처리 엔진의 공개 진입점.
// 기부를 켠 대화에서 사람이 쓴 것만 골라 용도 꼬리표를 붙이고, 전송 대기 큐에 잠깐 두었다가 보낸다.
// 모델 출력은 비교에만 쓰인다. 답변을 내보내도 된다고 이용 조건을 확인한 서비스만 예외다.
export type * from "./types.ts";
export {
  ANNOTATION_DIFFICULTIES,
  ANNOTATION_OUTCOMES,
  PROFILE_EXPERIENCES,
  PROFILE_FIELDS,
  PROFILE_OCCUPATIONS,
} from "./types.ts";
export {
  DEFAULT_POLICY,
  outputRuleFor,
  providerClassOf,
  termsIdFor,
  usageTagFor,
} from "./policy.ts";
export type { CollectionPolicy, OutputRule, RegisteredModel } from "./policy.ts";
export {
  DEFAULT_THRESHOLDS,
  MAX_INPUT_CHARS,
  processExchange,
  processPreference,
  processUserInput,
} from "./pipeline/index.ts";
export type { ExchangeInput, PipelineContext, Thresholds } from "./pipeline/index.ts";
export { DEFAULT_HOLD_MS, OutboundQueue, QUEUE_KEEP_MS } from "./queue.ts";
export { detectSensitive, SENSITIVE_TOPICS } from "./pipeline/sensitive.ts";
export {
  checkEndpoint,
  mySummary,
  recordStatus,
  saveProfile,
  SendError,
  sendDue,
  withdraw,
} from "./sender.ts";
export type { RecordStatus, SendFailure, SendReport } from "./sender.ts";
export { readJsonFile, writeJsonFile } from "./jsonFile.ts";
