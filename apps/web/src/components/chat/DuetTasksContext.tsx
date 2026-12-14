import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { createContext, use } from "react";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { readEnvironment } from "~/state/environments";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { DuetTask } from "./duetTasksPanel.logic";
import type { useSideChat } from "./useSideChat";

export const DuetTasksContext = createContext<{
  threadRef: ScopedThreadRef | null;
  isServerThread: boolean;
  sideChat: ReturnType<typeof useSideChat>;
  sideChatDisabledReason: string | null;
} | null>(null);

export function openDuetTask(host: ScopedThreadRef, task: DuetTask) {
  const panel = useRightPanelStore.getState();
  const ref = task.context?.ref;
  const linked = task.remote ?? (ref && ref.environmentId !== host.environmentId ? ref : null);
  if (linked) {
    panel.openLinkedThread(host, {
      ...linked,
      viaEnvironmentId: host.environmentId,
      label:
        task.remote?.label ?? readEnvironment(linked.environmentId)?.label ?? linked.environmentId,
      title: task.title,
    });
  } else if (task.threadId) {
    panel.openThread(host, task.threadId);
  } else {
    panel.open(host, "subagents");
  }
}

export function backToDuetTasks(host: ScopedThreadRef) {
  useRightPanelStore.getState().activateSurface(host, "tasks");
}

export function useDuetTasksBack() {
  const ref = use(DuetTasksContext)?.threadRef;
  const present = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, ref).surfaces.some(
      (tab) => tab.kind === "tasks",
    ),
  );
  return present && ref ? () => backToDuetTasks(ref) : null;
}

export function DuetTasksBack({ back }: { back: () => void }) {
  const gt = useGT();
  const label = gt`Back to tasks`;
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button variant="ghost-muted" size="icon-xs" aria-label={label} onClick={back}>
          <ArrowLeftIcon />
        </Button>
      }
    />
  );
}
