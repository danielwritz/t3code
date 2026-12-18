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
    ["I want the export and", {}, "stitch"],
    ["Send it to the...", {}, "stitch"],
    ["Please just listen while I work this out", {}, "hold"],
    ["Check the export status.", { stable: false }, "stitch"],
    ["Check the export status.", { protectedTurn: true }, "stitch"],
    ["Check the export status.", { muted: true }, "discard"],
    ["Check the export status.", { cancelled: true }, "discard"],
  ] as const)("%s %o → %s", (text, patch, verdict) => {
    expect(decideEndpoint(input(text, patch))).toBe(verdict);
  });
});

describe("createVoiceEndpointCoordinator", () => {
  it("commits each utterance once, drops stale revisions, and discards muted turns", () => {
    const commits: VoiceFinalUtterance[] = [];
    const coordinator = createVoiceEndpointCoordinator({
      hints: false,
      prepare: () => {},
      commit: (utterance) => commits.push(utterance),
    });

    const rev0 = { callId: "a", generation: 1, revision: 0 };
    const rev1 = { callId: "a", generation: 1, revision: 1 };
    coordinator.partial(rev0, input("Check export."));
    coordinator.partial(rev1, input("Check backup."));
    expect(coordinator.final(rev1, input("Check backup."))).toBe("commit");
    expect(coordinator.final(rev1, input("Check backup."))).toBe("discard");
    expect(coordinator.final(rev0, input("Check export."))).toBe("discard");
    expect(
      coordinator.final(
        { callId: "a", generation: 2, revision: 0 },
        input("Muted.", { muted: true }),
      ),
    ).toBe("discard");
    expect(commits).toEqual([{ ...rev1, text: "Check backup." }]);
  });
});
