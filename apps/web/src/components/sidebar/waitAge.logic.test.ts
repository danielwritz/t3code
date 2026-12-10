import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  formatWaitAge,
  lastRunDurationMs,
  resolveWaitFacts,
  resolveWaitPhase,
  waitAgeOf,
  waitMsAt,
  waitTone,
  WAIT_TONE_TEXT_CLASS_NAME,
  type WaitAgeInput,
  type WaitAgeThread,
} from "./waitAge.logic";

const MINUTE = 60_000;
const COMPLETED_AT = "2026-12-10T15:00:00.000Z";
const COMPLETED_MS = Date.parse(COMPLETED_AT);

function thread(overrides: Partial<WaitAgeThread> = {}): WaitAgeThread {
  return {
    environmentId: "environment-1" as WaitAgeThread["environmentId"],
    latestRun: {
      runId: "run-1" as never,
      status: "completed",
      requestedAt: "2026-12-10T14:41:30.000Z",
      startedAt: "2026-12-10T14:42:00.000Z",
      completedAt: COMPLETED_AT,
      assistantMessageId: null,
    },
    runtime: null,
    updatedAt: "2026-12-10T15:00:05.000Z",
    pendingUserInputAt: null,
    ...overrides,
  };
}

function input(overrides: Partial<WaitAgeInput> = {}): WaitAgeInput {
  return {
    thread: thread(),
    status: "ready",
    isUnread: true,
    wokeAt: null,
    variantAction: "settle",
    pendingSync: false,
    ...overrides,
  };
}

describe("formatWaitAge", () => {
  it("writes compact ages", () => {
    expect(formatWaitAge(0)).toBe("<1m");
    expect(formatWaitAge(59_999)).toBe("<1m");
    expect(formatWaitAge(2 * MINUTE)).toBe("2m");
    expect(formatWaitAge(14 * MINUTE + 59_000)).toBe("14m");
    expect(formatWaitAge(60 * MINUTE)).toBe("1h");
    expect(formatWaitAge(85 * MINUTE)).toBe("1h 25m");
    expect(formatWaitAge(23 * 60 * MINUTE + 59 * MINUTE)).toBe("23h 59m");
    expect(formatWaitAge(2 * 24 * 60 * MINUTE + 5 * 60 * MINUTE)).toBe("2d");
  });

  it("writes nothing for a negative or unknown duration", () => {
    expect(formatWaitAge(-1)).toBe("");
    expect(formatWaitAge(Number.NaN)).toBe("");
    expect(formatWaitAge(Number.POSITIVE_INFINITY)).toBe("");
  });
});

describe("waitTone", () => {
  it("stays quiet under 15 minutes, warms to the hour, then turns hot", () => {
    expect(waitTone(0)).toBe("quiet");
    expect(waitTone(14 * MINUTE + 59_999)).toBe("quiet");
    expect(waitTone(15 * MINUTE)).toBe("warm");
    expect(waitTone(59 * MINUTE + 59_999)).toBe("warm");
    expect(waitTone(60 * MINUTE)).toBe("hot");
    expect(waitTone(3 * 24 * 60 * MINUTE)).toBe("hot");
  });

  it("uses only T3's own text tokens", () => {
    expect(WAIT_TONE_TEXT_CLASS_NAME).toEqual({
      quiet: "text-secondary-label",
      warm: "text-warning-foreground/85",
      hot: "text-error-foreground/85",
    });
  });
});

describe("waitMsAt", () => {
  it("measures from the wait's start and hides a start in the future", () => {
    expect(waitMsAt(COMPLETED_MS, COMPLETED_MS + 6 * MINUTE)).toBe(6 * MINUTE);
    // The minute clock floors, so a wait from this minute reads as zero, not as nothing.
    expect(waitMsAt(COMPLETED_MS, COMPLETED_MS - 30_000)).toBe(0);
    expect(waitMsAt(COMPLETED_MS, COMPLETED_MS - 2 * MINUTE)).toBeNull();
    expect(waitMsAt(Number.NaN, COMPLETED_MS)).toBeNull();
  });
});

describe("resolveWaitPhase", () => {
  it("leaves out every state where the user is not the one waited on", () => {
    for (const status of [
      "working",
      "preparing",
      "waiting",
      "connecting",
      "reconnecting",
      "offline",
    ] as const) {
      expect(resolveWaitPhase(input({ status }))).toBeNull();
    }
  });

  it("leaves out snoozed, settled and pending-sync rows", () => {
    expect(resolveWaitPhase(input({ variantAction: "unsnooze" }))).toBeNull();
    expect(resolveWaitPhase(input({ variantAction: "unsettle" }))).toBeNull();
    expect(resolveWaitPhase(input({ pendingSync: true }))).toBeNull();
  });

  it("follows the row's own status order", () => {
    expect(resolveWaitPhase(input({ status: "approval", wokeAt: COMPLETED_AT }))).toBe("approval");
    expect(resolveWaitPhase(input({ status: "input" }))).toBe("input");
    expect(resolveWaitPhase(input({ status: "request" }))).toBe("request");
    expect(resolveWaitPhase(input({ status: "limited" }))).toBe("limited");
    expect(resolveWaitPhase(input({ status: "failed" }))).toBe("failed");
    expect(resolveWaitPhase(input({ wokeAt: COMPLETED_AT }))).toBe("woke");
    expect(resolveWaitPhase(input())).toBe("done");
    expect(resolveWaitPhase(input({ isUnread: false }))).toBe("idle");
  });
});

describe("resolveWaitFacts", () => {
  it("dates Done and idle threads from the run that ended", () => {
    expect(resolveWaitFacts(input())?.sinceMs).toBe(COMPLETED_MS);
    expect(resolveWaitFacts(input({ isUnread: false }))?.sinceMs).toBe(COMPLETED_MS);
  });

  it("shows nothing for a thread that never ran", () => {
    expect(resolveWaitFacts(input({ thread: thread({ latestRun: null }), isUnread: false }))).toBe(
      null,
    );
  });

  it("dates a woken thread from its wake", () => {
    const wokeAt = "2026-12-10T16:00:00.000Z";
    expect(resolveWaitFacts(input({ wokeAt }))).toMatchObject({
      phase: "woke",
      sinceMs: Date.parse(wokeAt),
    });
  });

  it("dates a question from when it was asked", () => {
    const askedAt = "2026-12-10T15:10:00.000Z";
    expect(
      resolveWaitFacts(
        input({
          status: "input",
          thread: thread({ pendingUserInputAt: askedAt, latestRun: null }),
        }),
      ),
    ).toEqual({ phase: "input", sinceMs: Date.parse(askedAt), lastRunMs: null });
  });

  it("dates an approval from its pending request, else from the thread's last change", () => {
    const requestedAt = "2026-12-10T15:20:00.000Z";
    const withRequest = thread({
      source: {
        pendingRuntimeRequest: {
          kind: "approval",
          createdAt: DateTime.makeUnsafe(requestedAt),
        },
      },
    });
    expect(resolveWaitFacts(input({ status: "approval", thread: withRequest }))?.sinceMs).toBe(
      Date.parse(requestedAt),
    );
    expect(resolveWaitFacts(input({ status: "approval" }))?.sinceMs).toBe(
      Date.parse("2026-12-10T15:00:05.000Z"),
    );
  });

  it("passes the woken flag through only while the row shows Woke", () => {
    const row = { thread: thread(), status: "ready" as const, isUnread: true, pendingSync: false };
    const props = { wokeAt: COMPLETED_AT, variantAction: "settle" as const };
    expect(waitAgeOf({ ...row, isWoke: true, props }).wokeAt).toBe(COMPLETED_AT);
    expect(waitAgeOf({ ...row, isWoke: false, props }).wokeAt).toBeNull();
  });
});

describe("lastRunDurationMs", () => {
  it("measures the last run from its start to its end", () => {
    expect(lastRunDurationMs(thread().latestRun)).toBe(18 * MINUTE);
  });

  it("falls back to when the run was requested", () => {
    const run = { ...thread().latestRun!, startedAt: null };
    expect(lastRunDurationMs(run)).toBe(18 * MINUTE + 30_000);
  });

  it("omits the run when a timestamp is missing, open or out of order", () => {
    const run = thread().latestRun!;
    expect(lastRunDurationMs(null)).toBeNull();
    expect(lastRunDurationMs({ ...run, startedAt: null, requestedAt: null })).toBeNull();
    expect(lastRunDurationMs({ ...run, completedAt: null })).toBeNull();
    expect(lastRunDurationMs({ ...run, startedAt: "2026-12-10T15:30:00.000Z" })).toBeNull();
  });
});
