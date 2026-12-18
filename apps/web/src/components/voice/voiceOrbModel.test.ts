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
  rollingTail,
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
    // A watching thread never shows the user's own voice: it does not hear them, so it looks muted.
    expect(
      threadOrbView({ ...quietThread, micTarget: false, micPhase: "speech-detected", micLevel: 1 }),
    ).toEqual({ state: "muted", badge: "mic-off" });
    // A watching thread still shows its own work and its own speech.
    expect(threadOrbView({ ...quietThread, micTarget: false, phase: "thinking" })).toEqual({
      state: "working",
      badge: "mic-off",
    });
    expect(threadOrbView({ ...quietThread, micTarget: false, speaking: true }).state).toBe(
      "speaking",
    );
  });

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
