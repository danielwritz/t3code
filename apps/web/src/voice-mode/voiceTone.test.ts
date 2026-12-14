import { describe, expect, it } from "vite-plus/test";

import {
  NEUTRAL_VOICE_TONE,
  createVoiceToneTracker,
  quantizeVoiceTone,
  smoothVoiceTone,
  zeroCrossingTone,
} from "./voiceTone";

function sine(hz: number, sampleRate: number, length: number, gain = 0.4): Float32Array {
  const out = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    out[index] = gain * Math.sin((2 * Math.PI * hz * index) / sampleRate);
  }
  return out;
}

describe("voice tone meter", () => {
  it("reads a low hum as deep and a high hiss as bright", () => {
    const deep = zeroCrossingTone(sine(180, 16_000, 1_600), 16_000);
    const middle = zeroCrossingTone(sine(650, 16_000, 1_600), 16_000);
    const bright = zeroCrossingTone(sine(2_200, 16_000, 1_600), 16_000);
    expect(deep).toBeGreaterThanOrEqual(0);
    expect(deep).toBeLessThan(0.15);
    expect(middle).toBeGreaterThan(deep);
    expect(bright).toBeGreaterThan(0.85);
    expect(bright).toBeLessThanOrEqual(1);
  });

  it("gives the same tone at any sample rate", () => {
    const at16k = zeroCrossingTone(sine(500, 16_000, 1_600), 16_000);
    const at48k = zeroCrossingTone(sine(500, 48_000, 1_024), 48_000);
    expect(Math.abs(at16k - at48k)).toBeLessThan(0.05);
  });

  it("reads raw PCM16 integers with a scale", () => {
    const float = sine(900, 16_000, 1_600);
    const pcm = Int16Array.from(float, (sample) => Math.round(sample * 32_767));
    expect(zeroCrossingTone(pcm, 16_000, pcm.length, 1 / 32_768)).toBeCloseTo(
      zeroCrossingTone(float, 16_000),
      2,
    );
  });

  it("skips frames too quiet or too short to judge", () => {
    expect(zeroCrossingTone(sine(500, 16_000, 1_600, 0.002), 16_000)).toBe(-1);
    expect(zeroCrossingTone(new Float32Array(1_600), 16_000)).toBe(-1);
    expect(zeroCrossingTone(sine(500, 16_000, 10), 16_000)).toBe(-1);
    expect(smoothVoiceTone(0.3, -1)).toBe(0.3);
    expect(smoothVoiceTone(0.3, 0.9, 0.5)).toBeCloseTo(0.6, 6);
  });

  it("reports only visible steps, and resets to neutral", () => {
    const seen: number[] = [];
    const tracker = createVoiceToneTracker((tone) => seen.push(tone));
    tracker.push(-1);
    expect(seen).toEqual([]);
    for (let index = 0; index < 20; index++) tracker.push(0.95);
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.at(-1)).toBe(0.95);
    for (const tone of seen) expect(quantizeVoiceTone(tone)).toBe(tone);
    const before = seen.length;
    tracker.push(0.95);
    expect(seen).toHaveLength(before);
    tracker.reset();
    expect(seen.at(-1)).toBe(NEUTRAL_VOICE_TONE);
  });
});
