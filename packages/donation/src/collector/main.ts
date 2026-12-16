// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalConsole:off -- a standalone dev entry point prints its address.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 수집 서버 실행 (개발용, 파일 저장소). 실행: npm run collector
import * as NodePath from "node:path";
import { FileBackend } from "./fileBackend.ts";
import { createGateway, gatewayOptionsFromEnv, retentionDaysFromEnv } from "./gateway.ts";
import { Store } from "./store.ts";

const port = Number(process.env.PORT ?? 8787);
const dir = process.env.DONATION_SERVER_DATA ?? NodePath.join(process.cwd(), "server-data");
// 같은 PC에서는 COLLECTOR_OPEN=false로 닫지 않는 한 받는다.
const options = gatewayOptionsFromEnv(process.env, true);
const store = new Store(new FileBackend(dir));
await store.expire(new Date(), retentionDaysFromEnv(process.env));
createGateway(store, options).listen(port, "127.0.0.1", () => {
  console.log(`수집 서버(개발용): http://127.0.0.1:${port}  데이터: ${dir}`);
});
