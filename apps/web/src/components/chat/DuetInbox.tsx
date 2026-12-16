import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, part, plural, useGT } from "gt-react";
import { ChevronRightIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";
import { useMarkThreadVisited } from "~/hooks/useThreadActions";
import { cn } from "~/lib/utils";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadDetails } from "~/state/threads";
import {
  EverythingNeeds,
  EverythingSnoozed,
  useEverythingNeeds,
} from "../everything-requests/EverythingRequests";
import { Button } from "../ui/button";
import { DuetRowActions } from "./DuetRowActions";
import { DuetTaskRow, TaskStatus } from "./DuetTaskList";
import { MailLines, OtherMailRow, useEverythingMail } from "./EverythingMail";
import { placeMail, type Mail } from "./everythingMail.logic";
import {
  userSentence,
  worthKnowingLine,
  type deriveEverythingTasks,
  type DuetJob,
  type DuetTask,
} from "./duetTasksPanel.logic";

const heading = "flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";
const chevron = "size-3.5 transition-transform duration-150 motion-reduce:transition-none";

/**
 * A job's sentence from the final reply of the run that ended. Reading it subscribes to the job's
 * thread, over this window's own connection to the job's environment.
 */
const reportAtom = Atom.family((key: string) => {
  const [thread = "", runId] = key.split("\u0000");
  const ref = parseScopedThreadKey(thread);
  return Atom.make((get) => {
    if (!ref) return { sentence: null, unreachable: false };
    const reply = get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref)).findLast(
      ({ item }) =>
        item.type === "assistant_message" && item.runId === runId && item.delivery !== "async",
    );
    const text =
      reply && get(environmentThreadDetails.assistantMessageTextAtom(ref, reply.item.id));
    // While the window first connects, or once the reply is here, the machine is not out of reach.
    const phase = get(environmentPresentations.connectionPhaseAtom(ref.environmentId));
    const unreachable = !reply && phase !== "connected" && phase !== "connecting";
    return { sentence: userSentence(text), unreachable };
  });
});
const reportsAtom = Atom.family((keys: string) =>
  Atom.make((get) => (keys ? keys.split("\n").map((key) => get(reportAtom(key))) : [])),
);

function useWorthKnowing(updates: readonly DuetTask[]) {
  const reports = useAtomValue(
    reportsAtom(updates.map((task) => `${task.key}\u0000${task.runId ?? ""}`).join("\n")),
  );
  return updates.flatMap((task, index) => {
    const report = reports[index];
    const line = worthKnowingLine(task, report?.sentence ?? null, report?.unreachable ?? false);
    return line ? [{ task, line }] : [];
  });
}
type Known = ReturnType<typeof useWorthKnowing>[number];

/**
 * What the Everything thread's tasks ask of the user, in three sections: what waits for them,
 * what is worth knowing, and the work under way, which stays folded. Only the first is counted.
 */
export function DuetInbox({
  tasks,
  ...props
}: Omit<Parameters<typeof InboxView>[0], "known" | "tasks"> & {
  tasks: Pick<ReturnType<typeof deriveEverythingTasks>, "updates" | "working" | "jobs">;
}) {
  return <InboxView {...props} tasks={tasks} known={useWorthKnowing(tasks.updates)} />;
}

function InboxView({
  everything,
  tasks,
  known,
  open,
  selected,
}: {
  everything: ScopedThreadRef | null;
  tasks: Pick<ReturnType<typeof deriveEverythingTasks>, "working" | "jobs">;
  known: Known[];
  open: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  const gt = useGT();
  const needs = useEverythingNeeds(everything);
  const [workingOpen, setWorkingOpen] = useState(false);
  // A thread that waits for the user is shown under Needs you or Snoozed, not as work under way.
  const asking = new Set(
    [...needs.cards, ...needs.notices, ...needs.snoozed].map((need) =>
      scopedThreadKey(need.thread),
    ),
  );
  const working = tasks.working.flatMap((job): DuetJob[] => {
    const self = job.self && !asking.has(job.self.key) ? job.self : null;
    const helpers = job.helpers.filter((task) => !asking.has(task.key));
    return self || helpers.length > 0 ? [{ ...job, self, helpers }] : [];
  });
  // Other threads' messages to Everything, each in its job's Working row or under From other threads.
  const mail = placeMail(
    useEverythingMail(everything),
    tasks.jobs,
    new Set(working.map((job) => job.key)),
  );
  const rows = working.length + (mail.others.length > 0 ? 1 : 0);

  if (needs.count === 0 && needs.snoozed.length === 0 && known.length === 0 && rows === 0) {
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
      <EverythingSnoozed needs={needs} />
      {known.length > 0 && (
        <>
          <h2 className={cn(heading, "mt-4")}>
            <T>Worth knowing</T>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{known.length}</span>
          </h2>
          <ul className="flex flex-col gap-1">
            {known.map((row) => (
              <KnownRow
                key={row.task.key}
                {...row}
                open={() => open(row.task)}
                selected={selected === row.task.key}
              />
            ))}
          </ul>
        </>
      )}
      {rows > 0 && (
        <>
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              className={cn(
                heading,
                "cursor-pointer rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
              )}
              aria-expanded={workingOpen}
              onClick={() => setWorkingOpen(!workingOpen)}
            >
              <T>Working</T>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{rows}</span>
              <ChevronRightIcon className={cn(chevron, workingOpen && "rotate-90")} />
            </button>
            {mail.toRead > 0 && (
              <span className="ms-auto flex items-center gap-1.5 pe-2 text-xs text-info-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-info" />
                {gt`Everything has ${{ count: mail.toRead }} to read`}
              </span>
            )}
          </div>
          {workingOpen && (
            <ul className="flex flex-col gap-1">
              {working.map((job) => (
                <JobRows
                  key={job.key}
                  job={job}
                  mail={mail.byJob.get(job.key) ?? []}
                  open={open}
                  selected={selected}
                />
              ))}
              <OtherMailRow mail={mail.others} />
            </ul>
          )}
        </>
      )}
    </>
  );
}

/** One sentence worth knowing, the job's name under it. */
function KnownRow({
  task,
  line,
  open,
  selected,
}: Known & {
  open: () => void;
  selected: boolean;
}) {
  const gt = useGT();
  const markVisited = useMarkThreadVisited();
  const ref = task.context!.ref;
  const read = () => markVisited(ref, new Date().toISOString());
  return (
    <DuetTaskRow
      task={task}
      actionRef={ref}
      selected={selected}
      label={task.title}
      heading={
        line.kind === "sentence"
          ? line.text
          : line.kind === "failed"
            ? gt`Stopped with an error`
            : gt`Finished`
      }
      open={() => {
        if (task.clearsOnRead) read();
        open();
      }}
      action={
        task.clearsOnRead ? (
          <DuetRowActions>
            <Button variant="ghost" size="xs" onClick={read}>
              <T>Got it</T>
            </Button>
          </DuetRowActions>
        ) : undefined
      }
    />
  );
}

/** One job of Everything, a task the user started, or another owner: helpers folded inside. */
function JobRows({
  job,
  mail,
  open,
  selected,
}: {
  job: DuetJob;
  /** Messages the job's threads sent to Everything, newest first. */
  mail: readonly Mail[];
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
  if (self && helpers.length === 0) {
    return mail.length > 0 ? (
      <DuetTaskRow
        task={self}
        actionRef={self.context!.ref}
        open={() => open(self)}
        selected={selected === self.key}
        label={self.state === "needs_input" ? gt`Waiting for an answer` : undefined}
      >
        <MailLines mail={mail} />
      </DuetTaskRow>
    ) : (
      row(self, 0)
    );
  }
  const count = helpers.length;
  const shown = new Set([...helpers, ...(self ? [self] : [])].map((task) => task.key));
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
      <MailLines mail={mail} />
      {expanded && (
        <ul className="flex flex-col gap-1">
          {self && row(self, 1)}
          {helpers.map((task) => row(task, depth(task)))}
        </ul>
      )}
    </li>
  );
}
