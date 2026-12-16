import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ORCHESTRATION_V2_WS_METHODS, VoiceGoalOwner } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "../state/session";
import { environmentThreadShells } from "../state/threads";
import type { CallOrigin } from "../voice-mode/assistant/actionContract";
import {
  createVoiceGoalDelivery,
  type ObserveGoal,
} from "../voice-mode/assistant/voiceGoalDelivery";
import { storeVoiceGoalOnce } from "../voice-mode/assistant/voiceGoalInbox";
import { appAtomRegistry, subscribeAtomChanges } from "./atomRegistry";
import { currentVoiceSession } from "./voiceThreadStatus";

const decodeOwner = Schema.decodeSync(VoiceGoalOwner);
const launch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:voice-goal-launch",
  tag: ORCHESTRATION_V2_WS_METHODS.launchVoiceGoal,
});
const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:voice-goal-read",
  tag: ORCHESTRATION_V2_WS_METHODS.readVoiceGoal,
});
const pending = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:voice-goal-pending",
  tag: ORCHESTRATION_V2_WS_METHODS.pendingVoiceGoals,
});
const acknowledge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:voice-goal-ack",
  tag: ORCHESTRATION_V2_WS_METHODS.ackVoiceGoal,
});

export function bindVoiceGoals(binding: CallOrigin, observe?: ObserveGoal) {
  const environmentId = EnvironmentId.make(binding.environmentId);
  const expectedSessionId = currentVoiceSession(environmentId);
  if (!expectedSessionId) return null;
  const owner = decodeOwner({ origin: binding, expectedSessionId });
  const lifetime = new AbortController();
  const current = () =>
    !lifetime.signal.aborted && currentVoiceSession(environmentId) === expectedSessionId;

  async function run<I, A, E>(
    command: AtomCommand<{ environmentId: EnvironmentId; input: I }, A, E>,
    input: I,
  ) {
    if (!current()) return null;
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      { environmentId, input },
      { signal: lifetime.signal, reportFailure: false },
    );
    return current() && result._tag === "Success" ? result.value : null;
  }

  return createVoiceGoalDelivery(
    owner.origin,
    {
      current,
      launch: (requestId, objective) => run(launch, { ...owner, requestId, objective }),
      read: (requestId) => run(read, { ...owner, requestId }),
      pending: async () => (await run(pending, owner)) ?? [],
      acknowledge: async (requestId, deliveryId) =>
        (await run(acknowledge, { ...owner, requestId, deliveryId })) === true,
      watch: (threadId, changed) =>
        subscribeAtomChanges(
          environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }),
          changed,
        ),
      reconnect: (changed) => {
        const session = subscribeAtomChanges(
          environmentSession.sessionStateAtom(environmentId),
          changed,
        );
        const config = subscribeAtomChanges(
          environmentSession.initialConfigValueAtom(environmentId),
          changed,
        );
        return () => {
          session();
          config();
        };
      },
      close: () => lifetime.abort(),
    },
    storeVoiceGoalOnce,
    observe,
  );
}
