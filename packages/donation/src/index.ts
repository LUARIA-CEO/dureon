// 기부 처리 엔진의 공개 진입점.
// 기부를 켠 대화에서 사람이 쓴 것만 골라 용도 꼬리표를 붙이고, 전송 대기 큐에 잠깐 두었다가 보낸다.
// 모델 출력은 비교에만 쓰이고 어떤 레코드에도 들어가지 않는다.
export type * from "./types.ts";
export { DEFAULT_POLICY, providerClassOf, usageTagFor } from "./policy.ts";
export type { CollectionPolicy } from "./policy.ts";
export {
  DEFAULT_THRESHOLDS,
  MAX_INPUT_CHARS,
  processPreference,
  processUserInput,
} from "./pipeline/index.ts";
export type { PipelineContext, Thresholds } from "./pipeline/index.ts";
export { DEFAULT_HOLD_MS, OutboundQueue, SENSITIVE_KEEP_MS } from "./queue.ts";
export { detectSensitive, SENSITIVE_TOPICS } from "./pipeline/sensitive.ts";
export { checkEndpoint, mySummary, recordStatus, SendError, sendDue, withdraw } from "./sender.ts";
export type { RecordStatus, SendFailure, SendReport } from "./sender.ts";
export { readJsonFile, writeJsonFile } from "./jsonFile.ts";
