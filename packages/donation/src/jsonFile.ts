// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// 기기에 두는 작은 JSON 파일을 읽고 쓴다.
// 쓰는 도중 꺼져도 반쯤 쓴 파일이 남지 않게 임시 파일에 쓴 뒤 이름을 바꾼다.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** 파일이 없으면 undefined. 읽을 수 없게 깨졌으면 옆으로 치워 두고 undefined. */
export function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    try {
      NodeFS.renameSync(path, `${path}.corrupt-${process.pid}-${NodeFS.statSync(path).mtimeMs}`);
    } catch {
      // 치우지 못해도 다음 쓰기가 덮어쓴다.
    }
    return undefined;
  }
}

export function writeJsonFile(path: string, value: unknown): void {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  NodeFS.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  NodeFS.renameSync(temp, path);
}
