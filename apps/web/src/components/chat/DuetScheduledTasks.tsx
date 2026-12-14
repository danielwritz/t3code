import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ScheduledTask,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CalendarClockIcon, ClockIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { taskScheduleLine } from "./ThreadAutomationsPanel";
import { DuetRowActions } from "./DuetRowActions";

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
        <ul className="flex flex-col gap-1">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="group/task-row relative flex items-start gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-accent/60 has-[:focus-visible]:bg-accent/60"
            >
              <span className="relative mt-0.5 shrink-0">
                <ClockIcon
                  aria-hidden
                  className={cn("size-4 text-muted-foreground", !task.enabled && "opacity-50")}
                />
                {task.lastRunStatus === "failed" && (
                  <span
                    aria-label={gt`Last run failed`}
                    role="img"
                    className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-destructive"
                  />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    "block truncate text-sm font-medium",
                    !task.enabled && "text-muted-foreground",
                  )}
                >
                  {task.title}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {taskScheduleLine(task, format, data.timeZone, m)}
                </span>
              </span>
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
                        {busy === task.id ? (
                          <Spinner size="xs" />
                        ) : (
                          <PlayIcon className="size-3.5" />
                        )}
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
            </li>
          ))}
        </ul>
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
