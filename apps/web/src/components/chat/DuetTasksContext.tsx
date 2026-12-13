import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { createContext, use } from "react";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { useSideChat } from "./useSideChat";

export const DuetTasksContext = createContext<{
  threadRef: ScopedThreadRef | null;
  isServerThread: boolean;
  sideChat: ReturnType<typeof useSideChat>;
  sideChatDisabledReason: string | null;
} | null>(null);

export function useDuetTasksBack() {
  const ref = use(DuetTasksContext)?.threadRef;
  const present = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, ref).surfaces.some(
      (tab) => tab.kind === "tasks",
    ),
  );
  return present && ref ? () => useRightPanelStore.getState().activateSurface(ref, "tasks") : null;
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
