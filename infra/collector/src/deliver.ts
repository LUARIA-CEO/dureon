// @effect-diagnostics globalConsole:off -- a command-line tool prints its result.
// 납품 도구 (Postgres 저장소). 서버리스 함수에는 파일을 둘 곳이 없어, 운영자의 컴퓨터에서 돌린다.
//   DATABASE_URL=... node src/deliver.ts <파일을 둘 폴더> list | create <버전> <받는 곳>
//     | recall <납품 id> | publish <공개용 버전>

import { DELIVER_USAGE, runDeliverCommand } from "@t3tools/donation/collector/deliverCommand";
import { Store } from "@t3tools/donation/collector/store";
import { poolFromEnv, PostgresBackend } from "./postgres.ts";

const [releaseDir, command, ...args] = process.argv.slice(2);
if (!releaseDir || !command) {
  console.error(`사용법: deliver.ts <파일을 둘 폴더> ${DELIVER_USAGE}`);
  process.exit(2);
}
const pool = poolFromEnv(process.env);
try {
  const store = new Store(new PostgresBackend(pool, { releaseDir }));
  const result = await runDeliverCommand(store, command, args);
  if (result === undefined) {
    console.error(`모르는 명령: ${command}`);
    process.exitCode = 2;
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
} finally {
  await pool.end();
}
