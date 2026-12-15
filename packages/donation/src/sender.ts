// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalFetch:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics extendsNativeError:off -- this engine is plain TypeScript with no Effect dependency.
// 전송기. 대기 시간이 지난 레코드를 수집 서버로 보낸다. 서버는 받은 것을 한 번 더 검수한다.
// 보내는 것은 전송 형식(OutboundRecord)뿐이다. 로그인 정보나 모델 출력은 여기를 지나지 않는다.

import type { OutboundQueue } from "./queue.ts";
import type { DonorProfile } from "./types.ts";

export type SendFailureCode =
  | "endpoint-invalid"
  | "network"
  | "timeout"
  | "server"
  | "response-invalid";

export interface SendFailure {
  code: SendFailureCode;
  /** code가 "server"일 때 수집 서버가 준 상태 코드 */
  status?: number;
}

export class SendError extends Error {
  readonly failure: SendFailure;
  constructor(failure: SendFailure) {
    super(failure.status === undefined ? failure.code : `${failure.code} ${failure.status}`);
    this.failure = failure;
  }
}

const failureOf = (error: unknown): SendFailure =>
  error instanceof SendError ? error.failure : { code: "network" };

const REQUEST_TIMEOUT_MS = 30_000;
const BATCH_SIZE = 50;

/** 수집 서버 주소를 검사한다. https만 받고, 개발용 localhost만 예외다. */
export function checkEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new SendError({ code: "endpoint-invalid" });
  }
  const local =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  const scheme = url.protocol === "https:" || (url.protocol === "http:" && local);
  // 주소에 계정 정보를 넣으면 요청마다 따라가므로 받지 않는다.
  if (!scheme || url.username !== "" || url.password !== "") {
    throw new SendError({ code: "endpoint-invalid" });
  }
  return url;
}

/** 주소에 경로가 붙어 있어도 그 아래로 요청한다. */
function routeUrl(base: URL, route: string): URL {
  const root = new URL(base.href);
  root.search = "";
  root.hash = "";
  if (!root.pathname.endsWith("/")) root.pathname += "/";
  return new URL(route, root);
}

async function request(url: URL, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    // 다른 주소로 넘기는 응답은 따르지 않는다. 기부자 키와 레코드가 엉뚱한 곳으로 갈 수 있다.
    res = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new SendError({ code: timedOut ? "timeout" : "network" });
  }
  if (!res.ok) throw new SendError({ code: "server", status: res.status });
  try {
    return (await res.json()) as unknown;
  } catch {
    throw new SendError({ code: "response-invalid" });
  }
}

const jsonPost = (donorKey: string, body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-donor-key": donorKey },
  body: JSON.stringify(body),
});

export interface SendReport {
  sent: number;
  duplicates: number;
  /** 수집 서버가 받지 않은 항목. 다시 보내도 같으므로 큐에서 지운다. */
  rejected: Array<{ id: string; reason: string }>;
  /** 서버에 있게 된 항목과 서버가 붙인 레코드 번호. 나중에 하나씩 철회하는 데 쓴다 */
  delivered: Array<{ id: string; recordId: string }>;
  /** 중간에 멈췄을 때의 이유. 남은 항목은 큐에 그대로 있고 다음에 다시 보낸다. */
  failure?: SendFailure;
}

function parseResults(
  body: unknown,
  expected: number,
): Array<{ accepted: boolean; reason?: string; recordId?: string }> {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results) || results.length !== expected) {
    throw new SendError({ code: "response-invalid" });
  }
  return results.map((r: unknown) => {
    const row = r as { accepted?: unknown; reason?: unknown; recordId?: unknown } | null;
    if (typeof row?.accepted !== "boolean") throw new SendError({ code: "response-invalid" });
    return {
      accepted: row.accepted,
      ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
      ...(typeof row.recordId === "string" ? { recordId: row.recordId } : {}),
    };
  });
}

/** 대기 시간이 지난 항목을 보낸다. 서버가 답한 항목은 큐에서 지운다. */
export async function sendDue(
  queue: OutboundQueue,
  endpoint: string,
  donorKey: string,
  now: Date = new Date(),
): Promise<SendReport> {
  const report: SendReport = { sent: 0, duplicates: 0, rejected: [], delivered: [] };
  try {
    const url = routeUrl(checkEndpoint(endpoint), "v1/contributions");
    const due = queue.due(now);
    for (let from = 0; from < due.length; from += BATCH_SIZE) {
      const batch = due.slice(from, from + BATCH_SIZE);
      const body = await request(url, jsonPost(donorKey, { records: batch.map((i) => i.record) }));
      const results = parseResults(body, batch.length);
      const answered = new Set<string>();
      results.forEach((r, i) => {
        const item = batch[i]!;
        answered.add(item.id);
        if (r.accepted) report.sent++;
        else if (r.reason === "duplicate") report.duplicates++;
        else report.rejected.push({ id: item.id, reason: r.reason ?? "" });
        if ((r.accepted || r.reason === "duplicate") && r.recordId !== undefined) {
          report.delivered.push({ id: item.id, recordId: r.recordId });
        }
      });
      queue.removeAnswered(answered);
    }
  } catch (error) {
    report.failure = failureOf(error);
  }
  return report;
}

/** 서버에 있는 내 기여를 철회한다. recordIds를 주지 않으면 전부 철회한다. 실패하면 SendError. */
export async function withdraw(
  endpoint: string,
  donorKey: string,
  recordIds?: string[],
): Promise<string[]> {
  const body = await request(
    routeUrl(checkEndpoint(endpoint), "v1/withdraw"),
    jsonPost(donorKey, recordIds ? { recordIds } : {}),
  );
  const withdrawn = (body as { withdrawn?: unknown } | null)?.withdrawn;
  if (!Array.isArray(withdrawn)) throw new SendError({ code: "response-invalid" });
  return withdrawn.filter((id): id is string => typeof id === "string");
}

/** 수집 서버가 답하는 레코드 상태. 서버가 더는 갖고 있지 않은 레코드는 답에 없다. */
export interface RecordStatus {
  recordId: string;
  /** stored: 보관 중, included: 데이터셋 버전에 실림, held: 검증에서 걸려 실리지 않음 */
  status: "stored" | "included" | "held";
  /** 처음 실린 데이터셋 버전 */
  versionId?: string;
  /** 서비스 이용 조건이 바뀌어 서버가 이 레코드의 답변 부분을 지웠다 */
  outputStopped?: boolean;
}

const STATUS_OF: Record<string, RecordStatus["status"]> = {
  provisional: "stored",
  confirmed: "included",
  held: "held",
};

/** 보낸 레코드가 서버에서 어떤 상태인지 묻는다. 실패하면 SendError. */
export async function recordStatus(
  endpoint: string,
  donorKey: string,
  recordIds: string[],
): Promise<RecordStatus[]> {
  const body = await request(
    routeUrl(checkEndpoint(endpoint), "v1/status"),
    jsonPost(donorKey, { recordIds }),
  );
  const records = (body as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) throw new SendError({ code: "response-invalid" });
  return records.flatMap((row: unknown) => {
    const r = row as {
      recordId?: unknown;
      state?: unknown;
      versionId?: unknown;
      outputStopped?: unknown;
    } | null;
    const status = typeof r?.state === "string" ? STATUS_OF[r.state] : undefined;
    if (typeof r?.recordId !== "string" || status === undefined) return [];
    return [
      {
        recordId: r.recordId,
        status,
        ...(typeof r.versionId === "string" ? { versionId: r.versionId } : {}),
        ...(r.outputStopped === true ? { outputStopped: true } : {}),
      },
    ];
  });
}

/**
 * 기여자 속성 정보를 서버에 맡기거나(값이 있을 때) 지운다(null). 서버는 레코드와 따로 보관한다.
 * 실패하면 SendError.
 */
export async function saveProfile(
  endpoint: string,
  donorKey: string,
  profile: DonorProfile | null,
): Promise<void> {
  await request(routeUrl(checkEndpoint(endpoint), "v1/profile"), jsonPost(donorKey, { profile }));
}

/** 서버가 집계한 내 기여 현황. */
export async function mySummary(
  endpoint: string,
  donorKey: string,
): Promise<Record<string, unknown>> {
  const body = await request(routeUrl(checkEndpoint(endpoint), "v1/me"), {
    headers: { "x-donor-key": donorKey },
  });
  return (body ?? {}) as Record<string, unknown>;
}
