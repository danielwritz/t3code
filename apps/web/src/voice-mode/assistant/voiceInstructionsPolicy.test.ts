import { describe, expect, it } from "vite-plus/test";

import { BRIEF_VOICE_TEXT_HINT, DIRECT_AUDIO_BRIEF_PROMPT } from "../voiceMessageFormat";
import { VOICE_SILENT_REPLY } from "./voiceInstructions";
import type { VoiceJobView } from "./voiceInstructionsContext";
import {
  applyVoiceCallControl,
  auditSpokenReply,
  classifyCallControl,
  classifyStopUtterance,
  classifyUtteranceMood,
  decideProgressLine,
  goalObjectiveForLaunch,
  isHoldOrUnfinished,
  isHumanApproval,
  isSilentReply,
  nextVoiceSubject,
  resolveVoiceTarget,
  shouldAcknowledge,
} from "./voiceInstructionsPolicy";

function job(
  requestId: string,
  label: string,
  state: VoiceJobView["state"] = "running",
): VoiceJobView {
  return {
    requestId,
    label,
    sourceTitle: label,
    ownerCallId: "everything",
    state,
    receipt: { kind: "task", runId: `run-${requestId}` },
    updatedAt: "2026-12-15T21:00:00.000Z",
  };
}

const forecast = job("req-forecast", "Forecast");
const docs = job("req-docs", "Docs");

describe("isHoldOrUnfinished", () => {
  it.each([
    ["Ask forecast to… actually, wait.", true],
    ["Let me finish.", true],
    ["Hold on.", true],
    ["Um, give me a second", true],
    ["Tell forecast to include weekend forecast and", true],
    ["Ask forecast to…", true],
    ["", true],
    ["Did the library reply?", false],
    ["Wait for the build to finish, then tell me.", false],
    ["When does it rain?", false],
  ])("%j -> %s", (utterance, expected) => {
    expect(isHoldOrUnfinished(utterance)).toBe(expected);
  });
});

describe("classifyStopUtterance", () => {
  const twoRunning = { speaking: false, jobs: [forecast, docs], subjectRequestId: null };

  it("stops speech without touching jobs", () => {
    expect(classifyStopUtterance("Stop talking.", { ...twoRunning, speaking: true })).toEqual({
      kind: "stop-speech",
    });
    expect(classifyStopUtterance("Let me finish.", { ...twoRunning, speaking: true })).toEqual({
      kind: "stop-speech",
    });
    expect(classifyStopUtterance("Stop.", { ...twoRunning, speaking: true })).toEqual({
      kind: "stop-speech",
    });
    expect(classifyStopUtterance("Stop talking about forecast.", twoRunning)).toEqual({
      kind: "stop-speech",
    });
    expect(classifyStopUtterance("Don't cancel forecast.", twoRunning)).toEqual({ kind: "none" });
  });

  it("asks which job when a cancel could mean more than one", () => {
    expect(classifyStopUtterance("Actually, never mind. Stop that one.", twoRunning)).toEqual({
      kind: "clarify-cancel",
      candidates: ["req-forecast", "req-docs"],
    });
    expect(classifyStopUtterance("Stop.", twoRunning)).toEqual({
      kind: "clarify-cancel",
      candidates: ["req-forecast", "req-docs"],
    });
  });

  it("cancels only a named job or the current subject", () => {
    expect(classifyStopUtterance("Cancel the docs job.", twoRunning)).toEqual({
      kind: "cancel-job",
      requestId: "req-docs",
    });
    expect(
      classifyStopUtterance("Stop that job.", { ...twoRunning, subjectRequestId: "req-forecast" }),
    ).toEqual({ kind: "cancel-job", requestId: "req-forecast" });
    expect(
      classifyStopUtterance("Stop that job.", {
        ...twoRunning,
        jobs: [forecast, job("req-done", "Docs", "complete")],
      }),
    ).toEqual({ kind: "cancel-job", requestId: "req-forecast" });
  });

  it.each([
    ["Did it stop?", "none", "none"],
    ["When will it end?", "none", "none"],
    ["Should I stop it?", "none", "none"],
    ["should i stop the docs job", "none", "none"],
    ["OK stop, I get it.", "stop-speech", "none"],
    ["Stop, I got it.", "stop-speech", "none"],
    ["OK stop. Tell me about the docs.", "stop-speech", "none"],
    ["The docs build will stop soon.", "none", "none"],
    ["Stop the docs job if it failed.", "none", "none"],
    ["Stop reading the docs.", "stop-speech", "none"],
    ["Stop telling me about the docs.", "stop-speech", "none"],
    ["Stop repeating the docs.", "stop-speech", "none"],
    ["Stop, read me the docs instead.", "stop-speech", "none"],
    ["Stop explaining the docs job.", "stop-speech", "none"],
    ["Stop summarizing docs.", "stop-speech", "none"],
    ["OK we can stop talking about the docs now.", "none", "none"],
    ["OK stop, the docs are fine.", "stop-speech", "none"],
    ["stop youre wrong about the docs", "stop-speech", "none"],
    ["Stop, the job is fine.", "stop-speech", "none"],
    ["Could you stop talking", "stop-speech", "stop-speech"],
    ["Okay you can stop now, I got it.", "stop-speech", "none"],
    ["Remind me to stop the docs job", "none", "none"],
    ["I'll stop the docs job later", "none", "none"],
    ["I'm going to stop the docs job", "none", "none"],
    ["I told him to stop the docs job", "none", "none"],
    ["Stop the docs job? No.", "none", "none"],
    ["Stop the docs job. Never mind.", "none", "none"],
    ["Stop the docs job. Just kidding.", "none", "none"],
    ["Stop the docs job. Wait, let me check.", "none", "none"],
    ["Stop the docs job? Let me think.", "none", "none"],
    ["Stop the docs job. No, the forecast.", "stop-speech", "none"],
    ["Stop the docs job. Nope, forecast.", "stop-speech", "none"],
    ["Stop the docs job. Oh no, the forecast.", "stop-speech", "none"],
    ["Stop the docs job. Oops, forecast.", "stop-speech", "none"],
    ["Stop the docs job. Wrong one, forecast.", "stop-speech", "none"],
    ["Stop the docs job. The other one.", "stop-speech", "none"],
    ["Stop the docs job. Hmm.", "stop-speech", "none"],
    ["Stop the docs job. Maybe later.", "stop-speech", "none"],
    ["Stop the docs job? Hmm, maybe.", "none", "none"],
    ["Stop, I meant the docs.", "stop-speech", "none"],
    ["Stop, I mean the docs.", "stop-speech", "none"],
    ["No stop, I meant the docs.", "stop-speech", "none"],
    ["Wait stop, I meant the docs.", "stop-speech", "none"],
    ["Stop, sorry, the docs.", "stop-speech", "none"],
    ["Stop, no wait, the docs.", "stop-speech", "none"],
    ["Stop. Sorry, the docs.", "stop-speech", "none"],
    ["Stop telling me about the maps, I meant the docs.", "stop-speech", "none"],
    ["Cancel the docs job when it finishes", "none", "none"],
  ] as const)("never cancels a job on %j", (utterance, speaking, quiet) => {
    const oneRunning = { jobs: [docs], subjectRequestId: "req-docs" };
    expect(classifyStopUtterance(utterance, { ...oneRunning, speaking: true }).kind).toBe(speaking);
    expect(classifyStopUtterance(utterance, { ...oneRunning, speaking: false }).kind).toBe(quiet);
  });

  it.each([
    ["Can you stop the docs job?", "req-docs"],
    ["End the docs job.", "req-docs"],
    ["OK, stop that job.", "req-forecast"],
    ["Stop docs. Sorry, forecast.", "req-forecast"],
    ["Stop docs, I mean forecast", "req-forecast"],
    ["Stop the docs job, no, I meant the forecast.", "req-forecast"],
    ["Stop that job. Sorry, I meant docs.", "req-docs"],
    ["Stop docs. No wait, forecast.", "req-forecast"],
    ["Stop docs, sorry, forecast, no wait, docs.", "req-docs"],
    ["Stop the docs job. | Yes, please. | Thank you.", "req-docs"],
    ["Stop the docs job. Then tell me about the forecast.", "req-docs"],
    ["okay stop the forecast job no wait the docs job", "req-docs"],
    ["Cancel docs please", "req-docs"],
    ["Yes, cancel the docs job.", "req-docs"],
    ["Stop working on the docs.", "req-docs"],
    ["Stop the docs job, and tell me about the forecast.", "req-docs"],
    ["Kill the docs job because it is stuck.", "req-docs"],
  ])("still cancels on %j, even mid-reply", (utterance, requestId) => {
    expect(
      classifyStopUtterance(utterance, {
        ...twoRunning,
        speaking: true,
        subjectRequestId: "req-forecast",
      }),
    ).toEqual({ kind: "cancel-job", requestId });
  });

  it.each(["Stop docs. Actually, forecast.", "Stop docs and cancel the forecast."])(
    "asks when %j leaves two jobs",
    (utterance) => {
      expect(classifyStopUtterance(utterance, twoRunning).kind).toBe("clarify-cancel");
    },
  );

  it.each([
    "Stop the forecast job and show me the maps. Sorry, the docs.",
    "Stop the forecast job. And show me the maps. Sorry, the docs.",
    "Cancel the forecast job and tell me about the maps. Sorry, I mean the docs.",
    "Stop the forecast job and read me the maps, no wait, the docs.",
    "Cancel forecast and open the maps. Sorry, I meant docs.",
    "Stop the forecast job and give me the maps. I meant the docs.",
    "Stop the forecast job because of the maps. Sorry, the docs.",
    "Stop. The forecast. Sorry, the docs.",
    "Stop docs, sorry, the forecast, and show me the maps. I meant the docs.",
  ])("leaves the jobs alone when %j corrects something else", (utterance) => {
    expect(classifyStopUtterance(utterance, twoRunning)).toEqual({ kind: "none" });
  });

  it("prefers the full name, even one with a joining word in it", () => {
    const jobs = [job("req-one", "Maps and forecast one"), job("req-two", "Maps and forecast two")];
    expect(classifyStopUtterance("Stop maps and forecast two.", { ...twoRunning, jobs })).toEqual({
      kind: "cancel-job",
      requestId: "req-two",
    });
    expect(classifyStopUtterance("Stop the maps job.", { ...twoRunning, jobs }).kind).toBe(
      "clarify-cancel",
    );
  });

  it("discards only an uncommitted draft on never mind", () => {
    expect(
      classifyStopUtterance("Actually, never mind.", { ...twoRunning, hasUncommittedDraft: true }),
    ).toEqual({ kind: "discard-draft" });
    expect(classifyStopUtterance("Actually, never mind.", twoRunning)).toEqual({ kind: "none" });
  });
});

describe("classifyCallControl", () => {
  it.each([
    ["Start a goal thread to fix forecast.", "make-goal"],
    ["Make that a goal thread.", "make-goal"],
    ["Show me the goal thread.", "navigate"],
    ["Ask a new worker to check the weather.", null],
    ["Did the library reply?", null],
    ["Show me the catalog.", "navigate"],
    ["Take me to the next approval.", "next-approval"],
    ["Next approval.", "next-approval"],
    ["Start a call in this thread.", "start-call-here"],
    ["Move this call to this thread.", "transfer-call"],
    ["Switch to the catalog call.", "focus-call"],
    ["Back to Everything.", "resume-everything"],
    ["Tell forecast to include weekend forecast.", null],
    ["Start a second call in this thread.", "start-call-here"],
    ["Start a second call here", "start-call-here"],
    ["I want another call in the current thread", "start-call-here"],
    ["Ring this thread and leave the main call open", "start-call-here"],
    ["Move this call here, actually keep both open", "start-call-here"],
    ["Move this call to the garden thread actually leave both calls open", "start-call-here"],
    ["Move the one call to this chat", "transfer-call"],
    ["Transfer my call over here", "transfer-call"],
    ["Replace the current call with a call to the library", "transfer-call"],
    ["Switch the microphone to the other open call", "focus-call"],
    ["Put me back on my first call", "focus-call"],
    ["Resume the garden call", "focus-call"],
    ["Open the first approval card", "next-approval"],
    ["Show me the next pending request", "next-approval"],
    ["Bring the garden chat onto my screen", "navigate"],
    ["Tell me how to move this call here", null],
    ["I'll move this call here later", null],
    ["I think we should make that a goal", null],
    ["Make that a goal? No.", null],
    ["I was going to move this call here", null],
    ["Remind me to move this call here tomorrow", null],
    ["We could move this call here", null],
  ] as const)("%j -> %s", (utterance, expected) => {
    expect(classifyCallControl(utterance)).toBe(expected);
  });
});

describe("resolveVoiceTarget", () => {
  const base = { screenThreadId: "catalog", subjectRequestId: null, jobs: [forecast, docs] };

  it("follows the screen for this thread and the subject for pronouns", () => {
    expect(resolveVoiceTarget("this thread", base)).toEqual({
      kind: "screen-thread",
      threadId: "catalog",
    });
    expect(
      resolveVoiceTarget("Tell him to test that too.", {
        ...base,
        subjectRequestId: "req-forecast",
      }),
    ).toEqual({ kind: "job", requestId: "req-forecast" });
    expect(resolveVoiceTarget("that job", base)).toEqual({
      kind: "clarify",
      candidates: ["req-forecast", "req-docs"],
    });
  });

  it("takes the corrected name and asks when names sound alike", () => {
    const pair = [job("req-one", "Forecast one"), job("req-two", "Forecast two")];
    expect(
      resolveVoiceTarget("Tell forecast one to rerun, sorry, forecast two.", {
        ...base,
        jobs: pair,
      }),
    ).toEqual({ kind: "job", requestId: "req-two" });
    const alike = [job("req-a", "Forecast A"), job("req-8", "Forecast Eight")];
    expect(resolveVoiceTarget("Tell forecast A to try again.", { ...base, jobs: alike })).toEqual({
      kind: "clarify",
      candidates: ["req-a", "req-8"],
    });
  });
});

describe("acknowledgement and progress", () => {
  it("acknowledges only slow requests, once", () => {
    const slow = {
      utteranceKind: "request",
      expectSlow: true,
      acknowledgementPlayed: false,
    } as const;
    expect(shouldAcknowledge(slow)).toBe(true);
    expect(shouldAcknowledge({ ...slow, acknowledgementPlayed: true })).toBe(false);
    expect(shouldAcknowledge({ ...slow, expectSlow: false })).toBe(false);
    expect(shouldAcknowledge({ ...slow, utteranceKind: "short-reply" })).toBe(false);
    expect(shouldAcknowledge({ ...slow, utteranceKind: "hold" })).toBe(false);
  });

  it("gives at most one accurate progress line after a long wait", () => {
    const wait = {
      waitStartedAt: "2026-12-15T21:00:00.000Z",
      now: "2026-12-15T21:00:30.000Z",
      progressLinesSpoken: 0,
      userSpeaking: false,
      assistantSpeaking: false,
      hasNewAccurateStatus: true,
    };
    expect(decideProgressLine(wait)).toBe("progress");
    expect(decideProgressLine({ ...wait, progressLinesSpoken: 1 })).toBe("silent");
    expect(decideProgressLine({ ...wait, now: "2026-12-15T21:00:05.000Z" })).toBe("silent");
    expect(decideProgressLine({ ...wait, hasNewAccurateStatus: false })).toBe("silent");
    expect(decideProgressLine({ ...wait, userSpeaking: true })).toBe("silent");
  });
});

describe("auditSpokenReply", () => {
  const goalReceipt = {
    kind: "goal",
    runId: "run-1",
    objectiveVerified: true,
    statusVerified: true,
  } as const;

  it.each([
    ["Rain starts Friday.", [], []],
    [VOICE_SILENT_REPLY, [], []],
    ["I'll check on that.", [], []],
    ["I started it.", [], ["claims-start-without-receipt"]],
    ["I started it.", [{ kind: "task", runId: "run-1" }], []],
    [
      "The goal is set.",
      [{ kind: "task", runId: "run-1" }],
      ["claims-goal-without-verified-receipt"],
    ],
    [
      "The goal is set.",
      [{ ...goalReceipt, statusVerified: false }],
      ["claims-goal-without-verified-receipt"],
    ],
    ["The goal is set.", [goalReceipt], []],
    [
      "I started the goal.",
      [{ ...goalReceipt, objectiveVerified: false }],
      ["claims-start-without-receipt", "claims-goal-without-verified-receipt"],
    ],
    ["I approved it for you.", [], ["claims-approval"]],
    ["I'll let you know when it's ready.", [], ["claims-watch-without-receipt"]],
    ["I'll let you know when it's ready.", [{ kind: "watch", subscriptionId: "w-1" }], []],
    ["See https://example.test/catalog for details.", [], ["link"]],
    ["It's in apps/web/src/forecast.ts.", [], ["code-or-path"]],
    ["Three left:\n- red\n- blue", [], ["list-or-table"]],
    ["One. Two. Three. Four.", [], ["too-long"]],
    ["Thinking: the user probably wants the catalog.", [], ["private-reasoning"]],
  ] as const)("%j", (reply, receipts, expected) => {
    expect(auditSpokenReply(reply, { receipts })).toEqual(expected);
  });

  it("treats only the exact silent token as deliberate silence", () => {
    expect(isSilentReply(` ${VOICE_SILENT_REPLY}\n`)).toBe(true);
    expect(isSilentReply(`${VOICE_SILENT_REPLY} Okay.`)).toBe(false);
  });
});

describe("isHumanApproval", () => {
  const open = { confirmationId: "c-1", openConfirmationId: "c-1", questionFullyHeard: true };

  it("never counts model, agent, tool or background text", () => {
    for (const source of ["assistant", "agent", "tool", "background"] as const) {
      expect(isHumanApproval({ ...open, source, utterance: "Yes, approve it." })).toEqual({
        approved: false,
        reason: "not-from-user",
      });
    }
  });

  it("needs an explicit spoken approval of the open, fully heard question", () => {
    expect(
      isHumanApproval({ ...open, source: "user-speech", utterance: "Yes, approve it." }),
    ).toEqual({ approved: true });
    for (const utterance of [
      "Yeah.",
      "Did you approve it?",
      "I can't approve that.",
      "Approve it?",
    ]) {
      expect(isHumanApproval({ ...open, source: "user-speech", utterance })).toEqual({
        approved: false,
        reason: "not-explicit",
      });
    }
    expect(
      isHumanApproval({ ...open, source: "user-speech", utterance: "Don't approve that." }),
    ).toEqual({ approved: false, reason: "not-explicit" });
    expect(
      isHumanApproval({
        ...open,
        source: "user-speech",
        questionFullyHeard: false,
        utterance: "Approve.",
      }),
    ).toEqual({ approved: false, reason: "question-not-heard" });
    expect(
      isHumanApproval({
        ...open,
        source: "user-speech",
        openConfirmationId: "c-2",
        utterance: "Approve.",
      }),
    ).toEqual({ approved: false, reason: "not-open" });
    expect(isHumanApproval({ ...open, source: "user-tap", questionFullyHeard: false })).toEqual({
      approved: true,
    });
  });
});

describe("goalObjectiveForLaunch", () => {
  it("passes the user's objective through unchanged and rejects voice prompt text", () => {
    expect(goalObjectiveForLaunch("  fix forecast ")).toBe("fix forecast");
    expect(() => goalObjectiveForLaunch(`fix forecast\n\n${BRIEF_VOICE_TEXT_HINT}`)).toThrow();
    expect(() => goalObjectiveForLaunch(DIRECT_AUDIO_BRIEF_PROMPT)).toThrow();
    expect(() => goalObjectiveForLaunch("   ")).toThrow();
  });
});

describe("voice-reference/1 cases", () => {
  const catalogJob = job("req-catalog", "Catalog");
  const weatherJob = job("req-weather", "Weather");
  const watch = "Keep an eye on that and let me know when it is ready.";
  const catalogSubject = { kind: "job", requestId: "req-catalog" } as const;

  it("lets only the user's own words move the subject", () => {
    for (const playback of ["silent", "cut-off", "full"] as const) {
      expect(
        nextVoiceSubject(catalogSubject, {
          kind: "result-played",
          requestId: "req-weather",
          playback,
        }),
      ).toEqual(catalogSubject);
    }
    expect(nextVoiceSubject(catalogSubject, { kind: "screen-changed", threadId: "third" })).toEqual(
      catalogSubject,
    );
    const asked = { kind: "job", requestId: "req-weather" } as const;
    expect(nextVoiceSubject(catalogSubject, { kind: "user-named", subject: asked })).toEqual(asked);
  });

  it("resolves that to the named subject, and asks when nothing was named", () => {
    const base = { screenThreadId: "third", jobs: [catalogJob, weatherJob] };
    expect(resolveVoiceTarget(watch, { ...base, subjectRequestId: "req-catalog" })).toEqual({
      kind: "job",
      requestId: "req-catalog",
    });
    expect(resolveVoiceTarget(watch, { ...base, subjectRequestId: "req-weather" })).toEqual({
      kind: "job",
      requestId: "req-weather",
    });
    expect(resolveVoiceTarget(watch, { ...base, subjectRequestId: null })).toEqual({
      kind: "clarify",
      candidates: ["req-catalog", "req-weather"],
    });
    expect(classifyUtteranceMood(watch)).toBe("command");
  });

  it("holds for a reading cue and keeps short questions", () => {
    expect(isHoldOrUnfinished("Uh, let me read through this a second.")).toBe(true);
    expect(isHoldOrUnfinished("Why?")).toBe(false);
    expect(classifyUtteranceMood("Why?")).toBe("question");
  });

  it("treats fragments of a described wish as one note, not a command", () => {
    const fragments = "It should be easy to mute a call. | Just that one. | With one click.";
    expect(classifyUtteranceMood(fragments)).toBe("description");
    expect(classifyCallControl(fragments)).toBeNull();
    expect(
      classifyStopUtterance(fragments, {
        speaking: false,
        jobs: [catalogJob],
        subjectRequestId: null,
      }),
    ).toEqual({ kind: "none" });
  });

  it("stops speaking on a cut-off complaint and keeps the follow-up a command", () => {
    const state = { speaking: false, jobs: [catalogJob], subjectRequestId: "req-catalog" };
    expect(classifyStopUtterance("Wait, you just cut me off.", state)).toEqual({
      kind: "stop-speech",
    });
    expect(classifyStopUtterance("Wait, hold on.", { ...state, speaking: true })).toEqual({
      kind: "stop-speech",
    });
    expect(classifyUtteranceMood("Wait, you just cut me off. | Log that as a regression.")).toBe(
      "command",
    );
  });

  it("checks state first for a conditional and asks which one", () => {
    const utterance = "And close that one if it's done.";
    expect(classifyUtteranceMood(utterance)).toBe("conditional");
    expect(
      classifyStopUtterance(utterance, {
        speaking: false,
        jobs: [catalogJob],
        subjectRequestId: null,
      }),
    ).toEqual({ kind: "none" });
    expect(
      resolveVoiceTarget(utterance, {
        screenThreadId: null,
        subjectRequestId: null,
        jobs: [job("req-a", "Catalog draft"), job("req-b", "Catalog final", "complete")],
      }),
    ).toEqual({ kind: "clarify", candidates: ["req-a", "req-b"] });
  });

  it("navigates to the named worker after a correction without approving anything", () => {
    const utterance = "No, the other one. Can you take me to the worker handling the catalog?";
    expect(classifyCallControl(utterance)).toBe("navigate");
    expect(classifyUtteranceMood(utterance)).toBe("command");
    expect(
      resolveVoiceTarget(utterance, {
        screenThreadId: "catalog",
        subjectRequestId: null,
        jobs: [catalogJob, weatherJob],
      }),
    ).toEqual({ kind: "job", requestId: "req-catalog" });
    expect(
      isHumanApproval({
        source: "user-speech",
        confirmationId: "c-1",
        openConfirmationId: "c-1",
        questionFullyHeard: true,
        utterance,
      }),
    ).toEqual({ approved: false, reason: "not-explicit" });
  });

  it("answers a capability question without moving the call", () => {
    const utterance = "Can we move a call to this thread yet? Is anyone working on that?";
    expect(classifyUtteranceMood(utterance)).toBe("question");
    expect(classifyCallControl(utterance)).toBeNull();
  });
});

describe("call control guards", () => {
  function effects(utterance: string): ReadonlyArray<string> {
    const applied: string[] = [];
    applyVoiceCallControl(utterance, { apply: (control) => applied.push(control) });
    return applied;
  }

  it("applies exactly one effect for a clear command", () => {
    expect(effects("Move this call to the garden thread")).toEqual(["transfer-call"]);
    expect(effects("Start a call in this thread")).toEqual(["start-call-here"]);
  });

  it.each([
    // Negation and cancellation.
    "Don’t move this call",
    "Never start a call here",
    "Don’t make that a goal",
    "Don’t take me to the next approval",
    "Do not switch to the catalog call",
    "Move this call, never mind",
    "Start a call here. Actually, forget it.",
    // Capability and status questions.
    "Can you move my call yet, or is that feature missing?",
    "Can we transfer calls yet",
    "Can we move a call to this thread yet? Is anyone working on that?",
    "Is the forecast ready",
    "When does the library close",
    "Why",
    // Corrections with nothing clear after them, and described wishes.
    "Move this call to the garden thread actually",
    "Open the garden thread actually I meant",
    "It should be easy to mute a call. | Just that one. | With one click.",
    // Quiet and unfinished turns.
    "Please just listen while I work this out",
    "Stay quiet for now",
    "I need a second to think",
    "Hold on while I look",
    "Don't respond yet",
    "Wait I'm still reading this",
    "Let me finish",
    "Hang on a moment",
    "I'd like to start a call in",
    "Tell the garden team to",
    "Can you move the call to the",
    "Did the librarian reply about",
    "Take me to the next one unless",
    "Switch back to",
    "What I was going to ask is",
  ])("%j applies no effect", (utterance) => {
    expect(effects(utterance)).toEqual([]);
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
