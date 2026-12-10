import type {
  ThreadRelationshipGraph,
  ThreadRelationshipNode,
  ThreadRelationshipWalkRow,
} from "@t3tools/client-runtime/state/thread-relationships";
import { type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { canSettle, notSettledFork } from "./ThreadLineageForkSettle.logic";

const current = ThreadId.make("current");
const fork = ThreadId.make("fork");
const parent = ThreadId.make("parent");

const shell = (settled: boolean, sideChat = false) =>
  ({
    lineage: { sideChat },
    settledOverride: settled ? "settled" : null,
  }) as unknown as OrchestrationV2ThreadShell;

const graphOf = (nodes: ReadonlyArray<[ThreadId, OrchestrationV2ThreadShell | null]>) =>
  ({
    nodes: new Map(
      nodes.map(([threadId, thread]): [ThreadId, ThreadRelationshipNode] => [
        threadId,
        { threadId, thread, missing: thread === null },
      ]),
    ),
    edges: [],
  }) satisfies ThreadRelationshipGraph;

const row = (
  threadId: ThreadId,
  kind: ThreadRelationshipWalkRow["edge"]["kind"],
  fromParent = false,
): ThreadRelationshipWalkRow => ({
  threadId,
  fromThreadId: current,
  depth: 1,
  edge: {
    sourceThreadId: fromParent ? threadId : current,
    targetThreadId: fromParent ? current : threadId,
    kind,
    status: null,
  },
});

const transfers = (targets: ReadonlyArray<ThreadId>) => ({
  contextTransfers: targets.map((targetThreadId) => ({
    type: "fork",
    sourceThreadId: current,
    targetThreadId,
  })),
});

describe("notSettledFork", () => {
  it("drops a settled fork and keeps an open one", () => {
    expect(notSettledFork(graphOf([[fork, shell(true)]]), null, current)(row(fork, "fork"))).toBe(
      false,
    );
    expect(notSettledFork(graphOf([[fork, shell(false)]]), null, current)(row(fork, "fork"))).toBe(
      true,
    );
  });

  it("keeps a settled side chat and a settled parent", () => {
    const graph = graphOf([
      [fork, shell(true, true)],
      [parent, shell(true)],
    ]);
    const keep = notSettledFork(graph, null, current);
    expect(keep(row(fork, "fork"))).toBe(true);
    expect(keep(row(parent, "fork", true))).toBe(true);
  });

  it("drops a fork known only from its transfer, as the shell leaves out older settled threads", () => {
    const keep = notSettledFork(graphOf([]), transfers([fork]), current);
    expect(keep(row(fork, "fork"))).toBe(false);
    expect(keep(row(parent, "transfer"))).toBe(true);
  });
});

describe("canSettle", () => {
  it("offers Settle on a loaded fork that is not working", () => {
    expect(canSettle({ kind: "fork" }, null, true)).toBe(true);
    expect(canSettle({ kind: "fork" }, "completed", true)).toBe(true);
  });

  it("refuses a fork that is still working, as the server would", () => {
    for (const status of ["preparing", "queued", "starting", "running", "waiting"]) {
      expect(canSettle({ kind: "fork" }, status, true)).toBe(false);
    }
  });

  it("refuses a fork without a loaded shell and any other relationship", () => {
    expect(canSettle({ kind: "fork" }, null, false)).toBe(false);
    expect(canSettle({ kind: "subagent" }, null, true)).toBe(false);
  });
});
