import { describe, expect, it } from "vite-plus/test";
import {
  capWhisperText,
  formatMarkdownForSpeech,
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

  it("summarizes compact tables and skips giant tables gracefully", () => {
    const compact = [
      "| Model | TTFB |",
      "|---|---|",
      "| v4 Turbo | 195 ms |",
      "| Flash | 388 ms |",
    ].join("\n");
    const spokenCompact = formatMarkdownForSpeech(compact);
    expect(spokenCompact).toContain("v4 Turbo: 195 ms.");
    expect(spokenCompact).toContain("Flash: 388 ms.");
    expect(spokenCompact).not.toContain("|");

    const large = [
      "| A | B |",
      "|---|---|",
      "| 1 | a |",
      "| 2 | b |",
      "| 3 | c |",
      "| 4 | d |",
      "| 5 | e |",
      "| 6 | f |",
      "| 7 | g |",
    ].join("\n");
    expect(formatMarkdownForSpeech(large)).toBe("There is a summary table in chat.");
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
