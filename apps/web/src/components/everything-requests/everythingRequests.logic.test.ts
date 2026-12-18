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
  everythingSnoozed,
  needsThreadCount,
  tasksBadgeCount,
  waitingCardForTask,
  type RequestCard,
} from "./everythingRequests.logic";

const env = EnvironmentId.make("env");
const everything = { environmentId: env, threadId: ThreadId.make("everything") };
const at = (second: number) => DateTime.makeUnsafe(second * 1000);
/** Every environment's clock, read at `second`; questions below are asked at second 10. */
const clockAt =
  (second: number, offsets: Record<string, number> = {}) =>
  (environmentId: string) =>
    (second + (offsets[environmentId] ?? 0)) * 1000;
const early = clockAt(60);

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
      ],
      everything,
      early,
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.owner])).toEqual([
      ["question", null],
      ["command", null],
    ]);
  });

  it("holds a helper's question its coordinator could answer, idle or not, and names its owner", () => {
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
        shell("busy", null, { source: { status: "running", latestRunRequestedAt: at(20) } }),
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
      early,
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.owner?.title ?? null])).toEqual([
      ["approval", "Thread busy"],
      ["user-only", "Thread busy"],
      // Two levels down, it still names the listed thread at the top.
      ["deep", "Thread idle"],
      ["orphan", null],
    ]);
  });

  it("shows every question from Everything's helpers while the leads above them are busy", () => {
    const busy = { status: "running", latestRunRequestedAt: at(20) } as const;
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
      early,
    );
    expect(threads.map((thread) => [thread.ref.threadId, thread.owner?.title ?? null])).toEqual([
      ["direct", "Thread everything"],
      ["two-down", "Thread everything"],
      ["on-boat", "Thread everything"],
      ["lost-chain", null],
    ]);
  });
});

describe("a helper's question its lead has not answered in two minutes", () => {
  const helper = (asking = true) =>
    shell("helper", asking ? "user_input" : null, {
      parent: "lead",
      source: { status: "running" },
    });
  const lead = (source: Partial<OrchestrationV2ThreadShell>) => shell("lead", null, { source });
  const shown = (
    leadSource: Partial<OrchestrationV2ThreadShell>,
    clock: ReturnType<typeof clockAt>,
    asking = true,
  ) =>
    everythingRequestThreads([lead(leadSource), helper(asking)], everything, clock).map(
      (thread) => thread.ref.threadId,
    );
  // Shaped as the server sends them. A wake run takes the earlier work's start as its
  // activity start (`wakeWorkStartedAt`), and only `latestRunStartedAt` is its own.
  const wakeQueued = {
    status: "queued",
    activityRunStatus: "running",
    activityRunStartedAt: at(5),
    latestRunRequestedAt: at(11),
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
  } as const;
  const wakeLive = {
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: at(5),
    latestRunRequestedAt: at(11),
    latestRunStartedAt: at(40),
    latestRunCompletedAt: null,
  } as const;
  const wakeEnded = {
    status: "completed",
    activityRunStatus: null,
    activityRunStartedAt: null,
    latestRunRequestedAt: at(11),
    latestRunStartedAt: at(40),
    latestRunCompletedAt: at(100),
  } as const;

  it("replays a lead that starts and stops: hidden for two minutes, then shown until answered", () => {
    const run = (start: number) => ({ ...wakeLive, latestRunStartedAt: at(start) });
    const ended = (start: number, end: number) => ({
      ...wakeEnded,
      latestRunStartedAt: at(start),
      latestRunCompletedAt: at(end),
    });
    // Asked at second 10; the lead works 10-26, 29-46 and 71-80, idle in between.
    const steps: ReadonlyArray<[Partial<OrchestrationV2ThreadShell>, number, boolean]> = [
      [wakeQueued, 10, false],
      [run(10), 20, false],
      [ended(10, 26), 27, false],
      [run(29), 30, false],
      [ended(29, 46), 50, false],
      [run(71), 75, false],
      [ended(71, 80), 129, false],
      [ended(71, 80), 130, true],
      [run(140), 145, true],
      [ended(140, 150), 160, true],
      [run(200), 240, true],
    ];
    for (const [state, second, visible] of steps) {
      expect(shown(state, clockAt(second))).toEqual(visible ? ["helper"] : []);
    }
    expect(shown(ended(200, 250), clockAt(260), false)).toEqual([]);
  });

  it("does not wait for a lead that can no longer answer", () => {
    const archived = { ...lead(wakeEnded), archivedAt: "2026-12-15T00:00:00.000Z" };
    const ask = (shells: ReadonlyArray<ReturnType<typeof shell>>, second: number) =>
      everythingRequestThreads(shells, everything, clockAt(second)).map((t) => t.ref.threadId);
    expect(ask([archived, helper()], 70)).toEqual([]);
    expect(ask([archived, helper()], 130)).toEqual(["helper"]);
    // A lead that is gone from the list never holds the question.
    expect(ask([helper()], 20)).toEqual(["helper"]);
  });

  it("shows it from two minutes on, whatever the lead's runs do, until it is answered", () => {
    const steps: ReadonlyArray<[Partial<OrchestrationV2ThreadShell>, number]> = [
      [wakeQueued, 130],
      [wakeLive, 140],
      [wakeEnded, 150],
      // A second wake, again carrying the earlier work's start.
      [{ ...wakeLive, latestRunRequestedAt: at(150), latestRunStartedAt: at(155) }, 160],
      // The user's message queued behind that wake.
      [{ ...wakeQueued, latestRunRequestedAt: at(165) }, 170],
      [
        {
          ...wakeLive,
          activityRunStartedAt: at(180),
          latestRunRequestedAt: at(165),
          latestRunStartedAt: at(180),
        },
        190,
      ],
      [{ ...wakeEnded, latestRunRequestedAt: at(165), latestRunStartedAt: at(180) }, 200],
    ];
    for (const [state, second] of steps) {
      expect(shown(state, clockAt(second))).toEqual(["helper"]);
    }
    expect(shown(wakeLive, clockAt(210), false)).toEqual([]);
  });

  it("ages a question by the clock of the environment that asked it", () => {
    const boat = EnvironmentId.make("boat");
    const onBoat = (thread: ReturnType<typeof shell>) => ({ ...thread, environmentId: boat });
    const threads = (clock: ReturnType<typeof clockAt>) =>
      everythingRequestThreads([onBoat(lead(wakeLive)), onBoat(helper())], everything, clock).map(
        (thread) => thread.ref.threadId,
      );
    // Asked at Boat's second 10. Boat runs five minutes ahead: 2.5 minutes later this
    // window reads second -140, and Boat reads 160.
    expect(threads(clockAt(-140, { boat: 300 }))).toEqual(["helper"]);
    // Boat runs five minutes behind: one minute later this window reads 370, Boat 70.
    expect(threads(clockAt(370, { boat: -300 }))).toEqual([]);
  });
});

describe("everythingRequestCards", () => {
  const owner = { ref: { environmentId: env, threadId: ThreadId.make("lead") }, title: "Lead" };
  it("lists every approval and each thread's oldest question, oldest request first", () => {
    const threads = [
      {
        ref: { environmentId: env, threadId: ThreadId.make("a") },
        title: "A",
        owner,
        snoozedUntil: null,
      },
      {
        ref: { environmentId: env, threadId: ThreadId.make("b") },
        title: "B",
        owner: null,
        snoozedUntil: null,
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
      ["B", "approval", "2026-12-15T10:00:00Z", null],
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
        snoozedUntil: null,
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
      early,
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

describe("a snoozed thread that waits for the user", () => {
  const iso = (second: number) => new Date(second * 1000).toISOString();
  // Asked at second 10, snoozed at 20 until 600.
  const snoozed = <T extends ReturnType<typeof shell>>(thread: T, until = 600) => ({
    ...thread,
    snoozedAt: iso(20),
    snoozedUntil: iso(until),
  });
  const helper = () =>
    shell("helper", "user_input", { parent: "lead", source: { status: "running" } });
  const lead = shell("lead", null, { source: { status: "running" } });
  const wakes = (shells: ReadonlyArray<ReturnType<typeof shell>>, second: number) =>
    everythingRequestThreads(shells, everything, clockAt(second)).map((thread) => [
      thread.ref.threadId,
      thread.snoozedUntil,
    ]);

  it("stays asleep with its open question, and comes back at its time", () => {
    // A question asked while the thread still runs, as Claude asks, stays asleep too.
    const asleep = snoozed(helper());
    expect(wakes([lead, asleep], 300)).toEqual([["helper", iso(600)]]);
    expect(wakes([lead, asleep], 600)).toEqual([["helper", null]]);
  });

  it("is not brought back by the two-minute rule, only by a new question", () => {
    // Long past two minutes, the snooze still holds.
    expect(wakes([lead, snoozed(helper())], 500)).toEqual([["helper", iso(600)]]);
    const askedAgain = snoozed(helper());
    const newQuestion = {
      ...askedAgain,
      source: {
        ...askedAgain.source,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request-again"),
          kind: "user_input",
          createdAt: at(30),
        } as never,
      },
    };
    expect(wakes([lead, newQuestion], 300)).toEqual([["helper", null]]);
  });

  it("lists snoozed needs once per thread, soonest back first", () => {
    const plan = snoozed(shell("plan", null, { source: { hasActionableProposedPlan: true } }), 900);
    const threads = everythingRequestThreads(
      [lead, snoozed(helper()), shell("awake", "user_input")],
      everything,
      clockAt(300),
    );
    const notices = everythingRequestNotices([plan], everything, clockAt(300));
    expect(
      everythingSnoozed(threads, notices).map((need) => [need.thread.threadId, need.snoozedUntil]),
    ).toEqual([
      ["helper", iso(600)],
      ["plan", iso(900)],
    ]);
  });
});

describe("needsThreadCount", () => {
  const ref = (id: string, environmentId = env) => ({
    environmentId,
    threadId: ThreadId.make(id),
  });
  const decision = (key: string, ownerThread: ReturnType<typeof ref> | null) => ({
    key,
    ownerThread,
  });

  it("counts each thread that needs the user once, however many cards it has", () => {
    const waits = [{ thread: ref("lamps") }, { thread: ref("lamps") }, { thread: ref("garden") }];
    // A decision from a thread that already asks adds nothing; one from a new thread adds one.
    expect(
      needsThreadCount(waits, [decision("d1", ref("lamps")), decision("d2", ref("weather"))]),
    ).toBe(3);
  });

  it("keeps threads apart that share an id on two machines, and counts loose decisions alone", () => {
    const other = EnvironmentId.make("other");
    expect(needsThreadCount([{ thread: ref("lamps") }, { thread: ref("lamps", other) }], [])).toBe(
      2,
    );
    expect(needsThreadCount([], [decision("d1", null), decision("d2", null)])).toBe(2);
    expect(needsThreadCount([], [])).toBe(0);
  });
});

describe("tasksBadgeCount", () => {
  const ref = (id: string) => ({ environmentId: env, threadId: ThreadId.make(id) });

  it("counts a thread waiting on two approvals once, like Needs you", () => {
    const cards = [{ thread: ref("lamps") }, { thread: ref("lamps") }];
    const needs = { count: cards.length, threads: needsThreadCount(cards, []) };
    expect(needs.count).toBe(2);
    expect(tasksBadgeCount(needs)).toBe(1);
  });

  it("counts two waiting threads as two", () => {
    const cards = [{ thread: ref("lamps") }, { thread: ref("lamps") }, { thread: ref("garden") }];
    expect(tasksBadgeCount({ threads: needsThreadCount(cards, []) })).toBe(2);
  });

  it("shows no badge when nothing waits, or for a broken negative count", () => {
    expect(tasksBadgeCount({ threads: needsThreadCount([], []) })).toBeNull();
    expect(tasksBadgeCount({ threads: 0 })).toBeNull();
    expect(tasksBadgeCount({ threads: -1 })).toBeNull();
  });
});

describe("waitingCardForTask", () => {
  const ref = (id: string, environmentId = env) => ({
    environmentId,
    threadId: ThreadId.make(id),
  });
  const questionCard = (thread: ReturnType<typeof ref>): RequestCard => ({
    kind: "question",
    thread,
    title: "Garden path",
    owner: null,
    input: {
      requestId: RuntimeRequestId.make("req-1"),
      createdAt: "2026-12-18T12:00:00.000Z",
      questions: [],
      responseCapability: "live",
      dismissible: false,
    },
  });

  it("matches an active workflow decision card or request card by thread and returns null for non-card tasks", () => {
    const decision = { key: "wf-1", ownerThread: ref("shed") };
    const looseDecision = { key: "wf-2", ownerThread: null };
    const req = questionCard(ref("porch"));
    const needs = { cards: [req], workflowDecisions: { active: [decision, looseDecision] } };

    expect(waitingCardForTask(ref("shed"), needs)).toEqual({ kind: "workflow", card: decision });
    expect(waitingCardForTask(ref("porch"), needs)).toEqual({ kind: "request", card: req });
    expect(waitingCardForTask(ref("greenhouse"), needs)).toBeNull();
    expect(waitingCardForTask(ref("shed", EnvironmentId.make("remote")), needs)).toBeNull();
  });
});
