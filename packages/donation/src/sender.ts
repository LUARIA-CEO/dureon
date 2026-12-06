// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalFetch:off -- this engine is plain TypeScript with no Effect dependency.
// 전송기. 대기 시간이 지난 레코드를 수집 서버로 보낸다.
// 보내는 것은 전송 형식(OutboundRecord)뿐이다. 로그인 정보나 모델 출력은 여기를 지나지 않는다.

import type { OutboundQueue } from "./queue.ts";

function assertSafeEndpoint(endpoint: string): URL {
  const url = new URL(endpoint);
  const local =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !local) {
    throw new Error("수집 서버 주소는 https여야 합니다 (개발용 localhost만 예외)");
  }
  return url;
}

export interface SendReport {
  sent: number;
  duplicates: number;
  rejected: Array<{ id: string; reason: string }>;
}

/** 대기 시간이 지난 항목을 보낸다. 받아들여진 항목과 중복 항목은 큐에서 지운다. */
export async function sendDue(
  queue: OutboundQueue,
  endpoint: string,
  donorKey: string,
  now: Date = new Date(),
): Promise<SendReport> {
  const base = assertSafeEndpoint(endpoint);
  const due = queue.due(now);
  const report: SendReport = { sent: 0, duplicates: 0, rejected: [] };
  if (due.length === 0) return report;

  const res = await fetch(new URL("/v1/contributions", base), {
    method: "POST",
    headers: { "content-type": "application/json", "x-donor-key": donorKey },
    body: JSON.stringify({ records: due.map((i) => i.record) }),
  });
  if (!res.ok) throw new Error(`수집 서버가 ${res.status}로 답했습니다`);
  const body = (await res.json()) as { results: Array<{ accepted: boolean; reason?: string }> };
  body.results.forEach((r, i) => {
    const item = due[i]!;
    if (r.accepted) {
      report.sent++;
      queue.remove(item.id);
    } else if (r.reason === "duplicate") {
      report.duplicates++;
      queue.remove(item.id);
    } else {
      report.rejected.push({ id: item.id, reason: r.reason ?? "알 수 없음" });
    }
  });
  return report;
}

/** 서버에 있는 내 기여를 철회한다. recordIds를 주지 않으면 전부 철회한다. */
export async function withdraw(
  endpoint: string,
  donorKey: string,
  recordIds?: string[],
): Promise<string[]> {
  const res = await fetch(new URL("/v1/withdraw", assertSafeEndpoint(endpoint)), {
    method: "POST",
    headers: { "content-type": "application/json", "x-donor-key": donorKey },
    body: JSON.stringify(recordIds ? { recordIds } : {}),
  });
  if (!res.ok) throw new Error(`수집 서버가 ${res.status}로 답했습니다`);
  return ((await res.json()) as { withdrawn: string[] }).withdrawn;
}

/** 서버가 집계한 내 기여 현황. */
export async function mySummary(
  endpoint: string,
  donorKey: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(new URL("/v1/me", assertSafeEndpoint(endpoint)), {
    headers: { "x-donor-key": donorKey },
  });
  if (!res.ok) throw new Error(`수집 서버가 ${res.status}로 답했습니다`);
  return (await res.json()) as Record<string, unknown>;
}
