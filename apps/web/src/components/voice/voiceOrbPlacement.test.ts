import { describe, expect, it } from "vite-plus/test";

import { CAPTION_BOX_PX } from "./voiceCaptionStyle";
import {
  ORB_COMPACT_INSET_PX,
  ORB_STACK_GAP_PX,
  ORB_SUBTITLE_ROOM_PX,
  placeOrbs,
} from "./voiceOrbPlacement";

const viewportHeight = 900;
const rowHeight = 60;

describe("placeOrbs", () => {
  it("sits just above the composer stack, subtitle included, centred on the stack", () => {
    const placement = placeOrbs({
      anchor: { stackTop: 700, stackLeft: 300, stackRight: 1100, paneTop: 50 },
      viewportHeight,
      rowHeight,
    });
    expect(placement).toEqual({
      mode: "above",
      centerX: 700,
      bottom: viewportHeight - 700 + ORB_STACK_GAP_PX + ORB_SUBTITLE_ROOM_PX,
    });
    // The speaker caption hanging under the row ends above the stack, never over a request card.
    expect(placement.bottom - CAPTION_BOX_PX).toBeGreaterThanOrEqual(
      viewportHeight - 700 + ORB_STACK_GAP_PX,
    );
  });

  it("follows the stack up when a question box makes it taller", () => {
    const short = placeOrbs({
      anchor: { stackTop: 700, stackLeft: 0, stackRight: 800, paneTop: 50 },
      viewportHeight,
      rowHeight,
    });
    const tall = placeOrbs({
      anchor: { stackTop: 420, stackLeft: 0, stackRight: 800, paneTop: 50 },
      viewportHeight,
      rowHeight,
    });
    expect(tall.mode).toBe("above");
    expect(tall.bottom - short.bottom).toBe(280);
  });

  it("shrinks to a small row on the stack's left edge when there is no room above it", () => {
    expect(
      placeOrbs({
        anchor: { stackTop: 200, stackLeft: 40, stackRight: 840, paneTop: 50 },
        viewportHeight,
        rowHeight,
      }),
    ).toEqual({
      mode: "compact",
      left: 40 + ORB_COMPACT_INSET_PX,
      bottom: viewportHeight - 200 + ORB_STACK_GAP_PX,
    });
  });

  it("uses the small row when the chat pane is phone-narrow", () => {
    expect(
      placeOrbs({
        anchor: { stackTop: 700, stackLeft: 0, stackRight: 390, paneTop: 50 },
        viewportHeight,
        rowHeight,
      }).mode,
    ).toBe("compact");
  });
});
