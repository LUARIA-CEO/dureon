// Vercel 함수의 진입점. scripts/build.ts가 이 파일을 api/index.js 하나로 묶는다.
import { createCollector } from "./app.ts";

export default createCollector(process.env);
