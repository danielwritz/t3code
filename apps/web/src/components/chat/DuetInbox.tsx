import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, part, plural, useGT } from "gt-react";
import { ChevronRightIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";
import { useMarkThreadVisited } from "~/hooks/useThreadActions";
import { cn } from "~/lib/utils";
import { EverythingNeeds, useEverythingNeeds } from "../everything-requests/EverythingRequests";
import { Button } from "../ui/button";
import { DuetRowActions } from "./DuetRowActions";
import { DuetTaskRow, TaskStatus } from "./DuetTaskList";
import type { deriveEverythingTasks, DuetJob, DuetTask } from "./duetTasksPanel.logic";

const heading = "flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";
const chevron = "size-3.5 transition-transform duration-150 motion-reduce:transition-none";

/**
 * What the Everything thread's tasks ask of the user, in three sections: what waits for them,
 * what is worth knowing, and the work under way, which stays folded. Only the first is counted.
 */
export function DuetInbox({
  everything,
  tasks,
  open,
  selected,
}: {
  everything: ScopedThreadRef | null;
  tasks: Pick<ReturnType<typeof deriveEverythingTasks>, "updates" | "working">;
  open: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  const needs = useEverythingNeeds(everything);
  const [workingOpen, setWorkingOpen] = useState(false);
  // A thread that waits for the user is shown under Needs you, not as work under way.
  const asking = new Set(
    [...needs.cards, ...needs.notices].map((need) => scopedThreadKey(need.thread)),
  );
  const working = tasks.working.flatMap((job): DuetJob[] => {
    const self = job.self && !asking.has(job.self.key) ? job.self : null;
    const helpers = job.helpers.filter((task) => !asking.has(task.key));
    return self || helpers.length > 0 ? [{ ...job, self, helpers }] : [];
  });

  if (needs.count === 0 && tasks.updates.length === 0 && working.length === 0) {
    return (
      <div className="flex flex-col items-center px-6 py-12 text-center">
        <CircleCheckIcon aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="mt-2 text-sm font-medium text-foreground">
          <T>All quiet</T>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          <T>Nothing needs you right now.</T>
        </p>
      </div>
    );
  }
  return (
    <>
      <h2 className={cn(heading, "mt-6")}>
        <T>Needs you</T>
        {needs.count > 0 && (
          <>
            <span aria-hidden>·</span>
            <span className="text-warning-foreground tabular-nums">{needs.count}</span>
          </>
        )}
      </h2>
      {needs.count > 0 ? (
        <div className="px-2">
          <EverythingNeeds needs={needs} />
        </div>
      ) : (
        <p className="flex items-center gap-2.5 px-2 py-2 text-sm text-muted-foreground">
          <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
          <T>Nothing needs you right now.</T>
        </p>
      )}
      {tasks.updates.length > 0 && (
        <>
          <h2 className={cn(heading, "mt-4")}>
            <T>Findings and updates</T>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{tasks.updates.length}</span>
          </h2>
          <ul className="flex flex-col gap-1">
            {tasks.updates.map((task) => (
              <UpdateRow
                key={task.key}
                task={task}
                open={() => open(task)}
                selected={selected === task.key}
              />
            ))}
          </ul>
        </>
      )}
      {working.length > 0 && (
        <>
          <button
            type="button"
            className={cn(
              heading,
              "mt-4 cursor-pointer rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            )}
            aria-expanded={workingOpen}
            onClick={() => setWorkingOpen(!workingOpen)}
          >
            <T>Working</T>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{working.length}</span>
            <ChevronRightIcon className={cn(chevron, workingOpen && "rotate-90")} />
          </button>
          {workingOpen && (
            <ul className="flex flex-col gap-1">
              {working.map((job) => (
                <JobRows key={job.key} job={job} open={open} selected={selected} />
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

/** Work the user started leaves by Settle; a finished helper marked unread, by reading it. */
function UpdateRow({
  task,
  open,
  selected,
}: {
  task: DuetTask;
  open: () => void;
  selected: boolean;
}) {
  const gt = useGT();
  const markVisited = useMarkThreadVisited();
  const ref = task.context!.ref;
  if (task.update !== "unread") {
    return <DuetTaskRow task={task} actionRef={ref} open={open} selected={selected} />;
  }
  const read = () => markVisited(ref, new Date().toISOString());
  return (
    <DuetTaskRow
      task={task}
      actionRef={ref}
      selected={selected}
      label={gt`Done`}
      open={() => {
        read();
        open();
      }}
      action={
        <DuetRowActions>
          <Button variant="ghost" size="xs" onClick={read}>
            <T>Mark as read</T>
          </Button>
        </DuetRowActions>
      }
    />
  );
}

/** One job: a task the user started, or an owner with its helpers folded inside. */
function JobRows({
  job,
  open,
  selected,
}: {
  job: DuetJob;
  open: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { self, helpers } = job;
  const row = (task: DuetTask, indent: number) => (
    <DuetTaskRow
      key={task.key}
      task={task}
      actionRef={task.context!.ref}
      indent={indent}
      open={() => open(task)}
      selected={selected === task.key}
      label={task.state === "needs_input" ? gt`Waiting for an answer` : undefined}
    />
  );
  if (self && helpers.length === 0) return row(self, 0);
  const count = helpers.length;
  const shown = new Set(helpers.map((task) => task.key));
  // A helper sits under the helper that started it only while that one is listed too.
  const depth = (task: DuetTask) =>
    1 + (task.context?.trail.filter((ancestor) => shown.has(ancestor)).length ?? 0);
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="relative flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{job.title}</span>
          <TaskStatus
            state="working"
            label={gt`${plural(
              { count },
              {
                one: part`${{ count }} helper at work`,
                other: part`${{ count }} helpers at work`,
              },
            )}`}
          />
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(chevron, "shrink-0 text-muted-foreground", expanded && "rotate-90")}
        />
      </button>
      {expanded && (
        <ul className="flex flex-col gap-1">
          {self && row(self, 1)}
          {helpers.map((task) => row(task, depth(task)))}
        </ul>
      )}
    </li>
  );
}
