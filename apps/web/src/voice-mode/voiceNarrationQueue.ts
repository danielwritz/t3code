// Fork-only: low-latency, pipelined multi-thread TTS playback queue for Voice Mode.
// Prefers free local Kokoro on the local voice server (port 8879), then T3's stock streaming
// synthesis endpoints (Local Vulkan/CPU TTS & ElevenLabs), with instant System voice fallback, concurrency-2 lookahead synthesis, live level metering,
// multi-thread speaker switch chimes, and immediate barge-in cancellation.
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { startSpeechSynthesis } from "@t3tools/client-runtime/voice-input";
import {
  SPEECH_SYNTHESIS_AUDIO_PATH,
  speechSpeedAppliedByProvider,
  type EnvironmentId,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisProvider,
} from "@t3tools/contracts";
import { mSource as m, msg } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { readPreparedConnection } from "../state/session";
import {
  isKokoroVoiceId,
  kokoroVoiceOrDefault,
  probeLocalKokoroTts,
  synthesizeLocalKokoroWav,
} from "./localKokoroTts";
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_ELEVENLABS_VOICE_MODEL,
  useVoiceModeStore,
  type VoiceSpeakingKind,
  type VoiceTtsProvider,
} from "./voiceModeStore";
import { callVoiceBackend, fastHelperBackend, type HelperVoiceSources } from "./voiceHelperVoice";
import { traceCall, traceVoice } from "./recording/evaluation";
import {
  beginPlaybackReference,
  loopbackOrigin,
  type PlaybackScope,
} from "./recording/playbackReference";
import { NEUTRAL_VOICE_TONE, playbackLevelsAndTone, quantizeVoiceTone } from "./voiceTone";

export interface NarrationItem {
  readonly id: string;
  readonly threadKey: string;
  readonly threadTitle: string;
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly priority?: "normal" | "high";
  /** Announces speaker switch when multiple voice threads are active. */
  readonly announceSpeaker?: boolean;
  /** `whisper` is hushed live thinking that always yields to a `reply`. Defaults to `reply`. */
  readonly kind?: VoiceSpeakingKind;
  /** The call's fast helper is speaking: it gets its own voice. "window": the app's own line. */
  readonly speaker?: "helper" | "window";
}

export interface NarrationLineEnd {
  readonly threadKey: string;
  readonly threadTitle: string;
  readonly speaker: "thread" | "helper" | "window";
  readonly text: string;
  readonly interrupted: boolean;
  readonly playedChars: number | undefined;
}

const WHISPER_VOLUME = 0.32;
const WHISPER_RATE_MULTIPLIER = 1.15;
const MAX_PLAYBACK_RATE = 2;

const isWhisper = (entry: QueuedEntry | null | undefined): boolean =>
  entry?.item.kind === "whisper";

/** The user is talking, or a clip is held in case they go on: no line may start now. */
function userIsTalking(): boolean {
  const { micPhase, stitchPending } = useVoiceModeStore.getState();
  return micPhase === "speech-detected" || stitchPending;
}

export interface ResolvedTtsBackend {
  /** `local-kokoro` is the free local voice server; `local` is T3's own local TTS. */
  readonly provider: "local-kokoro" | "local" | "elevenlabs" | "system";
  readonly prepared: PreparedConnection | null;
  readonly model: string;
  readonly voice: string;
  readonly speed: number;
  readonly language: string;
  readonly label: string;
}

interface PreparedAudioHandle {
  readonly kind: "stream" | "system";
  /** `tone` (0 deep … 1 bright) comes with the level when the player can measure it. */
  readonly play: (onLevel: (level: number, tone?: number) => void) => Promise<void>;
  readonly stop: () => void;
  /** Characters known to have played so far, only when measured (never 0 as a guess). */
  readonly playedChars?: () => number | undefined;
}

interface QueuedEntry {
  readonly joinedAt: number;
  readonly item: NarrationItem;
  readonly effectiveText: string;
  readonly backend: ResolvedTtsBackend;
  readonly abort: AbortController;
  preparedPromise: Promise<PreparedAudioHandle> | null;
}

export interface NarrationQueueDrivers {
  readonly startStreamSynthesis: (
    prepared: PreparedConnection,
    provider: SpeechSynthesisProvider,
    payload: {
      readonly text: string;
      readonly model: string;
      readonly voice: string;
      readonly speed: number;
      readonly language: string;
    },
    signal: AbortSignal,
  ) => Promise<{ readonly url: string }>;
  /** Free local Kokoro: a whole WAV clip, with `revoke` to free its object URL afterwards. */
  readonly synthesizeLocalKokoro: (
    payload: { readonly text: string; readonly voice: string; readonly speed: number },
    signal: AbortSignal,
  ) => Promise<{
    readonly url: string;
    readonly verifiedLocal?: boolean;
    readonly revoke?: () => void;
  }>;
  readonly probeLocalKokoro: () => Promise<{ readonly available: boolean }>;
  readonly createStreamPlayer: (
    url: string,
    speed: number,
    volume: number,
    scope: PlaybackScope,
  ) => PreparedAudioHandle;
  readonly createSystemPlayer: (
    text: string,
    voice: string,
    speed: number,
    language: string,
    volume: number,
    scope: PlaybackScope,
  ) => PreparedAudioHandle;
  readonly playChime: (tone: "switch" | "alert" | "ready") => void;
  readonly resolveConnection: (environmentId: EnvironmentId) => PreparedConnection | null;
}

export function playSoftVoiceChime(tone: "switch" | "alert" | "ready"): void {
  try {
    if (typeof window === "undefined" || typeof AudioContext === "undefined") return;
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    const notes =
      tone === "alert"
        ? [587.33, 880] // D5 -> A5 gentle prompt
        : tone === "ready"
          ? [523.25, 659.25] // C5 -> E5 soft chime
          : [440, 554.37]; // A4 -> C#5 speaker handoff

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.055, now + idx * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.16);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 500);
  } catch {
    // AudioContext blocked before gesture or unsupported.
  }
}

function defaultStreamPlayer(
  url: string,
  speed: number,
  volume: number,
  scope: PlaybackScope,
): PreparedAudioHandle {
  const audio = new Audio();
  audio.crossOrigin = "anonymous";
  audio.src = url;
  audio.defaultPlaybackRate = speed;
  audio.playbackRate = speed;
  audio.volume = volume;
  let stopLevels: (() => void) | null = null;
  let stopReference: ReturnType<typeof beginPlaybackReference>;
  let settle: (() => void) | null = null;

  return {
    kind: "stream",
    play: (onLevel) =>
      new Promise<void>((resolve, reject) => {
        settle = resolve;
        stopLevels = playbackLevelsAndTone(audio, onLevel);
        audio.onplaying = () => {
          stopReference?.();
          stopReference = beginPlaybackReference(scope, audio);
        };
        audio.onwaiting = () => stopReference?.();
        audio.onended = () => {
          stopReference?.(false);
          stopLevels?.();
          onLevel(0);
          resolve();
        };
        audio.onerror = () => {
          stopReference?.();
          stopLevels?.();
          onLevel(0);
          reject(new Error("Could not play generated voice audio."));
        };
        void audio.play().catch((error) => {
          stopReference?.();
          stopLevels?.();
          onLevel(0);
          reject(error instanceof Error ? error : new Error("Audio playback blocked."));
        });
      }),
    stop: () => {
      audio.onplaying = null;
      audio.onwaiting = null;
      stopReference?.();
      audio.onended = null;
      audio.onerror = null;
      stopLevels?.();
      stopLevels = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      settle?.();
      settle = null;
    },
  };
}

function defaultSystemPlayer(
  text: string,
  voice: string,
  speed: number,
  language: string,
  volume: number,
  scope: PlaybackScope,
): PreparedAudioHandle {
  let stopReference: ReturnType<typeof beginPlaybackReference>;
  let done: (() => void) | null = null;
  let utterance: SpeechSynthesisUtterance | null = null;
  let levelTimer: number | null = null;
  let heard = 0;

  return {
    kind: "system",
    playedChars: () => (heard > 0 ? heard : undefined),
    play: (onLevel) =>
      new Promise<void>((resolve, reject) => {
        if (typeof window === "undefined" || !("speechSynthesis" in window)) {
          reject(new Error("System speech synthesis is unavailable."));
          return;
        }
        done = resolve;
        const synth = window.speechSynthesis;
        const nextUtterance = new SpeechSynthesisUtterance(text);
        utterance = nextUtterance;
        nextUtterance.rate = speed;
        nextUtterance.volume = volume;
        if (language && language !== "auto") nextUtterance.lang = language;
        if (voice) {
          const match = synth.getVoices().find((v) => v.voiceURI === voice || v.name === voice);
          if (match) nextUtterance.voice = match;
        }
        // System speech doesn't expose raw PCM levels; emit a calm speaking cadence pulse and a
        // gently drifting tone so the orb's wave still breathes.
        let tick = 0;
        levelTimer = window.setInterval(() => {
          tick++;
          onLevel(
            0.28 + 0.22 * Math.abs(Math.sin(tick * 0.7)),
            NEUTRAL_VOICE_TONE + 0.12 * Math.sin(tick * 0.13),
          );
        }, 70);
        const cleanup = () => {
          if (levelTimer !== null) {
            window.clearInterval(levelTimer);
            levelTimer = null;
          }
          onLevel(0);
        };
        nextUtterance.onstart = () => {
          stopReference = beginPlaybackReference(scope);
        };
        nextUtterance.onboundary = (event) => {
          if (event.charIndex > heard) heard = event.charIndex;
        };
        nextUtterance.onend = () => {
          stopReference?.(false);
          cleanup();
          resolve();
        };
        nextUtterance.onerror = () => {
          stopReference?.();
          cleanup();
          resolve();
        };
        synth.resume();
        synth.speak(nextUtterance);
      }),
    stop: () => {
      if (levelTimer !== null) {
        window.clearInterval(levelTimer);
        levelTimer = null;
      }
      stopReference?.();
      if (utterance) {
        utterance.onstart = null;
        utterance.onboundary = null;
        utterance.onend = null;
        utterance.onerror = null;
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      done?.();
      done = null;
    },
  };
}

const DEFAULT_DRIVERS: NarrationQueueDrivers = {
  startStreamSynthesis: (prepared, provider, payload, signal) =>
    runEnvironmentSpeech(startSpeechSynthesis(prepared, provider, payload), { signal }),
  synthesizeLocalKokoro: async (payload, signal) => {
    let verifiedLocal = false;
    const blob = await synthesizeLocalKokoroWav({
      ...payload,
      signal,
      onSourceVerified: () => {
        verifiedLocal = true;
      },
    });
    const url = URL.createObjectURL(blob);
    return { url, verifiedLocal, revoke: () => URL.revokeObjectURL(url) };
  },
  probeLocalKokoro: () => probeLocalKokoroTts(),
  createStreamPlayer: defaultStreamPlayer,
  createSystemPlayer: defaultSystemPlayer,
  playChime: playSoftVoiceChime,
  resolveConnection: readPreparedConnection,
};

/** After Kokoro fails, ask the local voice server this often whether it is back. */
export const KOKORO_REPROBE_MS = 60_000;

/**
 * True when narration should go to free local Kokoro: it is ready, and either the engine is
 * "Local" with no T3 model picked, or "Auto" with no explicit ElevenLabs or Local Read Aloud pick.
 */
export function prefersLocalKokoro(input: {
  readonly preferredProvider: VoiceTtsProvider;
  readonly preferredModel: string;
  readonly localKokoroAvailable: boolean;
  readonly readAloudProvider: string | undefined;
}): boolean {
  if (!input.localKokoroAvailable) return false;
  if (input.preferredProvider === "local") return !input.preferredModel;
  if (input.preferredProvider !== "auto") return false;
  return input.readAloudProvider !== "elevenlabs" && input.readAloudProvider !== "local";
}

/**
 * Resolves which TTS backend to use for a narration item based on Voice Mode settings,
 * per-thread voice overrides, T3's configured Read Aloud settings, and availability flags.
 */
export function resolveTtsBackend(input: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly preferredProvider: VoiceTtsProvider;
  readonly preferredModel: string;
  readonly preferredVoice: string;
  readonly speed: number;
  readonly perThreadVoiceId?: string;
  readonly elevenLabsKeyAvailable: boolean;
  readonly localModelInstalled: boolean;
  readonly installedLocalModelId?: string;
  /** The local voice server answered with Kokoro ready. */
  readonly localKokoroAvailable?: boolean;
  readonly resolveConnection: (environmentId: EnvironmentId) => PreparedConnection | null;
}): ResolvedTtsBackend {
  const clientSettings = getClientSettings();
  const readAloud = clientSettings?.readAloud;
  const language = clientSettings?.speechLanguage || "auto";
  const prepared =
    input.resolveConnection(input.environmentId) ??
    (readAloud?.environmentId ? input.resolveConnection(readAloud.environmentId) : null);

  if (
    prefersLocalKokoro({
      preferredProvider: input.preferredProvider,
      preferredModel: input.preferredModel,
      localKokoroAvailable: input.localKokoroAvailable === true,
      readAloudProvider: readAloud?.provider,
    })
  ) {
    // Kokoro runs on the local voice server, so it needs no T3 connection.
    return {
      provider: "local-kokoro",
      prepared: null,
      model: "kokoro",
      voice: kokoroVoiceOrDefault(input.perThreadVoiceId || input.preferredVoice),
      speed: input.speed,
      language,
      label: m(msg("Local Kokoro")),
    };
  }

  // A saved Kokoro voice (`am_eric`) means nothing to ElevenLabs or the System voice.
  const otherEngineVoice =
    [input.perThreadVoiceId, input.preferredVoice].find(
      (voice) => voice && !isKokoroVoiceId(voice),
    ) ?? "";

  let chosen: "local" | "elevenlabs" | "system";
  if (input.preferredProvider !== "auto") {
    chosen = input.preferredProvider;
  } else if (readAloud && (readAloud.provider === "elevenlabs" || readAloud.provider === "local")) {
    chosen = readAloud.provider;
  } else if (input.localModelInstalled) {
    chosen = "local";
  } else if (input.elevenLabsKeyAvailable) {
    chosen = "elevenlabs";
  } else {
    chosen = "system";
  }

  if (chosen !== "system" && !prepared) {
    chosen = "system";
  }

  if (chosen === "elevenlabs") {
    const model =
      input.preferredModel ||
      (readAloud?.provider === "elevenlabs" && readAloud.model
        ? readAloud.model
        : DEFAULT_ELEVENLABS_VOICE_MODEL);
    const voice =
      otherEngineVoice ||
      (readAloud?.provider === "elevenlabs" && readAloud.voice
        ? readAloud.voice
        : DEFAULT_ELEVENLABS_VOICE_ID);
    const shortModel =
      model === "eleven_v4_turbo"
        ? "ElevenLabs v4 Turbo"
        : model === "eleven_flash_v2_5"
          ? "ElevenLabs Flash"
          : model === "eleven_v4"
            ? "ElevenLabs v4"
            : "ElevenLabs";
    return {
      provider: "elevenlabs",
      prepared,
      model,
      voice,
      speed: input.speed,
      language,
      label: shortModel,
    };
  }

  if (chosen === "local") {
    const model =
      input.preferredModel ||
      (readAloud?.provider === "local" && readAloud.model
        ? readAloud.model
        : (input.installedLocalModelId ?? ""));
    // T3's own Kokoro model (the default when none is named) takes Kokoro voice ids.
    const takesKokoroVoices = !model || model.includes("kokoro");
    const voice =
      (takesKokoroVoices ? input.perThreadVoiceId || input.preferredVoice : otherEngineVoice) ||
      (readAloud?.provider === "local" ? readAloud.voice : "");
    return {
      provider: "local",
      prepared,
      model,
      voice,
      speed: input.speed,
      language,
      label: m(msg("Local TTS")),
    };
  }

  return {
    provider: "system",
    prepared: null,
    model: "",
    voice: otherEngineVoice || (readAloud?.provider === "system" ? readAloud.voice : ""),
    speed: input.speed,
    language,
    label: m(msg("System voice")),
  };
}

export class VoiceNarrationQueue {
  private readonly drivers: NarrationQueueDrivers;
  private kokoroReprobeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every Kokoro answer, so a probe that started before a newer one is ignored. */
  private kokoroGeneration = 0;
  private queue: QueuedEntry[] = [];
  private activeEntry: QueuedEntry | null = null;
  private activeHandle: PreparedAudioHandle | null = null;
  private pumping = false;
  private lastSpokenThreadKey: string | null = null;
  private elevenLabsKeyAvailable = false;
  private localModelInstalled = false;
  private installedLocalModelId = "";
  private localKokoroAvailable = false;
  private catalogs: Partial<Record<"local" | "elevenlabs", SpeechSynthesisCatalog>> = {};
  private stopListeners = new Set<(threadKey: string | null) => void>();
  private lineEndListeners = new Set<(event: NarrationLineEnd) => void>();
  private finishActiveLine: ((interrupted: boolean, rawPlayed: number | undefined) => void) | null =
    null;
  private wakeWaitingPump: (() => void) | null = null;
  private nextId = 1;

  constructor(drivers: Partial<NarrationQueueDrivers> = {}) {
    this.drivers = { ...DEFAULT_DRIVERS, ...drivers };
  }

  /** Subscribe to explicit stop/barge-in events (`null` means all threads stopped). */
  onStop(listener: (threadKey: string | null) => void): () => void {
    this.stopListeners.add(listener);
    return () => {
      this.stopListeners.delete(listener);
    };
  }

  private notifyStopped(threadKey: string | null): void {
    for (const listener of this.stopListeners) {
      listener(threadKey);
    }
  }

  /**
   * Subscribe to non-whisper lines after playback actually starts and either finishes or is
   * interrupted by `stopAll()` / `stopThread()`. Never fires for whispers or unplayed queued lines.
   */
  onLineEnd(listener: (event: NarrationLineEnd) => void): () => void {
    this.lineEndListeners.add(listener);
    return () => {
      this.lineEndListeners.delete(listener);
    };
  }

  private notifyLineEnd(event: NarrationLineEnd): void {
    for (const listener of this.lineEndListeners) {
      listener(event);
    }
  }

  setEnvironmentCapabilities(caps: {
    readonly elevenLabsKeyAvailable?: boolean;
    readonly localModelInstalled?: boolean;
    readonly installedLocalModelId?: string;
    readonly localCatalog?: SpeechSynthesisCatalog | null;
    readonly elevenLabsCatalog?: SpeechSynthesisCatalog | null;
    readonly localKokoroAvailable?: boolean;
  }): void {
    if (caps.elevenLabsKeyAvailable !== undefined) {
      this.elevenLabsKeyAvailable = caps.elevenLabsKeyAvailable;
    }
    if (caps.localKokoroAvailable !== undefined) {
      this.setLocalKokoroAvailable(caps.localKokoroAvailable);
    }
    if (caps.localCatalog !== undefined) {
      if (caps.localCatalog) {
        this.catalogs.local = caps.localCatalog;
        const installedModel = caps.localCatalog.models.find(
          (model) => model.install?.state === "installed",
        );
        this.localModelInstalled = installedModel !== undefined;
        this.installedLocalModelId = installedModel?.id ?? "";
      } else {
        delete this.catalogs.local;
      }
    }
    if (caps.elevenLabsCatalog !== undefined) {
      if (caps.elevenLabsCatalog) this.catalogs.elevenlabs = caps.elevenLabsCatalog;
      else delete this.catalogs.elevenlabs;
    }
    if (caps.localModelInstalled !== undefined) {
      this.localModelInstalled = caps.localModelInstalled;
    }
    if (caps.installedLocalModelId !== undefined) {
      this.installedLocalModelId = caps.installedLocalModelId;
    }
  }

  /**
   * True only while audio plays. A line still being made, or waiting for the user to finish, is
   * not speech yet, so the mic keeps its normal threshold and hears the user resume.
   */
  isSpeaking(): boolean {
    return this.activeHandle !== null;
  }

  enqueue(input: Omit<NarrationItem, "id">): boolean {
    const store = useVoiceModeStore.getState();
    const session = store.sessions[input.threadKey];
    if (!session) return false;
    const text = input.text.trim();
    if (!text) return false;
    const whisper = input.kind === "whisper";

    // Always update the thread's latest caption even when muted so captions stay helpful.
    // Thinking is excluded: this caption outlives playback and would read as a real reply.
    if (!whisper) store.patchSession(input.threadKey, { lastCaption: text });
    if (store.speakerMuted || session.muted) return false;

    if (whisper) {
      const replyPending = [this.activeEntry, ...this.queue].some(
        (entry) => entry?.item.threadKey === input.threadKey && !isWhisper(entry),
      );
      if (replyPending) return false;
      // Only the newest thought may wait, so whispers never lag behind the agent.
      this.dropQueuedWhispers(input.threadKey);
    } else {
      // A real reply never waits behind a whisper, whichever thread is whispering.
      this.cutWhispers(null);
    }

    const multiActive = store.sessionOrder.length > 1;
    const threadVoice = store.settings.perThreadVoice[input.threadKey]?.voiceId;
    const backend = this.resolveBackend(input);

    // No whisper can be active or queued here when `input` is a reply, so these are all replies.
    const speakerChanged =
      multiActive &&
      (this.lastSpokenThreadKey !== null || this.activeEntry !== null || this.queue.length > 0) &&
      (this.queue[this.queue.length - 1]?.item.threadKey ??
        this.activeEntry?.item.threadKey ??
        this.lastSpokenThreadKey) !== input.threadKey;

    const shouldPrefixSpeaker =
      !whisper && (input.announceSpeaker ?? speakerChanged) && multiActive && !threadVoice;
    const shortTitle = input.threadTitle
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .trim()
      .slice(0, 42);
    const effectiveText = shouldPrefixSpeaker && shortTitle ? `In ${shortTitle}: ${text}` : text;

    const entry: QueuedEntry = {
      joinedAt: session.joinedAt,
      item: { ...input, id: `vn-${this.nextId++}`, text },
      effectiveText,
      backend,
      abort: new AbortController(),
      preparedPromise: null,
    };

    if (input.priority === "high" && !whisper) {
      this.queue.unshift(entry);
    } else {
      this.queue.push(entry);
    }
    traceVoice("queued", entry);

    this.syncCounts();
    this.prefetchLookahead();
    void this.pump();
    return true;
  }

  /** Cancels everything currently playing or queued (used for barge-in, mute, or end call). */
  stopAll(): void {
    for (const queued of this.queue) {
      queued.abort.abort();
    }
    this.queue = [];
    const finishLine = this.finishActiveLine;
    this.finishActiveLine = null;
    const rawPlayed = finishLine ? this.activeHandle?.playedChars?.() : undefined;
    if (this.activeEntry) {
      this.activeEntry.abort.abort();
      this.activeEntry = null;
    }
    if (this.activeHandle) {
      this.activeHandle.stop();
      this.activeHandle = null;
    }
    this.wakeWaitingPump?.();
    useVoiceModeStore.getState().setSpeakingState({
      speakingThreadKey: null,
      speakingKind: null,
      speakingHelper: false,
      speakingCaption: null,
      speakingLevel: 0,
      queuedSpeechCount: 0,
    });
    finishLine?.(true, rawPlayed);
    this.notifyStopped(null);
  }

  /** Cancels queued and active speech for one specific thread (e.g. per-thread mute or leave). */
  stopThread(threadKey: string): void {
    const remaining: QueuedEntry[] = [];
    for (const entry of this.queue) {
      if (entry.item.threadKey === threadKey) entry.abort.abort();
      else remaining.push(entry);
    }
    this.queue = remaining;
    let finishLine: ((interrupted: boolean, rawPlayed: number | undefined) => void) | null = null;
    let rawPlayed: number | undefined;
    if (this.activeEntry?.item.threadKey === threadKey) {
      finishLine = this.finishActiveLine;
      this.finishActiveLine = null;
      rawPlayed = finishLine ? this.activeHandle?.playedChars?.() : undefined;
      this.activeEntry.abort.abort();
      this.activeHandle?.stop();
      this.activeHandle = null;
      this.activeEntry = null;
    }
    this.wakeWaitingPump?.();
    this.syncCounts();
    finishLine?.(true, rawPlayed);
    this.notifyStopped(threadKey);
    if (useVoiceModeStore.getState().sessionOrder.length === 0) this.cancelKokoroReprobe();
  }

  /**
   * Cuts off this thread's whispers so its real reply can start at once. Unlike `stopThread` this
   * never fires `onStop`, which would mark the reply that is about to speak as interrupted.
   */
  stopWhispersForThread(threadKey: string): void {
    this.cutWhispers(threadKey);
  }

  /** Drops queued whispers for `threadKey`, or for every thread when `null`. */
  private dropQueuedWhispers(threadKey: string | null): void {
    this.queue = this.queue.filter((entry) => {
      if (!isWhisper(entry) || (threadKey !== null && entry.item.threadKey !== threadKey)) {
        return true;
      }
      entry.abort.abort();
      return false;
    });
    this.syncCounts();
  }

  private cutWhispers(threadKey: string | null): void {
    this.dropQueuedWhispers(threadKey);
    const active = this.activeEntry;
    if (!active || !isWhisper(active)) return;
    if (threadKey !== null && active.item.threadKey !== threadKey) return;
    active.abort.abort();
    this.activeHandle?.stop();
    this.activeHandle = null;
    this.activeEntry = null;
    useVoiceModeStore.getState().setSpeakingState({
      speakingThreadKey: null,
      speakingKind: null,
      speakingHelper: false,
      speakingCaption: null,
      speakingLevel: 0,
    });
  }

  /** The backend for one item from the latest settings and what this machine can do now. */
  private resolveBackend(
    item: Pick<NarrationItem, "environmentId" | "threadKey" | "speaker">,
  ): ResolvedTtsBackend {
    const settings = useVoiceModeStore.getState().settings;
    const threadVoice = settings.perThreadVoice[item.threadKey]?.voiceId;
    const backend = resolveTtsBackend({
      environmentId: item.environmentId,
      threadKey: item.threadKey,
      preferredProvider: settings.ttsProvider,
      preferredModel: settings.ttsModel,
      preferredVoice: settings.ttsVoice,
      speed: settings.ttsSpeed,
      ...(threadVoice ? { perThreadVoiceId: threadVoice } : {}),
      elevenLabsKeyAvailable: this.elevenLabsKeyAvailable,
      localModelInstalled: this.localModelInstalled,
      ...(this.installedLocalModelId ? { installedLocalModelId: this.installedLocalModelId } : {}),
      localKokoroAvailable: this.localKokoroAvailable,
      resolveConnection: this.drivers.resolveConnection,
    });
    const sources = {
      catalogs: this.catalogs,
      systemVoices: () =>
        typeof window !== "undefined" && "speechSynthesis" in window
          ? window.speechSynthesis.getVoices()
          : [],
    };
    const call =
      threadVoice || settings.ttsVoice ? backend : this.callBackend(backend, item, sources);
    return item.speaker === "helper"
      ? fastHelperBackend(call, settings.fastHelperVoice, sources)
      : call;
  }

  /** With no voice picked by the user, each call speaks in its own automatic voice. */
  private callBackend(
    backend: ResolvedTtsBackend,
    item: Pick<NarrationItem, "threadKey">,
    sources: HelperVoiceSources,
  ): ResolvedTtsBackend {
    const store = useVoiceModeStore.getState();
    const look = store.sessions[item.threadKey]?.look;
    if (!look) return backend;
    const taken = store.sessionOrder.flatMap((key) => {
      if (key === item.threadKey) return [];
      const own = store.settings.perThreadVoice[key]?.voiceId;
      const auto = store.sessions[key]?.look?.voice?.id;
      return own ? [own] : auto ? [auto] : [];
    });
    // The helper voice the user picked stays the helper's.
    if (store.settings.fastConversation && store.settings.fastHelperVoice) {
      taken.push(store.settings.fastHelperVoice);
    }
    const picked = callVoiceBackend(
      backend,
      { seq: look.seq, ...(look.voice ? { voice: look.voice } : {}), avoid: taken },
      sources,
    );
    if (picked.voice && picked.voice.id !== look.voice?.id) {
      store.patchSession(item.threadKey, { look: { ...look, voice: picked.voice } });
    }
    return picked.backend;
  }

  private syncCounts(): void {
    useVoiceModeStore.getState().setSpeakingState({
      queuedSpeechCount: this.queue.length,
    });
  }

  private prepareEntry(entry: QueuedEntry): Promise<PreparedAudioHandle> {
    if (entry.preparedPromise) return entry.preparedPromise;

    const { backend } = entry;
    if (!isWhisper(entry)) traceCall(entry.item.threadKey, "synthesis", entry);
    entry.preparedPromise =
      backend.provider === "local-kokoro"
        ? this.prepareLocalKokoroOrFallback(entry, backend)
        : this.prepareWithBackend(entry, backend);
    // Prevent unhandled rejection warnings if aborted while prefetched.
    entry.preparedPromise.catch(() => {});
    return entry.preparedPromise;
  }

  /** Free local Kokoro first; if the local voice server fails, the next ready engine speaks. */
  private async prepareLocalKokoroOrFallback(
    entry: QueuedEntry,
    backend: ResolvedTtsBackend,
  ): Promise<PreparedAudioHandle> {
    try {
      return await this.prepareLocalKokoro(entry, backend);
    } catch (error) {
      if (entry.abort.signal.aborted) throw error;
      // The local voice server stopped or turned its voice off: use the next engine from now on.
      this.setLocalKokoroAvailable(false);
      const fallback = this.resolveBackend(entry.item);
      const reason = error instanceof Error ? error.message : "Local voice unavailable.";
      useVoiceModeStore.getState().patchSession(entry.item.threadKey, {
        lastError: `${backend.label} fell back to ${fallback.label}: ${reason}`,
      });
      return this.prepareWithBackend(entry, fallback);
    }
  }

  /** While Voice Mode is on, an unavailable Kokoro is asked again until the server answers. */
  private setLocalKokoroAvailable(available: boolean): void {
    this.kokoroGeneration += 1;
    this.localKokoroAvailable = available;
    if (available || useVoiceModeStore.getState().sessionOrder.length === 0) {
      this.cancelKokoroReprobe();
    } else {
      this.scheduleKokoroReprobe();
    }
  }

  private cancelKokoroReprobe(): void {
    if (this.kokoroReprobeTimer === null) return;
    clearTimeout(this.kokoroReprobeTimer);
    this.kokoroReprobeTimer = null;
  }

  private scheduleKokoroReprobe(): void {
    if (this.kokoroReprobeTimer !== null) return;
    this.kokoroReprobeTimer = setTimeout(() => {
      this.kokoroReprobeTimer = null;
      if (this.localKokoroAvailable) return;
      if (useVoiceModeStore.getState().sessionOrder.length === 0) return;
      const generation = this.kokoroGeneration;
      void this.drivers
        .probeLocalKokoro()
        .catch(() => ({ available: false }))
        .then((status) => {
          if (generation !== this.kokoroGeneration) return;
          this.setLocalKokoroAvailable(status.available);
        });
    }, KOKORO_REPROBE_MS);
  }

  /** Kokoro sends a whole WAV clip; its object URL is freed once it ends, stops, or is dropped. */
  private async prepareLocalKokoro(
    entry: QueuedEntry,
    backend: ResolvedTtsBackend,
  ): Promise<PreparedAudioHandle> {
    const { effectiveText, abort } = entry;
    const whisper = isWhisper(entry);
    const started = await this.drivers.synthesizeLocalKokoro(
      { text: effectiveText, voice: backend.voice, speed: backend.speed },
      abort.signal,
    );
    let revoked = false;
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      abort.signal.removeEventListener("abort", revoke);
      started.revoke?.();
    };
    if (abort.signal.aborted) {
      revoke();
      throw new Error("Narration was stopped before it played.");
    }
    // A queued clip dropped by barge-in or mute is never played, so free it on abort too.
    abort.signal.addEventListener("abort", revoke, { once: true });
    // Kokoro already applied the speed, so only a whisper plays a little faster.
    const inner = this.drivers.createStreamPlayer(
      started.url,
      whisper ? WHISPER_RATE_MULTIPLIER : 1,
      whisper ? WHISPER_VOLUME : 1,
      {
        threadKey: entry.item.threadKey,
        joinedAt: entry.joinedAt,
        local: !whisper && started.verifiedLocal === true && started.url.startsWith("blob:"),
      },
    );
    return {
      kind: inner.kind,
      ...(inner.playedChars ? { playedChars: inner.playedChars } : {}),
      play: (onLevel) => inner.play(onLevel).finally(revoke),
      stop: () => {
        inner.stop();
        revoke();
      },
    };
  }

  private async prepareWithBackend(
    entry: QueuedEntry,
    backend: ResolvedTtsBackend,
  ): Promise<PreparedAudioHandle> {
    const { effectiveText, abort } = entry;
    const whisper = isWhisper(entry);
    const volume = whisper ? WHISPER_VOLUME : 1;
    const scope = {
      threadKey: entry.item.threadKey,
      joinedAt: entry.joinedAt,
      local:
        !whisper &&
        backend.provider === "local" &&
        backend.prepared?.environmentId === entry.item.environmentId &&
        backend.prepared.target?._tag === "PrimaryConnectionTarget",
    };
    const rateFor = (speed: number) =>
      whisper ? Math.min(MAX_PLAYBACK_RATE, speed * WHISPER_RATE_MULTIPLIER) : speed;
    if (backend.provider === "system" || backend.provider === "local-kokoro" || !backend.prepared) {
      return this.drivers.createSystemPlayer(
        effectiveText,
        backend.voice,
        rateFor(backend.speed),
        backend.language,
        volume,
        scope,
      );
    }
    try {
      const started = await this.drivers.startStreamSynthesis(
        backend.prepared,
        backend.provider,
        {
          text: effectiveText,
          model: backend.model,
          voice: backend.voice,
          speed: backend.speed,
          language: backend.language,
        },
        abort.signal,
      );
      const catalog = this.catalogs[backend.provider];
      const playbackRate =
        catalog && speechSpeedAppliedByProvider(catalog, backend.model) ? 1 : backend.speed;
      const origin = scope.local && loopbackOrigin(backend.prepared.httpBaseUrl);
      const local = !!origin && started.url.split("?")[0] === origin + SPEECH_SYNTHESIS_AUDIO_PATH;
      return this.drivers.createStreamPlayer(started.url, rateFor(playbackRate), volume, {
        ...scope,
        local,
      });
    } catch (error) {
      if (abort.signal.aborted) throw error;
      // Graceful instant fallback to System voice so the user never gets stuck in silence.
      const reason = error instanceof Error ? error.message : "Voice synthesis unavailable.";
      useVoiceModeStore.getState().patchSession(entry.item.threadKey, {
        lastError: `${backend.label} fell back to System voice: ${reason}`,
      });
      return this.drivers.createSystemPlayer(
        effectiveText,
        "",
        rateFor(backend.speed),
        backend.language,
        volume,
        scope,
      );
    }
  }

  /**
   * Pre-synthesizes the next 1 queued sentence in parallel while current audio plays. A waiting
   * whisper is skipped: a newer thought usually replaces it, which would waste paid synthesis.
   */
  private prefetchLookahead(): void {
    const next = this.queue[0];
    if (next && !isWhisper(next) && !next.preparedPromise && !next.abort.signal.aborted) {
      void this.prepareEntry(next);
    }
  }

  /** Resolves once the user stops talking, or when a stop clears the queue. */
  private waitForUserToFinish(): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        unsubscribe();
        if (this.wakeWaitingPump === wake) this.wakeWaitingPump = null;
        resolve();
      };
      const unsubscribe = useVoiceModeStore.subscribe(() => {
        if (!userIsTalking()) wake();
      });
      this.wakeWaitingPump = wake;
      if (!userIsTalking()) wake();
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        if (userIsTalking()) {
          // A thought is stale once the user has spoken, so only real lines wait.
          this.dropQueuedWhispers(null);
          if (this.queue.length === 0) break;
          await this.waitForUserToFinish();
          continue;
        }
        const entry = this.queue.shift()!;
        this.syncCounts();

        const store = useVoiceModeStore.getState();
        const session = store.sessions[entry.item.threadKey];
        if (!session || session.muted || store.speakerMuted || entry.abort.signal.aborted) {
          // Frees a prefetched Kokoro clip that will never play.
          entry.abort.abort();
          continue;
        }

        this.activeEntry = entry;
        const whisper = isWhisper(entry);
        // Start lookahead synthesis for the next sentence immediately!
        this.prefetchLookahead();

        if (
          !whisper &&
          store.settings.speakerChimes &&
          store.sessionOrder.length > 1 &&
          this.lastSpokenThreadKey !== null &&
          this.lastSpokenThreadKey !== entry.item.threadKey
        ) {
          this.drivers.playChime("switch");
        }

        store.setSpeakingState({
          speakingThreadKey: entry.item.threadKey,
          speakingKind: whisper ? "whisper" : "reply",
          speakingHelper: entry.item.speaker === "helper",
          speakingCaption: entry.item.text,
          effectiveTtsLabel: entry.backend.label,
        });
        // A whispering thread is still thinking, so its phase stays as it is.
        if (!whisper) store.patchSession(entry.item.threadKey, { phase: "speaking" });

        let emitLineEnd: ((interrupted: boolean, rawPlayed: number | undefined) => void) | null =
          null;
        try {
          const handle = await this.prepareEntry(entry);
          if (
            entry.abort.signal.aborted ||
            this.activeEntry !== entry ||
            useVoiceModeStore.getState().speakerMuted ||
            useVoiceModeStore.getState().sessions[entry.item.threadKey]?.muted
          ) {
            handle.stop();
            continue;
          }
          if (userIsTalking()) {
            // The user began while this line was being made: it waits for them, ready to play.
            this.activeEntry = null;
            if (whisper) {
              entry.abort.abort();
              handle.stop();
            } else {
              this.queue.unshift(entry);
            }
            this.syncCounts();
            useVoiceModeStore.getState().setSpeakingState({
              speakingThreadKey: null,
              speakingKind: null,
              speakingHelper: false,
              speakingCaption: null,
              speakingLevel: 0,
            });
            continue;
          }
          this.activeHandle = handle;
          // Whispers are unannounced, so the reply after one still announces its thread.
          if (!whisper) {
            this.lastSpokenThreadKey = entry.item.threadKey;
            let lineEnded = false;
            emitLineEnd = (interrupted: boolean, rawPlayed: number | undefined) => {
              if (lineEnded) return;
              lineEnded = true;
              if (this.finishActiveLine === emitLineEnd) this.finishActiveLine = null;
              const prefixLen = entry.effectiveText.length - entry.item.text.length;
              const playedChars =
                rawPlayed === undefined
                  ? undefined
                  : prefixLen > 0
                    ? Math.min(entry.item.text.length, Math.max(0, rawPlayed - prefixLen))
                    : Math.min(entry.item.text.length, rawPlayed);
              this.notifyLineEnd({
                threadKey: entry.item.threadKey,
                threadTitle: entry.item.threadTitle,
                speaker: entry.item.speaker ?? "thread",
                text: entry.item.text,
                interrupted,
                playedChars,
              });
            };
            this.finishActiveLine = emitLineEnd;
          }
          traceVoice("play", entry);
          await handle.play((level, tone) => {
            if (this.activeEntry === entry) {
              const store = useVoiceModeStore.getState();
              const speakingTone =
                tone === undefined ? store.speakingTone : quantizeVoiceTone(tone);
              store.setSpeakingState(
                speakingTone === store.speakingTone
                  ? { speakingLevel: level }
                  : { speakingLevel: level, speakingTone },
              );
            }
          });
          const rawPlayed = handle.playedChars?.();
          traceVoice("end", entry, rawPlayed);
          emitLineEnd?.(entry.abort.signal.aborted, rawPlayed);
        } catch {
          // Aborted or failed playback; proceed cleanly to next item.
          traceVoice("failed", entry);
        } finally {
          if (emitLineEnd !== null && this.finishActiveLine === emitLineEnd) {
            this.finishActiveLine = null;
          }
          if (this.activeEntry === entry) {
            this.activeHandle = null;
            this.activeEntry = null;
          }
          const latest = useVoiceModeStore.getState();
          const latestSession = latest.sessions[entry.item.threadKey];
          if (latestSession && latestSession.phase === "speaking") {
            // A line put back to wait for the user is not more to say yet.
            const hasMoreForThread = this.queue.some(
              (q) => q !== entry && q.item.threadKey === entry.item.threadKey,
            );
            if (!hasMoreForThread) {
              latest.patchSession(entry.item.threadKey, {
                phase: latest.micTargetKey === entry.item.threadKey ? "listening" : "watching",
              });
            }
          }
        }
      }
    } finally {
      this.pumping = false;
      if (this.activeEntry === null) {
        useVoiceModeStore.getState().setSpeakingState({
          speakingThreadKey: null,
          speakingKind: null,
          speakingHelper: false,
          speakingCaption: null,
          speakingLevel: 0,
          queuedSpeechCount: this.queue.length,
        });
      }
    }
  }
}

export const voiceNarrationQueue = new VoiceNarrationQueue();
