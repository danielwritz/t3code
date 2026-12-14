import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import type { VoiceMicCaptureConfig } from "./voiceMicCapture";
import { VoiceModeRuntime, type VoiceRuntimeDrivers } from "./VoiceModeRuntime";
import { useVoiceModeStore } from "./voiceModeStore";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-a" as ThreadId);
const refB = scopeThreadRef(envId, "thread-b" as ThreadId);
const keyA = scopedThreadKey(refA);

function makeUtterance(labelValue: number) {
  const pcm16k = new Float32Array(new ArrayBuffer(1600 * 4));
  pcm16k[0] = labelValue;
  return { pcm16k, sampleRate: 16_000, durationMs: 500 };
}

function makeProjection(input: {
  readonly turnItems: ReadonlyArray<{
    readonly id: string;
    readonly type: "assistant_message";
    readonly ordinal: number;
    readonly text: string;
    readonly streaming: boolean;
    readonly startedAt?: string;
    readonly completedAt?: string | null;
    readonly updatedAt?: string;
  }>;
}) {
  return {
    thread: { title: "Voice Thread", modelSelection: null },
    runs: [],
    runtimeRequests: [],
    subagents: [],
    turnItems: input.turnItems,
  };
}

function createTestHarness() {
  useVoiceModeStore.getState().resetAllForTests();
  let micConfig: VoiceMicCaptureConfig | null = null;
  let micStopCount = 0;
  let currentProjection: unknown = null;
  let speaking = false;
  const stopListeners = new Set<(threadKey: string | null) => void>();
  const enqueueSpy = vi.fn();
  const dispatchSpy = vi.fn();

  const drivers: Partial<VoiceRuntimeDrivers> = {
    readThreadProjection: () => currentProjection as never,
    readShell: () =>
      ({
        title: "Voice Thread",
        modelSelection: null,
        runtimeMode: "full-access",
        runtime: null,
      }) as never,
    getShell: () => null,
    readProviders: () => undefined,
    readConnection: () => null,
    readTranscriptionDestination: () => ({}),
    playChime: () => {},
    createMicCapture: (config) => {
      micConfig = config;
      return {
        start: () => {
          config.onReady();
          return Promise.resolve();
        },
        flushPushToTalk: () => {},
        stop: () => {
          micStopCount++;
        },
      };
    },
    dispatchUtterance: (...args) => dispatchSpy(...args) as never,
    narrationQueue: {
      setEnvironmentCapabilities: () => {},
      isSpeaking: () => speaking,
      enqueue: (item) => {
        enqueueSpy(item);
        speaking = true;
        return true;
      },
      onStop: (listener) => {
        stopListeners.add(listener);
        return () => stopListeners.delete(listener);
      },
      stopAll: () => {
        speaking = false;
        for (const listener of stopListeners) listener(null);
      },
      stopThread: (threadKey) => {
        speaking = false;
        for (const listener of stopListeners) listener(threadKey);
      },
    },
  };

  return {
    drivers,
    enqueueSpy,
    dispatchSpy,
    getMicConfig: () => micConfig,
    getMicStopCount: () => micStopCount,
    setProjection: (next: unknown) => {
      currentProjection = next;
    },
    [Symbol.dispose]() {
      useVoiceModeStore.getState().resetAllForTests();
      stopListeners.clear();
    },
  };
}

describe("VoiceModeRuntime regressions", () => {
  it("sends consecutive utterances in FIFO order without aborting on new speech or Mute, and aborts only on leaving the call", async () => {
    using harness = createTestHarness();

    const resolvers: Array<() => void> = [];
    const dispatchEvents: string[] = [];

    harness.dispatchSpy.mockImplementation(
      (
        utterance: { readonly pcm16k: Float32Array },
        context: {
          readonly threadRef: { readonly threadId: string };
          readonly signal?: AbortSignal;
        },
      ) =>
        new Promise((resolve) => {
          const id = Math.round(utterance.pcm16k[0] ?? 0);
          dispatchEvents.push(`start:${id}:${context.threadRef.threadId}`);
          context.signal?.addEventListener(
            "abort",
            () => {
              dispatchEvents.push(`abort:${id}`);
              resolve(null);
            },
            { once: true },
          );
          resolvers.push(() => {
            dispatchEvents.push(`done:${id}`);
            resolve({ route: "local-stt", transcript: `msg-${id}`, routeLabel: "Local STT" });
          });
        }),
    );

    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A" });
    await using _screen = await render(<VoiceModeRuntime drivers={harness.drivers} />);

    expect(harness.getMicConfig()).not.toBeNull();

    // Utterance 1 starts on Thread A, then finishes while Utterance 2 arrives before #1 resolves.
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false);
      harness.getMicConfig()!.onUtterance(makeUtterance(1));
      harness.getMicConfig()!.onSpeechStart(false);
      harness.getMicConfig()!.onUtterance(makeUtterance(2));
    });

    // Only #1 should have started; #2 is queued behind it and #1 was NOT aborted.
    expect(dispatchEvents).toEqual(["start:1:thread-a"]);

    // Press Mic Mute while #1 is still uploading/transcribing and #2 is queued.
    await act(async () => {
      useVoiceModeStore.getState().setMicMuted(true);
    });

    // Mute stops capture ONLY, never aborts #1 or drops #2.
    expect(harness.getMicStopCount()).toBeGreaterThanOrEqual(1);
    expect(dispatchEvents).toEqual(["start:1:thread-a"]);

    // Resolve #1 -> #2 starts next in order.
    await act(async () => {
      resolvers[0]!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatchEvents).toEqual(["start:1:thread-a", "done:1", "start:2:thread-a"]);

    // Resolve #2 -> session exits `sending` cleanly to `thinking` even while muted.
    await act(async () => {
      resolvers[1]!();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatchEvents).toEqual(["start:1:thread-a", "done:1", "start:2:thread-a", "done:2"]);
    expect(useVoiceModeStore.getState().sessions[keyA]?.phase).toBe("thinking");
    expect(useVoiceModeStore.getState().micPhase).toBe("idle");

    // Leaving the thread DOES abort an active in-flight dispatch for that thread.
    await act(async () => {
      useVoiceModeStore.getState().setMicMuted(false);
    });
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false);
      harness.getMicConfig()!.onUtterance(makeUtterance(3));
    });
    expect(dispatchEvents).toContain("start:3:thread-a");
    await act(async () => {
      useVoiceModeStore.getState().leaveThread(keyA);
    });
    expect(dispatchEvents).toContain("abort:3");

    // Switching mic target mid-sentence still delivers to the thread targeted at speech start.
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A" });
    useVoiceModeStore
      .getState()
      .joinThread({ threadRef: refB, title: "Thread B", focusMic: false });
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false);
      useVoiceModeStore.getState().setMicTarget(scopedThreadKey(refB));
      harness.getMicConfig()!.onUtterance(makeUtterance(4));
    });
    expect(dispatchEvents).toContain("start:4:thread-a");
  });

  it("ignores older history pages loaded on scroll-up while speaking genuinely new replies", async () => {
    using harness = createTestHarness();

    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-join",
            type: "assistant_message",
            ordinal: 10,
            text: "Existing reply before joining voice mode.",
            streaming: false,
            updatedAt: "2026-12-14T18:00:00.000Z",
          },
        ],
      }),
    );

    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A" });
    await using screen = await render(<VoiceModeRuntime drivers={harness.drivers} />);

    expect(harness.enqueueSpy).not.toHaveBeenCalled();

    // User scrolls up and older history pages merge into projection.turnItems (lower ordinals).
    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-old-1",
            type: "assistant_message",
            ordinal: 2,
            text: "Old reply from last week.",
            streaming: false,
            updatedAt: "2026-12-07T18:00:00.000Z",
          },
          {
            id: "msg-old-2",
            type: "assistant_message",
            ordinal: 4,
            text: "Another old reply.",
            streaming: false,
            updatedAt: "2026-12-08T18:00:00.000Z",
          },
          {
            id: "msg-join",
            type: "assistant_message",
            ordinal: 10,
            text: "Existing reply before joining voice mode.",
            streaming: false,
            updatedAt: "2026-12-14T18:00:00.000Z",
          },
        ],
      }),
    );
    await screen.rerender(<VoiceModeRuntime drivers={harness.drivers} />);
    expect(harness.enqueueSpy).not.toHaveBeenCalled();

    // A genuinely new reply arrives after join (higher ordinal) -> MUST speak.
    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-old-1",
            type: "assistant_message",
            ordinal: 2,
            text: "Old reply from last week.",
            streaming: false,
            updatedAt: "2026-12-07T18:00:00.000Z",
          },
          {
            id: "msg-join",
            type: "assistant_message",
            ordinal: 10,
            text: "Existing reply before joining voice mode.",
            streaming: false,
            updatedAt: "2026-12-14T18:00:00.000Z",
          },
          {
            id: "msg-new",
            type: "assistant_message",
            ordinal: 12,
            text: "The build finished cleanly.",
            streaming: false,
            updatedAt: "2026-12-14T18:05:00.000Z",
          },
        ],
      }),
    );
    await screen.rerender(<VoiceModeRuntime drivers={harness.drivers} />);
    expect(harness.enqueueSpy).toHaveBeenCalledTimes(1);
    expect(harness.enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({ text: "The build finished cleanly." }),
    );
  });

  it("suppresses the rest of a streaming reply after barge-in while allowing the next reply to speak", async () => {
    using harness = createTestHarness();

    harness.setProjection(makeProjection({ turnItems: [] }));
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A" });
    await using screen = await render(<VoiceModeRuntime drivers={harness.drivers} />);

    // First sentence arrives while streaming.
    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-stream-1",
            type: "assistant_message",
            ordinal: 2,
            text: "First spoken sentence is already ready. And the second sentence is still",
            streaming: true,
          },
        ],
      }),
    );
    await screen.rerender(<VoiceModeRuntime drivers={harness.drivers} />);
    expect(harness.enqueueSpy).toHaveBeenCalledTimes(1);
    expect(harness.enqueueSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "First spoken sentence is already ready." }),
    );

    // User barges in mid-stream!
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(true);
    });

    // Later chunks of the SAME streaming message arrive and finish -> MUST stay silent.
    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-stream-1",
            type: "assistant_message",
            ordinal: 2,
            text: "First spoken sentence is already ready. And the second sentence is still streaming after interruption.",
            streaming: false,
          },
        ],
      }),
    );
    await screen.rerender(<VoiceModeRuntime drivers={harness.drivers} />);
    expect(harness.enqueueSpy).toHaveBeenCalledTimes(1);

    // The NEXT reply (new message ID) arrives -> MUST speak normally.
    harness.setProjection(
      makeProjection({
        turnItems: [
          {
            id: "msg-stream-1",
            type: "assistant_message",
            ordinal: 2,
            text: "First spoken sentence is already ready. And the second sentence is still streaming after interruption.",
            streaming: false,
          },
          {
            id: "msg-stream-2",
            type: "assistant_message",
            ordinal: 4,
            text: "Got it, switching gears right away.",
            streaming: false,
          },
        ],
      }),
    );
    await screen.rerender(<VoiceModeRuntime drivers={harness.drivers} />);
    expect(harness.enqueueSpy).toHaveBeenCalledTimes(2);
    expect(harness.enqueueSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Got it, switching gears right away." }),
    );
  });

  it("prewarms local speech on join, streams live partial transcripts while speaking, and cancels on short-click abort", async () => {
    using harness = createTestHarness();
    const prewarmSpy = vi.fn();
    const feedSpy = vi.fn();
    const cancelSpy = vi.fn();
    let partialCallback:
      | ((text: { readonly committed: string; readonly tentative: string }) => void)
      | null = null;
    const fakeHandle = {
      feed: (pcm: Float32Array) => feedSpy(pcm[0]),
      finish: async () => ({ text: "deploy the fix", routeLabel: "Live Local STT" }),
      cancel: () => cancelSpy(),
      closed: Promise.resolve(),
    };

    const streamingDrivers: Partial<VoiceRuntimeDrivers> = {
      ...harness.drivers,
      readConnection: () => ({ httpBaseUrl: "http://127.0.0.1:3773" }) as never,
      prewarmSpeech: prewarmSpy,
      createLiveSpeechStream: (input) => {
        partialCallback = input.onPartial;
        return fakeHandle;
      },
    };

    harness.dispatchSpy.mockImplementation(
      async (
        _utterance: unknown,
        context: { readonly liveStream?: { readonly finish: () => Promise<unknown> } },
      ) => {
        expect(context.liveStream).toBe(fakeHandle);
        return { route: "local-stt", transcript: "deploy the fix", routeLabel: "Live Local STT" };
      },
    );

    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A" });
    await using _screen = await render(<VoiceModeRuntime drivers={streamingDrivers} />);

    // Prewarm runs immediately on join so the local GPU model is loaded before first speech.
    expect(prewarmSpy).toHaveBeenCalledTimes(1);

    // Speech starts with pre-roll chunks -> live stream opens and receives pre-roll + live chunks.
    const preRoll = new Float32Array([7]);
    const liveChunk = new Float32Array([8]);
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false, [preRoll]);
      harness.getMicConfig()!.onSpeechChunk?.(liveChunk);
      partialCallback?.({ committed: "deploy", tentative: "the" });
    });
    expect(feedSpy).toHaveBeenNthCalledWith(1, 7);
    expect(feedSpy).toHaveBeenNthCalledWith(2, 8);
    expect(useVoiceModeStore.getState().liveTranscript).toBe("deploy");
    expect(useVoiceModeStore.getState().liveTranscriptTentative).toBe("the");

    // End of speech hands the live stream to dispatchUtterance.
    await act(async () => {
      harness.getMicConfig()!.onUtterance(makeUtterance(9));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(harness.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(useVoiceModeStore.getState().liveTranscript).toBe("deploy the fix");
    expect(useVoiceModeStore.getState().liveTranscriptTentative).toBe("");

    // Short false trigger cancels cleanly and closes the server stream without leaking.
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false, [preRoll]);
      harness.getMicConfig()!.onSpeechCancel?.();
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(useVoiceModeStore.getState().liveTranscript).toBe("");
  });

  it("drops an in-progress utterance when leaving its thread in a multi-thread call instead of redirecting it to another thread", async () => {
    using harness = createTestHarness();
    const cancelSpy = vi.fn();
    const dispatchedTargets: string[] = [];

    const streamingDrivers: Partial<VoiceRuntimeDrivers> = {
      ...harness.drivers,
      readConnection: () => ({ httpBaseUrl: "http://127.0.0.1:3773" }) as never,
      prewarmSpeech: () => {},
      createLiveSpeechStream: () => ({
        feed: () => {},
        finish: async () => ({ text: "next message", routeLabel: "Live Local STT" }),
        cancel: () => cancelSpy(),
        closed: Promise.resolve(),
      }),
    };

    harness.dispatchSpy.mockImplementation(
      async (
        _utterance: unknown,
        context: { readonly threadRef: { readonly threadId: string } },
      ) => {
        dispatchedTargets.push(context.threadRef.threadId);
        return { route: "local-stt", transcript: "next message", routeLabel: "Live Local STT" };
      },
    );

    // Two threads active: Thread B joined first, then Thread A focused for mic.
    useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Thread B" });
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Thread A", focusMic: true });
    await using _screen = await render(<VoiceModeRuntime drivers={streamingDrivers} />);

    // User starts speaking to Thread A, then clicks Leave on Thread A mid-utterance.
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false, [new Float32Array([1])]);
      harness.getMicConfig()!.onSpeechChunk?.(new Float32Array([2]));
    });
    await act(async () => {
      useVoiceModeStore.getState().leaveThread(keyA);
    });
    // Live stream for Thread A is cancelled immediately, and micTarget shifts to Thread B.
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(scopedThreadKey(refB));

    // When the abandoned utterance ends (after silence hang-time or extra speech), it MUST NOT go to Thread B.
    await act(async () => {
      harness.getMicConfig()!.onUtterance(makeUtterance(10));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatchedTargets).toEqual([]);
    expect(useVoiceModeStore.getState().micPhase).toBe("listening");

    // A brand-new utterance spoken afterward DOES go to Thread B cleanly.
    await act(async () => {
      harness.getMicConfig()!.onSpeechStart(false, [new Float32Array([3])]);
      harness.getMicConfig()!.onUtterance(makeUtterance(11));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dispatchedTargets).toEqual(["thread-b"]);
  });
});
