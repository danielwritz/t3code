import { describe, expect, it } from "vite-plus/test";

import {
  captionKeptLength,
  captionPlacement,
  tickerRightTarget,
  tickerStep,
} from "./voiceCaptionStyle";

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
