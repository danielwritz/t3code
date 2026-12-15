// Fork-only: a message typed to a thread that is on a call carries the same call note a spoken
// turn does. The note says a user message without it ends the call, so a typed turn must keep it.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { voiceTextHintForStyle } from "./voiceMessageFormat";
import { useVoiceModeStore } from "./voiceModeStore";

/**
 * Adds the live-call note to typed text when the thread is on a call whose replies are read aloud
 * (a muted call is not read aloud). Slash commands stay as typed.
 */
export function withLiveCallNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  text: string,
): string {
  const threadKey = scopedThreadKey({ environmentId, threadId });
  const { sessions, settings } = useVoiceModeStore.getState();
  const session = sessions[threadKey];
  if (!session || session.muted || text.trimStart().startsWith("/")) return text;
  const note = voiceTextHintForStyle(settings.replyStyle);
  return note ? `${text}\n\n${note}` : text;
}
