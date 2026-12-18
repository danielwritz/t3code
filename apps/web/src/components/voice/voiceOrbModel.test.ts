import { describe, expect, it } from "vite-plus/test";

import {
  ORB_BOIL_FRAMES,
  ORB_CANVAS,
  ORB_PALETTES,
  ORB_PRESET,
  assignThreadOrbAppearance,
  buildWavePath,
  clampDragDelta,
  readWavePeak,
  threadOrbView,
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

describe("voiceOrbModel", () => {
  it("keeps the loudest wave inside the 72x56 canvas across every palette and boil frame", () => {
    expect(ORB_CANVAS).toEqual({ width: 72, height: 56, cx: 36, cy: 28, radius: 24 });
    expect(ORB_PRESET.palette).toBe("amber");
    expect(ORB_PRESET.shape).toBe("hexagon");
    for (const palette of ORB_PALETTES) {
      for (let frame = 0; frame < ORB_BOIL_FRAMES; frame++) {
        const path = buildWavePath({
          amplitude: ORB_PRESET.waveMaxAmp,
          phase: 0.7,
          palette,
          frame,
          state: "speaking",
        });
        expect(readWavePeak(path)).toBeLessThan(ORB_CANVAS.cy - 1.5);
      }
    }
  });

  it("assigns distinct default orb appearances across concurrent threads", () => {
    const appearances = assignThreadOrbAppearance(
      [0, 1, 2, 3].map((order) => ({ key: `t-${order}`, seed: `thread-${order}`, order })),
    );
    expect(new Set(Object.values(appearances).map((a) => `${a.palette}:${a.shape}`)).size).toBe(4);
  });

  it("maps core call states cleanly to orb views", () => {
    expect(threadOrbView({ ...quietThread }).state).toBe("idle");
    expect(threadOrbView({ ...quietThread, speaking: true }).state).toBe("speaking");
    expect(threadOrbView({ ...quietThread, speaking: true, whisper: true }).state).toBe("whisper");
    expect(threadOrbView({ ...quietThread, micMuted: true }).state).toBe("muted");
    expect(
      threadOrbView({ ...quietThread, micPhase: "speech-detected", micLevel: 0.6 }).state,
    ).toBe("user-speaking");
  });

  it("clamps orb drag deltas inside the viewport", () => {
    const clamped = clampDragDelta({
      dx: -2000,
      dy: 2000,
      rect: { left: 100, top: 100, right: 172, bottom: 156 },
      viewport: { width: 1280, height: 800 },
    });
    expect(clamped.dx).toBeGreaterThan(-100);
    expect(clamped.dy).toBeLessThan(700);
  });
});
