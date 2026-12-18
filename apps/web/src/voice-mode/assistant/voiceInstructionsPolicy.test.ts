import { describe, expect, it } from "vite-plus/test";

import { VOICE_SILENT_REPLY } from "./voiceInstructions";
import { isHoldOrUnfinished, isSilentReply } from "./voiceInstructionsPolicy";

describe("isHoldOrUnfinished", () => {
  it.each([
    ["Ask forecast to… actually, wait.", true],
    ["Let me finish.", true],
    ["Hold on.", true],
    ["Um, give me a second", true],
    ["Tell forecast to include weekend forecast and", true],
    ["Ask forecast to…", true],
    ["", true],
    ["Uh, let me read through this a second.", true],
    ["Did the library reply?", false],
    ["Wait for the build to finish, then tell me.", false],
    ["When does it rain?", false],
    ["Why?", false],
  ])("%j -> %s", (utterance, expected) => {
    expect(isHoldOrUnfinished(utterance)).toBe(expected);
  });
});

describe("isSilentReply", () => {
  it("treats only the exact silent token as deliberate silence", () => {
    expect(isSilentReply(` ${VOICE_SILENT_REPLY}\n`)).toBe(true);
    expect(isSilentReply(`${VOICE_SILENT_REPLY} Okay.`)).toBe(false);
  });
});
