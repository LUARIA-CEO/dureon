// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics extendsNativeError:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 게이트웨이 (참조 구현). 관리용 경로(/v1/admin/*)는 관리 토큰을 준 때만 열린다.
// 접근 기록에 기부자 요청은 IP·키·본문 없이 시각·경로·결과만, 관리 요청은 IP까지 남긴다.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import type { CollectionPolicy } from "../policy.ts";
import { DEFAULT_POLICY } from "../policy.ts";
import type { DerivedInput, Store } from "./store.ts";

const MAX_BODY = 1024 * 1024;
const MAX_RECORDS_PER_REQUEST = 200;
const MAX_STATUS_IDS = 500;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(req: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
    throw new HttpError(413, "본문이 너무 크다");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "본문이 너무 크다");
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new HttpError(400, "본문이 JSON 객체가 아니다");
    }
    return parsed as Record<string, unknown>;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "본문을 읽을 수 없다");
  }
}

function reply(
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/** 고정 창 요청 수 제한. 메모리에만 두므로 서버를 여러 대 두면 앞단에서 따로 막는다. */
class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** 허용되면 0, 넘었으면 다시 시도할 수 있을 때까지의 초. */
  take(key: string, nowMs: number): number {
    let hit = this.hits.get(key);
    if (!hit || nowMs - hit.start >= this.windowMs) {
      if (this.hits.size > 50_000) {
        for (const [k, v] of this.hits) if (nowMs - v.start >= this.windowMs) this.hits.delete(k);
      }
      hit = { start: nowMs, count: 0 };
      this.hits.set(key, hit);
    }
    hit.count++;
    return hit.count > this.limit
      ? Math.max(1, Math.ceil((hit.start + this.windowMs - nowMs) / 1000))
      : 0;
  }
}

export interface GatewayOptions {
  policy?: CollectionPolicy;
  now?: () => Date;
  adminToken?: string;
  /** 접근 기록을 둘 폴더. 기본은 저장소 폴더 */
  accessLogDir?: string;
  /** 1분에 받는 요청 수. IP마다, 그리고 기부자 키마다 센다 */
  rateLimit?: { perIp?: number; perDonor?: number };
  /** 앞단 프록시가 붙인 x-forwarded-for의 첫 주소를 IP로 쓴다 */
  trustProxy?: boolean;
}

const DONOR_ROUTES = new Set([
  "POST /v1/contributions",
  "POST /v1/withdraw",
  "POST /v1/status",
  "POST /v1/profile",
  "GET /v1/me",
]);

export function createGateway(store: Store, opts: GatewayOptions = {}): NodeHttp.Server {
  let policy = opts.policy ?? DEFAULT_POLICY;
  const now = opts.now ?? (() => new Date());
  const logDir = opts.accessLogDir ?? store.directory;
  const ipLimiter = new RateLimiter(opts.rateLimit?.perIp ?? 300, 60_000);
  const donorLimiter = new RateLimiter(opts.rateLimit?.perDonor ?? 60, 60_000);

  const clientIp = (req: NodeHttp.IncomingMessage) => {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "")
      .split(",")[0]
      ?.trim();
    return (opts.trustProxy && forwarded) || req.socket.remoteAddress || "";
  };

  const writeAccessLog = (entry: Record<string, unknown>) => {
    const at = now();
    const file = NodePath.join(logDir, `access-${at.toISOString().slice(0, 7)}.jsonl`);
    try {
      NodeFS.appendFileSync(
        file,
        JSON.stringify({ at: at.toISOString(), ...entry }) + "\n",
        "utf8",
      );
    } catch {
      // 기록을 못 남겨도 요청은 처리한다.
    }
  };

  const server = NodeHttp.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    const isAdmin = url.pathname.startsWith("/v1/admin/");
    const ip = clientIp(req);
    res.on("finish", () =>
      // 기부자를 IP로 다시 이어 붙일 수 없게, 관리 요청에만 IP를 남긴다.
      writeAccessLog(
        isAdmin ? { route, status: res.statusCode, ip } : { route, status: res.statusCode },
      ),
    );
    try {
      const nowMs = now().getTime();
      const ipWait = ipLimiter.take(ip, nowMs);
      if (ipWait > 0) {
        return reply(res, 429, { error: "요청이 너무 많다" }, { "retry-after": String(ipWait) });
      }
      const donorKey = String(req.headers["x-donor-key"] ?? "");

      if (route === "GET /v1/policy") return reply(res, 200, policy);
      if (route === "GET /v1/versions") return reply(res, 200, store.versions());
      // 공개본은 받은 사람을 알 수 없으므로 회수 목록을 누구나 찾아볼 수 있게 둔다.
      const publicRecall = /^GET \/v1\/public\/recall\/([\w-]{1,80})$/.exec(route);
      if (publicRecall) {
        const found = store.publicRecall(publicRecall[1]!);
        return found ? reply(res, 200, found) : reply(res, 404, { error: "없는 공개용 버전" });
      }

      if (DONOR_ROUTES.has(route)) {
        if (donorKey.length < 16 || donorKey.length > 200) {
          return reply(res, 401, { error: "기부자 키가 없다" });
        }
        const donorWait = donorLimiter.take(
          NodeCrypto.createHash("sha256").update(donorKey).digest("hex"),
          nowMs,
        );
        if (donorWait > 0) {
          return reply(
            res,
            429,
            { error: "요청이 너무 많다" },
            { "retry-after": String(donorWait) },
          );
        }
      }
      if (route === "POST /v1/contributions") {
        const body = await readJson(req);
        if (!Array.isArray(body.records)) return reply(res, 400, { error: "records가 없다" });
        if (body.records.length > MAX_RECORDS_PER_REQUEST) {
          return reply(res, 413, { error: `한 번에 ${MAX_RECORDS_PER_REQUEST}개까지 받는다` });
        }
        return reply(res, 200, { results: store.receive(donorKey, body.records, policy, now()) });
      }
      if (route === "POST /v1/withdraw") {
        const body = await readJson(req);
        const ids = Array.isArray(body.recordIds)
          ? body.recordIds.filter((id): id is string => typeof id === "string")
          : "all";
        return reply(res, 200, { withdrawn: store.withdraw(donorKey, ids, now()) });
      }
      if (route === "POST /v1/status") {
        const body = await readJson(req);
        const ids = Array.isArray(body.recordIds)
          ? body.recordIds.filter((id): id is string => typeof id === "string")
          : [];
        if (ids.length > MAX_STATUS_IDS) {
          return reply(res, 413, { error: `한 번에 ${MAX_STATUS_IDS}개까지 묻는다` });
        }
        return reply(res, 200, { records: store.status(donorKey, ids) });
      }
      if (route === "POST /v1/profile") {
        store.setProfile(donorKey, (await readJson(req)).profile);
        return reply(res, 200, { saved: true });
      }
      if (route === "GET /v1/me") {
        return reply(res, 200, {
          ...store.summary(donorKey),
          profile: store.profile(donorKey) ?? null,
        });
      }

      if (isAdmin) {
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
        const purpose =
          body.purpose === "eval" || body.purpose === "public" ? body.purpose : "train";
        const graceDays =
          typeof body.graceDays === "number" && body.graceDays >= 0 ? body.graceDays : undefined;
        return reply(
          res,
          200,
          store.buildVersion(purpose, now(), graceDays === undefined ? {} : { graceDays }),
        );
      }
      if (route === "POST /v1/admin/terms") {
        const body = await readJson(req);
        if (typeof body.termsId !== "string" || !body.termsId) {
          return reply(res, 400, { error: "termsId가 없다" });
        }
        // 적지 않으면 이미 넘긴 것도 회수하는 쪽으로 본다.
        const keepDelivered = body.keepDelivered === true;
        return reply(res, 200, store.endTerms(body.termsId, { keepDelivered }, now()));
      }
      if (route === "POST /v1/admin/derived") {
        const body = (await readJson(req)) as unknown as DerivedInput;
        return reply(res, 200, store.addDerived(body, now()));
      }
      if (route === "GET /v1/admin/stats") return reply(res, 200, store.usageStats());
      if (route === "POST /v1/admin/policy") {
        policy = (await readJson(req)) as unknown as CollectionPolicy;
        return reply(res, 200, { changed: store.applyPolicy(policy, now()) });
      }
      if (route === "GET /v1/admin/deliveries") return reply(res, 200, store.deliveries());
      if (route === "POST /v1/admin/deliveries") {
        const body = await readJson(req);
        return reply(
          res,
          200,
          store.createDelivery(String(body.versionId ?? ""), String(body.recipient ?? ""), now()),
        );
      }
      const recall = /^GET \/v1\/admin\/deliveries\/([\w-]{1,80})\/recall$/.exec(route);
      if (recall) return reply(res, 200, store.recall(recall[1]!));
      return reply(res, 404, { error: "없는 경로" });
    } catch (e) {
      return reply(res, e instanceof HttpError ? e.status : 400, { error: (e as Error).message });
    }
  });
  // 느리게 보내는 연결이 서버를 붙잡지 못하게 한다.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return server;
}
