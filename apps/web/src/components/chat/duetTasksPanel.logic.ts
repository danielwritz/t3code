import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveThreadConnectionStatus,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage, type ScopedThreadRef, type ThreadGroup } from "@t3tools/contracts";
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
/**
 * Where a thread stands on the work map. `waiting`: its turn ended, or stopped on a child thread,
 * while work it started still runs. `unknown`: it was at work on a machine this window lost.
 */
export type DuetMark = "needs" | "failed" | "working" | "waiting" | "unknown" | "done";
/** What a thread is doing now, read from the thread itself and never guessed. */
type DuetLine =
  | { kind: "said"; text: string }
  /** Neither helpers nor a job: it waits on a thread T3 does not name. */
  | { kind: "waits"; helpers: number; job: string | null }
  | { kind: "asks"; text: string | null }
  | { kind: "plan" };
export interface DuetTask {
  key: string;
  threadId: ThreadId | null;
  remote: OrchestrationV2Subagent["remoteChild"];
  title: string;
  state: State;
  mark: DuetMark;
  line: DuetLine | null;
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

/** One tile of the work map: an open thread, and the helpers at work under it. */
export interface DuetTile {
  task: DuetTask;
  helpers: DuetTask[];
  group: ThreadGroup | null;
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

/** It waits on the user to approve a tool, as the sidebar's Pending Approval tells. */
function pendingApproval(shell: Shell) {
  const kind = shell.pendingRuntimeRequest?.kind;
  return kind !== undefined && kind !== "user_input" && kind !== "auth_refresh";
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

function markOf(state: State, failed: boolean, status: string, shell: Shell | null): DuetMark {
  if (state === "needs_input") return failed ? "failed" : "needs";
  if (state !== "working") return "done";
  const running = working.has(status) || shell?.activeRunId != null;
  return running && shell?.blockedOnThreadWait !== true ? "working" : "waiting";
}

function lineOf(
  mark: DuetMark,
  shell: Shell | null,
  output: string | null,
  resolve: typeof m,
): DuetLine | null {
  const background = shell?.pendingBackgroundTasks ?? [];
  if (mark === "failed") return null;
  if (mark === "needs") {
    if (shell?.hasActionableProposedPlan && !shell.pendingRuntimeRequest) return { kind: "plan" };
    const action = background.find((task) => task.needsUserAction)?.description?.trim();
    return { kind: "asks", text: action ? clip(action, 120) : null };
  }
  if (mark === "waiting") {
    const items =
      presentPendingBackgroundWork(
        background.filter((task) => !task.needsUserAction),
        resolve,
      )?.items ?? [];
    const job = items.find((item) => item.kind !== "subagent")?.label;
    return {
      kind: "waits",
      helpers: Math.max(
        shell?.runningSubagentCount ?? 0,
        items.filter((item) => item.kind === "subagent").length,
      ),
      job: job ? clip(job, 80) : null,
    };
  }
  const said = output
    ? ((mark === "done" ? userSentence(output) : null) ?? plainLines(output)[0])
    : undefined;
  return said ? { kind: "said", text: clip(said, 160) } : null;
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
    nothingHoldsSettling(shell)
  );
}

function nothingHoldsSettling(shell: Shell) {
  return (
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

/** A side chat the user stopped: it is no one's helper and not in the sidebar, so its tile settles it. */
function settlesStoppedSideChat(shell: Shell | null, helper: boolean) {
  return (
    shell !== null &&
    !helper &&
    shell.lineage.sideChat === true &&
    shell.settledAt == null &&
    shell.settledOverride !== "settled" &&
    shell.archivedAt == null &&
    nothingHoldsSettling(shell)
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
  const output = agent?.result ?? (last?.role === "assistant" ? last.text : null);
  // Stop or a restart interrupts a run: its own tile says Stopped, never Done like a finished one.
  const stopped = state === "resolved" && (status === "interrupted" || status === "cancelled");
  const mark = stopped && !helper ? "failed" : markOf(state, failed, status, shell);
  const task: DuetTask = {
    key,
    threadId,
    title,
    state,
    mark,
    line: lineOf(mark, shell, output, resolve),
    failed,
    remote: agent?.remoteChild,
    canSettle:
      state !== "resolved"
        ? canSettleTaskShell(shell, status)
        : stopped && settlesStoppedSideChat(shell, helper),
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
    stopped,
    finishedHelper: helperDone(classified, helper),
    time: finishedAt ? DateTime.toEpochMillis(finishedAt) : 0,
    output,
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
  const everythingKey = everything && scopedThreadKey(everything);
  const tiles = new Map<string, DuetTile>();
  // A thread at work on a machine this window lost: its last known state is not its state now.
  const place = (child: EnvironmentThreadShell, task: DuetTask) => {
    if (resolveThreadConnectionStatus(child) !== "offline") return task;
    // An approval it waits on stays known, as the sidebar shows it: Pending Approval.
    if (task.mark === "needs" && pendingApproval(child.source)) {
      task.line = { kind: "asks", text: resolve(msg("Pending Approval")) };
    } else {
      task.mark = "unknown";
      task.line = null;
    }
    return task;
  };
  for (const child of shells) {
    const { lineage, delegatedFrom, environmentId, id, source } = child;
    if (child.deletedAt || child.archivedAt || lineage.workflowStep || unsent(source)) continue;
    const added = taskOwnerOf(source);
    if (
      !delegatedFrom &&
      !added &&
      !lineage.sideChat &&
      lineage.relationshipToParent !== "subagent"
    ) {
      // A top-level thread is no one's helper: it is a tile of its own, never a row of the lists.
      const ref = scopeThreadRef(environmentId, id);
      const key = scopedThreadKey(ref);
      if (key === everythingKey || !activeOwner(child)) continue;
      const { task, stopped } = taskFromShell(source, undefined, key, id, resolve);
      // A thread an agent launched counts as a helper, yet it is a job of its own: Stopped too.
      if (stopped) task.mark = "failed";
      const at =
        task.mark === "working" ? source.activityRunStartedAt : source.latestRunCompletedAt;
      task.context = {
        ref,
        owner: ref,
        remote: false,
        ownerTitle: null,
        at: at ? DateTime.formatIso(at) : child.updatedAt,
        trail: [],
        job: key,
      };
      tiles.set(key, { task: place(child, task), helpers: [], group: child.group ?? null });
      continue;
    }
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
    const job = !helper ? key : ofEverything ? (trail[0] ?? key) : scopedThreadKey(owner);
    task.context = {
      ref,
      owner,
      remote: !!delegatedFrom,
      ownerTitle: ofEverything ? resolve(msg("Everything")) : (root?.title ?? null),
      at: at ? DateTime.formatIso(at) : child.updatedAt,
      trail,
      job,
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
    // Its own job, still open: a tile. It sits in its own group, else in its owner's.
    // A helper that finished or stopped has no tile: its job reports for it, so no Done tile.
    if (
      job === key &&
      !child.settledAt &&
      child.settledOverride !== "settled" &&
      !(helper && task.state === "resolved")
    ) {
      const group = child.group ?? byKey.get(scopedThreadKey(owner))?.group ?? null;
      tiles.set(key, { task: place(child, task), helpers: [], group });
    } else {
      place(child, task);
    }
  }
  const lists = groupTasks(tasks, query);
  const updates: DuetTask[] = [];
  for (const { task } of tasks) {
    if (task.update) updates.push(task);
    const job = task.context?.job;
    if (!job || job === task.key || task.mark === "done") continue;
    // A helper at work sits in its job's tile, and stands alone once that job has left the map.
    const tile = tiles.get(job);
    if (tile) tile.helpers.push(task);
    else if (!tiles.has(task.key)) tiles.set(task.key, { task, helpers: [], group: null });
  }
  // A helper sorts right after the helper that started it; code units keep the separator lowest.
  for (const tile of tiles.values()) {
    tile.helpers.sort((a, b) => (trailOf(a) < trailOf(b) ? -1 : trailOf(a) > trailOf(b) ? 1 : 0));
  }
  // Which tile each thread works in, so a message it sends finds that tile.
  const jobs = new Map<string, string>();
  for (const [key, tile] of tiles) {
    jobs.set(key, key);
    for (const helper of tile.helpers) jobs.set(helper.key, key);
  }
  return { ...lists, updates, tiles: [...tiles.values()], jobs };
}

const EPOCH = new Date(0).toISOString();
/** Ended after the user last opened it; a thread never opened counts as unseen. */
function unseen(thread: EnvironmentThreadShell) {
  return hasUnseenCompletion({ ...thread, lastVisitedAt: thread.lastVisitedAt || EPOCH });
}

const trailOf = (task: DuetTask) => [...(task.context?.trail ?? []), task.key].join("\u0000");

export type DuetTaskView = "main" | "all" | "scheduled" | "needs";

/**
 * The view a Tasks panel shows and whether it offers Everything's Needs you. `needs` is how many
 * threads wait for the user, or null where Needs you has no tab (no Everything, or Everything
 * itself). The tab stays while it is open, so answering the last card does not move the view.
 */
export function resolveTaskView(
  view: DuetTaskView,
  options: { all: boolean; needs: number | null },
) {
  const needsTab = options.needs !== null && (options.needs > 0 || view === "needs");
  const gone = (view === "needs" && !needsTab) || (view === "all" && !options.all);
  return { view: gone ? ("main" as const) : view, needsTab };
}
