import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts";

interface VoiceEnvironment {
  readonly environmentId: EnvironmentId;
  readonly capabilities: { readonly voiceGoalReceipts?: number };
}

export function voiceSessionId(
  environmentId: EnvironmentId,
  environment: VoiceEnvironment | undefined,
  readSession: () => AuthSessionId | undefined,
) {
  return environment?.environmentId === environmentId &&
    environment.capabilities.voiceGoalReceipts === 1
    ? readSession()
    : undefined;
}
