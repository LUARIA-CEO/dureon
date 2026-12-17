// @effect-diagnostics nodeBuiltinImport:off -- the test drives plain Node APIs.
// @effect-diagnostics globalFetch:off -- the test drives the plain HTTP collector like any client would.
import * as NodeAssert from "node:assert/strict";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeTest from "node:test";
import { createCollector } from "./app.ts";
import { startPglite } from "./pgliteServer.ts";

const assert: typeof NodeAssert = NodeAssert;
const ADMIN = { "x-admin-token": "admin-token-0123456789" };
const MINE = { "x-donor-key": "donor-key-0123456789abcdef" };

async function deploy(env: Record<string, string | undefined>) {
  const server = NodeHttp.createServer(createCollector(env));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  const call = async (path: string, headers: Record<string, string>, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { call, close: () => server.close() };
}

NodeTest.test(
  "배포한 함수는 처음 불릴 때 표를 만들고, 열기 전에는 새 기부를 받지 않으며, 나라 밖 요청을 막는다",
  async () => {
    const database = await startPglite();
    const env = { DATABASE_URL: database.url, DONATION_ADMIN_TOKEN: ADMIN["x-admin-token"] };
    const { call, close } = await deploy(env);
    try {
      assert.equal((await call("/v1/me", MINE)).status, 200);
      const sent = await call("/v1/contributions", MINE, { records: [] });
      assert.equal(sent.status, 503);
      assert.equal(typeof sent.body.error, "string");
      assert.equal((await call("/v1/withdraw", MINE, {})).status, 200);
      assert.equal((await call("/v1/me", { ...MINE, "x-vercel-ip-country": "US" })).status, 403);
      assert.equal((await call("/v1/me", { ...MINE, "x-vercel-ip-country": "KR" })).status, 200);
      assert.equal((await call("/v1/admin/deliveries", ADMIN)).status, 200);
      assert.equal((await call("/v1/admin/deliveries", {})).status, 403);
    } finally {
      close();
      await database.stop();
    }
  },
);

NodeTest.test("COLLECTOR_OPEN=true로 연 함수는 기부를 받는다", async () => {
  const database = await startPglite();
  const { call, close } = await deploy({ POSTGRES_URL: database.url, COLLECTOR_OPEN: "true" });
  try {
    assert.deepEqual((await call("/v1/contributions", MINE, { records: [] })).body, {
      results: [],
    });
  } finally {
    close();
    await database.stop();
  }
});

NodeTest.test("예약 요청은 CRON_SECRET을 아는 쪽만 부를 수 있다", async () => {
  const database = await startPglite();
  const secret = "cron-secret-0123456789";
  const { call, close } = await deploy({ DATABASE_URL: database.url, CRON_SECRET: secret });
  try {
    assert.equal((await call("/v1/cron/expire", {})).status, 403);
    assert.equal((await call("/v1/cron/expire", { authorization: "Bearer wrong" })).status, 403);
    assert.deepEqual(await call("/v1/cron/expire", { authorization: `Bearer ${secret}` }), {
      status: 200,
      body: { expired: 0 },
    });
  } finally {
    close();
    await database.stop();
  }
});

NodeTest.test("데이터베이스 주소가 없으면 함수는 죽지 않고 받을 수 없다고 답한다", async () => {
  const { call, close } = await deploy({});
  try {
    const answer = await call("/v1/me", MINE);
    assert.equal(answer.status, 503);
    assert.equal(typeof answer.body.error, "string");
  } finally {
    close();
  }
});
