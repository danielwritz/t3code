import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";

type Shell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "title" | "archivedAt" | "deletedAt" | "source"
>;

export interface RequestThread {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  /** A direct child of Everything: its approvals already show in ChildThreadApprovals. */
  readonly child: boolean;
}

export type RequestCard =
  | {
      readonly kind: "approval";
      readonly thread: ScopedThreadRef;
      readonly title: string;
      readonly approval: ThreadPendingApproval;
    }
  | {
      readonly kind: "question";
      readonly thread: ScopedThreadRef;
      readonly title: string;
      readonly input: ThreadPendingUserInput;
    };

const key = (environmentId: string, threadId: string) => JSON.stringify([environmentId, threadId]);

/** Threads other than Everything that wait on a request with a card. */
export function everythingRequestThreads(
  shells: ReadonlyArray<Shell>,
  everything: ScopedThreadRef,
  children: ReadonlyArray<Pick<Shell, "environmentId" | "id">>,
): RequestThread[] {
  const childKeys = new Set(children.map((child) => key(child.environmentId, child.id)));
  return shells.flatMap((shell) => {
    const request = shell.source.pendingRuntimeRequest;
    // auth_refresh and dynamic_tool_call have no card; a wait on user action has no request.
    if (!request || request.kind === "auth_refresh" || request.kind === "dynamic_tool_call") {
      return [];
    }
    if (shell.archivedAt !== null || shell.deletedAt !== null) return [];
    if (shell.environmentId === everything.environmentId && shell.id === everything.threadId) {
      return [];
    }
    return [
      {
        ref: { environmentId: shell.environmentId, threadId: shell.id },
        title: shell.title,
        child: childKeys.has(key(shell.environmentId, shell.id)),
      },
    ];
  });
}

/** One card per approval and per thread's oldest question (what its own composer shows), oldest first. */
export function everythingRequestCards(
  threads: ReadonlyArray<RequestThread>,
  details: ReadonlyArray<PendingThreadRequests | null>,
): RequestCard[] {
  const cards = threads.flatMap((thread, index): RequestCard[] => {
    const requests = details[index];
    if (!requests) return [];
    const approvals: RequestCard[] = thread.child
      ? []
      : requests.approvals.map((approval) => ({
          kind: "approval",
          thread: thread.ref,
          title: thread.title,
          approval,
        }));
    const oldestQuestion = requests.userInputs.toSorted((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    )[0];
    return oldestQuestion
      ? [
          ...approvals,
          { kind: "question", thread: thread.ref, title: thread.title, input: oldestQuestion },
        ]
      : approvals;
  });
  return cards.toSorted((a, b) => cardCreatedAt(a).localeCompare(cardCreatedAt(b)));
}

const cardCreatedAt = (card: RequestCard) =>
  card.kind === "approval" ? card.approval.createdAt : card.input.createdAt;

const cardRequest = (card: RequestCard) => (card.kind === "approval" ? card.approval : card.input);

/** Pending requests keep their identity until they change, so a recompute can keep the old list. */
export function sameRequestCards(a: ReadonlyArray<RequestCard>, b: ReadonlyArray<RequestCard>) {
  return (
    a.length === b.length &&
    a.every((card, index) => {
      const other = b[index]!;
      return (
        card.kind === other.kind &&
        card.title === other.title &&
        cardRequest(card) === cardRequest(other) &&
        key(card.thread.environmentId, card.thread.threadId) ===
          key(other.thread.environmentId, other.thread.threadId)
      );
    })
  );
}
