import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { BRIEF_VOICE_TEXT_HINT, stripVoiceConciseHint } from "./voiceMessageFormat";
import type { CapturedVoiceUtterance } from "./voiceMicCapture";
import { dispatchVoiceUtterance, type VoiceDispatchContext } from "./voiceTurnDispatch";

const threadRef: ScopedThreadRef = {
  environmentId: "env-1" as EnvironmentId,
  threadId: "thread-garden" as ThreadId,
};
const utterance = { pcm16k: new Float32Array(160), sampleRate: 16_000, durationMs: 10 };
const CONTEXT = "[Voice call context: what was said before.\nUser: will it rain]";

function send(
  words: string,
  outcome: "answered" | "handoff" | "failed" | null,
): Promise<{ readonly sent: string[]; readonly taken: string[]; readonly result: unknown }> {
  const sent: string[] = [];
  const taken: string[] = [];
  const context: VoiceDispatchContext = {
    threadRef,
    modelSelection: null,
    runtimeMode: null,
    threadRunning: false,
    providers: [],
    inputMode: "auto",
    replyStyle: "brief",
    conciseVoiceHint: true,
    liveStream: {
      finish: async () => ({ text: words, routeLabel: "Live Local STT" }),
      cancel: () => {},
    } as unknown as NonNullable<VoiceDispatchContext["liveStream"]>,
    ...(outcome === null
      ? {}
      : {
          converse: async () => outcome,
          handoffContext: (transcript: string) => {
            taken.push(transcript);
            return CONTEXT;
          },
        }),
    drivers: {
      startTurn: async (input) => {
        sent.push(input.input.message.text);
      },
      newMessageId: (() => "message-1") as never,
    },
  };
  return dispatchVoiceUtterance(utterance as CapturedVoiceUtterance, context).then((result) => ({
    sent,
    taken,
    result,
  }));
}

describe("voice turn dispatch with the fast helper", () => {
  it("sends handed-off feedback with the call's context; the bubble shows only the words", async () => {
    const { sent, taken, result } = await send("the porch lamp is hard to tell apart", "handoff");
    expect(taken).toEqual(["the porch lamp is hard to tell apart"]);
    expect(sent).toEqual([
      `the porch lamp is hard to tell apart\n\n${CONTEXT}\n\n${BRIEF_VOICE_TEXT_HINT}`,
    ]);
    expect(stripVoiceConciseHint(sent[0]!).text).toBe("the porch lamp is hard to tell apart");
    expect(result).toMatchObject({ handled: { to: "thread", fastFailed: false } });
  });

  it("keeps small talk in the call: nothing is sent and no context is taken", async () => {
    const { sent, taken, result } = await send("thanks, that helps", "answered");
    expect(sent).toEqual([]);
    expect(taken).toEqual([]);
    expect(result).toMatchObject({ route: "conversation", handled: { to: "call" } });
  });

  it("falls back to the thread with the same context when the fast reply fails", async () => {
    const { sent, result } = await send("list the new library books", "failed");
    expect(sent[0]).toContain(CONTEXT);
    expect(result).toMatchObject({ handled: { to: "thread", fastFailed: true } });
  });

  it("sends a call without the fast helper exactly as before", async () => {
    const { sent, result } = await send("water the garden at six", null);
    expect(sent).toEqual([`water the garden at six\n\n${BRIEF_VOICE_TEXT_HINT}`]);
    expect(result).not.toHaveProperty("handled");
  });
});
