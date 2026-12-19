// Fork-only: the exact words Voice Mode adds to the turns it sends, and how the timeline
// recognises them so a voice turn reads like a transcript instead of prompt boilerplate.
import { voiceMessageDuration } from "@t3tools/shared/speech";

import { stripScreenThreadNote } from "../screenThread/screenThreadState";
import {
  heardPart,
  isCut,
  LINE_CHARS,
  oneLine,
  STT_WORDS_NOTE,
  unheardPart,
} from "./assistant/callHelper/callHelperWords";
import type { VoiceReplyStyle } from "./voiceModeStore";

/** Bump on any wording change to the notes below, and keep the old notes in the legacy lists. */
export const VOICE_FORMAT_CONTRACT_VERSION = "voice-format@2.0.0";

// Each note is a standing note: it tells the agent the thread stays on a call for every turn that
// follows, agent messages and reports from other threads included, until a user message arrives
// without it. Agent-sent turns are built on T3's server, so the web cannot add a note to them.
// Which other replies stay silent on a call is decided by `voiceReadoutGate`.
const CALL_STATE =
  "This thread is on a live voice call: replies to the user, questions for the user, and anything not routine are read aloud. This holds until a user message arrives without this note; then the call is over; write normally.";
const NEWS_IN_OWN_WORDS =
  "Tell news in your own words: what changed for the user, then what's next. Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids.";
const ACK_BEFORE_TOOLS =
  'If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them.';
const BRIEF_LENGTH =
  "Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.";
const NORMAL_LENGTH =
  "Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.";

/** Appended to transcribed (STT) turns when Brief spoken replies are selected (default). */
export const BRIEF_VOICE_TEXT_HINT = `[Voice call: ${CALL_STATE} ${NEWS_IN_OWN_WORDS} ${ACK_BEFORE_TOOLS} ${BRIEF_LENGTH}]`;
/** Appended to transcribed (STT) turns for Normal spoken replies. */
export const CONCISE_VOICE_TEXT_HINT = `[Voice call: ${CALL_STATE} ${NEWS_IN_OWN_WORDS} ${ACK_BEFORE_TOOLS} ${NORMAL_LENGTH}]`;
/** Sent with a Direct Provider Audio clip when Brief spoken replies are selected (default). */
export const DIRECT_AUDIO_BRIEF_PROMPT = `Listen to the attached voice clip. ${CALL_STATE} ${NEWS_IN_OWN_WORDS} ${ACK_BEFORE_TOOLS} ${BRIEF_LENGTH}`;
/** Sent with a Direct Provider Audio clip when Normal spoken replies are selected. */
export const DIRECT_AUDIO_CONCISE_PROMPT = `Listen to the attached voice clip. ${CALL_STATE} ${NEWS_IN_OWN_WORDS} ${ACK_BEFORE_TOOLS} ${NORMAL_LENGTH}`;
/** Sent with a Direct Provider Audio clip when voice length guidance is off. */
export const DIRECT_AUDIO_PLAIN_PROMPT = "Listen to the attached voice clip and respond.";

/**
 * Notes older builds sent; still matched so earlier turns in the timeline read clean. Each is
 * written out in full, never built from the constants above, so a wording change cannot drop one.
 */
const LEGACY_VOICE_TEXT_HINTS: ReadonlyArray<string> = [
  // Sent from the "own words" line until Dec 19, 2026, when only user-addressed replies became audible.
  '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. Tell news in your own words: what changed for the user, then what\'s next. Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.]',
  '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. Tell news in your own words: what changed for the user, then what\'s next. Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.]',
  // Sent from #56 (Dec 15, 2026) until the "own words" line was added.
  '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.]',
  '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.]',
  // Sent before #56.
  '[Voice call: the user is listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.]',
  "[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]",
];
const LEGACY_DIRECT_AUDIO_PROMPTS: ReadonlyArray<string> = [
  // Sent from the "own words" line until Dec 19, 2026, when only user-addressed replies became audible.
  'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. Tell news in your own words: what changed for the user, then what\'s next. Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.',
  'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. Tell news in your own words: what changed for the user, then what\'s next. Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.',
  // Sent from #56 (Dec 15, 2026) until the "own words" line was added.
  'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.',
  'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.',
  // Sent before #56.
  'Listen to the attached voice clip. The user is on a live voice call listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.',
  "Listen to the attached voice clip and reply concisely in clear spoken prose (avoid raw markdown tables or long code dumps unless asked).",
];

const DIRECT_AUDIO_BOILERPLATE_PROMPTS: ReadonlySet<string> = new Set([
  DIRECT_AUDIO_BRIEF_PROMPT,
  DIRECT_AUDIO_CONCISE_PROMPT,
  DIRECT_AUDIO_PLAIN_PROMPT,
  ...LEGACY_DIRECT_AUDIO_PROMPTS,
]);

const VOICE_TEXT_HINTS: ReadonlyArray<string> = [
  BRIEF_VOICE_TEXT_HINT,
  CONCISE_VOICE_TEXT_HINT,
  ...LEGACY_VOICE_TEXT_HINTS,
];

/** One line of a call's conversation, with how much of it the user heard. */
export interface VoiceCallContextLine {
  readonly speaker: "user" | "helper" | "thread";
  /** The whole line, played or not. */
  readonly text: string;
  /** Thread only: title of the thread that spoke this line aloud. */
  readonly threadTitle?: string;
  /**
   * Set when the voice was stopped: how much of `text` played. 0 means it never played, unless
   * `interrupted`: then how much played is not known.
   */
  readonly heardChars?: number;
  /** Stopped while playing (barge-in, mute or a voice error); how much played is not measured. */
  readonly interrupted?: boolean;
  /**
   * Earlier sentences up to `heardChars` finished playing; the remainder was cut off with unknown
   * playback progress.
   */
  readonly partialUncertain?: boolean;
  /** A request an earlier hand-off already sent to the thread. */
  readonly sent?: boolean;
}

/** What a hand-off knows of the call before its request. */
export interface VoiceCallHandoffContext {
  readonly lines: ReadonlyArray<VoiceCallContextLine>;
  /**
   * When the fast helper began listening, if that was after the call began, so earlier lines
   * never reached it; null when it has no record of the call at all.
   */
  readonly helperSince?: number | null;
}

const CALL_CONTEXT_OPEN = "[Voice call context:";
const CALL_CONTEXT_HEAD = `${CALL_CONTEXT_OPEN} what was said on this call before the request above, oldest first. "Voice" is the fast helper, the call's quick assistant for small talk; it does no work. This is background only: act on the request above.`;
const CALL_CONTEXT_NONE = `${CALL_CONTEXT_OPEN} nothing was said on this call before the request above.]`;
const CALL_CONTEXT_MAX_LINES = 20;
const CALL_CONTEXT_MAX_CHARS = 2_400;

const clockTime = (epochMs: number) =>
  new Date(epochMs).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** One line with the board's labels: who said it aloud, and what the user heard of it. */
function contextLine(line: VoiceCallContextLine): string | null {
  const text = oneLine(line.text);
  if (!text) return null;
  if (line.speaker === "user") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return `User said aloud${line.sent ? " (already sent)" : ""}: ${text}`;
  }
  const thread = line.speaker === "thread";
  const threadTitle = line.threadTitle?.trim();
  const threadLabel = threadTitle ? `Thread "${threadTitle}", read aloud` : "Thread, read aloud";
  if (!isCut(line)) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return thread ? `${threadLabel}: ${text}` : `Voice said aloud: ${text}`;
  }
  const heard = oneLine(heardPart(line));
  if (!heard && line.interrupted) {
    if (thread) {
      return `${threadLabel}, cut off (how much the user heard is not known): "${text}"`;
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return `Voice line, cut off (how much the user heard is not known): "${text}"`;
  }
  if (!heard) {
    if (thread) {
      const prefix = threadTitle ? `Thread "${threadTitle}"` : "Thread";
      return `${prefix} line, never played (the user heard none of it): "${text}"`;
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return `Voice line, never played (the user heard none of it): "${text}"`;
  }
  const unheard = oneLine(unheardPart(line), LINE_CHARS - heard.length);
  if (line.partialUncertain) {
    if (thread) {
      return `${threadLabel} (heard: "${heard}" / cut off during rest, how much heard is not known: "${unheard}")`;
    }
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return `Voice said aloud (heard: "${heard}" / cut off during rest, how much heard is not known: "${unheard}")`;
  }
  if (thread) {
    return `${threadLabel} (cut off; heard: "${heard}" / not heard: "${unheard}")`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
  return `Voice said aloud (cut off; heard: "${heard}" / not heard: "${unheard}")`;
}

/**
 * The call's earlier lines, sent after the request so the thread sees what it builds on. The
 * newest lines win the cap; older ones are dropped and counted. With no lines it says so, so the
 * thread can tell "nothing was said" from "the history was lost".
 */
export function voiceCallContextNote(context: VoiceCallHandoffContext): string {
  const rendered = context.lines.flatMap((line) => contextLine(line) ?? []);
  const kept: string[] = [];
  let chars = 0;
  for (let index = rendered.length - 1; index >= 0; index -= 1) {
    const line = rendered[index]!;
    if (kept.length >= CALL_CONTEXT_MAX_LINES || chars + line.length > CALL_CONTEXT_MAX_CHARS)
      break;
    kept.unshift(line);
    chars += line.length;
  }
  const gap =
    context.helperSince === undefined
      ? null
      : context.helperSince === null
        ? "(The fast helper has no record of this call, so its earlier lines are not available.)"
        : `(The fast helper began listening at ${clockTime(context.helperSince)}; anything said before that is not listed.)`;
  if (kept.length === 0 && gap === null) return CALL_CONTEXT_NONE;
  const dropped = rendered.length - kept.length;
  const body = [
    ...(kept.some((line) => line.startsWith("User said aloud")) ? [STT_WORDS_NOTE] : []),
    ...(gap === null ? [] : [gap]),
    ...(dropped > 0 ? [`(${dropped} earlier lines left out)`] : []),
    ...kept,
  ];
  return `${CALL_CONTEXT_HEAD}\n${body.join("\n")}]`;
}

/** The text before a trailing call-context note, or null when the text does not end in one. */
function withoutCallContext(text: string): string | null {
  if (!text.endsWith("]")) return null;
  // The note starts a line; the same words quoted inside a line are not its start.
  let at = text.lastIndexOf(CALL_CONTEXT_OPEN);
  while (at > 0 && text[at - 1] !== "\n") at = text.lastIndexOf(CALL_CONTEXT_OPEN, at - 1);
  return at >= 0 ? text.slice(0, at).trimEnd() : null;
}

const VOICE_CLIP_NAME = /^voice-[a-z0-9]+\.wav$/i;
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SECOND = 16_000 * 2;

export function voiceTextHintForStyle(style: VoiceReplyStyle): string | null {
  if (style === "brief") return BRIEF_VOICE_TEXT_HINT;
  if (style === "normal") return CONCISE_VOICE_TEXT_HINT;
  return null;
}

export function directAudioPromptForStyle(style: VoiceReplyStyle): string {
  if (style === "brief") return DIRECT_AUDIO_BRIEF_PROMPT;
  if (style === "normal") return DIRECT_AUDIO_CONCISE_PROMPT;
  return DIRECT_AUDIO_PLAIN_PROMPT;
}

/** True when a user message's text is only the prompt Voice Mode sends with a voice clip. */
export function isDirectAudioBoilerplateText(text: string): boolean {
  return DIRECT_AUDIO_BOILERPLATE_PROMPTS.has(stripScreenThreadNote(text).text.trim());
}

/**
 * Removes every voice-call note Voice Mode appended to a turn, old and new, the screen note
 * included, however many are stacked at the end. The text before them is what the user said or
 * typed.
 */
export function stripVoiceConciseHint(text: string): {
  readonly stripped: boolean;
  readonly text: string;
} {
  let rest = text.trimEnd();
  let stripped = false;
  for (;;) {
    const screenNote = stripScreenThreadNote(rest);
    if (screenNote.stripped) {
      rest = screenNote.text;
      stripped = true;
      continue;
    }
    const hint = VOICE_TEXT_HINTS.find((candidate) => rest.endsWith(candidate));
    if (hint !== undefined) {
      rest = rest.slice(0, rest.length - hint.length).trimEnd();
      stripped = true;
      continue;
    }
    const beforeContext = withoutCallContext(rest);
    if (beforeContext === null) break;
    rest = beforeContext;
    stripped = true;
  }
  return stripped ? { stripped, text: rest } : { stripped, text };
}

/** What the user typed or said, without the call guidance Voice Mode added to it. */
export function withoutVoiceCallNotes(text: string): string {
  return stripVoiceConciseHint(text).text;
}

/** Length in seconds of a Voice Mode clip (16 kHz mono 16-bit WAV), or null when unknown. */
export function voiceClipDurationSeconds(file: {
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly sizeBytes: number;
}): number | null {
  const stock = voiceMessageDuration(file);
  if (stock !== null) return stock;
  if (
    (file.mimeType && file.mimeType !== "audio/wav") ||
    !VOICE_CLIP_NAME.test(file.name) ||
    file.sizeBytes <= WAV_HEADER_BYTES
  ) {
    return null;
  }
  return (file.sizeBytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND;
}

/** `0:02`-style clock for a clip length in seconds (rounded to match `AudioPreview`). */
export function formatVoiceClipDuration(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}
