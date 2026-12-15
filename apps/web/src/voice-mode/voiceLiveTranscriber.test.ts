import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { EnvironmentSpeechStatus, SpeechStreamText } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createLiveSpeechStream,
  type LiveSpeechStreamDrivers,
  type OpenSpeechStreamHandle,
} from "./voiceLiveTranscriber";

const fakePrepared = { httpBaseUrl: "http://127.0.0.1:3773" } as PreparedConnection;

const streamingReadyStatus: EnvironmentSpeechStatus = {
  supported: true,
  state: "ready",
  modelId: "handy-computer/parakeet-unified-en-0.6b-gguf",
  model: "Parakeet Unified English 0.6B",
  size: 731_357_568,
  supportsStreaming: true,
  supportsBufferedStreaming: true,
  supportsModelLinking: true,
  supportsStreamPcm16: true,
  supportsConcurrentPreparation: true,
  supportsTranslation: false,
  languages: ["en"],
  supportsLanguageDetection: false,
  acceleration: "auto",
  benchmarkTier: "accelerated",
  modelUnloadTimeout: "min_15",
  modelLoadState: "loaded",
  gpuDevices: [],
};

const defaultOptions = {
  speechLanguage: "auto",
  speechTranslateToEnglish: false,
  speechSilenceFiltering: true,
  speechRemoveFillerWords: true,
  speechCorrectionWord: "",
  speechCustomWords: [],
  speechHints: [],
};

function makeChunk(value: number, length = 1_600): Float32Array {
  const arr = new Float32Array(length);
  arr[0] = value;
  return arr;
}

describe("createLiveSpeechStream", () => {
  it("buffers pre-connect chunks, flushes them in order, emits live partials, and resolves final text", async () => {
    const urlDeferred = Promise.withResolvers<string>();
    const fedChunks: number[] = [];
    let emitText: ((text: SpeechStreamText) => void) | null = null;
    const partials: SpeechStreamText[] = [];
    let seenEncoding: string | null = null;

    const drivers: LiveSpeechStreamDrivers = {
      getSpeechStatus: async () => streamingReadyStatus,
      getStreamUrl: () => urlDeferred.promise,
      getTranscriptionOptions: () => defaultOptions,
      handoffSettleMs: 0,
      openStream: (input) => {
        seenEncoding = input.audioEncoding;
        emitText = input.onText;
        const handle: OpenSpeechStreamHandle = {
          feed: (pcm) => {
            fedChunks.push(pcm[0] ?? 0);
          },
          finish: async () => "check the deployment status",
          cancel: () => {},
        };
        return handle;
      },
    };

    const live = createLiveSpeechStream({
      prepared: fakePrepared,
      onPartial: (text) => partials.push(text),
      drivers,
    });

    // Feed pre-roll & early speech before WS ticket arrives.
    live.feed(makeChunk(1));
    live.feed(makeChunk(2));
    expect(fedChunks).toEqual([]);

    // Ticket resolves -> stream opens with PCM16 and flushes buffered chunks immediately.
    urlDeferred.resolve("ws://127.0.0.1:3773/api/voice/stream?wsTicket=test");
    await vi.waitFor(() => expect(fedChunks).toEqual([1, 2]));
    expect(seenEncoding).toBe("pcm16");

    // Live chunks go straight through and partial text updates arrive in real time.
    live.feed(makeChunk(3));
    expect(fedChunks).toEqual([1, 2, 3]);

    emitText!({ committed: "check the", tentative: "deploy" });
    expect(partials).toEqual([{ committed: "check the", tentative: "deploy" }]);

    const result = await live.finish();
    expect(result).toEqual({
      text: "check the deployment status",
      routeLabel: "Live Local STT",
    });
    await live.closed;
  });

  it("serializes consecutive streams behind waitForPrevious so the server lock never collides", async () => {
    const events: string[] = [];
    const prevClosed = Promise.withResolvers<void>();

    const drivers: LiveSpeechStreamDrivers = {
      getSpeechStatus: async () => {
        events.push("status");
        return streamingReadyStatus;
      },
      getStreamUrl: async () => {
        events.push("url");
        return "ws://127.0.0.1:3773/api/voice/stream";
      },
      getTranscriptionOptions: () => defaultOptions,
      handoffSettleMs: 5,
      openStream: () => {
        events.push("open");
        return {
          feed: () => {},
          finish: async () => "second sentence",
          cancel: () => {},
        };
      },
    };

    const second = createLiveSpeechStream({
      prepared: fakePrepared,
      waitForPrevious: prevClosed.promise,
      onPartial: () => {},
      drivers,
    });

    second.feed(makeChunk(1));
    await Promise.resolve();
    await Promise.resolve();
    // Must not open while previous stream is still closing.
    expect(events).toEqual([]);

    prevClosed.resolve();
    const res = await second.finish();
    expect(events).toEqual(["status", "url", "open"]);
    expect(res?.text).toBe("second sentence");
  });

  it("keeps the final transcript when a final-text observer throws", async () => {
    const drivers: LiveSpeechStreamDrivers = {
      getSpeechStatus: async () => streamingReadyStatus,
      getStreamUrl: async () => "ws://127.0.0.1:3773/api/voice/stream",
      getTranscriptionOptions: () => defaultOptions,
      handoffSettleMs: 0,
      openStream: () => ({
        feed: () => {},
        finish: async () => "kept sentence",
        cancel: () => {},
      }),
    };
    const seen: string[] = [];
    const live = createLiveSpeechStream({
      prepared: fakePrepared,
      onPartial: () => {},
      onFinal: (text) => {
        seen.push(text);
        throw new Error("observer failed");
      },
      drivers,
    });
    live.feed(makeChunk(1));
    const result = await live.finish();
    expect(seen).toEqual(["kept sentence"]);
    expect(result?.text).toBe("kept sentence");
    await live.closed;
  });

  it("returns null on transport failure so callers fall back cleanly to batch PCM16", async () => {
    const drivers: LiveSpeechStreamDrivers = {
      getSpeechStatus: async () => streamingReadyStatus,
      getStreamUrl: async () => "ws://127.0.0.1:3773/api/voice/stream",
      getTranscriptionOptions: () => defaultOptions,
      handoffSettleMs: 0,
      openStream: () => ({
        feed: () => {},
        finish: async () => {
          throw new Error("socket closed");
        },
        cancel: () => {},
      }),
    };

    const live = createLiveSpeechStream({
      prepared: fakePrepared,
      onPartial: () => {},
      drivers,
    });
    live.feed(makeChunk(1));
    const result = await live.finish();
    expect(result).toBeNull();
    await live.closed;
  });

  it("cancels cleanly and rejects without falling back when caller aborts finish", async () => {
    const cancelSpy = vi.fn();
    const finishDeferred = Promise.withResolvers<string>();

    const drivers: LiveSpeechStreamDrivers = {
      getSpeechStatus: async () => streamingReadyStatus,
      getStreamUrl: async () => "ws://127.0.0.1:3773/api/voice/stream",
      getTranscriptionOptions: () => defaultOptions,
      handoffSettleMs: 0,
      openStream: () => ({
        feed: () => {},
        finish: () => finishDeferred.promise,
        cancel: cancelSpy,
      }),
    };

    const live = createLiveSpeechStream({
      prepared: fakePrepared,
      onPartial: () => {},
      drivers,
    });
    const callerAbort = new AbortController();
    const pending = live.finish(callerAbort.signal);
    await vi.waitFor(() => expect(cancelSpy).not.toHaveBeenCalled());
    callerAbort.abort();
    await expect(pending).rejects.toThrow();
    await live.closed;
  });
});
