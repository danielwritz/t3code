import {
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveRestoredQuestion,
  type RestoreSource,
  restoredAnswerIds,
  restoredAnswerText,
  shellStillWaitsOn,
  withRestoredQuestion,
} from "./restoredQuestionRule";

const at = (time: string) => DateTime.makeUnsafe(`2026-12-16T${time}Z`);
const firstRunAt = at("08:30:00.000");
const askedAt = at("08:40:00.000");
const queuedAt = at("08:42:00.000");
// The restart: startup recovery cancels the run, keeps the question, then dismisses it.
const cutAt = at("09:00:00.000");
const serverDismissAt = at("09:00:01.200");
const afterRestart = at("09:05:00.000");
const nothingDismissed: ReadonlySet<string> = new Set();

const childId = ThreadId.make("thread-garden-child");
const parentId = ThreadId.make("thread-garden-plan");
const firstRunId = RunId.make("run-garden-child-1");
const runId = RunId.make("run-garden-child-2");
const requestId = RuntimeRequestId.make("request-lamps");

const lampsQuestion = {
  id: "lamps",
  header: "Lamps",
  question: "Which lamps go along the garden path?",
  options: [
    { label: "Solar lamps", value: "solar", description: "No wiring needed" },
    { label: "Lanterns", description: "Warm light for the evening" },
  ],
  required: true,
};
const weatherQuestion = {
  id: "weather",
  header: "Weather",
  question: "Which weather should they handle?",
  options: [
    { label: "Rain", description: "Wet nights" },
    { label: "Frost", description: "Cold mornings" },
  ],
  multiSelect: true,
  required: false,
};

const questionItem = {
  type: "user_input_request" as const,
  id: TurnItemId.make("item-question"),
  runId,
  requestId,
  questions: [lampsQuestion, weatherQuestion],
};
const restartNotice = {
  type: "system_notice" as const,
  id: TurnItemId.make(`turn-item:run:${runId}:signal:server-recovery`),
  runId,
};
const userMessage = (id: string, sentAt: DateTime.Utc, run: RunId = runId) => ({
  type: "user_message" as const,
  id: TurnItemId.make(id),
  runId: run,
  startedAt: sentAt,
  updatedAt: sentAt,
});
const queuedRun = (ordinal: number) => ({
  id: RunId.make(`run-garden-child-queued-${ordinal}`),
  ordinal,
  status: "queued" as const,
  queueHeld: true,
  completedAt: null,
});
const heldRuns = [queuedRun(3), queuedRun(4), queuedRun(5), queuedRun(6)];

/** A question to a delegated task, as two real restarts left it (names and text invented). */
const serverDismissed = {
  id: requestId,
  kind: "user_input" as const,
  status: "resolved" as const,
  decision: "cancel" as const,
  responseCapability: { type: "message" as const },
  createdAt: askedAt,
  resolvedAt: serverDismissAt,
};

function delegatedChild(change: Partial<RestoreSource> = {}): RestoreSource {
  return {
    thread: {
      archivedAt: null,
      deletedAt: null,
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
      creationSource: "mcp",
      runtimeMode: "full-access",
      interactionMode: "default",
    },
    runs: [
      { id: firstRunId, ordinal: 1, status: "completed", completedAt: firstRunAt },
      { id: runId, ordinal: 2, status: "cancelled", completedAt: cutAt },
      ...heldRuns,
    ],
    runtimeRequests: [serverDismissed],
    turnItems: [
      questionItem,
      ...heldRuns.map((run, index) => userMessage(`item-held-${index}`, queuedAt, run.id)),
      restartNotice,
    ],
    ...change,
  };
}

const topLevel = (change: Partial<RestoreSource> = {}) =>
  delegatedChild({
    thread: {
      ...delegatedChild().thread,
      lineage: { rootThreadId: childId, parentThreadId: null, relationshipToParent: null },
      creationSource: "web",
    },
    ...change,
  });

const cancelled = {
  id: requestId,
  kind: "user_input" as const,
  status: "cancelled" as const,
  responseCapability: { type: "message" as const },
  createdAt: askedAt,
  resolvedAt: cutAt,
};

describe("deriveRestoredQuestion", () => {
  it("brings back a delegated task's question the server dismissed after a restart", () => {
    const restored = deriveRestoredQuestion(delegatedChild(), nothingDismissed);
    expect(restored).toMatchObject({ requestId, runId, createdAt: askedAt, cutAt });
    const shown = restored?.questions.map(({ header, question, options }) => ({
      header,
      question,
      options,
    }));
    expect(shown).toEqual([
      { header: "Lamps", question: lampsQuestion.question, options: lampsQuestion.options },
      { header: "Weather", question: weatherQuestion.question, options: weatherQuestion.options },
    ]);
  });

  it.each<readonly [string, Partial<RestoreSource>]>([
    ["cancelled", { runtimeRequests: [cancelled] }],
    ["expired", { runtimeRequests: [{ ...cancelled, status: "expired" as const }] }],
  ])("brings back a question a restart left %s, in any thread", (_, change) => {
    expect(deriveRestoredQuestion(topLevel(change), nothingDismissed)?.requestId).toBe(requestId);
  });

  it.each<readonly [string, RestoreSource, ReadonlySet<string>]>([
    [
      "was answered",
      delegatedChild({
        runtimeRequests: [{ ...serverDismissed, decision: "accept", answers: { lamps: "solar" } }],
      }),
      nothingDismissed,
    ],
    [
      "the user dismissed before the restart",
      delegatedChild({ runtimeRequests: [{ ...serverDismissed, resolvedAt: queuedAt }] }),
      nothingDismissed,
    ],
    [
      "was dismissed long after the restart",
      delegatedChild({ runtimeRequests: [{ ...serverDismissed, resolvedAt: afterRestart }] }),
      nothingDismissed,
    ],
    ["was dismissed in a thread that is not a delegated task", topLevel(), nothingDismissed],
    ["was dismissed in this browser", delegatedChild(), new Set([requestId])],
    [
      "was stopped by the user",
      delegatedChild({
        runs: [{ id: runId, ordinal: 2, status: "interrupted", completedAt: cutAt }],
      }),
      nothingDismissed,
    ],
    [
      "was stopped by the user while T3 Code restarted",
      delegatedChild({
        turnItems: [
          questionItem,
          restartNotice,
          { type: "run_interrupt_request", id: TurnItemId.make("item-stop"), runId },
        ],
      }),
      nothingDismissed,
    ],
    [
      "was overtaken by a newer message",
      delegatedChild({
        turnItems: [questionItem, restartNotice, userMessage("item-newer", queuedAt)],
      }),
      nothingDismissed,
    ],
    [
      "was overtaken by a message queued after the restart",
      delegatedChild({
        turnItems: [
          questionItem,
          restartNotice,
          userMessage("item-after", afterRestart, heldRuns[0]!.id),
        ],
      }),
      nothingDismissed,
    ],
    [
      "was overtaken by a newer run",
      delegatedChild({
        runs: [
          { id: runId, ordinal: 2, status: "cancelled", completedAt: cutAt },
          {
            id: RunId.make("run-garden-child-3"),
            ordinal: 3,
            status: "completed",
            completedAt: afterRestart,
          },
        ],
      }),
      nothingDismissed,
    ],
    [
      "was overtaken by a queued message the server will start",
      delegatedChild({
        runs: [
          { id: runId, ordinal: 2, status: "cancelled", completedAt: cutAt },
          { ...queuedRun(3), queueHeld: false },
        ],
      }),
      nothingDismissed,
    ],
    [
      "is an approval for a command",
      delegatedChild({ runtimeRequests: [{ ...cancelled, kind: "command" }] }),
      nothingDismissed,
    ],
    [
      "is a secret request",
      delegatedChild({
        runtimeRequests: [],
        turnItems: [
          { type: "secret_request", id: TurnItemId.make("item-secret"), runId },
          restartNotice,
        ],
      }),
      nothingDismissed,
    ],
    ["closed without a restart", delegatedChild({ turnItems: [questionItem] }), nothingDismissed],
    [
      "sits beside a request the server still shows",
      delegatedChild({
        runtimeRequests: [
          serverDismissed,
          { ...cancelled, id: RuntimeRequestId.make("request-library"), status: "pending" },
        ],
      }),
      nothingDismissed,
    ],
    [
      "is in an archived thread",
      delegatedChild({ thread: { ...delegatedChild().thread, archivedAt: afterRestart } }),
      nothingDismissed,
    ],
    [
      "is in a provider's own subagent thread, which takes no messages",
      delegatedChild({ thread: { ...delegatedChild().thread, creationSource: "provider" } }),
      nothingDismissed,
    ],
  ])("never brings back a question that %s", (_, source, dismissed) => {
    expect(deriveRestoredQuestion(source, dismissed)).toBeNull();
  });
});

describe("restored question in lists", () => {
  const restored = deriveRestoredQuestion(delegatedChild(), nothingDismissed)!;
  // The shell names the latest run not held in the queue: the cut run, not a queued one.
  const shell: OrchestrationV2ThreadShell = {
    id: childId,
    projectId: ProjectId.make("project-garden"),
    title: "Garden lamps",
    providerInstanceId: ProviderInstanceId.make("claude"),
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-haiku-5-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: parentId, parentThreadId: parentId, relationshipToParent: "subagent" },
    forkedFrom: null,
    createdBy: "agent",
    creationSource: "mcp",
    latestRunId: runId,
    activeRunId: null,
    status: "cancelled",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: queuedAt,
    hasActionableProposedPlan: false,
    itemCount: 9,
    visibleItemCount: 9,
    createdAt: askedAt,
    updatedAt: serverDismissAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };

  it("counts a thread with held queued messages as waiting until something happens", () => {
    expect(shellStillWaitsOn(shell, restored, nothingDismissed)).toBe(true);
    const answered = { ...shell, latestUserMessageAt: afterRestart };
    expect(shellStillWaitsOn(answered, restored, nothingDismissed)).toBe(false);
    const continued = { ...shell, latestRunId: heldRuns[0]!.id, status: "running" as const };
    expect(shellStillWaitsOn(continued, restored, nothingDismissed)).toBe(false);
    expect(shellStillWaitsOn(shell, restored, new Set([requestId]))).toBe(false);
  });

  it("leaves a thread alone when the server already shows a request", () => {
    const approval = {
      requestId: RuntimeRequestId.make("request-weather"),
      requestKind: "command" as const,
      createdAt: DateTime.formatIso(afterRestart),
      responseCapability: "live" as const,
    };
    const pending = { approvals: [approval], userInputs: [] };
    expect(withRestoredQuestion(pending, restored)).toBe(pending);
    expect(withRestoredQuestion({ approvals: [], userInputs: [] }, restored).userInputs).toEqual([
      expect.objectContaining({ requestId, responseMode: "message", dismissible: true }),
    ]);
  });
});

describe("restored question answer", () => {
  it("repeats each question with the chosen option's label", () => {
    const { questions } = deriveRestoredQuestion(delegatedChild(), nothingDismissed)!;
    expect(restoredAnswerText(questions, { lamps: "solar", weather: ["Rain", "Frost"] })).toBe(
      [
        "Which lamps go along the garden path?\nSolar lamps",
        "Which weather should they handle?\nRain, Frost",
      ].join("\n\n"),
    );
    expect(restoredAnswerText(questions, { lamps: "Lanterns" })).toBe(
      "Which lamps go along the garden path?\nLanterns",
    );
    expect(restoredAnswerText(questions, { weather: ["Rain"] })).toBeNull();
  });

  it("gives every send for one question the same command, so the server keeps one answer", () => {
    expect(restoredAnswerIds(requestId)).toEqual(restoredAnswerIds(requestId));
    expect(restoredAnswerIds(requestId).commandId).not.toEqual(
      restoredAnswerIds(RuntimeRequestId.make("request-library")).commandId,
    );
  });
});
