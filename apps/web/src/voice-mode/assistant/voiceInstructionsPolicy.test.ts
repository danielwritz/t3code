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

  it("holds every quiet or unfinished synthetic turn", () => {
    for (const utterance of [
      "Open the garden thread actually I meant",
      "Please just listen while I work this out",
      "I'd like to start a call in",
      "Stay quiet for now",
      "Tell the garden team to",
      "I need a second to think",
      "Hold on while I look",
      "Don't respond yet",
      "Wait I'm still reading this",
      "Let me finish",
      "Hang on a moment",
      "Can you move the call to the",
      "Did the librarian reply about",
      "Take me to the next one unless",
      "Switch back to",
      "What I was going to ask is",
    ]) {
      expect(isHoldOrUnfinished(utterance), utterance).toBe(true);
    }
  });
});

describe("isSilentReply", () => {
  it("treats only the exact silent token as deliberate silence", () => {
    expect(isSilentReply(` ${VOICE_SILENT_REPLY}\n`)).toBe(true);
    expect(isSilentReply(`${VOICE_SILENT_REPLY} Okay.`)).toBe(false);
  });
});
