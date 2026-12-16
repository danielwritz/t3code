import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { useVoiceModeStore } from "../voiceModeStore";
import { createNarrationSpeaker } from "./voiceNarrationSpeaker";

const voice = { threadKey: "t-a", threadTitle: "A", environmentId: "env-1" as EnvironmentId };

function setup(accepts = true) {
  useVoiceModeStore.getState().resetAllForTests();
  const speaker = createNarrationSpeaker({
    queue: { enqueue: () => accepts, stopThread: () => {}, onStop: () => () => {} },
    resolveCall: (callId) => (callId === "a" ? voice : null),
  });
  const store = useVoiceModeStore.getState();
  const speaking = (threadKey: string | null) =>
    store.setSpeakingState({ speakingThreadKey: threadKey });
  return { speaker, store, speaking };
}

describe("createNarrationSpeaker", () => {
  it("waits out a line the queue requeued while the user talked, then settles when it ends", async () => {
    const t = setup();
    let settled = false;
    const line = t.speaker.speak("a", "hello", new AbortController().signal).then(() => {
      settled = true;
    });

    t.speaking("t-a");
    t.store.setMicState({ micPhase: "speech-detected" });
    t.speaking(null);
    t.store.setMicState({ micPhase: "processing" });
    await Promise.resolve();
    expect(settled).toBe(false);

    t.speaking("t-a");
    t.speaking(null);
    await line;
    expect(settled).toBe(true);
  });

  it("rejects when the queue refuses the line or the call has no voice", async () => {
    const signal = new AbortController().signal;
    await expect(setup(false).speaker.speak("a", "hi", signal)).rejects.toThrow();
    await expect(setup().speaker.speak("unknown", "hi", signal)).rejects.toThrow();
  });
});
