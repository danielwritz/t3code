// Fork-only: the exact words Voice Mode adds to the turns it sends, and how the timeline
// recognises them so a voice turn reads like a transcript instead of prompt boilerplate.
import { voiceMessageDuration } from "@t3tools/shared/speech";

import type { VoiceReplyStyle } from "./voiceModeStore";

/** Appended to transcribed (STT) turns when Brief spoken replies are selected (default). */
export const BRIEF_VOICE_TEXT_HINT =
  '[Voice call: the user is listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.]';
/** Appended to transcribed (STT) turns for Normal spoken replies (and matched on older turns). */
export const CONCISE_VOICE_TEXT_HINT =
  "[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]";
/** Sent with a Direct Provider Audio clip when Brief spoken replies are selected (default). */
export const DIRECT_AUDIO_BRIEF_PROMPT =
  'Listen to the attached voice clip. The user is on a live voice call listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.';
/** Sent with a Direct Provider Audio clip when Normal spoken replies are selected (and matched on older turns). */
export const DIRECT_AUDIO_CONCISE_PROMPT =
  "Listen to the attached voice clip and reply concisely in clear spoken prose (avoid raw markdown tables or long code dumps unless asked).";
/** Sent with a Direct Provider Audio clip when voice length guidance is off. */
export const DIRECT_AUDIO_PLAIN_PROMPT = "Listen to the attached voice clip and respond.";

const DIRECT_AUDIO_BOILERPLATE_PROMPTS: ReadonlySet<string> = new Set([
  DIRECT_AUDIO_BRIEF_PROMPT,
  DIRECT_AUDIO_CONCISE_PROMPT,
  DIRECT_AUDIO_PLAIN_PROMPT,
]);

const VOICE_TEXT_HINTS: ReadonlyArray<string> = [BRIEF_VOICE_TEXT_HINT, CONCISE_VOICE_TEXT_HINT];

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
  return DIRECT_AUDIO_BOILERPLATE_PROMPTS.has(text.trim());
}

/** Removes any voice-call reply hint Voice Mode appends to transcribed turns. */
export function stripVoiceConciseHint(text: string): {
  readonly stripped: boolean;
  readonly text: string;
} {
  const trimmedEnd = text.trimEnd();
  for (const hint of VOICE_TEXT_HINTS) {
    if (trimmedEnd.endsWith(hint)) {
      return {
        stripped: true,
        text: trimmedEnd.slice(0, trimmedEnd.length - hint.length).trimEnd(),
      };
    }
  }
  return { stripped: false, text };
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
