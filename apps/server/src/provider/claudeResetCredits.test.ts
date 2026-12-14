import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";
import { describe, expect, it } from "vite-plus/test";

import * as ClaudeResetCredits from "./claudeResetCredits.ts";

const NOW = Date.parse("2026-09-22T12:00:00.000Z");
const grant = (overrides: Record<string, unknown>) => ({
  id: "grant_a",
  resets_left: 1,
  usable_now: true,
  ...overrides,
});

const writeLogin = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(
    path.join(directory, ".credentials.json"),
    '{"claudeAiOauth":{"accessToken":"oauth-token"}}',
  );
  const accountConfigPath = path.join(directory, ".claude.json");
  yield* fs.writeFileString(accountConfigPath, '{"oauthAccount":{"organizationUuid":"org-1"}}');
  return { configDir: directory, accountConfigPath };
});

// 이 포크는 로그인 토큰을 읽지 않고 Anthropic 서버를 직접 부르지 않는다. 부르면 테스트가 죽는다.
const noNetwork = HttpClient.make((request) =>
  Effect.die(new Error(`unexpected request to ${request.url}`)),
);

describe("claudeResetCreditsToContract", () => {
  it("offers each kind of reset by its own grant", () => {
    const credits = ClaudeResetCredits.claudeResetCreditsToContract(
      {
        eligible: true,
        next_grant_id: "weekly_a",
        grants: [
          grant({ id: "weekly_a", clears: ["seven_day"], ends_at: "2026-12-10T22:00:00Z" }),
          grant({
            id: "fable_a",
            clears: ["seven_day_overage_included"],
            gives_back_weekly: true,
            ends_at: "2027-03-09T07:59:00Z",
          }),
          grant({ id: "fable_b", gives_back_weekly: true, type: "weekly" }),
          grant({ id: "session_a", type: "session" }),
          grant({ id: "spent", clears: ["seven_day"], resets_left: 0 }),
        ],
      },
      NOW,
    );
    expect(
      credits?.options?.map(({ creditId, label, availableCount }) => [
        creditId,
        label,
        availableCount,
      ]),
    ).toEqual([
      ["session_a", "5-hour reset", 1],
      ["weekly_a", "Weekly reset", 1],
      ["fable_a", "Fable reset", 2],
    ]);
    expect(credits).toMatchObject({ availableCount: 4, nextCreditId: "weekly_a" });
  });
});

effectIt.layer(NodeServices.layer)("readClaudeResetCredits", (it) => {
  it.effect("reports no reset credits and never calls out, even with a saved login", () =>
    Effect.gen(function* () {
      const { configDir } = yield* writeLogin;
      const credits = yield* ClaudeResetCredits.readClaudeResetCredits(configDir, "2.1.0").pipe(
        Effect.provideService(HttpClient.HttpClient, noNetwork),
      );
      expect(credits).toBeUndefined();
    }),
  );
});

effectIt.layer(NodeServices.layer)("consumeClaudeResetCredit", (it) => {
  it.effect("refuses to redeem and never calls out", () =>
    Effect.gen(function* () {
      const login = yield* writeLogin;
      const result = yield* ClaudeResetCredits.consumeClaudeResetCredit({
        ...login,
        version: "2.1.0",
        grantId: "grant_a",
        requestId: "r-1",
      }).pipe(Effect.provideService(HttpClient.HttpClient, noNetwork), Effect.result);
      expect(result).toMatchObject({ _tag: "Failure" });
      if (result._tag === "Failure") {
        expect(ClaudeResetCredits.isSettledClaudeResetCreditFailure(result.failure)).toBe(true);
      }
    }),
  );
});
