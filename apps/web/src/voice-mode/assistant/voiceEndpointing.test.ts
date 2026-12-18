import { describe, expect, it } from "vite-plus/test";

import {
  createVoiceEndpointCoordinator,
  decideEndpoint,
  type VoiceEndpointInput,
  type VoiceFinalUtterance,
} from "./voiceEndpointing";

const input = (text: string, patch: Partial<VoiceEndpointInput> = {}): VoiceEndpointInput => ({
  text,
  stable: true,
  muted: false,
  cancelled: false,
  protectedTurn: false,
  ...patch,
});

describe("decideEndpoint", () => {
  it.each([
    ["Check the export status.", {}, "commit"],
    ["Why?", {}, "commit"],
    ["Wait, you just cut me off.", {}, "commit"],
    ["I want the export and", {}, "stitch"],
    ["Open the garden thread actually I meant", {}, "stitch"],
    ["I'd like to start a call in", {}, "stitch"],
    ["Tell the delivery team to", {}, "stitch"],
    ["Can you move the call to the", {}, "stitch"],
    ["Did the librarian reply about", {}, "stitch"],
    ["Take me to the next one unless", {}, "stitch"],
    ["Switch back to", {}, "stitch"],
    ["What I was going to ask is", {}, "stitch"],
    ["Please just listen while I work this out", {}, "hold"],
    ["Stay quiet for now", {}, "hold"],
    ["I need a second to think", {}, "hold"],
    ["Hold on while I look", {}, "hold"],
    ["Don't respond yet", {}, "hold"],
    ["Wait I'm still reading this", {}, "hold"],
    ["Let me finish", {}, "hold"],
    ["Hang on a moment", {}, "hold"],
    ["Back to Everything", {}, "commit"],
    ["Start a second call here", {}, "commit"],
    ["Can we transfer calls yet", {}, "commit"],
    ["Send it to the...", {}, "stitch"],
    ["No, the other one.", {}, "stitch"],
    ["Uh, let me read through this a second.", {}, "hold"],
    ["Check the export status.", { stable: false }, "stitch"],
    ["Check the export status.", { protectedTurn: true }, "stitch"],
    ["Check the export status.", { muted: true }, "discard"],
    ["Check the export status.", { cancelled: true }, "discard"],
  ] as const)("%s %o → %s", (text, patch, verdict) => {
    expect(decideEndpoint(input(text, patch))).toBe(verdict);
  });
});

describe("createVoiceEndpointCoordinator", () => {
  it("commits each final utterance once, deduplicates repeats, and drops invalidated turns", () => {
    const commits: VoiceFinalUtterance[] = [];
    const coordinator = createVoiceEndpointCoordinator({
      hints: false,
      prepare: () => {},
      commit: (utterance) => commits.push(utterance),
    });

    const first = { callId: "a", generation: 1, revision: 0 };
    expect(coordinator.final(first, input("Check the export status."))).toBe("commit");
    expect(coordinator.final(first, input("Check the export status."))).toBe("discard");

    expect(
      coordinator.final({ callId: "a", generation: 2, revision: 0 }, input("Hold on while I look")),
    ).toBe("hold");
    expect(
      coordinator.final(
        { callId: "a", generation: 3, revision: 0 },
        input("Check the export status.", { muted: true }),
      ),
    ).toBe("discard");

    coordinator.invalidate("a", "mute");
    expect(commits.map((entry) => entry.text)).toEqual(["Check the export status."]);
  });
});
