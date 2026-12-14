import { useAtomValue } from "@effect/atom-react";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useRightPanelStore } from "~/rightPanelStore";
import { threadFamilies } from "~/state/threads";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { useDuetRowAction } from "./DuetRowActions";
import type { DuetTask } from "./duetTasksPanel.logic";
import { useDuetTasks } from "./useDuetTasks";

function TaskStatus({ state }: { state: Exclude<DuetTask["state"], "resolved"> }) {
  const gt = useGT();
  const working = state === "working";
  const color = state === "ready" ? "text-success-foreground" : "text-warning-foreground";
  return (
    <span
      className={cn("mt-0.5 block text-xs font-normal", working ? "text-info-foreground" : color)}
    >
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        ref={working ? observeVisibleAnimation : undefined}
        className={cn(
          "absolute start-2 top-2.5 size-4",
          working &&
            "text-info motion-safe:visible-animate-spin [--animate-spin:spin_6s_steps(48)_infinite]",
        )}
      >
        <circle
          cx="8"
          cy="8"
          r="6.75"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          pathLength="48"
          strokeDasharray={working ? "3.6 2.4" : undefined}
        />
      </svg>
      {working ? gt`Working` : state === "ready" ? gt`Ready for review` : gt`Needs input`}
    </span>
  );
}

function TaskPreview({ task, open }: { task: DuetTask; open: () => void }) {
  const gt = useGT();
  if (!task.preview) return null;
  return (
    <button
      type="button"
      aria-label={gt`Open preview: ${{ title: task.title }}`}
      onClick={open}
      className="ms-8.5 mt-1 mb-2 block h-24 w-28 cursor-pointer rounded-lg border border-border bg-card p-2.5 text-start shadow-xs/5 transition-shadow duration-150 outline-none hover:border-ring/60 hover:ring-2 hover:ring-ring/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:shadow-none"
    >
      <span aria-hidden className="flex h-full flex-col gap-1">
        <span className="truncate text-4xs font-semibold text-foreground/80">
          {task.preview.heading}
        </span>
        <span className="h-[3px] rounded-full bg-foreground/10" />
        <span className="h-[3px] w-[92%] rounded-full bg-foreground/10" />
        <span className="h-[3px] w-[64%] rounded-full bg-foreground/10" />
        <span className="mt-1 flex items-end justify-between">
          <span className="flex w-2/5 flex-col gap-1">
            <span className="h-[3px] rounded-full bg-foreground/10" />
            <span className="h-[3px] rounded-full bg-foreground/10" />
          </span>
          <span className="flex items-end gap-0.5">
            {[6, 9, 12, 16].map((height) => (
              <span key={height} className="w-1 rounded-xs bg-foreground/20" style={{ height }} />
            ))}
          </span>
        </span>
        <span className="mt-1 h-[3px] w-4/5 rounded-full bg-foreground/10" />
      </span>
    </button>
  );
}

export function DuetTaskList({
  threadRef,
  query,
  isServerThread,
}: {
  threadRef: ScopedThreadRef;
  query: string;
  isServerThread: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  useOpenThreadFamily(threadRef, isServerThread);
  const family = threadFamilyRead(useAtomValue(threadFamilies.familyAtom(environmentId, threadId)));
  const { important, resolved } = useDuetTasks(threadRef, query);
  const action = useDuetRowAction(environmentId);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [searchCollapsed, setSearchCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const searching = query.trim() !== "";
  const expanded = searching ? !searchCollapsed : resolvedOpen;
  const renderRow = (task: DuetTask) => {
    const open = () => {
      const panel = useRightPanelStore.getState();
      if (task.remote)
        panel.openLinkedThread(threadRef, {
          ...task.remote,
          viaEnvironmentId: environmentId,
          title: task.title,
        });
      else if (task.threadId) panel.openThread(threadRef, task.threadId);
      else panel.open(threadRef, "subagents");
    };
    const done = task.state === "resolved";
    return (
      <li key={task.key} className="group/task-row relative motion-safe:animate-step-in">
        <SharedTooltipTrigger
          side="left"
          label={task.title}
          render={
            <button
              type="button"
              onClick={open}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-start transition-colors outline-none group-hover/task-row:bg-accent/60 group-has-[[data-task-actions]_:focus-visible]/task-row:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                done ? "py-1.5 text-muted-foreground" : "py-2",
              )}
            >
              {done ? (
                <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
              ) : (
                <span className="size-4 shrink-0" aria-hidden />
              )}
              <span className="min-w-0 flex-1">
                <span
                  className={cn("block truncate text-sm", !done && "font-medium text-foreground")}
                >
                  {task.title}
                </span>
                {task.state !== "resolved" && <TaskStatus state={task.state} />}
              </span>
            </button>
          }
        />
        {action(task)}
        {task.preview && <TaskPreview task={task} open={open} />}
      </li>
    );
  };
  if (searching && !important.length && !resolved.length)
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        <T>No tasks match</T>
      </p>
    );
  return (
    <>
      {(important.length > 0 || !searching) && (
        <h2 className="mt-6 flex h-7 items-center px-2 text-xs font-medium text-muted-foreground">
          <T>Important</T>
        </h2>
      )}
      {important.length > 0 ? (
        <ul className="flex flex-col gap-1">{important.map(renderRow)}</ul>
      ) : (
        !searching && (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            {isServerThread && family === "pending" ? (
              <>
                <Spinner size="sm" />
                <p className="mt-2 text-xs text-muted-foreground">
                  <T>Loading…</T>
                </p>
              </>
            ) : isServerThread && family === "failed" ? (
              <p className="text-xs text-muted-foreground">
                <T>Could not load tasks</T>
              </p>
            ) : (
              <>
                <CircleCheckIcon aria-hidden className="size-6 text-muted-foreground/60" />
                <p className="mt-2 text-sm font-medium text-foreground">
                  <T>All quiet</T>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <T>Nothing needs you right now.</T>
                </p>
              </>
            )}
          </div>
        )
      )}
      {resolved.length > 0 && (
        <>
          <button
            type="button"
            className="mt-4 flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            aria-expanded={expanded}
            onClick={() => (searching ? setSearchCollapsed(expanded) : setResolvedOpen(!expanded))}
          >
            <T>Resolved</T>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{resolved.length}</span>
            <ChevronRightIcon
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                expanded && "rotate-90",
              )}
            />
          </button>
          {expanded && (
            <>
              <ul>{(showAll || searching ? resolved : resolved.slice(0, 5)).map(renderRow)}</ul>
              {!showAll && !searching && resolved.length > 5 && (
                <div className="px-2 text-xs">
                  <InlineButton
                    tone="muted"
                    onClick={() => setShowAll(true)}
                  >{gt`Show all ${{ count: resolved.length }}`}</InlineButton>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
