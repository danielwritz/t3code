import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  RunId,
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
  /** Its run failed and it asks the user nothing. */
  failed: boolean;
  /**
   * Why it is worth knowing: work the user started ended, or a direct job of Everything failed or
   * finished while unseen. A `report` shows only with its `For the user:` sentence.
   */
  update?: "done" | "failed" | "report";
  /** The run whose final reply carries the sentence. */
  runId?: RunId | null;
  /** A job of Everything: Got it or opening it clears it. The user's own work leaves by Settle. */
  clearsOnRead?: boolean;
  readPreview?: boolean;
  context?: {
    ref: ScopedThreadRef;
    owner: ScopedThreadRef;
    ownerTitle: string | null;
    remote: boolean;
    at: string;
    /** Helper threads between the owner and this one, nearest the owner first. */
    trail: string[];
    /** The job it folds into under Working: itself, Everything's direct job, or its owner. */
    job: string;
  };
  preview: ReturnType<typeof extractDuetPreviewCard>;
}

/** Work under way for one owner: a task the user started, or the helpers an owner's agents run. */
export interface DuetJob {
  key: string;
  title: string;
  self: DuetTask | null;
  helpers: DuetTask[];
}

function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1).trimEnd() + "…" : text;
}

/** A reply's lines as plain text: no fences, tables, markdown marks, or empty lines. */
function plainLines(rawText: string) {
  return rawText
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
}

/**
 * The one sentence a job's lead wrote for the user on purpose: the reply's first line, when it
 * starts with `For the user:`. Anything else is not for the user, so it gives null.
 */
export function userSentence(rawText: string | null | undefined) {
  const first = rawText ? plainLines(rawText)[0] : undefined;
  const sentence = first?.match(/^for the user\s*:\s*(.+)$/i)?.[1]?.trim();
  return sentence ? clip(sentence, 240) : null;
}

/** What a Worth knowing row says, or null when the job left nothing worth knowing. */
export function worthKnowingLine(
  task: Pick<DuetTask, "update">,
  sentence: string | null,
  unreachable: boolean,
): { kind: "sentence"; text: string } | { kind: "failed" | "finished" } | null {
  if (task.update === "failed") return { kind: "failed" };
  if (sentence) return { kind: "sentence", text: sentence };
  // A job on a machine this window cannot reach now: say it ended rather than hide it.
  return task.update === "done" || (task.update === "report" && unreachable)
    ? { kind: "finished" }
    : null;
}

export function extractDuetPreviewCard(title: string, rawText: string | null | undefined) {
  if (!rawText?.trim()) return null;
  const lines = plainLines(rawText);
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
  if (working.has(status) || shell?.activeRunId != null || stillBusy(shell)) return "working";
  return awaitsUser(shell) ? "needs_input" : "ready";
}

/** A plan to approve or guest messages to send: the thread waits for the user with no request. */
function awaitsUser(shell: Shell | null) {
  return (
    shell != null && (shell.hasActionableProposedPlan || (shell.pendingGuestMessageCount ?? 0) > 0)
  );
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
    (shell.lineage.relationshipToParent === "subagent" && shell.createdBy !== "user") ||
    shell.delegatedFrom != null ||
    shell.createdBy === "agent"
  );
}

/**
 * A finished helper reported to the agent that started it, so it leaves nothing for the user.
 * An open pull request does not change that: nothing says the user is its reviewer.
 */
function helperDone(state: State, helper: boolean) {
  return state === "ready" && helper;
}

/** Whether a task's thread can settle now: its turn ended and nothing awaited holds it. */
export function canSettleTaskShell(
  shell: Shell | null,
  status: string = shell?.activityRunStatus ?? shell?.status ?? "idle",
) {
  if (!shell) return false;
  const state = classify(status, shell);
  // Unawaited commands and monitors, like a dev server, keep it Working but do not block settling.
  const idleBackground =
    state === "working" &&
    !working.has(status) &&
    (shell.runningSubagentCount ?? 0) === 0 &&
    shell.blockedOnThreadWait !== true;
  return (
    (state === "ready" || state === "needs_input" || idleBackground) &&
    !helperDone(state, isHelperShell(shell)) &&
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
  const state = helperDone(classified, helper) ? "resolved" : classified;
  const failed =
    state === "needs_input" &&
    status === "failed" &&
    !shell?.pendingRuntimeRequest &&
    !backgroundWorkNeedsUserAction(shell?.pendingBackgroundTasks ?? []) &&
    !awaitsUser(shell);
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
    failed,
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
    helper,
    finishedHelper: helperDone(classified, helper),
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
  const tasks = new Map<string, ReturnType<typeof taskFromShell>>();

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
    const trail: string[] = [];
    let root = byKey.get(scopedThreadKey(owner));
    for (; root && !isListedThreadLineage(root.lineage) && root.lineage.parentThreadId;) {
      const ancestor = scopedThreadKey(owner);
      if (seen.has(ancestor)) break;
      seen.add(ancestor);
      trail.unshift(ancestor);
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
    const { task, helper } = entry;
    const at = task.state === "working" ? source.activityRunStartedAt : source.latestRunCompletedAt;
    const ofEverything =
      everything !== null && scopedThreadKey(everything) === scopedThreadKey(owner);
    task.context = {
      ref,
      owner,
      remote: !!delegatedFrom,
      ownerTitle: ofEverything ? resolve(msg("Everything")) : (root?.title ?? null),
      at: at ? DateTime.formatIso(at) : child.updatedAt,
      trail,
      job: !helper ? key : ofEverything ? (trail[0] ?? key) : scopedThreadKey(owner),
    };
    if (!helper) {
      if (task.state === "ready") task.update = "done";
      else if (task.failed) task.update = "failed";
    } else if (ofEverything && trail.length === 0 && unseen(child)) {
      // Helpers of helpers report to the job that started them, never to the user.
      if (task.failed) task.update = "failed";
      else if (entry.finishedHelper) task.update = "report";
      if (task.update) task.clearsOnRead = true;
    }
    if (task.update) task.runId = source.latestRunId;
    tasks.push(entry);
  }
  const lists = groupTasks(tasks, query);
  // Which job each thread works for, so a message it sends finds that job's row.
  const jobs = new Map(
    tasks.flatMap(({ task }): Array<[string, string]> =>
      task.context ? [[task.key, task.context.job]] : [],
    ),
  );
  return { ...lists, ...groupInbox(tasks, resolve), jobs };
}

const EPOCH = new Date(0).toISOString();
/** Ended after the user last opened it; a thread never opened counts as unseen. */
function unseen(thread: EnvironmentThreadShell) {
  return hasUnseenCompletion({ ...thread, lastVisitedAt: thread.lastVisitedAt || EPOCH });
}

const trailOf = (task: DuetTask) => [...(task.context?.trail ?? []), task.key].join("\u0000");

/** What the user is told, and the work under way folded to one row per job. */
function groupInbox(tasks: ReturnType<typeof taskFromShell>[], resolve: typeof m) {
  const updates: DuetTask[] = [];
  const jobs = new Map<string, DuetJob>();
  const titles = new Map(tasks.map(({ task }) => [task.key, task.title]));
  for (const { task } of tasks) {
    const context = task.context;
    if (!context) continue;
    if (task.update) updates.push(task);
    if (task.state !== "working" && (task.state !== "needs_input" || task.failed)) continue;
    const key = context.job;
    const title = titles.get(key) ?? context.ownerTitle ?? resolve(msg("Task"));
    const job: DuetJob = jobs.get(key) ?? { key, title, self: null, helpers: [] };
    jobs.set(key, job);
    if (key === task.key) job.self = task;
    else job.helpers.push(task);
  }
  const working = [...jobs.values()];
  // A helper sorts right after the helper that started it; code units keep the separator lowest.
  for (const job of working) {
    job.helpers.sort((a, b) => (trailOf(a) < trailOf(b) ? -1 : trailOf(a) > trailOf(b) ? 1 : 0));
  }
  return { updates, working };
}
