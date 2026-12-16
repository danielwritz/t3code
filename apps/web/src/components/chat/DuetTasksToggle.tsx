import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import { CircleCheckIcon } from "lucide-react";
import { use } from "react";
import { useRightPanelStore } from "~/rightPanelStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { EverythingNeedsCount } from "../everything-requests/EverythingRequests";
import { matchesEverything, useEverythingThread } from "./duetEverything";
import { DuetTasksContext } from "./DuetTasksContext";
import { useDuetTasks } from "./useDuetTasks";

export interface DuetTasksToggleProps {
  pressed: boolean;
  toggle: () => void;
}

export function DuetTasksToggle({ pressed, toggle }: DuetTasksToggleProps) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Toggle tasks panel`}
      side="bottom"
      render={
        <Toggle
          className="relative shrink-0 [-webkit-app-region:no-drag]"
          variant="ghost"
          size="sm"
          pressed={pressed}
          onPressedChange={toggle}
          aria-label={gt`Toggle tasks panel`}
        >
          <span className="flex items-center gap-2 px-1">
            <CircleCheckIcon className="size-4" />
            <span className="max-sm:hidden">
              <T>Tasks</T>
            </span>
            <NeedsCount />
          </span>
        </Toggle>
      }
    />
  );
}

function NeedsCount() {
  const ref = use(DuetTasksContext)?.threadRef ?? null;
  const [saved] = useEverythingThread();
  return ref && matchesEverything(saved, ref) ? <EverythingNeedsCount everything={ref} /> : null;
}

export function useDuetTasksMenu() {
  const ref = use(DuetTasksContext)?.threadRef;
  return ref
    ? [
        {
          label: msg("Tasks"),
          icon: CircleCheckIcon,
          shortcut: "K",
          available: true,
          disabledReason: "",
          onClick: () => useRightPanelStore.getState().open(ref, "tasks"),
        },
      ]
    : [];
}

function TaskActivity({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { important } = useDuetTasks(threadRef);
  if (!important.some((task) => task.state === "needs_input")) return null;
  return (
    <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning" />
  );
}

export function DuetTasksTabIcon() {
  const ref = use(DuetTasksContext)?.threadRef;
  return (
    <>
      <CircleCheckIcon className="size-3 shrink-0" />
      {ref && <TaskActivity threadRef={ref} />}
    </>
  );
}
