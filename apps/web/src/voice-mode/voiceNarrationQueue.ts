// Fork-only: low-latency, pipelined multi-thread TTS playback queue for Voice Mode.
// Uses T3's stock streaming synthesis endpoints (Local Vulkan/CPU TTS & ElevenLabs) with
// instant System voice fallback, concurrency-2 lookahead synthesis, live level metering,
// multi-thread speaker switch chimes, and immediate barge-in cancellation.
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { startSpeechSynthesis } from "@t3tools/client-runtime/voice-input";
import {
  speechSpeedAppliedByProvider,
  type EnvironmentId,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisProvider,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
import { m } from "../i18n/messages";
import { playbackLevels } from "../speech/playbackLevels";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { readPreparedConnection } from "../state/session";
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_ELEVENLABS_VOICE_MODEL,
  useVoiceModeStore,
  type VoiceTtsProvider,
} from "./voiceModeStore";

export interface NarrationItem {
  readonly id: string;
  readonly threadKey: string;
  readonly threadTitle: string;
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly priority?: "normal" | "high";
  /** Announces speaker switch when multiple voice threads are active. */
  readonly announceSpeaker?: boolean;
}

export interface ResolvedTtsBackend {
  readonly provider: "local" | "elevenlabs" | "system";
  readonly prepared: PreparedConnection | null;
  readonly model: string;
  readonly voice: string;
  readonly speed: number;
  readonly language: string;
  readonly label: string;
}

interface PreparedAudioHandle {
  readonly kind: "stream" | "system";
  readonly play: (onLevel: (level: number) => void) => Promise<void>;
  readonly stop: () => void;
}

interface QueuedEntry {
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
  readonly createStreamPlayer: (url: string, speed: number) => PreparedAudioHandle;
  readonly createSystemPlayer: (
    text: string,
    voice: string,
    speed: number,
    language: string,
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

function defaultStreamPlayer(url: string, speed: number): PreparedAudioHandle {
  const audio = new Audio();
  audio.crossOrigin = "anonymous";
  audio.src = url;
  audio.defaultPlaybackRate = speed;
  audio.playbackRate = speed;
  let stopLevels: (() => void) | null = null;
  let settle: (() => void) | null = null;

  return {
    kind: "stream",
    play: (onLevel) =>
      new Promise<void>((resolve, reject) => {
        settle = resolve;
        stopLevels = playbackLevels(audio, onLevel);
        audio.onended = () => {
          stopLevels?.();
          onLevel(0);
          resolve();
        };
        audio.onerror = () => {
          stopLevels?.();
          onLevel(0);
          reject(new Error("Could not play generated voice audio."));
        };
        void audio.play().catch((error) => {
          stopLevels?.();
          onLevel(0);
          reject(error instanceof Error ? error : new Error("Audio playback blocked."));
        });
      }),
    stop: () => {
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
): PreparedAudioHandle {
  let done: (() => void) | null = null;
  let utterance: SpeechSynthesisUtterance | null = null;
  let levelTimer: number | null = null;

  return {
    kind: "system",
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
        if (language && language !== "auto") nextUtterance.lang = language;
        if (voice) {
          const match = synth.getVoices().find((v) => v.voiceURI === voice || v.name === voice);
          if (match) nextUtterance.voice = match;
        }
        // System speech doesn't expose raw PCM levels; emit a calm speaking cadence pulse.
        let tick = 0;
        levelTimer = window.setInterval(() => {
          tick++;
          onLevel(0.28 + 0.22 * Math.abs(Math.sin(tick * 0.7)));
        }, 70);
        const cleanup = () => {
          if (levelTimer !== null) {
            window.clearInterval(levelTimer);
            levelTimer = null;
          }
          onLevel(0);
        };
        nextUtterance.onend = () => {
          cleanup();
          resolve();
        };
        nextUtterance.onerror = () => {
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
      if (utterance) {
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
  createStreamPlayer: defaultStreamPlayer,
  createSystemPlayer: defaultSystemPlayer,
  playChime: playSoftVoiceChime,
  resolveConnection: readPreparedConnection,
};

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
  readonly resolveConnection: (environmentId: EnvironmentId) => PreparedConnection | null;
}): ResolvedTtsBackend {
  const clientSettings = getClientSettings();
  const readAloud = clientSettings?.readAloud;
  const language = clientSettings?.speechLanguage || "auto";
  const prepared =
    input.resolveConnection(input.environmentId) ??
    (readAloud?.environmentId ? input.resolveConnection(readAloud.environmentId) : null);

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
      input.perThreadVoiceId ||
      input.preferredVoice ||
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
    const voice =
      input.perThreadVoiceId ||
      input.preferredVoice ||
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
    voice:
      input.perThreadVoiceId ||
      input.preferredVoice ||
      (readAloud?.provider === "system" ? readAloud.voice : ""),
    speed: input.speed,
    language,
    label: m(msg("System voice")),
  };
}

export class VoiceNarrationQueue {
  private readonly drivers: NarrationQueueDrivers;
  private queue: QueuedEntry[] = [];
  private activeEntry: QueuedEntry | null = null;
  private activeHandle: PreparedAudioHandle | null = null;
  private pumping = false;
  private lastSpokenThreadKey: string | null = null;
  private elevenLabsKeyAvailable = false;
  private localModelInstalled = false;
  private installedLocalModelId = "";
  private catalogs: Partial<Record<"local" | "elevenlabs", SpeechSynthesisCatalog>> = {};
  private stopListeners = new Set<(threadKey: string | null) => void>();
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

  setEnvironmentCapabilities(caps: {
    readonly elevenLabsKeyAvailable?: boolean;
    readonly localModelInstalled?: boolean;
    readonly installedLocalModelId?: string;
    readonly localCatalog?: SpeechSynthesisCatalog | null;
    readonly elevenLabsCatalog?: SpeechSynthesisCatalog | null;
  }): void {
    if (caps.elevenLabsKeyAvailable !== undefined) {
      this.elevenLabsKeyAvailable = caps.elevenLabsKeyAvailable;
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

  isSpeaking(): boolean {
    return this.activeEntry !== null;
  }

  enqueue(input: Omit<NarrationItem, "id">): boolean {
    const store = useVoiceModeStore.getState();
    const session = store.sessions[input.threadKey];
    if (!session) return false;
    const text = input.text.trim();
    if (!text) return false;

    // Always update the thread's latest caption even when muted so captions stay helpful.
    store.patchSession(input.threadKey, { lastCaption: text });
    if (store.speakerMuted || session.muted) return false;

    const multiActive = store.sessionOrder.length > 1;
    const threadVoice = store.settings.perThreadVoice[input.threadKey]?.voiceId;
    const backend = resolveTtsBackend({
      environmentId: input.environmentId,
      threadKey: input.threadKey,
      preferredProvider: store.settings.ttsProvider,
      preferredModel: store.settings.ttsModel,
      preferredVoice: store.settings.ttsVoice,
      speed: store.settings.ttsSpeed,
      ...(threadVoice ? { perThreadVoiceId: threadVoice } : {}),
      elevenLabsKeyAvailable: this.elevenLabsKeyAvailable,
      localModelInstalled: this.localModelInstalled,
      ...(this.installedLocalModelId ? { installedLocalModelId: this.installedLocalModelId } : {}),
      resolveConnection: this.drivers.resolveConnection,
    });

    const speakerChanged =
      multiActive &&
      (this.lastSpokenThreadKey !== null || this.activeEntry !== null || this.queue.length > 0) &&
      (this.queue[this.queue.length - 1]?.item.threadKey ??
        this.activeEntry?.item.threadKey ??
        this.lastSpokenThreadKey) !== input.threadKey;

    const shouldPrefixSpeaker =
      (input.announceSpeaker ?? speakerChanged) && multiActive && !threadVoice;
    const shortTitle = input.threadTitle
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .trim()
      .slice(0, 42);
    const effectiveText = shouldPrefixSpeaker && shortTitle ? `In ${shortTitle}: ${text}` : text;

    const entry: QueuedEntry = {
      item: { ...input, id: `vn-${this.nextId++}`, text },
      effectiveText,
      backend,
      abort: new AbortController(),
      preparedPromise: null,
    };

    if (input.priority === "high") {
      this.queue.unshift(entry);
    } else {
      this.queue.push(entry);
    }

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
    if (this.activeEntry) {
      this.activeEntry.abort.abort();
      this.activeEntry = null;
    }
    if (this.activeHandle) {
      this.activeHandle.stop();
      this.activeHandle = null;
    }
    useVoiceModeStore.getState().setSpeakingState({
      speakingThreadKey: null,
      speakingCaption: null,
      speakingLevel: 0,
      queuedSpeechCount: 0,
    });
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
    if (this.activeEntry?.item.threadKey === threadKey) {
      this.activeEntry.abort.abort();
      this.activeHandle?.stop();
      this.activeHandle = null;
      this.activeEntry = null;
    }
    this.syncCounts();
    this.notifyStopped(threadKey);
  }

  private syncCounts(): void {
    useVoiceModeStore.getState().setSpeakingState({
      queuedSpeechCount: this.queue.length,
    });
  }

  private prepareEntry(entry: QueuedEntry): Promise<PreparedAudioHandle> {
    if (entry.preparedPromise) return entry.preparedPromise;

    const run = async (): Promise<PreparedAudioHandle> => {
      const { backend, effectiveText, abort } = entry;
      if (backend.provider === "system" || !backend.prepared) {
        return this.drivers.createSystemPlayer(
          effectiveText,
          backend.voice,
          backend.speed,
          backend.language,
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
        return this.drivers.createStreamPlayer(started.url, playbackRate);
      } catch (error) {
        if (abort.signal.aborted) throw error;
        // Graceful instant fallback to System voice so the user never gets stuck in silence.
        const reason = error instanceof Error ? error.message : "Voice synthesis unavailable.";
        useVoiceModeStore.getState().patchSession(entry.item.threadKey, {
          lastError: `${backend.label} fell back to System voice: ${reason}`,
        });
        return this.drivers.createSystemPlayer(effectiveText, "", backend.speed, backend.language);
      }
    };

    entry.preparedPromise = run();
    // Prevent unhandled rejection warnings if aborted while prefetched.
    entry.preparedPromise.catch(() => {});
    return entry.preparedPromise;
  }

  /** Pre-synthesizes the next 1 queued sentence in parallel while current audio plays. */
  private prefetchLookahead(): void {
    const next = this.queue[0];
    if (next && !next.preparedPromise && !next.abort.signal.aborted) {
      void this.prepareEntry(next);
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const entry = this.queue.shift()!;
        this.syncCounts();

        const store = useVoiceModeStore.getState();
        const session = store.sessions[entry.item.threadKey];
        if (!session || session.muted || store.speakerMuted || entry.abort.signal.aborted) {
          continue;
        }

        this.activeEntry = entry;
        // Start lookahead synthesis for the next sentence immediately!
        this.prefetchLookahead();

        if (
          store.settings.speakerChimes &&
          store.sessionOrder.length > 1 &&
          this.lastSpokenThreadKey !== null &&
          this.lastSpokenThreadKey !== entry.item.threadKey
        ) {
          this.drivers.playChime("switch");
        }

        store.setSpeakingState({
          speakingThreadKey: entry.item.threadKey,
          speakingCaption: entry.item.text,
          effectiveTtsLabel: entry.backend.label,
        });
        store.patchSession(entry.item.threadKey, { phase: "speaking" });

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
          this.activeHandle = handle;
          this.lastSpokenThreadKey = entry.item.threadKey;
          await handle.play((level) => {
            if (this.activeEntry === entry) {
              useVoiceModeStore.getState().setSpeakingState({ speakingLevel: level });
            }
          });
        } catch {
          // Aborted or failed playback; proceed cleanly to next item.
        } finally {
          if (this.activeEntry === entry) {
            this.activeHandle = null;
            this.activeEntry = null;
          }
          const latest = useVoiceModeStore.getState();
          const latestSession = latest.sessions[entry.item.threadKey];
          if (latestSession && latestSession.phase === "speaking") {
            const hasMoreForThread = this.queue.some(
              (q) => q.item.threadKey === entry.item.threadKey,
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
          speakingCaption: null,
          speakingLevel: 0,
          queuedSpeechCount: this.queue.length,
        });
      }
    }
  }
}

export const voiceNarrationQueue = new VoiceNarrationQueue();
