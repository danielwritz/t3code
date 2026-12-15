// Fork-only: the exact words Voice Mode adds to the turns it sends, and how the timeline
// recognises them so a voice turn reads like a transcript instead of prompt boilerplate.
import { voiceMessageDuration } from "@t3tools/shared/speech";

/** Appended to transcribed (STT) turns so the agent keeps its spoken reply short. */
export const CONCISE_VOICE_TEXT_HINT =
  "[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]";
/** Sent with a Direct Provider Audio clip when concise replies are on. */
export const DIRECT_AUDIO_CONCISE_PROMPT =
  "Listen to the attached voice clip and reply concisely in clear spoken prose (avoid raw markdown tables or long code dumps unless asked).";
/** Sent with a Direct Provider Audio clip when concise replies are off. */
export const DIRECT_AUDIO_PLAIN_PROMPT = "Listen to the attached voice clip and respond.";

const VOICE_CLIP_NAME = /^voice-[a-z0-9]+\.wav$/i;
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SECOND = 16_000 * 2;

/** True when a user message's text is only the prompt Voice Mode sends with a voice clip. */
export function isDirectAudioBoilerplateText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === DIRECT_AUDIO_CONCISE_PROMPT || trimmed === DIRECT_AUDIO_PLAIN_PROMPT;
}

/** Removes the concise-reply hint Voice Mode appends to transcribed turns. */
export function stripVoiceConciseHint(text: string): {
  readonly stripped: boolean;
  readonly text: string;
} {
  const trimmedEnd = text.trimEnd();
  if (!trimmedEnd.endsWith(CONCISE_VOICE_TEXT_HINT)) return { stripped: false, text };
  return {
    stripped: true,
    text: trimmedEnd.slice(0, trimmedEnd.length - CONCISE_VOICE_TEXT_HINT.length).trimEnd(),
  };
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

/** `0:02`-style clock for a clip length in seconds. */
export function formatVoiceClipDuration(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}
