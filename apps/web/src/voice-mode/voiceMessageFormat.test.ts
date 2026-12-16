import { describe, expect, it } from "vite-plus/test";

import { recallableComposerPrompt } from "../components/chat/composerPromptHistory";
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
  voiceCallContextNote,
  voiceClipDurationSeconds,
  voiceTextHintForStyle,
  withoutVoiceCallNotes,
} from "./voiceMessageFormat";

describe("voiceMessageFormat", () => {
  it("sends the call's earlier lines after the request, and the bubble shows only the request", () => {
    const note = voiceCallContextNote({
      lines: [
        { speaker: "user", text: "will it rain" },
        { speaker: "helper", text: "Rain after\n9 PM, so bring the lamps in.", cutOff: true },
      ],
    });
    expect(note).toBe(
      "[Voice call context: what was said on this call before the request above, oldest first. The fast helper is the call's quick assistant for small talk; it does no work. This is background only: act on the request above.\nUser: will it rain\nFast helper (cut off): Rain after 9 PM, so bring the lamps in.]",
    );
    const sent = `keep the porch lamp off tonight\n\n${note}\n\n${BRIEF_VOICE_TEXT_HINT}`;
    expect(stripVoiceConciseHint(sent)).toEqual({
      stripped: true,
      text: "keep the porch lamp off tonight",
    });
    expect(withoutVoiceCallNotes(note)).toBe("");
  });

  it("says plainly when nothing was said before, and when the helper's record is incomplete", () => {
    const none = voiceCallContextNote({ lines: [{ speaker: "user", text: "  " }] });
    expect(none).toBe(
      "[Voice call context: nothing was said on this call before the request above.]",
    );
    expect(stripVoiceConciseHint(`dim the lamps\n\n${none}\n\n${BRIEF_VOICE_TEXT_HINT}`)).toEqual({
      stripped: true,
      text: "dim the lamps",
    });

    const late = voiceCallContextNote({
      lines: [{ speaker: "user", text: "water the ferns", sent: true }],
      helperSince: Date.parse("2026-12-15T21:14:00.000Z"),
    });
    expect(late).toMatch(
      /\n\(The fast helper began listening at \d{1,2}:\d{2} [AP]M; anything said before that is not listed\.\)\nUser \(already sent\): water the ferns\]$/,
    );
    expect(voiceCallContextNote({ lines: [], helperSince: null })).toContain(
      "(The fast helper has no record of this call, so its earlier lines are not available.)]",
    );
    expect(withoutVoiceCallNotes(`dim the lamps\n\n${late}`)).toBe("dim the lamps");
  });

  it("keeps the newest lines under the cap and counts the ones left out", () => {
    const lines = Array.from({ length: 28 }, (_, index) => ({
      speaker: index % 2 === 0 ? ("user" as const) : ("helper" as const),
      text: `garden line ${index + 1}`,
    }));
    const note = voiceCallContextNote({ lines });
    expect(note).toContain("(8 earlier lines left out)");
    expect(note).not.toContain("garden line 8\n");
    expect(note).toContain("User: garden line 9");
    expect(note.endsWith("Fast helper: garden line 28]")).toBe(true);

    const long = voiceCallContextNote({
      lines: Array.from({ length: 12 }, () => ({
        speaker: "user" as const,
        text: "lamp ".repeat(100),
      })),
    });
    expect(long.length).toBeLessThan(3_000);
    expect(long).toContain("earlier lines left out");
  });

  it("does not strip the context words when the user only quotes them", () => {
    const quoted = "what does [Voice call context: mean]";
    expect(stripVoiceConciseHint(quoted)).toEqual({ stripped: false, text: quoted });
  });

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
      expect(note.split(/\s+/).length).toBeLessThanOrEqual(120);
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

  it("asks every call note for news in the agent's own words, without internal names", () => {
    for (const note of [
      BRIEF_VOICE_TEXT_HINT,
      CONCISE_VOICE_TEXT_HINT,
      DIRECT_AUDIO_BRIEF_PROMPT,
      DIRECT_AUDIO_CONCISE_PROMPT,
    ]) {
      expect(note).toContain("Tell news in your own words");
      expect(note).toContain("never quote a report or say task titles");
    }
  });

  it("still gives a report, title or number when the user asks for it", () => {
    for (const note of [
      BRIEF_VOICE_TEXT_HINT,
      CONCISE_VOICE_TEXT_HINT,
      DIRECT_AUDIO_BRIEF_PROMPT,
      DIRECT_AUDIO_CONCISE_PROMPT,
    ]) {
      // "Which PR is that?" or "read me the report" must not be refused on a call.
      expect(note).toContain(
        "Unless asked, never quote a report or say task titles, issue numbers, branch names, or commit ids.",
      );
      expect(note).not.toMatch(/(?<!unless asked, )\bnever quote\b/i);
    }
  });

  // The exact notes #56 sent on live calls. Written out in full so this test fails if a later
  // wording change stops matching them.
  const SENT_BY_56 = {
    brief:
      '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.]',
    normal:
      '[Voice call: This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.]',
    clipBrief:
      'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Then answer in 1–3 short spoken sentences (under ~45 words), with no tables, bullet lists, bold, code, file paths, or recaps unless asked.',
    clipNormal:
      'Listen to the attached voice clip. This thread is on a live voice call: every reply is read aloud, including replies to agent messages and reports from other threads. This holds until a user message arrives without this note; then the call is over; write normally. If the work needs tools, first say a quick 2–5 word acknowledgement (like "Got it, on it.") before running them. Keep every reply concise, clear, and natural to hear spoken aloud, with no tables or code dumps unless asked.',
  };

  it("keeps hiding the notes #56 sent, alone, stacked, on recall and in edits", () => {
    for (const note of [SENT_BY_56.brief, SENT_BY_56.normal]) {
      expect(stripVoiceConciseHint(`Deploy the fix\n\n${note}`)).toEqual({
        stripped: true,
        text: "Deploy the fix",
      });
      expect(withoutVoiceCallNotes(`Deploy the fix\n\n${note}\n\n${BRIEF_VOICE_TEXT_HINT}`)).toBe(
        "Deploy the fix",
      );
      expect(recallableComposerPrompt(`Deploy the fix\n\n${note}`)).toBe("Deploy the fix");
    }
    const beforeAnd56 = `Deploy the fix\n\n[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]\n\n${SENT_BY_56.brief}`;
    expect(withoutVoiceCallNotes(beforeAnd56)).toBe("Deploy the fix");
    expect(isDirectAudioBoilerplateText(SENT_BY_56.clipBrief)).toBe(true);
    expect(isDirectAudioBoilerplateText(SENT_BY_56.clipNormal)).toBe(true);
  });
});
