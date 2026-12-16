import {
  type CommandId,
  type MessageId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  parseGoalCommand,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { MAX_THREAD_GOAL_OBJECTIVE_CHARS } from "effect-codex-app-server/schema";

import type { CommandReceiptV2 } from "./CommandReceiptStore.ts";

interface GoalIntent {
  readonly driver: ProviderDriverKind;
  readonly objective: string;
  readonly senderThreadId: ThreadId;
  readonly messageId: MessageId;
}

export function goalMessage(intent: GoalIntent) {
  const { driver, objective, senderThreadId, messageId } = intent;
  if (driver !== "codex" || Array.from(objective).length > MAX_THREAD_GOAL_OBJECTIVE_CHARS) {
    return null;
  }
  const message = { text: `/goal ${objective}`, attachments: [], senderThreadId, messageId };
  const command = parseGoalCommand(message);
  return command?.type === "set" && command.objective === objective ? message : null;
}

interface GoalJob extends GoalIntent {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
}

// The job comes from the trusted launch record. Re-read all three snapshots after reconnect.
export function verifiedGoalStatus(
  job: GoalJob,
  receipt: CommandReceiptV2,
  shell: OrchestrationV2ThreadShell,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "providerThreads"
  >,
) {
  const expected = goalMessage(job);
  const { thread } = projection;
  if (
    !expected ||
    receipt.status !== "accepted" ||
    receipt.commandType !== "thread.create" ||
    receipt.commandId !== job.commandId ||
    receipt.threadId !== job.threadId ||
    thread.id !== job.threadId ||
    thread.projectId !== job.projectId ||
    thread.createdBy !== "agent" ||
    thread.creationSource !== "server" ||
    thread.lineage.parentThreadId !== null ||
    thread.forkedFrom !== null ||
    thread.historyOrigin !== undefined ||
    thread.deletedAt !== null ||
    shell.id !== job.threadId ||
    shell.projectId !== job.projectId ||
    shell.activeProviderThreadId !== thread.activeProviderThreadId ||
    shell.goal?.objective !== job.objective
  ) {
    return null;
  }

  const run = projection.runs.find((r) => r.id === job.runId);
  const message = projection.messages.find((m) => m.id === job.messageId);
  if (
    !run ||
    run.threadId !== job.threadId ||
    run.ordinal !== 1 ||
    run.providerInstanceId !== job.providerInstanceId ||
    run.providerThreadId !== thread.activeProviderThreadId ||
    run.userMessageId !== job.messageId ||
    !["running", "waiting", "completed"].includes(run.status) ||
    !message ||
    message.threadId !== job.threadId ||
    message.runId !== run.id ||
    message.role !== "user" ||
    message.createdBy !== "agent" ||
    message.creationSource !== "server" ||
    message.senderThreadId !== expected.senderThreadId ||
    message.text !== expected.text ||
    message.attachments.length !== 0 ||
    message.context !== undefined
  ) {
    return null;
  }

  const provider = projection.providerThreads.find((p) => p.id === thread.activeProviderThreadId);
  if (
    !provider ||
    provider.appThreadId !== job.threadId ||
    provider.driver !== job.driver ||
    provider.providerInstanceId !== job.providerInstanceId ||
    provider.nativeThreadRef?.driver !== job.driver ||
    provider.nativeThreadRef.strength !== "strong" ||
    !provider.nativeThreadRef.nativeId ||
    provider.goal?.objective !== job.objective ||
    provider.goal.status !== shell.goal.status
  ) {
    return null;
  }
  // Codex stores the objective paused before starting the first turn.
  return shell.goal.status === "active" || shell.goal.status === "complete"
    ? shell.goal.status
    : null;
}
