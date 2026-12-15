import { describe, expect, it } from "vite-plus/test";
import { playbackWav, readJournal } from "./journal";
import { MAX_DURATION_MS, SAMPLE_RATE, type RecordingHeader } from "./types";

const header = { id: "local", startedAt: 123, durationMs: 100, bytes: 8, complete: false };
const event = { seq: 0, atMs: 0, call: 1, kind: "event", event: "mark", text: "café" } as const;
const mic = { seq: 1, atMs: 1, call: 1, kind: "mic", pcm: "AACAPwAAAL8=" } as const;
const encoder = new TextEncoder();

function line(rows: readonly unknown[], patch: Partial<RecordingHeader> = {}) {
  return JSON.stringify({ header: { ...header, ...patch }, rows }) + "\n";
}

describe("readJournal", () => {
  it("recovers committed batches with little-endian samples and stops at completion", () => {
    const end = { complete: true, durationMs: 200 };
    const file = line([event]) + line([mic], end) + line([{ ...event, seq: 2 }], end);
    expect(readJournal(encoder.encode(file))).toEqual({
      header: { ...header, ...end },
      rows: [event, { ...mic, pcm: new Float32Array([1, -0.5]) }],
    });
  });

  it("discards the entire damaged batch and never skips ahead to a later batch", () => {
    const first = line([event]);
    const last = line([mic], { complete: true });
    const partial = { header, rows: [event] };
    expect(readJournal(encoder.encode(first + last.slice(0, -1)))).toEqual(partial);
    for (const damaged of [
      '{"header":\n',
      line([mic, { ...mic, seq: 2, pcm: "!" }], { durationMs: 200 }),
      line([mic, { ...event, seq: 3 }]),
      line([mic], { id: "other" }),
      line([mic], { startedAt: 124 }),
      line([mic], { durationMs: 99 }),
      line([{ ...mic, atMs: 101 }]),
    ]) {
      expect(readJournal(encoder.encode(first + damaged + last))).toEqual(partial);
    }
  });

  it("rejects malformed or oversized input before exposing a first batch", () => {
    const oversized = new Uint8Array(64 * 1024 * 1024 + 1);
    oversized.set(encoder.encode(line([event])));
    expect(readJournal(oversized)).toBeNull();
    for (const file of [
      line([mic]),
      line([event], { durationMs: MAX_DURATION_MS + 1 }),
      line([event, { ...mic, pcm: "AAA=" }]),
      line([event, { ...mic, pcm: "AACAfw==" }]),
      line([event, { ...mic, pcm: btoa("\0".repeat(1_601 * 4)) }]),
      line([event, { ...mic, atMs: MAX_DURATION_MS }], { durationMs: MAX_DURATION_MS }),
      line([{ ...event, text: "a".repeat(512 * 1024) }]),
      line(Array.from({ length: 129 }, (_, seq) => ({ ...event, seq }))),
    ]) {
      expect(readJournal(encoder.encode(file))).toBeNull();
    }
  });

  it("keeps the previous header when a final batch would exceed the journal row limit", () => {
    const batches = Array.from({ length: 240 }, (_, batch) =>
      line(Array.from({ length: 100 }, (_, i) => ({ ...event, seq: batch * 100 + i }))),
    );
    batches.push(line([{ ...event, seq: 24_000 }], { complete: true }));
    const result = readJournal(encoder.encode(batches.join("")));
    expect(result?.header.complete).toBe(false);
    expect(result?.rows).toHaveLength(24_000);
  });
});

describe("playbackWav", () => {
  it("places mic left and assistant right on one clock, with silent gaps and a hard stop", () => {
    const wav = playbackWav(2, [
      event,
      { ...mic, pcm: new Float32Array([1, -0.5]) },
      { ...mic, kind: "assistant", seq: 2, atMs: 1.0625, pcm: new Float32Array([-2]) },
      { ...mic, seq: 3, call: 2, atMs: 1.9375, pcm: new Float32Array([2, 1]) },
    ]);
    const view = new DataView(wav);
    expect(view.getUint32(4, true)).toBe(wav.byteLength - 8);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(32 * 4);
    const samples = Array.from({ length: 64 }, (_, i) => view.getInt16(44 + i * 2, true));
    const expected = Array<number>(64).fill(0);
    expected[32] = 32_767;
    expected[34] = -16_384;
    expected[35] = -32_768;
    expected[62] = 32_767;
    expect(samples).toEqual(expected);
  });

  it("caps playback allocation even when given an unchecked duration", () => {
    expect(playbackWav(Number.MAX_VALUE, []).byteLength).toBe(
      44 + (MAX_DURATION_MS / 1000) * SAMPLE_RATE * 4,
    );
    expect(playbackWav(Number.NaN, []).byteLength).toBe(44);
  });
});
