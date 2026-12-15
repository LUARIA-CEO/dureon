// @effect-diagnostics globalConsole:off -- a command-line tool prints its result.
// 납품 도구 (파일 저장소). 수집 서버를 멈춘 채 데이터 폴더에서 바로 쓴다.
//   node src/collector/deliver.ts <데이터 폴더> list | create <버전> <받는 곳> | recall <납품 id>
//     | publish <공개용 버전>

import { DELIVER_USAGE, runDeliverCommand } from "./deliverCommand.ts";
import { FileBackend } from "./fileBackend.ts";
import { Store } from "./store.ts";

const [dir, command, ...args] = process.argv.slice(2);
if (!dir || !command) {
  console.error(`사용법: deliver.ts <데이터 폴더> ${DELIVER_USAGE}`);
  process.exit(2);
}
const result = await runDeliverCommand(new Store(new FileBackend(dir)), command, args);
if (result === undefined) {
  console.error(`모르는 명령: ${command}`);
  process.exit(2);
}
console.log(JSON.stringify(result, null, 2));
