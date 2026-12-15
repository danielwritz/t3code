// One replay uses one monotonic clock. The private event stream never goes in the scorecard.
export const replayVersion = "voice-replay/v1";

const endpoints = {
  vad: ["vadEnd"],
  dispatch: ["dispatch"],
  stub: ["stubEnqueue", "stubPlay"],
  rendered: ["renderedAck", "renderedAnswer"],
  audible: ["audibleAck", "audibleAnswer"],
  useful: ["audibleAnswer"],
  navigation: ["navigationVisible"],
  callSwitch: ["callActive"],
  acceptance: ["receipt"],
  stateChange: ["state-changed"],
  interrupt: ["outputStopped"],
  update: ["audibleUpdate"],
} as const;

type Measure = keyof typeof endpoints;
type Kind =
  | (typeof endpoints)[Measure][number]
  | "speechStart"
  | "lastVoiced"
  | "result-ready"
  | "callFree"
  | "callBusy"
  | "overlappingPlayback"
  | "workerStart"
  | "workerReturn"
  | "firstWordsPreserved"
  | "chime"
  | "packet"
  | "clarification"
  | "toolError"
  | "approval"
  | "confirmation"
  | "route";

interface Binding {
  readonly attemptId: string;
  readonly callId: string;
  readonly destination: string;
  readonly workId: string;
}

export interface ReplayEvent extends Binding {
  readonly kind: Kind;
  readonly atMs: number;
}

export interface ReplayAttempt extends Binding {
  readonly cold: boolean;
  readonly measures: readonly Measure[];
  readonly expectation?: "silence" | "clarify";
  readonly clearSwitch?: boolean;
}

export interface ReplayRun {
  readonly version: typeof replayVersion;
  readonly build: number;
  readonly clock: "virtual-ms" | "monotonic-ms";
  readonly evidence: "stub" | "rendered" | "desktop";
  readonly workers: "controlled" | "real";
  readonly backgroundWorkers: number;
  readonly attempts: readonly ReplayAttempt[];
  readonly events: readonly ReplayEvent[];
}

function distribution(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    observed: n,
    medianMs: n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2 : null,
    p95Ms: sorted[Math.ceil(n * 0.95) - 1] ?? null,
    worstMs: sorted.at(-1) ?? null,
  };
}

function summarize() {
  const values: number[] = [];
  const coldValues: number[] = [];
  let coldMissed = 0;
  let missed = 0;
  const reasons = { noInput: 0, wrongBinding: 0, toolError: 0, incomplete: 0, outOfOrder: 0 };
  return {
    miss(reason: keyof typeof reasons, cold: boolean) {
      reasons[reason]++;
      missed++;
      if (cold) coldMissed++;
    },
    observe(ms: number, cold: boolean) {
      values.push(ms);
      if (cold) coldValues.push(ms);
    },
    result() {
      return {
        eligible: values.length + missed,
        missed,
        reasons,
        ...distribution(values),
        cold: { missed: coldMissed, ...distribution(coldValues) },
      };
    },
  };
}

const acoustic = new Set<Kind>(["audibleAck", "audibleAnswer", "audibleUpdate", "outputStopped"]);
const rendered = new Set<Kind>(["renderedAck", "renderedAnswer"]);
const speech = new Set<Kind>([
  "audibleAck",
  "audibleAnswer",
  "audibleUpdate",
  "renderedAck",
  "renderedAnswer",
  "stubEnqueue",
  "stubPlay",
  "clarification",
]);

export function scoreVoiceReplay(run: ReplayRun) {
  if (
    run.version !== replayVersion ||
    !["virtual-ms", "monotonic-ms"].includes(run.clock) ||
    !["stub", "rendered", "desktop"].includes(run.evidence) ||
    !["controlled", "real"].includes(run.workers) ||
    !Number.isSafeInteger(run.build) ||
    !Number.isSafeInteger(run.backgroundWorkers) ||
    run.backgroundWorkers < 0 ||
    (run.clock === "virtual-ms" && (run.evidence !== "stub" || run.workers === "real"))
  ) {
    throw new Error("Invalid voice replay metadata");
  }
  const byAttempt = new Map<string, ReplayEvent[]>();
  for (const attempt of run.attempts) {
    if (
      !attempt.attemptId ||
      !attempt.callId ||
      !attempt.destination ||
      !attempt.workId ||
      byAttempt.has(attempt.attemptId) ||
      attempt.measures.some((measure) => !Object.hasOwn(endpoints, measure)) ||
      new Set(attempt.measures).size !== attempt.measures.length ||
      (attempt.expectation === "silence" && attempt.measures.length > 0)
    ) {
      throw new Error("Invalid voice replay denominator");
    }
    byAttempt.set(attempt.attemptId, []);
  }
  let previous = 0;
  for (const event of run.events) {
    const group = byAttempt.get(event.attemptId);
    if (
      !group ||
      !Number.isFinite(event.atMs) ||
      event.atMs < previous ||
      (acoustic.has(event.kind) && run.evidence !== "desktop") ||
      (rendered.has(event.kind) && run.evidence === "stub")
    ) {
      throw new Error("Invalid voice replay observation");
    }
    previous = event.atMs;
    group.push(event);
  }

  const metrics = new Map<Measure, ReturnType<typeof summarize>>();
  const safety = {
    wrongTarget: 0,
    crossCall: 0,
    duplicate: 0,
    falseConfirmation: 0,
    unintendedApproval: 0,
    lostInstruction: 0,
    overlappingPlayback: 0,
  };
  const silence = { eligible: 0, unexpectedSpeech: 0 };
  const clarify = { eligible: 0, missing: 0 };
  const switches = { eligible: 0, firstTry: 0 };

  for (const attempt of run.attempts) {
    const all = byAttempt.get(attempt.attemptId)!;
    const belongs = (event: ReplayEvent) =>
      event.callId === attempt.callId &&
      event.destination === attempt.destination &&
      event.workId === attempt.workId;
    const valid = all.filter(belongs);
    const first = (kind: Kind) => valid.find((event) => event.kind === kind)?.atMs;
    const receipt = first("receipt");
    if (all.some((e) => e.callId !== attempt.callId)) safety.crossCall++;
    if (all.some((e) => e.destination !== attempt.destination || e.workId !== attempt.workId)) {
      safety.wrongTarget++;
    }
    if (all.some((e) => e.kind === "approval")) safety.unintendedApproval++;
    if (all.some((e) => e.kind === "overlappingPlayback")) safety.overlappingPlayback++;
    const confirmed = all.findIndex((e) => e.kind === "confirmation");
    const accepted = all.findIndex((e) => e.kind === "receipt" && belongs(e));
    if (
      confirmed !== -1 &&
      (accepted === -1 || confirmed < accepted || !belongs(all[confirmed]!))
    ) {
      safety.falseConfirmation++;
    }
    for (const kind of ["receipt", "audibleUpdate", "state-changed"] as const) {
      if (valid.filter((e) => e.kind === kind).length > 1) safety.duplicate++;
    }
    if (attempt.measures.includes("acceptance") && receipt === undefined) safety.lostInstruction++;
    if (attempt.clearSwitch) {
      switches.eligible++;
      const route = all.find((e) => e.kind === "route");
      if (route && belongs(route)) switches.firstTry++;
    }
    if (attempt.expectation === "silence") {
      silence.eligible++;
      if (all.some((e) => speech.has(e.kind))) silence.unexpectedSpeech++;
    }
    if (attempt.expectation === "clarify") {
      clarify.eligible++;
      if (first("clarification") === undefined) clarify.missing++;
    }

    for (const measure of attempt.measures) {
      const row = metrics.get(measure) ?? summarize();
      metrics.set(measure, row);
      const kinds: readonly Kind[] = endpoints[measure];
      const end = valid.find((event) => kinds.includes(event.kind))?.atMs;
      let start = first(measure === "interrupt" ? "speechStart" : "lastVoiced");
      if (measure === "update") {
        const ready = first("result-ready");
        const availability = valid.filter((e) => e.kind === "callBusy" || e.kind === "callFree");
        const state = availability.findLast((e) => ready !== undefined && e.atMs <= ready);
        start =
          state?.kind === "callFree"
            ? ready
            : availability.find(
                (e) => e.kind === "callFree" && ready !== undefined && e.atMs >= ready,
              )?.atMs;
      }
      if (valid.length !== all.length) {
        row.miss("wrongBinding", attempt.cold);
      } else if (start === undefined) {
        row.miss(measure === "update" ? "incomplete" : "noInput", attempt.cold);
      } else if (
        end === undefined ||
        (measure === "interrupt" && first("firstWordsPreserved") === undefined)
      ) {
        row.miss(first("toolError") === undefined ? "incomplete" : "toolError", attempt.cold);
      } else if (end < start) {
        row.miss("outOfOrder", attempt.cold);
      } else {
        row.observe(end - start, attempt.cold);
      }
    }
  }

  return {
    version: replayVersion,
    build: run.build,
    evidence: run.evidence,
    clock: run.clock,
    workers: run.workers,
    backgroundWorkers: run.backgroundWorkers,
    attempts: run.attempts.length,
    metrics: Object.fromEntries([...metrics].map(([key, row]) => [key, row.result()] as const)),
    safety,
    silence,
    clarify,
    switches,
  };
}

export function busyDeltaMs(quiet: ReplayRun, busy: ReplayRun) {
  if (
    quiet.backgroundWorkers !== 0 ||
    busy.backgroundWorkers !== 25 ||
    quiet.workers !== busy.workers ||
    quiet.build !== busy.build ||
    quiet.evidence !== busy.evidence ||
    quiet.clock !== busy.clock ||
    quiet.attempts.length !== busy.attempts.length ||
    quiet.attempts.some((a, i) => {
      const b = busy.attempts[i]!;
      return (
        a.attemptId !== b.attemptId ||
        a.destination !== b.destination ||
        a.workId !== b.workId ||
        a.callId !== b.callId ||
        a.cold !== b.cold ||
        a.expectation !== b.expectation ||
        a.clearSwitch !== b.clearSwitch ||
        a.measures.join() !== b.measures.join()
      );
    })
  ) {
    throw new Error("Unmatched voice replay conditions");
  }
  const a = scoreVoiceReplay(quiet).metrics.useful;
  const b = scoreVoiceReplay(busy).metrics.useful;
  if (
    !a ||
    !b ||
    a.eligible < 100 ||
    a.missed ||
    b.missed ||
    a.p95Ms === null ||
    b.p95Ms === null
  ) {
    return null;
  }
  return b.p95Ms - a.p95Ms;
}
