// Fork-only: decides whether a finished run asked T3 to take the user to another thread.
// Only the user's own words can move the screen; an agent's message never does.
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { replaceThreadLinks, threadLinkCandidates } from "@t3tools/shared/threadLinks";

import {
  isDirectAudioBoilerplateText,
  stripVoiceConciseHint,
} from "../voice-mode/voiceMessageFormat";

const CALL_HELPER_DISPATCH_PATTERNS: ReadonlyArray<RegExp> = [
  /^\s*\[Voice call request\b/i,
  /^\s*\[Second look\b/i,
  /^\s*The user cancelled this on the call:\s*"/i,
  /^\s*Your question was(?::\s*"| already answered\.\s*Question:\s*")/i,
  /\r?\n\(Only the part about "[^"]*" is for you\. The rest goes to other threads:/i,
];

const CLOSED_FENCED_CODE_BLOCK =
  /(^|\r?\n)[ \t]*(`{3,10}|~{3,10})[^\r\n]*\r?\n(?:[\s\S]*?\r?\n)?[ \t]*\2[ \t]*(?=\r?\n|$)/g;
const UNCLOSED_FENCED_CODE_BLOCK =
  /(^|\r?\n)[ \t]*(?:`{3,10}[^`\r\n]*|~{3,10}[^~\r\n]*)(?:\r?\n[\s\S]*)?$/g;
const INLINE_CODE = /(`{1,10})[^`\r\n]{1,500}?\1/g;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const SYSTEM_HEADER_LINE =
  /^[ \t]*\[(?:Screen\s+sight(?:\s+ref\b|\s*:|\s+is\s+off\b)|Voice\s+call(?:\s+context\s*:|\s+request\b|\s*:)|Second\s+look\b|On\s+screen\s*:)[^\r\n]*\][ \t]*$/gim;
const INLINE_SYSTEM_HEADER =
  /\[(?:Screen\s+sight(?:\s+ref\b|\s*:|\s+is\s+off\b)|Voice\s+call(?:\s+context\s*:|\s+request\b|\s*:)|Second\s+look\b|On\s+screen\s*:)[^\]]*\]/gi;

const CLAUSE_SPLIT = /(?:[.!?]+(?:\s+|$)|[\r\n;]+)/;
const CLAUSE_LEAD =
  /^(?:(?:(?:hey|hi)(?:\s+[a-z][a-z0-9_-]*(?=,))?|ok(?:ay)?|alright|thanks|thank\s+you|great|cool|sure|yes|yeah|yep|no(?=,)|um+|uh+|wait|well|now|so|then|actually)(?:,\s*|\s+)){0,2}(?:(?:(?:please|just)(?:,\s*|\s+)){1,2}|(?:can|could|would|will)\s+you\s+(?:(?:please|just)\s+)?|please\s+(?:can|could|would|will)\s+you\s+|(?:let['’]?s|let\s+us)\s+|i\s+(?:want|need)\s+(?:you\s+)?to\s+|i(?:['’]d|\s+would)\s+like\s+(?:you\s+)?to\s+)?/i;

const TAKE_ME_BODY = /(?:take|bring|move|switch)\s+me\s+(?:(?:over|back)\s+)?(?:to\s+\S|there\b)/i;

const ASK_PATTERNS: ReadonlyArray<RegExp> = [
  new RegExp(`^${TAKE_ME_BODY.source}`, "i"),
  /^(?:go|switch|jump)\s+(?:(?:over|back)\s+)?to\s+\S/i,
  /^(?:open|pull\s+up)\b.*\bthread\b/i,
];

const MID_CLAUSE_TAKE_ME = new RegExp(
  `(?:\\b(?:and(?:\\s+then)?|then)\\s+(?:(?:please|just)\\s+|(?:can|could|would|will)\\s+you\\s+(?:(?:please|just)\\s+)?)?|,\\s*(?:please|just)\\s+)${TAKE_ME_BODY.source}`,
  "i",
);

/** Whether a user-attributed message was dispatched by Call Helper rather than typed or spoken directly. */
function isCallHelperDispatchText(text: string): boolean {
  return CALL_HELPER_DISPATCH_PATTERNS.some((pattern) => pattern.test(text));
}

function stripNonAskText(text: string): string {
  return stripVoiceConciseHint(text)
    .text.replace(CLOSED_FENCED_CODE_BLOCK, "$1")
    .replace(UNCLOSED_FENCED_CODE_BLOCK, "$1")
    .replace(INLINE_CODE, " ")
    .replace(QUOTED_LINE, "")
    .replace(SYSTEM_HEADER_LINE, "")
    .replace(INLINE_SYSTEM_HEADER, "");
}

/** Whether the user's words ask to be taken to another place. */
export function asksToBeTaken(text: string): boolean {
  if (isCallHelperDispatchText(text)) return false;
  const cleaned = stripNonAskText(text);
  for (const clause of cleaned.split(CLAUSE_SPLIT)) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    const body = trimmed.replace(CLAUSE_LEAD, "");
    if (ASK_PATTERNS.some((pattern) => pattern.test(body)) || MID_CLAUSE_TAKE_ME.test(trimmed)) {
      return true;
    }
  }
  return false;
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

/** Typed or spoken by the user in a client; never an agent, a scheduled task, another thread, or a Call Helper dispatch. */
function isOwnUserMessage(message: FocusUserMessage): boolean {
  return (
    message.createdBy === "user" &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    !isCallHelperDispatchText(message.text)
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
    } else if (asksToBeTaken(message.text)) {
      return { kind: "move", candidates };
    }
  }
  if (waiting) return { kind: "transcript-pending", candidates };
  return unknown ? { kind: "offer", candidates } : NONE;
}
