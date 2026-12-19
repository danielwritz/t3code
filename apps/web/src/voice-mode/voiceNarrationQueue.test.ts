import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, SpeechSynthesisCatalog, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { NARRATION_STAGES, type NarrationStage } from "./recording/types";
import { DEFAULT_ELEVENLABS_VOICE_ID, useVoiceModeStore } from "./voiceModeStore";
import {
  KOKORO_REPROBE_MS,
  prefersLocalKokoro,
  VoiceNarrationQueue,
  type NarrationLineEnd,
} from "./voiceNarrationQueue";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-a" as ThreadId);
const refB = scopeThreadRef(envId, "thread-b" as ThreadId);
const fakeConnection = {
  environmentId: envId,
  httpBaseUrl: "http://127.0.0.1:5782",
} as PreparedConnection;

/** Flush pending promise microtasks without vi.waitFor's 50ms real-timer poll delay. */
async function flushQueue(check: () => void): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < 60; i++) {
    try {
      check();
      return;
    } catch (error) {
      lastError = error;
    }
    await Promise.resolve();
  }
  throw lastError;
}

describe("VoiceNarrationQueue", () => {
  beforeEach(() => {
    useVoiceModeStore.getState().resetAllForTests();
  });

  describe("narration lanes and native players", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    function call() {
      const store = useVoiceModeStore.getState();
      const threadKey = store.joinThread({ threadRef: refA, title: "Porch Lamp" });
      store.updateSettings({ ttsProvider: "system" });
      return { threadKey, threadTitle: "Porch Lamp", environmentId: envId };
    }

    it("holds for the mic, sorts by lane and preserves order within a lane", async () => {
      const voice = call();
      const store = useVoiceModeStore.getState();
      store.setMicState({ micPhase: "speech-detected" });
      const played: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        createSystemPlayer: (text) => ({
          kind: "system",
          play: async () => {
            played.push(text);
          },
          stop: () => {},
        }),
      });
      queue.enqueue({ ...voice, text: "Garden Fence" });
      queue.enqueue({ ...voice, text: "Garden Fence 2", priority: "normal" });
      queue.enqueue({ ...voice, text: "Garden Fence 3", priority: "worker_summary" });
      queue.enqueue({ ...voice, text: "Garden Fence?", priority: "high" });
      queue.enqueue({ ...voice, text: "Porch Lamp 2", priority: "requested_readout" });
      queue.enqueue({ ...voice, text: "Porch Lamp", speaker: "helper" });
      queue.enqueue({ ...voice, text: "Porch Lamp 1", priority: "user_hold" });
      expect(queue.enqueue({ ...voice, text: "Porch Lamp 3", kind: "whisper" })).toBe(false);
      await Promise.resolve();
      expect(played).toEqual([]);
      store.setMicState({ micPhase: "listening" });
      await flushQueue(() => expect(played).toHaveLength(7));
      expect(played).toEqual([
        "Porch Lamp 1",
        "Porch Lamp",
        "Porch Lamp 2",
        "Garden Fence?",
        "Garden Fence 3",
        "Garden Fence",
        "Garden Fence 2",
      ]);
    });

    it("keeps peers waiting and removes the spoken title before reporting a cutoff", async () => {
      const voice = call();
      useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Garden Fence" });
      const stops: string[] = [];
      const ends: NarrationLineEnd[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        playChime: () => {},
        createSystemPlayer: (text) => ({
          kind: "system",
          play: () => new Promise<void>(() => {}),
          playedChars: () => "In Porch Lamp: Garden".length,
          stop: () => {
            stops.push(text);
          },
        }),
      });
      queue.onLineEnd((end) => ends.push(end));
      queue.enqueue({
        ...voice,
        text: "Garden Fence",
        priority: "worker_summary",
        announceSpeaker: true,
      });
      await flushQueue(() => expect(queue.isSpeaking()).toBe(true));
      queue.enqueue({ ...voice, text: "Garden Fence 2", priority: "worker_summary" });
      queue.enqueue({ ...voice, text: "Garden Fence 3" });
      expect(stops).toEqual([]);
      queue.enqueue({ ...voice, text: "Porch Lamp", priority: "helper_reply" });
      expect(stops).toEqual(["In Porch Lamp: Garden Fence"]);
      expect(ends).toMatchObject([{ text: "Garden Fence", playedChars: 6, interrupted: true }]);
      await flushQueue(() => expect(queue.isSpeaking()).toBe(true));
      queue.stopAll();
      expect(ends.map((line) => line.text)).toEqual(["Garden Fence", "Porch Lamp"]);
    });

    it("lets an answer pass pending synthesis without dropping or replaying the other line", async () => {
      const voice = call();
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });
      const pending = Promise.withResolvers<{ url: string }>();
      const played: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => fakeConnection,
        startStreamSynthesis: async (_connection, _provider, payload) =>
          payload.text === "Garden Fence" ? pending.promise : { url: payload.text },
        createStreamPlayer: (url) => ({
          kind: "stream",
          play: async () => {
            played.push(url);
          },
          stop: () => {},
        }),
      });
      queue.enqueue({ ...voice, text: "Garden Fence" });
      queue.enqueue({ ...voice, text: "Porch Lamp", speaker: "helper" });
      await flushQueue(() => expect(played).toEqual(["Porch Lamp"]));
      pending.resolve({ url: "Garden Fence" });
      await flushQueue(() => expect(played).toEqual(["Porch Lamp", "Garden Fence"]));
    });

    it("preempts a stream once, saves its prefix before teardown and emits all stages", async () => {
      const voice = call();
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const clips: AudioStub[] = [];
      class AudioStub {
        currentTime = 0;
        duration = 4;
        onplaying?: () => void;
        ontimeupdate?: () => void;
        play() {
          clips.push(this);
          return Promise.resolve();
        }
        pause() {}
        removeAttribute() {}
        load() {
          this.currentTime = 0;
        }
      }
      vi.stubGlobal("Audio", AudioStub);
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        synthesizeLocalKokoro: async () => ({ url: "blob:lamp" }),
      });
      queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      const stages: NarrationStage[] = [];
      const ends: NarrationLineEnd[] = [];
      queue.onLineEnd((line) => ends.push(line));
      queue.onStage(() => {
        throw new Error("Garden Fence");
      });
      const off = queue.onStage((stage) => stages.push(stage));
      queue.enqueue({ ...voice, text: "Garden Fence" });
      await flushQueue(() => expect(clips).toHaveLength(1));
      expect(stages.at(-1)?.stage).toBe("player_requested");
      const clip = clips[0]!;
      clip.onplaying?.();
      clip.currentTime = 2;
      clip.ontimeupdate?.();
      clip.onplaying?.();
      clip.ontimeupdate?.();
      queue.enqueue({ ...voice, text: "Porch Lamp", speaker: "helper" });
      await flushQueue(() => expect(clips).toHaveLength(2));
      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({ interrupted: true, playedChars: 6, text: "Garden Fence" });
      const first = stages.filter((s) => s.lineId === "vn-1");
      expect(first.map((s) => s.stage)).toEqual(NARRATION_STAGES);
      expect(first[0]).toMatchObject({
        priorityLane: "unsolicited_update",
        backend: "local-kokoro",
        queueDepth: 1,
        fallbackReason: null,
      });
      expect(first.every((s) => Number.isFinite(s.atMs))).toBe(true);
      off();
      queue.stopAll();
      expect(ends).toHaveLength(1);
    });

    it.each(["system", "elevenlabs"] as const)(
      "frees %s on missing start and stalled completion",
      async (provider) => {
        vi.useFakeTimers();
        const voice = call();
        useVoiceModeStore.getState().updateSettings({ ttsProvider: provider });
        const players: {
          onstart?: () => void;
          onboundary?: (event: { charIndex: number }) => void;
          onplaying?: () => void;
          onend?: () => void;
          onended?: () => void;
        }[] = [];
        const stopped = vi.fn();
        vi.stubGlobal("window", {
          speechSynthesis: {
            speak: (u: (typeof players)[number]) => players.push(u),
            resume() {},
            getVoices: () => [],
            cancel: stopped,
          },
          setInterval,
          clearInterval,
        });
        vi.stubGlobal(
          "SpeechSynthesisUtterance",
          class {
            onboundary?: (event: { charIndex: number }) => void;
          },
        );
        vi.stubGlobal(
          "Audio",
          class {
            onplaying?: () => void;
            play() {
              players.push(this);
              return Promise.resolve();
            }
            pause = stopped;
            removeAttribute() {}
            load() {}
          },
        );
        const queue = new VoiceNarrationQueue({
          playbackStartMs: 25,
          playbackCompletionMs: 100,
          resolveConnection: () => fakeConnection,
          startStreamSynthesis: async () => ({ url: "blob:lamp" }),
        });
        queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
        const stages: NarrationStage[] = [];
        const ends: NarrationLineEnd[] = [];
        queue.onStage((stage) => stages.push(stage));
        queue.onLineEnd((end) => ends.push(end));
        for (const text of ["Porch Lamp", "Garden Fence", "Porch Lamp 2"])
          queue.enqueue({ ...voice, text });
        await vi.advanceTimersByTimeAsync(24);
        expect(players).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(players).toHaveLength(2);
        expect(ends).toEqual([]);
        players[1]!.onstart?.();
        players[1]!.onboundary?.({ charIndex: 6 });
        players[1]!.onplaying?.();
        await vi.advanceTimersByTimeAsync(100);
        expect(players).toHaveLength(3);
        expect(stopped).toHaveBeenCalledTimes(2);
        expect(ends).toMatchObject([{ text: "Garden Fence", interrupted: true }]);
        if (provider === "system") expect(ends[0]?.playedChars).toBe(6);
        players[2]!.onstart?.();
        players[2]!.onplaying?.();
        players[2]!.onend?.();
        players[2]!.onended?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.isSpeaking()).toBe(false);
        expect(
          stages.filter((s) => s.stage === "player_ended").map((s) => s.fallbackReason),
        ).toEqual(["playback_start_timeout", "playback_stalled", null]);
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    it("falls back after four seconds when Kokoro never delivers the body", async () => {
      vi.useFakeTimers();
      const voice = call();
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      vi.stubGlobal("fetch", async () => new Response(new ReadableStream()));
      const stages: NarrationStage[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        createSystemPlayer: () => ({ kind: "system", play: async () => {}, stop: () => {} }),
      });
      queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      queue.onStage((stage) => stages.push(stage));
      queue.enqueue({ ...voice, text: "Garden Fence" });
      await vi.advanceTimersByTimeAsync(3999);
      expect(stages.at(-1)?.stage).toBe("synthesis_requested");
      await vi.advanceTimersByTimeAsync(1);
      expect(stages.at(-1)).toMatchObject({
        stage: "player_ended",
        backend: "system",
        fallbackReason: "kokoro_timeout",
      });
      useVoiceModeStore.getState().leaveThread(voice.threadKey);
      queue.stopThread(voice.threadKey);
    });
  });

  it("prefetches sentence N+1 while sentence N plays and serializes multi-thread speaker switches", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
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
      threadTitle: "Library",
      environmentId: envId,
      text: "Build finished.",
    });

    await flushQueue(() => {
      expect(startedPlays.length).toBe(1);
      // Lookahead must already have requested synthesis for sentence 2 before sentence 1 ends!
      expect(synthCalls.length).toBe(2);
    });

    expect(synthCalls[0]).toBe("First update from hub.");
    expect(synthCalls[1]).toBe("In Library: Build finished.");

    // Finish first playback -> second plays and triggers speaker switch chime.
    startedPlays[0]!.finish();
    await flushQueue(() => {
      expect(startedPlays.length).toBe(2);
    });
    expect(chimes).toContain("switch");

    startedPlays[1]!.finish();
    await flushQueue(() => {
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

    await flushQueue(() => {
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

    await flushQueue(() => {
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

  it("picks the installed local model under Auto and avoids double-applying speed when provider already applies it", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsSpeed: 1.5 });

    const synthModels: string[] = [];
    const playbackRates: number[] = [];

    const localCatalog: SpeechSynthesisCatalog = {
      defaultModel: "kokoro-82m",
      apiKeyProvider: null,
      supportsModelSelection: true,
      supportsVoiceSelection: true,
      speedAppliedByProvider: false,
      models: [
        {
          id: "kokoro-82m",
          name: "Kokoro",
          voices: ["af_heart"],
          speedAppliedByProvider: true,
          install: { state: "downloadable", size: 100 },
        },
        {
          id: "pocket-tts-small",
          name: "Pocket TTS",
          voices: ["default"],
          speedAppliedByProvider: true,
          install: { state: "installed", size: 100 },
        },
      ],
    };

    const queue = new VoiceNarrationQueue({
      resolveConnection: () => fakeConnection,
      startStreamSynthesis: async (_prep, _provider, payload) => {
        synthModels.push(payload.model);
        return { url: "stream://local-1" };
      },
      createStreamPlayer: (_url, rate) => {
        playbackRates.push(rate);
        return { kind: "stream", play: async () => {}, stop: () => {} };
      },
    });
    queue.setEnvironmentCapabilities({ localCatalog });

    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Hub",
      environmentId: envId,
      text: "Speed check.",
    });

    await flushQueue(() => {
      expect(playbackRates.length).toBe(1);
    });
    // Must pick the actually-installed non-first model and NOT double-multiply speed!
    expect(synthModels).toEqual(["pocket-tts-small"]);
    expect(playbackRates).toEqual([1]);
  });

  describe("free local Kokoro", () => {
    interface KokoroHarness {
      readonly queue: VoiceNarrationQueue;
      readonly kokoroCalls: Array<{ text: string; voice: string; speed: number }>;
      readonly streamCalls: Array<{ provider: string; text: string }>;
      readonly systemSpoken: string[];
      readonly plays: Array<{ url: string; rate: number; volume: number; finish: () => void }>;
      readonly revoked: string[];
      readonly probes: number[];
    }

    function createKokoroQueue(
      options: { kokoroFails?: boolean; probeAnswers?: Array<boolean | Promise<boolean>> } = {},
    ): KokoroHarness {
      const probes: number[] = [];
      const kokoroCalls: KokoroHarness["kokoroCalls"] = [];
      const streamCalls: KokoroHarness["streamCalls"] = [];
      const systemSpoken: string[] = [];
      const plays: KokoroHarness["plays"] = [];
      const revoked: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => fakeConnection,
        playChime: () => {},
        probeLocalKokoro: async () => {
          probes.push(probes.length + 1);
          return { available: await (options.probeAnswers?.shift() ?? false) };
        },
        synthesizeLocalKokoro: async (payload) => {
          kokoroCalls.push({ ...payload });
          if (options.kokoroFails) {
            throw new Error("Local Kokoro voice failed (HTTP 503): Local voice is off");
          }
          const url = `blob:kokoro-${kokoroCalls.length}`;
          return { url, revoke: () => revoked.push(url) };
        },
        startStreamSynthesis: async (_prep, provider, payload) => {
          streamCalls.push({ provider, text: payload.text });
          return { url: `stream://${provider}` };
        },
        createStreamPlayer: (url, rate, volume) => {
          let finish: () => void = () => {};
          const done = new Promise<void>((resolve) => {
            finish = resolve;
          });
          return {
            kind: "stream",
            play: () => {
              plays.push({ url, rate, volume, finish });
              return done;
            },
            stop: () => finish(),
          };
        },
        createSystemPlayer: (text) => {
          systemSpoken.push(text);
          return { kind: "system", play: async () => {}, stop: () => {} };
        },
      });
      return { queue, kokoroCalls, streamCalls, systemSpoken, plays, revoked, probes };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    const say = (queue: VoiceNarrationQueue, threadKey: string, text: string) =>
      queue.enqueue({ threadKey, threadTitle: "Hub", environmentId: envId, text });

    it("Auto picks free local Kokoro over a paid ElevenLabs key, and frees the clip when it ends", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsSpeed: 1.25 });
      const h = createKokoroQueue();
      h.queue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable: true,
        localKokoroAvailable: true,
      });

      say(h.queue, keyA, "Kokoro speaks first.");
      await flushQueue(() => expect(h.plays).toHaveLength(1));
      expect(h.kokoroCalls).toEqual([
        { text: "Kokoro speaks first.", voice: "am_eric", speed: 1.25 },
      ]);
      expect(h.streamCalls).toEqual([]);
      // Kokoro already applied the speed, so playback runs at 1x and full volume.
      expect(h.plays[0]).toMatchObject({ url: "blob:kokoro-1", rate: 1, volume: 1 });
      expect(useVoiceModeStore.getState().effectiveTtsLabel).toBe("Local Kokoro");
      expect(h.revoked).toEqual([]);

      h.plays[0]!.finish();
      await flushQueue(() => expect(h.revoked).toEqual(["blob:kokoro-1"]));
      await flushQueue(() => expect(h.queue.isSpeaking()).toBe(false));
    });

    it("needs no T3 connection, and uses the thread's own Kokoro voice", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "local" });
      useVoiceModeStore.getState().setThreadVoice(keyA, { voiceId: "bf_emma", voiceName: "Emma" });
      const kokoroCalls: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        synthesizeLocalKokoro: async (payload) => {
          kokoroCalls.push(payload.voice);
          return { url: "blob:x" };
        },
        createStreamPlayer: () => ({ kind: "stream", play: async () => {}, stop: () => {} }),
      });
      queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      say(queue, keyA, "No connection needed.");
      await flushQueue(() => expect(kokoroCalls).toEqual(["bf_emma"]));
    });

    it("gives each open call its own Kokoro voice and keeps it for the whole call", async () => {
      const keyA = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: refA, title: "Garden lamps" });
      const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "local" });
      const kokoroCalls: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => null,
        synthesizeLocalKokoro: async (payload) => {
          kokoroCalls.push(payload.voice);
          return { url: "blob:x" };
        },
        createStreamPlayer: () => ({ kind: "stream", play: async () => {}, stop: () => {} }),
      });
      queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      say(queue, keyB, "The library opens at nine.");
      say(queue, keyA, "The garden lamps are on.");
      say(queue, keyB, "Bring the lamp book back.");
      await flushQueue(() => expect(kokoroCalls).toHaveLength(3));
      // Second in line takes the second voice; the first call takes the first, which is free.
      expect(kokoroCalls).toEqual(["af_heart", "am_eric", "af_heart"]);
    });

    it("frees the clip on stop and when a prefetched clip is dropped before it plays", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue();
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });

      say(h.queue, keyA, "First sentence plays.");
      say(h.queue, keyA, "Second sentence waits.");
      await flushQueue(() => {
        expect(h.plays).toHaveLength(1);
        // Lookahead already made the second clip.
        expect(h.kokoroCalls).toHaveLength(2);
      });

      h.queue.stopAll();
      await flushQueue(() =>
        expect([...h.revoked].sort()).toEqual(["blob:kokoro-1", "blob:kokoro-2"]),
      );
      expect(h.plays).toHaveLength(1);
    });

    it("plays a Kokoro whisper hushed and a little faster", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsSpeed: 1 });
      const h = createKokoroQueue();
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      h.queue.enqueue({
        threadKey: keyA,
        threadTitle: "Hub",
        environmentId: envId,
        text: "Quiet thought.",
        kind: "whisper",
      });
      await flushQueue(() => expect(h.plays).toHaveLength(1));
      expect(h.plays[0]).toMatchObject({ rate: 1.15, volume: 0.32 });
      expect(h.kokoroCalls[0]!.speed).toBe(1);
    });

    it("falls back to ElevenLabs when Kokoro answers 503, and stops asking Kokoro", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue({ kokoroFails: true });
      h.queue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable: true,
        localKokoroAvailable: true,
      });

      say(h.queue, keyA, "Server went away.");
      await flushQueue(() => expect(h.plays).toHaveLength(1));
      expect(h.kokoroCalls).toHaveLength(1);
      expect(h.streamCalls).toEqual([{ provider: "elevenlabs", text: "Server went away." }]);
      expect(useVoiceModeStore.getState().sessions[keyA]?.lastError).toContain(
        "Local Kokoro fell back to ElevenLabs",
      );

      h.plays[0]!.finish();
      say(h.queue, keyA, "Next sentence too.");
      await flushQueue(() => expect(h.plays).toHaveLength(2));
      expect(h.kokoroCalls).toHaveLength(1);
      expect(h.streamCalls.map((call) => call.provider)).toEqual(["elevenlabs", "elevenlabs"]);
    });

    it("asks the local voice server again after a failure, and goes back to Kokoro once it answers", async () => {
      vi.useFakeTimers();
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const options = { kokoroFails: true, probeAnswers: [false, true] };
      const h = createKokoroQueue(options);
      h.queue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable: true,
        localKokoroAvailable: true,
      });

      say(h.queue, keyA, "Server went away.");
      await flushQueue(() => expect(h.plays).toHaveLength(1));
      h.plays[0]!.finish();
      expect(h.probes).toEqual([]);

      // The server restarts; the first probe is still too early, the second finds it.
      options.kokoroFails = false;
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS);
      expect(h.probes).toEqual([1]);
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS);
      expect(h.probes).toEqual([1, 2]);

      say(h.queue, keyA, "Kokoro is back.");
      await flushQueue(() => expect(h.plays).toHaveLength(2));
      expect(h.plays[1]!.url).toBe("blob:kokoro-2");
      expect(h.streamCalls).toHaveLength(1);

      // Kokoro is up again, so no more probes are scheduled.
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS * 3);
      expect(h.probes).toEqual([1, 2]);
    });

    it("lets a ready startup probe win the first line", async () => {
      const key = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Porch Lamp" });
      const h = createKokoroQueue({ probeAnswers: [true] });
      say(h.queue, key, "Porch Lamp");
      await flushQueue(() => expect(h.plays).toHaveLength(1));
      expect(h.probes).toEqual([1]);
      expect(h.systemSpoken).toEqual([]);
      expect(h.kokoroCalls).toHaveLength(1);
      h.plays[0]!.finish();
      expect(KOKORO_REPROBE_MS).toBeLessThan(60_000);
    });

    it("asks once more promptly when Kokoro is off as Voice Mode starts, and stops once it is back", async () => {
      vi.useFakeTimers();
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      let answerProbe: (available: boolean) => void = () => {};
      const lateAnswer = new Promise<boolean>((resolve) => {
        answerProbe = resolve;
      });
      const h = createKokoroQueue({ probeAnswers: [lateAnswer] });

      // The join probe and the popover probe both find the server off: one retry, not two.
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: false });
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: false });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS);
      expect(h.probes).toEqual([1]);

      // The popover finds Kokoro first; the retry's late "off" changes nothing and asks no more.
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      answerProbe(false);
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS * 3);
      expect(h.probes).toEqual([1]);
      expect(vi.getTimerCount()).toBe(0);

      say(h.queue, keyA, "Kokoro is back.");
      await flushQueue(() => expect(h.plays.map((play) => play.url)).toEqual(["blob:kokoro-1"]));
      h.plays[0]!.finish();
    });

    it("keeps no Kokoro retry while Voice Mode has no thread", async () => {
      vi.useFakeTimers();
      const h = createKokoroQueue();

      // The settings popover can probe with Voice Mode off.
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: false });
      expect(vi.getTimerCount()).toBe(0);

      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: false });
      expect(vi.getTimerCount()).toBe(1);

      // Leaving unmounts the thread's runtime, which stops the thread.
      useVoiceModeStore.getState().leaveThread(keyA);
      h.queue.stopThread(keyA);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(KOKORO_REPROBE_MS);
      expect(h.probes).toEqual([]);
    });

    it("never sends a saved Kokoro voice id to the engine it falls back to", async () => {
      vi.useFakeTimers();
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsVoice: "am_eric" });
      const voices: Array<{ provider: string; voice: string }> = [];
      const systemVoices: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => fakeConnection,
        playChime: () => {},
        probeLocalKokoro: async () => ({ available: false }),
        synthesizeLocalKokoro: async () => {
          throw new Error("Local Kokoro voice failed (HTTP 503)");
        },
        startStreamSynthesis: async (_prep, provider, payload) => {
          voices.push({ provider, voice: payload.voice });
          return { url: "stream://x" };
        },
        createStreamPlayer: () => ({ kind: "stream", play: async () => {}, stop: () => {} }),
        createSystemPlayer: (_text, voice) => {
          systemVoices.push(voice);
          return { kind: "system", play: async () => {}, stop: () => {} };
        },
      });
      queue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable: true,
        localKokoroAvailable: true,
      });
      say(queue, keyA, "To ElevenLabs.");
      await flushQueue(() =>
        expect(voices).toEqual([{ provider: "elevenlabs", voice: DEFAULT_ELEVENLABS_VOICE_ID }]),
      );

      // With nothing else set up the System voice speaks, with its own default voice.
      queue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable: false,
        localKokoroAvailable: true,
      });
      say(queue, keyA, "To the System voice.");
      await flushQueue(() => expect(systemVoices).toEqual([""]));

      // T3's own Kokoro model does take the Kokoro voice.
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "local", ttsModel: "kokoro-82m" });
      say(queue, keyA, "To T3 Kokoro.");
      await flushQueue(() => expect(voices[1]).toEqual({ provider: "local", voice: "am_eric" }));

      // The Kokoro failure left one retry, and leaving Voice Mode clears it.
      expect(vi.getTimerCount()).toBe(1);
      useVoiceModeStore.getState().leaveThread(keyA);
      queue.stopThread(keyA);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("frees a prefetched clip whose thread was muted before it played", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue();
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });

      say(h.queue, keyA, "First sentence plays.");
      say(h.queue, keyA, "Second sentence is ready.");
      await flushQueue(() => {
        expect(h.plays).toHaveLength(1);
        expect(h.kokoroCalls).toHaveLength(2);
      });

      useVoiceModeStore.getState().setThreadMuted(keyA, true);
      h.plays[0]!.finish();
      await flushQueue(() =>
        expect([...h.revoked].sort()).toEqual(["blob:kokoro-1", "blob:kokoro-2"]),
      );
      expect(h.plays).toHaveLength(1);
    });

    it("falls back to the System voice when Kokoro fails and nothing else is set up", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue({ kokoroFails: true });
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });

      say(h.queue, keyA, "Never silent.");
      await flushQueue(() => expect(h.systemSpoken).toEqual(["Never silent."]));
      expect(h.streamCalls).toEqual([]);
    });

    it("keeps T3's own local model when one is picked, and Kokoro off when it is not ready", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore
        .getState()
        .updateSettings({ ttsProvider: "local", ttsModel: "pocket-tts-small" });
      const picked = createKokoroQueue();
      picked.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });
      say(picked.queue, keyA, "T3 local model.");
      await flushQueue(() => expect(picked.plays).toHaveLength(1));
      expect(picked.kokoroCalls).toEqual([]);
      expect(picked.streamCalls).toEqual([{ provider: "local", text: "T3 local model." }]);

      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsModel: "" });
      const offline = createKokoroQueue();
      offline.queue.setEnvironmentCapabilities({ elevenLabsKeyAvailable: true });
      say(offline.queue, keyA, "Kokoro not ready.");
      await flushQueue(() => expect(offline.plays).toHaveLength(1));
      expect(offline.kokoroCalls).toEqual([]);
      expect(offline.streamCalls.map((call) => call.provider)).toEqual(["elevenlabs"]);
    });

    it("honors an explicit ElevenLabs or Local Read Aloud pick under Auto", () => {
      const base = {
        preferredProvider: "auto" as const,
        preferredModel: "",
        localKokoroAvailable: true,
      };
      expect(prefersLocalKokoro({ ...base, readAloudProvider: "off" })).toBe(true);
      expect(prefersLocalKokoro({ ...base, readAloudProvider: undefined })).toBe(true);
      expect(prefersLocalKokoro({ ...base, readAloudProvider: "system" })).toBe(true);
      expect(prefersLocalKokoro({ ...base, readAloudProvider: "elevenlabs" })).toBe(false);
      expect(prefersLocalKokoro({ ...base, readAloudProvider: "local" })).toBe(false);
      expect(
        prefersLocalKokoro({ ...base, preferredProvider: "elevenlabs", readAloudProvider: "off" }),
      ).toBe(false);
      expect(
        prefersLocalKokoro({ ...base, preferredProvider: "system", readAloudProvider: "off" }),
      ).toBe(false);
      expect(
        prefersLocalKokoro({ ...base, localKokoroAvailable: false, readAloudProvider: "off" }),
      ).toBe(false);
    });
  });

  describe("whispered thinking", () => {
    interface FakePlay {
      readonly text: string;
      readonly rate: number;
      readonly volume: number;
      stopped: boolean;
      readonly finish: () => void;
    }

    function createWhisperQueue() {
      const synthesized: string[] = [];
      const plays: FakePlay[] = [];
      const chimes: string[] = [];
      const stops: Array<string | null> = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => fakeConnection,
        playChime: (tone) => chimes.push(tone),
        startStreamSynthesis: async (_prep, _provider, payload) => {
          synthesized.push(payload.text);
          return { url: payload.text };
        },
        createStreamPlayer: (url, rate, volume) => {
          let finish: () => void = () => {};
          const done = new Promise<void>((resolve) => {
            finish = resolve;
          });
          const play: FakePlay = { text: url, rate, volume, stopped: false, finish };
          return {
            kind: "stream",
            play: () => {
              plays.push(play);
              return done;
            },
            stop: () => {
              play.stopped = true;
              finish();
            },
          };
        },
      });
      queue.onStop((threadKey) => stops.push(threadKey));
      const say = (threadKey: string, text: string, kind?: "reply" | "whisper") =>
        queue.enqueue({
          threadKey,
          threadTitle: "Hub",
          environmentId: envId,
          text,
          ...(kind ? { kind } : {}),
        });
      return { queue, synthesized, plays, chimes, stops, say };
    }

    it("plays whispers hushed and slightly faster, keeps only the newest waiting thought, and never synthesizes dropped ones", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", ttsSpeed: 1 });
      const { queue, synthesized, plays, say } = createWhisperQueue();

      expect(say(keyA, "Thought one.", "whisper")).toBe(true);
      await flushQueue(() => expect(plays).toHaveLength(1));
      expect(plays[0]).toMatchObject({ text: "Thought one.", rate: 1.15, volume: 0.32 });
      expect(useVoiceModeStore.getState().speakingKind).toBe("whisper");
      // A thought must never linger as the thread's last spoken reply.
      expect(useVoiceModeStore.getState().sessions[keyA]?.lastCaption).toBeNull();

      say(keyA, "Thought two.", "whisper");
      say(keyA, "Thought three.", "whisper");
      expect(useVoiceModeStore.getState().queuedSpeechCount).toBe(1);

      plays[0]!.finish();
      await flushQueue(() => expect(plays).toHaveLength(2));
      expect(plays[1]!.text).toBe("Thought three.");
      expect(synthesized).toEqual(["Thought one.", "Thought three."]);

      plays[1]!.finish();
      await flushQueue(() => expect(queue.isSpeaking()).toBe(false));
      await flushQueue(() => expect(useVoiceModeStore.getState().speakingKind).toBeNull());
    });

    it("cuts whispers for one thread without firing onStop, then plays the reply at full volume", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", ttsSpeed: 1 });
      const { queue, plays, stops, say } = createWhisperQueue();

      say(keyA, "Thought one.", "whisper");
      await flushQueue(() => expect(plays).toHaveLength(1));
      say(keyA, "Thought two.", "whisper");

      queue.stopWhispersForThread(keyB);
      expect(plays[0]!.stopped).toBe(false);

      queue.stopWhispersForThread(keyA);
      expect(plays[0]!.stopped).toBe(true);
      expect(queue.isSpeaking()).toBe(false);
      expect(useVoiceModeStore.getState()).toMatchObject({
        speakingThreadKey: null,
        speakingKind: null,
        queuedSpeechCount: 0,
      });

      say(keyA, "Here is the answer.");
      await flushQueue(() => expect(plays).toHaveLength(2));
      expect(plays[1]).toMatchObject({ text: "Here is the answer.", rate: 1, volume: 1 });
      expect(useVoiceModeStore.getState().speakingKind).toBe("reply");

      // A reply is never preempted by later thinking, and stopping whispers leaves it alone.
      expect(say(keyA, "Late thought.", "whisper")).toBe(false);
      queue.stopWhispersForThread(keyA);
      expect(plays[1]!.stopped).toBe(false);
      expect(stops).toEqual([]);
    });

    it("lets another thread's reply cut in at once, still announced as a speaker change", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", ttsSpeed: 1 });
      const { plays, chimes, say } = createWhisperQueue();

      say(keyA, "Reply from A.");
      await flushQueue(() => expect(plays).toHaveLength(1));
      plays[0]!.finish();

      await flushQueue(() => expect(useVoiceModeStore.getState().speakingKind).toBeNull());
      say(keyB, "Thought from B.", "whisper");
      await flushQueue(() => expect(plays).toHaveLength(2));
      expect(plays[1]!.text).toBe("Thought from B.");
      expect(chimes).toEqual([]);

      say(keyB, "Reply from B.");
      await flushQueue(() => expect(plays).toHaveLength(3));
      expect(plays[1]!.stopped).toBe(true);
      expect(plays[2]!.text).toBe("In Hub: Reply from B.");
      expect(chimes).toEqual(["switch"]);
    });

    it("hushes the System voice too", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "system", ttsSpeed: 1.5 });
      const calls: Array<{ readonly rate: number; readonly volume: number }> = [];
      const queue = new VoiceNarrationQueue({
        createSystemPlayer: (_text, _voice, rate, _language, volume) => {
          calls.push({ rate, volume });
          return { kind: "system", play: async () => {}, stop: () => {} };
        },
      });
      queue.enqueue({
        threadKey: keyA,
        threadTitle: "Hub",
        environmentId: envId,
        text: "Quiet thought.",
        kind: "whisper",
      });
      await flushQueue(() => expect(calls).toHaveLength(1));
      expect(calls[0]!.volume).toBe(0.32);
      expect(calls[0]!.rate).toBeCloseTo(1.725);
    });
  });
});

// Issue #22: Voice Mode read a progress line aloud over Daniel while he was mid-sentence.
// Rule: never play speech while the user is talking or mid-pause; play it once they are done.
describe("VoiceNarrationQueue while the user is talking (#22)", () => {
  beforeEach(() => {
    useVoiceModeStore.getState().resetAllForTests();
  });

  function makeQueue(options: { readonly synthesisGate?: Promise<void> } = {}) {
    const startedPlays: Array<{ text: string; finish: () => void }> = [];
    const queue = new VoiceNarrationQueue({
      resolveConnection: () => fakeConnection,
      playChime: () => {},
      startStreamSynthesis: async (_prep, _provider, payload) => {
        await options.synthesisGate;
        return { url: payload.text };
      },
      createStreamPlayer: (url) => {
        let resolvePlay: () => void = () => {};
        const done = new Promise<void>((r) => {
          resolvePlay = r;
        });
        return {
          kind: "stream",
          play: () => {
            startedPlays.push({ text: url, finish: resolvePlay });
            return done;
          },
          stop: () => resolvePlay(),
        };
      },
    });
    queue.setEnvironmentCapabilities({ elevenLabsKeyAvailable: true });
    return { queue, startedPlays };
  }

  /** Lets the queue's promise chain (synthesis, then play) run to wherever it stops. */
  async function settle() {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  }

  it("agent busy + user starts talking + short pause: holds the progress line until the user is done", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Everything" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });
    const { queue, startedPlays } = makeQueue();

    // The agent is busy mid-turn; the user starts talking.
    useVoiceModeStore.getState().setMicState({ micPhase: "speech-detected" });
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Everything",
      environmentId: envId,
      text: "Now adding the pictures to issues 13 and 19.",
    });
    await settle();
    expect(startedPlays).toHaveLength(0);

    // A short pause: the clip is held for stitching, the user may go on talking.
    useVoiceModeStore.getState().setMicState({ micPhase: "listening" });
    useVoiceModeStore.getState().setStitchPending(true);
    await settle();
    expect(startedPlays).toHaveLength(0);

    // The user is done: the line may play now.
    useVoiceModeStore.getState().setStitchPending(false);
    await flushQueue(() => {
      expect(startedPlays.map((p) => p.text)).toEqual([
        "Now adding the pictures to issues 13 and 19.",
      ]);
    });
    startedPlays[0]!.finish();
  });

  const line = (threadKey: string, text: string, kind?: "whisper") => ({
    threadKey,
    threadTitle: "Everything",
    environmentId: envId,
    text,
    ...(kind ? { kind } : {}),
  });

  it("is not speaking while a line waits, so the mic keeps its normal threshold", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Everything" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });
    const { queue, startedPlays } = makeQueue();

    useVoiceModeStore.getState().setMicState({ micPhase: "speech-detected" });
    queue.enqueue(line(keyA, "Checking the build."));
    queue.enqueue(line(keyA, "A passing thought.", "whisper"));
    await settle();
    expect(queue.isSpeaking()).toBe(false);
    expect(useVoiceModeStore.getState().speakingThreadKey).toBeNull();
    expect(useVoiceModeStore.getState().queuedSpeechCount).toBe(1);

    useVoiceModeStore.getState().setMicState({ micPhase: "listening" });
    await flushQueue(() => expect(queue.isSpeaking()).toBe(true));
    // The thought was dropped while the user talked; only the real line plays.
    expect(startedPlays.map((p) => p.text)).toEqual(["Checking the build."]);
    startedPlays[0]!.finish();
    await flushQueue(() => expect(queue.isSpeaking()).toBe(false));
  });

  it("a line made while the user starts talking waits, ready, until they are done", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Everything" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });
    let finishSynthesis: () => void = () => {};
    const synthesisGate = new Promise<void>((resolve) => {
      finishSynthesis = resolve;
    });
    const { queue, startedPlays } = makeQueue({ synthesisGate });

    queue.enqueue(line(keyA, "Running the tests now."));
    await settle();
    expect(useVoiceModeStore.getState().speakingThreadKey).toBe(keyA);

    useVoiceModeStore.getState().setMicState({ micPhase: "speech-detected" });
    finishSynthesis();
    await settle();
    expect(startedPlays).toHaveLength(0);
    expect(queue.isSpeaking()).toBe(false);
    expect(useVoiceModeStore.getState().speakingThreadKey).toBeNull();

    useVoiceModeStore.getState().setMicState({ micPhase: "listening" });
    await flushQueue(() =>
      expect(startedPlays.map((p) => p.text)).toEqual(["Running the tests now."]),
    );
    startedPlays[0]!.finish();
  });

  it("stopAll, speaker mute and leaving the call cancel a waiting line", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Everything" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs" });
    const { queue, startedPlays } = makeQueue();
    const talk = () => useVoiceModeStore.getState().setMicState({ micPhase: "speech-detected" });
    const stopTalking = () => useVoiceModeStore.getState().setMicState({ micPhase: "listening" });

    talk();
    queue.enqueue(line(keyA, "Dropped by stop."));
    await settle();
    queue.stopAll();
    expect(useVoiceModeStore.getState().queuedSpeechCount).toBe(0);
    stopTalking();
    await settle();

    talk();
    queue.enqueue(line(keyA, "Dropped by mute."));
    await settle();
    useVoiceModeStore.getState().setSpeakerMuted(true);
    stopTalking();
    await settle();
    useVoiceModeStore.getState().setSpeakerMuted(false);

    talk();
    queue.enqueue(line(keyA, "Dropped by leaving."));
    await settle();
    useVoiceModeStore.getState().leaveThread(keyA);
    stopTalking();
    await settle();

    expect(startedPlays).toEqual([]);
    expect(queue.isSpeaking()).toBe(false);
  });

  it("emits onLineEnd once per played non-whisper line, captures playedChars on barge-in, and skips whispers or aborted queued lines", async () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Garden plan" });
    useVoiceModeStore.getState().updateSettings({ ttsProvider: "system" });

    const played: Array<{
      text: string;
      finish: () => void;
      setChars: (n: number | undefined) => void;
    }> = [];
    const queue = new VoiceNarrationQueue({
      resolveConnection: () => fakeConnection,
      playChime: () => {},
      createSystemPlayer: (text) => {
        let resolvePlay: () => void = () => {};
        let chars: number | undefined;
        const done = new Promise<void>((r) => {
          resolvePlay = r;
        });
        return {
          kind: "system",
          playedChars: () => chars,
          play: () => {
            played.push({
              text,
              finish: resolvePlay,
              setChars: (n) => {
                chars = n;
              },
            });
            return done;
          },
          stop: () => resolvePlay(),
        };
      },
    });

    const events: NarrationLineEnd[] = [];
    const unsubscribe = queue.onLineEnd((event) => events.push(event));

    // 1. Whisper plays and finishes -> NEVER emitted.
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "Checking the porch lamp.",
      kind: "whisper",
    });
    await flushQueue(() => expect(played).toHaveLength(1));
    played[0]!.finish();
    await flushQueue(() => expect(queue.isSpeaking()).toBe(false));
    expect(events).toEqual([]);

    // 2. Normal thread reply finishes -> emitted once with interrupted: false.
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "The porch lamp is wired.",
    });
    await flushQueue(() => expect(played).toHaveLength(2));
    played[1]!.setChars(24);
    played[1]!.finish();
    await flushQueue(() => expect(events).toHaveLength(1));
    expect(events[0]).toEqual({
      threadKey: keyA,
      threadTitle: "Garden plan",
      speaker: "thread",
      text: "The porch lamp is wired.",
      interrupted: false,
      playedChars: 24,
    });

    // 3. Playing thread line interrupted with known playedChars; queued line behind it never started.
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "The garden shed roof is sealed.",
    });
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "The paint shop opens at noon.",
    });
    await flushQueue(() => expect(played).toHaveLength(3));
    played[2]!.setChars(15);
    queue.stopAll();
    // Flush microtasks to verify handle.play() settling after stopAll does NOT double-emit.
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({
      threadKey: keyA,
      threadTitle: "Garden plan",
      speaker: "thread",
      text: "The garden shed roof is sealed.",
      interrupted: true,
      playedChars: 15,
    });

    // 4. Interrupted line with unknown playedChars (undefined) preserves undefined via stopThread.
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "Paint shop primer is dry.",
    });
    await flushQueue(() => expect(played).toHaveLength(4));
    queue.stopThread(keyA);
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toHaveLength(3);
    expect(events[2]).toEqual({
      threadKey: keyA,
      threadTitle: "Garden plan",
      speaker: "thread",
      text: "Paint shop primer is dry.",
      interrupted: true,
      playedChars: undefined,
    });

    // 5. Unsubscribing stops further notifications.
    unsubscribe();
    queue.enqueue({
      threadKey: keyA,
      threadTitle: "Garden plan",
      environmentId: envId,
      text: "Porch gate latch is tight.",
    });
    await flushQueue(() => expect(played).toHaveLength(5));
    played[4]!.finish();
    await flushQueue(() => expect(queue.isSpeaking()).toBe(false));
    expect(events).toHaveLength(3);
  });
});
