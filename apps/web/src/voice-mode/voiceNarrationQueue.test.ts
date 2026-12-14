import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useVoiceModeStore } from "./voiceModeStore";
import { VoiceNarrationQueue } from "./voiceNarrationQueue";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-a" as ThreadId);
const refB = scopeThreadRef(envId, "thread-b" as ThreadId);
const fakeConnection = {
  environmentId: envId,
  httpBaseUrl: "http://127.0.0.1:5782",
} as PreparedConnection;

describe("VoiceNarrationQueue", () => {
  beforeEach(() => {
    useVoiceModeStore.getState().resetAllForTests();
  });

  it("prefetches sentence N+1 while sentence N plays and serializes multi-thread speaker switches", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", speakerChimes: true });

    const synthCalls: string[] = [];
    const startedPlays: Array<{ url: string; finish: () => void }> = [];
    const chimes: string[] = [];

    const queue = new VoiceNarrationQueue({
      resolveConnection: () => fakeConnection,
      playChime: (tone) => chimes.push(tone),
      startStreamSynthesis: async (_prep, _provider, payload) => {
        synthCalls.push(payload.text);
        return { url: `stream://${synthCalls.length}` };
      },
      createStreamPlayer: (url) => {
        let resolvePlay: () => void = () => {};
        const done = new Promise<void>((r) => {
          resolvePlay = r;
        });
        return {
          kind: "stream",
          play: () => {
            startedPlays.push({ url, finish: resolvePlay });
            return done;
          },
          stop: () => resolvePlay(),
        };
      },
    });
    queue.setEnvironmentCapabilities({ elevenLabsKeyAvailable: true });

    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Hub",
      environmentId: envId,
      text: "First update from hub.",
    });
    queue.enqueue({
      threadKey: keyB,
      threadTitle: "Vanguard",
      environmentId: envId,
      text: "Build finished.",
    });

    await vi.waitFor(() => {
      expect(startedPlays.length).toBe(1);
      // Lookahead must already have requested synthesis for sentence 2 before sentence 1 ends!
      expect(synthCalls.length).toBe(2);
    });

    expect(synthCalls[0]).toBe("First update from hub.");
    expect(synthCalls[1]).toBe("In Vanguard: Build finished.");

    // Finish first playback -> second plays and triggers speaker switch chime.
    startedPlays[0]!.finish();
    await vi.waitFor(() => {
      expect(startedPlays.length).toBe(2);
    });
    expect(chimes).toContain("switch");

    startedPlays[1]!.finish();
    await vi.waitFor(() => {
      expect(queue.isSpeaking()).toBe(false);
    });
  });

  it("falls back gracefully to System voice when ElevenLabs synthesis fails", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });

    const systemSpoken: string[] = [];
    const queue = new VoiceNarrationQueue({
      resolveConnection: () => fakeConnection,
      playChime: () => {},
      startStreamSynthesis: async () => {
        throw new Error("401 rejected");
      },
      createSystemPlayer: (text) => {
        systemSpoken.push(text);
        return {
          kind: "system",
          play: async () => {},
          stop: () => {},
        };
      },
    });

    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Hub",
      environmentId: envId,
      text: "Fallback test works.",
    });

    await vi.waitFor(() => {
      expect(systemSpoken).toEqual(["Fallback test works."]);
    });
  });

  it("stops active speech and flushes queued sentences immediately on stopAll (barge-in)", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "system" });

    let stopped = false;
    let resolvePlay: () => void = () => {};
    const queue = new VoiceNarrationQueue({
      createSystemPlayer: () => ({
        kind: "system",
        play: () =>
          new Promise<void>((resolve) => {
            resolvePlay = resolve;
          }),
        stop: () => {
          stopped = true;
          resolvePlay();
        },
      }),
    });

    queue.enqueue({ threadKey: keyA, threadTitle: "Hub", environmentId: envId, text: "Line one." });
    queue.enqueue({ threadKey: keyA, threadTitle: "Hub", environmentId: envId, text: "Line two." });

    await vi.waitFor(() => {
      expect(queue.isSpeaking()).toBe(true);
    });

    queue.stopAll();
    expect(stopped).toBe(true);
    expect(queue.isSpeaking()).toBe(false);
    expect(useVoiceModeStore.getState().speakingThreadKey).toBeNull();
  });

  it("respects speakerMuted and per-thread mute", () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().setThreadMuted(keyA, true);

    const queue = new VoiceNarrationQueue();
    expect(
      queue.enqueue({ threadKey: keyA, threadTitle: "Hub", environmentId: envId, text: "Muted." }),
    ).toBe(false);
    // Caption is still preserved for visual reading even while muted.
    expect(useVoiceModeStore.getState().sessions[keyA]?.lastCaption).toBe("Muted.");
  });
});
