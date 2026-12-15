import { describe, expect, it } from "vite-plus/test";

import {
  ORB_PRESET_ORDER,
  captionKeptLength,
  captionMaskImage,
  captionPlacement,
  parseBoil,
  parseOrbPreset,
  tickerRightTarget,
  tickerStep,
} from "./voiceCaptionStyle";
import { ORB_PRESET } from "./voiceOrbModel";

describe("Design Lab caption export", () => {
  it("builds the exact sigmoid mask from the fade stops", () => {
    expect(captionMaskImage()).toBe(
      "linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.18) 7%, rgba(0,0,0,0.55) 14%, rgba(0,0,0,0.88) 21%, #000 28%, #000 72%, rgba(0,0,0,0.88) 79%, rgba(0,0,0,0.55) 86%, rgba(0,0,0,0.18) 93%, transparent 100%)",
    );
  });

  it("reads the boil and the orb preset", () => {
    expect(parseBoil("5 fps, 0.5×")).toEqual({ fps: 5, strength: 0.5 });
    expect(parseBoil("12 fps, 1x")).toEqual({ fps: 12, strength: 1 });
    expect(() => parseBoil("fast")).toThrow();
    expect(ORB_PRESET_ORDER).toEqual([
      { palette: "amber", shape: "hexagon" },
      { palette: "cyan", shape: "squircle" },
      { palette: "violet", shape: "diamond" },
    ]);
    expect(() => parseOrbPreset("Teal Star")).toThrow();
  });

  it("drives the orb preset", () => {
    expect([
      ORB_PRESET.size,
      ORB_PRESET.orbGap,
      ORB_PRESET.boilFps,
      ORB_PRESET.boilStrength,
      ORB_PRESET.strokeWidth,
    ]).toEqual([48, 28, 5, 0.5, 3]);
  });
});

describe("caption ticker", () => {
  it("centres short text and parks long text's newest word inside the right fade", () => {
    // 210 px wide, fade zone 28% = 58.8 px.
    expect(tickerRightTarget({ widthPx: 210, textPx: 100 })).toBe(155);
    expect(tickerRightTarget({ widthPx: 210, textPx: 400 })).toBeCloseTo(210 - 58.8 * 0.4, 6);
    // The long target does not depend on the text, so trimming old words never moves it.
    expect(tickerRightTarget({ widthPx: 210, textPx: 600 })).toBe(
      tickerRightTarget({ widthPx: 210, textPx: 400 }),
    );
  });

  it("finds the words already shown when a caption grows or rolls", () => {
    expect(captionKeptLength("Hello there", "Hello there, friend")).toBe(11);
    expect(captionKeptLength("quotes and the Monday", "and the Monday carrier")).toBe(14);
    expect(captionKeptLength("Hello there", "Something else entirely")).toBe(-1);
    expect(captionKeptLength("", "Hello")).toBe(-1);
  });

  it("glides at least 40 px/s and faster for a bigger gap, never overshooting", () => {
    expect(tickerStep(0, 1, 1000)).toBe(1);
    expect(tickerStep(0, 10, 100)).toBeCloseTo(4, 6);
    expect(tickerStep(0, 100, 100)).toBeCloseTo(22, 6);
    expect(tickerStep(100, 0, 100)).toBeCloseTo(78, 6);
  });

  it("centres the caption under the orb and keeps it 8 px inside the window", () => {
    expect(captionPlacement({ orbCenterX: 640, clusterLeft: 500, viewportWidth: 1280 })).toEqual({
      left: 35,
      width: 210,
    });
    expect(captionPlacement({ orbCenterX: 20, clusterLeft: 0, viewportWidth: 390 }).left).toBe(8);
    expect(captionPlacement({ orbCenterX: 385, clusterLeft: 0, viewportWidth: 390 }).left).toBe(
      390 - 8 - 210,
    );
    expect(captionPlacement({ orbCenterX: 100, clusterLeft: 0, viewportWidth: 200 }).width).toBe(
      184,
    );
  });
});
