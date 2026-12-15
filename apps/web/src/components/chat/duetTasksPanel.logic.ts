import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { mSource as m, msg } from "gt-react";
import { taskOwnerOf } from "./duetFreshTask.logic";

type Shell = OrchestrationV2ThreadShell;
type State = "working" | "needs_input" | "ready" | "resolved";
export interface DuetTask {
  key: string;
  threadId: ThreadId | null;
  remote: OrchestrationV2Subagent["remoteChild"];
  title: string;
  state: State;
  canSettle: boolean;
  canReopen: boolean;
  stop: ThreadSubagentOverviewRow["stopTarget"];
  readPreview?: boolean;
  context?: {
    ref: ScopedThreadRef;
    owner: ScopedThreadRef;
    ownerTitle: string | null;
    remote: boolean;
    at: string;
  };
  preview: ReturnType<typeof extractDuetPreviewCard>;
}

function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1).trimEnd() + "…" : text;
}

export function extractDuetPreviewCard(title: string, rawText: string | null | undefined) {
  if (!rawText?.trim()) return null;
  const lines = rawText
    .replace(/^Requested model [^;\n]+;\s*the provider reported running [^\n]+\n?/i, "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:```|~~~|[-| :]+$)/.test(line.trimStart()))
    .map((line) =>
      line
        .replace(/!?(?:\[([^\]]+)\])\([^)]+\)/g, "$1")
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/, "")
        .replace(/(\*\*|__|~~|`)(.*?)\1/g, "$2")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  const first = lines[0];
  if (!first) return null;
  const heading = lines.length > 1 && first.length <= 60 ? (lines.shift() ?? title) : title;
  return { heading: clip(heading, 32), lines: lines.slice(0, 3).map((line) => clip(line, 42)) };
}

const working = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "pending",
  "active",
  "in_progress",
]);
const attention = new Set(["waiting", "failed", "error", "approval", "user_input", "blocked"]);

function classify(status: string, shell: Shell | null): State {
  if (
    shell?.settledAt != null ||
    shell?.archivedAt != null ||
    shell?.settledOverride === "settled" ||
    status === "interrupted" ||
    status === "cancelled" ||
    status === "rolled_back"
  )
    return "resolved";
  if (
    shell?.pendingRuntimeRequest ||
    attention.has(status) ||
    backgroundWorkNeedsUserAction(shell?.pendingBackgroundTasks ?? [])
  )
    return "needs_input";
  return working.has(status) || shell?.activeRunId != null || stillBusy(shell)
    ? "working"
    : "ready";
}

/**
 * The turn ended but the thread still runs subagents or background commands, the work its footer
 * lists as "Running" or "Waiting on", or it waits on a child thread.
 */
function stillBusy(shell: Shell | null) {
  if (!shell) return false;
  const background = (shell.pendingBackgroundTasks ?? []).filter((task) => !task.needsUserAction);
  return (
    presentPendingBackgroundWork(background) !== null ||
    (shell.runningSubagentCount ?? 0) > 0 ||
    shell.blockedOnThreadWait === true
  );
}

/** Work an agent started for its parent: a subagent, a delegated task, or an agent-made child thread. */
function isHelperShell(shell: Shell) {
  return (
    shell.lineage.relationshipToParent === "subagent" ||
    shell.delegatedFrom != null ||
    shell.createdBy === "agent"
  );
}

/** An open pull request on the thread. A branch or legacy link with no known state counts as open. */
function hasOpenPullRequest(shell: Shell) {
  const links = visibleThreadPullRequests(shell.pullRequests ?? []);
  if (links.some((link) => link.snapshot === null || link.snapshot.state === "open")) return true;
  return [shell.branchPullRequest, shell.linkedPullRequest].some(
    (pr) =>
      pr != null &&
      !links.some(
        (link) =>
          link.number === pr.number &&
          link.repository.toLowerCase() === pr.repository.toLowerCase(),
      ),
  );
}

/**
 * A finished helper whose result went back to its parent leaves nothing for the user to review,
 * unless it holds an open pull request, a plan to approve, or guest messages.
 */
function helperDone(state: State, shell: Shell | null, helper: boolean) {
  return (
    state === "ready" &&
    helper &&
    !(
      shell &&
      (hasOpenPullRequest(shell) ||
        shell.hasActionableProposedPlan ||
        (shell.pendingGuestMessageCount ?? 0) > 0)
    )
  );
}

/** Whether a task's thread can be settled now: done, not waiting on an answer or awaited work. */
export function canSettleTaskShell(
  shell: Shell | null,
  status: string = shell?.activityRunStatus ?? shell?.status ?? "idle",
) {
  if (!shell) return false;
  const state = classify(status, shell);
  return (
    (state === "ready" || state === "needs_input") &&
    !shell.pendingRuntimeRequest &&
    !backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? []) &&
    // The server refuses to settle while awaited background work runs.
    !backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) &&
    !shell.activeRunId &&
    !shell.activityRunStatus &&
    !working.has(shell.status) &&
    shell.status !== "waiting"
  );
}

function taskFromShell(
  shell: Shell | null,
  row: ThreadSubagentOverviewRow | undefined,
  key: string,
  threadId: ThreadId | null,
  resolve: typeof m,
) {
  const agent = row?.subagent;
  const status = shell?.activityRunStatus ?? row?.status ?? shell?.status ?? "idle";
  const classified = classify(status, shell);
  // A subagent record names who started it; a thread alone tells by its lineage and creator.
  const helper = agent ? agent.createdBy !== "user" : shell !== null && isHelperShell(shell);
  // Resolved without settling: no Reopen or Settle, and the row still opens the thread.
  const state = helperDone(classified, shell, helper) ? "resolved" : classified;
  const title = formatSubagentDisplayTitle(
    row?.workflowGroup?.workflow.workflowName?.trim() ||
      shell?.title.trim() ||
      agent?.remoteChild?.title?.trim() ||
      agent?.title?.trim() ||
      (agent?.prompt.trim() ? promptTitle(agent.prompt) : resolve(msg("Task"))),
  );
  const last = shell?.latestVisibleMessage;
  const finishedAt =
    row?.completedAt ?? shell?.latestRunCompletedAt ?? shell?.updatedAt ?? row?.updatedAt;
  const directStop = !row && shell && shell.status !== "queued" && !shell.latestRunStopRequested;
  const task: DuetTask = {
    key,
    threadId,
    title,
    state,
    remote: agent?.remoteChild,
    canSettle: state !== "resolved" && canSettleTaskShell(shell, status),
    canReopen:
      state === "resolved" &&
      shell?.settledAt != null &&
      !shell.archivedAt &&
      !["cancelled", "interrupted", "rolled_back"].includes(status),
    stop:
      state !== "working"
        ? null
        : directStop
          ? { kind: "thread", input: { threadId: shell.id } }
          : (row?.stopTarget ?? null),
    preview: null,
  };

  return {
    task,
    time: finishedAt ? DateTime.toEpochMillis(finishedAt) : 0,
    output: agent?.result ?? (last?.role === "assistant" ? last.text : null),
  };
}

function unsent(shell: Shell) {
  return (
    shell.lineage.sideChat &&
    shell.status === "idle" &&
    !shell.latestRunId &&
    !shell.latestUserMessageAt
  );
}

type OverviewInput = Parameters<typeof deriveThreadSubagentsOverview>[0];

export function deriveDuetTasks(
  input: OverviewInput & {
    relationships: readonly Shell[];
    query?: string;
  },
) {
  const { currentThreadId, relationships, resolve = m } = input;
  const shells = new Map([...input.shells, ...relationships].map((shell) => [shell.id, shell]));
  const isThreadHidden = (id: ThreadId) =>
    shells.get(id)?.deletedAt != null || input.isThreadHidden?.(id) === true;
  const { rows } = deriveThreadSubagentsOverview({
    ...input,
    shells: [...shells.values()],
    isThreadHidden,
    resolve,
  });
  const tasks = new Map<string, { task: DuetTask; time: number; output: string | null }>();

  function add(shell: Shell | null, row?: ThreadSubagentOverviewRow) {
    const threadId = shell?.id ?? row?.childThreadId ?? null;
    const key = threadId === null ? row?.key : `thread:${threadId}`;
    if (
      !key ||
      tasks.has(key) ||
      threadId === currentThreadId ||
      (threadId && isThreadHidden(threadId))
    )
      return;
    tasks.set(key, taskFromShell(shell, row, key, threadId, resolve));
  }

  for (const row of rows) add(row.childShell, row);
  for (const shell of relationships) {
    if (
      ((shell.lineage.parentThreadId === currentThreadId &&
        (shell.lineage.sideChat || shell.lineage.relationshipToParent === "fork")) ||
        taskOwnerOf(shell) === currentThreadId) &&
      !unsent(shell)
    )
      add(shell);
  }
  return groupTasks([...tasks.values()], input.query);
}

function groupTasks(tasks: ReturnType<typeof taskFromShell>[], filter?: string) {
  const important: DuetTask[] = [];
  const resolved: DuetTask[] = [];
  const query = filter?.trim().toLowerCase();
  let claimed = false;
  for (const { task, output } of tasks.sort((a, b) => b.time - a.time)) {
    if (
      query &&
      !task.title.toLowerCase().includes(query) &&
      !task.context?.ownerTitle?.toLowerCase().includes(query)
    )
      continue;
    if (!claimed && task.state === "ready") {
      const local = task.threadId && !task.remote && !task.context?.remote;
      task.preview = extractDuetPreviewCard(task.title, output);
      if (local && !task.preview) task.readPreview = true;
      claimed = !!local || task.preview !== null;
    }
    (task.state === "resolved" ? resolved : important).push(task);
  }
  const priority = { needs_input: 0, ready: 1, working: 2, resolved: 3 };
  important.sort((a, b) => priority[a.state] - priority[b.state]);
  return { important, resolved };
}

export const familyLimit = 40;
function activeOwner(thread: EnvironmentThreadShell) {
  return (
    !thread.deletedAt &&
    !thread.archivedAt &&
    !thread.settledAt &&
    thread.settledOverride !== "settled" &&
    isListedThreadLineage(thread.lineage) &&
    !thread.delegatedFrom
  );
}

export function familyOwners(shells: readonly EnvironmentThreadShell[]) {
  return shells.filter(activeOwner).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deriveEverythingTasks(
  shells: readonly EnvironmentThreadShell[],
  everything: ScopedThreadRef | null,
  query: string,
  resolve: typeof m = m,
) {
  const byKey = new Map(
    shells.map((s) => [scopedThreadKey(scopeThreadRef(s.environmentId, s.id)), s]),
  );
  const tasks: ReturnType<typeof taskFromShell>[] = [];
  for (const child of shells) {
    const { lineage, delegatedFrom, environmentId, id, source } = child;
    if (child.deletedAt || child.archivedAt || lineage.workflowStep || unsent(source)) continue;
    const added = taskOwnerOf(source);
    if (
      !delegatedFrom &&
      !added &&
      !lineage.sideChat &&
      lineage.relationshipToParent !== "subagent"
    )
      continue;
    const parent = added ?? lineage.parentThreadId;
    if (!delegatedFrom && !parent) continue;
    let owner = delegatedFrom
      ? scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId)
      : scopeThreadRef(environmentId, parent!);
    const ref = scopeThreadRef(environmentId, id);
    const key = scopedThreadKey(ref);
    const seen = new Set([key]);
    let root = byKey.get(scopedThreadKey(owner));
    for (; root && !isListedThreadLineage(root.lineage) && root.lineage.parentThreadId;) {
      const ancestor = scopedThreadKey(owner);
      if (seen.has(ancestor)) break;
      seen.add(ancestor);
      owner = scopeThreadRef(root.environmentId, root.lineage.parentThreadId);
      root = byKey.get(scopedThreadKey(owner));
    }
    if (
      seen.has(scopedThreadKey(owner)) ||
      (root && !activeOwner(root)) ||
      (!root && delegatedFrom)
    )
      continue;
    const entry = taskFromShell(source, undefined, key, id, resolve);
    const at =
      entry.task.state === "working" ? source.activityRunStartedAt : source.latestRunCompletedAt;
    entry.task.context = {
      ref,
      owner,
      remote: !!delegatedFrom,
      ownerTitle:
        everything && scopedThreadKey(everything) === scopedThreadKey(owner)
          ? resolve(msg("Everything"))
          : (root?.title ?? null),
      at: at ? DateTime.formatIso(at) : child.updatedAt,
    };
    tasks.push(entry);
  }
  return groupTasks(tasks, query);
}
