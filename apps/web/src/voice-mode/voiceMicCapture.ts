// Fork-only: continuous hands-free VAD + Push-to-Talk 16 kHz PCM capture for Voice Mode.
// Reuses T3's `pcmWorklet.ts` (16 kHz mono resampler + level meter) and microphone priority order.
import { mSource as m, msg } from "gt-react";

import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import workletUrl from "../speech/pcmWorklet.ts?worker&url";
import { requestMicrophone } from "../speech/requestMicrophone";
import type { VoiceCaptureMode, VoiceVadSensitivity } from "./voiceModeStore";
import { attachEvaluationMic, noteStitched, observeMic } from "./recording/evaluation";
import { zeroCrossingTone } from "./voiceTone";

const SAMPLE_RATE = 16_000;
/** Keep 400 ms of rolling pre-speech PCM so the first syllable is never clipped when VAD opens. */
const PRE_ROLL_CHUNKS = 4;
const MIN_UTTERANCE_SAMPLES = Math.round(SAMPLE_RATE * 0.28);
/** The longest single clip Voice Mode sends (90 s); stitching never goes past it. */
export const MAX_UTTERANCE_SAMPLES = SAMPLE_RATE * 90;
/** Quiet kept after the last word so soft final consonants are never clipped. */
const TRAILING_SILENCE_KEEP_SAMPLES = Math.round(SAMPLE_RATE * 0.25);
/** A short breath between two stitched clips, so speech models hear a natural pause. */
const STITCH_GAP_MS = 180;

export interface CapturedVoiceUtterance {
  readonly pcm16k: Float32Array<ArrayBuffer>;
  readonly sampleRate: number;
  readonly durationMs: number;
  /** Quiet the mic waited through after the last voiced sound, when a pause ended the clip. */
  readonly quietMs?: number;
}

export interface VadThresholds {
  readonly speechStart: number;
  readonly speechContinue: number;
  readonly bargeInStart: number;
}

export function vadThresholdsFor(sensitivity: VoiceVadSensitivity): VadThresholds {
  switch (sensitivity) {
    case "high":
      return { speechStart: 0.045, speechContinue: 0.025, bargeInStart: 0.14 };
    case "low":
      return { speechStart: 0.12, speechContinue: 0.065, bargeInStart: 0.24 };
    case "normal":
    default:
      return { speechStart: 0.075, speechContinue: 0.04, bargeInStart: 0.18 };
  }
}

export function concatFloat32Chunks(
  chunks: ReadonlyArray<Float32Array>,
): Float32Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Float32Array(new ArrayBuffer(total * 4));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Silent 16 kHz PCM lasting `gapMs`. */
export function silentVoiceSpacer(gapMs: number = STITCH_GAP_MS): Float32Array<ArrayBuffer> {
  const samples = Math.max(0, Math.round((gapMs / 1000) * SAMPLE_RATE));
  return new Float32Array(new ArrayBuffer(samples * 4));
}

/** True when two clips joined by a `gapMs` breath still fit in one clip. */
export function canStitchUtterances(
  first: CapturedVoiceUtterance,
  second: CapturedVoiceUtterance,
  gapMs: number = STITCH_GAP_MS,
): boolean {
  const gapSamples = Math.max(0, Math.round((gapMs / 1000) * SAMPLE_RATE));
  return first.pcm16k.length + gapSamples + second.pcm16k.length <= MAX_UTTERANCE_SAMPLES;
}

/** Joins two 16 kHz clips into one, with a `gapMs` silent breath between them. */
export function stitchVoiceUtterances(
  first: CapturedVoiceUtterance,
  second: CapturedVoiceUtterance,
  gapMs: number = STITCH_GAP_MS,
): CapturedVoiceUtterance {
  const pcm16k = concatFloat32Chunks([first.pcm16k, silentVoiceSpacer(gapMs), second.pcm16k]);
  const durationMs = Math.round((pcm16k.length / SAMPLE_RATE) * 1000);
  const joined = { pcm16k, sampleRate: SAMPLE_RATE, durationMs };
  noteStitched(joined, [first, second]);
  return joined;
}

export function chunkRmsLevel(chunk: Float32Array): number {
  if (chunk.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < chunk.length; i++) {
    const sample = chunk[i]!;
    sumSq += sample * sample;
  }
  return Math.min(1, Math.sqrt(sumSq / chunk.length) * 4);
}

/**
 * Pure VAD state machine (tested directly in unit tests).
 * Takes 100 ms 16 kHz PCM chunks and returns completed utterances + barge-in events.
 */
export class VoiceActivityDetector {
  private preRoll: Float32Array[] = [];
  private speechChunks: Float32Array[] = [];
  private speechSamples = 0;
  private inSpeech = false;
  private silenceMs = 0;
  /** Quiet chunks in a row at the end of the current speech. */
  private trailingSilentChunks = 0;
  private bargeInFrames = 0;
  private noiseFloor = 0.015;
  private idleFrames = 0;

  reset(): void {
    this.preRoll = [];
    this.speechChunks = [];
    this.speechSamples = 0;
    this.inSpeech = false;
    this.silenceMs = 0;
    this.trailingSilentChunks = 0;
    this.bargeInFrames = 0;
    this.idleFrames = 0;
  }

  get isSpeaking(): boolean {
    return this.inSpeech;
  }

  pushChunk(input: {
    readonly chunk: Float32Array;
    readonly sensitivity: VoiceVadSensitivity;
    readonly silenceLimitMs: number;
    readonly agentSpeaking: boolean;
    readonly bargeInEnabled: boolean;
  }): {
    readonly level: number;
    readonly speechStarted: boolean;
    readonly bargeInTriggered: boolean;
    readonly speechActive: boolean;
    readonly speechCanceled: boolean;
    readonly initialChunks: ReadonlyArray<Float32Array> | null;
    readonly utterance: CapturedVoiceUtterance | null;
  } {
    const level = chunkRmsLevel(input.chunk);
    const chunkMs = (input.chunk.length / SAMPLE_RATE) * 1000;
    const thresholds = vadThresholdsFor(input.sensitivity);

    if (!this.inSpeech) {
      // Calibrate room noise floor quickly over the first ~800 ms, then drift smoothly.
      if (level < thresholds.speechStart) {
        const alpha = this.idleFrames < 8 ? 0.35 : 0.06;
        this.noiseFloor = Math.min(0.18, this.noiseFloor * (1 - alpha) + level * alpha);
        this.idleFrames++;
      }
      const adaptiveStart = Math.max(thresholds.speechStart, this.noiseFloor * 2.4);

      if (input.agentSpeaking) {
        if (!input.bargeInEnabled) {
          this.bargeInFrames = 0;
          return {
            level,
            speechStarted: false,
            bargeInTriggered: false,
            speechActive: false,
            speechCanceled: false,
            initialChunks: null,
            utterance: null,
          };
        }
        const bargeThreshold = Math.max(thresholds.bargeInStart, this.noiseFloor * 3.0);
        if (level >= bargeThreshold) {
          this.bargeInFrames++;
          this.preRoll.push(input.chunk);
          if (this.preRoll.length > PRE_ROLL_CHUNKS) this.preRoll.shift();
          // Require ~200 ms sustained loud voice over playback to avoid speaker echo triggers.
          if (this.bargeInFrames >= 2) {
            this.inSpeech = true;
            this.silenceMs = 0;
            this.trailingSilentChunks = 0;
            this.speechChunks = [...this.preRoll];
            this.speechSamples = this.speechChunks.reduce((n, c) => n + c.length, 0);
            this.preRoll = [];
            this.bargeInFrames = 0;
            return {
              level,
              speechStarted: true,
              bargeInTriggered: true,
              speechActive: true,
              speechCanceled: false,
              initialChunks: [...this.speechChunks],
              utterance: null,
            };
          }
        } else {
          this.bargeInFrames = 0;
        }
        return {
          level,
          speechStarted: false,
          bargeInTriggered: false,
          speechActive: false,
          speechCanceled: false,
          initialChunks: null,
          utterance: null,
        };
      }

      this.preRoll.push(input.chunk);
      if (this.preRoll.length > PRE_ROLL_CHUNKS) this.preRoll.shift();

      if (level >= adaptiveStart) {
        this.inSpeech = true;
        this.silenceMs = 0;
        this.trailingSilentChunks = 0;
        this.speechChunks = [...this.preRoll];
        this.speechSamples = this.speechChunks.reduce((n, c) => n + c.length, 0);
        this.preRoll = [];
        return {
          level,
          speechStarted: true,
          bargeInTriggered: false,
          speechActive: true,
          speechCanceled: false,
          initialChunks: [...this.speechChunks],
          utterance: null,
        };
      }
      return {
        level,
        speechStarted: false,
        bargeInTriggered: false,
        speechActive: false,
        speechCanceled: false,
        initialChunks: null,
        utterance: null,
      };
    }

    // Currently capturing speech.
    this.speechChunks.push(input.chunk);
    this.speechSamples += input.chunk.length;

    const adaptiveContinue = Math.max(thresholds.speechContinue, this.noiseFloor * 1.8);
    if (level >= adaptiveContinue) {
      this.silenceMs = 0;
      this.trailingSilentChunks = 0;
    } else {
      this.silenceMs += chunkMs;
      this.trailingSilentChunks++;
    }

    const endedBySilence = this.silenceMs >= input.silenceLimitMs;
    if (endedBySilence || this.speechSamples >= MAX_UTTERANCE_SAMPLES) {
      // Only a pause leaves dead air at the end; a 90 s cut is mid-speech.
      const utterance = this.flush({ trimTrailingSilence: endedBySilence });
      return {
        level,
        speechStarted: false,
        bargeInTriggered: false,
        speechActive: false,
        speechCanceled: utterance === null,
        initialChunks: null,
        utterance,
      };
    }

    return {
      level,
      speechStarted: false,
      bargeInTriggered: false,
      speechActive: true,
      speechCanceled: false,
      initialChunks: null,
      utterance: null,
    };
  }

  flush(options?: { readonly trimTrailingSilence?: boolean }): CapturedVoiceUtterance | null {
    if (!this.inSpeech && this.speechChunks.length === 0) return null;
    let chunks = this.speechChunks;
    let samples = this.speechSamples;
    if (options?.trimTrailingSilence === true && this.trailingSilentChunks > 0) {
      const trimmed = trimTrailingSilence(chunks, samples, this.trailingSilentChunks);
      chunks = trimmed.chunks;
      samples = trimmed.samples;
    }
    const quietMs = options?.trimTrailingSilence === true ? this.silenceMs : undefined;
    this.inSpeech = false;
    this.silenceMs = 0;
    this.trailingSilentChunks = 0;
    this.speechChunks = [];
    this.speechSamples = 0;
    this.bargeInFrames = 0;
    if (samples < MIN_UTTERANCE_SAMPLES) return null;
    const pcm16k = concatFloat32Chunks(chunks);
    return {
      pcm16k,
      sampleRate: SAMPLE_RATE,
      durationMs: Math.round((pcm16k.length / SAMPLE_RATE) * 1000),
      ...(quietMs === undefined ? {} : { quietMs }),
    };
  }
}

/**
 * Drops the dead air the silence hang-time leaves at the end of a clip, keeping about 250 ms of
 * it and never cutting the clip below the shortest one Voice Mode sends.
 */
function trimTrailingSilence(
  chunks: ReadonlyArray<Float32Array>,
  samples: number,
  quietChunks: number,
): { readonly chunks: Float32Array[]; readonly samples: number } {
  const quietStart = Math.max(0, chunks.length - quietChunks);
  let end = quietStart;
  let keptQuiet = 0;
  while (end < chunks.length && keptQuiet < TRAILING_SILENCE_KEEP_SAMPLES) {
    keptQuiet += chunks[end]!.length;
    end++;
  }
  let total = samples;
  for (let index = chunks.length - 1; index >= end; index--) {
    total -= chunks[index]!.length;
  }
  while (total < MIN_UTTERANCE_SAMPLES && end < chunks.length) {
    total += chunks[end]!.length;
    end++;
  }
  return { chunks: chunks.slice(0, end), samples: total };
}

/** A mic chunk from `pcmWorklet.ts`: bare samples, or samples with their audio-clock start time. */
export type VoiceMicChunkMessage =
  | Float32Array
  | { readonly pcm: Float32Array; readonly startTime: number };

/**
 * Reads a mic chunk in either shape. `startTime` is null for a bare chunk or a non-finite time,
 * so an untimed chunk still reaches speech detection but never the recording timeline.
 */
export function readVoiceMicChunk(
  data: unknown,
): { readonly pcm: Float32Array; readonly startTime: number | null } | null {
  if (data instanceof Float32Array) return { pcm: data, startTime: null };
  if (typeof data !== "object" || data === null || !("pcm" in data)) return null;
  if (!(data.pcm instanceof Float32Array)) return null;
  const startTime =
    "startTime" in data && typeof data.startTime === "number" && Number.isFinite(data.startTime)
      ? data.startTime
      : null;
  return { pcm: data.pcm, startTime };
}

/**
 * Wall-clock time (ms, `performance.now()` scale) when a chunk started, or null when the audio
 * clock cannot place it (no start time, or a context whose `currentTime` is not a finite number).
 */
export function voiceMicChunkAtMs(
  startTime: number | null,
  currentTime: number,
  nowMs: number,
): number | null {
  if (startTime === null || !Number.isFinite(currentTime) || !Number.isFinite(nowMs)) return null;
  const atMs = nowMs - (currentTime - startTime) * 1000;
  return Number.isFinite(atMs) ? atMs : null;
}

export interface VoiceMicCaptureConfig {
  readonly utteranceTarget?: () => string | null;
  readonly getCaptureMode: () => VoiceCaptureMode;
  readonly isPttPressed: () => boolean;
  readonly getSensitivity: () => VoiceVadSensitivity;
  readonly getSilenceMs: () => number;
  readonly isAgentSpeaking: () => boolean;
  readonly isBargeInEnabled: () => boolean;
  readonly onLevel: (level: number) => void;
  /** Raw tone reading (0 deep … 1 bright) per chunk, or -1 when the chunk is too quiet. */
  readonly onTone?: (reading: number) => void;
  readonly onSpeechStart: (bargeIn: boolean, initialChunks?: ReadonlyArray<Float32Array>) => void;
  readonly onSpeechChunk?: (chunk: Float32Array) => void;
  readonly onSpeechCancel?: () => void;
  readonly onUtterance: (utterance: CapturedVoiceUtterance) => void;
  readonly onError: (message: string) => void;
  readonly onReady: () => void;
}

/**
 * Owns a single open microphone stream while Voice Mode is active and unmuted.
 * Supports both hands-free VAD and instant-start Push-to-Talk.
 */
export class VoiceMicCapture {
  private readonly config: VoiceMicCaptureConfig;
  private readonly vad = new VoiceActivityDetector();
  private pttChunks: Float32Array[] = [];
  private wasPttPressed = false;
  private stream: MediaStream | undefined;
  private audioContext: AudioContext | undefined;
  private worklet: AudioWorkletNode | undefined;
  private abort: AbortController | undefined;
  private running = false;
  private detachEvaluation: (() => void) | undefined;

  constructor(config: VoiceMicCaptureConfig) {
    this.config = config;
  }

  isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const abort = new AbortController();
    this.abort = abort;
    this.vad.reset();
    this.pttChunks = [];
    this.wasPttPressed = false;

    try {
      const micId = await chooseRecordingMicrophone();
      if (abort.signal.aborted) return;
      const media = await requestMicrophone(micId, abort.signal);
      if (abort.signal.aborted) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = media;

      const context = new AudioContext();
      this.audioContext = context;
      await context.audioWorklet.addModule(workletUrl);
      if (abort.signal.aborted) {
        this.stop();
        return;
      }
      const node = new AudioWorkletNode(context, "t3-pcm-capture", {
        channelCount: 1,
        processorOptions: { timed: true },
      });
      this.worklet = node;

      node.port.onmessage = ({ data }: MessageEvent<VoiceMicChunkMessage | number | "stopped">) => {
        if (abort.signal.aborted || !this.running) return;
        if (data === "stopped") return;
        if (typeof data === "number") {
          this.config.onLevel(data);
          return;
        }
        const chunk = readVoiceMicChunk(data);
        if (!chunk) return;
        const atMs = voiceMicChunkAtMs(chunk.startTime, context.currentTime, performance.now());
        if (chunk.startTime !== null && atMs !== null) {
          observeMic(
            context,
            chunk.startTime,
            atMs,
            chunk.pcm,
            this.config.utteranceTarget?.() ?? null,
          );
        }
        this.config.onTone?.(zeroCrossingTone(chunk.pcm, SAMPLE_RATE));
        this.handlePcmChunk(chunk.pcm);
      };

      node.onprocessorerror = () => {
        this.config.onError(m(msg("Microphone audio processor failed.")));
      };

      for (const track of media.getTracks()) {
        track.addEventListener(
          "ended",
          () => {
            if (this.running) {
              this.config.onError(m(msg("Microphone disconnected.")));
              this.stop();
            }
          },
          { once: true },
        );
      }

      context.createMediaStreamSource(media).connect(node);
      node.connect(context.destination);
      await context.resume();
      if (abort.signal.aborted) {
        this.stop();
        return;
      }
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
      node.port.postMessage("start");
      const track = media.getAudioTracks()[0];
      if (track) {
        this.detachEvaluation = attachEvaluationMic(context, track);
      }
      this.config.onReady();
    } catch (error) {
      if (!abort.signal.aborted) {
        const message =
          error instanceof Error ? error.message : "Could not open microphone for Voice Mode.";
        this.config.onError(message);
      }
      this.stop();
    }
  }

  /** Flushes any in-progress PTT capture when the user releases the push-to-talk control. */
  flushPushToTalk(): void {
    if (this.pttChunks.length === 0) {
      if (this.wasPttPressed) {
        this.wasPttPressed = false;
        this.config.onSpeechCancel?.();
      }
      return;
    }
    const pcm16k = concatFloat32Chunks(this.pttChunks);
    this.pttChunks = [];
    this.wasPttPressed = false;
    if (pcm16k.length < MIN_UTTERANCE_SAMPLES) {
      this.config.onSpeechCancel?.();
      return;
    }
    this.config.onUtterance({
      pcm16k,
      sampleRate: SAMPLE_RATE,
      durationMs: Math.round((pcm16k.length / SAMPLE_RATE) * 1000),
    });
  }

  stop(): void {
    const hadOpenCapture = this.vad.isSpeaking || this.wasPttPressed;
    this.running = false;
    this.detachEvaluation?.();
    this.detachEvaluation = undefined;
    this.abort?.abort();
    this.abort = undefined;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
      this.worklet?.port.postMessage("stop");
    } catch {
      // Already closed.
    }
    this.worklet?.disconnect();
    this.worklet?.port.close();
    this.worklet = undefined;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    void this.audioContext?.close().catch(() => {});
    this.audioContext = undefined;
    this.vad.reset();
    this.pttChunks = [];
    this.wasPttPressed = false;
    if (hadOpenCapture) {
      this.config.onSpeechCancel?.();
    }
    this.config.onLevel(0);
  }

  private handlePcmChunk(chunk: Float32Array): void {
    const mode = this.config.getCaptureMode();
    if (mode === "push-to-talk") {
      const pressed = this.config.isPttPressed();
      if (pressed) {
        if (!this.wasPttPressed) {
          this.wasPttPressed = true;
          this.pttChunks = [chunk];
          this.config.onSpeechStart(this.config.isAgentSpeaking(), [chunk]);
          return;
        }
        this.pttChunks.push(chunk);
        this.config.onSpeechChunk?.(chunk);
      } else if (this.wasPttPressed) {
        this.flushPushToTalk();
      }
      return;
    }

    // Hands-free VAD mode.
    const step = this.vad.pushChunk({
      chunk,
      sensitivity: this.config.getSensitivity(),
      silenceLimitMs: this.config.getSilenceMs(),
      agentSpeaking: this.config.isAgentSpeaking(),
      bargeInEnabled: this.config.isBargeInEnabled(),
    });
    if (step.speechStarted) {
      this.config.onSpeechStart(step.bargeInTriggered, step.initialChunks ?? [chunk]);
    } else if (step.speechActive || step.utterance) {
      this.config.onSpeechChunk?.(chunk);
    }
    if (step.speechCanceled) {
      this.config.onSpeechCancel?.();
    }
    if (step.utterance) {
      this.config.onUtterance(step.utterance);
    }
  }
}
