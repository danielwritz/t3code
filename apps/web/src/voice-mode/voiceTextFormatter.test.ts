import { describe, expect, it } from "vite-plus/test";
import {
  capWhisperText,
  formatMarkdownForSpeech,
  SPOKEN_WORD_BUDGET,
  StreamingSentenceExtractor,
  takeCompleteSpokenSentences,
  trimUnfinishedMarkdownTail,
} from "./voiceTextFormatter";

describe("formatMarkdownForSpeech", () => {
  it("strips markdown syntax, links, URLs, and code fences cleanly", () => {
    const input = [
      "## Build ready",
      "",
      "The **voice mode** update passed all checks in [VoiceDock.tsx](file:///D:/repo/apps/web/src/components/voice/GlobalVoiceDock.tsx).",
      "",
      "```ts",
      "const secret = 123;",
      "console.log(secret);",
      "```",
      "",
      "See https://example.com/logs for details.",
    ].join("\n");

    const spoken = formatMarkdownForSpeech(input);
    expect(spoken).toContain("Build ready.");
    expect(spoken).toContain("The voice mode update passed all checks in VoiceDock.tsx.");
    expect(spoken).not.toContain("const secret");
    expect(spoken).not.toContain("https://");
    expect(spoken).not.toContain("**");
  });

  it("never reads table cells aloud, small or large", () => {
    const compact = [
      "Here are the timings.",
      "",
      "| Model | TTFB |",
      "|---|---|",
      "| v4 Turbo | 195 ms |",
      "| Flash | 388 ms |",
      "",
      "Turbo is fastest.",
    ].join("\n");
    const spokenCompact = formatMarkdownForSpeech(compact);
    expect(spokenCompact).toBe("Here are the timings. Turbo is fastest.");

    const large = [
      "| A | B |",
      "|---|---|",
      ...Array.from({ length: 9 }, (_, i) => `| ${i} | cell${i} |`),
    ].join("\n");
    const spokenLarge = formatMarkdownForSpeech(large, { mentionSkippedCode: false });
    expect(spokenLarge).toBe("");
    for (const word of ["cell", "A", "B", "|"]) expect(spokenLarge).not.toContain(word);

    // Tables without outer pipes and with aligned separators are tables too.
    const bare = ["Name | Score", ":--- | ---:", "Ada | 10", "", "Done."].join("\n");
    expect(formatMarkdownForSpeech(bare)).toBe("Done.");
  });

  it("says the table is on screen when a reply is only a table, and the details when code joins it", () => {
    const tableOnly = ["| A | B |", "|---|---|", "| 1 | 2 |"].join("\n");
    expect(formatMarkdownForSpeech(tableOnly, { mentionSkippedCode: true })).toBe(
      "I put a table on screen.",
    );
    expect(
      formatMarkdownForSpeech(tableOnly, { mentionSkippedCode: true, mentionSkippedTables: false }),
    ).toBe("");
    expect(formatMarkdownForSpeech(tableOnly)).toBe("");

    const both = `${tableOnly}\n\n\`\`\`ts\nconst x = 1;\n\`\`\``;
    expect(formatMarkdownForSpeech(both, { mentionSkippedCode: true })).toBe(
      "I put the details on screen.",
    );

    // Flushing a table-only reply says so; prose before a table never adds the line.
    expect(new StreamingSentenceExtractor().flush(tableOnly)).toEqual(["I put a table on screen."]);
    const withProse = new StreamingSentenceExtractor().flush(`Here you go.\n\n${tableOnly}`);
    expect(withProse).toEqual(["Here you go."]);
  });

  it("strips unclosed emphasis and stray pipes", () => {
    expect(formatMarkdownForSpeech("This is **really important")).toBe("This is really important");
    expect(formatMarkdownForSpeech("Keep ~~this and __that")).toBe("Keep this and that");
    expect(formatMarkdownForSpeech("Pick one | or the other.")).toBe("Pick one or the other.");
  });

  it("mentions skipped code only when reply has no prose and mentionSkippedCode is true", () => {
    const codeOnly = "```ts\nexport const x = 1;\n```";
    expect(formatMarkdownForSpeech(codeOnly, { mentionSkippedCode: false })).toBe("");
    expect(formatMarkdownForSpeech(codeOnly, { mentionSkippedCode: true })).toBe(
      "I put the code in chat.",
    );
  });
});

describe("takeCompleteSpokenSentences", () => {
  it("does not split on abbreviations, decimals, or file extensions", () => {
    const text =
      "Dr. Smith checked version 2.5 in voice.ts and found e.g. zero errors. Everything looks ready now. Next ";
    const { sentences, remainder } = takeCompleteSpokenSentences(text);
    expect(sentences).toEqual([
      "Dr. Smith checked version 2.5 in voice.ts and found e.g. zero errors.",
      "Everything looks ready now.",
    ]);
    expect(remainder).toBe("Next");
  });
});

describe("StreamingSentenceExtractor", () => {
  it("streams complete sentences incrementally and holds back unclosed code blocks", () => {
    const extractor = new StreamingSentenceExtractor({ skipCodeBlocks: true });

    expect(extractor.push("Working on it")).toEqual([]);
    expect(
      extractor.push(
        "Working on it now. First check passed cleanly. Here is the snippet:\n```ts\nconst a = 1. ",
      ),
    ).toEqual(["Working on it now.", "First check passed cleanly."]);

    // Still inside unclosed code fence: nothing emitted.
    expect(
      extractor.push(
        "Working on it now. First check passed cleanly. Here is the snippet:\n```ts\nconst a = 1. const b = 2. ",
      ),
    ).toEqual([]);

    // Code fence closes and final prose arrives.
    const full =
      "Working on it now. First check passed cleanly. Here is the snippet:\n```ts\nconst a = 1.\n```\nAll tests are green.";
    const streamed = extractor.push(full);
    const tail = extractor.flush(full);
    const combined = [...streamed, ...tail];
    expect(combined.join(" ")).toContain("Here is the snippet:");
    expect(combined.join(" ")).toContain("All tests are green.");
    expect(combined.join(" ")).not.toContain("const a");
  });

  it("trims unfinished markdown links and table rows at the streaming tail", () => {
    expect(trimUnfinishedMarkdownTail("Done checking [report](https://example.com/abc")).toBe(
      "Done checking ",
    );
    expect(trimUnfinishedMarkdownTail("First line.\n| col1 | col2")).toBe("First line.");
  });

  it("streams a table line by line without ever speaking its header or cells", () => {
    const full = [
      "Here is the comparison you asked for.",
      "",
      "| Engine | Cost per minute | First audio |",
      "|---|---|---|",
      "| Kokoro | free | 450 ms |",
      "| ElevenLabs | paid | 195 ms |",
      "",
      "Kokoro is the free pick.",
    ].join("\n");
    const extractor = new StreamingSentenceExtractor();
    const spoken: string[] = [];
    // Feed it a few characters at a time, like a live stream.
    for (let end = 1; end <= full.length; end += 3) {
      spoken.push(...extractor.push(full.slice(0, end)));
    }
    spoken.push(...extractor.push(full));
    spoken.push(...extractor.flush(full));
    expect(spoken).toEqual(["Here is the comparison you asked for.", "Kokoro is the free pick."]);
    const joined = spoken.join(" ");
    for (const cell of ["Engine", "Cost", "ElevenLabs", "450", "paid", "|", "---"]) {
      expect(joined).not.toContain(cell);
    }

    // A table with no outer pipes streams just as quietly.
    const bare = "Two engines.\n\nEngine | Cost\n:--- | ---:\nKokoro | free\n\nDone now.";
    const bareExtractor = new StreamingSentenceExtractor();
    const bareSpoken: string[] = [];
    for (let end = 1; end <= bare.length; end++) {
      bareSpoken.push(...bareExtractor.push(bare.slice(0, end)));
    }
    bareSpoken.push(...bareExtractor.flush(bare));
    expect(bareSpoken).toEqual(["Two engines.", "Done now."]);
  });

  it("drops a whole trailing table while it streams, even before its separator arrives", () => {
    expect(trimUnfinishedMarkdownTail("Intro.\n| A | B |\n")).toBe("Intro.");
    expect(trimUnfinishedMarkdownTail("Intro.\n| A | B |\n|---|--")).toBe("Intro.");
    expect(trimUnfinishedMarkdownTail("Intro.\n| A | B |\n|---|---|\n| 1 | 2 |\n\n")).toBe(
      "Intro.",
    );
    expect(trimUnfinishedMarkdownTail("Intro.\n| A | B |\n|---|---|\n| 1 | 2 |\nAfter")).toBe(
      "Intro.\n| A | B |\n|---|---|\n| 1 | 2 |\nAfter",
    );
    expect(trimUnfinishedMarkdownTail("No table here.\n")).toBe("No table here.\n");
  });

  it("caps long whispered thoughts on a clause or word boundary", () => {
    expect(capWhisperText("Short thought.")).toBe("Short thought.");

    const clause = `I should check the queue before touching the runtime since both share state, ${"and then keep going ".repeat(8)}`;
    expect(capWhisperText(clause)).toBe(
      "I should check the queue before touching the runtime since both share state.",
    );

    const unbroken = capWhisperText("word ".repeat(60));
    expect(unbroken.length).toBeLessThanOrEqual(141);
    expect(unbroken.endsWith("word.")).toBe(true);
  });
});

/** A reply shaped like the one Daniel heard read aloud on a call (issue #19). */
const DANIEL_TABLE_REPLY = [
  "The goal thread finished its part, and it's live.",
  "",
  "| | Before (ElevenLabs) | Now (local voice) |",
  "|---|---|---|",
  "| **Cost per minute** | about **8 cents** | about **0.2 cents** |",
  "| **Reply delay** | about **1.2 seconds** | **1.2 to 1.6 seconds** |",
  "",
  "Also live now:",
  "",
  "- **Voice hand-offs** come to this thread.",
  '- **Settling a thread by saying "Yeah"** works now, with a safety net on the server.',
  '- **Spoken acknowledgments:** it says "Let me check" or "On it" while it works, and "Still working on it" during long jobs.',
  "",
  "Still left: the voice call thread adds a **cost badge**, an **on/off switch for acknowledgments**, and the proper fix for settling by voice. Then you make **one real call** with the orbs. After that, the old Call Desk page retires.",
  "",
  "**Calls are now about 40 times cheaper, and only a little slower.**",
].join("\n");

function streamInSteps(extractor: StreamingSentenceExtractor, full: string, step = 7): string[] {
  const spoken: string[] = [];
  for (let end = step; end < full.length; end += step) {
    spoken.push(...extractor.push(full.slice(0, end)));
  }
  spoken.push(...extractor.push(full));
  spoken.push(...extractor.flush(full));
  return spoken;
}

describe("spoken version of a long reply", () => {
  it("reads Daniel's table reply without cells or marks, skips the middle, and ends on the answer", () => {
    const spoken = streamInSteps(
      new StreamingSentenceExtractor({ skipCodeBlocks: true }),
      DANIEL_TABLE_REPLY,
    );
    expect(spoken).toEqual([
      "The goal thread finished its part, and it's live.",
      "Also live now: Voice hand-offs come to this thread.",
      'Settling a thread by saying "Yeah" works now, with a safety net on the server.',
      'Spoken acknowledgments: it says "Let me check" or "On it" while it works, and "Still working on it" during long jobs.',
      "Still left: the voice call thread adds a cost badge, an on/off switch for acknowledgments, and the proper fix for settling by voice.",
      "The rest is on screen.",
      "Calls are now about 40 times cheaper, and only a little slower.",
    ]);
    const joined = spoken.join(" ");
    for (const markup of ["|", "**", "8 cents", "ElevenLabs", "Reply delay", "Call Desk"]) {
      expect(joined).not.toContain(markup);
    }
  });

  it("reads a short reply whole, and a long one whole when the budget is off", () => {
    const short = "Done. The build passed and the fix is live.";
    expect(streamInSteps(new StreamingSentenceExtractor(), short)).toEqual([
      "Done.",
      "The build passed and the fix is live.",
    ]);
    const unbudgeted = streamInSteps(
      new StreamingSentenceExtractor({ spokenWordBudget: null }),
      DANIEL_TABLE_REPLY,
    );
    expect(unbudgeted).not.toContain("The rest is on screen.");
    expect(unbudgeted.join(" ")).toContain("After that, the old Call Desk page retires.");
  });

  it("does not announce a skip when only the closing lines were left to read", () => {
    const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");
    const reply = `${words(SPOKEN_WORD_BUDGET - 2)} end.\n\nThe answer is yes.`;
    expect(streamInSteps(new StreamingSentenceExtractor(), reply)).toEqual([
      `${words(SPOKEN_WORD_BUDGET - 2)} end.`,
      "The answer is yes.",
    ]);
  });

  it("reads only the last two sentences of a long final paragraph", () => {
    const filler = Array.from(
      { length: 8 },
      (_, i) => `Point ${i + 1} covers one more small detail here.`,
    );
    const reply = `${filler.join(" ")}\n\nFirst close. Second close. The answer is to ship it.`;
    const spoken = new StreamingSentenceExtractor().flush(reply);
    expect(spoken.slice(-3)).toEqual([
      "The rest is on screen.",
      "Second close.",
      "The answer is to ship it.",
    ]);
  });

  it("speaks symbols as words or drops them", () => {
    expect(formatMarkdownForSpeech("✅ Tests pass → ready to merge ⚠️")).toBe(
      "Tests pass to ready to merge",
    );
    expect(formatMarkdownForSpeech("It takes ~45 seconds & costs ≈ 2 cents.")).toBe(
      "It takes about 45 seconds and costs about 2 cents.",
    );
    expect(formatMarkdownForSpeech("- [x] Ship it\n- [ ] Tell Daniel\n1) Rest")).toBe(
      "Ship it. Tell Daniel. Rest",
    );
  });
});
