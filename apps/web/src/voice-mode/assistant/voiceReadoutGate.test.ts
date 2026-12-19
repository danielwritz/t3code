import { describe, expect, it, vi } from "vite-plus/test";

import { CALL_HELPER_BRIEF_VERSION } from "./callHelper/callHelperBoard";
import { SECOND_LOOK_VERSION } from "./callHelper/callHelperSecondLook";
import { VOICE_FORMAT_CONTRACT_VERSION } from "../voiceMessageFormat";
import { ENDPOINTING_POLICY_VERSION } from "./voiceEndpointing";
import {
  decideReadout,
  READOUT_GATE_VERSION,
  readoutTier0,
  runOrigin,
  type ReadoutVerdict,
} from "./voiceReadoutGate";
import {
  READOUT_GOLD_CASES as cases,
  READOUT_GOLD_VERSION,
} from "./voiceReadoutGate.test-fixtures";

describe("readout gate gold cases (synthetic)", () => {
  it("never silences an answer, question or blocker, and silences routine chatter", () => {
    const wrong = cases.filter((c) => {
      const decision = readoutTier0(c.candidate)?.decision ?? "held";
      return c.expect !== "any" && decision !== c.expect;
    });
    expect(READOUT_GOLD_VERSION).toBe(READOUT_GATE_VERSION);
    expect(cases).toHaveLength(60);
    // Zero tolerance: an answer, question or blocker left silent is a missed call.
    expect(wrong.filter((c) => c.expect === "speak").map((c) => c.id)).toEqual([]);
    const shouldHold = cases.filter((c) => c.expect === "hold_silent");
    const interrupts = wrong.filter((c) => c.expect === "hold_silent");
    expect(interrupts.length / shouldHold.length).toBeLessThan(0.1);
  });

  it("pins every voice contract version, so a bump reruns this gate", () => {
    expect({
      READOUT_GATE_VERSION,
      CALL_HELPER_BRIEF_VERSION,
      SECOND_LOOK_VERSION,
      ENDPOINTING_POLICY_VERSION,
      VOICE_FORMAT_CONTRACT_VERSION,
    }).toEqual({
      READOUT_GATE_VERSION: "readout-gate@1.0.0",
      CALL_HELPER_BRIEF_VERSION: "call-helper-brief@1.0.0",
      SECOND_LOOK_VERSION: "second-look@1.0.0",
      ENDPOINTING_POLICY_VERSION: "endpointing@1.0.0",
      VOICE_FORMAT_CONTRACT_VERSION: "voice-format@2.0.0",
    });
  });
});

describe("runOrigin", () => {
  const thread = {
    runs: [
      { id: "r-user", userMessageId: "m-user" },
      { id: "r-agent", userMessageId: "m-agent" },
      { id: "r-linked", userMessageId: "m-linked" },
      { id: "r-task", userMessageId: "m-task" },
      { id: "r-server", userMessageId: "m-server" },
      { id: "r-gone", userMessageId: "m-gone" },
    ],
    messages: [
      { id: "m-user", createdBy: "user" },
      { id: "m-agent", createdBy: "agent", senderThreadId: "porch-lamp" },
      { id: "m-linked", createdBy: "agent", linkedSender: { threadId: "garden-fence" } },
      { id: "m-task", createdBy: "user", scheduledTaskId: "rain-chart-daily" },
      // A helper's result or a restart resume: the thread carrying on its own work.
      { id: "m-server", createdBy: "agent" },
    ],
  };
  it("reads who started each run from its message", () => {
    const looks = new Set(["r-user"]);
    expect(runOrigin(thread, "r-user", looks)).toBe("second_look");
    expect(runOrigin(thread, "r-user", new Set())).toBe("user_solicited");
    expect(runOrigin(thread, "r-agent", new Set())).toBe("agent_message");
    expect(runOrigin(thread, "r-linked", new Set())).toBe("agent_message");
    expect(runOrigin(thread, "r-task", new Set())).toBe("scheduled_task");
    expect(runOrigin(thread, "r-server", new Set())).toBe("thread_followup");
  });
  it("counts an unknown run or message as the user's own, so nothing goes silent", () => {
    expect(runOrigin(thread, undefined, new Set())).toBe("user_solicited");
    expect(runOrigin(thread, "r-missing", new Set())).toBe("user_solicited");
    expect(runOrigin(thread, "r-gone", new Set())).toBe("user_solicited");
  });
});

describe("decideReadout", () => {
  const routine = {
    kind: "reply",
    origin: "agent_message",
    text: "Library shelf tags are pushed.",
    final: true,
  } as const;
  const asks = { ...routine, text: "Library shelf tags are pushed. Merge them now?" } as const;

  it("holds an unsolicited reply while it streams, until it ends or asks something", () => {
    const apply = vi.fn();
    expect(decideReadout({ ...routine, final: false }, apply)).toBe(false);
    expect(decideReadout({ ...asks, final: false }, apply)).toBe(true);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ decision: "speak" }));
    expect(decideReadout(routine, apply)).toBe(true);
    expect(apply).toHaveBeenLastCalledWith(
      expect.objectContaining({ decision: "hold_silent", tier: "tier0", escalate: true }),
    );
  });

  it("lets a judge answer escalated replies, but never silence one that asks the user", async () => {
    const verdicts: ReadoutVerdict[] = [];
    const judge = vi.fn(async () => "hold_silent" as const);
    decideReadout({ ...routine, origin: "user_solicited" }, (v) => verdicts.push(v), judge);
    expect(judge).not.toHaveBeenCalled();
    decideReadout(
      routine,
      (v) => verdicts.push(v),
      async () => "brief_chime",
    );
    decideReadout(asks, (v) => verdicts.push(v), judge);
    await Promise.resolve();
    await Promise.resolve();
    expect(verdicts.map((v) => [v.tier, v.decision])).toEqual([
      ["tier0", "speak"],
      ["tier1", "brief_chime"],
      ["tier1", "speak"],
    ]);
  });

  it("keeps the Tier 0 decision when the judge is too slow or fails", async () => {
    vi.useFakeTimers();
    try {
      const verdicts: ReadoutVerdict[] = [];
      decideReadout(
        routine,
        (v) => verdicts.push(v),
        () => new Promise(() => {}),
        350,
      );
      decideReadout(
        asks,
        (v) => verdicts.push(v),
        () => Promise.reject(new Error("offline")),
      );
      await vi.advanceTimersByTimeAsync(350);
      expect(verdicts.map((v) => [v.tier, v.decision])).toEqual([
        ["tier0", "speak"],
        ["tier0", "hold_silent"],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
