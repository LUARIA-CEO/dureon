// @effect-diagnostics nodeBuiltinImport:off -- a test helper with no Effect runtime.
// 시험용 Postgres. 프로세스 안에서 도는 PGlite를 소켓으로 열어, 운영에서 쓰는 pg 드라이버로 붙는다.
// 한 번에 연결 하나만 받으므로 풀의 크기를 1로 둔다.
import * as NodeNet from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = NodeNet.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as NodeNet.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

export async function startPglite(): Promise<{ url: string; stop(): Promise<void> }> {
  const db = await PGlite.create();
  const port = await freePort();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
  await server.start();
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    stop: async () => {
      await server.stop();
      await db.close();
    },
  };
}
