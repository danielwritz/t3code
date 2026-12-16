// Fork-only (#43): the fast conversation needs its server part. A call on a server without it
// stays on today's path: no fast request, no session, no "Fast replies" line.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

interface FastConversationConfig {
  readonly environment: { readonly capabilities: { readonly voiceFastConversation?: number } };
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

/** The open calls the fast conversation may answer, in call order. */
export function fastConversationCalls(input: {
  readonly sessionOrder: ReadonlyArray<string>;
  readonly sessions: Readonly<Record<string, FastConversationSession | undefined>>;
  readonly configs: ReadonlyMap<EnvironmentId, FastConversationConfig>;
}) {
  return input.sessionOrder.flatMap((callId) => {
    const session = input.sessions[callId];
    return session && supportsFastConversation(input.configs.get(session.threadRef.environmentId))
      ? [
          {
            callId,
            environmentId: session.threadRef.environmentId,
            threadId: session.threadRef.threadId,
            title: session.title,
            muted: session.muted,
            ...(session.joinedAt === undefined ? {} : { joinedAt: session.joinedAt }),
          },
        ]
      : [];
  });
}
