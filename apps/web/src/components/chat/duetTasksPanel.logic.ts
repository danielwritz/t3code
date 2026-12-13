import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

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
  return working.has(status) || shell?.activeRunId != null ? "working" : "ready";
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
    const agent = row?.subagent;
    const threadId = shell?.id ?? row?.childThreadId ?? null;
    const key = threadId === null ? row?.key : `thread:${threadId}`;
    if (
      !key ||
      tasks.has(key) ||
      threadId === currentThreadId ||
      (threadId && isThreadHidden(threadId))
    )
      return;
    const status = shell?.activityRunStatus ?? row?.status ?? shell?.status ?? "idle";
    const state = classify(status, shell);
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
      canSettle:
        !!shell &&
        (state === "ready" || state === "needs_input") &&
        !shell.pendingRuntimeRequest &&
        !backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? []) &&
        !shell.activeRunId &&
        !shell.activityRunStatus &&
        !working.has(shell.status) &&
        shell.status !== "waiting",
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
    tasks.set(key, {
      task,
      time: finishedAt ? DateTime.toEpochMillis(finishedAt) : 0,
      output: last?.role === "assistant" ? last.text : (agent?.result ?? null),
    });
  }

  for (const row of rows) add(row.childShell, row);
  for (const shell of relationships) {
    if (
      shell.lineage.parentThreadId !== currentThreadId ||
      !(shell.lineage.sideChat || shell.lineage.relationshipToParent === "fork")
    )
      continue;
    // A side chat can be an unsent draft. It has nothing to review yet.
    if (
      shell.lineage.sideChat &&
      shell.status === "idle" &&
      !shell.latestRunId &&
      !shell.latestUserMessageAt
    )
      continue;
    add(shell);
  }
  const important: DuetTask[] = [];
  const resolved: DuetTask[] = [];
  const query = input.query?.trim().toLowerCase();
  let previewShown = false;
  for (const { task, output } of [...tasks.values()].sort((a, b) => b.time - a.time)) {
    if (query && !task.title.toLowerCase().includes(query)) continue;
    if (!previewShown && task.state === "ready" && (task.threadId || task.remote)) {
      task.preview = extractDuetPreviewCard(task.title, output);
      previewShown = task.preview !== null;
    }
    (task.state === "resolved" ? resolved : important).push(task);
  }
  const priority = { needs_input: 0, ready: 1, working: 2, resolved: 3 };
  important.sort((a, b) => priority[a.state] - priority[b.state]);
  return { important, resolved };
}
