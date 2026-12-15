import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import {
  useDescendantSubagentShells,
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useReopenedRemoteTasks,
  useThreadRelationshipShells,
} from "~/state/entities";
import { useAddedTaskShells } from "./duetFreshTask";
import { deriveDuetTasks } from "./duetTasksPanel.logic";

export function useDuetTasks(ref: ScopedThreadRef, query = "") {
  const hidden = useHiddenThreadKeys();
  return deriveDuetTasks({
    currentThreadId: ref.threadId,
    projection: useQuietThreadProjection(ref)?.projection,
    shells: useDescendantSubagentShells(ref),
    relationships: [...useThreadRelationshipShells(ref), ...useAddedTaskShells(ref)],
    reopenedRemoteTaskIds: useReopenedRemoteTasks(ref),
    isThreadHidden: (threadId) =>
      hidden.has(threadKey({ environmentId: ref.environmentId, threadId })),
    resolve: useMessages(),
    query,
  });
}
