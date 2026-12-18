// Fork-only: a message typed to a thread that is on a call carries the same call note a spoken
// turn does. The note says a user message without it ends the call, so a typed turn must keep it.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { currentScreenThreadNote, withScreenThreadNote } from "../screenThread/screenThreadState";
import { isSecondLookNote } from "./assistant/callHelper/callHelperSecondLook";
import {
  isDirectAudioBoilerplateText,
  voiceTextHintForStyle,
  withoutVoiceCallNotes,
} from "./voiceMessageFormat";
import { useVoiceModeStore } from "./voiceModeStore";

export type TypedMessageSource = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "role" | "text" | "createdBy" | "createdAt" | "scheduledTaskId" | "senderThreadId"
>;

interface TypedMessageInfo {
  readonly text: string;
  readonly atMs: number;
  readonly length: number;
}

/** A spoken turn on a helper call always carries this note; a typed one never does. */
const SPOKEN_TURN = /(^|\n)\[Voice call context:/;
const HELPER_BRIEF = /^\s*\[Voice call request /;

/**
 * Shared filter for a real user-typed message in the call's thread since `sinceMs`:
 * excludes helper briefs, second looks, voice/helper sends (`isOwn`), spoken turns, agents,
 * and scheduled tasks. Returns null when the message is not a real typed message.
 */
export function typedMessageInfo(
  message: TypedMessageSource,
  sinceMs: number,
  isOwn: (id: string) => boolean,
): TypedMessageInfo | null {
  if (message.role !== "user" || message.createdBy !== "user" || isOwn(message.id)) return null;
  if (message.scheduledTaskId !== undefined || message.senderThreadId !== undefined) return null;
  const atMs = DateTime.toEpochMillis(message.createdAt);
  if (atMs < sinceMs) return null;
  if (SPOKEN_TURN.test(message.text) || isDirectAudioBoilerplateText(message.text)) return null;
  if (HELPER_BRIEF.test(message.text) || isSecondLookNote(message.text)) return null;
  const text = withoutVoiceCallNotes(message.text).replace(/\s+/g, " ").trim();
  if (!text) return null;
  return { text, atMs, length: text.length };
}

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
