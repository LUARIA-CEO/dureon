// @effect-diagnostics nodeBuiltinImport:off -- the handler is a plain Node request listener.
// @effect-diagnostics globalConsole:off -- a failed start is reported to the operator's log.
// @effect-diagnostics globalDate:off -- the store takes a plain Date for "now".
// 서버리스 함수로 도는 수집 서버. 모든 /v1/* 요청을 함수 하나가 받고, 자료는 Postgres에 둔다.

import * as NodeCrypto from "node:crypto";
import type * as NodeHttp from "node:http";
import {
  createHandler,
  gatewayOptionsFromEnv,
  retentionDaysFromEnv,
} from "@t3tools/donation/collector";
import { Store } from "@t3tools/donation/collector/store";
import { ensureSchema, poolFromEnv, PostgresBackend } from "./postgres.ts";

type Handler = (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => Promise<void>;

// Vercel이 하루 한 번 부르는 경로. scripts/build.ts의 crons와 같은 값이어야 한다.
export const EXPIRE_CRON_PATH = "/v1/cron/expire";

// Vercel은 CRON_SECRET을 넣어 두면 예약 요청에 `Authorization: Bearer <값>`을 붙인다.
function fromScheduler(req: NodeHttp.IncomingMessage, secret: string | undefined): boolean {
  const given = Buffer.from(String(req.headers.authorization ?? ""));
  const wanted = Buffer.from(`Bearer ${secret ?? ""}`);
  return (
    (secret ?? "").length >= 16 &&
    given.length === wanted.length &&
    NodeCrypto.timingSafeEqual(given, wanted)
  );
}

export function createCollector(env: Record<string, string | undefined>): Handler {
  let started: Promise<{ handler: Handler; store: Store }> | undefined;
  const start = async () => {
    const pool = poolFromEnv(env);
    try {
      // 차가운 시작마다 표가 있는지 한 번 확인한다.
      await ensureSchema(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw error;
    }
    const store = new Store(new PostgresBackend(pool));
    // 예약 요청이 빠지는 날에도 지우도록, 차가운 시작 때마다 보유 기간이 지난 글을 지운다. 못 지워도 요청은 받는다.
    await store.expire(new Date(), retentionDaysFromEnv(env)).catch((error: unknown) => {
      console.error("보유 기간이 지난 글을 지우지 못했다:", (error as { name?: unknown }).name);
    });
    const handler = createHandler(store, {
      // 배포한 서버는 COLLECTOR_OPEN=true로 열기 전까지 새 기부를 받지 않는다.
      ...gatewayOptionsFromEnv(env, false),
      // 주소는 앞단이 붙여 준다. 요청 수를 세는 데만 쓰고 저장하지 않는다.
      trustProxy: true,
    });
    return { handler, store };
  };
  const answer = (res: NodeHttp.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(body));
  };
  return async (req, res) => {
    let collector: { handler: Handler; store: Store };
    try {
      // 시작에 실패하면 다음 요청이 다시 해 본다.
      collector = await (started ??= start().catch((error: unknown) => {
        started = undefined;
        throw error;
      }));
    } catch (error) {
      const { name, code } = error as { name?: unknown; code?: unknown };
      console.error("수집 서버를 시작하지 못했다:", name, code);
      answer(res, 503, { error: "저장소에 닿지 못했다" });
      return;
    }
    if (new URL(req.url ?? "/", "http://collector").pathname === EXPIRE_CRON_PATH) {
      if (!fromScheduler(req, env.CRON_SECRET)) {
        answer(res, 403, { error: "예약 요청만 받는다" });
        return;
      }
      const expired = await collector.store.expire(new Date(), retentionDaysFromEnv(env));
      answer(res, 200, { expired });
      return;
    }
    await collector.handler(req, res);
  };
}
