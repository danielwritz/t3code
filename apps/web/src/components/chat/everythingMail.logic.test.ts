import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  everythingMail,
  fromOtherThread,
  landBefore,
  mailLine,
  placeMail,
  splitQueue,
  TAKEN_PER_ROW,
  type Mail,
} from "./everythingMail.logic";

const here = EnvironmentId.make("here");
const away = EnvironmentId.make("away");
const everything = scopeThreadRef(here, ThreadId.make("everything"));
const key = (threadId: string, environmentId = here) =>
  scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(threadId)));

type Sent = Parameters<typeof fromOtherThread>[0] & {};
const user: Sent = { role: "user", createdBy: "user", creationSource: "web" };
const agent = (sender?: string): Sent => ({
  role: "user",
  createdBy: "agent",
  creationSource: "mcp",
  ...(sender ? { senderThreadId: ThreadId.make(sender) } : {}),
});

describe("fromOtherThread", () => {
  it("is a message another thread's agent sent, never the user's or T3's own wake-ups", () => {
    expect(fromOtherThread(agent("lamps"))).toBe(true);
    expect(fromOtherThread(agent())).toBe(true);
    expect(
      fromOtherThread({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        linkedSender: { environmentId: away, threadId: ThreadId.make("rain"), title: "Rain" },
      }),
    ).toBe(true);
    expect(fromOtherThread(user)).toBe(false);
    expect(fromOtherThread(undefined)).toBe(false);
    expect(fromOtherThread({ ...agent("lamps"), notification: "subagentRequest" as never })).toBe(
      false,
    );
    expect(
      fromOtherThread({
        ...agent("lamps"),
        delegatedCompletion: { parentRunId: RunId.make("r"), generation: 1, taskIds: [] } as never,
      }),
    ).toBe(false);
  });
});

describe("splitQueue and its moves", () => {
  const entry = (id: string, message: Sent) => ({ run: { id: RunId.make(id) }, message });
  // The real queue mixes them: the user's, an agent's, the user's, an agent's, the user's.
  const queued = [
    entry("mine-1", user),
    entry("lamps", agent("lamps")),
    entry("mine-2", user),
    entry("garden", agent("garden")),
    entry("mine-3", user),
  ];

  it("leaves every other thread's queue as it is", () => {
    const { own, others } = splitQueue(queued, false);
    expect(own).toBe(queued);
    expect(others).toEqual([]);
  });

  it("in Everything, keeps the user's own rows apart, in queue order", () => {
    const { own, others } = splitQueue(queued, true);
    expect(own.map((item) => item.run.id)).toEqual(["mine-1", "mine-2", "mine-3"]);
    expect(others.map((item) => item.run.id)).toEqual(["lamps", "garden"]);
  });

  it("edit-the-latest and send-next pick the user's own messages", () => {
    const { own } = splitQueue(queued, true);
    // The queue's last entry is the user's here; drop it so an agent's message ends the queue.
    const { own: ownWithAgentLast } = splitQueue(queued.slice(0, 4), true);
    expect(own.at(-1)?.run.id).toBe("mine-3");
    expect(ownWithAgentLast.at(-1)?.run.id).toBe("mine-2");
    expect(splitQueue([entry("lamps", agent("lamps")), ...queued], true).own[0]?.run.id).toBe(
      "mine-1",
    );
  });

  it("moves a row among the user's own rows only", () => {
    const { own } = splitQueue(queued, true);
    // Up from the second own row lands before the first own row.
    expect(landBefore(queued, own, 1, RunId.make("mine-1"))).toBe("mine-1");
    // Down from the first own row past the second: before the third own row.
    expect(landBefore(queued, own, 0, RunId.make("mine-3"))).toBe("mine-3");
    // Down past the last own row lands just after it, not behind every agent message.
    expect(landBefore(queued, own, 1, null)).toBe(null);
    expect(landBefore(queued.slice(0, 4), own.slice(0, 2), 0, null)).toBe("garden");
  });

  it("gives a thread that is not Everything the queue's own answer", () => {
    expect(landBefore(queued, queued, 3, null)).toBe(null);
    expect(landBefore(queued, queued, 0, RunId.make("mine-2"))).toBe("mine-2");
  });
});

describe("mailLine", () => {
  it("drops the sender line and markdown, and keeps the first real line", () => {
    expect(
      mailLine("FROM Lamps (thread-1) · agent message\n\n## **Porch lamp** is fixed\nmore detail"),
    ).toBe("Porch lamp is fixed");
    expect(mailLine('[T3 Code: the agent in T3 thread "x" sent this message.]\n\nRain at 5')).toBe(
      "Rain at 5",
    );
    expect(mailLine("---\n- [Seeds](https://example.com) are in")).toBe("Seeds are in");
    expect(mailLine("a".repeat(200), 20)).toBe(`${"a".repeat(19)}…`);
    expect(mailLine("   \n---")).toBe("");
  });
});

describe("everythingMail", () => {
  const at = (second: number) => DateTime.makeUnsafe(second * 1000);
  let n = 0;
  const message = (sent: Sent, text: string, second: number, runId: string | null) => ({
    ...sent,
    id: MessageId.make(`m${(n += 1)}`),
    runId: runId === null ? null : RunId.make(runId),
    text,
    createdAt: at(second),
  });
  const run = (id: string, status: string, messageId: string, started: boolean) => ({
    id: RunId.make(id),
    status: status as never,
    userMessageId: MessageId.make(messageId),
    startedAt: started ? at(1) : null,
  });

  it("knows which messages wait, which were taken, and drops removed ones", () => {
    n = 0;
    const projection = {
      messages: [
        message(agent("lamps"), "Lamps are on", 1, "r1"), // m1 taken
        message(agent("garden"), "Garden is watered", 3, "r2"), // m2 waiting
        message(agent("weather"), "Removed before it ran", 2, "r3"), // m3 removed
        message(user, "The user's own words", 4, "r4"), // m4 not mail
        message(
          {
            role: "user",
            createdBy: "agent",
            creationSource: "server",
            linkedSender: { environmentId: away, threadId: ThreadId.make("rain"), title: "Rain" },
          },
          "Rain gauge read",
          5,
          "r5",
        ), // m5 waiting, from a linked machine
        message(agent(), "A note with no sender", 6, null), // m6 taken, no run
      ],
      runs: [
        run("r1", "completed", "m1", true),
        run("r2", "queued", "m2", false),
        run("r3", "cancelled", "m3", false),
        run("r4", "queued", "m4", false),
        run("r5", "queued", "m5", false),
      ],
    };
    const titles = new Map([[key("lamps"), "Lamps"]]);
    const mail = everythingMail(projection, everything, (sender) => titles.get(sender) ?? null);
    expect(mail.map((item) => [item.line, item.waiting, item.sender, item.senderTitle])).toEqual([
      ["A note with no sender", false, null, null],
      ["Rain gauge read", true, key("rain", away), "Rain"],
      ["Garden is watered", true, key("garden"), null],
      ["Lamps are on", false, key("lamps"), "Lamps"],
    ]);
  });
});

describe("placeMail", () => {
  let n = 0;
  const mail = (sender: string | null, waiting: boolean): Mail => ({
    id: MessageId.make(`p${(n += 1)}`),
    line: `line ${n}`,
    at: -n,
    waiting,
    sender,
    senderTitle: null,
  });

  it("puts each message in exactly one row, and counts exactly the waiting ones shown", () => {
    n = 0;
    const jobOf = new Map([
      [key("builder"), key("lamps")],
      [key("lamps"), key("lamps")],
      [key("ended"), key("ended-job")],
    ]);
    const rows = new Set([key("lamps")]);
    const all = [
      mail(key("lamps"), true), // the job itself
      mail(key("builder"), true), // its helper
      mail(key("builder"), false),
      mail(key("ended"), true), // a job that is no longer working
      mail(key("stranger"), true), // a thread Tasks does not know
      mail(null, true), // no sender
      mail(key("rain", away), false), // a machine not connected
    ];
    const placed = placeMail(all, jobOf, rows);
    const shown = [...[...placed.byJob.values()].flat(), ...placed.others];
    expect(shown.map((item) => item.id).toSorted()).toEqual(all.map((item) => item.id).toSorted());
    expect(new Set(shown.map((item) => item.id)).size).toBe(shown.length);
    expect(placed.byJob.get(key("lamps"))?.map((item) => item.id)).toEqual(["p1", "p2", "p3"]);
    expect(placed.others.map((item) => item.id)).toEqual(["p4", "p5", "p6", "p7"]);
    // The heading's number is exactly the blue dots below it.
    expect(placed.toRead).toBe(shown.filter((item) => item.waiting).length);
    expect(placed.toRead).toBe(5);
  });

  it("keeps every waiting message but only the newest taken ones per row", () => {
    n = 0;
    const rows = new Set([key("lamps")]);
    const all = [
      mail(key("lamps"), true),
      ...Array.from({ length: TAKEN_PER_ROW + 2 }, () => mail(key("lamps"), false)),
      mail(key("lamps"), true),
      ...Array.from({ length: TAKEN_PER_ROW + 1 }, () => mail(null, false)),
    ];
    const placed = placeMail(all, new Map(), rows);
    const row = placed.byJob.get(key("lamps")) ?? [];
    expect(row.filter((item) => item.waiting)).toHaveLength(2);
    expect(row.filter((item) => !item.waiting).map((item) => item.id)).toEqual([
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
    ]);
    expect(placed.others).toHaveLength(TAKEN_PER_ROW);
    expect(placed.toRead).toBe(2);
  });
});
