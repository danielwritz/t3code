// Fork-only: decides whether a finished run asked T3 to take the user to another thread.
// Only the user's own words can move the screen; an agent's message never does.
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { replaceThreadLinks, threadLinkCandidates } from "@t3tools/shared/threadLinks";

import {
  isDirectAudioBoilerplateText,
  stripVoiceConciseHint,
} from "../voice-mode/voiceMessageFormat";

const ASK_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:take|bring|move)\s+me\b/i,
  /\b(?:go|switch|jump)\s+(?:over\s+)?to\b/i,
  /\b(?:open|pull\s+up)\b[^.?!\n]*\bthread\b/i,
];

/** Whether the user's words ask to be taken to another place. */
export function asksToBeTaken(text: string): boolean {
  return ASK_PATTERNS.some((pattern) => pattern.test(text));
}

export interface FocusUserMessage {
  readonly type: "user_message";
  readonly runId: string | null;
  readonly messageId: string;
  readonly createdBy: string;
  readonly scheduledTaskId?: string | undefined;
  readonly senderThreadId?: string | undefined;
  readonly linkedSender?: unknown;
  readonly text: string;
}

export interface FocusAssistantMessage {
  readonly type: "assistant_message";
  readonly runId: string | null;
  readonly text: string;
  readonly streaming: boolean;
}

export type FocusTurnItem =
  | FocusUserMessage
  | FocusAssistantMessage
  | { readonly type: string; readonly runId: string | null };

export interface FocusRun {
  readonly id: string;
  readonly userMessageId: string;
  readonly status: string;
}

/** What a direct-audio clip said: its words, still waiting, or never known. */
export type SpokenWords =
  | { readonly status: "ready"; readonly text: string }
  | { readonly status: "pending" | "unavailable" };

export type FocusDecision =
  | { readonly kind: "none" }
  /** The user asked and the reply names one thread. */
  | { readonly kind: "move"; readonly candidates: ReadonlyArray<ScopedThreadRef> }
  /** The reply names one thread, but the spoken words are not known yet. */
  | { readonly kind: "transcript-pending"; readonly candidates: ReadonlyArray<ScopedThreadRef> }
  /** The reply names one thread and the spoken words never arrived: offer, do not move. */
  | { readonly kind: "offer"; readonly candidates: ReadonlyArray<ScopedThreadRef> };

const NONE: FocusDecision = { kind: "none" };

function isUserMessage(item: FocusTurnItem): item is FocusUserMessage {
  return item.type === "user_message";
}

function isAssistantMessage(item: FocusTurnItem): item is FocusAssistantMessage {
  return item.type === "assistant_message";
}

/** Typed or spoken by the user in a client; never an agent, a scheduled task or another thread. */
function isOwnUserMessage(message: FocusUserMessage): boolean {
  return (
    message.createdBy === "user" &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined
  );
}

/** The one thread other than `self` that the reply links to, as its candidate refs. */
export function singleLinkedThread(
  replyMarkdown: string,
  self: ScopedThreadRef,
): ReadonlyArray<ScopedThreadRef> | null {
  const targets = new Map<string, ReadonlyArray<ScopedThreadRef>>();
  replaceThreadLinks(replyMarkdown, (link) => {
    const candidates = threadLinkCandidates(link, self.environmentId as EnvironmentId);
    const isSelf = candidates.some(
      (ref) => ref.environmentId === self.environmentId && ref.threadId === self.threadId,
    );
    const first = candidates[0];
    if (!isSelf && first) targets.set(`${first.environmentId}/${first.threadId}`, candidates);
    return undefined;
  });
  return targets.size === 1 ? [...targets.values()][0]! : null;
}

const ENDED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

/**
 * Reports each run that ends while it is watched, once. A run already ended when watching
 * starts (a reload, an old thread) is never reported.
 */
export function createRunEndTracker() {
  const live = new Set<string>();
  const reported = new Set<string>();
  return (runs: ReadonlyArray<FocusRun>): ReadonlyArray<FocusRun> => {
    const ended: FocusRun[] = [];
    for (const run of runs) {
      if (!ENDED_STATUSES.has(run.status)) {
        live.add(run.id);
      } else if (live.delete(run.id) && !reported.has(run.id)) {
        reported.add(run.id);
        ended.push(run);
      }
    }
    return ended;
  };
}

/** Whether any of the runs is still going. */
export function hasLiveRun(runs: ReadonlyArray<FocusRun>): boolean {
  return runs.some((run) => !ENDED_STATUSES.has(run.status));
}

/**
 * Decides for a run that just completed. `spokenWords` reads a direct-audio clip's transcript
 * by message id.
 */
export function decideThreadFocus(input: {
  readonly self: ScopedThreadRef;
  readonly run: FocusRun;
  readonly items: ReadonlyArray<FocusTurnItem>;
  readonly spokenWords: (messageId: string) => SpokenWords;
}): FocusDecision {
  const { run, self } = input;
  if (run.status !== "completed") return NONE;
  const runItems = input.items.filter(
    (item) =>
      item.runId === run.id || (isUserMessage(item) && item.messageId === run.userMessageId),
  );
  const userMessages = runItems.filter(isUserMessage);
  const opener = userMessages.find((message) => message.messageId === run.userMessageId);
  if (!opener || !userMessages.every(isOwnUserMessage)) return NONE;

  const replies = runItems.filter(isAssistantMessage);
  if (replies.length === 0 || replies.some((reply) => reply.streaming)) return NONE;
  const candidates = singleLinkedThread(replies.map((reply) => reply.text).join("\n\n"), self);
  if (candidates === null) return NONE;

  let waiting = false;
  let unknown = false;
  for (const message of userMessages) {
    if (isDirectAudioBoilerplateText(message.text)) {
      const words = input.spokenWords(message.messageId);
      if (words.status === "ready") {
        if (asksToBeTaken(words.text)) return { kind: "move", candidates };
      } else if (words.status === "pending") {
        waiting = true;
      } else {
        unknown = true;
      }
    } else if (asksToBeTaken(stripVoiceConciseHint(message.text).text)) {
      return { kind: "move", candidates };
    }
  }
  if (waiting) return { kind: "transcript-pending", candidates };
  return unknown ? { kind: "offer", candidates } : NONE;
}
