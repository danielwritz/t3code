import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { useThreadActions } from "~/hooks/useThreadActions";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import type { DuetTask } from "./duetTasksPanel.logic";

export function DuetRowActions({ children, dense }: { children: ReactNode; dense?: boolean }) {
  return (
    <div
      data-task-actions
      className={cn(
        "group/task-actions pointer-events-none absolute end-1 flex items-center gap-2 rounded-e-md bg-background py-0.5 pe-0.5 ps-4 opacity-0 transition-opacity [mask-image:linear-gradient(to_right,transparent,black_1rem)] group-hover/task-row:pointer-events-auto group-hover/task-row:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
        dense ? "top-0.5" : "top-1",
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-accent/60 opacity-0 group-hover/task-row:opacity-100 group-has-[:focus-visible]/task-actions:opacity-100"
      />
      {children}
    </div>
  );
}

export function useDuetRowAction(environmentId: EnvironmentId) {
  const gt = useGT();
  const { settleThread, unsettleThread } = useThreadActions();
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const stopWorkflow = useAtomCommand(orchestrationEnvironment.stopWorkflow, {
    reportFailure: false,
  });
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canStopWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState<string | null>(null);

  const act = async ({ key, stop, threadId, canReopen }: DuetTask) => {
    if (busy || (!threadId && !stop)) return;
    setBusy(key);
    const result = stop
      ? stop.kind === "workflow"
        ? await stopWorkflow({ environmentId, input: stop.input })
        : await interrupt({ environmentId, input: stop.input })
      : await (canReopen ? unsettleThread : settleThread)(scopeThreadRef(environmentId, threadId!));
    setBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: stop
          ? gt`Could not stop task`
          : canReopen
            ? gt`Could not reopen task`
            : gt`Failed to settle thread`,
      });
    }
  };
  return (task: DuetTask, inspector = false) => {
    if (!(task.stop?.kind === "workflow" ? canStopWorkflow : canOperate)) return null;
    if (!task.stop && !task.canSettle && !task.canReopen) return null;
    const button = (
      <Button
        variant={task.stop ? "ghost-destructive" : "ghost"}
        size="xs"
        disabled={busy !== null}
        onClick={() => void act(task)}
      >
        {busy === task.key ? (
          <Spinner size="xs" />
        ) : task.stop ? (
          <T>Stop</T>
        ) : task.canReopen ? (
          <T>Reopen</T>
        ) : inspector ? (
          <T>Mark as done</T>
        ) : (
          <T>Settle</T>
        )}
      </Button>
    );
    return inspector ? (
      button
    ) : (
      <DuetRowActions dense={task.state === "resolved"}>{button}</DuetRowActions>
    );
  };
}
