// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 게이트웨이 (참조 구현). 클라이언트의 전송기가 보내는 레코드를 받는다.
// 관리용 경로(/v1/admin/*)는 관리 토큰을 준 때만 열린다. 운영에서는 제대로 된 인증과 접근 통제를 붙인다.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import type { CollectionPolicy } from "../policy.ts";
import { DEFAULT_POLICY } from "../policy.ts";
import type { Store } from "./store.ts";

const MAX_BODY = 1024 * 1024;

async function readJson(req: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new Error("본문이 너무 크다");
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function reply(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function createGateway(
  store: Store,
  opts: { policy?: CollectionPolicy; now?: () => Date; adminToken?: string } = {},
): NodeHttp.Server {
  let policy = opts.policy ?? DEFAULT_POLICY;
  const now = opts.now ?? (() => new Date());

  return NodeHttp.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const donorKey = String(req.headers["x-donor-key"] ?? "");
      const route = `${req.method} ${url.pathname}`;

      if (route === "GET /v1/policy") return reply(res, 200, policy);
      if (route === "GET /v1/versions") return reply(res, 200, store.versions());

      if (
        route === "POST /v1/contributions" ||
        route === "POST /v1/withdraw" ||
        route === "GET /v1/me"
      ) {
        if (donorKey.length < 16) return reply(res, 401, { error: "기부자 키가 없다" });
      }
      if (route === "POST /v1/contributions") {
        const body = await readJson(req);
        if (!Array.isArray(body.records)) return reply(res, 400, { error: "records가 없다" });
        return reply(res, 200, { results: store.receive(donorKey, body.records, policy, now()) });
      }
      if (route === "POST /v1/withdraw") {
        const body = await readJson(req);
        const ids = Array.isArray(body.recordIds) ? (body.recordIds as string[]) : "all";
        return reply(res, 200, { withdrawn: store.withdraw(donorKey, ids, now()) });
      }
      if (route === "GET /v1/me") return reply(res, 200, store.summary(donorKey));

      if (url.pathname.startsWith("/v1/admin/")) {
        const given = Buffer.from(String(req.headers["x-admin-token"] ?? ""));
        const wanted = Buffer.from(opts.adminToken ?? "");
        const allowed =
          wanted.length >= 16 &&
          given.length === wanted.length &&
          NodeCrypto.timingSafeEqual(given, wanted);
        if (!allowed) return reply(res, 403, { error: "관리 토큰이 없다" });
      }
      if (route === "POST /v1/admin/versions") {
        const body = await readJson(req);
        const purpose = body.purpose === "eval" ? "eval" : "train";
        return reply(res, 200, store.buildVersion(purpose, now()));
      }
      if (route === "POST /v1/admin/policy") {
        policy = (await readJson(req)) as unknown as CollectionPolicy;
        return reply(res, 200, { changed: store.applyPolicy(policy, now()) });
      }
      return reply(res, 404, { error: "없는 경로" });
    } catch (e) {
      return reply(res, 400, { error: (e as Error).message });
    }
  });
}
