import { MessageId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { SECOND_LOOK_HEADER } from "../assistant/callHelper/callHelperSecondLook";
import { BRIEF_VOICE_TEXT_HINT, DIRECT_AUDIO_BRIEF_PROMPT } from "../voiceMessageFormat";
import {
  collectTypedMarks,
  createCallSentTracker,
  observeTranscript,
  quietly,
  voiceStopDetail,
} from "./evaluation";

describe("recorder transcript observer", () => {
  it("keeps a recorder error away from the caller", () => {
    const seen: string[] = [];
    const observe = quietly((kind: "partial" | "final", text: string) => {
      seen.push(kind + ":" + text);
      throw new Error("recorder failed");
    });
    expect(() => observe("partial", "hello")).not.toThrow();
    expect(observe("final", "hello there")).toBeUndefined();
    expect(seen).toEqual(["partial:hello", "final:hello there"]);
  });

  it("passes a result through when nothing fails", () => {
    expect(quietly((value: number) => value * 2)(21)).toBe(42);
  });

  it("observes nothing when no recording session is open", () => {
    expect(observeTranscript("environment:thread", [])).toBeUndefined();
  });
});

describe("typed message recorder filter and call-scoped sent tracker", () => {
  const CALL_START = Date.parse("2026-03-02T14:00:00Z");
  const msg = (
    id: string,
    text: string,
    minute: number,
    extra: Partial<Parameters<typeof collectTypedMarks>[0][number]> = {},
  ) => ({
    id: MessageId.make(id),
    role: "user" as const,
    text,
    createdBy: "user" as const,
    createdAt: DateTime.makeUnsafe(CALL_START + minute * 60_000),
    ...extra,
  });

  it("marks one real typed message during the call (time and length only) and ignores all non-typed messages", () => {
    const tracker = createCallSentTracker();
    const helperOurs = new Set<string>(["helper-send"]);
    tracker.trackSet("call-a", helperOurs);
    tracker.note("call-a", "spoken-plain");

    const seen = new Set<string>();
    const messages = [
      msg("before", "Water the ferns", -1),
      msg("helper-brief", '[Voice call request R1: "lamp list"]\nDo only this.', 1),
      msg("helper-send", "Ask the kite club about the wind", 1),
      msg("second-look", `${SECOND_LOOK_HEADER}\nHeard at 9:15 AM`, 1),
      msg("spoken-ctx", "Paint the shed\n\n[Voice call context: what was said.]", 2),
      msg("spoken-plain", `Check the porch\n\n${BRIEF_VOICE_TEXT_HINT}`, 2),
      msg("direct-audio", DIRECT_AUDIO_BRIEF_PROMPT, 2),
      msg("agent", "Report from the weather thread", 3, { createdBy: "agent" }),
      msg("other-thread", "Note from another thread", 3, { senderThreadId: ThreadId.make("w") }),
      msg("assistant", "The lamps are on.", 3, { role: "assistant" }),
      msg("typed-1", `Move the porch lamps\n\n${BRIEF_VOICE_TEXT_HINT}`, 4),
    ];

    const first = collectTypedMarks(messages, CALL_START, seen, (id) => tracker.has("call-a", id));
    expect(first).toEqual([{ at: CALL_START + 240_000, length: "Move the porch lamps".length }]);
    expect(JSON.stringify(first)).not.toContain("porch lamps");

    // Re-observing the same projection produces no duplicate mark.
    expect(
      collectTypedMarks(messages, CALL_START, seen, (id) => tracker.has("call-a", id)),
    ).toEqual([]);
  });

  it("scopes sent IDs to one call, forgets them on the next call, and caps stored IDs", () => {
    const tracker = createCallSentTracker(3);
    tracker.note("call-a", "m1");
    expect(tracker.has("call-a", "m1")).toBe(true);
    // Another call never sees call-a's sent IDs.
    expect(tracker.has("call-b", "m1")).toBe(false);

    // Clearing call-a drops its IDs so the next call on the same thread does not remember them.
    tracker.clear("call-a");
    expect(tracker.has("call-a", "m1")).toBe(false);

    // Cap evicts the oldest ID once over the limit.
    tracker.note("call-a", "a1");
    tracker.note("call-a", "a2");
    tracker.note("call-a", "a3");
    tracker.note("call-a", "a4");
    expect(tracker.has("call-a", "a1")).toBe(false);
    expect(tracker.has("call-a", "a2")).toBe(true);
    expect(tracker.has("call-a", "a4")).toBe(true);
  });
});

describe("voiceStopDetail", () => {
  it("records playedChars only on a stopped line with a real positive count, never 0", () => {
    expect(voiceStopDetail("stopped", 30, 12)).toBe('{"playedChars":12}');
    expect(voiceStopDetail("stopped", 30, 50)).toBe('{"playedChars":30}');
    expect(voiceStopDetail("stopped", 30, 0)).toBeUndefined();
    expect(voiceStopDetail("stopped", 30, -3)).toBeUndefined();
    expect(voiceStopDetail("stopped", 30, undefined)).toBeUndefined();
    expect(voiceStopDetail("done", 30, 12)).toBeUndefined();
    expect(voiceStopDetail("failed", 30, 12)).toBeUndefined();
  });
});
