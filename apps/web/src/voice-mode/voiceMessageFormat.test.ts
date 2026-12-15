import { describe, expect, it } from "vite-plus/test";

import {
  CONCISE_VOICE_TEXT_HINT,
  DIRECT_AUDIO_CONCISE_PROMPT,
  DIRECT_AUDIO_PLAIN_PROMPT,
  formatVoiceClipDuration,
  isDirectAudioBoilerplateText,
  stripVoiceConciseHint,
  voiceClipDurationSeconds,
} from "./voiceMessageFormat";

describe("voiceMessageFormat", () => {
  it("recognises only Voice Mode's own clip prompts", () => {
    expect(isDirectAudioBoilerplateText(DIRECT_AUDIO_CONCISE_PROMPT)).toBe(true);
    expect(isDirectAudioBoilerplateText(`  ${DIRECT_AUDIO_PLAIN_PROMPT}\n`)).toBe(true);
    expect(isDirectAudioBoilerplateText(`${DIRECT_AUDIO_PLAIN_PROMPT} Also fix the build.`)).toBe(
      false,
    );
    expect(isDirectAudioBoilerplateText("")).toBe(false);
  });

  it("strips the concise hint from transcribed turns and leaves other text alone", () => {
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
    expect(formatVoiceClipDuration(0.2)).toBe("0:01");
    expect(formatVoiceClipDuration(75.4)).toBe("1:15");
  });
});
