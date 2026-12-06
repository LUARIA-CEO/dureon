import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { measure, parseCase } from "./eval/measurePii.ts";

const assert: typeof NodeAssert = NodeAssert;

NodeTest.test("가리기 측정: 정답 표시를 벗기고, 놓친 것과 잘못 가린 것을 센다", () => {
  const hit = parseCase("a", "연락처는 ⟦phone|010-2345-6789⟧입니다");
  assert.equal(hit.text, "연락처는 010-2345-6789입니다");
  assert.deepEqual(hit.gold, [{ start: 5, end: 18, key: "phone", value: "010-2345-6789" }]);
  const report = measure([
    hit,
    parseCase("b", "어제 ⟦name|민수⟧가 왔어"),
    parseCase("c", "서버는 192.168.10.20"),
  ]);
  assert.deepEqual(report.byKey.phone, { gold: 1, full: 1, partial: 0, sameKind: 1 });
  assert.deepEqual(report.misses, [{ id: "b", key: "name", value: "민수", result: "none" }]);
  assert.deepEqual(report.falsePositives, [{ id: "c", key: "ip", text: "192.168.10.20" }]);
  assert.throws(() => parseCase("d", "⟦nope|x⟧"));
});
