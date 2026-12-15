// Fork-only: real-time WebSocket streaming transcription for Voice Mode using T3's stock
// `/api/voice/stream` endpoint (`openSpeechStream`) + per-connection status caching and prewarm.
// Streams 16-bit PCM chunks live while the user speaks so Parakeet/Nemotron/Voxtral emits partial
// words in real time and finalizes in ~70–150 ms when the user pauses.
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
  prewarmEnvironmentSpeech,
} from "@t3tools/client-runtime/voice-input";
import type {
  EnvironmentSpeechStatus,
  SpeechAudioEncoding,
  SpeechStreamText,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import { mSource as m, msg } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";

const MAX_PENDING_SAMPLES = 16_000 * 90;
const STREAM_CONNECT_TIMEOUT_MS = 12_000;
const STREAM_FINISH_TIMEOUT_MS = 25_000;
/** Brief settle window after a prior socket closes so the server scope releases `activeOperation`. */
const STREAM_HANDOFF_SETTLE_MS = 45;

export interface LiveSpeechStreamResult {
  readonly text: string;
  readonly routeLabel: string;
}

export interface LiveSpeechStreamHandle {
  readonly feed: (pcm: Float32Array) => void;
  /**
   * Finalizes the live stream and returns the final transcript, or `null` if streaming was
   * unavailable/errored so the caller can seamlessly fall back to batch PCM16 transcription.
   * Rejects if `signal` aborts.
   */
  readonly finish: (signal?: AbortSignal) => Promise<LiveSpeechStreamResult | null>;
  readonly cancel: () => void;
  /** Resolves once the underlying WebSocket/connect attempt has finished or cancelled. */
  readonly closed: Promise<void>;
}

export interface OpenSpeechStreamHandle {
  readonly feed: (pcm: Float32Array) => void;
  readonly finish: () => Promise<string>;
  readonly cancel: () => void;
}

export interface LiveSpeechStreamDrivers {
  readonly getSpeechStatus: (
    prepared: PreparedConnection,
    signal: AbortSignal,
  ) => Promise<EnvironmentSpeechStatus>;
  readonly getStreamUrl: (prepared: PreparedConnection, signal: AbortSignal) => Promise<string>;
  readonly openStream: (input: {
    readonly url: string;
    readonly options: SpeechTranscriptionOptions;
    readonly audioEncoding: SpeechAudioEncoding;
    readonly partialText: boolean;
    readonly signal: AbortSignal;
    readonly canSend: () => boolean;
    readonly onText: (text: SpeechStreamText) => void;
    readonly onError: (error: Error) => void;
  }) => OpenSpeechStreamHandle;
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly handoffSettleMs: number;
}

const statusCache = new WeakMap<PreparedConnection, Promise<EnvironmentSpeechStatus>>();
const lastStreamClosedAt = new WeakMap<PreparedConnection, number>();

export function buildVoiceTranscriptionOptions(): SpeechTranscriptionOptions {
  const settings = getClientSettings();
  return {
    speechLanguage: settings?.speechLanguage ?? "auto",
    speechTranslateToEnglish: settings?.speechTranslateToEnglish ?? false,
    speechSilenceFiltering: settings?.speechSilenceFiltering ?? true,
    speechRemoveFillerWords: settings?.speechRemoveFillerWords ?? true,
    speechCorrectionWord: settings?.speechCorrectionWord ?? "",
    speechCustomWords: settings?.speechCustomWords ?? [],
    speechHints: [],
  };
}

/** Caches `GET /api/voice/status` per prepared connection so every utterance avoids a redundant RTT. */
export function getCachedSpeechStatus(
  prepared: PreparedConnection,
  options?: { readonly refresh?: boolean; readonly signal?: AbortSignal },
): Promise<EnvironmentSpeechStatus> {
  if (!options?.refresh) {
    const cached = statusCache.get(prepared);
    if (cached) return cached;
  }
  const probe = runEnvironmentSpeech(
    getEnvironmentSpeechStatus(prepared),
    options?.signal ? { signal: options.signal } : undefined,
  );
  statusCache.set(prepared, probe);
  probe.then(
    (status) => {
      if (
        statusCache.get(prepared) === probe &&
        status.supported &&
        status.state === "missing-model"
      ) {
        statusCache.delete(prepared);
      }
    },
    () => {
      if (statusCache.get(prepared) === probe) {
        statusCache.delete(prepared);
      }
    },
  );
  return probe;
}

export function invalidateCachedSpeechStatus(prepared: PreparedConnection): void {
  statusCache.delete(prepared);
}

/**
 * Loads the local speech model (e.g. Parakeet Unified 0.6B) + Silero VAD onto GPU/CPU as soon as
 * Voice Mode connects, eliminating the multi-second cold-load wait on the first spoken sentence.
 */
export function prewarmVoiceSpeech(prepared: PreparedConnection): void {
  void getCachedSpeechStatus(prepared).catch(() => undefined);
  prewarmEnvironmentSpeech(prepared, runEnvironmentSpeech, () => true);
}

const DEFAULT_LIVE_STREAM_DRIVERS: LiveSpeechStreamDrivers = {
  getSpeechStatus: (prepared, signal) => getCachedSpeechStatus(prepared, { signal }),
  getStreamUrl: (prepared, signal) =>
    runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(prepared), { signal }),
  openStream: (input) => openSpeechStream(input),
  getTranscriptionOptions: buildVoiceTranscriptionOptions,
  handoffSettleMs: STREAM_HANDOFF_SETTLE_MS,
};

function makeAbortError(): Error {
  return typeof DOMException !== "undefined"
    ? new DOMException("Voice transcription was cancelled.", "AbortError")
    : new Error("Voice transcription was cancelled.");
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = globalThis.setTimeout(() => {
      cleanup();
      reject(new Error("Live transcription timed out."));
    }, timeoutMs);
    const onAbort = () => {
      cleanup();
      reject(makeAbortError());
    };
    const cleanup = () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Opens one real-time speech stream tied to a single spoken utterance.
 * Chunks fed before the WebSocket finishes opening are buffered and flushed immediately on ready.
 */
export function createLiveSpeechStream(input: {
  readonly prepared: PreparedConnection;
  readonly onPartial: (text: SpeechStreamText) => void;
  readonly onFinal?: (text: string) => void;
  readonly waitForPrevious?: Promise<void>;
  readonly drivers?: Partial<LiveSpeechStreamDrivers>;
}): LiveSpeechStreamHandle {
  const drivers: LiveSpeechStreamDrivers = input.drivers
    ? { ...DEFAULT_LIVE_STREAM_DRIVERS, ...input.drivers }
    : DEFAULT_LIVE_STREAM_DRIVERS;

  const abort = new AbortController();
  const closedDeferred = Promise.withResolvers<void>();
  let closedResolved = false;
  const markClosed = () => {
    if (closedResolved) return;
    closedResolved = true;
    lastStreamClosedAt.set(input.prepared, Date.now());
    closedDeferred.resolve();
  };

  let pendingChunks: Float32Array[] = [];
  let pendingSamples = 0;
  let stream: OpenSpeechStreamHandle | null = null;
  let routeLabel = m(msg("Live Local STT"));
  let cancelled = false;
  let failed = false;
  let finishRequested = false;

  const connectPromise: Promise<boolean> = (async () => {
    try {
      if (input.waitForPrevious) {
        await input.waitForPrevious.catch(() => undefined);
      }
      if (cancelled || abort.signal.aborted) {
        markClosed();
        return false;
      }
      const lastClosed = lastStreamClosedAt.get(input.prepared);
      if (lastClosed !== undefined && drivers.handoffSettleMs > 0) {
        const remaining = drivers.handoffSettleMs - (Date.now() - lastClosed);
        if (remaining > 0) {
          await sleep(remaining, abort.signal);
        }
      }
      if (cancelled || abort.signal.aborted) {
        markClosed();
        return false;
      }

      const status = await withDeadline(
        drivers.getSpeechStatus(input.prepared, abort.signal),
        STREAM_CONNECT_TIMEOUT_MS,
        abort.signal,
      );
      if (cancelled || abort.signal.aborted) {
        markClosed();
        return false;
      }

      const canStream =
        status.supported &&
        status.state !== "missing-model" &&
        (status.supportsStreaming === true || status.supportsBufferedStreaming === true);
      if (!canStream) {
        failed = true;
        pendingChunks = [];
        markClosed();
        return false;
      }

      routeLabel = status.supportsStreaming ? m(msg("Live Local STT")) : m(msg("Local STT"));

      const url = await withDeadline(
        drivers.getStreamUrl(input.prepared, abort.signal),
        STREAM_CONNECT_TIMEOUT_MS,
        abort.signal,
      );
      if (cancelled || abort.signal.aborted) {
        markClosed();
        return false;
      }

      const audioEncoding: SpeechAudioEncoding = status.supportsStreamPcm16 ? "pcm16" : "float32";
      const opened = drivers.openStream({
        url,
        options: drivers.getTranscriptionOptions(),
        audioEncoding,
        partialText: true,
        signal: abort.signal,
        canSend: () => !cancelled && !abort.signal.aborted,
        onText: (text) => {
          if (!cancelled && !abort.signal.aborted) {
            input.onPartial(text);
          }
        },
        onError: () => {
          failed = true;
          markClosed();
        },
      });
      stream = opened;

      for (const chunk of pendingChunks) {
        opened.feed(chunk);
      }
      pendingChunks = [];
      pendingSamples = 0;
      return true;
    } catch {
      failed = true;
      pendingChunks = [];
      markClosed();
      return false;
    }
  })();

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    pendingChunks = [];
    pendingSamples = 0;
    abort.abort();
    stream?.cancel();
    stream = null;
    markClosed();
  };

  return {
    feed: (pcm) => {
      if (cancelled || failed || finishRequested || pcm.length === 0) return;
      if (stream) {
        stream.feed(pcm);
        return;
      }
      if (pendingSamples + pcm.length > MAX_PENDING_SAMPLES) return;
      pendingChunks.push(pcm);
      pendingSamples += pcm.length;
    },

    finish: async (signal) => {
      finishRequested = true;
      if (signal?.aborted) {
        cancel();
        throw makeAbortError();
      }
      if (cancelled || failed) {
        markClosed();
        return null;
      }

      const onCallerAbort = () => cancel();
      signal?.addEventListener("abort", onCallerAbort, { once: true });

      try {
        const connected = await withDeadline(connectPromise, STREAM_CONNECT_TIMEOUT_MS, signal);
        if (signal?.aborted) {
          cancel();
          throw makeAbortError();
        }
        if (!connected || !stream || cancelled || failed) {
          markClosed();
          return null;
        }

        const activeStream = stream;
        const rawText = await withDeadline(activeStream.finish(), STREAM_FINISH_TIMEOUT_MS, signal);
        if (signal?.aborted) {
          throw makeAbortError();
        }
        markClosed();
        try {
          input.onFinal?.(rawText);
        } catch {
          // An observer of the final text can never cost the caller their transcript.
        }
        return {
          text: rawText.trim(),
          routeLabel,
        };
      } catch (error) {
        if (signal?.aborted) {
          cancel();
          throw error;
        }
        failed = true;
        stream?.cancel();
        stream = null;
        invalidateCachedSpeechStatus(input.prepared);
        markClosed();
        return null;
      } finally {
        signal?.removeEventListener("abort", onCallerAbort);
      }
    },

    cancel,
    closed: closedDeferred.promise,
  };
}
