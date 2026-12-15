import { describe, expect, it, vi } from "vite-plus/test";
import { createCapture } from "./capture";
import { readJournal, reviewPoints } from "./journal";
import { beginPlaybackReference, subscribePlaybackReference } from "./playbackReference";
import { MAX_DURATION_MS } from "./types";
import { createTimeline } from "./timeline";

const state = {
  sessions: { a: { joinedAt: 1, muted: false }, b: { joinedAt: 2, muted: false } },
  micTargetKey: "a",
  micMuted: false,
  speakerMuted: false,
  pttActive: false,
  settings: { captureMode: "hands-free" },
} as const;
const a = { threadKey: "a", joinedAt: 1, local: true };
const b = { threadKey: "b", joinedAt: 2, local: true };

function fixture() {
  let clock = 0;
  let file = "";
  const done = Promise.withResolvers<void>();
  const timeline = createTimeline(
    async (batch) => {
      file += batch + "\n";
      if (JSON.parse(batch).header.complete) done.resolve();
      return true;
    },
    () => done.reject(new Error("Unexpected write failure")),
    () => clock,
  );
  const capture = createCapture(timeline, () => clock);
  clock = 500;
  return {
    capture,
    async finish() {
      timeline.close("stop");
      await done.promise;
      return readJournal(new TextEncoder().encode(file))!.rows;
    },
  };
}

describe("call evaluation", () => {
  it("continues across blur only for the same indicated hands-free call", async () => {
    const { capture, finish } = fixture();
    expect(capture.canContinue(state, false)).toBe(false);
    capture.add("a", 1);
    capture.update(state, true, 0);
    expect(capture.canContinue(state, false)).toBe(true);
    expect(capture.canContinue({ ...state, micTargetKey: "b" }, false)).toBe(false);
    expect(capture.canContinue({ ...state, micMuted: true }, false)).toBe(false);
    expect(capture.canContinue({ ...state, sessions: {} }, false)).toBe(false);
    expect(
      capture.canContinue(
        {
          ...state,
          sessions: { a: { joinedAt: 3, muted: false } },
        },
        false,
      ),
    ).toBe(false);
    expect(
      capture.canContinue(
        {
          ...state,
          settings: { captureMode: "push-to-talk" },
          pttActive: true,
        },
        false,
      ),
    ).toBe(false);
    capture.update(state, false, 1);
    expect(capture.canContinue(state, false)).toBe(false);
    await finish();
  });

  it("splits crossing frames into twelve recoverable five-minute PCM16 segments", async () => {
    let clock = 0;
    const files = new Map<number, string>();
    const done = Promise.withResolvers<void>();
    const timeline = createTimeline(
      async (batch) => {
        const { segment, complete } = JSON.parse(batch).header;
        files.set(segment, (files.get(segment) ?? "") + batch + "\n");
        if (segment === 11 && complete) done.resolve();
        return true;
      },
      () => done.reject(new Error("Unexpected write failure")),
      () => clock,
    );
    timeline.event(1, "start");
    for (let index = 1; index < 12; index++) {
      clock = index * MAX_DURATION_MS + 50;
      const frame = new Float32Array(1600).fill(0.25, 0, 800).fill(-0.5, 800);
      expect(timeline.audio(1, "mic", clock - 100, frame)).toBe(true);
      clock += 500;
      timeline.flush();
    }
    clock = 12 * MAX_DURATION_MS - 1;
    timeline.close("stop");
    await done.promise;
    expect(files.size).toBe(12);
    const ids = new Set<string>();
    for (const [segment, text] of files) {
      const { header, rows } = readJournal(new TextEncoder().encode(text))!;
      expect(header).toMatchObject({ segment, format: "pcm16le", complete: true });
      ids.add(header.id);
      const pieces = rows.flatMap((row) =>
        row.kind === "mic" ? [[row.atMs, row.pcm.length, row.pcm[0]]] : [],
      );
      expect(pieces).toEqual([
        ...(segment > 0 ? [[0, 800, -0.5]] : []),
        ...(segment < 11 ? [[MAX_DURATION_MS - 50, 800, 0.25]] : []),
      ]);
    }
    expect(ids.size).toBe(1);
  });

  it("withholds samples and late hypotheses across mute, lost visibility and target switches", async () => {
    const { capture, finish } = fixture();
    const withheld = new Float32Array([0.75]);
    const allowed = new Float32Array([0.25]);
    const mic = (start: number, pcm = withheld, target: string | null = null) =>
      capture.mic(start, 200, pcm, target);
    capture.update(state, true, 0);
    mic(0.1);
    capture.add("a", 1);
    capture.update(state, true, 1);
    mic(0.8);
    mic(1.1, allowed);
    const observe = capture.transcript("a", [allowed]);
    observe?.("partial", "synthetic");
    capture.update({ ...state, micMuted: true }, true, 2);
    mic(2.2);
    capture.update(state, true, 3);
    observe?.("final", "forbidden");
    mic(2.9);
    expect(capture.transcript("a", [allowed])).toBeUndefined();
    capture.update(state, false, 4);
    mic(4.1);
    capture.add("b", 2);
    capture.update({ ...state, micTargetKey: "b" }, true, 5);
    mic(5.1, withheld, "a");
    mic(5.2, allowed, "b");
    capture.output({ ...a, kind: "pcm", sampleRate: 16000, atMs: 500, pcm: withheld });
    capture.output({ ...b, kind: "pcm", sampleRate: 16000, atMs: 500, pcm: allowed });
    capture.output({ ...b, kind: "end", interrupted: true, atMs: 500 });
    capture.update({ ...state, sessions: {} }, true, 6);
    mic(6.1);
    const rows = await finish();
    expect(
      rows.flatMap((row) => (row.kind === "event" ? [] : [[row.call, row.kind, row.pcm[0]]])),
    ).toEqual([
      [1, "mic", 0.25],
      [2, "mic", 0.25],
      [2, "assistant", 0.25],
    ]);
    expect(rows.flatMap((row) => (row.kind === "event" && row.text ? [row.text] : []))).toEqual([
      "synthetic",
    ]);
    expect(rows.some((row) => row.kind === "event" && row.event === "cutoff")).toBe(true);
  });

  it("drops the PTT crossing prefix and never recovers it from live transcription", async () => {
    const { capture, finish } = fixture();
    const ptt = { ...state, settings: { captureMode: "push-to-talk" } } as const;
    capture.add("a", 1);
    capture.update(ptt, true, 0);
    const crossing = new Float32Array(1600).fill(1, 0, 800);
    capture.mic(0, 0, crossing, null);
    capture.update({ ...ptt, pttActive: true }, true, 0.05);
    capture.mic(0, 0, crossing, null);
    expect(capture.transcript("a", [crossing])).toBeUndefined();
    const clean = new Float32Array([0.5]);
    capture.mic(0.1, 100, clean, null);
    const observe = capture.transcript("a", [clean]);
    capture.update(ptt, true, 0.2);
    capture.mic(0.3, 300, crossing, null);
    observe?.("final", "clean");
    const rows = await finish();
    expect(rows.filter((row) => row.kind === "mic")).toHaveLength(2);
    expect(rows.some((row) => row.kind === "mic" && row.pcm.includes(1))).toBe(false);
    expect(rows.some((row) => row.kind === "event" && row.text === "clean")).toBe(true);
  });

  it("opens no tap on a different call and records only a gap for system speech", async () => {
    const { capture, finish } = fixture();
    capture.add("a", 1);
    capture.update(state, true, 0);
    const tap = vi.fn();
    const unsubscribe = subscribePlaybackReference(capture.output, capture.allowsOutput);
    try {
      expect(
        beginPlaybackReference(b, { captureStream: tap, volume: 1 } as unknown as HTMLAudioElement),
      ).toBeUndefined();
      expect(tap).not.toHaveBeenCalled();
      using _now = vi.spyOn(performance, "now").mockReturnValue(500);
      const src = "https://example.invalid/audio";
      const media = {
        captureStream: tap,
        volume: 1,
        src,
        currentSrc: src,
      } as unknown as HTMLAudioElement;
      beginPlaybackReference({ ...a, local: false }, media)?.(false);
      beginPlaybackReference({ ...a, joinedAt: 3 }, media)?.(false);
      expect(tap).not.toHaveBeenCalled();
      beginPlaybackReference(a)?.(false);
    } finally {
      unsubscribe();
    }
    const rows = await finish();
    expect(rows.some((row) => row.kind === "event" && row.event === "gap-excluded")).toBe(true);
    expect(rows.some((row) => row.kind === "event" && row.event === "gap-system")).toBe(true);
    expect(rows.some((row) => row.kind === "assistant")).toBe(false);
  });

  it("keeps local work and screen aliases without exposing caller tokens or repeating actions", async () => {
    const { capture, finish } = fixture();
    const sent = { payload: "synthetic-private-value" };
    capture.add("a", 1);
    capture.update(state, true, 0);
    capture.screen("synthetic-private-view");
    capture.trace("a", "dispatch", sent);
    capture.trace("b", "result", sent);
    capture.trace("a", "sent", sent);
    capture.trace("a", "dispatch", {});
    const rows = await finish();
    expect(JSON.stringify(rows)).not.toContain("synthetic-private");
    expect(reviewPoints(rows)).toMatchObject([{ call: 1, event: "dispatch", work: 2 }]);
  });

  it("fails closed on a slow or rejected writer without a successful final batch", async () => {
    const failed = vi.fn();
    const write = Promise.withResolvers<boolean>();
    const timeline = createTimeline(
      () => write.promise,
      failed,
      () => 0,
    );
    timeline.event(1, "start");
    timeline.flush();
    for (let i = 0; i < 65; i++) timeline.event(1, "held");
    timeline.close("stop");
    expect(failed).toHaveBeenCalledOnce();
    write.resolve(false);
    const rejected = Promise.withResolvers<void>();
    const second = createTimeline(
      async () => false,
      () => rejected.resolve(),
      () => 0,
    );
    second.event(1, "start");
    await rejected.promise;
    expect(second.audio(1, "mic", 0, new Float32Array([1]))).toBe(false);
  });
});
