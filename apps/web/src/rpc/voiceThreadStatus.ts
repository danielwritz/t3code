import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetVoiceThreadStatusInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "../state/session";
import { appAtomRegistry } from "./atomRegistry";
import { voiceSessionId } from "./voiceSession";

const read = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:voice-thread-status",
  tag: ORCHESTRATION_V2_WS_METHODS.getVoiceThreadStatus,
});
const decode = Schema.decodeUnknownSync(OrchestrationV2GetVoiceThreadStatusInput);
type Request = Omit<typeof OrchestrationV2GetVoiceThreadStatusInput.Encoded, "expectedSessionId">;

export function currentVoiceSession(environmentId: EnvironmentId) {
  const config = appAtomRegistry.get(environmentSession.initialConfigValueAtom(environmentId));
  return voiceSessionId(environmentId, config?.environment, () => {
    const current = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
    return current._tag === "Success" && current.value.authenticated
      ? current.value.sessionId
      : undefined;
  });
}

/** Bind once when the call opens. Reconnecting as another session requires a fresh call. */
export function bindVoiceThreadStatus(environmentId: EnvironmentId) {
  const sessionId = () => currentVoiceSession(environmentId);
  const expectedSessionId = sessionId();

  return async (request: Request, signal: AbortSignal) => {
    if (
      signal.aborted ||
      request.origin.environmentId !== environmentId ||
      !expectedSessionId ||
      sessionId() !== expectedSessionId
    ) {
      return null;
    }
    const input = decode({ ...request, expectedSessionId });
    const result = await runAtomCommand(
      appAtomRegistry,
      read,
      { environmentId, input },
      { signal, reportFailure: false },
    );
    return result._tag === "Success" && sessionId() === expectedSessionId ? result.value : null;
  };
}
