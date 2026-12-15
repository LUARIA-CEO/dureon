// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalConsole:off -- a command-line tool prints its result.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 납품 도구. 수집 서버를 멈춘 채 데이터 폴더에서 바로 쓴다.
//   node src/collector/deliver.ts <데이터 폴더> list | create <버전> <받는 곳> | recall <납품 id>
//     | publish <공개용 버전>

import { Store } from "./store.ts";

const [dir, command, ...args] = process.argv.slice(2);
if (!dir || !command) {
  console.error(
    "사용법: deliver.ts <데이터 폴더> list | create <버전> <받는 곳> | recall <납품 id> | publish <공개용 버전>",
  );
  process.exit(2);
}
const store = new Store(dir);
if (command === "list") {
  console.log(
    JSON.stringify(
      { versions: store.versions().map((v) => v.versionId), deliveries: store.deliveries() },
      null,
      2,
    ),
  );
} else if (command === "create" && args.length >= 2) {
  console.log(
    JSON.stringify(store.createDelivery(args[0]!, args.slice(1).join(" "), new Date()), null, 2),
  );
} else if (command === "recall" && args[0]) {
  console.log(JSON.stringify(store.recall(args[0]), null, 2));
} else if (command === "publish" && args[0]) {
  console.log(JSON.stringify(store.publish(args[0], new Date()), null, 2));
} else {
  console.error(`모르는 명령: ${command}`);
  process.exit(2);
}
