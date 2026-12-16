import { describe, expect, it } from "vite-plus/test";

import {
  ORB_BAR_COUNT,
  ORB_BOIL_FPS,
  ORB_BOIL_FRAMES,
  ORB_BOIL_STRENGTH,
  ORB_BOIL_TICK_MS,
  ORB_CANVAS,
  ORB_GAP_PX,
  ORB_PALETTES,
  ORB_PRESET,
  ORB_SHAPE_KINDS,
  ORB_SHAPES,
  ORB_SPRING,
  ORB_STROKE_WIDTH,
  ORB_WHISPER_STROKE_WIDTH,
  THREAD_ORB_PALETTES,
  assignThreadOrbAppearance,
  barTargets,
  buildBarsPath,
  buildShapePath,
  buildWavePath,
  clampDragDelta,
  msToNextBoilTick,
  orbBoilFrame,
  orbShapePaths,
  readBarHalfHeights,
  readWavePeak,
  resolveOrbShape,
  rollingTail,
  staticOrbGeometry,
  threadOrbView,
  voiceWaveValue,
  waveAmplitude,
  waveSpeed,
  type VoiceOrbPalette,
} from "./voiceOrbModel";

const ALL_PALETTES: ReadonlyArray<VoiceOrbPalette> = [
  "peach",
  "cyan",
  "violet",
  "amber",
  "mint",
  "rose",
];
const FRAMES = Array.from({ length: ORB_BOIL_FRAMES }, (_, frame) => frame);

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

function pathPoints(path: string): Array<readonly [number, number]> {
  return [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(
    (match) => [Number(match[1]), Number(match[2])] as const,
  );
}

function waveYs(path: string): number[] {
  return [...path.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map((match) => Number(match[1]));
}

/** Sign changes of the wave around the centre line: a rough count of its humps. */
function crossings(values: ReadonlyArray<number>): number {
  let count = 0;
  for (let index = 1; index < values.length; index++) {
    if (Math.sign(values[index]!) !== Math.sign(values[index - 1]!) && values[index] !== 0) count++;
  }
  return count;
}

function sampleWave(palette: VoiceOrbPalette, tone: number, phase = 0.6): number[] {
  return Array.from({ length: 400 }, (_, index) =>
    voiceWaveValue(palette, index / 399, phase, tone),
  );
}

describe("Daniel's handcrafted orb preset", () => {
  it("locks in the values dialled in the Voice Orbs lab", () => {
    expect(ORB_PRESET).toEqual({
      palette: "amber",
      shape: "hexagon",
      boilStrength: 0.5,
      boilFps: 5,
      orbGap: 28,
      size: 48,
      overhang: 12,
      barCount: 13,
      barMaxHalf: 18,
      waveMaxAmp: 22,
      waveSpeed: 9.6,
      strokeWidth: 3,
      spring: 360,
    });
    expect(ORB_BOIL_FPS).toBe(5);
    expect(ORB_BOIL_TICK_MS).toBe(200);
    expect(ORB_BOIL_STRENGTH).toBe(0.5);
    expect(ORB_BAR_COUNT).toBe(13);
    expect(ORB_STROKE_WIDTH).toBe(3);
    expect(ORB_WHISPER_STROKE_WIDTH).toBe(2.2);
    expect(ORB_SPRING).toBe(360);
    expect(ORB_GAP_PX).toBe(28);
  });

  it("sizes the canvas for a 48px shape, 12px overhang and a 22px wave with no clipping", () => {
    expect(ORB_CANVAS).toEqual({ width: 72, height: 56, cx: 36, cy: 28, radius: 24 });
    // Loudest wave on every voice and boil frame, plus half the 3px stroke, stays inside 56px.
    for (const palette of ORB_PALETTES) {
      for (const frame of FRAMES) {
        for (const phase of [0, 0.7, 1.9, 3.3, 4.6]) {
          const peak = readWavePeak(
            buildWavePath({
              amplitude: waveAmplitude("speaking", 1, 0.25 * Math.PI),
              phase,
              palette,
              frame,
              state: "speaking",
            }),
          );
          expect(peak + ORB_STROKE_WIDTH / 2).toBeLessThan(ORB_CANVAS.cy);
        }
      }
    }
    // Tallest bars stay inside too.
    const bars = barTargets("user-speaking", 1, 0.3);
    expect(Math.max(...bars) + ORB_STROKE_WIDTH / 2).toBeLessThan(ORB_CANVAS.cy);
  });

  it("speaks up to 22px but keeps whispers gentle at about 4–6px", () => {
    let loudest = 0;
    for (let t = 0; t < 4; t += 0.05) loudest = Math.max(loudest, waveAmplitude("speaking", 1, t));
    expect(loudest).toBeGreaterThan(21);
    expect(loudest).toBeLessThanOrEqual(22);
    for (const level of [0, 0.3, 0.6, 1]) {
      for (let t = 0; t < 4; t += 0.25) {
        const whisper = waveAmplitude("whisper", level, t);
        expect(whisper).toBeGreaterThan(1.9);
        expect(whisper).toBeLessThanOrEqual(5.6);
      }
    }
    expect(waveSpeed("speaking", 0.5)).toBeCloseTo(9.6 * (0.78 + 0.5 * 0.48), 6);
    expect(waveSpeed("whisper", 0.5) / waveSpeed("speaking", 0.5)).toBeCloseTo(0.42, 6);
    expect(9.6 * 0.42).toBeCloseTo(4.0, 1);
  });

  it("boils at half strength by default", () => {
    const listening = barTargets("user-speaking", 0.6, 0.4);
    const half = buildBarsPath(listening, { frame: 3, stretch: true });
    expect(half).toBe(buildBarsPath(listening, { frame: 3, stretch: true, boil: 0.5 }));
    expect(half).not.toBe(buildBarsPath(listening, { frame: 3, stretch: true, boil: 1 }));
    const line = buildWavePath({ amplitude: 0, phase: 0, frame: 2, state: "idle" });
    expect(line).toBe(
      buildWavePath({ amplitude: 0, phase: 0, frame: 2, state: "idle", boil: 0.5 }),
    );
  });
});

describe("voice orb shapes", () => {
  it("gives all six voices their own soft geometric shape", () => {
    expect(ORB_SHAPES).toEqual({
      peach: "circle",
      cyan: "squircle",
      violet: "diamond",
      amber: "hexagon",
      mint: "triangle",
      rose: "clover",
    });
    expect(new Set(Object.values(ORB_SHAPES)).size).toBe(6);
  });

  it("draws every shape as a valid closed path that fits the canvas around the centre", () => {
    const { cx, cy, radius, width, height } = ORB_CANVAS;
    const bodies = new Set<string>();
    for (const palette of ALL_PALETTES) {
      const { body, ring } = orbShapePaths(ORB_SHAPES[palette]);
      bodies.add(body);
      for (const path of [body, ring]) {
        expect(path).toMatch(/^M-?[\d.]+ -?[\d.]+/);
        expect(path.endsWith("Z")).toBe(true);
        expect(path).not.toMatch(/NaN|Infinity/);
      }
      // Arc commands mix flags into their numbers, so only point-by-point shapes are read back.
      const points = ORB_SHAPES[palette] === "circle" ? [] : pathPoints(body);
      for (const [x, y] of points) {
        expect(x).toBeGreaterThan(-1);
        expect(x).toBeLessThan(width + 1);
        expect(y).toBeGreaterThan(-2);
        expect(y).toBeLessThan(height + 2);
      }
      // The ring traces the same shape a little larger, never a circle around a triangle.
      expect(ring).not.toBe(body);
      expect(ring.slice(0, 1)).toBe(body.slice(0, 1));
    }
    expect(bodies.size).toBe(6);
    // Shapes differ: polygons use rounded corners, the circle uses arcs.
    expect(buildShapePath("circle", cx, cy, radius)).toContain("A");
    for (const shape of ["diamond", "hexagon", "triangle"] as const) {
      expect(buildShapePath(shape, cx, cy, radius)).toContain("Q");
    }
    expect(buildShapePath("diamond", cx, cy, radius).match(/Q/g)).toHaveLength(4);
    expect(buildShapePath("hexagon", cx, cy, radius).match(/Q/g)).toHaveLength(6);
    expect(buildShapePath("triangle", cx, cy, radius).match(/Q/g)).toHaveLength(3);
  });

  it("lets any colour wear any shape", () => {
    expect(resolveOrbShape("cyan")).toBe("squircle");
    expect(resolveOrbShape("cyan", "hexagon")).toBe("hexagon");
    expect(resolveOrbShape("peach", "clover")).toBe("clover");
    expect(orbShapePaths("hexagon").body).toBe(
      buildShapePath("hexagon", ORB_CANVAS.cx, ORB_CANVAS.cy, ORB_CANVAS.radius),
    );
    expect(new Set(ORB_SHAPE_KINDS.map((shape) => orbShapePaths(shape).body)).size).toBe(6);
  });
});

describe("voice orb mouths", () => {
  it("draws 13 symmetric bars while the user talks, tallest in the middle", () => {
    const halves = readBarHalfHeights(
      buildBarsPath(barTargets("user-speaking", 0.7, 0), { boil: 0 }),
    );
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

  it("speaks with a full wave, whispers with a gentle one, and rests on a flat line", () => {
    const speaking = waveAmplitude("speaking", 0.6, 0.4);
    const whisper = waveAmplitude("whisper", 0.6, 0.4);
    expect(speaking).toBeGreaterThan(8);
    expect(whisper).toBeGreaterThan(1.5);
    expect(whisper).toBeLessThan(speaking / 2);
    for (const state of ["idle", "working", "muted"] as const) {
      expect(waveAmplitude(state, 1, 0.4)).toBe(0);
    }
    expect(
      readWavePeak(buildWavePath({ amplitude: speaking, phase: 0.9, boil: 0 })),
    ).toBeGreaterThan(7);
    expect(readWavePeak(buildWavePath({ amplitude: 0, phase: 0.9, boil: 0 }))).toBe(0);
    // The hand-drawn resting line wobbles, but only by a pencil's width.
    for (const frame of FRAMES) {
      const peak = readWavePeak(buildWavePath({ amplitude: 0, phase: 0, frame, state: "idle" }));
      expect(peak).toBeGreaterThan(0.1);
      expect(peak).toBeLessThan(2.5);
    }
  });

  it("keeps the clean wave's ends flat on the centre line", () => {
    for (const palette of ALL_PALETTES) {
      const ys = waveYs(buildWavePath({ amplitude: 12, phase: 1.3, palette, boil: 0 }));
      expect(ys[0]).toBeCloseTo(ORB_CANVAS.cy, 5);
      expect(ys.at(-1)).toBeCloseTo(ORB_CANVAS.cy, 5);
    }
  });

  it("gives every state a first-frame shape", () => {
    expect(readWavePeak(staticOrbGeometry("speaking").wave)).toBeGreaterThan(5);
    expect(readWavePeak(staticOrbGeometry("idle").wave)).toBeLessThan(2.5);
    expect(
      Math.max(...readBarHalfHeights(staticOrbGeometry("user-speaking").bars)),
    ).toBeGreaterThan(3);
  });
});

describe("voice orb speaking waves", () => {
  it("gives each of the six voices a distinctly different wave", () => {
    const paths = ALL_PALETTES.map((palette) =>
      buildWavePath({ amplitude: 12, phase: 0.6, palette, boil: 0 }),
    );
    expect(new Set(paths).size).toBe(6);
    const samples = ALL_PALETTES.map((palette) => sampleWave(palette, 0.5));
    for (let a = 0; a < samples.length; a++) {
      for (let b = a + 1; b < samples.length; b++) {
        const gap =
          samples[a]!.reduce(
            (sum, value, index) => sum + Math.abs(value - samples[b]![index]!),
            0,
          ) / samples[a]!.length;
        expect(gap, `${ALL_PALETTES[a]} vs ${ALL_PALETTES[b]}`).toBeGreaterThan(0.2);
      }
    }
    // Rhythm differs too: the swell rolls slowly, the ripple is quick.
    expect(crossings(sampleWave("cyan", 0.5))).toBeLessThan(crossings(sampleWave("violet", 0.5)));
    expect(crossings(sampleWave("mint", 0.5))).toBeLessThan(crossings(sampleWave("rose", 0.5)));
  });

  it("stretches a deep voice wide and slow and tightens a bright one", () => {
    for (const palette of ALL_PALETTES) {
      const deep = crossings(sampleWave(palette, 0.1));
      const bright = crossings(sampleWave(palette, 0.9));
      expect(bright, palette).toBeGreaterThan(deep);
      expect(buildWavePath({ amplitude: 12, phase: 0.6, palette, tone: 0.1, boil: 0 })).not.toBe(
        buildWavePath({ amplitude: 12, phase: 0.6, palette, tone: 0.9, boil: 0 }),
      );
    }
    expect(waveSpeed("speaking", 0.9)).toBeGreaterThan(waveSpeed("speaking", 0.1));
    expect(waveSpeed("whisper", 0.5)).toBeLessThan(waveSpeed("speaking", 0.5));
  });

  it("makes bright voices flicker the listening bars faster", () => {
    const deep = barTargets("user-speaking", 0.6, 0.37, 0.1);
    const bright = barTargets("user-speaking", 0.6, 0.37, 0.9);
    expect(deep).not.toEqual(bright);
  });
});

describe("voice orb pencil boil", () => {
  const listening = barTargets("user-speaking", 0.6, 0.4);
  const dots = barTargets("user-pause", 0, 0);
  const mouths = {
    "idle line": (frame: number) =>
      buildWavePath({ amplitude: 0, phase: 0, frame, palette: "peach", state: "idle" }),
    "pause dots": (frame: number) => buildBarsPath(dots, { frame }),
    "listening bars": (frame: number) => buildBarsPath(listening, { frame, stretch: true }),
    "speaking wave": (frame: number) =>
      buildWavePath({ amplitude: 11, phase: 0.6, frame, palette: "violet", state: "speaking" }),
  };

  it.each(Object.entries(mouths))(
    "draws 8 distinct hand-drawn frames for the %s and loops after 8",
    (_name, draw) => {
      const frames = FRAMES.map(draw);
      expect(new Set(frames).size).toBe(ORB_BOIL_FRAMES);
      expect(draw(ORB_BOIL_FRAMES)).toBe(frames[0]);
      expect(draw(ORB_BOIL_FRAMES + 3)).toBe(frames[3]);
      expect(draw(-1)).toBe(frames[ORB_BOIL_FRAMES - 1]);
    },
  );

  it("keeps the boil subtle: dots stay dots and bars keep their height", () => {
    for (const frame of FRAMES) {
      for (const half of readBarHalfHeights(buildBarsPath(dots, { frame }))) {
        expect(half).toBeLessThan(0.05);
      }
      const clean = readBarHalfHeights(buildBarsPath(listening, { boil: 0 }));
      const boiled = readBarHalfHeights(buildBarsPath(listening, { frame, stretch: true }));
      boiled.forEach((half, index) => expect(Math.abs(half - clean[index]!)).toBeLessThan(0.6));
    }
  });

  it("steps the boil 5 times a second and offsets each palette", () => {
    expect(ORB_BOIL_TICK_MS).toBe(200);
    expect(orbBoilFrame(0, "peach")).toBe(0);
    expect(orbBoilFrame(199, "peach")).toBe(0);
    expect(orbBoilFrame(200, "peach")).toBe(1);
    expect(orbBoilFrame(200 * ORB_BOIL_FRAMES, "peach")).toBe(0);
    const atOnce = ALL_PALETTES.map((palette) => orbBoilFrame(1_000, palette));
    expect(new Set(atOnce).size).toBe(6);
    expect(msToNextBoilTick(1_030)).toBeCloseTo(170, 6);
  });
});

describe("voice orb palettes", () => {
  it("dresses auto orbs in the Design Lab preset order, then steps to distinct looks", () => {
    expect(THREAD_ORB_PALETTES).toEqual(["amber", "cyan", "violet", "mint", "rose", "peach"]);
    expect(assignThreadOrbAppearance([{ key: "only", seed: "any-voice" }]).only).toEqual({
      palette: "amber",
      shape: "hexagon",
    });
    // Whatever the seed, the first orb is the amber hexagon.
    for (const seed of ["voice-1", "voice-2", "zzz", ""]) {
      expect(assignThreadOrbAppearance([{ key: "k", seed }]).k).toEqual({
        palette: ORB_PRESET.palette,
        shape: ORB_PRESET.shape,
      });
    }

    const seeds = ["a", "b", "c", "d", "e", "f"].map((key) => ({ key, seed: `voice-${key}` }));
    const looks = assignThreadOrbAppearance(seeds);
    // Orbs 1, 2, 3 wear the Design Lab preset in order, whatever their seeds.
    expect(looks.a).toEqual({ palette: "amber", shape: "hexagon" });
    expect(looks.b).toEqual({ palette: "cyan", shape: "squircle" });
    expect(looks.c).toEqual({ palette: "violet", shape: "diamond" });
    const all = Object.values(looks);
    expect(new Set(all.map((look) => look.palette)).size).toBe(6);
    expect(new Set(all.map((look) => look.shape)).size).toBe(6);
    // Later auto orbs keep their palette's natural shape when it is free.
    for (const look of all.slice(1)) {
      if (look.shape !== ORB_SHAPES[look.palette]) {
        expect(
          all.some((other) => other !== look && other.shape === ORB_SHAPES[look.palette]),
        ).toBe(true);
      }
    }
  });

  it("keeps a later voice's colour stable by its seed and never repeats a colour on screen", () => {
    const first = { key: "lead", seed: "lead-voice" };
    const one = assignThreadOrbAppearance([first, { key: "x", seed: "voice-1" }]);
    const two = assignThreadOrbAppearance([first, { key: "y", seed: "voice-1" }]);
    expect(one.x).toEqual(two.y);
    expect(one.x?.palette).not.toBe("amber");
    // Past the preset's three looks, an orb's colour follows its seed.
    const three = [first, { key: "b", seed: "b" }, { key: "c", seed: "c" }];
    const four = assignThreadOrbAppearance([...three, { key: "x", seed: "voice-1" }]);
    const five = assignThreadOrbAppearance([...three, { key: "y", seed: "voice-1" }]);
    expect(four.x).toEqual(five.y);
    expect(["amber", "cyan", "violet"]).not.toContain(four.x?.palette);

    const same = ["a", "b", "c", "d", "e", "f"].map((key) => ({ key, seed: "same-voice" }));
    expect(new Set(Object.values(assignThreadOrbAppearance(same)).map((l) => l.palette)).size).toBe(
      THREAD_ORB_PALETTES.length,
    );
  });

  it("gives a call its place in line's look, the next call the next one, never one on screen", () => {
    const call = (key: string, order: number) => ({ key, seed: key, order });
    expect(assignThreadOrbAppearance([call("a", 0)]).a).toEqual({
      palette: "amber",
      shape: "hexagon",
    });
    expect(assignThreadOrbAppearance([call("a", 1)]).a).toEqual({
      palette: "cyan",
      shape: "squircle",
    });
    expect(assignThreadOrbAppearance([call("a", 9)]).a).toEqual({
      palette: "mint",
      shape: ORB_SHAPES.mint,
    });
    // A later call that would land on a colour already showing steps past it.
    const looks = assignThreadOrbAppearance([call("a", 7), call("b", 1)]);
    expect(looks.a?.palette).toBe("cyan");
    expect(looks.b?.palette).not.toBe("cyan");
    expect(looks.b?.shape).not.toBe(looks.a?.shape);
    // The user's own pick still wins.
    expect(
      assignThreadOrbAppearance([call("a", 1)], { overrides: { a: { palette: "rose" } } }).a
        ?.palette,
    ).toBe("rose");
  });

  it("applies thread defaults and per-thread picks over auto", () => {
    const seeds = [
      { key: "a", seed: "voice-a" },
      { key: "b", seed: "voice-b" },
    ];
    const fixed = assignThreadOrbAppearance(seeds, { palette: "violet", shape: "clover" });
    expect(fixed.a).toEqual({ palette: "violet", shape: "clover" });
    expect(fixed.b).toEqual({ palette: "violet", shape: "clover" });

    const mixed = assignThreadOrbAppearance(seeds, {
      shape: "triangle",
      overrides: { b: { palette: "cyan", shape: "hexagon" } },
    });
    expect(mixed.b).toEqual({ palette: "cyan", shape: "hexagon" });
    expect(mixed.a?.shape).toBe("triangle");
    // The first auto orb still wears amber, stepping past the colour thread b fixed for itself.
    expect(mixed.a?.palette).toBe("amber");

    // A thread that fixed amber for itself pushes the first auto orb onto the next colour.
    const taken = assignThreadOrbAppearance(seeds, { overrides: { b: { palette: "amber" } } });
    expect(taken.b?.palette).toBe("amber");
    expect(taken.a?.palette).toBe("cyan");
    expect(taken.a?.shape).toBe("hexagon");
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
