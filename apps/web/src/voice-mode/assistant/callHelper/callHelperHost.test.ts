import { MessageId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { sendTurnInput } from "./callHelperHost";

it("sends the helper's words in the target thread's own mode", () => {
  const shell = {
    id: ThreadId.make("seed-packets"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-haiku-5-5",
    },
    runtimeMode: "approval-required",
    interactionMode: "plan",
  } as const;
  const input = sendTurnInput(
    shell,
    "Sort the seed packets by month.",
    MessageId.make("m1"),
    "2026-03-02T14:00:00.000Z",
  );
  expect(input).toMatchObject({
    threadId: shell.id,
    modelSelection: shell.modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    dispatchMode: "queue",
  });
});
