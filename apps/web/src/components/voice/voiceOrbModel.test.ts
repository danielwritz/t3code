import { describe, expect, it } from "vite-plus/test";

import {
  ORB_BAR_COUNT,
  THREAD_ORB_PALETTES,
  assignThreadOrbPalettes,
  barTargets,
  buildBarsPath,
  buildWavePath,
  callDeskOrbView,
  clampDragDelta,
  readBarHalfHeights,
  readWavePeak,
  rollingTail,
  staticOrbGeometry,
  threadOrbView,
  waveAmplitude,
} from "./voiceOrbModel";

const quietThread = {
  speaking: false,
  whisper: false,
  threadMuted: false,
  speakerMuted: false,
  micTarget: true,
  micMuted: false,
  micPhase: "listening",
  pttActive: false,
  micLevel: 0,
  phase: "listening",
  hasError: false,
} as const;

const quietDesk = {
  phase: "listening",
  micMuted: false,
  speakerMuted: false,
  micLevel: 0,
  talkedRecently: false,
  offline: false,
  hasError: false,
} as const;

describe("voice orb mouths", () => {
  it("draws 13 symmetric bars while the user talks, tallest in the middle", () => {
    const halves = readBarHalfHeights(buildBarsPath(barTargets("user-speaking", 0.7, 0)));
    expect(halves).toHaveLength(ORB_BAR_COUNT);
    expect(Math.max(...halves)).toBeGreaterThan(5);
    const middle = Math.floor(ORB_BAR_COUNT / 2);
    expect(halves[middle]).toBeGreaterThan(halves[0]! * 2);
    expect(halves[1]).toBeGreaterThan(halves[0]! * 0.5);
  });

  it("collapses the bars to a row of dots in a pause", () => {
    const halves = readBarHalfHeights(buildBarsPath(barTargets("user-pause", 0.7, 0)));
    expect(halves).toHaveLength(ORB_BAR_COUNT);
    for (const half of halves) expect(half).toBeLessThan(0.05);
  });

  it("speaks with a full sine, whispers with a gentle one, and rests on a flat line", () => {
    const speaking = waveAmplitude("speaking", 0.6, 0.4);
    const whisper = waveAmplitude("whisper", 0.6, 0.4);
    expect(speaking).toBeGreaterThan(8);
    expect(whisper).toBeGreaterThan(1.5);
    expect(whisper).toBeLessThan(speaking / 2);
    for (const state of ["idle", "working", "muted"] as const) {
      expect(waveAmplitude(state, 1, 0.4)).toBe(0);
    }
    expect(readWavePeak(buildWavePath(speaking, 0.9))).toBeGreaterThan(7);
    expect(readWavePeak(buildWavePath(0, 0.9))).toBe(0);
  });

  it("keeps the wave's ends flat on the centre line", () => {
    const path = buildWavePath(12, 1.3);
    const ys = [...path.matchAll(/[ML][\d.]+ ([\d.-]+)/g)].map((match) => Number(match[1]));
    expect(ys[0]).toBeCloseTo(24, 5);
    expect(ys.at(-1)).toBeCloseTo(24, 5);
  });

  it("gives every state a first-frame shape", () => {
    expect(readWavePeak(staticOrbGeometry("speaking").wave)).toBeGreaterThan(5);
    expect(readWavePeak(staticOrbGeometry("idle").wave)).toBe(0);
    expect(
      Math.max(...readBarHalfHeights(staticOrbGeometry("user-speaking").bars)),
    ).toBeGreaterThan(3);
  });
});

describe("voice orb palettes", () => {
  it("keeps a voice's colour and never repeats a colour on screen", () => {
    const seeds = ["a", "b", "c", "d", "e"].map((key) => ({ key, seed: "same-voice" }));
    const palettes = assignThreadOrbPalettes(seeds);
    expect(new Set(Object.values(palettes)).size).toBe(THREAD_ORB_PALETTES.length);
    expect(assignThreadOrbPalettes([{ key: "x", seed: "voice-1" }]).x).toBe(
      assignThreadOrbPalettes([{ key: "y", seed: "voice-1" }]).y,
    );
    expect(Object.values(palettes)).not.toContain("peach");
  });
});

describe("voice orb states", () => {
  it("maps Thread Voice phases onto mouths and corner marks", () => {
    expect(threadOrbView(quietThread)).toEqual({ state: "idle", badge: null });
    expect(
      threadOrbView({ ...quietThread, micPhase: "speech-detected", micLevel: 0.4 }).state,
    ).toBe("user-speaking");
    expect(
      threadOrbView({ ...quietThread, micPhase: "speech-detected", micLevel: 0.01 }).state,
    ).toBe("user-pause");
    expect(threadOrbView({ ...quietThread, phase: "thinking" }).state).toBe("working");
    expect(threadOrbView({ ...quietThread, speaking: true }).state).toBe("speaking");
    expect(threadOrbView({ ...quietThread, speaking: true, whisper: true }).state).toBe("whisper");
    expect(threadOrbView({ ...quietThread, micMuted: true })).toEqual({
      state: "muted",
      badge: "mic-off",
    });
    expect(threadOrbView({ ...quietThread, threadMuted: true }).badge).toBe("speaker-off");
    expect(threadOrbView({ ...quietThread, phase: "needs-input" }).badge).toBe("needs-input");
    expect(threadOrbView({ ...quietThread, hasError: true }).badge).toBe("error");
    // A watching thread never shows the user's own voice.
    expect(
      threadOrbView({ ...quietThread, micTarget: false, micPhase: "speech-detected", micLevel: 1 })
        .state,
    ).toBe("idle");
  });

  it("maps the Call Desk phone call onto the same mouths", () => {
    expect(callDeskOrbView(quietDesk)).toEqual({ state: "idle", badge: null });
    expect(callDeskOrbView({ ...quietDesk, micLevel: 0.3 }).state).toBe("user-speaking");
    expect(callDeskOrbView({ ...quietDesk, talkedRecently: true }).state).toBe("user-pause");
    expect(callDeskOrbView({ ...quietDesk, phase: "speaking" }).state).toBe("speaking");
    expect(callDeskOrbView({ ...quietDesk, phase: "thinking" }).state).toBe("working");
    expect(callDeskOrbView({ ...quietDesk, phase: "connecting" }).state).toBe("working");
    expect(callDeskOrbView({ ...quietDesk, micMuted: true })).toEqual({
      state: "muted",
      badge: "mic-off",
    });
    expect(callDeskOrbView({ ...quietDesk, phase: "idle", offline: true }).badge).toBe(
      "needs-input",
    );
    expect(callDeskOrbView({ ...quietDesk, phase: "error", hasError: true }).badge).toBe("error");
  });
});

describe("voice orb layout helpers", () => {
  it("clamps a drag so the cluster stays inside the viewport margin", () => {
    const rect = { left: 500, top: 600, right: 620, bottom: 680 };
    const viewport = { width: 1280, height: 800 };
    expect(clampDragDelta({ rect, dx: -2000, dy: -2000, viewport })).toEqual({
      dx: -492,
      dy: -592,
    });
    expect(clampDragDelta({ rect, dx: 2000, dy: 2000, viewport })).toEqual({ dx: 652, dy: 112 });
    expect(clampDragDelta({ rect, dx: 30, dy: -40, viewport })).toEqual({ dx: 30, dy: -40 });
  });

  it("rolls long captions to their latest words", () => {
    const text = `${"older words ".repeat(30)}and the newest bit`;
    const tail = rollingTail(text, 60);
    expect(tail.length).toBeLessThanOrEqual(60);
    expect(tail.endsWith("and the newest bit")).toBe(true);
    expect(rollingTail("  short   one ")).toBe("short one");
  });
});
