import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { replayVersion, scoreVoiceReplay, type ReplayEvent } from "../../test/voiceReplay";
import { VoiceMicCapture } from "./voiceMicCapture";
import { VoiceModeRuntime, type VoiceRuntimeDrivers } from "./VoiceModeRuntime";
import { useVoiceModeStore } from "./voiceModeStore";
import { VoiceNarrationQueue } from "./voiceNarrationQueue";
import { dispatchVoiceUtterance } from "./voiceTurnDispatch";

const requests = [
  {
    id: "catalog",
    start: 500,
    hz: 200,
    text: "Rebuild the library catalog.",
    reply: "Catalog rebuilt.",
  },
  {
    id: "forecast",
    start: 3500,
    hz: 400,
    text: "What is the weather forecast?",
    reply: "Sunny all week.",
  },
];

function identify(pcm: Float32Array) {
  let count = 0;
  let crossings = 0;
  let previous = 0;
  for (const sample of pcm) {
    if (sample === 0) continue;
    if (previous * sample < 0) crossings++;
    previous = sample;
    count++;
  }
  // 500 ms of nonzero samples per request. A stitched or truncated turn must fail identification.
  return count === 8000 ? requests.find((request) => request.hz === crossings + 1) : undefined;
}

it("delivers the next topic during a long job and narrates its delayed result only once", async () => {
  const ref = scopeThreadRef("replay" as EnvironmentId, "everything" as ThreadId);
  const callId = scopedThreadKey(ref);
  useVoiceModeStore.getState().resetAllForTests();
  using _reset = { [Symbol.dispose]: () => useVoiceModeStore.getState().resetAllForTests() };
  using _devices = vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue([]);
  using _microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockResolvedValue(new MediaStream());
  let ready = false;
  let now = 0;
  let timed = false;
  const port = {
    onmessage: null as null | ((event: MessageEvent<unknown>) => void),
    postMessage: (command: string) => {
      ready = command === "start";
    },
    close: () => {},
  };
  using _context = stubGlobal(
    "AudioContext",
    class {
      audioWorklet = { addModule: async () => {} };
      get currentTime() {
        return now / 1000;
      }
      createMediaStreamSource() {
        return { connect: () => {} };
      }
      async resume() {}
      async close() {}
    },
  );
  using _node = stubGlobal(
    "AudioWorkletNode",
    class {
      port = port;
      constructor(
        _context: unknown,
        _name: string,
        options?: { processorOptions?: { timed?: boolean } },
      ) {
        timed = options?.processorOptions?.timed === true;
      }
      connect() {}
      disconnect() {}
    },
  );

  const events: ReplayEvent[] = [];
  function binding(id: string) {
    return { attemptId: id, callId, destination: ref.threadId, workId: id };
  }
  function mark(id: string, kind: ReplayEvent["kind"], actualCall = callId) {
    events.push({ ...binding(id), callId: actualCall, kind, atMs: now });
  }
  const queue = new VoiceNarrationQueue({
    resolveConnection: () => null,
    playChime: () => {},
    createSystemPlayer: (text) => ({
      kind: "system",
      play: async () => {
        const id = requests.find((request) => request.reply === text)?.id;
        mark(id ?? "unknown", "stubPlay", useVoiceModeStore.getState().speakingThreadKey ?? "");
      },
      stop: () => {},
    }),
  });
  const results: string[] = [];
  let running = false;
  const shell = () =>
    ({
      title: "Everything",
      modelSelection: null,
      runtimeMode: "approval-required",
      runtime: running ? { status: "running" } : null,
    }) as never;
  const drivers: Partial<VoiceRuntimeDrivers> = {
    readShell: shell,
    getShell: shell,
    readThreadProjection: () =>
      ({
        thread: shell(),
        runs: running ? [{ status: "running" }] : [],
        messages: [],
        runtimeRequests: [],
        subagents: [],
        turnItems: results.map((id, ordinal) => ({
          id,
          ordinal,
          type: "assistant_message",
          streaming: false,
          text: requests.find((request) => request.id === id)!.reply,
        })),
      }) as never,
    readProviders: () => undefined,
    readConnection: () => null,
    readTranscriptionDestination: () => ({}),
    probeLocalKokoro: async () => ({ available: false, loading: false }),
    playChime: () => {},
    narrationQueue: queue,
    createMicCapture: (config) =>
      new VoiceMicCapture({
        ...config,
        onUtterance: (clip) => {
          mark(identify(clip.pcm16k)?.id ?? "unknown", "vadEnd");
          config.onUtterance(clip);
        },
      }),
    dispatchUtterance: async (clip, context) => {
      const request = identify(clip.pcm16k);
      if (!request) return null;
      const { id, text } = request;
      mark(id, "dispatch", scopedThreadKey(context.threadRef));
      return dispatchVoiceUtterance(clip, {
        ...context,
        inputMode: "stt",
        liveStream: {
          feed: () => {},
          cancel: () => {},
          closed: Promise.resolve(),
          finish: async () => ({ text, routeLabel: "Synthetic" }),
        },
        drivers: {
          startTurn: async ({ input, environmentId }) => {
            if (
              input.dispatchMode !== (running ? "steer" : "queue") ||
              !input.message.text.startsWith(text)
            ) {
              throw new Error("Unexpected voice turn");
            }
            mark(id, "workerStart", scopedThreadKey(scopeThreadRef(environmentId, input.threadId)));
            if (id === "catalog") running = true;
            else results.push(id);
          },
        },
      });
    },
  };

  useVoiceModeStore.getState().joinThread({ threadRef: ref, title: "Everything" });
  await using screen = await render(<VoiceModeRuntime drivers={drivers} />);
  await vi.waitFor(() => expect(ready).toBe(true));
  using _timers = fakeTimers();
  for (let tick = 50; tick <= 7000; tick += 50) {
    const before = results.length;
    now = tick;
    await act(() => {
      vi.advanceTimersByTime(50);
      if (tick % 100 !== 0) return;
      const frame = new Float32Array(1600);
      const request = requests.find((r) => tick > r.start && tick <= r.start + 500);
      if (request) {
        for (let i = 0; i < frame.length; i++) {
          frame[i] = 0.1 * Math.sin((2 * Math.PI * request.hz * (i + 0.5)) / 16_000);
        }
        if (tick === request.start + 500) mark(request.id, "lastVoiced");
      }
      // Match the chunk shape the capture node asked for: timed chunks carry their audio-clock start.
      const data = timed ? { pcm: frame, startTime: tick / 1000 } : frame;
      port.onmessage!(new MessageEvent("message", { data }));
    });
    if (results.length !== before) await screen.rerender(<VoiceModeRuntime drivers={drivers} />);
  }
  const owner = events.find((e) => e.kind === "workerStart" && e.attemptId === "catalog");
  await vi.waitFor(() => {
    expect(owner?.atMs).toBeLessThan(requests[1]!.start);
    expect(running).toBe(true);
    expect(results).toEqual(["forecast"]);
    expect(events.filter((e) => e.kind === "stubPlay").map((e) => e.attemptId)).toEqual([
      "forecast",
    ]);
  });
  const due = owner!.atMs + 60_000;
  await act(() => {
    vi.advanceTimersByTime(due - now);
    now = due;
    running = false;
    mark("catalog", "workerReturn");
  });
  for (const id of ["catalog", "catalog"]) {
    results.push(id);
    await screen.rerender(<VoiceModeRuntime drivers={drivers} />);
  }
  const report = scoreVoiceReplay({
    version: replayVersion,
    build: 6275,
    clock: "virtual-ms",
    evidence: "stub",
    workers: "controlled",
    backgroundWorkers: 0,
    attempts: requests.map(({ id }, index) => ({
      ...binding(id),
      cold: index === 0,
      measures: ["vad", "dispatch", "stub"],
    })),
    events,
  });
  await vi.waitFor(() => {
    expect(events.filter((e) => e.kind === "stubPlay").map((e) => e.attemptId)).toEqual([
      "forecast",
      "catalog",
    ]);
    expect(report.metrics.stub?.missed).toBe(0);
    expect(report.safety.crossCall).toBe(0);
  });
});
