import { describe, expect, it } from "vite-plus/test";

import {
  BRIEF_VOICE_TEXT_HINT,
  CONCISE_VOICE_TEXT_HINT,
  DIRECT_AUDIO_BRIEF_PROMPT,
  DIRECT_AUDIO_CONCISE_PROMPT,
  DIRECT_AUDIO_PLAIN_PROMPT,
  directAudioPromptForStyle,
  formatVoiceClipDuration,
  isDirectAudioBoilerplateText,
  stripVoiceConciseHint,
  voiceClipDurationSeconds,
  voiceTextHintForStyle,
} from "./voiceMessageFormat";

describe("voiceMessageFormat", () => {
  it("recognises only Voice Mode's own clip prompts", () => {
    expect(isDirectAudioBoilerplateText(DIRECT_AUDIO_BRIEF_PROMPT)).toBe(true);
    expect(isDirectAudioBoilerplateText(DIRECT_AUDIO_CONCISE_PROMPT)).toBe(true);
    expect(isDirectAudioBoilerplateText(`  ${DIRECT_AUDIO_PLAIN_PROMPT}\n`)).toBe(true);
    expect(isDirectAudioBoilerplateText(`${DIRECT_AUDIO_PLAIN_PROMPT} Also fix the build.`)).toBe(
      false,
    );
    expect(isDirectAudioBoilerplateText("")).toBe(false);
    expect(directAudioPromptForStyle("brief")).toBe(DIRECT_AUDIO_BRIEF_PROMPT);
    expect(directAudioPromptForStyle("normal")).toBe(DIRECT_AUDIO_CONCISE_PROMPT);
    expect(directAudioPromptForStyle("off")).toBe(DIRECT_AUDIO_PLAIN_PROMPT);
  });

  it("strips brief and legacy concise hints from transcribed turns and leaves other text alone", () => {
    expect(stripVoiceConciseHint(`Deploy the fix\n\n${BRIEF_VOICE_TEXT_HINT}`)).toEqual({
      stripped: true,
      text: "Deploy the fix",
    });
    expect(stripVoiceConciseHint(`Deploy the fix\n\n${CONCISE_VOICE_TEXT_HINT}`)).toEqual({
      stripped: true,
      text: "Deploy the fix",
    });
    expect(stripVoiceConciseHint(`${CONCISE_VOICE_TEXT_HINT}\n`)).toEqual({
      stripped: true,
      text: "",
    });
    expect(stripVoiceConciseHint("Deploy the fix")).toEqual({
      stripped: false,
      text: "Deploy the fix",
    });
    // The hint quoted mid-message is the user's own text.
    const quoted = `Why does ${CONCISE_VOICE_TEXT_HINT} show up?`;
    expect(stripVoiceConciseHint(quoted)).toEqual({ stripped: false, text: quoted });
    expect(voiceTextHintForStyle("brief")).toBe(BRIEF_VOICE_TEXT_HINT);
    expect(voiceTextHintForStyle("normal")).toBe(CONCISE_VOICE_TEXT_HINT);
    expect(voiceTextHintForStyle("off")).toBeNull();
  });

  it("reads a Voice Mode clip's length from its WAV size", () => {
    const twoSeconds = 44 + 2 * 32_000;
    expect(
      voiceClipDurationSeconds({
        name: "voice-mxo377rn.wav",
        mimeType: "audio/wav",
        sizeBytes: twoSeconds,
      }),
    ).toBe(2);
    expect(
      voiceClipDurationSeconds({ name: "notes.wav", mimeType: "audio/wav", sizeBytes: twoSeconds }),
    ).toBeNull();
    expect(
      voiceClipDurationSeconds({
        name: "voice-mxo377rn.wav",
        mimeType: "audio/mpeg",
        sizeBytes: twoSeconds,
      }),
    ).toBeNull();
    expect(formatVoiceClipDuration(2)).toBe("0:02");
    expect(formatVoiceClipDuration(1.6)).toBe("0:02");
    expect(formatVoiceClipDuration(0.2)).toBe("0:01");
    expect(formatVoiceClipDuration(75.4)).toBe("1:15");
  });

  it("tells the agent the call holds for every turn, agent messages too, until a plain user message", () => {
    for (const note of [
      BRIEF_VOICE_TEXT_HINT,
      CONCISE_VOICE_TEXT_HINT,
      DIRECT_AUDIO_BRIEF_PROMPT,
      DIRECT_AUDIO_CONCISE_PROMPT,
    ]) {
      expect(note).toContain("This thread is on a live voice call");
      expect(note).toContain("including replies to agent messages and reports from other threads");
      expect(note).toContain("until a user message arrives without this note");
      expect(note).toContain("2–5 word acknowledgement");
      expect(note.split(/\s+/).length).toBeLessThanOrEqual(90);
    }
    expect(BRIEF_VOICE_TEXT_HINT).toContain("no tables, bullet lists, bold, code, file paths");
  });

  it("still cleans turns sent with the notes older builds used", () => {
    const oldBrief =
      '[Voice call: the user is listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.]';
    expect(stripVoiceConciseHint(`Deploy the fix\n\n${oldBrief}`)).toEqual({
      stripped: true,
      text: "Deploy the fix",
    });
    expect(
      stripVoiceConciseHint(
        "Deploy\n\n[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]",
      ),
    ).toEqual({ stripped: true, text: "Deploy" });
    expect(
      isDirectAudioBoilerplateText(
        "Listen to the attached voice clip and reply concisely in clear spoken prose (avoid raw markdown tables or long code dumps unless asked).",
      ),
    ).toBe(true);
    expect(
      isDirectAudioBoilerplateText(
        'Listen to the attached voice clip. The user is on a live voice call listening aloud. If the request needs tools or multi-step work, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running tools. Then give the direct answer in 1–3 short spoken sentences (under ~45 words), with no bullet lists, tables, file paths, or recaps unless asked.',
      ),
    ).toBe(true);
  });
});
