// Fork-only: a message typed to a thread that is on a call carries the same call note a spoken
// turn does. The note says a user message without it ends the call, so a typed turn must keep it.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { currentScreenThreadNote, withScreenThreadNote } from "../screenThread/screenThreadState";
import { voiceTextHintForStyle, withoutVoiceCallNotes } from "./voiceMessageFormat";
import { useVoiceModeStore } from "./voiceModeStore";

/**
 * Gives typed text exactly one live-call note, and one note on which thread is on screen, when
 * the thread is on a call whose replies are read aloud (a muted call is not), and none otherwise. Any note already on the text (a recalled or
 * edited message) is dropped first, so the note always follows the call as it is now. Slash
 * commands stay as typed.
 */
export function withLiveCallNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  text: string,
): string {
  if (text.trimStart().startsWith("/")) return text;
  const typed = withoutVoiceCallNotes(text);
  const threadKey = scopedThreadKey({ environmentId, threadId });
  const { sessions, settings } = useVoiceModeStore.getState();
  const session = sessions[threadKey];
  const note = session && !session.muted ? voiceTextHintForStyle(settings.replyStyle) : null;
  if (!note) return typed;
  return withScreenThreadNote(
    `${typed}\n\n${note}`,
    currentScreenThreadNote({ environmentId, threadId }),
  );
}
