import {
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "~/test-fixtures";
import {
  everythingRequestCards,
  everythingRequestNotices,
  everythingRequestThreads,
} from "./everythingRequests.logic";

const env = EnvironmentId.make("env");
const everything = { environmentId: env, threadId: ThreadId.make("everything") };
const at = (second: number) => DateTime.makeUnsafe(second * 1000);

type Details = Parameters<typeof everythingRequestCards>[1];

function shell(
  id: string,
  kind: string | null,
  extra: {
    archived?: boolean;
    parent?: string;
    source?: Partial<OrchestrationV2ThreadShell>;
  } = {},
) {
  const threadId = ThreadId.make(id);
  const lineage =
    extra.parent === undefined
      ? { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null }
      : {
          rootThreadId: ThreadId.make(extra.parent),
          parentThreadId: ThreadId.make(extra.parent),
          relationshipToParent: "subagent" as const,
        };
  const thread = makeThreadFixture({
    environmentId: env,
    id: threadId,
    title: `Thread ${id}`,
    lineage,
    archivedAt: extra.archived ? "2026-12-15T00:00:00.000Z" : null,
  });
  const request =
    kind === null
      ? null
      : ({ id: RuntimeRequestId.make(`request-${id}`), kind, createdAt: at(10) } as never);
  return {
    ...thread,
    source: { ...thread.source, lineage, pendingRuntimeRequest: request, ...extra.source },
  };
}

const approval = (createdAt: string) => ({ requestId: `a-${createdAt}`, createdAt });
const question = (createdAt: string) => ({ requestId: `q-${createdAt}`, createdAt });

describe("everythingRequestThreads", () => {
  it("keeps threads with a request card and drops Everything, archived and card-less waits", () => {
    const threads = everythingRequestThreads(
      [
        shell("everything", "user_input"),
        shell("question", "user_input"),
        shell("command", "command_execution_approval"),
        shell("auth", "auth_refresh"),
        shell("tool", "dynamic_tool_call"),
        shell("waits-on-action", null),
        shell("archived", "user_input", { archived: true }),
        shell("child", "command_execution_approval"),
      ],
      everything,
      [{ environmentId: env, id: ThreadId.make("child") }],
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.child, thread.owner])).toEqual([
      ["question", false, null],
      ["command", false, null],
      ["child", true, null],
    ]);
  });

  it("leaves a helper's question to a coordinator at work or about to wake, and names its owner", () => {
    const asks = (id: string, parent: string, kind = "user_input", userOnly = false) =>
      shell(id, kind, {
        parent,
        source: {
          status: "running",
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make(`request-${id}`),
            kind,
            createdAt: at(10),
            ...(userOnly ? { userOnly: true } : {}),
          } as never,
        },
      });
    const threads = everythingRequestThreads(
      [
        // Its last run was requested after the question and ended without an answer.
        shell("idle", null, { source: { latestRunRequestedAt: at(20) } }),
        // At work since before the question, with the wake for it queued behind that run.
        shell("busy", null, {
          source: { status: "running", activityRunStartedAt: at(5), latestRunRequestedAt: at(20) },
        }),
        // No run since the question: the server is about to wake it.
        shell("waking", null, { source: { latestRunRequestedAt: at(5) } }),
        asks("needs-user", "idle"),
        asks("lead-answers", "busy"),
        asks("lead-wakes", "waking"),
        asks("approval", "busy", "command_execution_approval"),
        asks("user-only", "busy", "user_input", true),
        asks("deep", "needs-user", "command_execution_approval"),
        asks("orphan", "gone"),
      ],
      everything,
      [],
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.owner?.title ?? null])).toEqual([
      ["needs-user", "Thread idle"],
      ["approval", "Thread busy"],
      ["user-only", "Thread busy"],
      // Two levels down, it still names the listed thread at the top.
      ["deep", "Thread idle"],
      ["orphan", null],
    ]);
  });

  it("shows every question from Everything's helpers while the leads above them are busy", () => {
    const busy = {
      status: "running",
      activityRunStartedAt: at(5),
      latestRunRequestedAt: at(20),
    } as const;
    const helper = (
      id: string,
      parent: string,
      root: string,
      asks: boolean,
      environmentId = env,
    ) => {
      const lineage = {
        rootThreadId: ThreadId.make(root),
        parentThreadId: ThreadId.make(parent),
        relationshipToParent: "subagent" as const,
      };
      const thread = shell(id, asks ? "user_input" : null, { source: busy });
      return { ...thread, environmentId, lineage, source: { ...thread.source, lineage } };
    };
    const boat = EnvironmentId.make("boat");
    const linked = shell("linked", null, { source: busy });
    const fork = shell("fork", null, { source: busy });
    const forkLineage = {
      rootThreadId: ThreadId.make("everything"),
      parentThreadId: ThreadId.make("everything"),
      relationshipToParent: "fork" as const,
    };
    const threads = everythingRequestThreads(
      [
        shell("everything", null, { source: busy }),
        shell("lead", null, { source: busy }),
        { ...fork, lineage: forkLineage, source: { ...fork.source, lineage: forkLineage } },
        {
          ...linked,
          environmentId: boat,
          delegatedFrom: { environmentId: env, threadId: everything.threadId, title: "Everything" },
        },
        helper("direct", "everything", "everything", true),
        helper("middle", "everything", "everything", false),
        helper("two-down", "middle", "everything", true),
        helper("on-boat", "linked", "linked", true, boat),
        // Its parent is listed but the chain above it is lost: only the recorded root is left.
        helper("lost-middle", "vanished", "everything", false),
        helper("lost-chain", "lost-middle", "everything", true),
        helper("other-lead", "lead", "lead", true),
        // A fork keeps Everything's root, yet it is its own lead.
        helper("fork-helper", "fork", "everything", true),
      ],
      everything,
      [],
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.owner?.title ?? null])).toEqual([
      ["direct", "Thread everything"],
      ["two-down", "Thread everything"],
      ["on-boat", "Thread everything"],
      ["lost-chain", null],
    ]);
  });
});

describe("a helper's question once its lead had its turn", () => {
  const lead = (source: Partial<OrchestrationV2ThreadShell>) => shell("lead", null, { source });
  const helper = (asking = true) =>
    shell("helper", asking ? "user_input" : null, {
      parent: "lead",
      source: { status: "running" },
    });
  const shown = (leadSource: Partial<OrchestrationV2ThreadShell>, asking = true) =>
    everythingRequestThreads([lead(leadSource), helper(asking)], everything, []).map((thread) => [
      thread.ref.threadId,
      thread.owner?.title ?? null,
    ]);
  const asked = [["helper", "Thread lead"]];
  const run = (startedAt: number, requestedAt: number) =>
    ({
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: at(startedAt),
      latestRunRequestedAt: at(requestedAt),
    }) as const;
  const ended = (requestedAt: number, completedAt: number) =>
    ({
      status: "completed",
      activityRunStatus: null,
      activityRunStartedAt: null,
      latestRunRequestedAt: at(requestedAt),
      latestRunCompletedAt: at(completedAt),
    }) as const;

  it("holds a question asked during a live run until that run ends, then keeps it", () => {
    // Asked at 10 while the lead's run from 5 goes on; the server queued its wake at 11.
    expect(shown({ ...run(5, 11), status: "queued" })).toEqual([]);
    // That run ended and the wake run started: the lead had its turn.
    expect(shown(run(30, 11))).toEqual(asked);
    expect(shown(ended(11, 40))).toEqual(asked);
  });

  it("keeps the card while the lead's runs start and stop three times", () => {
    const states = [
      run(30, 11),
      ended(11, 40),
      { ...ended(50, 40), status: "queued" as const },
      run(55, 50),
      ended(50, 60),
      run(65, 64),
      ended(64, 70),
    ];
    for (const state of states) expect(shown(state)).toEqual(asked);
  });

  it("clears the card once the question is answered", () => {
    expect(shown(run(55, 50), false)).toEqual([]);
  });
});

describe("everythingRequestCards", () => {
  const owner = { ref: { environmentId: env, threadId: ThreadId.make("lead") }, title: "Lead" };
  it("skips a child's approvals but keeps its question, oldest request first", () => {
    const threads = [
      {
        ref: { environmentId: env, threadId: ThreadId.make("a") },
        title: "A",
        owner,
        child: false,
      },
      {
        ref: { environmentId: env, threadId: ThreadId.make("b") },
        title: "B",
        owner: null,
        child: true,
      },
    ];
    const details = [
      { approvals: [approval("2026-12-15T10:03:00Z")], userInputs: [] },
      {
        approvals: [approval("2026-12-15T10:00:00Z")],
        userInputs: [question("2026-12-15T10:04:00Z"), question("2026-12-15T10:01:00Z")],
      },
    ] as unknown as Details;
    expect(
      everythingRequestCards(threads, details).map((card) => [
        card.title,
        card.kind,
        card.kind === "approval" ? card.approval.createdAt : card.input.createdAt,
        card.owner?.title ?? null,
      ]),
    ).toEqual([
      ["B", "question", "2026-12-15T10:01:00Z", null],
      ["A", "approval", "2026-12-15T10:03:00Z", "Lead"],
    ]);
  });

  it("shows nothing for a thread whose details have not loaded", () => {
    const threads = [
      {
        ref: { environmentId: env, threadId: ThreadId.make("a") },
        title: "A",
        owner: null,
        child: false,
      },
    ];
    expect(everythingRequestCards(threads, [null])).toEqual([]);
  });
});

describe("everythingRequestNotices", () => {
  it("lists waits that have no card, and drops Everything, settled threads and a covered wait", () => {
    const signIn = { taskId: "login", kind: "command" as const, needsUserAction: true as const };
    const notices = everythingRequestNotices(
      [
        shell("everything", null, { source: { hasActionableProposedPlan: true } }),
        shell("plan", null, { source: { hasActionableProposedPlan: true } }),
        shell("old-plan", null, { source: { hasActionableProposedPlan: true, settledAt: at(2) } }),
        shell("guests", null, { source: { pendingGuestMessageCount: 2 } }),
        shell("sign-in", null, {
          parent: "plan",
          source: { pendingBackgroundTasks: [{ ...signIn, description: "Sign in to continue" }] },
        }),
        shell("asked", "user_input", { source: { pendingBackgroundTasks: [signIn] } }),
        shell("quiet", null),
      ],
      everything,
    );
    expect(
      notices.map((notice) => [
        notice.thread.threadId,
        notice.kind,
        notice.detail,
        notice.owner?.title ?? null,
      ]),
    ).toEqual([
      ["plan", "plan", null, null],
      ["guests", "guests", null, null],
      ["sign-in", "action", "Sign in to continue", "Thread plan"],
    ]);
  });
});
