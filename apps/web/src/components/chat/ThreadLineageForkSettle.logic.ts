// Fork-only rules for the Settle button in the Lineage list. ThreadRelationshipsControl.tsx is a
// busy T3 file, so it only calls these through one-line hook points.
import {
  isParentThreadRelationship,
  type ThreadRelationshipGraph,
  type ThreadRelationshipWalkRow,
} from "@t3tools/client-runtime/state/thread-relationships";
import type { ThreadId } from "@t3tools/contracts";

interface ForkTransfers {
  readonly contextTransfers: ReadonlyArray<{
    readonly type: string;
    readonly sourceThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
  }>;
}

/**
 * A row filter that drops this thread's settled forks from the Lineage list. The shell leaves
 * out older settled threads, so a fork known only from its transfer is settled.
 */
export function notSettledFork(
  graph: ThreadRelationshipGraph,
  projection: ForkTransfers | null,
  threadId: ThreadId,
): (row: ThreadRelationshipWalkRow) => boolean {
  const forkIds = new Set(
    projection?.contextTransfers
      .filter((transfer) => transfer.type === "fork" && transfer.sourceThreadId === threadId)
      .map((transfer) => transfer.targetThreadId),
  );
  return ({ threadId: rowThreadId, edge }) => {
    const thread = graph.nodes.get(rowThreadId)?.thread;
    if (!thread) return !forkIds.has(rowThreadId);
    return !(
      edge.kind === "fork" &&
      !isParentThreadRelationship(edge, threadId) &&
      thread.lineage.sideChat !== true &&
      thread.settledOverride === "settled"
    );
  };
}

const WORKING_STATUSES: ReadonlyArray<string> = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
];

/**
 * Whether a child row (not the parent, not a side chat) gets a Settle button: a fork whose shell
 * is loaded. The server refuses to settle a thread that is still working.
 */
export function canSettle(
  edge: Pick<ThreadRelationshipWalkRow["edge"], "kind">,
  rowStatus: string | null | undefined,
  hasLiveShell: boolean,
): boolean {
  return edge.kind === "fork" && hasLiveShell && !WORKING_STATUSES.includes(rowStatus ?? "");
}
