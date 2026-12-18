import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  reportedScheduledRunStatus,
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, getLocale, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, CalendarClockIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatShortTimestamp } from "~/timestampFormat";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { taskScheduleLine } from "./ThreadAutomationsPanel";
import { DuetRowActions } from "./DuetRowActions";
import { MapChips, useMapFilter } from "./DuetWorkMap";
import { overdueDay, scheduleBucket, scheduleDays } from "./duetWorkMap.logic";

const heading = "mt-4 flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";

/**
 * The scheduled tasks as a map of the days ahead: each task under its next run, with how its last
 * run went and the thread that owns it.
 */
export function DuetScheduledTasks({
  threadRef,
  global = false,
  query,
}: {
  threadRef: Pick<ScopedThreadRef, "environmentId"> & Partial<ScopedThreadRef>;
  global?: boolean;
  query: string;
}) {
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const shells = useQuietThreadShells();
  const [hidden, toggleChip] = useMapFilter("scheduled");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error } = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
    m,
  );
  const canRun = useAtomValue(serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId));
  const canToggle = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });

  const act = async (task: ScheduledTask, action: "run" | "toggle") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(task.id);
    const result =
      action === "run"
        ? await run({ environmentId, input: { id: task.id } })
        : await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } });
    setBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: action === "run" ? gt`Could not run automation` : gt`Could not update automation`,
      });
    }
  };
  const matches = (data?.tasks ?? []).filter((task) =>
    task.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const bound = matches.filter((task) => task.threadId === threadId);
  const tasks = global
    ? matches
    : all
      ? [...bound, ...matches.filter((task) => task.threadId !== threadId)]
      : bound;
  const counts = { failed: 0, on: 0, off: 0 };
  for (const task of tasks) counts[scheduleBucket(task)] += 1;
  const shown = tasks.filter((task) => !hidden.has(scheduleBucket(task)));
  const days = scheduleDays(shown, now);
  const untimed = shown.filter((task) => task.enabled && task.nextRunAt === null);
  const signalled = untimed.filter((task) => task.schedule.type === "webhook");
  const spent = untimed.filter((task) => task.schedule.type !== "webhook");
  const off = shown.filter((task) => !task.enabled);
  const titles = new Map(
    shells.flatMap((shell) =>
      shell.environmentId === environmentId ? [[shell.id, shell.title] as const] : [],
    ),
  );

  const openOwner = (owner: ThreadId) => {
    if (threadId) {
      useRightPanelStore.getState().openThread(scopeThreadRef(environmentId, threadId), owner);
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, owner)),
      });
    }
  };
  const owner = (task: ScheduledTask) => {
    const id = task.threadId;
    if (id === null) {
      return scheduledTaskThreadMode(task) === "new_thread"
        ? gt`Starts a new thread each run`
        : gt`Starts its thread on the first run`;
    }
    if (id === threadId) return gt`Runs in this thread`;
    const title = titles.get(id);
    // Not guessed: a thread this window has not loaded has no name to show.
    if (title === undefined) return gt`Its thread is not loaded here`;
    return (
      <button
        type="button"
        onClick={() => openOwner(id)}
        className="flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-start outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
      >
        <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{title}</span>
      </button>
    );
  };
  const result = (task: ScheduledTask) => {
    const status = reportedScheduledRunStatus(task);
    if (status === "never") return gt`Never ran yet`;
    if (status === "running") {
      return <span className="text-info-foreground">{gt`Running now`}</span>;
    }
    if (status === "queued") return gt`Last run waits in the thread's queue`;
    if (status === "failed") {
      const reason = task.lastRunError?.trim();
      return (
        <span className="text-destructive">
          {reason ? gt`Last run failed: ${{ reason }}` : gt`Last run failed`}
        </span>
      );
    }
    return (
      <>
        <span className="text-success-foreground">{gt`Last run OK`}</span>
        {task.lastRunAt !== null && (
          <>
            {" · "}
            <ScheduledRelativeLabel value={task.lastRunAt} />
          </>
        )}
      </>
    );
  };
  const card = (task: ScheduledTask) => (
    <div
      className={cn(
        "group/task-row relative min-w-0 rounded-lg border bg-card/60 p-2.5",
        scheduleBucket(task) === "failed" ? "border-destructive/36" : "border-border/70",
      )}
    >
      <span
        className={cn(
          "line-clamp-2 text-sm font-medium break-words pointer-coarse:pe-20",
          !task.enabled && "text-muted-foreground",
        )}
      >
        {task.title}
      </span>
      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
        {taskScheduleLine(task, format, data?.timeZone, m)}
      </span>
      <span className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground">
        {result(task)}
      </span>
      <span className="mt-1 block truncate text-xs text-muted-foreground">{owner(task)}</span>
      <DuetRowActions>
        {task.schedule.type !== "webhook" && (
          <SharedTooltipTrigger
            label={gt`Run now`}
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Run ${{ title: task.title }} now`}
                disabled={!canRun || busy !== null}
                onClick={() => void act(task, "run")}
              >
                {busy === task.id ? <Spinner size="xs" /> : <PlayIcon className="size-3.5" />}
              </Button>
            }
          />
        )}
        <Switch
          size="sm"
          checked={task.enabled}
          disabled={!canToggle || busy !== null}
          aria-label={gt`Enable ${{ title: task.title }}`}
          onCheckedChange={() => void act(task, "toggle")}
        />
      </DuetRowActions>
    </div>
  );
  const list = (title: string, items: readonly ScheduledTask[]) =>
    items.length > 0 && (
      <section>
        <h3 className={heading}>
          {title}
          <span aria-hidden>·</span>
          <span className="tabular-nums">{items.length}</span>
        </h3>
        <ul className="flex flex-col gap-2 px-2">
          {items.map((task) => (
            <li key={task.id}>{card(task)}</li>
          ))}
        </ul>
      </section>
    );
  const dayName = (day: number, first: ScheduledTask) =>
    day === 0
      ? gt`Today`
      : day === 1
        ? gt`Tomorrow`
        : new Date(first.nextRunAt!).toLocaleDateString(getLocale(), {
            weekday: "long",
            month: "short",
            day: "numeric",
          });
  return (
    <>
      {error ? (
        <p role="alert" className="px-2 py-8 text-center text-xs text-muted-foreground">
          {error}
        </p>
      ) : !data ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <Spinner size="sm" />
          <T>Loading…</T>
        </div>
      ) : tasks.length === 0 && query.trim() ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          <T>No tasks match</T>
        </p>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-12 text-sm font-medium">
          <CalendarClockIcon aria-hidden className="size-6 text-muted-foreground/60" />
          <T>Nothing scheduled</T>
        </div>
      ) : (
        <>
          <MapChips
            label={gt`Show tasks that are`}
            hidden={hidden}
            toggle={toggleChip}
            chips={[
              { id: "failed", label: gt`Failed last time`, count: counts.failed },
              { id: "on", label: gt`On`, count: counts.on },
              { id: "off", label: gt`Off`, count: counts.off },
            ]}
          />
          {days.map(({ day, tasks: due }) => (
            <section key={day}>
              <h3 className={heading}>
                {dayName(day, due[0]!)}
                <span aria-hidden>·</span>
                <span className="tabular-nums">{due.length}</span>
              </h3>
              <ul className="px-2">
                {due.map((task, index) => {
                  // An overdue run from an earlier day shows its date above the clock time.
                  const dateOf = (at: string) =>
                    overdueDay(at, now)
                      ? new Date(at).toLocaleDateString(getLocale(), {
                          month: "short",
                          day: "numeric",
                        })
                      : null;
                  const clock = formatShortTimestamp(task.nextRunAt!, format);
                  const date = dateOf(task.nextRunAt!);
                  const before = due[index - 1];
                  const repeat =
                    before !== undefined &&
                    formatShortTimestamp(before.nextRunAt!, format) === clock &&
                    dateOf(before.nextRunAt!) === date;
                  const time = (
                    <>
                      {date !== null && <span className="block">{date}</span>}
                      {clock}
                    </>
                  );
                  return (
                    <li key={task.id} className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2">
                      <span className="pt-2.5 text-end text-xs text-muted-foreground tabular-nums">
                        {repeat ? <span className="sr-only">{time}</span> : time}
                      </span>
                      <div className="border-s border-border/70 ps-2 pb-2">{card(task)}</div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {list(gt`Runs on a signal`, signalled)}
          {list(gt`No next run`, spent)}
          {list(gt`Off`, off)}
          {shown.length === 0 && (
            <p className="mt-4 px-2 text-xs text-muted-foreground">
              {gt`Nothing to show. Switch a chip on.`}
            </p>
          )}
        </>
      )}
      <div className="mt-3 flex flex-col items-start gap-1 px-2 text-xs">
        {!global && (
          <InlineButton tone="muted" aria-pressed={all} onClick={() => setAll(!all)}>
            {all ? gt`Show this thread only` : gt`Show all in this environment`}
          </InlineButton>
        )}
        <InlineButton
          tone="muted"
          onClick={() =>
            void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } })
          }
        >
          <T>Manage scheduled tasks</T>
        </InlineButton>
      </div>
    </>
  );
}
