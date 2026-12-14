import { describe, expect, it } from "vite-plus/test";
import { VoiceActivityDetector } from "./voiceMicCapture";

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
