// Fork-only (#43): the fast conversation needs its server part. A call on a server without it
// stays on today's path: no fast request, no session, no "Fast replies" line.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

interface FastConversationConfig {
  readonly environment: {
    readonly capabilities: {
      readonly voiceFastConversation?: number;
      readonly voiceCallHelper?: number;
    };
  };
}

interface FastConversationSession {
  readonly threadRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly title: string;
  readonly muted: boolean;
  readonly joinedAt?: number;
}

export function supportsFastConversation(config: FastConversationConfig | null | undefined) {
  return config?.environment.capabilities.voiceFastConversation === 1;
}

/** The server can run the call helper, which starts and steers threads during a call. */
export function supportsCallHelper(config: FastConversationConfig | null | undefined) {
  return supportsFastConversation(config) && config?.environment.capabilities.voiceCallHelper === 1;
}

/**
 * The open calls the fast conversation may answer, in call order. `callHelper` is the user's
 * choice; a call uses the helper only when its server has it too.
 */
export function fastConversationCalls(input: {
  readonly sessionOrder: ReadonlyArray<string>;
  readonly sessions: Readonly<Record<string, FastConversationSession | undefined>>;
  readonly configs: ReadonlyMap<EnvironmentId, FastConversationConfig>;
  readonly callHelper?: boolean;
}) {
  return input.sessionOrder.flatMap((callId) => {
    const session = input.sessions[callId];
    if (!session) return [];
    const config = input.configs.get(session.threadRef.environmentId);
    return supportsFastConversation(config)
      ? [
          {
            callId,
            environmentId: session.threadRef.environmentId,
            threadId: session.threadRef.threadId,
            title: session.title,
            muted: session.muted,
            helper: input.callHelper === true && supportsCallHelper(config),
            ...(session.joinedAt === undefined ? {} : { joinedAt: session.joinedAt }),
          },
        ]
      : [];
  });
}
