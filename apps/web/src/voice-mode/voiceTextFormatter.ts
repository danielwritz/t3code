// Fork-only: turns streaming markdown into natural, low-latency spoken sentences for Voice Mode.
import { mSource as m, msg } from "gt-react";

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

export interface StreamingSentenceExtractorOptions extends SpeechFormatOptions {
  /**
   * Words read aloud before a long reply stops reading its middle; `null` reads everything.
   * Defaults to `SPOKEN_WORD_BUDGET`.
   */
  readonly spokenWordBudget?: number | null;
}

/** Converts completed markdown into clean, natural spoken prose. */
export function formatMarkdownForSpeech(
  markdown: string,
  options: SpeechFormatOptions = {},
): string {
  return speechParagraphs(markdown, options).join(" ");
}

/**
 * Pictographs and symbols a voice reads as their names ("check mark button"). Arrows between
 * words become "to" first, so "A → B" still reads naturally.
 */
const SPOKEN_ARROW_PATTERN = /\s*(?:→|⟶|⇒|➜|➡️?|-->|->)\s*/gu;
const UNSPOKEN_SYMBOL_PATTERN =
  /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u2713\u2717\u2190-\u21FF\u2B05-\u2B07\u2B95]\uFE0F?|\uFE0F|\u200D/gu;

/** Speech-unfriendly characters a reply often carries, made into words or dropped. */
function speakSymbols(line: string): string {
  return line
    .replace(/(^|[\s(])~(?=\d)/g, "$1about ")
    .replace(/\s*≈\s*/g, " about ")
    .replace(/\s&\s/g, " and ")
    .replace(SPOKEN_ARROW_PATTERN, (match, offset: number, whole: string) =>
      offset === 0 || offset + match.length >= whole.length ? " " : " to ",
    )
    .replace(UNSPOKEN_SYMBOL_PATTERN, " ");
}

/** The spoken paragraphs of a reply, in order; joined with spaces they are the spoken text. */
function speechParagraphs(markdown: string, options: SpeechFormatOptions = {}): string[] {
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
    line = line.replace(/^\d+[.)]\s+/, "");
    line = line.replace(/^\[[ xX]\]\s+/, "");
    line = line.replace(/\*\*([^*]+)\*\*/g, "$1");
    line = line.replace(/__([^_]+)__/g, "$1");
    line = line.replace(/\*([^*\n]+)\*/g, "$1");
    line = line.replace(/~~([^~]+)~~/g, "$1");
    // Unclosed emphasis and stray pipes are markup, never words.
    line = line.replace(/\*\*|__|~~/g, "");
    line = line.replace(/\|/g, " ");
    line = line.replace(/<\/?[a-z][^>]*>/gi, " ");
    line = speakSymbols(line);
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

  const spoken = paragraphs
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
    .filter(Boolean);

  if (spoken.length === 0) {
    const sayTable = skippedAnyTable && mentionSkippedTables;
    const sayCode = skippedAnyCode && mentionSkippedCode;
    if (sayTable && sayCode) return [m(msg("I put the details on screen."))];
    if (sayTable) return [m(msg("I put a table on screen."))];
    if (sayCode) return [m(msg("I put the code in chat."))];
  }

  return spoken;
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
 * Words a reply may speak before its middle is skipped. Narration streams sentence by sentence,
 * so a long reply cannot open with its last line; past this budget it says the rest is on screen
 * and then reads the last line or two, where the direct answer usually sits.
 */
export const SPOKEN_WORD_BUDGET = 60;
/** Sentences of a long reply's last paragraph read after the skipped middle. */
const SPOKEN_TAIL_SENTENCES = 2;

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

interface SpokenPiece {
  readonly text: string;
  /** Where the piece starts in the text it was split from. */
  readonly start: number;
}

/** Splits spoken text into sentences, keeping where each starts; the remainder comes last. */
function splitSpokenPieces(text: string, minChars?: number): SpokenPiece[] {
  const { sentences, remainder } = takeCompleteSpokenSentences(
    text,
    minChars === undefined ? undefined : { minChars },
  );
  const pieces: SpokenPiece[] = [];
  let cursor = 0;
  for (const sentence of remainder ? [...sentences, remainder] : sentences) {
    const start = text.indexOf(sentence, cursor);
    const at = start === -1 ? cursor : start;
    pieces.push({ text: sentence, start: at });
    cursor = at + sentence.length;
  }
  return pieces;
}

/**
 * Incremental streaming extractor: call `push(fullMarkdown)` on every streamed text delta, then
 * call `flush(fullMarkdown)` when the assistant message completes.
 */
export class StreamingSentenceExtractor {
  private emittedLength = 0;
  private lastRawMarkdown = "";
  private spokenWords = 0;
  /** Where the first sentence held back by the word budget starts in the spoken text. */
  private firstSkippedAt: number | null = null;
  /** Where the last spoken sentence ends in the spoken text. */
  private spokenEnd = 0;
  private readonly options: SpeechFormatOptions;
  private readonly wordBudget: number | null;

  constructor(options: StreamingSentenceExtractorOptions = {}) {
    const { spokenWordBudget, ...formatOptions } = options;
    this.options = formatOptions;
    this.wordBudget = spokenWordBudget === undefined ? SPOKEN_WORD_BUDGET : spokenWordBudget;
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
    const unseenStart = spoken.length - unseen.length;
    const { sentences, remainder } = takeCompleteSpokenSentences(unseen);
    if (sentences.length === 0) return [];
    const consumed = unseen.length - remainder.length;
    const pieces = splitSpokenPieces(unseen.slice(0, consumed)).map((piece) => ({
      text: piece.text,
      start: unseenStart + piece.start,
    }));
    this.emittedLength = unseenStart + consumed;
    return this.admit(pieces);
  }

  flush(finalMarkdown?: string): ReadonlyArray<string> {
    const raw = finalMarkdown ?? this.lastRawMarkdown;
    const firstWords = this.emittedLength === 0;
    const paragraphs = speechParagraphs(raw, {
      ...this.options,
      mentionSkippedCode: (this.options.mentionSkippedCode ?? true) && firstWords,
      mentionSkippedTables:
        (this.options.mentionSkippedTables ?? this.options.mentionSkippedCode ?? true) &&
        firstWords,
    });
    const spoken = paragraphs.join(" ");
    const pieces: SpokenPiece[] = [];
    if (spoken.length > this.emittedLength) {
      const unseen = spoken.slice(this.emittedLength).trimStart();
      const unseenStart = spoken.length - unseen.length;
      for (const piece of splitSpokenPieces(unseen.trimEnd(), 1)) {
        pieces.push({ text: piece.text, start: unseenStart + piece.start });
      }
    }
    this.emittedLength = Math.max(this.emittedLength, spoken.length);
    const said = this.admit(pieces);
    if (this.firstSkippedAt === null) return said;

    // Something was held back: read the end of the last paragraph, where the answer sits.
    const lastParagraph = paragraphs[paragraphs.length - 1] ?? "";
    const lastParagraphStart = spoken.length - lastParagraph.length;
    const tailPieces = splitSpokenPieces(lastParagraph, 1).slice(-SPOKEN_TAIL_SENTENCES);
    const tailStart = lastParagraphStart + (tailPieces[0]?.start ?? lastParagraph.length);
    const readFrom = Math.max(tailStart, this.spokenEnd);
    const tail = splitSpokenPieces(spoken.slice(readFrom).trim(), 1).map((piece) => piece.text);
    const skippedOnlyTheTail = this.firstSkippedAt >= tailStart;
    this.firstSkippedAt = null;
    if (skippedOnlyTheTail) return [...said, ...tail];
    return [...said, m(msg("The rest is on screen.")), ...tail];
  }

  reset(): void {
    this.emittedLength = 0;
    this.lastRawMarkdown = "";
    this.spokenWords = 0;
    this.firstSkippedAt = null;
    this.spokenEnd = 0;
  }

  /** Lets sentences through until the word budget is spent, and notes where skipping began. */
  private admit(pieces: ReadonlyArray<SpokenPiece>): string[] {
    const said: string[] = [];
    for (const piece of pieces) {
      if (
        this.firstSkippedAt === null &&
        (this.wordBudget === null || this.spokenWords < this.wordBudget)
      ) {
        said.push(piece.text);
        this.spokenWords += countWords(piece.text);
        this.spokenEnd = piece.start + piece.text.length;
      } else if (this.firstSkippedAt === null) {
        this.firstSkippedAt = piece.start;
      }
    }
    return said;
  }
}
