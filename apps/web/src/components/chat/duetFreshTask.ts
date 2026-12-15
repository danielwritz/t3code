import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { newMessageId, newThreadId } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { readProject, readThreadShell, useQuietThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { taskOwnerOf, taskOwnerTag } from "./duetFreshTask.logic";

/** Threads Add a task started from `host`, which have no lineage link to it. */
export function useAddedTaskShells(host: ScopedThreadRef) {
  return useQuietThreadShells()
    .filter(
      (s) => s.environmentId === host.environmentId && taskOwnerOf(s.source) === host.threadId,
    )
    .map((s) => s.source);
}

const reportBack = (owner: ThreadId) => `

---
This task was added from T3 thread ${owner}. When you finish, send that thread a short summary of the result with your T3 thread-send tool (t3_thread_send).`;

/**
 * Starts `text` as a fresh thread in a new worktree of the host's project, with the host's model
 * and permission mode. Resolves false when the task did not start.
 */
export function useStartFreshTask() {
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });
  return useStableCallback(async (host: ScopedThreadRef, text: string) => {
    const owner = readThreadShell(host);
    if (!owner) return false;
    const { environmentId } = host;
    const project = readProject(scopeProjectRef(environmentId, owner.projectId));
    const threadId = newThreadId();
    const { modelSelection, runtimeMode } = owner;
    const turn = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: text + reportBack(host.threadId),
          attachments: [],
        },
        modelSelection,
        titleSeed: text,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: owner.projectId,
            title: text,
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
          // A plain folder without task folders starts at its root; the server decides.
          prepareWorktree: {
            projectCwd: project?.workspaceRoot ?? "",
            baseBranch: owner.branch ?? "HEAD",
          },
        },
        resendUntilAnswered: true,
      },
    });
    if (turn._tag === "Failure") return false;
    // The task already runs; without the tag it only misses the host's task list.
    await setTag({
      environmentId,
      input: { threadId, tag: taskOwnerTag(host.threadId), tagged: true },
    });
    return true;
  });
}
