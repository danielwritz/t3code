import { describe, expect, it } from "vite-plus/test";

import {
  classifyScreenSightKeyframeRole,
  extractScreenSightRefs,
  findScreenSightRefInTexts,
  formatScreenSightDuration,
} from "./screenSightRef.logic";

describe("screenSightRef.logic", () => {
  it("parses Phase 4 threadNote blocks cleanly and preserves user text verbatim", () => {
    const note =
      '[Screen Sight ref ss_20261218_163512_a3f1 | Window: "Garden Lamps — Porch Timer" (Left screen, 1280x720) | Trigger: tier0_local | Clip: 2.4s clip, 4 keyframes (pre-roll 1.5s) | Cursor focus: (412, 628) over "Save Schedule" | Manifest: /local/screen-sight-log/manifest.json | Clip MP4: /local/screen-sight-log/burst.mp4]';
    const message = `Make the porch timer card calmer and move the save button.\n\n${note}`;

    const result = extractScreenSightRefs(message);
    expect(result.cleanText).toBe("Make the porch timer card calmer and move the save button.");
    expect(result.refs).toEqual([
      {
        refId: "ss_20261218_163512_a3f1",
        windowTitle: "Garden Lamps — Porch Timer",
        monitorLabel: "Left screen",
        durationLabel: "2.4s",
        keyframeCount: 4,
        hasClipHint: true,
        cursorLabel: "Save Schedule",
      },
    ]);
  });

  it("parses contract, fallback, and helperLine variants without leaking FPS or local paths", () => {
    const contractNote =
      '[Screen Sight ref ss_20261218_164000_b2c4 | Window: "Greenhouse Sensor" (Right screen, 1920x1080) | Trigger: jev_mid_speech | Burst: 3.1s @ 24 fps (pre-roll 1.5s, 4 keyframes) | Cursor focus: (120, 88) over UIA Button "Reset Timer"]';
    const fallbackNote =
      '[Screen Sight ref ss_20261218_164500_c9d0 | Window: "Library Desk Lamps"]';

    const parsedContract = extractScreenSightRefs(`Tighten spacing.\n\n${contractNote}`);
    expect(parsedContract.cleanText).toBe("Tighten spacing.");
    expect(parsedContract.refs[0]).toEqual({
      refId: "ss_20261218_164000_b2c4",
      windowTitle: "Greenhouse Sensor",
      monitorLabel: "Right screen",
      durationLabel: "3.1s",
      keyframeCount: 4,
      hasClipHint: false,
      cursorLabel: "Reset Timer",
    });

    const parsedFallback = extractScreenSightRefs(fallbackNote);
    expect(parsedFallback.cleanText).toBe("");
    expect(parsedFallback.refs[0]).toEqual({
      refId: "ss_20261218_164500_c9d0",
      windowTitle: "Library Desk Lamps",
      monitorLabel: null,
      durationLabel: null,
      keyframeCount: null,
      hasClipHint: false,
      cursorLabel: null,
    });
  });

  it("ignores plain prose, v1 Screen sight notes, unsafe ref IDs, and code spans/fences", () => {
    const v1Note =
      'Check the spacing.\n\n[Screen sight: the attached picture is the user\'s window "Garden Lamps" on the Left screen, 1280×720 px. No marks. Taken 1.2 s before this message.]';
    expect(extractScreenSightRefs(v1Note)).toEqual({ cleanText: v1Note, refs: [] });

    const unsafeRef = '[Screen Sight ref ../secret_file | Window: "Bad"]';
    expect(extractScreenSightRefs(unsafeRef)).toEqual({ cleanText: unsafeRef, refs: [] });

    const codeDiscussed =
      'Example inline `[Screen Sight ref ss_20261218_163512_a3f1 | Window: "Docs"]`\n\n```\n[Screen Sight ref ss_20261218_163512_b2c4 | Window: "Fence"]\n```';
    expect(extractScreenSightRefs(codeDiscussed)).toEqual({ cleanText: codeDiscussed, refs: [] });

    const plainProse = "Screen Sight felt smooth on the porch timer page today.";
    expect(extractScreenSightRefs(plainProse)).toEqual({ cleanText: plainProse, refs: [] });
  });

  it("finds the newest Screen Sight ref across texts and ignores ordinary non-ref tokens", () => {
    const rich =
      'Look at this.\n\n[Screen Sight ref ss_20261218_163512_a3f1 | Window: "Garden Lamps — Porch Timer" (Left screen, 1280x720) | Clip: 2.4s clip, 4 keyframes | Cursor focus: (10, 20) over "Save Schedule"]';
    expect(findScreenSightRefInTexts(["No ref here", rich])?.refId).toBe("ss_20261218_163512_a3f1");
    expect(
      findScreenSightRefInTexts(["Updated from Screen Sight ref ss_20261218_165500_e1f2."])?.refId,
    ).toBe("ss_20261218_165500_e1f2");
    expect(findScreenSightRefInTexts(["No ss_short or `ss_20261218_165500_e1f2` here"])).toBeNull();
    expect(formatScreenSightDuration(2400)).toBe("2.4s");
    expect(formatScreenSightDuration(0)).toBeNull();
    expect(classifyScreenSightKeyframeRole("preroll")).toBe("preroll");
    expect(classifyScreenSightKeyframeRole("peak")).toBe("peak");
    expect(classifyScreenSightKeyframeRole("other")).toBe("custom");
  });
});
