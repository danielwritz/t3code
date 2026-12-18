import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, MessageId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { everythingRefOf } from "../../voiceCallIntents";
import {
  boardThreads,
  hubThreadNamed,
  isDroppedWait,
  isHubCall,
  lookRunOutcome,
  screenNow,
  sendPlan,
  sendTurnInput,
  typedSince,
  waitKind,
} from "./callHelperHost";
import { BRIEF_VOICE_TEXT_HINT } from "../../voiceMessageFormat";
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

const env = EnvironmentId.make("garden-server");
const shell = (
  title: string,
  updatedAt: string,
  extra: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    id: ThreadId.make(title),
    environmentId: env,
    projectId: "garden",
    title,
    updatedAt,
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...extra,
  }) as unknown as EnvironmentThreadShell;
const running = { status: "running" } as EnvironmentThreadShell["runtime"];
const garden = "garden" as EnvironmentThreadShell["projectId"];
const inProject = (projectId: string) => projectId as EnvironmentThreadShell["projectId"];
const titles = (projectId: EnvironmentThreadShell["projectId"]) =>
  ({ paint: "Paint shop", lamps: "Garden lamps" })[projectId as string] ?? null;
const hubOptions = { crossProject: true, projectTitle: titles };

it("puts waiting threads first, then working ones, then the newest, past the oldest ones", () => {
  const old = Array.from({ length: 20 }, (_, i) =>
    shell(`Old note ${i}`, `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`),
  );
  const shells = [
    ...old,
    shell("Seed order", "2026-03-02T10:00:00Z"),
    shell("Rain gauge", "2025-11-01T09:00:00Z", { hasPendingApprovals: true }),
    shell("Bird bath", "2025-10-01T09:00:00Z", { hasPendingUserInput: true }),
    shell("Lamp timer", "2025-12-01T00:00:00Z", { runtime: running }),
  ];
  const board = boardThreads(shells, env, garden);
  expect(board).toHaveLength(15);
  expect(boardThreads(shells, env, garden, hubOptions)).toEqual(board);
  expect(board.slice(0, 4)).toEqual([
    { threadId: "Rain gauge", title: "Rain gauge", state: "waiting for the user" },
    { threadId: "Bird bath", title: "Bird bath", state: "waiting for the user" },
    { threadId: "Lamp timer", title: "Lamp timer", state: "working now" },
    { threadId: "Seed order", title: "Seed order", state: "idle" },
  ]);
  expect(board.map((t) => t.title)).not.toContain("Old note 0");
});

it("adds busy threads from other projects with their project's name on the hub call", () => {
  const board = boardThreads(
    [
      shell("Seed order", "2026-03-02T10:00:00Z"),
      shell("Door colours", "2026-03-02T09:00:00Z", {
        projectId: inProject("paint"),
        runtime: running,
      }),
      shell("Lamp shades", "2026-03-02T08:00:00Z", {
        projectId: inProject("lamps"),
        hasPendingUserInput: true,
      }),
      shell("Fence stain", "2026-03-02T07:00:00Z", {
        projectId: inProject("gone"),
        runtime: running,
      }),
    ],
    env,
    garden,
    hubOptions,
  );
  expect(board).toEqual([
    { threadId: "Seed order", title: "Seed order", state: "idle" },
    {
      threadId: "Lamp shades",
      title: "Lamp shades",
      state: 'waiting for the user · in project "Garden lamps"',
      project: "Garden lamps",
    },
    {
      threadId: "Door colours",
      title: "Door colours",
      state: 'working now · in project "Paint shop"',
      project: "Paint shop",
    },
    {
      threadId: "Fence stain",
      title: "Fence stain",
      state: "working now · in another project",
      project: "",
    },
  ]);
});

it("leaves out other projects' idle, finished, settled, archived, unlisted and far threads", () => {
  const paint = inProject("paint");
  const board = boardThreads(
    [
      shell("Idle brush", "2026-03-02T09:00:00Z", { projectId: paint }),
      shell("Done brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: { status: "completed" } as EnvironmentThreadShell["runtime"],
      }),
      shell("Settled brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: running,
        settledAt: "2026-03-02T09:30:00Z",
      }),
      shell("Override brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: running,
        settledOverride: "settled",
      }),
      shell("Archived brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: running,
        archivedAt: "2026-03-02T09:30:00Z",
      }),
      shell("Helper brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: running,
        lineage: {
          parentThreadId: ThreadId.make("Idle brush"),
          relationshipToParent: "subagent",
        } as EnvironmentThreadShell["lineage"],
      }),
      shell("Far brush", "2026-03-02T09:00:00Z", {
        projectId: paint,
        runtime: running,
        environmentId: EnvironmentId.make("shed-server"),
      }),
    ],
    env,
    garden,
    hubOptions,
  );
  expect(board).toEqual([]);
});

it("caps the board at 15 project threads and 8 from other projects, newest first", () => {
  const board = boardThreads(
    [
      ...Array.from({ length: 20 }, (_, i) =>
        shell(`Bed ${i}`, `2026-03-01T00:00:${String(i).padStart(2, "0")}Z`),
      ),
      ...Array.from({ length: 12 }, (_, i) =>
        shell(`Brush ${i}`, `2026-03-02T00:00:${String(i).padStart(2, "0")}Z`, {
          projectId: inProject("paint"),
          runtime: running,
        }),
      ),
    ],
    env,
    garden,
    hubOptions,
  );
  expect(board).toHaveLength(23);
  expect(board.filter((t) => t.project === undefined)).toHaveLength(15);
  expect(board.filter((t) => t.project !== undefined).map((t) => t.title)).toEqual(
    Array.from({ length: 8 }, (_, i) => `Brush ${11 - i}`),
  );
});

it("keeps an older waiting thread from another project when 9 are working", () => {
  const paint = inProject("paint");
  const working = Array.from({ length: 9 }, (_, i) =>
    shell(`Brush ${i}`, `2026-03-02T00:00:${String(i).padStart(2, "0")}Z`, {
      projectId: paint,
      runtime: running,
    }),
  );
  const waiting = shell("Old ladder", "2026-01-01T00:00:00Z", {
    projectId: inProject("lamps"),
    hasPendingApprovals: true,
  });
  const titlesOf = (shells: EnvironmentThreadShell[]) =>
    boardThreads(shells, env, garden, hubOptions).map((t) => t.title);
  expect(titlesOf([...working, waiting])).toEqual([
    "Old ladder",
    ...Array.from({ length: 7 }, (_, i) => `Brush ${8 - i}`),
  ]);
  // Not waiting: the older thread is the one cut, and an idle one is never added.
  expect(
    titlesOf([...working, { ...waiting, hasPendingApprovals: false, runtime: running }]),
  ).toEqual(Array.from({ length: 8 }, (_, i) => `Brush ${8 - i}`));
  expect(titlesOf([...working.slice(0, 3), { ...waiting, hasPendingApprovals: false }])).toEqual([
    "Brush 2",
    "Brush 1",
    "Brush 0",
  ]);
});

it("a normal call shows only its own project, even when another project is busy", () => {
  const shells = [
    shell("Seed order", "2026-03-02T10:00:00Z"),
    shell("Rain gauge", "2026-03-02T08:00:00Z", { runtime: running }),
    shell("Bird bath", "2026-03-02T07:00:00Z", { hasPendingUserInput: true }),
    shell("Door colours", "2026-03-02T09:00:00Z", {
      projectId: inProject("paint"),
      runtime: running,
    }),
    shell("Lamp shades", "2026-03-02T09:00:00Z", {
      projectId: inProject("lamps"),
      hasPendingApprovals: true,
    }),
  ];
  for (const options of [{}, { crossProject: false, projectTitle: titles }]) {
    expect(boardThreads(shells, env, garden, options).map((t) => t.title)).toEqual([
      "Bird bath",
      "Rain gauge",
      "Seed order",
    ]);
  }
  expect(boardThreads(shells, env, garden, hubOptions).map((t) => t.title)).toEqual([
    "Bird bath",
    "Rain gauge",
    "Seed order",
    "Lamp shades",
    "Door colours",
  ]);
});

it("only the saved, sent Everything thread makes a hub call", () => {
  const call = scopeThreadRef(env, ThreadId.make("hub"));
  const saved = { environmentId: env, threadId: ThreadId.make("hub") };
  expect(isHubCall(call, everythingRefOf(saved))).toBe(true);
  // Nothing saved, a draft not sent yet, or another thread: a normal call.
  expect(everythingRefOf(null)).toBeNull();
  expect(
    everythingRefOf({ ...saved, draftId: "draft-hub" } as Parameters<typeof everythingRefOf>[0]),
  ).toBeNull();
  expect(isHubCall(call, null)).toBe(false);
  expect(isHubCall(call, scopeThreadRef(env, ThreadId.make("shed")))).toBe(false);
  expect(isHubCall(call, scopeThreadRef(EnvironmentId.make("shed-server"), call.threadId))).toBe(
    false,
  );
});

it("a hub call names any open thread by part of its title, never a settled one", () => {
  const paint = inProject("paint");
  const lead = shell("🌿 Garden lamps lead", "2026-03-01T09:00:00Z", { projectId: paint });
  const shells = [
    shell("Seed order", "2026-03-02T10:00:00Z"),
    lead,
    shell("Fence stain", "2026-03-01T09:00:00Z", {
      projectId: paint,
      settledAt: "2026-03-01T10:00:00Z",
    }),
    shell("Shed paint", "2026-03-01T09:00:00Z", { projectId: paint, settledOverride: "settled" }),
    shell("Roof tiles", "2026-03-01T09:00:00Z", {
      projectId: paint,
      archivedAt: "2026-03-01T10:00:00Z",
    }),
  ];
  expect(hubThreadNamed(shells, env, "Garden lamps lead")).toEqual({
    threadId: lead.id,
    title: "🌿 Garden lamps lead",
  });
  expect(hubThreadNamed(shells, env, "Fence stain")).toBeUndefined();
  expect(hubThreadNamed(shells, env, "Shed paint")).toBeUndefined();
  expect(hubThreadNamed(shells, env, "Roof tiles")).toBeUndefined();
  expect(hubThreadNamed(shells, EnvironmentId.make("shed-server"), "Garden lamps lead")).toBe(
    undefined,
  );
  const twin = shell("Garden lamps lead", "2026-03-01T08:00:00Z", {
    projectId: inProject("lamps"),
  });
  expect(hubThreadNamed([...shells, twin], env, "lamps lead")).toBe("unclear");
});

type Card = NonNullable<EnvironmentThreadShell["source"]["pendingRuntimeRequest"]>;
/** A thread's open card as the server sends it: a blocking question unless told otherwise. */
const card = (over: Partial<Omit<Card, "id">> & { readonly id?: string } = {}) => ({
  pendingRuntimeRequest: {
    kind: "user_input",
    createdAt: DateTime.makeUnsafe("2026-03-02T07:00:00Z"),
    blocking: true,
    ...over,
    id: over.id ?? "request-1",
  } as Card,
});
const noCard = { pendingRuntimeRequest: null };

it("steers a stop note even while the thread waits for approval or input", () => {
  const busy = {
    runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    source: noCard,
  };
  for (const shell of [
    busy,
    { ...busy, hasPendingApprovals: true, source: card({ kind: "permission" }) },
    { ...busy, hasPendingUserInput: true, source: card() },
  ]) {
    expect(sendPlan(shell, true).dispatchMode).toBe("steer");
  }
});

describe("hard and soft steer", () => {
  const run = (status: string) =>
    ({ runId: "run-3", status }) as EnvironmentThreadShell["latestRun"];
  const latestRun = run("completed");
  const running = { status: "running" } as EnvironmentThreadShell["runtime"];
  const waiting = { status: "waiting" } as EnvironmentThreadShell["runtime"];
  const idle = {
    runtime: null,
    latestRun,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    source: noCard,
  };
  const busy = { ...idle, runtime: running, latestRun: run("running") };
  // A turn blocked on a question: its run waits, with a blocking card open.
  const question = {
    ...idle,
    runtime: waiting,
    latestRun: run("waiting"),
    hasPendingUserInput: true,
    source: card(),
  } as const;
  const approval = {
    ...question,
    hasPendingApprovals: true,
    hasPendingUserInput: false,
    source: card({ kind: "permission" }),
  };

  it("stops a thread blocked on a question and sends the words as its new input", () => {
    // The same run goes on after a restart, so the watch never waits for a later run.
    expect(sendPlan(question)).toEqual({ dispatchMode: "restart", baselineRunId: null });
    // A server that predates the flag: an open question still counts as blocking.
    expect(sendPlan({ ...question, source: card({ blocking: undefined }) }).dispatchMode).toBe(
      "restart",
    );
  });

  it("never stops a thread for a card that does not block its turn", () => {
    // A Codex async question: the run keeps working, so the words queue behind it, as before.
    const asyncAsk = { ...busy, hasPendingUserInput: true, source: card({ blocking: false }) };
    expect(sendPlan(asyncAsk)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
    // An async card left by a finished run: a plain send, watched past the old run.
    const leftOver = { ...idle, hasPendingUserInput: true, source: card({ blocking: false }) };
    expect(sendPlan(leftOver)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
    // A background wait only the user can finish has no card to drop.
    const userWait = { ...idle, hasPendingUserInput: true };
    expect(sendPlan(userWait)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
    // A secret or link card waits for the user's own entry: it is kept, never dropped.
    const secret = { ...question, source: card({ userOnly: true }) };
    expect(sendPlan(secret)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
  });

  it("leaves an approval card alone unless the user said hard steer", () => {
    expect(sendPlan(approval)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
    expect(sendPlan(approval, false, "soft").dispatchMode).toBe("queue");
    expect(sendPlan(approval, false, "hard")).toEqual({
      dispatchMode: "restart",
      baselineRunId: null,
    });
  });

  it("soft steers a running thread and sends normally to an idle one", () => {
    expect(sendPlan(busy).dispatchMode).toBe("steer");
    expect(sendPlan(idle)).toEqual({ dispatchMode: "queue", baselineRunId: "run-3" });
    // Nothing runs, so a spoken word has nothing to stop or join.
    expect(sendPlan(idle, false, "hard").dispatchMode).toBe("queue");
    expect(sendPlan(idle, false, "soft").dispatchMode).toBe("queue");
  });

  it("lets the spoken word win over the thread's state", () => {
    expect(sendPlan(busy, false, "hard")).toEqual({ dispatchMode: "restart", baselineRunId: null });
    // Soft on a question: the words wait behind it, as before this change.
    expect(sendPlan(question, false, "soft")).toEqual({
      dispatchMode: "queue",
      baselineRunId: "run-3",
    });
    // Hard with no live run: the server starts a new run, so the old run's reply is not news.
    const leftOver = { ...idle, hasPendingUserInput: true, source: card({ blocking: false }) };
    expect(sendPlan(leftOver, false, "hard")).toEqual({
      dispatchMode: "restart",
      baselineRunId: "run-3",
    });
  });

  it("keeps a stop note a plain steer, whatever word or card", () => {
    for (const shell of [busy, question, approval]) {
      expect(sendPlan(shell, true).dispatchMode).toBe("steer");
      expect(sendPlan(shell, true, "hard").dispatchMode).toBe("steer");
      expect(sendPlan(shell, true, "soft").dispatchMode).toBe("steer");
    }
  });
});

it("after a hard steer, waits out the dropped card and the run's last waiting moment", () => {
  const at = (status: string, source: ReturnType<typeof card> | typeof noCard) => ({
    runtime: { status } as EnvironmentThreadShell["runtime"],
    source,
  });
  // The dropped card is still open, or just went while the run still says waiting.
  expect(isDroppedWait(at("waiting", card()), "request-1")).toBe(true);
  expect(isDroppedWait(at("waiting", noCard), "request-1")).toBe(true);
  // The run moved on, or the new words brought a new card: that is the new turn's own news.
  expect(isDroppedWait(at("running", noCard), "request-1")).toBe(false);
  expect(isDroppedWait(at("waiting", card({ id: "request-2" })), "request-1")).toBe(false);
  // A hard steer into a running turn had no card: its first wait is new.
  expect(isDroppedWait(at("waiting", card()), null)).toBe(false);
});

it("names a question card a question, and every other card a wait for the user's click", () => {
  const plain = { hasPendingApprovals: false, hasPendingUserInput: true };
  expect(waitKind({ ...plain, source: card() })).toBe("question");
  expect(waitKind({ ...plain, source: card({ blocking: false }) })).toBe("question");
  expect(waitKind({ ...plain, source: card({ userOnly: true }) })).toBe("approval");
  expect(waitKind({ ...plain, source: noCard })).toBe("approval");
  expect(
    waitKind({
      hasPendingApprovals: true,
      hasPendingUserInput: false,
      source: card({ kind: "permission" }),
    }),
  ).toBe("approval");
});

it("steers words into a busy thread's running turn and queues them in an idle one", () => {
  const latestRun = { runId: "run-7" } as EnvironmentThreadShell["latestRun"];
  const idle = {
    runtime: null,
    latestRun,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    source: noCard,
  };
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

const CALL_START = Date.parse("2026-03-02T14:00:00Z");
const msg = (
  id: string,
  text: string,
  minute: number,
  extra: Partial<Parameters<typeof typedSince>[0][number]> = {},
) => ({
  id: MessageId.make(id),
  role: "user" as const,
  text,
  createdBy: "user" as const,
  createdAt: DateTime.makeUnsafe(CALL_START + minute * 60_000),
  ...extra,
});

it("shows what the user typed in the call's thread during the call, as plain text", () => {
  const typed = typedSince(
    [
      msg("before", "Water the ferns", -1),
      msg("during", `Move the {open "Kite club"} lamps\n\n${BRIEF_VOICE_TEXT_HINT}`, 2),
    ],
    CALL_START,
    new Set(),
  );
  // Typed before the call: left out. Braces and the call's own note: stripped.
  expect(typed).toEqual([{ text: 'Move the open "Kite club" lamps', atMs: CALL_START + 120_000 }]);
});

it("never shows the helper's own messages, spoken turns, agents or tasks as typed", () => {
  const typed = typedSince(
    [
      msg("brief", '[Voice call request R1: "lamp list"]\nDo only this request.', 1),
      msg("look", `${SECOND_LOOK_HEADER}\nHeard at 9:15 AM`, 2),
      msg("relayed", "Ask the kite club about the wind", 3),
      msg("spoken", "Paint the shed\n\n[Voice call context: what was said.\nUser: hi]", 4),
      msg("agent", "Report from the weather thread", 5, { createdBy: "agent" }),
      msg("sent", "Note from another thread", 6, { senderThreadId: ThreadId.make("weather") }),
      msg("assistant", "The lamps are on.", 7, { role: "assistant" }),
      msg("typed", "Also the bird bath", 8),
    ],
    CALL_START,
    new Set(["relayed"]),
  );
  expect(typed.map((t) => t.text)).toEqual(["Also the bird bath"]);
});

it("keeps the last 3 typed messages, each cut to 300 characters", () => {
  const typed = typedSince(
    [
      msg("a", "First note", 1),
      msg("b", "Second note", 2),
      msg("c", "Third note", 3),
      msg("d", "lamp ".repeat(100), 4),
    ],
    CALL_START,
    new Set(),
  );
  expect(typed.map((t) => t.text.slice(0, 11))).toEqual([
    "Second note",
    "Third note",
    "lamp lamp l",
  ]);
  expect(typed.at(-1)?.text).toHaveLength(300);
  expect(typed.at(-1)?.text.endsWith("…")).toBe(true);
  expect(typedSince([msg("e", "Short", 1)], CALL_START, new Set())[0]?.text).toBe("Short");
});

it("names the screen by title only, and whether T3 is in front", () => {
  const threadRef = scopeThreadRef(env, ThreadId.make("kites"));
  expect(
    screenNow({
      kind: "thread",
      threadRef,
      title: "Kite {club}",
      helper: false,
      since: 1,
      visible: true,
    }),
  ).toEqual({ title: "Kite club", front: true });
  expect(
    screenNow({
      kind: "thread",
      threadRef,
      title: "Kite club",
      helper: false,
      since: 1,
      visible: false,
    }),
  ).toEqual({ title: "Kite club", front: false });
  expect(screenNow({ kind: "none", since: 1, visible: true })).toEqual({
    title: null,
    front: true,
  });
  expect(screenNow(null)).toBeNull();
});
