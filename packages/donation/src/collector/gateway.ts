// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics extendsNativeError:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalConsole:off -- an unexpected failure is reported to the operator's log.
// 수집 게이트웨이 (참조 구현). 관리용 경로(/v1/admin/*)는 관리 토큰을 준 때만 열린다.
// 접근 기록에 기부자 요청은 IP·키·본문 없이 시각·경로·결과만 남긴다.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import type { CollectionPolicy } from "../policy.ts";
import { DEFAULT_POLICY } from "../policy.ts";
import { InputError } from "./storage.ts";
import type { DerivedInput, Store } from "./store.ts";

const MAX_BODY = 1024 * 1024;
const MAX_RECORDS_PER_REQUEST = 200;
const MAX_STATUS_IDS = 500;
const MAX_LOGGED_ROUTE = 200;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * 본문을 data·end 이벤트로 읽는다. 요청 객체를 감싸 본문을 다시 흘려주는 서버리스 실행 환경에서도
 * 같은 방식으로 읽힌다.
 */
function readBody(req: NodeHttp.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) reject(new HttpError(413, "본문이 너무 크다"));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => reject(new HttpError(400, "본문을 읽을 수 없다")));
  });
}

async function readJson(req: NodeHttp.IncomingMessage): Promise<Record<string, unknown>> {
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
    throw new HttpError(413, "본문이 너무 크다");
  }
  const text = await readBody(req);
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

interface Reply {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({
  status,
  body,
  headers,
});

/**
 * 고정 창 요청 수 제한. 이 프로세스의 메모리에만 둔다. 서버리스에서는 인스턴스마다 따로 세므로
 * 대강 막는 정도다. 주소는 어디에도 저장하지 않는다.
 */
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
  /** 관리자가 정책 표를 바꿔 넣기 전까지 쓰는 표 */
  policy?: CollectionPolicy;
  now?: () => Date;
  adminToken?: string;
  /** 1분에 받는 요청 수. IP마다, 그리고 기부자 키마다 센다 */
  rateLimit?: { perIp?: number; perDonor?: number };
  /** 앞단 프록시가 붙인 x-forwarded-for의 첫 주소를 IP로 쓴다 */
  trustProxy?: boolean;
  /** false이면 새 레코드와 속성을 받지 않는다. 철회·조회·관리 경로는 그대로 열려 있다 */
  receiving?: boolean;
  /** 앞단이 x-vercel-ip-country를 붙인 기부자 요청 가운데 받는 나라. 기본은 KR */
  allowedCountries?: readonly string[];
}

/**
 * 실행 환경 변수에서 읽는 설정. COLLECTOR_OPEN을 적지 않았을 때 받을지는 실행하는 쪽이 정한다.
 * 같은 PC의 서버는 열어 두고, 배포한 서버는 닫아 둔다.
 */
export function gatewayOptionsFromEnv(
  env: Record<string, string | undefined>,
  receivingByDefault: boolean,
): GatewayOptions {
  const open = env.COLLECTOR_OPEN;
  return {
    // 관리용 경로는 DONATION_ADMIN_TOKEN(16자 이상)을 준 때만 열린다.
    ...(env.DONATION_ADMIN_TOKEN ? { adminToken: env.DONATION_ADMIN_TOKEN } : {}),
    receiving: open === "true" || (receivingByDefault && open !== "false"),
    allowedCountries: (env.COLLECTOR_ALLOWED_COUNTRIES ?? "KR")
      .split(",")
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean),
  };
}

/** 받은 글을 두는 날수. 처리방침에 적은 보유 기간과 같아야 한다. 기본은 3년이다. */
export function retentionDaysFromEnv(env: Record<string, string | undefined>): number {
  const days = Number(env.COLLECTOR_RETENTION_DAYS);
  return Number.isInteger(days) && days > 0 ? days : 1095;
}

const DONOR_ROUTES = new Set([
  "POST /v1/contributions",
  "POST /v1/withdraw",
  "POST /v1/status",
  "POST /v1/profile",
  "GET /v1/me",
]);
const RECEIVING_ROUTES = new Set(["POST /v1/contributions", "POST /v1/profile"]);

/** 요청 하나를 처리하는 함수. 같은 PC의 HTTP 서버와 서버리스 함수가 함께 쓴다. */
export function createHandler(
  store: Store,
  opts: GatewayOptions = {},
): (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => Promise<void> {
  const fallbackPolicy = opts.policy ?? DEFAULT_POLICY;
  const now = opts.now ?? (() => new Date());
  const ipLimiter = new RateLimiter(opts.rateLimit?.perIp ?? 300, 60_000);
  const donorLimiter = new RateLimiter(opts.rateLimit?.perDonor ?? 60, 60_000);
  const allowedCountries = opts.allowedCountries ?? ["KR"];

  const clientIp = (req: NodeHttp.IncomingMessage) => {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "")
      .split(",")[0]
      ?.trim();
    return (opts.trustProxy && forwarded) || req.socket.remoteAddress || "";
  };

  const answer = async (
    req: NodeHttp.IncomingMessage,
    route: string,
    isAdmin: boolean,
    ip: string,
  ): Promise<Reply> => {
    const nowMs = now().getTime();
    const ipWait = ipLimiter.take(ip, nowMs);
    if (ipWait > 0) {
      return reply(429, { error: "요청이 너무 많다" }, { "retry-after": String(ipWait) });
    }
    const donorKey = String(req.headers["x-donor-key"] ?? "");

    if (route === "GET /v1/policy") {
      return reply(200, await store.read(async (s) => (await s.policy()) ?? fallbackPolicy));
    }
    if (route === "GET /v1/versions") return reply(200, await store.versions());
    // 공개본은 받은 사람을 알 수 없으므로 회수 목록을 누구나 찾아볼 수 있게 둔다.
    const publicRecall = /^GET \/v1\/public\/recall\/([\w-]{1,80})$/.exec(route);
    if (publicRecall) {
      const found = await store.publicRecall(publicRecall[1]!);
      return found ? reply(200, found) : reply(404, { error: "없는 공개용 버전" });
    }

    if (DONOR_ROUTES.has(route)) {
      // 나라 표시는 앞단이 붙인다. 같은 PC에서 돌릴 때처럼 표시가 없으면 가리지 않는다.
      const country = req.headers["x-vercel-ip-country"];
      if (country !== undefined && !allowedCountries.includes(String(country).toUpperCase())) {
        return reply(403, { error: "대한민국 밖에서 온 요청은 받지 않는다" });
      }
      if (donorKey.length < 16 || donorKey.length > 200) {
        return reply(401, { error: "기부자 키가 없다" });
      }
      const donorWait = donorLimiter.take(
        NodeCrypto.createHash("sha256").update(donorKey).digest("hex"),
        nowMs,
      );
      if (donorWait > 0) {
        return reply(429, { error: "요청이 너무 많다" }, { "retry-after": String(donorWait) });
      }
      if (opts.receiving === false && RECEIVING_ROUTES.has(route)) {
        return reply(503, { error: "수집 서버가 아직 기부를 받지 않는다" });
      }
    }
    if (route === "POST /v1/contributions") {
      const { records } = await readJson(req);
      if (!Array.isArray(records)) return reply(400, { error: "records가 없다" });
      if (records.length > MAX_RECORDS_PER_REQUEST) {
        return reply(413, { error: `한 번에 ${MAX_RECORDS_PER_REQUEST}개까지 받는다` });
      }
      // 정책 표는 받는 트랜잭션 안에서 읽는다. 표를 바꾸는 요청과 엇갈려도 낡은 표로 받지 않는다.
      const results = await store.write(async (s) =>
        s.receive(donorKey, records, (await s.policy()) ?? fallbackPolicy, now()),
      );
      return reply(200, { results });
    }
    if (route === "POST /v1/withdraw") {
      const body = await readJson(req);
      const ids = Array.isArray(body.recordIds)
        ? body.recordIds.filter((id): id is string => typeof id === "string")
        : "all";
      return reply(200, { withdrawn: await store.withdraw(donorKey, ids, now()) });
    }
    if (route === "POST /v1/status") {
      const body = await readJson(req);
      const ids = Array.isArray(body.recordIds)
        ? body.recordIds.filter((id): id is string => typeof id === "string")
        : [];
      if (ids.length > MAX_STATUS_IDS) {
        return reply(413, { error: `한 번에 ${MAX_STATUS_IDS}개까지 묻는다` });
      }
      return reply(200, { records: await store.status(donorKey, ids) });
    }
    if (route === "POST /v1/profile") {
      await store.setProfile(donorKey, (await readJson(req)).profile);
      return reply(200, { saved: true });
    }
    if (route === "GET /v1/me") {
      const me = await store.read(async (s) => ({
        ...(await s.summary(donorKey)),
        profile: (await s.profile(donorKey)) ?? null,
      }));
      return reply(200, me);
    }

    if (isAdmin) {
      const given = Buffer.from(String(req.headers["x-admin-token"] ?? ""));
      const wanted = Buffer.from(opts.adminToken ?? "");
      const allowed =
        wanted.length >= 16 &&
        given.length === wanted.length &&
        NodeCrypto.timingSafeEqual(given, wanted);
      if (!allowed) return reply(403, { error: "관리 토큰이 없다" });
    }
    if (route === "POST /v1/admin/versions") {
      const body = await readJson(req);
      const purpose = body.purpose === "eval" || body.purpose === "public" ? body.purpose : "train";
      const graceDays =
        typeof body.graceDays === "number" && body.graceDays >= 0 ? body.graceDays : undefined;
      return reply(
        200,
        await store.buildVersion(purpose, now(), graceDays === undefined ? {} : { graceDays }),
      );
    }
    if (route === "POST /v1/admin/terms") {
      const body = await readJson(req);
      if (typeof body.termsId !== "string" || !body.termsId) {
        return reply(400, { error: "termsId가 없다" });
      }
      // 적지 않으면 이미 넘긴 것도 회수하는 쪽으로 본다.
      const keepDelivered = body.keepDelivered === true;
      return reply(200, await store.endTerms(body.termsId, { keepDelivered }, now()));
    }
    if (route === "POST /v1/admin/derived") {
      const body = (await readJson(req)) as unknown as DerivedInput;
      return reply(200, await store.addDerived(body, now()));
    }
    if (route === "GET /v1/admin/stats") return reply(200, await store.usageStats());
    if (route === "POST /v1/admin/policy") {
      const policy = (await readJson(req)) as unknown as CollectionPolicy;
      const changed = await store.write(async (s) => {
        await s.setPolicy(policy);
        return s.applyPolicy(policy, now());
      });
      return reply(200, { changed });
    }
    if (route === "GET /v1/admin/deliveries") return reply(200, await store.deliveries());
    if (route === "POST /v1/admin/deliveries") {
      const body = await readJson(req);
      return reply(
        200,
        await store.createDelivery(
          String(body.versionId ?? ""),
          String(body.recipient ?? ""),
          now(),
        ),
      );
    }
    const recall = /^GET \/v1\/admin\/deliveries\/([\w-]{1,80})\/recall$/.exec(route);
    if (recall) return reply(200, await store.recall(recall[1]!));
    return reply(404, { error: "없는 경로" });
  };

  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    const isAdmin = url.pathname.startsWith("/v1/admin/");
    const ip = clientIp(req);
    let out: Reply;
    try {
      out = await answer(req, route, isAdmin, ip);
    } catch (e) {
      if (e instanceof HttpError) out = reply(e.status, { error: e.message });
      else if (e instanceof InputError) out = reply(400, { error: e.message });
      else {
        // 오류 글에는 저장하려던 내용이 섞일 수 있어 종류와 코드만 적는다.
        const { name, code } = e as { name?: unknown; code?: unknown };
        console.error("수집 서버 오류:", route.slice(0, MAX_LOGGED_ROUTE), name, code);
        out = reply(500, { error: "서버에서 처리하지 못했다" });
      }
    }
    // 응답을 보내면 서버리스 함수가 멈출 수 있어 접근 기록을 먼저 남긴다.
    await store.logAccess({
      at: now().toISOString(),
      route,
      status: out.status,
      // 기부자를 IP로 다시 이어 붙일 수 없게, 관리 요청에만 IP를 남긴다.
      ...(isAdmin ? { ip } : {}),
    });
    res.writeHead(out.status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...out.headers,
    });
    res.end(JSON.stringify(out.body));
  };
}

export function createGateway(store: Store, opts: GatewayOptions = {}): NodeHttp.Server {
  const server = NodeHttp.createServer(createHandler(store, opts));
  // 느리게 보내는 연결이 서버를 붙잡지 못하게 한다.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return server;
}
