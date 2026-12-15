// Fork-only: turns streaming markdown into natural, low-latency spoken sentences for Voice Mode.
import { msg } from "gt-react";

import { m } from "../i18n/messages";

const CODE_FENCE_PATTERN = /```[^\n]*\n?([\s\S]*?)```/g;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const MARKDOWN_IMAGE_PATTERN = /!\[([^\]]*)\]\([^)]+\)/g;
const MARKDOWN_LINK_PATTERN = /\[([^\]]+)\]\(([^)]+)\)/g;
const BARE_URL_PATTERN = /\b(?:https?|file|t3-thread):\/\/\S+/gi;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:[\\/][^\s),;:"']+/g;
const INLINE_CODE_PATTERN = /`([^`\n]+)`/g;
const TABLE_SEPARATOR_LINE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

const NON_SPLITTING_ENDINGS = new Set([
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "prof.",
  "sr.",
  "jr.",
  "st.",
  "vs.",
  "etc.",
  "e.g.",
  "i.e.",
  "fig.",
  "no.",
  "approx.",
  "est.",
  "min.",
  "max.",
]);

const FILE_EXT_BEFORE_SPACE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|html|css|py|rs|go|sh|wav|mp3|png|svg|yaml|yml|toml|sql)$/i;

function basenameOfPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const last = parts[parts.length - 1] ?? "";
  return last.replace(/#L\d+(?:-L\d+)?$/i, "") || "file";
}

function cleanInlineCode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "";
  if (/^(?:https?|file|t3-thread):\/\//i.test(trimmed)) return "";
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.includes("/src/") || trimmed.includes("\\src\\")) {
    return basenameOfPath(trimmed);
  }
  if (trimmed.length > 64 || /[{};=<>|]{3,}/.test(trimmed)) {
    return "";
  }
  return trimmed;
}

/** A full or still-streaming separator row: only dashes, colons, pipes and spaces. */
const PARTIAL_SEPARATOR_LINE = /^[\s|:-]*-[\s|:-]*$/;

/**
 * Removes every markdown table: a header row with a pipe, its separator row, and every following
 * row that has a pipe. Tables are never read aloud, since the user can see them on screen.
 */
function stripTables(text: string): { readonly text: string; readonly skippedTable: boolean } {
  const lines = text.split("\n");
  const out: string[] = [];
  let skippedTable = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const next = lines[index + 1];
    if (line.includes("|") && next !== undefined && TABLE_SEPARATOR_LINE.test(next)) {
      let end = index + 2;
      while (end < lines.length && lines[end]!.includes("|")) end++;
      skippedTable = true;
      // Keep a paragraph break where the table was.
      out.push("");
      index = end - 1;
      continue;
    }
    out.push(line);
  }
  return { text: out.join("\n"), skippedTable };
}

export interface SpeechFormatOptions {
  readonly skipCodeBlocks?: boolean;
  readonly mentionSkippedCode?: boolean;
  /** Say "I put a table on screen." when a reply is only a table. Follows `mentionSkippedCode`. */
  readonly mentionSkippedTables?: boolean;
}

/** Converts completed markdown into clean, natural spoken prose. */
export function formatMarkdownForSpeech(
  markdown: string,
  options: SpeechFormatOptions = {},
): string {
  const skipCodeBlocks = options.skipCodeBlocks ?? true;
  const mentionSkippedCode = options.mentionSkippedCode ?? false;
  const mentionSkippedTables = options.mentionSkippedTables ?? mentionSkippedCode;
  let skippedAnyCode = false;

  let text = markdown.replace(/\r\n/g, "\n");
  text = text.replace(HTML_COMMENT_PATTERN, "");

  if (skipCodeBlocks) {
    text = text.replace(CODE_FENCE_PATTERN, () => {
      skippedAnyCode = true;
      return "\n";
    });
  } else {
    text = text.replace(/```[^\n]*\n?/g, "\n");
  }

  const tables = stripTables(text);
  text = tables.text;
  const skippedAnyTable = tables.skippedTable;
  text = text.replace(MARKDOWN_IMAGE_PATTERN, (_, alt: string) => (alt.trim() ? alt.trim() : ""));
  text = text.replace(MARKDOWN_LINK_PATTERN, (_, label: string) => label.trim());
  text = text.replace(INLINE_CODE_PATTERN, (_, inner: string) => cleanInlineCode(inner));
  text = text.replace(BARE_URL_PATTERN, "");
  text = text.replace(WINDOWS_PATH_PATTERN, (match) => basenameOfPath(match));

  // Strip headings, blockquotes, horizontal rules, emphasis, and list prefixes while keeping pauses.
  const lines = text.split("\n").map((rawLine) => {
    let line = rawLine.trim();
    if (!line || /^[-*_]{3,}$/.test(line)) return "";
    line = line.replace(/^#{1,6}\s+/, "");
    line = line.replace(/^>\s*/, "");
    line = line.replace(/^[-*+]\s+/, "");
    line = line.replace(/^\d+\.\s+/, "");
    line = line.replace(/\*\*([^*]+)\*\*/g, "$1");
    line = line.replace(/__([^_]+)__/g, "$1");
    line = line.replace(/\*([^*\n]+)\*/g, "$1");
    line = line.replace(/~~([^~]+)~~/g, "$1");
    // Unclosed emphasis and stray pipes are markup, never words.
    line = line.replace(/\*\*|__|~~/g, "");
    line = line.replace(/\|/g, " ");
    line = line.replace(/<\/?[a-z][^>]*>/gi, " ");
    line = line.replace(/\s+/g, " ").trim();
    return line;
  });

  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (!line) {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
      continue;
    }
    // Separate bullet/heading lines cleanly with terminal punctuation if absent.
    const prev = current[current.length - 1];
    if (prev && !/[.!?:;]$/.test(prev)) {
      current[current.length - 1] = `${prev}.`;
    }
    current.push(line);
  }
  if (current.length > 0) paragraphs.push(current.join(" "));

  let result = paragraphs
    .map((paragraph, index) => {
      const cleaned = paragraph
        .replace(/\s+([,.;:!?])/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
      if (!cleaned) return "";
      // Add a natural spoken pause at the end of headings and separate paragraphs.
      if (index < paragraphs.length - 1 && !/[.!?:;]$/.test(cleaned)) {
        return `${cleaned}.`;
      }
      return cleaned;
    })
    .filter(Boolean)
    .join(" ");

  if (!result) {
    const sayTable = skippedAnyTable && mentionSkippedTables;
    const sayCode = skippedAnyCode && mentionSkippedCode;
    if (sayTable && sayCode) result = m(msg("I put the details on screen."));
    else if (sayTable) result = m(msg("I put a table on screen."));
    else if (sayCode) result = m(msg("I put the code in chat."));
  }

  return result;
}

function isRealSentenceBoundary(text: string, punctuationIndex: number): boolean {
  const ch = text[punctuationIndex];
  if (ch !== "." && ch !== "!" && ch !== "?") return false;

  const next = text[punctuationIndex + 1];
  // Must be followed by whitespace (or quote/paren + whitespace) so we don't split mid-token like 3.14 or foo.ts.
  const after = next === '"' || next === "'" || next === ")" ? text[punctuationIndex + 2] : next;
  if (after !== undefined && !/\s/.test(after)) return false;

  if (ch === ".") {
    const start = Math.max(0, text.lastIndexOf(" ", punctuationIndex) + 1);
    const token = text.slice(start, punctuationIndex + 1).toLowerCase();
    if (NON_SPLITTING_ENDINGS.has(token)) return false;
    // Skip single-letter initials like "J." or numbered markers like "1."
    if (/^(?:[a-z]|\d+)\.$/.test(token)) return false;
    if (FILE_EXT_BEFORE_SPACE.test(token)) return false;
    // Ellipsis ("...") — wait until the final dot.
    if (text[punctuationIndex + 1] === ".") return false;
  }

  return true;
}

const MIN_STREAM_SENTENCE_CHARS = 18;
const MAX_UNPUNCTUATED_CLAUSE_CHARS = 240;

/**
 * Splits spoken text into ready-to-speak chunks while holding back any trailing incomplete sentence.
 */
export function takeCompleteSpokenSentences(
  spokenText: string,
  options?: { readonly minChars?: number },
): { readonly sentences: ReadonlyArray<string>; readonly remainder: string } {
  const minChars = options?.minChars ?? MIN_STREAM_SENTENCE_CHARS;
  const sentences: string[] = [];
  let cursor = 0;

  while (cursor < spokenText.length) {
    let splitAt = -1;
    for (let i = cursor; i < spokenText.length; i++) {
      if (isRealSentenceBoundary(spokenText, i)) {
        const next = spokenText[i + 1];
        const end = next === '"' || next === "'" || next === ")" ? i + 2 : i + 1;
        // Require trailing whitespace so we know streaming didn't stop mid-abbreviation or ellipsis.
        if (end < spokenText.length && /\s/.test(spokenText[end]!)) {
          const candidate = spokenText.slice(cursor, end).trim();
          if (candidate.length >= minChars || sentences.length === 0) {
            splitAt = end;
            break;
          }
        }
      }
    }

    if (splitAt === -1) {
      // If a long run-on clause has no sentence end yet, split cleanly on a pause punctuation so TTS starts fast.
      const remaining = spokenText.slice(cursor);
      if (remaining.length >= MAX_UNPUNCTUATED_CLAUSE_CHARS) {
        const pauseMatch = /[;:—]\s+|,\s+/.exec(remaining.slice(80, MAX_UNPUNCTUATED_CLAUSE_CHARS));
        if (pauseMatch) {
          splitAt = cursor + 80 + pauseMatch.index + pauseMatch[0].length;
        }
      }
    }

    if (splitAt === -1) break;
    const chunk = spokenText.slice(cursor, splitAt).trim();
    if (chunk) sentences.push(chunk);
    cursor = splitAt;
    while (cursor < spokenText.length && /\s/.test(spokenText[cursor]!)) cursor++;
  }

  return {
    sentences,
    remainder: spokenText.slice(cursor).trim(),
  };
}

/**
 * Strips any still-open trailing fenced code block or markdown table while streaming, so the voice
 * engine never speaks half-finished code or a table's header and cells before its separator lands.
 */
export function trimUnfinishedMarkdownTail(rawMarkdown: string): string {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n");
  const fences = normalized.match(/```/g);
  let safe = normalized;
  if (fences && fences.length % 2 === 1) {
    const lastFence = safe.lastIndexOf("```");
    if (lastFence >= 0) safe = safe.slice(0, lastFence);
  }
  // Drop an unfinished markdown link at the very tail, e.g. "See [notes](https://..."
  const openBracket = safe.lastIndexOf("[");
  if (
    openBracket >= 0 &&
    openBracket > safe.length - 120 &&
    !safe.slice(openBracket).includes(")")
  ) {
    const closeBracket = safe.indexOf("]", openBracket);
    if (closeBracket === -1 || safe[closeBracket + 1] === "(") {
      safe = safe.slice(0, openBracket);
    }
  }
  // Hold back the whole trailing run of lines that could belong to a table (any line with a pipe,
  // or a separator row still arriving): until its separator lands, a table would read as prose.
  // Prose that merely ends on a pipe is only delayed until the next line starts.
  const lines = safe.split("\n");
  let end = lines.length;
  while (end > 0 && lines[end - 1]!.trim() === "") end--;
  let start = end;
  while (
    start > 0 &&
    (lines[start - 1]!.includes("|") || PARTIAL_SEPARATOR_LINE.test(lines[start - 1]!))
  ) {
    start--;
  }
  if (start < end) {
    safe = lines.slice(0, start).join("\n");
  }
  return safe;
}

const MAX_WHISPER_CHARS = 140;

/** Shortens one spoken sentence to a brief whisper, ending on a clause or word rather than mid-word. */
export function capWhisperText(sentence: string): string {
  const text = sentence.trim();
  if (text.length <= MAX_WHISPER_CHARS) return text;
  const head = text.slice(0, MAX_WHISPER_CHARS);
  const clauseEnd = head.search(/[,;:—]\s[^,;:—]*$/);
  const cut = clauseEnd >= MAX_WHISPER_CHARS / 2 ? clauseEnd : head.lastIndexOf(" ");
  return `${(cut > 0 ? head.slice(0, cut) : head).replace(/[\s,;:—-]+$/, "")}.`;
}

/**
 * Incremental streaming extractor: call `push(fullMarkdown)` on every streamed text delta, then
 * call `flush(fullMarkdown)` when the assistant message completes.
 */
export class StreamingSentenceExtractor {
  private emittedLength = 0;
  private lastRawMarkdown = "";
  private readonly options: SpeechFormatOptions;

  constructor(options: SpeechFormatOptions = {}) {
    this.options = options;
  }

  push(fullMarkdown: string): ReadonlyArray<string> {
    this.lastRawMarkdown = fullMarkdown;
    const safeMarkdown = trimUnfinishedMarkdownTail(fullMarkdown);
    const spoken = formatMarkdownForSpeech(safeMarkdown, {
      ...this.options,
      mentionSkippedCode: false,
      mentionSkippedTables: false,
    });
    if (spoken.length <= this.emittedLength) return [];
    const unseen = spoken.slice(this.emittedLength).trimStart();
    if (!unseen) return [];
    const leadingSkipped = spoken.length - this.emittedLength - unseen.length;
    const { sentences, remainder } = takeCompleteSpokenSentences(unseen);
    if (sentences.length === 0) return [];
    const consumed = unseen.length - remainder.length;
    this.emittedLength += leadingSkipped + consumed;
    return sentences;
  }

  flush(finalMarkdown?: string): ReadonlyArray<string> {
    const raw = finalMarkdown ?? this.lastRawMarkdown;
    const firstWords = this.emittedLength === 0;
    const spoken = formatMarkdownForSpeech(raw, {
      ...this.options,
      mentionSkippedCode: (this.options.mentionSkippedCode ?? true) && firstWords,
      mentionSkippedTables:
        (this.options.mentionSkippedTables ?? this.options.mentionSkippedCode ?? true) &&
        firstWords,
    });
    if (spoken.length <= this.emittedLength) return [];
    const unseen = spoken.slice(this.emittedLength).trim();
    this.emittedLength = spoken.length;
    if (!unseen) return [];
    const { sentences, remainder } = takeCompleteSpokenSentences(unseen, { minChars: 1 });
    return remainder ? [...sentences, remainder] : sentences;
  }

  reset(): void {
    this.emittedLength = 0;
    this.lastRawMarkdown = "";
  }
}
