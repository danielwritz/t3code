import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, SpeechSynthesisCatalog, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useVoiceModeStore } from "./voiceModeStore";
import { prefersLocalKokoro, VoiceNarrationQueue } from "./voiceNarrationQueue";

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

    await vi.waitFor(() => {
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
    }

    function createKokoroQueue(options: { readonly kokoroFails?: boolean } = {}): KokoroHarness {
      const kokoroCalls: KokoroHarness["kokoroCalls"] = [];
      const streamCalls: KokoroHarness["streamCalls"] = [];
      const systemSpoken: string[] = [];
      const plays: KokoroHarness["plays"] = [];
      const revoked: string[] = [];
      const queue = new VoiceNarrationQueue({
        resolveConnection: () => fakeConnection,
        playChime: () => {},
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
      return { queue, kokoroCalls, streamCalls, systemSpoken, plays, revoked };
    }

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
      await vi.waitFor(() => expect(h.plays).toHaveLength(1));
      expect(h.kokoroCalls).toEqual([
        { text: "Kokoro speaks first.", voice: "am_eric", speed: 1.25 },
      ]);
      expect(h.streamCalls).toEqual([]);
      // Kokoro already applied the speed, so playback runs at 1x and full volume.
      expect(h.plays[0]).toMatchObject({ url: "blob:kokoro-1", rate: 1, volume: 1 });
      expect(useVoiceModeStore.getState().effectiveTtsLabel).toBe("Local Kokoro");
      expect(h.revoked).toEqual([]);

      h.plays[0]!.finish();
      await vi.waitFor(() => expect(h.revoked).toEqual(["blob:kokoro-1"]));
      await vi.waitFor(() => expect(h.queue.isSpeaking()).toBe(false));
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
      await vi.waitFor(() => expect(kokoroCalls).toEqual(["bf_emma"]));
    });

    it("frees the clip on stop and when a prefetched clip is dropped before it plays", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue();
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });

      say(h.queue, keyA, "First sentence plays.");
      say(h.queue, keyA, "Second sentence waits.");
      await vi.waitFor(() => {
        expect(h.plays).toHaveLength(1);
        // Lookahead already made the second clip.
        expect(h.kokoroCalls).toHaveLength(2);
      });

      h.queue.stopAll();
      await vi.waitFor(() =>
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
      await vi.waitFor(() => expect(h.plays).toHaveLength(1));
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
      await vi.waitFor(() => expect(h.plays).toHaveLength(1));
      expect(h.kokoroCalls).toHaveLength(1);
      expect(h.streamCalls).toEqual([{ provider: "elevenlabs", text: "Server went away." }]);
      expect(useVoiceModeStore.getState().sessions[keyA]?.lastError).toContain(
        "Local Kokoro fell back to ElevenLabs",
      );

      h.plays[0]!.finish();
      say(h.queue, keyA, "Next sentence too.");
      await vi.waitFor(() => expect(h.plays).toHaveLength(2));
      expect(h.kokoroCalls).toHaveLength(1);
      expect(h.streamCalls.map((call) => call.provider)).toEqual(["elevenlabs", "elevenlabs"]);
    });

    it("falls back to the System voice when Kokoro fails and nothing else is set up", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto" });
      const h = createKokoroQueue({ kokoroFails: true });
      h.queue.setEnvironmentCapabilities({ localKokoroAvailable: true });

      say(h.queue, keyA, "Never silent.");
      await vi.waitFor(() => expect(h.systemSpoken).toEqual(["Never silent."]));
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
      await vi.waitFor(() => expect(picked.plays).toHaveLength(1));
      expect(picked.kokoroCalls).toEqual([]);
      expect(picked.streamCalls).toEqual([{ provider: "local", text: "T3 local model." }]);

      useVoiceModeStore.getState().updateSettings({ ttsProvider: "auto", ttsModel: "" });
      const offline = createKokoroQueue();
      offline.queue.setEnvironmentCapabilities({ elevenLabsKeyAvailable: true });
      say(offline.queue, keyA, "Kokoro not ready.");
      await vi.waitFor(() => expect(offline.plays).toHaveLength(1));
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
      await vi.waitFor(() => expect(plays).toHaveLength(1));
      expect(plays[0]).toMatchObject({ text: "Thought one.", rate: 1.15, volume: 0.32 });
      expect(useVoiceModeStore.getState().speakingKind).toBe("whisper");
      // A thought must never linger as the thread's last spoken reply.
      expect(useVoiceModeStore.getState().sessions[keyA]?.lastCaption).toBeNull();

      say(keyA, "Thought two.", "whisper");
      say(keyA, "Thought three.", "whisper");
      expect(useVoiceModeStore.getState().queuedSpeechCount).toBe(1);

      plays[0]!.finish();
      await vi.waitFor(() => expect(plays).toHaveLength(2));
      expect(plays[1]!.text).toBe("Thought three.");
      expect(synthesized).toEqual(["Thought one.", "Thought three."]);

      plays[1]!.finish();
      await vi.waitFor(() => expect(queue.isSpeaking()).toBe(false));
      await vi.waitFor(() => expect(useVoiceModeStore.getState().speakingKind).toBeNull());
    });

    it("cuts whispers for one thread without firing onStop, then plays the reply at full volume", async () => {
      const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", ttsSpeed: 1 });
      const { queue, plays, stops, say } = createWhisperQueue();

      say(keyA, "Thought one.", "whisper");
      await vi.waitFor(() => expect(plays).toHaveLength(1));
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
      await vi.waitFor(() => expect(plays).toHaveLength(2));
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
      const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
      useVoiceModeStore.getState().updateSettings({ ttsProvider: "elevenlabs", ttsSpeed: 1 });
      const { plays, chimes, say } = createWhisperQueue();

      say(keyA, "Reply from A.");
      await vi.waitFor(() => expect(plays).toHaveLength(1));
      plays[0]!.finish();

      await vi.waitFor(() => expect(useVoiceModeStore.getState().speakingKind).toBeNull());
      say(keyB, "Thought from B.", "whisper");
      await vi.waitFor(() => expect(plays).toHaveLength(2));
      expect(plays[1]!.text).toBe("Thought from B.");
      expect(chimes).toEqual([]);

      say(keyB, "Reply from B.");
      await vi.waitFor(() => expect(plays).toHaveLength(3));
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
      await vi.waitFor(() => expect(calls).toHaveLength(1));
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
    await vi.waitFor(() => {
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
    await vi.waitFor(() => expect(queue.isSpeaking()).toBe(true));
    // The thought was dropped while the user talked; only the real line plays.
    expect(startedPlays.map((p) => p.text)).toEqual(["Checking the build."]);
    startedPlays[0]!.finish();
    await vi.waitFor(() => expect(queue.isSpeaking()).toBe(false));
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
    await vi.waitFor(() =>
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
});
