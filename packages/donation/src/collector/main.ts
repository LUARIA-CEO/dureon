// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalConsole:off -- a standalone dev entry point prints its address.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버 실행 (개발용). 실행: npm run server
import * as NodePath from "node:path";
import { createGateway } from "./gateway.ts";
import { Store } from "./store.ts";

const port = Number(process.env.PORT ?? 8787);
const dir = process.env.DONATION_SERVER_DATA ?? NodePath.join(process.cwd(), "server-data");
// 관리용 경로는 DONATION_ADMIN_TOKEN(16자 이상)을 준 때만 열린다.
const adminToken = process.env.DONATION_ADMIN_TOKEN;
createGateway(new Store(dir), adminToken ? { adminToken } : {}).listen(port, "127.0.0.1", () => {
  console.log(`수집 서버(개발용): http://127.0.0.1:${port}  데이터: ${dir}`);
});
