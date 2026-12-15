// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 납품 도구의 명령. 파일 저장소용 도구와 Postgres 저장소용 도구가 함께 쓴다.
//   list | create <버전> <받는 곳> | recall <납품 id> | publish <공개용 버전>

import type { Store } from "./store.ts";

export const DELIVER_USAGE =
  "list | create <버전> <받는 곳> | recall <납품 id> | publish <공개용 버전>";

/** 명령 하나를 돌려 화면에 보일 결과를 돌려준다. 모르는 명령이면 undefined. */
export async function runDeliverCommand(
  store: Store,
  command: string | undefined,
  args: readonly string[],
): Promise<unknown> {
  if (command === "list") {
    const versions = (await store.versions()).map((v) => v.versionId);
    return { versions, deliveries: await store.deliveries() };
  }
  if (command === "create" && args.length >= 2) {
    return store.createDelivery(args[0]!, args.slice(1).join(" "), new Date());
  }
  if (command === "recall" && args[0]) return store.recall(args[0]);
  if (command === "publish" && args[0]) return store.publish(args[0], new Date());
  return undefined;
}
