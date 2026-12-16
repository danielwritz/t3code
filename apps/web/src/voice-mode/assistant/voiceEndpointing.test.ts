import { describe, expect, it } from "vite-plus/test";

import {
  createVoiceEndpointCoordinator,
  decideEndpoint,
  parseVoiceTurnPrediction,
  type VoiceEndpointHint,
  type VoiceEndpointInput,
  type VoiceFinalUtterance,
  type VoiceTurnIntent,
  type VoiceUtteranceRef,
} from "./voiceEndpointing";

const input = (text: string, patch: Partial<VoiceEndpointInput> = {}): VoiceEndpointInput => ({
  text,
  stable: true,
  muted: false,
  cancelled: false,
  protectedTurn: false,
  ...patch,
});

function arm(hints: boolean) {
  const prepared: Array<{ readonly hint: VoiceEndpointHint; readonly signal: AbortSignal }> = [];
  const commits: VoiceFinalUtterance[] = [];
  const coordinator = createVoiceEndpointCoordinator({
    hints,
    prepare: (hint, signal) => prepared.push({ hint, signal }),
    commit: (utterance) => commits.push(utterance),
  });
  return { coordinator, prepared, commits };
}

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
  it("commits ten complete segments as ten turns in both arms, and only the hint arm prepares", () => {
    const segments = Array.from({ length: 10 }, (_, index) => `Topic ${index + 1} is ready.`);
    const runs = [arm(true), arm(false)].map((run) => {
      segments.forEach((text, generation) => {
        const ref = { callId: "a", generation, revision: 0 };
        run.coordinator.partial(ref, input(text));
        run.coordinator.final(ref, input(text));
      });
      return run;
    });
    expect(runs[0]?.commits).toEqual(runs[1]?.commits);
    expect(runs[0]?.commits.map(({ text }) => text)).toEqual(segments);
    expect(runs[0]?.prepared).toHaveLength(10);
    expect(runs[1]?.prepared).toEqual([]);
  });

  it("binds a hint to its revision, never acts on it, and commits once from the final", () => {
    const t = arm(true);
    const first = { callId: "a", generation: 1, revision: 0 };
    t.coordinator.partial(first, input("Check the export status."));
    expect(Object.keys(t.prepared[0]?.hint ?? {}).toSorted()).toEqual([
      "callId",
      "generation",
      "kind",
      "revision",
      "route",
      "source",
    ]);
    expect(t.commits).toEqual([]);

    const revised = { ...first, revision: 1 };
    t.coordinator.partial(revised, input("Check the backup status."));
    expect(t.prepared.map(({ signal }) => signal.aborted)).toEqual([true, false]);

    expect(t.coordinator.final(revised, input("Check the backup status."))).toBe("commit");
    expect(t.coordinator.final(revised, input("Check the backup status."))).toBe("discard");
    expect(t.coordinator.final(first, input("Check the export status."))).toBe("discard");
    expect(t.commits).toEqual([{ ...revised, text: "Check the backup status." }]);
    expect(t.prepared[1]?.signal.aborted).toBe(false);
  });

  it("kills hints on resumed speech, transfer, focus change and mute; mute also refuses the commit", () => {
    const t = arm(true);
    const ref = (generation: number) => ({ callId: "a", generation, revision: 0 });
    const text = "Check the export status.";

    t.coordinator.partial(ref(1), input(text));
    t.coordinator.partial(ref(2), input(text));
    t.coordinator.invalidate("a", "transfer");
    t.coordinator.focusChanged();
    expect(t.prepared.map(({ signal }) => signal.aborted)).toEqual([true, true]);
    expect(t.coordinator.final(ref(2), input(text))).toBe("commit");

    t.coordinator.partial(ref(3), input(text));
    t.coordinator.invalidate("a", "mute");
    expect(t.prepared.at(-1)?.signal.aborted).toBe(true);
    expect(t.coordinator.final(ref(3), input(text))).toBe("discard");
    expect(t.coordinator.final(ref(4), input(text))).toBe("commit");
    expect(t.commits.map(({ generation }) => generation)).toEqual([2, 4]);
  });

  it("prepares nothing for an unfinished, paused, unstable or protected partial", () => {
    const t = arm(true);
    const cases = [
      input("I want the export and"),
      input("Hold on."),
      input("Check the export status.", { stable: false }),
      input("Check the export status.", { protectedTurn: true }),
    ];
    cases.forEach((partial, generation) => {
      t.coordinator.partial({ callId: "a", generation, revision: 0 }, partial);
    });
    expect(t.prepared).toEqual([]);
  });
});

type TraceEvent =
  | { readonly start: true }
  | { readonly partial: string; readonly revision: number }
  | { readonly predicted: unknown; readonly revision: number }
  | { readonly confirmed: string; readonly revision: number }
  | { readonly model: VoiceTurnIntent; readonly revision: number }
  | { readonly mute: true }
  | { readonly focus: string };

const MOVE = "Move this call to the garden thread";
const READY_MOVE = { turn: "ready", intent: "move", turnP: 1, intentP: 1 };
const START: TraceEvent = { start: true };
const opening: ReadonlyArray<TraceEvent> = [
  START,
  { partial: MOVE, revision: 1 },
  { predicted: READY_MOVE, revision: 1 },
];
const finish: ReadonlyArray<TraceEvent> = [
  { confirmed: MOVE, revision: 1 },
  { model: "move", revision: 1 },
];

/** Synthetic race schedules for call "a", generation 1, in arrival order. */
const TRACES: ReadonlyArray<readonly [string, ReadonlyArray<TraceEvent>, ReadonlyArray<string>]> = [
  ["unchanged", [...opening, ...finish], ["move"]],
  [
    "changed",
    [
      ...opening,
      { partial: `${MOVE} actually`, revision: 2 },
      { model: "move", revision: 1 },
      { confirmed: `${MOVE} actually leave both calls open`, revision: 3 },
      { model: "add", revision: 3 },
    ],
    ["add"],
  ],
  ["muted", [...opening, { mute: true }, ...finish], []],
  // Focus moved after the user began: the move waits for confirmation; the transcript still commits.
  ["switch", [...opening, { focus: "b" }, ...finish], []],
  ["return", [...opening, { focus: "b" }, { focus: "a" }, ...finish], []],
  // No partial before the focus change: the start alone dates the utterance.
  ["switch-no-partial", [START, { focus: "b" }, ...finish], []],
  ["away-back-no-partial", [START, { focus: "b" }, { focus: "a" }, ...finish], []],
  // A repeated start keeps the first focus generation.
  ["restart-after-switch", [START, { focus: "b" }, START, ...finish], []],
  // A start that arrives after the text proves nothing: unknown history fails safe.
  ["late-start", [{ partial: MOVE, revision: 1 }, START, ...finish], []],
  ["no-start", [...finish], []],
  [
    "no-start-view",
    [
      { confirmed: MOVE, revision: 1 },
      { model: "view", revision: 1 },
    ],
    ["view"],
  ],
  [
    "switch-view",
    [...opening, { focus: "b" }, { confirmed: MOVE, revision: 1 }, { model: "view", revision: 1 }],
    ["view"],
  ],
  ["timeout", [START, { partial: MOVE, revision: 1 }, ...finish], ["move"]],
  [
    "late",
    [START, { partial: MOVE, revision: 1 }, ...finish, { predicted: READY_MOVE, revision: 1 }],
    ["move"],
  ],
  [
    "duplicate",
    [...opening, ...finish, { model: "move", revision: 1 }, { predicted: READY_MOVE, revision: 1 }],
    ["move"],
  ],
  [
    "unfinished",
    [...opening, { partial: `${MOVE} actually`, revision: 2 }, { model: "move", revision: 1 }],
    [],
  ],
  [
    "disagree",
    [
      START,
      { partial: MOVE, revision: 1 },
      { predicted: { ...READY_MOVE, intent: "add" }, revision: 1 },
      ...finish,
    ],
    ["move"],
  ],
];

function replay(events: ReadonlyArray<TraceEvent>, hints: boolean) {
  const t = arm(hints);
  const acted: string[] = [];
  const decisions: string[] = [];
  const ref = (revision: number): VoiceUtteranceRef => ({ callId: "a", generation: 1, revision });
  for (const event of events) {
    if ("start" in event) t.coordinator.speechStart(ref(0));
    else if ("partial" in event) t.coordinator.partial(ref(event.revision), input(event.partial));
    else if ("predicted" in event) t.coordinator.predict(ref(event.revision), event.predicted);
    else if ("confirmed" in event) t.coordinator.final(ref(event.revision), input(event.confirmed));
    else if ("model" in event) {
      const decision = t.coordinator.acceptIntent(ref(event.revision), event.model);
      decisions.push(decision);
      if (decision === "act") acted.push(event.model);
    } else if ("mute" in event) t.coordinator.invalidate("a", "mute");
    else t.coordinator.focusChanged();
  }
  return { ...t, acted, decisions };
}

describe("createVoiceEndpointCoordinator race traces", () => {
  it.each(TRACES)(
    "%s: the model's final intent acts once; hints only prepare",
    (_, events, acts) => {
      const hinted = replay(events, true);
      const control = replay(events, false);
      expect(hinted.acted).toEqual(acts);
      expect(control.acted).toEqual(acts);
      expect(hinted.commits).toEqual(control.commits);
      expect(control.prepared).toEqual([]);
      const live = hinted.prepared.filter(({ signal }) => !signal.aborted).map(({ hint }) => hint);
      expect(live.every((hint) => hint.revision === hinted.commits.at(-1)?.revision)).toBe(true);
    },
  );

  it("keeps the transcript bound to its call when a mic-changing intent waits on focus", () => {
    for (const name of [
      "switch",
      "return",
      "switch-no-partial",
      "away-back-no-partial",
      "no-start",
    ]) {
      const events = TRACES.find(([id]) => id === name)?.[1] ?? [];
      const run = replay(events, true);
      expect(run.commits).toEqual([{ callId: "a", generation: 1, revision: 1, text: MOVE }]);
      expect(run.decisions).toEqual(["confirm-focus"]);
    }
  });

  it("parses only well-formed predictions and prepares only for confident, ready ones", () => {
    expect(parseVoiceTurnPrediction(READY_MOVE)).toEqual(READY_MOVE);
    for (const bad of [
      null,
      "ready",
      { ...READY_MOVE, turnP: 2 },
      { ...READY_MOVE, intent: "delete" },
    ]) {
      expect(parseVoiceTurnPrediction(bad)).toBeNull();
    }
    const unsure = replay([{ partial: "Check the export status.", revision: 1 }], true);
    for (const predicted of [
      { ...READY_MOVE, intentP: 0.6 },
      { ...READY_MOVE, turn: "quiet" },
      { ...READY_MOVE, turn: "fragment" },
    ]) {
      unsure.coordinator.predict({ callId: "a", generation: 1, revision: 1 }, predicted);
    }
    expect(unsure.prepared.map(({ hint }) => hint.source)).toEqual(["local"]);

    // Full confidence on unfinished or quiet text prepares nothing.
    for (const text of ["I want the export and", "Let me finish", "Don't respond yet"]) {
      const confident = replay([{ partial: text, revision: 1 }], true);
      confident.coordinator.predict({ callId: "a", generation: 1, revision: 1 }, READY_MOVE);
      expect(confident.prepared).toEqual([]);
    }

    const sure = replay([{ partial: "Check the export status.", revision: 1 }], true);
    sure.coordinator.predict(
      { callId: "a", generation: 1, revision: 1 },
      { ...READY_MOVE, intent: "read" },
    );
    expect(sure.prepared.map(({ hint }) => hint)).toEqual([
      {
        callId: "a",
        generation: 1,
        revision: 1,
        kind: "prepare",
        route: "status",
        source: "local",
      },
      {
        callId: "a",
        generation: 1,
        revision: 1,
        kind: "prepare",
        route: "status",
        source: "predictor",
        predictedIntent: "read",
      },
    ]);
  });
});
