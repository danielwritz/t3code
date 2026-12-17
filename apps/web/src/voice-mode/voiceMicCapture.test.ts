import { describe, expect, it } from "vite-plus/test";
import {
  canStitchUtterances,
  MAX_UTTERANCE_SAMPLES,
  readVoiceMicChunk,
  stitchVoiceUtterances,
  VoiceActivityDetector,
  voiceMicChunkAtMs,
} from "./voiceMicCapture";

function toneChunk(amplitude: number, samples = 1_600): Float32Array {
  const arr = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    arr[i] = Math.sin((i / 16) * Math.PI * 2) * amplitude;
  }
  return arr;
}

describe("VoiceActivityDetector", () => {
  it("captures pre-roll + speech and emits utterance after silence hang-time", () => {
    const vad = new VoiceActivityDetector();
    const quiet = toneChunk(0.002);
    const speech = toneChunk(0.12);

    // 3 quiet pre-roll chunks (300 ms)
    for (let i = 0; i < 3; i++) {
      const res = vad.pushChunk({
        chunk: quiet,
        sensitivity: "normal",
        silenceLimitMs: 400,
        agentSpeaking: false,
        bargeInEnabled: true,
      });
      expect(res.speechStarted).toBe(false);
      expect(res.utterance).toBeNull();
    }

    // Speech starts
    const start = vad.pushChunk({
      chunk: speech,
      sensitivity: "normal",
      silenceLimitMs: 400,
      agentSpeaking: false,
      bargeInEnabled: true,
    });
    expect(start.speechStarted).toBe(true);
    expect(vad.isSpeaking).toBe(true);

    // 4 more speech chunks (400 ms)
    for (let i = 0; i < 4; i++) {
      vad.pushChunk({
        chunk: speech,
        sensitivity: "normal",
        silenceLimitMs: 400,
        agentSpeaking: false,
        bargeInEnabled: true,
      });
    }

    // 4 quiet chunks = 400 ms silence -> emits utterance
    let emitted = null;
    for (let i = 0; i < 4; i++) {
      const res = vad.pushChunk({
        chunk: quiet,
        sensitivity: "normal",
        silenceLimitMs: 400,
        agentSpeaking: false,
        bargeInEnabled: true,
      });
      if (res.utterance) emitted = res.utterance;
    }
    expect(emitted).not.toBeNull();
    expect(emitted!.durationMs).toBeGreaterThanOrEqual(1_000);
    expect(vad.isSpeaking).toBe(false);
  });

  it("triggers barge-in only on sustained loud speech while agent is speaking", () => {
    const vad = new VoiceActivityDetector();
    const softEcho = toneChunk(0.03);
    const loudVoice = toneChunk(0.2);

    // Soft speaker bleed does not trigger barge-in.
    for (let i = 0; i < 5; i++) {
      const res = vad.pushChunk({
        chunk: softEcho,
        sensitivity: "normal",
        silenceLimitMs: 500,
        agentSpeaking: true,
        bargeInEnabled: true,
      });
      expect(res.bargeInTriggered).toBe(false);
    }

    // First loud frame arms; second loud frame triggers barge-in.
    const f1 = vad.pushChunk({
      chunk: loudVoice,
      sensitivity: "normal",
      silenceLimitMs: 500,
      agentSpeaking: true,
      bargeInEnabled: true,
    });
    expect(f1.bargeInTriggered).toBe(false);

    const f2 = vad.pushChunk({
      chunk: loudVoice,
      sensitivity: "normal",
      silenceLimitMs: 500,
      agentSpeaking: true,
      bargeInEnabled: true,
    });
    expect(f2.bargeInTriggered).toBe(true);
    expect(f2.speechStarted).toBe(true);
    expect(f2.initialChunks?.length).toBeGreaterThanOrEqual(2);
  });

  it("emits initial pre-roll chunks on speech start, streams active chunks, and signals cancel on too-short clicks", () => {
    const vad = new VoiceActivityDetector();
    const quiet = toneChunk(0.002);
    const click = toneChunk(0.12, 800); // 50 ms short noise spike

    // One quiet pre-roll frame + short 50ms spike -> starts speech with pre-roll.
    vad.pushChunk({
      chunk: quiet,
      sensitivity: "normal",
      silenceLimitMs: 100,
      agentSpeaking: false,
      bargeInEnabled: true,
    });
    const started = vad.pushChunk({
      chunk: click,
      sensitivity: "normal",
      silenceLimitMs: 100,
      agentSpeaking: false,
      bargeInEnabled: true,
    });
    expect(started.speechStarted).toBe(true);
    expect(started.initialChunks).toHaveLength(2);

    // Silence ends the clip while total samples remain below MIN_UTTERANCE_SAMPLES (4480).
    const canceled = vad.pushChunk({
      chunk: toneChunk(0.001, 1_600),
      sensitivity: "normal",
      silenceLimitMs: 100,
      agentSpeaking: false,
      bargeInEnabled: true,
    });
    expect(canceled.utterance).toBeNull();
    expect(canceled.speechCanceled).toBe(true);
  });
});

function push(vad: VoiceActivityDetector, chunk: Float32Array, silenceLimitMs: number) {
  return vad.pushChunk({
    chunk,
    sensitivity: "normal",
    silenceLimitMs,
    agentSpeaking: false,
    bargeInEnabled: true,
  });
}

function clip(samples: number, value: number) {
  const pcm16k = new Float32Array(new ArrayBuffer(samples * 4)).fill(value);
  return { pcm16k, sampleRate: 16_000, durationMs: Math.round(samples / 16) };
}

describe("dead air and stitching", () => {
  it("trims the dead air a pause leaves, keeping about 250 ms after the last word", () => {
    const vad = new VoiceActivityDetector();
    const speech = toneChunk(0.12);
    const quiet = toneChunk(0.001);
    for (let i = 0; i < 10; i++) push(vad, speech, 1_500);
    let utterance = null;
    for (let i = 0; i < 15 && !utterance; i++) utterance = push(vad, quiet, 1_500).utterance;
    // 1 s of speech + 300 ms of quiet, not the full 1.5 s of hang-time.
    expect(utterance?.durationMs).toBe(1_300);
    expect(utterance?.pcm16k.length).toBe(13 * 1_600);
    // The call report times the last voiced sound from this, without guessing.
    expect(utterance?.quietMs).toBe(1_500);
  });

  it("never trims a clip below the shortest one Voice Mode sends", () => {
    const vad = new VoiceActivityDetector();
    expect(push(vad, toneChunk(0.12, 320), 500).speechStarted).toBe(true);
    const quiet = toneChunk(0.001, 4_000);
    push(vad, quiet, 500);
    const { utterance } = push(vad, quiet, 500);
    expect(utterance?.pcm16k.length).toBe(320 + 8_000);
  });

  it("keeps everything when a clip is cut at 90 s mid-speech", () => {
    const vad = new VoiceActivityDetector();
    const speech = toneChunk(0.12);
    const quiet = toneChunk(0.001);
    for (let i = 0; i < 894; i++) push(vad, speech, 1_500);
    let utterance = null;
    for (let i = 0; i < 6; i++) utterance = push(vad, quiet, 1_500).utterance ?? utterance;
    expect(utterance?.pcm16k.length).toBe(MAX_UTTERANCE_SAMPLES);
  });

  it("joins two clips with a 180 ms breath and stops at 90 s", () => {
    const joined = stitchVoiceUtterances(clip(1_600, 0.5), clip(800, -0.5));
    expect(joined.pcm16k.length).toBe(1_600 + 2_880 + 800);
    expect(joined.durationMs).toBe(330);
    expect(joined.sampleRate).toBe(16_000);
    expect(joined.pcm16k[1_599]).toBe(0.5);
    expect(joined.pcm16k.slice(1_600, 4_480).every((sample) => sample === 0)).toBe(true);
    expect(joined.pcm16k[4_480]).toBe(-0.5);

    const long = clip(MAX_UTTERANCE_SAMPLES - 2_880 - 100, 0.1);
    expect(canStitchUtterances(long, clip(100, 0.1))).toBe(true);
    expect(canStitchUtterances(long, clip(101, 0.1))).toBe(false);
  });
});

describe("mic chunk messages", () => {
  it("reads a bare chunk and a timed chunk", () => {
    const pcm = new Float32Array(1_600);
    expect(readVoiceMicChunk(pcm)).toEqual({ pcm, startTime: null });
    expect(readVoiceMicChunk({ pcm, startTime: 2.5 })).toEqual({ pcm, startTime: 2.5 });
  });

  it("drops the start time when it is not a finite number", () => {
    const pcm = new Float32Array(1_600);
    expect(readVoiceMicChunk({ pcm, startTime: Number.NaN })).toEqual({ pcm, startTime: null });
    expect(readVoiceMicChunk({ pcm })).toEqual({ pcm, startTime: null });
  });

  it("ignores messages without samples", () => {
    expect(readVoiceMicChunk(undefined)).toBeNull();
    expect(readVoiceMicChunk({ startTime: 1 })).toBeNull();
    expect(readVoiceMicChunk({ pcm: [0, 0], startTime: 1 })).toBeNull();
  });

  it("places a chunk on the wall clock only when the audio clock is finite", () => {
    expect(voiceMicChunkAtMs(2, 2.5, 10_000)).toBe(9_500);
    expect(voiceMicChunkAtMs(null, 2.5, 10_000)).toBeNull();
    expect(voiceMicChunkAtMs(2, Number.NaN, 10_000)).toBeNull();
    expect(voiceMicChunkAtMs(2, undefined as unknown as number, 10_000)).toBeNull();
  });
});
