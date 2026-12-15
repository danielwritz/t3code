import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { everythingRequestCards, everythingRequestThreads } from "./everythingRequests.logic";

const env = EnvironmentId.make("env");
const everything = { environmentId: env, threadId: ThreadId.make("everything") };

type Shells = Parameters<typeof everythingRequestThreads>[0];
type Details = Parameters<typeof everythingRequestCards>[1];

function shell(id: string, kind: string | null, extra: { archived?: boolean } = {}) {
  return {
    environmentId: env,
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    archivedAt: extra.archived ? "2026-12-15T00:00:00.000Z" : null,
    deletedAt: null,
    source: { pendingRuntimeRequest: kind === null ? null : { kind } },
  } as unknown as Shells[number];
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
    expect(threads.map((thread) => [thread.ref.threadId, thread.child])).toEqual([
      ["question", false],
      ["command", false],
      ["child", true],
    ]);
  });
});

describe("everythingRequestCards", () => {
  it("skips a child's approvals but keeps its question, oldest request first", () => {
    const threads = [
      { ref: { environmentId: env, threadId: ThreadId.make("a") }, title: "A", child: false },
      { ref: { environmentId: env, threadId: ThreadId.make("b") }, title: "B", child: true },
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
      ]),
    ).toEqual([
      ["B", "question", "2026-12-15T10:01:00Z"],
      ["A", "approval", "2026-12-15T10:03:00Z"],
    ]);
  });

  it("shows nothing for a thread whose details have not loaded", () => {
    const threads = [
      { ref: { environmentId: env, threadId: ThreadId.make("a") }, title: "A", child: false },
    ];
    expect(everythingRequestCards(threads, [null])).toEqual([]);
  });
});
