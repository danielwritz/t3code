import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  resolveListedAncestorThreadRef,
  subagentRequest,
  subagentRequestReachesUser,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Shell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "archivedAt"
  | "deletedAt"
  | "lineage"
  | "delegatedFrom"
  | "source"
>;

/** The listed thread a helper works for. Null when the asking thread is listed itself. */
interface RequestOwner {
  readonly ref: ScopedThreadRef;
  readonly title: string;
}

export interface RequestThread {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly owner: RequestOwner | null;
  /** A direct child of Everything: its approvals already show in ChildThreadApprovals. */
  readonly child: boolean;
}

export type RequestCard =
  | {
      readonly kind: "approval";
      readonly thread: ScopedThreadRef;
      readonly title: string;
      readonly owner: RequestOwner | null;
      readonly approval: ThreadPendingApproval;
    }
  | {
      readonly kind: "question";
      readonly thread: ScopedThreadRef;
      readonly title: string;
      readonly owner: RequestOwner | null;
      readonly input: ThreadPendingUserInput;
    };

/** A thread that waits for the user with no card to answer here: the action is to open it. */
export interface RequestNotice {
  readonly kind: "plan" | "guests" | "action";
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly owner: RequestOwner | null;
  /** What the agent said it waits on, for an action. */
  readonly detail: string | null;
}

const key = (environmentId: string, threadId: string) => JSON.stringify([environmentId, threadId]);

/** auth_refresh and dynamic_tool_call have no card; a wait on user action has no request. */
function hasCard(shell: Shell) {
  const request = shell.source.pendingRuntimeRequest;
  return request != null && request.kind !== "auth_refresh" && request.kind !== "dynamic_tool_call";
}

function openElsewhere(shell: Shell, everything: ScopedThreadRef | null) {
  return (
    shell.archivedAt === null &&
    shell.deletedAt === null &&
    !(shell.environmentId === everything?.environmentId && shell.id === everything.threadId)
  );
}

const sameThread = (a: ScopedThreadRef, b: ScopedThreadRef | null) =>
  b !== null && a.environmentId === b.environmentId && a.threadId === b.threadId;

function listedAncestorOf(shell: Shell, shells: ReadonlyArray<Shell>) {
  const self = { environmentId: shell.environmentId, threadId: shell.id };
  return resolveListedAncestorThreadRef(self, shells);
}

function ownerOf(
  shell: Shell,
  shells: ReadonlyArray<Shell>,
  ref = listedAncestorOf(shell, shells),
): RequestOwner | null {
  if (ref.environmentId === shell.environmentId && ref.threadId === shell.id) return null;
  const owner = shells.find(
    (other) => other.environmentId === ref.environmentId && other.id === ref.threadId,
  );
  return owner ? { ref, title: owner.title } : null;
}

/**
 * A helper Everything started, at any depth or through a linked environment. Forks share their
 * source's root, so the root decides only when the chain up to a listed thread is broken.
 */
function helpsEverything(shell: Shell, top: ScopedThreadRef, everything: ScopedThreadRef | null) {
  const lost = top.environmentId === shell.environmentId && top.threadId === shell.id;
  const root = { environmentId: shell.environmentId, threadId: shell.source.lineage.rootThreadId };
  return sameThread(lost ? root : top, everything);
}

/**
 * A helper's question its coordinator had its turn at: a run was asked for after the question,
 * or a stop came after it, and the run that was live when it was asked has ended. Each part only
 * turns true, so a card that showed stays while the coordinator's runs start and stop.
 */
function coordinatorHadItsTurn(child: Shell["source"], parent: Shell["source"]) {
  const askedAt = child.pendingRuntimeRequest?.createdAt;
  if (askedAt === undefined || subagentRequest(child) !== "user_input") return false;
  const asked = DateTime.toEpochMillis(askedAt);
  const since = (at: DateTime.Utc | null | undefined) =>
    at != null && DateTime.toEpochMillis(at) >= asked;
  const stopped =
    (parent.status === "interrupted" || parent.status === "cancelled") &&
    since(parent.latestRunCompletedAt);
  const sameRun = parent.activityRunStartedAt != null && !since(parent.activityRunStartedAt);
  return (since(parent.latestRunRequestedAt) || stopped) && !sameRun;
}

/**
 * Threads other than Everything that wait on a request with a card. A subagent's question is
 * left to its coordinator only until the coordinator had its turn, and never under Everything,
 * which does not answer for the user; an unknown parent is not grounds to hide.
 */
export function everythingRequestThreads(
  shells: ReadonlyArray<Shell>,
  everything: ScopedThreadRef | null,
  children: ReadonlyArray<Pick<Shell, "environmentId" | "id">>,
): RequestThread[] {
  const childKeys = new Set(children.map((child) => key(child.environmentId, child.id)));
  let sources: Map<string, Shell["source"]> | undefined;
  return shells.flatMap((shell) => {
    if (!hasCard(shell) || !openElsewhere(shell, everything)) return [];
    const { lineage } = shell.source;
    const top = listedAncestorOf(shell, shells);
    if (
      lineage.relationshipToParent === "subagent" &&
      lineage.sideChat !== true &&
      lineage.parentThreadId !== null &&
      !helpsEverything(shell, top, everything)
    ) {
      sources ??= new Map(
        shells.map((other) => [key(other.environmentId, other.id), other.source]),
      );
      const parent = sources.get(key(shell.environmentId, lineage.parentThreadId));
      if (
        parent !== undefined &&
        !subagentRequestReachesUser(shell.source, parent) &&
        !coordinatorHadItsTurn(shell.source, parent)
      ) {
        return [];
      }
    }
    return [
      {
        ref: { environmentId: shell.environmentId, threadId: shell.id },
        title: shell.title,
        owner: ownerOf(shell, shells, top),
        child: childKeys.has(key(shell.environmentId, shell.id)),
      },
    ];
  });
}

/** One card per approval and per thread's oldest question, as its composer shows, oldest first. */
export function everythingRequestCards(
  threads: ReadonlyArray<RequestThread>,
  details: ReadonlyArray<PendingThreadRequests | null>,
): RequestCard[] {
  const cards = threads.flatMap((thread, index): RequestCard[] => {
    const requests = details[index];
    if (!requests) return [];
    const { ref, title, owner } = thread;
    const approvals: RequestCard[] = thread.child
      ? []
      : requests.approvals.map((approval) => ({
          kind: "approval",
          thread: ref,
          title,
          owner,
          approval,
        }));
    const oldestQuestion = requests.userInputs.toSorted((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    )[0];
    return oldestQuestion
      ? [...approvals, { kind: "question", thread: ref, title, owner, input: oldestQuestion }]
      : approvals;
  });
  return cards.toSorted((a, b) => cardCreatedAt(a).localeCompare(cardCreatedAt(b)));
}

/** Threads other than Everything that wait for the user with no card to answer. */
export function everythingRequestNotices(
  shells: ReadonlyArray<Shell>,
  everything: ScopedThreadRef | null,
): RequestNotice[] {
  return shells.flatMap((shell) => {
    const { source } = shell;
    // A settled thread keeps an old plan flag; it stopped waiting when it was settled.
    if (
      !openElsewhere(shell, everything) ||
      source.settledAt !== null ||
      source.settledOverride === "settled"
    ) {
      return [];
    }
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    const waits = (source.pendingBackgroundTasks ?? []).filter(
      (task) => task.needsUserAction === true,
    );
    const kinds: RequestNotice["kind"][] = [];
    if (!hasCard(shell) && waits.length > 0) kinds.push("action");
    if (source.hasActionableProposedPlan) kinds.push("plan");
    if ((source.pendingGuestMessageCount ?? 0) > 0) kinds.push("guests");
    if (kinds.length === 0) return [];
    const owner = ownerOf(shell, shells);
    return kinds.map((kind) => ({
      kind,
      thread,
      title: shell.title,
      owner,
      detail: kind === "action" ? (waits[0]?.description?.trim() ?? null) : null,
    }));
  });
}

const cardCreatedAt = (card: RequestCard) =>
  card.kind === "approval" ? card.approval.createdAt : card.input.createdAt;

const cardRequest = (card: RequestCard) => (card.kind === "approval" ? card.approval : card.input);

const sameOwner = (a: RequestOwner | null, b: RequestOwner | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.title === b.title &&
    key(a.ref.environmentId, a.ref.threadId) === key(b.ref.environmentId, b.ref.threadId));

/** Pending requests keep their identity until they change, so a recompute can keep the old list. */
export function sameRequestCards(a: ReadonlyArray<RequestCard>, b: ReadonlyArray<RequestCard>) {
  return (
    a.length === b.length &&
    a.every((card, index) => {
      const other = b[index]!;
      return (
        card.kind === other.kind &&
        card.title === other.title &&
        sameOwner(card.owner, other.owner) &&
        cardRequest(card) === cardRequest(other) &&
        key(card.thread.environmentId, card.thread.threadId) ===
          key(other.thread.environmentId, other.thread.threadId)
      );
    })
  );
}

export function sameRequestNotices(
  a: ReadonlyArray<RequestNotice>,
  b: ReadonlyArray<RequestNotice>,
) {
  return (
    a.length === b.length &&
    a.every((notice, index) => {
      const other = b[index]!;
      return (
        notice.kind === other.kind &&
        notice.title === other.title &&
        notice.detail === other.detail &&
        sameOwner(notice.owner, other.owner) &&
        key(notice.thread.environmentId, notice.thread.threadId) ===
          key(other.thread.environmentId, other.thread.threadId)
      );
    })
  );
}
