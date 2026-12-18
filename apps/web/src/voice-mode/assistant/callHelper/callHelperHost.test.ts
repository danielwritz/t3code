import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, MessageId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { boardThreads, lookRunOutcome, sendPlan, sendTurnInput } from "./callHelperHost";
import { SECOND_LOOK_HEADER, secondLookRuns } from "./callHelperSecondLook";

it("sends the helper's words in the target thread's own mode", () => {
  const shell = {
    id: ThreadId.make("seed-packets"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-haiku-5-5",
    },
    runtimeMode: "approval-required",
    interactionMode: "plan",
  } as const;
  const input = sendTurnInput(
    shell,
    "Sort the seed packets by month.",
    MessageId.make("m1"),
    "2026-03-02T14:00:00.000Z",
  );
  expect(input).toMatchObject({
    threadId: shell.id,
    modelSelection: shell.modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    dispatchMode: "queue",
  });
});

it("puts working threads first, then the newest, past the oldest ones", () => {
  const env = EnvironmentId.make("garden-server");
  const shell = (title: string, updatedAt: string, extra: Partial<EnvironmentThreadShell> = {}) =>
    ({
      id: ThreadId.make(title),
      environmentId: env,
      projectId: "garden",
      title,
      updatedAt,
      archivedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null },
      runtime: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...extra,
    }) as unknown as EnvironmentThreadShell;
  const old = Array.from({ length: 20 }, (_, i) =>
    shell(`Old note ${i}`, `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`),
  );
  const shells = [
    ...old,
    shell("Seed order", "2026-03-02T10:00:00Z"),
    shell("Rain gauge", "2026-03-02T09:00:00Z", { hasPendingApprovals: true }),
    shell("Lamp timer", "2025-12-01T00:00:00Z", {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    }),
  ];
  const board = boardThreads(shells, env, "garden" as EnvironmentThreadShell["projectId"]);
  expect(board).toHaveLength(15);
  expect(board.slice(0, 3)).toEqual([
    { threadId: "Lamp timer", title: "Lamp timer", state: "working now" },
    { threadId: "Seed order", title: "Seed order", state: "idle" },
    { threadId: "Rain gauge", title: "Rain gauge", state: "waiting for the user" },
  ]);
});

it("steers a stop note even while the thread waits for approval or input", () => {
  const busy = {
    runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  for (const shell of [
    busy,
    { ...busy, hasPendingApprovals: true },
    { ...busy, hasPendingUserInput: true },
  ]) {
    expect(sendPlan(shell, true).dispatchMode).toBe("steer");
  }
});

it("steers words into a busy thread's running turn and queues them in an idle one", () => {
  const latestRun = { runId: "run-7" } as EnvironmentThreadShell["latestRun"];
  const idle = { runtime: null, latestRun, hasPendingApprovals: false, hasPendingUserInput: false };
  const busy = { ...idle, runtime: { status: "running" } as EnvironmentThreadShell["runtime"] };
  expect(sendPlan(busy)).toEqual({
    dispatchMode: "steer",
    baselineRunId: null,
  });
  expect(sendPlan(idle)).toEqual({
    dispatchMode: "queue",
    baselineRunId: "run-7",
  });
});

it("a second look that took the user's own words is their turn, not a look", () => {
  type Message = { id: string; role: string; text: string; runId: string };
  const note: Message = {
    id: "note",
    role: "user",
    text: `${SECOND_LOOK_HEADER}\nHeard: "Water the ferns"`,
    runId: "look",
  };
  const reply: Message = { id: "reply", role: "assistant", text: "Fine.", runId: "look" };
  const steer: Message = { id: "words", role: "user", text: "And the roses?", runId: "look" };
  const thread = (status: string, ...steered: Message[]) => ({
    runs: [{ id: "look", userMessageId: "note", status }],
    messages: [note, ...steered, reply],
  });
  expect(lookRunOutcome(thread("running"), "note")).toEqual({ runId: "look", state: "busy" });
  expect(lookRunOutcome(thread("completed"), "note")).toEqual({
    runId: "look",
    state: "completed",
  });
  expect(secondLookRuns(thread("completed"))).toEqual(new Set(["look"]));
  // Steered in while the look runs: its answer is read aloud as usual and the look says nothing.
  expect(lookRunOutcome(thread("running", steer), "note")).toEqual({
    runId: "look",
    state: "steered",
  });
  expect(secondLookRuns(thread("completed", steer))).toEqual(new Set());
  expect(lookRunOutcome(thread("running"), "other")).toBeNull();
});
