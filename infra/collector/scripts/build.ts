// @effect-diagnostics nodeBuiltinImport:off -- a build script with no Effect runtime.
// @effect-diagnostics globalConsole:off -- a build script prints where it wrote.
// `vercel deploy`로 그대로 올릴 폴더(dist)를 만든다. 함수는 의존성까지 한 파일로 묶어, Vercel에서
// 이 저장소를 설치하지 않는다.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Esbuild from "esbuild";
import { EXPIRE_CRON_PATH } from "../src/app.ts";

const root = NodePath.join(import.meta.dirname, "..");
const out = NodePath.join(root, "dist");
const NODE_MAJOR = 22;

NodeFS.rmSync(out, { recursive: true, force: true });
await Esbuild.build({
  entryPoints: [NodePath.join(root, "src", "vercel.ts")],
  outfile: NodePath.join(out, "api", "index.js"),
  bundle: true,
  platform: "node",
  target: `node${NODE_MAJOR}`,
  format: "cjs",
  // pg가 있으면 쓰는 선택 모듈이다. 설치하지 않으므로 묶지 않는다.
  external: ["pg-native"],
});
const writeJson = (name: string, value: unknown) =>
  NodeFS.writeFileSync(NodePath.join(out, name), JSON.stringify(value, null, 2) + "\n", "utf8");
writeJson("package.json", {
  name: "collector",
  private: true,
  engines: { node: `${NODE_MAJOR}.x` },
});
writeJson("vercel.json", {
  $schema: "https://openapi.vercel.sh/vercel.json",
  regions: ["icn1"],
  functions: { "api/index.js": { maxDuration: 60 } },
  rewrites: [{ source: "/(.*)", destination: "/api" }],
  // 매일 03:00(한국 시간)에 보유 기간이 지난 글을 지운다. Vercel의 시각은 UTC다.
  crons: [{ path: EXPIRE_CRON_PATH, schedule: "0 18 * * *" }],
});
console.log(`배포 폴더: ${out}`);
