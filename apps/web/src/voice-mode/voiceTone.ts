// Fork-only: a tiny "voice tone" meter for the Voice Orbs: 0 is a deep, warm voice and 1 a bright,
// crisp one. It reads the zero-crossing rate of the audio already flowing through the call or
// narration, so it costs one pass over a buffer that is reused, with no allocation per frame.
import {
  READ_ALOUD_LEVEL_INTERVAL_MS,
  readAloudLevel,
  smoothReadAloudLevel,
} from "@t3tools/shared/read-aloud";

/** Tone used when nothing has been measured yet. */
export const NEUTRAL_VOICE_TONE = 0.5;

/** Below this RMS a frame is too quiet to judge; the meter keeps its last tone. */
const QUIET_RMS = 0.01;
/** A crossing only counts once the signal leaves this band, so hiss near zero is ignored. */
const DEAD_BAND = 0.003;
/** Rough dominant frequency (Hz) that maps to tone 0 and tone 1, on a log scale. */
const DEEP_HZ = 170;
const BRIGHT_HZ = 2_400;
const LOG_DEEP = Math.log2(DEEP_HZ);
const LOG_SPAN = Math.log2(BRIGHT_HZ) - LOG_DEEP;

/**
 * Tone (0–1) of a PCM frame from its zero-crossing rate, or -1 when the frame is too quiet.
 * Works on Float32 samples (-1..1) or raw PCM16 integers when `scale` is 1 / 32768.
 */
export function zeroCrossingTone(
  samples: ArrayLike<number>,
  sampleRate: number,
  length: number = samples.length,
  scale = 1,
): number {
  const count = Math.min(length, samples.length);
  if (count < 32 || !(sampleRate > 0)) return -1;
  let energy = 0;
  let crossings = 0;
  let sign = 0;
  for (let index = 0; index < count; index++) {
    const sample = samples[index]! * scale;
    energy += sample * sample;
    const next = sample > DEAD_BAND ? 1 : sample < -DEAD_BAND ? -1 : 0;
    if (next !== 0) {
      if (sign !== 0 && next !== sign) crossings++;
      sign = next;
    }
  }
  if (Math.sqrt(energy / count) < QUIET_RMS) return -1;
  // Two crossings per cycle: crossings / 2 / seconds is the rough dominant frequency.
  const hz = Math.max(1, (crossings * sampleRate) / (2 * count));
  return Math.max(0, Math.min(1, (Math.log2(hz) - LOG_DEEP) / LOG_SPAN));
}

/** Eases the shown tone toward a new reading; a quiet frame (-1) leaves it where it was. */
export function smoothVoiceTone(previous: number, reading: number, rate = 0.3): number {
  if (reading < 0) return previous;
  return previous + (reading - previous) * rate;
}

/** Rounds a tone to twentieths, so a store only changes when the tone visibly moves. */
export function quantizeVoiceTone(tone: number): number {
  return Math.round(Math.max(0, Math.min(1, tone)) * 20) / 20;
}

/**
 * Keeps a smoothed tone and reports it only when it moves a visible step. Allocates nothing per
 * call, so it is safe on audio callbacks that fire many times a second.
 */
export function createVoiceToneTracker(report: (tone: number) => void): {
  readonly push: (reading: number) => void;
  readonly reset: () => void;
} {
  let smooth = NEUTRAL_VOICE_TONE;
  let reported = NEUTRAL_VOICE_TONE;
  return {
    push: (reading) => {
      smooth = smoothVoiceTone(smooth, reading);
      const next = quantizeVoiceTone(smooth);
      if (next !== reported) {
        reported = next;
        report(next);
      }
    },
    reset: () => {
      smooth = NEUTRAL_VOICE_TONE;
      if (reported !== NEUTRAL_VOICE_TONE) {
        reported = NEUTRAL_VOICE_TONE;
        report(NEUTRAL_VOICE_TONE);
      }
    },
  };
}

const PLAYBACK_SAMPLES = 1024;

type CapturableAudio = HTMLAudioElement & { captureStream?: () => MediaStream };

/**
 * Like T3's `playbackLevels`, but one analyser reports both loudness and tone for narration.
 * Browsers without `captureStream`, such as Safari, report nothing.
 */
export function playbackLevelsAndTone(
  audio: HTMLAudioElement,
  listener: (level: number, tone: number) => void,
): () => void {
  const capture = (audio as CapturableAudio).captureStream;
  if (!capture) return () => {};
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let level = 0;
  let tone = NEUTRAL_VOICE_TONE;
  const samples = new Float32Array(PLAYBACK_SAMPLES);
  const tick = () => {
    if (audio.paused) {
      if (level) listener((level = 0), tone);
      return;
    }
    if (!analyser) {
      // A captured stream gets its audio track once the element plays.
      const stream = capture.call(audio);
      if (!stream.getAudioTracks().length) return;
      context = new AudioContext();
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = PLAYBACK_SAMPLES;
      source.connect(analyser);
    }
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    level = smoothReadAloudLevel(level, readAloudLevel(energy / samples.length));
    tone = smoothVoiceTone(tone, zeroCrossingTone(samples, context?.sampleRate ?? 48_000));
    listener(level, tone);
  };
  const timer = setInterval(tick, READ_ALOUD_LEVEL_INTERVAL_MS);
  return () => {
    clearInterval(timer);
    source?.disconnect();
    void context?.close();
  };
}
