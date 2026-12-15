import { describe, expect, it } from "vite-plus/test";

import {
  busyDeltaMs,
  replayVersion,
  scoreVoiceReplay,
  type ReplayAttempt,
  type ReplayEvent,
  type ReplayRun,
} from "../../test/voiceReplay";

const origin = {
  attemptId: "private-attempt",
  callId: "private-call",
  destination: "private-thread",
  workId: "private-work",
};

const attempt: ReplayAttempt = {
  ...origin,
  cold: true,
  measures: ["audible", "useful", "acceptance", "stateChange", "navigation", "callSwitch"],
};

function event(kind: ReplayEvent["kind"], atMs: number): ReplayEvent {
  return { ...origin, kind, atMs };
}

function trace(events: ReplayEvent[], attempts: ReplayAttempt[] = [attempt]): ReplayRun {
  return {
    version: replayVersion,
    build: 6275,
    clock: "monotonic-ms",
    evidence: "desktop",
    workers: "controlled",
    backgroundWorkers: 0,
    attempts,
    events,
  };
}

describe("voice replay evidence", () => {
  it("keeps the detection delay, missing turns and distinct action and playback boundaries", () => {
    const run = trace(
      [
        event("lastVoiced", 100),
        event("vadEnd", 400),
        event("chime", 410),
        event("packet", 420),
        event("stubPlay", 430),
        event("renderedAck", 450),
        event("audibleAck", 500),
        event("receipt", 600),
        event("state-changed", 700),
        event("navigationVisible", 750),
        event("callActive", 850),
        event("audibleAnswer", 900),
      ],
      [attempt, { ...attempt, cold: false, attemptId: "missing" }],
    );
    const score = scoreVoiceReplay(run);
    expect(score.metrics.audible).toMatchObject({
      eligible: 2,
      observed: 1,
      missed: 1,
      reasons: { noInput: 1 },
      cold: { observed: 1, medianMs: 400 },
    });
    expect(score.metrics.useful?.p95Ms).toBe(800);
    expect(score.metrics.acceptance?.worstMs).toBe(500);
    expect(score.metrics.stateChange?.medianMs).toBe(600);
    expect(score.metrics.navigation?.medianMs).toBe(650);
    expect(score.metrics.callSwitch?.medianMs).toBe(750);
    expect(JSON.stringify(score)).not.toContain("private-");
    expect(() => scoreVoiceReplay({ ...run, evidence: "rendered" })).toThrow();
    expect(() => scoreVoiceReplay({ ...run, clock: "virtual-ms" })).toThrow();
    expect(() => scoreVoiceReplay(trace([event("lastVoiced", 10), event("receipt", 9)]))).toThrow();
  });

  it("requires the opening words after interruption and waits for a free call after readiness", () => {
    const request: ReplayAttempt = { ...attempt, measures: ["interrupt", "update"] };
    const events = [
      event("speechStart", 100),
      event("outputStopped", 290),
      event("lastVoiced", 600),
      event("callFree", 700),
      event("callBusy", 800),
      event("result-ready", 900),
      event("callFree", 1500),
      event("audibleUpdate", 1800),
    ];
    const partial = scoreVoiceReplay(trace(events, [request]));
    expect(partial.metrics.interrupt?.missed).toBe(1);
    expect(partial.metrics.update?.medianMs).toBe(300);
    const complete = scoreVoiceReplay(
      trace([...events, event("firstWordsPreserved", 1900)], [request]),
    );
    expect(complete.metrics.interrupt?.medianMs).toBe(190);
    const free = events.filter((e) => e.kind !== "callBusy");
    expect(scoreVoiceReplay(trace(free, [request])).metrics.update?.medianMs).toBe(900);
  });

  it("rejects a fast answer for the wrong call, recovery on retry and duplicate completion", () => {
    const score = scoreVoiceReplay(
      trace(
        [
          event("lastVoiced", 100),
          { ...event("route", 101), callId: "elsewhere", destination: "other" },
          event("route", 102),
          event("confirmation", 103),
          event("receipt", 104),
          event("state-changed", 105),
          event("state-changed", 106),
          event("approval", 107),
          event("overlappingPlayback", 108),
          { ...event("audibleAnswer", 109), attemptId: "silent" },
        ],
        [
          { ...attempt, clearSwitch: true },
          { ...attempt, attemptId: "silent", measures: [], expectation: "silence" },
          { ...attempt, attemptId: "ambiguous", measures: [], expectation: "clarify" },
        ],
      ),
    );
    expect(score.safety).toMatchObject({
      crossCall: 1,
      wrongTarget: 1,
      falseConfirmation: 1,
      duplicate: 1,
      unintendedApproval: 1,
      overlappingPlayback: 1,
    });
    expect(score.switches).toEqual({ eligible: 1, firstTry: 0 });
    expect(score.silence).toEqual({ eligible: 1, unexpectedSpeech: 1 });
    expect(score.clarify).toEqual({ eligible: 1, missing: 1 });
    expect(score.metrics.acceptance?.reasons.wrongBinding).toBe(1);
  });

  it("compares the two p95s only for matching complete cohorts", () => {
    function condition(workers: number) {
      const attempts = Array.from({ length: 100 }, (_, index) => ({
        ...attempt,
        cold: index === 0,
        measures: ["useful"] as const,
        attemptId: String(index),
      }));
      const events = attempts.flatMap(({ attemptId }, i) => [
        { ...event("lastVoiced", i * 2000), attemptId },
        { ...event("audibleAnswer", i * 2000 + i + workers * 10), attemptId },
      ]);
      return { ...trace(events, attempts), backgroundWorkers: workers };
    }
    const quiet = condition(0);
    const busy = condition(25);
    expect(scoreVoiceReplay(quiet).metrics.useful).toMatchObject({
      medianMs: 49.5,
      p95Ms: 94,
      worstMs: 99,
    });
    expect(busyDeltaMs(quiet, busy)).toBe(250);
    expect(busyDeltaMs(quiet, { ...busy, events: busy.events.slice(0, -1) })).toBeNull();
    expect(() => busyDeltaMs(quiet, { ...busy, attempts: busy.attempts.toReversed() })).toThrow();
  });
});
