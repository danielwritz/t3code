import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useThreadActions } from "~/hooks/useThreadActions";
import { useEnvironmentScope } from "~/state/session";
import { useQuietThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useDuetTasksBack } from "./DuetTasksContext";
import { canSettleTaskShell } from "./duetTasksPanel.logic";

/** Settle for a task opened from the Tasks panel; on success it goes back to the list. */
export function DuetTaskSettle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const back = useDuetTasksBack();
  const { settleThread } = useThreadActions();
  const shell = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  if (!back || !canOperate || (!busy && !canSettleTaskShell(shell?.source ?? null))) return null;

  const settle = async () => {
    setBusy(true);
    const result = await settleThread(threadRef);
    setBusy(false);
    if (result._tag === "Success") back();
    else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Failed to settle thread` });
    }
  };
  return (
    <Button variant="ghost" size="xs" disabled={busy} onClick={() => void settle()}>
      {busy ? <Spinner size="xs" /> : <T>Settle</T>}
    </Button>
  );
}
