// @effect-diagnostics globalConsole:off -- a command-line tool prints its result.
// 표와 색인을 만든다. 이미 있으면 그대로 둔다. 실행: DATABASE_URL=... node src/createSchema.ts
import { ensureSchema, poolFromEnv, TABLES } from "./postgres.ts";

const pool = poolFromEnv(process.env);
try {
  await ensureSchema(pool);
  console.log(`표를 확인했다: ${TABLES.join(", ")}`);
} finally {
  await pool.end();
}
