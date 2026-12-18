import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveListedAncestorThreadRef,
  subagentRequestReachesUser,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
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
> &
  ThreadSnoozeShell;

type ServerNow = (environmentId: EnvironmentId) => number;

/** The listed thread a helper works for. Null when the asking thread is listed itself. */
interface RequestOwner {
  readonly ref: ScopedThreadRef;
  readonly title: string;
}

export interface RequestThread {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly owner: RequestOwner | null;
  /** When a snoozed thread comes back; null while it is awake. */
  readonly snoozedUntil: string | null;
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
  readonly snoozedUntil: string | null;
}

/** A thread the user snoozed while it waited for them, listed under Snoozed in Tasks. */
export interface SnoozedNeed {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly owner: RequestOwner | null;
  readonly snoozedUntil: string;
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

// T3's own snooze rule: a new question, an approval or a failure wakes the thread early.
const wakeAt = (shell: Shell, serverNow: ServerNow) =>
  effectiveSnoozed(shell, { now: new Date(serverNow(shell.environmentId)).toISOString() })
    ? shell.snoozedUntil!
    : null;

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

/** How long a coordinator has to answer its helper's question before the user sees it too. */
const COORDINATOR_ANSWER_MS = 2 * 60_000;

/**
 * Threads other than Everything that wait on a request with a card. A helper's question its lead
 * could answer waits two minutes by the asking machine's clock, whatever the lead does, so a card
 * never leaves before its answer. Never under Everything; an unknown parent never hides.
 */
export function everythingRequestThreads(
  shells: ReadonlyArray<Shell>,
  everything: ScopedThreadRef | null,
  serverNow: ServerNow,
): RequestThread[] {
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
      const askedAt = shell.source.pendingRuntimeRequest!.createdAt;
      if (
        parent !== undefined &&
        !subagentRequestReachesUser(shell.source, undefined) &&
        serverNow(shell.environmentId) - DateTime.toEpochMillis(askedAt) < COORDINATOR_ANSWER_MS
      ) {
        return [];
      }
    }
    return [
      {
        ref: { environmentId: shell.environmentId, threadId: shell.id },
        title: shell.title,
        owner: ownerOf(shell, shells, top),
        snoozedUntil: wakeAt(shell, serverNow),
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
    const approvals: RequestCard[] = requests.approvals.map((approval) => ({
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
  serverNow: ServerNow,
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
    const until = wakeAt(shell, serverNow);
    return kinds.map((kind) => ({
      kind,
      thread,
      title: shell.title,
      owner,
      detail: kind === "action" ? (waits[0]?.description?.trim() ?? null) : null,
      snoozedUntil: until,
    }));
  });
}

/** One entry per snoozed thread that waits for the user, soonest back first. */
export function everythingSnoozed(
  threads: ReadonlyArray<RequestThread>,
  notices: ReadonlyArray<RequestNotice>,
): SnoozedNeed[] {
  const byThread = new Map<string, SnoozedNeed>();
  const add = (need: Omit<SnoozedNeed, "snoozedUntil">, snoozedUntil: string | null) => {
    if (snoozedUntil === null) return;
    byThread.set(key(need.thread.environmentId, need.thread.threadId), { ...need, snoozedUntil });
  };
  for (const { ref, title, owner, snoozedUntil } of threads) {
    add({ thread: ref, title, owner }, snoozedUntil);
  }
  for (const { thread, title, owner, snoozedUntil } of notices) {
    add({ thread, title, owner }, snoozedUntil);
  }
  return [...byThread.values()].toSorted((a, b) => a.snoozedUntil.localeCompare(b.snoozedUntil));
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

export function sameSnoozedNeeds(a: ReadonlyArray<SnoozedNeed>, b: ReadonlyArray<SnoozedNeed>) {
  return (
    a.length === b.length &&
    a.every((need, index) => {
      const other = b[index]!;
      return (
        need.title === other.title &&
        need.snoozedUntil === other.snoozedUntil &&
        sameOwner(need.owner, other.owner) &&
        key(need.thread.environmentId, need.thread.threadId) ===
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
        notice.snoozedUntil === other.snoozedUntil &&
        sameOwner(notice.owner, other.owner) &&
        key(notice.thread.environmentId, notice.thread.threadId) ===
          key(other.thread.environmentId, other.thread.threadId)
      );
    })
  );
}

/**
 * How many threads and helpers need the user: Needs you and its chip share this number. A thread
 * with two cards counts once; a workflow decision with no thread counts on its own.
 */
export function needsThreadCount(
  waits: ReadonlyArray<{ readonly thread: ScopedThreadRef }>,
  decisions: ReadonlyArray<{ readonly key: string; readonly ownerThread: ScopedThreadRef | null }>,
) {
  const at = (ref: ScopedThreadRef) => `thread\u0000${ref.environmentId}\u0000${ref.threadId}`;
  return new Set([
    ...waits.map((wait) => at(wait.thread)),
    ...decisions.map((card) => (card.ownerThread ? at(card.ownerThread) : `card\u0000${card.key}`)),
  ]).size;
}

/**
 * The Tasks badge's number: threads and helpers, never cards, so it matches Needs you. A thread
 * waiting on two approvals shows 1. Nothing waiting shows no badge.
 */
export function tasksBadgeCount(needs: { readonly threads: number }): number | null {
  return needs.threads > 0 ? needs.threads : null;
}

export type WaitingTaskCard<W extends { readonly ownerThread: ScopedThreadRef | null }> =
  | { readonly kind: "workflow"; readonly card: W }
  | { readonly kind: "request"; readonly card: RequestCard };

/**
 * The open decision, question, or approval card that belongs to a task's thread, if any.
 * Used by `/tasks` so clicking a waiting task opens the Design Area instead of raw thread chat.
 */
export function waitingCardForTask<W extends { readonly ownerThread: ScopedThreadRef | null }>(
  ref: ScopedThreadRef,
  needs: {
    readonly cards: ReadonlyArray<RequestCard>;
    readonly workflowDecisions: { readonly active: ReadonlyArray<W> };
  },
): WaitingTaskCard<W> | null {
  const target = key(ref.environmentId, ref.threadId);
  const workflow = needs.workflowDecisions.active.find(
    (card) =>
      card.ownerThread !== null &&
      key(card.ownerThread.environmentId, card.ownerThread.threadId) === target,
  );
  if (workflow) return { kind: "workflow", card: workflow };
  const request = needs.cards.find(
    (card) => key(card.thread.environmentId, card.thread.threadId) === target,
  );
  return request ? { kind: "request", card: request } : null;
}
