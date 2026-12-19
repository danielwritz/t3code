import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { beforeEach, afterEach, describe, expect, it } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  __setClientSettingsForTests,
  __resetClientSettingsPersistenceForTests,
} from "~/hooks/useSettings";
import { canReopenView, useClosedViewStore } from "~/closedViewStore";
import { makeThreadFixture } from "~/test-fixtures";
import {
  migratePersistedRightPanelState,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { taskOwnerTag } from "./duetFreshTask.logic";
import { backToDuetTasks, openDuetTask } from "./DuetTasksContext";
import {
  canSettleTaskShell,
  deriveDuetTasks,
  deriveEverythingTasks,
  familyOwners,
  familyLimit,
  extractDuetPreviewCard,
  resolveTaskView,
  userSentence,
  worthKnowingLine,
} from "./duetTasksPanel.logic";
import { countMarks, groupWorkMap, overdueDay } from "./duetWorkMap.logic";

function setDuet(duetWorkspaceEnabled: boolean) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, duetWorkspaceEnabled });
}
beforeEach(() => setDuet(true));
afterEach(() => __resetClientSettingsPersistenceForTests());

const parent = ThreadId.make("parent");
const at = (second: number) => DateTime.makeUnsafe(second * 1000);
const lineage = {
  rootThreadId: parent,
  parentThreadId: parent,
  relationshipToParent: "fork",
} as const;
function child(
  title: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    ...makeThreadFixture({ id: ThreadId.make(title), title, lineage }).source,
    status: "completed",
    ...overrides,
  };
}
const assistant = (text: string) => ({
  role: "assistant" as const,
  text,
  id: MessageId.make("answer"),
  updatedAt: at(1),
});
const agent: OrchestrationV2Subagent = {
  id: NodeId.make("agent"),
  threadId: parent,
  runId: null,
  parentNodeId: NodeId.make("root"),
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: child("child").providerInstanceId,
  providerThreadId: null,
  childThreadId: ThreadId.make("child"),
  nativeTaskRef: null,
  prompt: "Review",
  title: "Worker",
  model: null,
  status: "running",
  result: null,
  startedAt: at(1),
  completedAt: null,
  updatedAt: at(2),
};
const base = { currentThreadId: parent, projection: null, shells: [], relationships: [] };

describe("Duet tasks", () => {
  it("merges child forks and side chats once with the projected agent and its descendants", () => {
    const worker = child("child", {
      status: "running",
      lineage: { ...lineage, relationshipToParent: "subagent" },
    });
    const nested = child("nested", {
      createdBy: "agent",
      lineage: { ...worker.lineage, parentThreadId: worker.id },
    });
    const side = child("side", { lineage: { ...lineage, sideChat: true } });
    const { important, resolved } = deriveDuetTasks({
      ...base,
      projection: { runs: [], subagents: [agent] },
      shells: [worker, nested],
      relationships: [
        worker,
        side,
        child("fork"),
        child("unrelated", { lineage: { ...lineage, parentThreadId: side.id } }),
      ],
    });
    expect(important.map((t) => t.title).sort()).toEqual(["child", "fork", "side"]);
    // A finished subagent of the worker has nothing to review.
    expect(resolved.map((t) => t.title)).toEqual(["nested"]);
    expect(important.find((t) => t.title === "child")?.stop).toEqual({
      kind: "subagent",
      input: { threadId: parent, subagentId: agent.id },
    });
  });

  it("drops hidden and deleted children, including projected duplicates and empty side chats", () => {
    const deleted = child("child", { deletedAt: at(3) });
    expect(
      deriveDuetTasks({
        ...base,
        projection: { runs: [], subagents: [agent] },
        shells: [deleted],
        relationships: [
          deleted,
          child("hidden"),
          child("draft", { status: "idle", lineage: { ...lineage, sideChat: true } }),
        ],
        isThreadHidden: (id) => id === "hidden",
      }),
    ).toEqual({ important: [], resolved: [] });
  });

  it("keeps active requests ahead of review, and only offers safe actions", () => {
    const { important } = deriveDuetTasks({
      ...base,
      relationships: [
        child("busy", { status: "running" }),
        child("done"),
        child("queued", { status: "queued" }),
        child("question", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("q"),
            kind: "user_input",
            createdAt: at(1),
          },
        }),
        child("failed", { status: "failed" }),
        child("waiting", { status: "waiting" }),
      ],
    });
    expect(important.map((t) => [t.title, t.state, t.canSettle, t.stop?.kind])).toEqual([
      ["question", "needs_input", false, undefined],
      ["failed", "needs_input", true, undefined],
      ["waiting", "needs_input", false, undefined],
      ["done", "ready", true, undefined],
      ["busy", "working", false, "thread"],
      ["queued", "working", false, undefined],
    ]);
    // A failed run asks nothing, so its row says Failed rather than Needs input.
    expect(important.filter((t) => t.failed).map((t) => t.title)).toEqual(["failed"]);
  });

  it("offers Settle on an open task only once its thread is done and settled nowhere", () => {
    expect(
      [
        null,
        child("done"),
        child("busy", { status: "running" }),
        child("waiting", { status: "waiting" }),
        child("settled", { settledAt: at(1) }),
        child("awaiting", {
          pendingBackgroundTasks: [{ taskId: "sleep", kind: "command", awaited: true }],
        }),
        child("awaited monitor", {
          pendingBackgroundTasks: [{ taskId: "watch", kind: "monitor", awaited: true }],
        }),
      ].map((shell) => canSettleTaskShell(shell)),
    ).toEqual([false, true, false, false, false, false, false]);
  });

  it("filters both lists by title without resurrecting resolved work", () => {
    const { important, resolved } = deriveDuetTasks({
      ...base,
      query: "  MaIl ",
      relationships: [
        child("check mail"),
        child("other"),
        child("MAIL sent", { settledAt: at(3) }),
        child("Mail archive", { archivedAt: at(4) }),
        child("mail stopped", { status: "cancelled" }),
        child("not shown", { settledAt: at(5) }),
      ],
    });
    expect(important.map((t) => t.title)).toEqual(["check mail"]);
    expect(resolved.map((t) => [t.title, t.canReopen])).toEqual([
      ["MAIL sent", true],
      ["Mail archive", false],
      ["mail stopped", false],
    ]);
  });

  it("shows one card on the newest finished task with assistant output, never a user prompt", () => {
    const { important, resolved } = deriveDuetTasks({
      ...base,
      relationships: [
        child("older", { latestRunCompletedAt: at(2), latestVisibleMessage: assistant("old") }),
        child("newer", { latestRunCompletedAt: at(3), latestVisibleMessage: assistant("new") }),
        child("prompt", {
          latestRunCompletedAt: at(1),
          latestVisibleMessage: { ...assistant("private"), role: "user" },
        }),
        child("failed", { status: "failed", latestVisibleMessage: assistant("error") }),
        child("settled", { settledAt: at(5), latestVisibleMessage: assistant("done") }),
      ],
    });
    expect([...important, ...resolved].flatMap((task) => task.preview ?? [])).toEqual([
      { heading: "newer", lines: ["new"] },
    ]);
  });

  it("keeps linked results separate from local threads with the same id", () => {
    const remoteChild = {
      environmentId: EnvironmentId.make("boat"),
      threadId: ThreadId.make("child"),
      label: "Boat",
      title: "Linked task",
    };
    const remote = {
      ...agent,
      remoteChild,
      childThreadId: null,
      status: "completed" as const,
      result: "Finished",
    };
    const { important, resolved } = deriveDuetTasks({
      ...base,
      relationships: [child("child", { status: "running" })],
      projection: { runs: [], subagents: [remote] },
    });
    expect(important.map((task) => task.key)).toEqual(["thread:child"]);
    // Its result went back to the agent that asked, so it waits in Resolved, still openable.
    const linked = resolved.find((task) => task.remote)!;
    expect(linked).toMatchObject({
      remote: remoteChild,
      title: "Linked task",
      state: "resolved",
      canSettle: false,
      canReopen: false,
    });
    const host = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("everything"));
    useRightPanelStore.getState().open(host, "tasks");
    openDuetTask(host, linked);
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host),
    ).toMatchObject({
      kind: "linked-thread",
      viaEnvironmentId: host.environmentId,
      ...remoteChild,
    });
    backToDuetTasks(host);
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, host)?.kind,
    ).toBe("tasks");
  });

  it("cleans markdown and clips long content to three lines", () => {
    const card = extractDuetPreviewCard(
      "Report",
      "# **Brief**\n- [Orders](https://example.org)\n> `Next`\n" + "a".repeat(80) + "\nextra",
    );
    expect(card).toEqual({ heading: "Brief", lines: ["Orders", "Next", "a".repeat(41) + "…"] });
    expect(extractDuetPreviewCard("Report", "---\n\n```")).toBeNull();
  });

  it("reads only a first line the lead wrote for the user", () => {
    expect(userSentence("**For the user:** The lamps are fixed.\nDetails")).toBe(
      "The lamps are fixed.",
    );
    expect(userSentence("\n# for the USER : Garden beds are ready")).toBe("Garden beds are ready");
    expect(userSentence("Done.\nFor the user: The weather page works.")).toBeNull();
    expect(userSentence("For the user:  ")).toBeNull();
    expect(userSentence(`For the user: ${"a".repeat(300)}`)).toBe("a".repeat(239) + "…");
  });

  it("says Finished for a job it cannot read, and nothing for a job that wrote no line", () => {
    const line = (update: "done" | "failed" | "report", sentence: string | null, away = false) =>
      worthKnowingLine({ update }, sentence, away)?.kind ?? null;
    expect(line("report", null)).toBeNull();
    expect(line("report", null, true)).toBe("finished");
    expect(line("report", "Lamps")).toBe("sentence");
    expect(line("failed", "Lamps")).toBe("failed");
    expect(line("done", null)).toBe("finished");
  });
});

it("keeps hidden tabs through switch changes, editing visible tabs and reopening history", () => {
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("saved-tasks"));
  const store = useRightPanelStore.getState();
  const read = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  store.open(ref, "tasks");
  store.setMaximized(ref, true);
  const saved = read();
  setDuet(false);
  expect(read()).toMatchObject({ isOpen: false, surfaces: [], activeSurfaceId: null });
  expect(read().maximized).toBeUndefined();
  expect(read()).toBe(read());
  setDuet(true);
  expect(read()).toBe(saved);
  store.open(ref, "files");
  store.activateSurface(ref, "tasks");
  setDuet(false);
  expect(read()).toMatchObject({
    isOpen: true,
    surfaces: [{ kind: "files" }],
    activeSurfaceId: "files",
  });
  store.closeSurface(ref, "files");
  expect(read().isOpen).toBe(false);
  store.toggleVisibility(ref);
  expect(read()).toMatchObject({ isOpen: true, activeSurfaceId: null, surfaces: [] });
  setDuet(true);
  expect(read().surfaces).toEqual([{ kind: "tasks", id: "tasks" }]);
  store.closeSurface(ref, "tasks");
  const entries = useClosedViewStore.getState().entries;
  expect(entries.filter((entry) => canReopenView(entry, false))[0]).toMatchObject({
    surface: { kind: "files" },
  });
  expect(entries.filter((entry) => canReopenView(entry, true))[0]).toMatchObject({
    surface: { kind: "tasks" },
  });
});

it("restores Tasks beside existing tabs, keeps the active tab when the panel closes and reopens", async () => {
  const ref = scopeThreadRef(EnvironmentId.make("local"), parent);
  const store = useRightPanelStore.getState();
  const read = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  store.open(ref, "files");
  const { storage, name, version } = useRightPanelStore.persist.getOptions();
  const previous = await storage!.getItem(name!);
  expect(version).not.toBe(17);
  await storage!.setItem(name!, { ...previous!, version: 17 });
  await useRightPanelStore.persist.rehydrate();
  expect(read().activeSurfaceId).toBe("files");
  store.open(ref, "tasks");
  expect(
    store.openProactive(
      ref,
      { kind: "subagents", key: "worker" },
      store.getUserActionRevision(ref),
      true,
    ),
  ).toBe(false);
  const persisted = await storage!.getItem(name!);
  useRightPanelStore.setState({ byThreadKey: {} });
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(read()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "tasks",
    surfaces: [{ kind: "files" }, { kind: "tasks" }],
  });
  expect(
    selectThreadRightPanelState(migratePersistedRightPanelState(persisted!.state).byThreadKey, ref),
  ).toEqual(read());
  store.close(ref);
  expect(read().isOpen).toBe(false);
  store.open(ref, "tasks");
  expect(read().surfaces).toHaveLength(2);
  expect(read().isOpen).toBe(true);
  store.closeSurface(ref, "tasks");
  const closed = useClosedViewStore.persist.getOptions();
  const saved = await closed.storage!.getItem(closed.name!);
  await closed.storage!.setItem(closed.name!, { ...saved!, version: 3 });
  await useClosedViewStore.persist.rehydrate();
  expect(useClosedViewStore.getState().entries[0]).toMatchObject({ surface: { kind: "tasks" } });
});

it("reserves the one read for the top local Ready row even if its answer is blank", () => {
  const relationships = [
    child("first", { latestRunCompletedAt: at(9) }),
    child("other", { latestRunCompletedAt: at(8), latestVisibleMessage: assistant("older") }),
    child("third", { latestRunCompletedAt: at(7) }),
  ];
  const { important } = deriveDuetTasks({ ...base, relationships });
  expect(important.filter((t) => t.readPreview).map((t) => t.title)).toEqual(["first"]);
  expect(important.every((t) => !t.preview)).toBe(true);
  expect(
    deriveDuetTasks({ ...base, relationships, query: "third" }).important[0]?.readPreview,
  ).toBe(true);
  expect(extractDuetPreviewCard("first", "   ")).toBeNull();
});

describe("Finished helpers", () => {
  const helper = (title: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
    child(title, {
      createdBy: "agent",
      lineage: { ...lineage, relationshipToParent: "subagent" },
      ...overrides,
    });
  const pr = (state: "open" | "merged") => ({
    host: "github.com",
    repository: "o/r",
    number: 7,
    url: "https://github.com/o/r/pull/7",
    source: "agent" as const,
    linkedAt: "2026-12-14T00:00:00.000Z",
    snapshot: { state } as never,
    stack: null,
  });
  const derive = (relationships: OrchestrationV2ThreadShell[]) =>
    deriveDuetTasks({
      ...base,
      relationships: relationships.map((s) => ({
        ...s,
        lineage: { ...s.lineage, sideChat: s.lineage.sideChat ?? true },
      })),
    });
  const states = ({ important, resolved }: ReturnType<typeof derive>) =>
    Object.fromEntries([...important, ...resolved].map((t) => [t.title, t.state]));

  it("moves a finished helper to Resolved, openable but with no Settle or Reopen", () => {
    const shells = [
      helper("subagent"),
      child("agent side chat", { createdBy: "agent" }),
      helper("merged PR", { pullRequests: [pr("merged")] }),
    ];
    const { important, resolved } = derive(shells);
    expect(important).toEqual([]);
    expect(resolved.map((t) => [t.title, t.canSettle, t.canReopen, t.threadId])).toEqual(
      shells.map((s) => [s.title, false, false, s.id]),
    );
    // The header Settle follows the row.
    expect(shells.map((shell) => canSettleTaskShell(shell))).toEqual([false, false, false]);
  });

  it("resolves a finished helper that holds an open PR, and asks the user about a plan", () => {
    expect(
      states(
        derive([
          helper("open PR", { pullRequests: [pr("open")] }),
          helper("branch PR", {
            branchPullRequest: { ...pr("open"), projectId: child("x").projectId },
          }),
          helper("plan", { hasActionableProposedPlan: true }),
          helper("guests", { pendingGuestMessageCount: 1 }),
        ]),
      ),
    ).toEqual({
      "open PR": "resolved",
      "branch PR": "resolved",
      plan: "needs_input",
      guests: "needs_input",
    });
    expect(canSettleTaskShell(helper("open PR", { pullRequests: [pr("open")] }))).toBe(false);
    expect(canSettleTaskShell(helper("plan", { hasActionableProposedPlan: true }))).toBe(true);
  });

  it("keeps a helper waiting on a question or approval in Needs input", () => {
    const request = { id: RuntimeRequestId.make("q"), createdAt: at(1) };
    expect(
      states(
        derive([
          helper("question", { pendingRuntimeRequest: { ...request, kind: "user_input" } }),
          helper("approval", { pendingRuntimeRequest: { ...request, kind: "approval" } as never }),
          helper("failed", { status: "failed" }),
        ]),
      ),
    ).toEqual({ question: "needs_input", approval: "needs_input", failed: "needs_input" });
  });

  it("leaves a finished side chat the user started ready, with Settle", () => {
    const { important } = derive([child("mine", { createdBy: "user" })]);
    expect(important.map((t) => [t.title, t.state, t.canSettle])).toEqual([
      ["mine", "ready", true],
    ]);
  });

  it("keeps a fresh user task Working then Ready while a finished helper resolves", () => {
    const fresh = makeThreadFixture({ id: ThreadId.make("fresh"), title: "Fresh" });
    const source: OrchestrationV2ThreadShell = {
      ...fresh.source,
      tags: [taskOwnerTag(parent)],
      status: "completed",
    };
    const tasks = (task: OrchestrationV2ThreadShell) =>
      deriveDuetTasks({
        ...base,
        relationships: [
          task,
          helper("worker"),
          child("mine", { createdBy: "user", lineage: { ...lineage, sideChat: true } }),
        ],
      });
    expect(states(tasks({ ...source, runningSubagentCount: 1 }))).toEqual({
      Fresh: "working",
      worker: "resolved",
      mine: "ready",
    });
    expect(tasks(source).important.find((task) => task.threadId === fresh.id)).toMatchObject({
      state: "ready",
      canSettle: true,
    });
    const other = taskOwnerTag(ThreadId.make("other"));
    expect(states(tasks({ ...source, tags: [other] }))).toEqual({
      worker: "resolved",
      mine: "ready",
    });
    const root = makeThreadFixture({ id: parent });
    const owner = scopeThreadRef(root.environmentId, parent);
    const queue = deriveEverythingTasks([root, { ...fresh, source }], null, "");
    expect(queue.important).toMatchObject([
      { threadId: fresh.id, state: "ready", context: { owner } },
    ]);
    expect(queue.updates.map((task) => [task.threadId, task.update])).toEqual([[fresh.id, "done"]]);
    expect(queue.tiles.map((tile) => [tile.task.threadId, tile.task.mark])).toEqual([
      [parent, "done"],
      [fresh.id, "done"],
    ]);
  });

  it("shows Working while an idle turn still runs subagents, commands or waits on a child", () => {
    const shells = [
      child("subagent", {
        pendingBackgroundTasks: [{ taskId: "a", kind: "subagent" }],
      }),
      child("command", {
        pendingBackgroundTasks: [{ taskId: "sleep", kind: "command" }],
      }),
      helper("counted", { runningSubagentCount: 1 }),
      child("child wait", { blockedOnThreadWait: true }),
    ];
    expect(states(derive(shells))).toEqual({
      subagent: "working",
      command: "working",
      counted: "working",
      "child wait": "working",
    });
    // Settling stops an unawaited command, so only that one may settle while it reads Working.
    expect(shells.map((shell) => canSettleTaskShell(shell))).toEqual([false, true, false, false]);
    const rows = derive(shells).important;
    expect(rows.find((t) => t.title === "command")).toMatchObject({
      canSettle: true,
      stop: { kind: "thread" },
    });
  });

  it("resolves a finished subagent with no thread of its own", () => {
    const done = {
      ...agent,
      childThreadId: null,
      status: "completed" as const,
      completedAt: at(3),
    };
    const { important, resolved } = deriveDuetTasks({
      ...base,
      projection: { runs: [], subagents: [done] },
    });
    expect([important.length, resolved.map((t) => t.title)]).toEqual([0, ["Worker"]]);
    const mine = { ...done, createdBy: "user" as const };
    expect(
      deriveDuetTasks({ ...base, projection: { runs: [], subagents: [mine] } }).important[0]?.state,
    ).toBe("ready");
  });

  it("keeps a finished subagent the user started Ready with Settle in every list", () => {
    const shell = child("mine", {
      lineage: { ...lineage, relationshipToParent: "subagent" },
      latestRunCompletedAt: at(3),
    });
    const mine = {
      ...agent,
      createdBy: "user" as const,
      childThreadId: shell.id,
      status: "completed" as const,
      completedAt: at(3),
    };
    const fromParent = deriveDuetTasks({
      ...base,
      projection: { runs: [], subagents: [mine] },
      shells: [shell],
    }).important;
    const listed = {
      ...makeThreadFixture({ id: shell.id, title: "mine", lineage: shell.lineage }),
      source: shell,
    };
    const owner = makeThreadFixture({ id: parent, title: "Operations" });
    const fromEverything = deriveEverythingTasks([owner, listed], null, "").important;
    expect([...fromParent, ...fromEverything].map((t) => [t.state, t.canSettle])).toEqual([
      ["ready", true],
      ["ready", true],
    ]);
    expect(canSettleTaskShell(shell)).toBe(true);
  });
});

describe("Everything queue", () => {
  const root = makeThreadFixture({ id: parent, title: "Operations" });
  const remoteEnv = EnvironmentId.make("other");
  const owner = scopeThreadRef(root.environmentId, parent);
  const worker = {
    ...makeThreadFixture({
      id: ThreadId.make("worker"),
      title: "Check",
      lineage: { ...lineage, relationshipToParent: "subagent" },
    }),
    source: child("Check"),
  };
  const side = {
    ...makeThreadFixture({
      id: ThreadId.make("side"),
      title: "Orders",
      lineage: { ...lineage, sideChat: true },
    }),
    source: child("Orders"),
  };
  const remote = {
    ...makeThreadFixture({ environmentId: remoteEnv, id: worker.id, title: "Remote" }),
    delegatedFrom: { ...owner, title: root.title },
    source: child("Remote"),
  };
  it("opens another parent's Ready card and linked row in Everything and goes directly back to Tasks", () => {
    const host = scopeThreadRef(owner.environmentId, ThreadId.make("everything"));
    const ready = {
      ...worker,
      source: child("Check", {
        latestVisibleMessage: assistant("Done"),
        latestRunCompletedAt: at(9),
      }),
    };
    const { important } = deriveEverythingTasks([root, ready, remote], host, "");
    const active = (ref = host) =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);
    const panel = useRightPanelStore.getState();
    panel.open(owner, "files");
    panel.open(host, "tasks");
    const card = important.find((task) => task.preview)!;
    expect(card.context?.owner).toEqual(owner);
    openDuetTask(host, card);
    expect(active()).toMatchObject({ kind: "thread", threadId: worker.id });
    backToDuetTasks(host);
    expect(active()?.kind).toBe("tasks");

    openDuetTask(
      host,
      important.find((task) => task.context?.ref.environmentId === remoteEnv)!,
    );
    expect(active()).toMatchObject({
      kind: "linked-thread",
      viaEnvironmentId: host.environmentId,
      environmentId: remoteEnv,
      threadId: remote.id,
      title: "Remote",
    });
    backToDuetTasks(host);
    expect(active()?.kind).toBe("tasks");
    expect(active(owner)?.kind).toBe("files");
  });
  it("walks to the listed owner, excludes forks, drafts and workflow steps, and scopes identical ids", () => {
    const nested = { ...worker, lineage: { ...worker.lineage, parentThreadId: side.id } };
    const fork = makeThreadFixture({ id: ThreadId.make("fork"), lineage });
    const workflow = {
      ...worker,
      id: ThreadId.make("step"),
      lineage: { ...worker.lineage, workflowStep: true },
    };
    const draft = makeThreadFixture({ id: ThreadId.make("draft"), lineage: side.lineage });
    const { important } = deriveEverythingTasks(
      [root, fork, draft, workflow, side, nested, remote],
      owner,
      "",
    );
    expect(important.map((t) => t.title).sort()).toEqual(["Check", "Orders", "Remote"]);
    expect(new Set(important.map((t) => t.key)).size).toBe(3);
    expect(important.every((t) => t.context?.ownerTitle === "Everything")).toBe(true);
    expect(important.find((t) => t.context?.remote)?.readPreview).toBeUndefined();
    expect(important.filter((t) => t.readPreview)).toHaveLength(1);
  });
  it("skips settled owners, keeps resolved children, and searches owner names", () => {
    expect(
      deriveEverythingTasks(
        [{ ...root, settledAt: root.createdAt }, worker, side, remote],
        null,
        "",
      ).important,
    ).toHaveLength(0);
    const done = { ...worker, source: child("Check", { settledAt: at(12) }) };
    expect(deriveEverythingTasks([root, done], null, "oper").resolved[0]?.canReopen).toBe(true);
    expect(deriveEverythingTasks([root, side], null, "unmatched").important).toHaveLength(0);
  });
  const helperOf = (
    title: string,
    source: Partial<OrchestrationV2ThreadShell> = {},
    parentThreadId = parent,
  ) => {
    const helperLineage = { ...lineage, relationshipToParent: "subagent" as const, parentThreadId };
    return {
      ...makeThreadFixture({ id: ThreadId.make(title), title, lineage: helperLineage }),
      source: child(title, { createdBy: "agent", lineage: helperLineage, ...source }),
    };
  };
  const added = (title: string, source: Partial<OrchestrationV2ThreadShell> = {}) => {
    const task = makeThreadFixture({ id: ThreadId.make(title), title });
    return {
      ...task,
      source: {
        ...task.source,
        tags: [taskOwnerTag(parent)],
        status: "completed" as const,
        ...source,
      },
    };
  };

  it("folds helpers under their owner, and tells the user only what they started", () => {
    const builder = helperOf("Builder", { status: "running" });
    const marked = {
      ...helperOf("Marked"),
      latestRun: { status: "completed", completedAt: "2026-12-15T10:00:01.000Z" } as never,
      lastVisitedAt: "2026-12-15T10:00:00.000Z",
    };
    const { important, jobs, resolved, tiles, updates } = deriveEverythingTasks(
      [
        root,
        builder,
        helperOf("Reviewer", { status: "running" }, builder.id),
        helperOf("Asking", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("q"),
            kind: "user_input",
            createdAt: at(1),
          },
        }),
        helperOf("Finished", { pullRequests: [] }),
        marked,
        added("Mine"),
        added("Broken", { status: "failed" }),
      ],
      null,
      "",
    );
    // Every thread stays reachable in the full list.
    expect([...important, ...resolved]).toHaveLength(7);
    expect(updates.map((task) => [task.title, task.update]).sort()).toEqual([
      ["Broken", "failed"],
      ["Mine", "done"],
    ]);
    // The owner and each thread the user added are tiles; helpers at work sit inside the owner's.
    expect(tiles.map((tile) => [tile.task.title, tile.task.mark]).sort()).toEqual([
      ["Broken", "failed"],
      ["Mine", "done"],
      ["Operations", "done"],
    ]);
    const tile = tiles.find((entry) => entry.task.title === "Operations")!;
    const helpers = tile.helpers;
    const titles = helpers.map((task) => task.title);
    expect(Object.fromEntries(helpers.map((task) => [task.title, task.mark]))).toEqual({
      Asking: "needs",
      Builder: "working",
      Reviewer: "working",
    });
    expect(countMarks(tiles)).toEqual({
      needs: 1,
      failed: 1,
      working: 2,
      waiting: 0,
      unknown: 0,
      done: 2,
    });
    // Done switched off: the owner stays while a helper inside it still shows.
    const shown = groupWorkMap(tiles, new Set(["done"])).flatMap((section) => section.tiles);
    expect(shown.map((entry) => entry.task.title)).toEqual(["Broken", "Operations"]);
    // A helper's helper sits right under it, and knows the chain back to the owner.
    expect(titles.indexOf("Reviewer")).toBe(titles.indexOf("Builder") + 1);
    expect(helpers.find((task) => task.title === "Reviewer")?.context?.trail).toEqual([
      helpers.find((task) => task.title === "Builder")?.key,
    ]);
    expect(helpers.find((task) => task.title === "Builder")?.context?.trail).toEqual([]);
    // A message any of them sends finds this job's row.
    for (const helper of helpers) expect(jobs.get(helper.key)).toBe(tile.task.key);
  });

  it("gives a task the user started its own job, with the helpers it runs inside", () => {
    const mine = added("Mine", { runningSubagentCount: 1 });
    const { tiles, updates } = deriveEverythingTasks(
      [root, mine, helperOf("Worker", { status: "running" }, mine.id)],
      owner,
      "",
    );
    expect(updates).toEqual([]);
    // Its turn ended while its helper runs: it waits, and says on what.
    expect(tiles).toMatchObject([
      {
        task: {
          threadId: mine.id,
          state: "working",
          mark: "waiting",
          line: { kind: "waits", helpers: 1, job: null },
        },
        helpers: [{ title: "Worker", mark: "working" }],
      },
    ]);
  });

  it("shows a thread the user stopped as Stopped, and keeps a stopped helper out of its tile", () => {
    const mine = added("Mine", { status: "interrupted" });
    const { tiles } = deriveEverythingTasks(
      [root, mine, helperOf("Worker", { status: "interrupted" }, mine.id)],
      owner,
      "",
    );
    expect(tiles).toMatchObject([
      { task: { threadId: mine.id, mark: "failed", failed: false }, helpers: [] },
    ]);
    // A top-level thread an agent launched has no owner tag, and says Stopped as well.
    const base = makeThreadFixture({ id: ThreadId.make("Launched"), title: "Launched" });
    const launched = {
      ...base,
      source: { ...base.source, createdBy: "agent" as const, status: "interrupted" as const },
    };
    const agentMade = deriveEverythingTasks([root, launched], owner, "").tiles;
    expect(agentMade).toMatchObject([{ task: { threadId: launched.id, mark: "failed" } }]);
  });

  it("gives no tile to a finished or stopped direct helper of Everything, yet keeps every other", () => {
    const base = makeThreadFixture({ id: ThreadId.make("Launched"), title: "Launched" });
    const launched = {
      ...base,
      source: { ...base.source, createdBy: "agent" as const, status: "cancelled" as const },
    };
    const { tiles, important, resolved } = deriveEverythingTasks(
      [
        root,
        helperOf("Lamps", { status: "interrupted" }),
        helperOf("Garden", { status: "cancelled" }),
        // Finished or rolled back: Everything reports its result, so no Done tile either.
        helperOf("Weather"),
        helperOf("Library", { status: "rolled_back" }),
        // Not finished: a failed helper says Stopped, and one that asks or works keeps its tile.
        helperOf("Broken", { status: "failed" }),
        helperOf("Shelves", {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("q"),
            kind: "user_input",
            createdAt: at(1),
          },
        }),
        helperOf("Lights", { status: "running" }),
        // Not helpers: work the user started and a top-level launched thread keep Stopped tiles.
        added("Mine", { status: "interrupted" }),
        launched,
      ],
      owner,
      "",
    );
    const shown = tiles.map((tile) => [tile.task.title, tile.task.mark, tile.task.failed]);
    expect(shown.sort()).toEqual([
      ["Broken", "failed", true],
      ["Launched", "failed", false],
      ["Lights", "working", false],
      ["Mine", "failed", false],
      ["Shelves", "needs", false],
    ]);
    // The finished and stopped helpers stay reachable in the lists.
    const listed = [...important, ...resolved].map((task) => task.title);
    expect(listed).toEqual(expect.arrayContaining(["Lamps", "Garden", "Weather", "Library"]));
  });

  it("keeps Done tiles for finished work that is not a direct helper of Everything", () => {
    const base = makeThreadFixture({ id: ThreadId.make("Launched"), title: "Launched" });
    // A top-level thread an agent launched: no parent and no owner tag, so its own job.
    const launched = { ...base, source: { ...base.source, createdBy: "agent" as const } };
    const other = makeThreadFixture({ id: ThreadId.make("Garden"), title: "Garden" });
    const { tiles } = deriveEverythingTasks(
      [root, launched, added("Mine"), other, helperOf("Weather", {}, other.id)],
      owner,
      "",
    );
    const shown = tiles.map((tile) => [tile.task.title, tile.task.mark, tile.helpers.length]);
    // A finished helper of another thread never had a tile: it is not added to its owner's either.
    expect(shown.sort()).toEqual([
      ["Garden", "done", 0],
      ["Launched", "done", 0],
      ["Mine", "done", 0],
    ]);
  });

  it("lets a stopped side chat settle from its tile, and no other stopped thread", () => {
    const side = (title: string, source: Partial<OrchestrationV2ThreadShell> = {}) => {
      const sideLineage = { ...lineage, sideChat: true };
      return {
        ...makeThreadFixture({ id: ThreadId.make(title), title, lineage: sideLineage }),
        source: child(title, { lineage: sideLineage, status: "interrupted", ...source }),
      };
    };
    const plainFork = (title: string) => ({
      ...makeThreadFixture({ id: ThreadId.make(title), title, lineage }),
      source: child(title, { status: "cancelled" }),
    });
    const top = makeThreadFixture({ id: ThreadId.make("Top"), title: "Top" });
    const { tiles } = deriveEverythingTasks(
      [
        root,
        side("Lamps"),
        side("Garden", { status: "cancelled" }),
        // A stopped side chat that still waits on an answer is held, as the server holds it.
        side("Weather", {
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("q"),
            kind: "user_input",
            createdAt: at(1),
          },
        }),
        // Not stopped: a finished side chat settles as any Done tile does.
        side("Library", { status: "completed" }),
        // Not side chats: a plain fork and a top-level thread the sidebar lists keep no Settle.
        plainFork("Shelves"),
        { ...top, source: { ...top.source, status: "interrupted" as const } },
        added("Mine", { status: "interrupted" }),
      ],
      owner,
      "",
    );
    const byTitle = Object.fromEntries(
      tiles.map((tile) => [tile.task.title, [tile.task.mark, tile.task.canSettle]]),
    );
    expect(byTitle).toEqual({
      Lamps: ["failed", true],
      Garden: ["failed", true],
      Weather: ["failed", false],
      Library: ["done", true],
      Shelves: ["failed", false],
      Top: ["failed", false],
      Mine: ["failed", false],
    });
    // Settled, it leaves the map.
    const settled = { ...side("Lamps"), settledAt: "2026-12-15T10:00:00.000Z" };
    expect(deriveEverythingTasks([root, settled], owner, "").tiles).toEqual([]);
  });

  it("keeps Pending Approval for an offline thread that waits on an approval, as the sidebar does", () => {
    const request = (kind: "command" | "user_input" | "auth_refresh") => ({
      id: RuntimeRequestId.make(kind),
      kind,
      createdAt: at(1),
    });
    const offline = (title: string, source: Partial<OrchestrationV2ThreadShell> = {}) => ({
      ...added(title, { status: "running", ...source }),
      connectionPhase: "offline" as const,
      runtime: { status: "running" } as never,
    });
    const { tiles } = deriveEverythingTasks(
      [
        root,
        offline("Lamps", { pendingRuntimeRequest: request("command") }),
        // Not an approval: a question, a sign-in, or plain work stay not known while offline.
        offline("Garden", { pendingRuntimeRequest: request("user_input") }),
        offline("Weather", { pendingRuntimeRequest: request("auth_refresh") }),
        offline("Library"),
        // Online, an approval keeps its usual line.
        added("Shelves", { status: "running", pendingRuntimeRequest: request("command") }),
      ],
      owner,
      "",
    );
    const byTitle = Object.fromEntries(tiles.map((tile) => [tile.task.title, tile.task]));
    expect(byTitle.Lamps).toMatchObject({
      mark: "needs",
      line: { kind: "asks", text: "Pending Approval" },
    });
    expect(byTitle.Garden).toMatchObject({ mark: "unknown", line: null });
    expect(byTitle.Weather).toMatchObject({ mark: "unknown", line: null });
    expect(byTitle.Library).toMatchObject({ mark: "unknown", line: null });
    expect(byTitle.Shelves).toMatchObject({ mark: "needs", line: { kind: "asks", text: null } });
  });

  it("tells the user only about Everything's own jobs, unseen, and folds each job to one row", () => {
    const everything = owner;
    const ended = (status: string, lastVisitedAt?: string) => ({
      latestRun: { status, completedAt: "2026-12-15T10:00:01.000Z" } as never,
      ...(lastVisitedAt ? { lastVisitedAt } : {}),
    });
    const run = RunId.make("lamps-run");
    const builder = helperOf("Builder", { status: "running" });
    const library = makeThreadFixture({ id: ThreadId.make("library"), title: "Library" });
    const { tiles, updates } = deriveEverythingTasks(
      [
        root,
        { ...helperOf("Lamps", { latestRunId: run }), ...ended("completed") },
        { ...helperOf("Garden"), ...ended("completed", "2026-12-15T10:00:02.000Z") },
        { ...helperOf("Weather", { status: "failed" }), ...ended("failed") },
        builder,
        helperOf("Checker", { status: "running" }, builder.id),
        { ...helperOf("Reviewer", {}, builder.id), ...ended("completed") },
        library,
        { ...helperOf("Shelves", {}, library.id), ...ended("completed") },
        added("Mine"),
        added("Broken", { status: "failed" }),
      ],
      everything,
      "",
    );
    const told = updates.map((task) => [task.title, task.update, !!task.clearsOnRead]);
    expect(told.sort()).toEqual([
      ["Broken", "failed", false],
      ["Lamps", "report", true],
      ["Mine", "done", false],
      ["Weather", "failed", true],
    ]);
    expect(updates.find((task) => task.title === "Lamps")?.runId).toBe(run);
    // A thread nobody launched from here is a tile too, and Everything itself is not.
    expect(tiles.map((tile) => tile.task.title)).toContain("Library");
    expect(tiles.map((tile) => tile.task.title)).not.toContain("Operations");
    const open = tiles.filter((tile) => tile.task.mark === "working");
    expect(open).toMatchObject([{ task: { title: "Builder" }, helpers: [{ title: "Checker" }] }]);
  });

  it("prioritizes the latest forty eligible family reads", () => {
    const roots = Array.from({ length: 44 }, (_, i) => ({
      ...root,
      id: ThreadId.make(String(i)),
      updatedAt: new Date(i * 1000).toISOString(),
    }));
    const first = familyOwners([...roots, remote, worker, side]).slice(0, familyLimit);
    expect(first).toHaveLength(40);
    expect(first[0]?.id).toBe("43");
    expect(first.at(-1)?.id).toBe("4");
  });
});

describe("Overdue scheduled runs", () => {
  const now = new Date(2026, 11, 17, 21, 0).getTime();
  const local = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).toISOString();
  it("gives a date only to a run due on a day before today", () => {
    expect(overdueDay(local(16, 23), now)).toBe(true);
    expect(overdueDay(local(1, 9), now)).toBe(true);
    // Earlier today, later today, and tomorrow keep the clock time alone.
    expect(overdueDay(local(17, 0), now)).toBe(false);
    expect(overdueDay(local(17, 22), now)).toBe(false);
    expect(overdueDay(local(18, 8), now)).toBe(false);
  });
});

describe("resolveTaskView", () => {
  it("offers Needs you in another thread only while something waits", () => {
    expect(resolveTaskView("main", { all: false, needs: 2 })).toEqual({
      view: "main",
      needsTab: true,
    });
    expect(resolveTaskView("main", { all: false, needs: 0 })).toEqual({
      view: "main",
      needsTab: false,
    });
  });

  it("keeps Needs you open after its last card is answered", () => {
    expect(resolveTaskView("needs", { all: false, needs: 0 })).toEqual({
      view: "needs",
      needsTab: true,
    });
  });

  it("falls back to the thread's list where Needs you has no tab", () => {
    expect(resolveTaskView("needs", { all: true, needs: null })).toEqual({
      view: "main",
      needsTab: false,
    });
    expect(resolveTaskView("all", { all: false, needs: 3 })).toEqual({
      view: "main",
      needsTab: true,
    });
  });
});
