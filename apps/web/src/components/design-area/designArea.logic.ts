import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import {
  classifyMarkdownImageSource,
  type MarkdownImageSource,
} from "@t3tools/shared/markdownLinks";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

type PictureSource = Exclude<MarkdownImageSource, { readonly _tag: "Blocked" }>;

export interface DesignPicture {
  readonly alt: string;
  readonly source: PictureSource;
}

export interface DesignOption {
  /** What answering with this option sends, as the option list would. */
  readonly value: string;
  readonly name: string;
  readonly suggested: boolean;
  readonly description: string | null;
  readonly picture: DesignPicture | null;
  /** Text from the option's own preview, such as a draft. Markdown. */
  readonly text: string | null;
}

/** What every layout of the design area shows for one question. */
export interface DesignModel {
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<DesignOption>;
  /** The message that came in, from a block quote in the text before the question. */
  readonly received: string | null;
  /** The only plain fenced block that follows that quote. */
  readonly draft: string | null;
  /** Pictures that belong to no option. */
  readonly shown: ReadonlyArray<DesignPicture>;
  /** The whole text the model was read from. */
  readonly message: string | null;
}

interface DesignQuestion {
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly description?: string | undefined;
    readonly value?: string | undefined;
    readonly preview?: string | undefined;
  }>;
}

/** What the thread showed in the question's turn, before the question. */
export type TurnEntry =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "page"; readonly page: HtmlRenderReference }
  | { readonly kind: "browser" };

interface TurnRow {
  readonly item: {
    readonly type: string;
    readonly id: string;
    readonly runId: string | null;
    readonly status?: string | undefined;
    readonly requestId?: string | undefined;
    readonly toolName?: string | null | undefined;
    readonly output?: unknown;
  };
}

const BROWSER_TOOLS = new Set(["preview_open", "preview_navigate"]);

/** The question's turn up to the question, oldest first. Earlier turns are left out. */
export function turnBefore(
  rows: ReadonlyArray<TurnRow>,
  requestId: string,
  textOf: (itemId: string) => string | null,
): TurnEntry[] {
  const asked = rows.findIndex(
    ({ item }) => item.type === "user_input_request" && item.requestId === requestId,
  );
  const runId = rows[asked]?.item.runId ?? null;
  if (runId === null) return [];
  return rows.slice(0, asked).flatMap(({ item }): TurnEntry[] => {
    if (item.runId !== runId) return [];
    if (item.type === "assistant_message") {
      const text = textOf(item.id);
      return text?.trim() ? [{ kind: "text", text }] : [];
    }
    if (item.type !== "dynamic_tool" || item.status !== "completed") return [];
    const tool = { toolName: item.toolName, output: item.output };
    const sent = sentMessageFromToolItem(tool);
    if (sent !== undefined) return [{ kind: "text", text: sent }];
    const page = htmlRenderFromToolItem(tool);
    if (page !== undefined) return [{ kind: "page", page }];
    return BROWSER_TOOLS.has(resolveT3McpToolId(item.toolName) ?? "") ? [{ kind: "browser" }] : [];
  });
}

export function sameTurnEntries(left: ReadonlyArray<TurnEntry>, right: ReadonlyArray<TurnEntry>) {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      if (entry.kind === "text") return other?.kind === "text" && other.text === entry.text;
      if (entry.kind === "page") {
        return other?.kind === "page" && other.page.attachmentId === entry.page.attachmentId;
      }
      return other?.kind === "browser";
    })
  );
}

// Claude marks its pick with "(Recommended)" at the end of the label.
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
const IMAGE = /!\[([^\]]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ATX = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const BOLD_LINE = /^ {0,3}(?:[-*+]\s+|\d+[.)]\s+)?(\*\*|__)(.+?)\1(.*)$/;
const PLAIN_FENCES = new Set(["", "text", "txt", "email", "markdown", "md"]);

interface Heading {
  readonly words: ReadonlyArray<string>;
  /** 1–6 for `#` headings; a bold line ranks below all of them. */
  readonly level: number;
}

interface FoundPicture extends DesignPicture {
  /** The nearest heading or bold line above, as an index into the message's headings. */
  readonly heading: number;
}

interface ReadMessage {
  readonly headings: ReadonlyArray<Heading>;
  readonly pictures: ReadonlyArray<FoundPicture>;
  readonly quotes: ReadonlyArray<string>;
  readonly received: string | null;
  readonly draft: string | null;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);

const startsWith = (whole: ReadonlyArray<string>, part: ReadonlyArray<string>) =>
  part.length > 0 && part.length <= whole.length && part.every((word, at) => whole[at] === word);

const endsWith = (whole: ReadonlyArray<string>, part: ReadonlyArray<string>) =>
  startsWith(whole.slice(whole.length - part.length), part);

const withoutCode = (line: string) => line.replace(/`[^`]*`/g, "");

function picturesIn(line: string, heading: number): FoundPicture[] {
  return Array.from(withoutCode(line).matchAll(IMAGE)).flatMap((match) => {
    const source = classifyMarkdownImageSource(match[2]);
    return source._tag === "Blocked" ? [] : [{ alt: match[1]!.trim(), source, heading }];
  });
}

type Block =
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "fence"; readonly plain: boolean; readonly text: string };

/** Headings, pictures, quotes and the last quote followed by a plain fenced block, by structure. */
function readMessage(text: string): ReadMessage {
  const headings: Heading[] = [];
  const pictures: FoundPicture[] = [];
  const blocks: Block[] = [];
  let fence: { mark: string; plain: boolean; lines: string[] } | null = null;
  let quote: string[] = [];
  const endQuote = () => {
    if (quote.length > 0) blocks.push({ kind: "quote", text: quote.join("\n").trim() });
    quote = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      const close = FENCE_OPEN.exec(line);
      if (close && close[2]!.trim() === "" && close[1]!.startsWith(fence.mark)) {
        blocks.push({ kind: "fence", plain: fence.plain, text: fence.lines.join("\n") });
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      endQuote();
      const info = open[2]!.trim().split(/\s+/)[0]!.toLowerCase();
      fence = { mark: open[1]!, plain: PLAIN_FENCES.has(info), lines: [] };
      continue;
    }
    const quoted = QUOTE.exec(line);
    if (quoted) {
      quote.push(quoted[1]!);
      pictures.push(...picturesIn(quoted[1]!, headings.length - 1));
      continue;
    }
    endQuote();
    const atx = ATX.exec(line);
    const bold = atx ? null : BOLD_LINE.exec(withoutCode(line));
    if (atx) {
      headings.push({ words: words(atx[2]!), level: atx[1]!.length });
    } else if (bold) {
      headings.push({ words: words(`${bold[2]} ${bold[3]}`), level: 7 });
    }
    pictures.push(...picturesIn(line, headings.length - 1));
  }
  endQuote();
  if (fence) blocks.push({ kind: "fence", plain: fence.plain, text: fence.lines.join("\n") });

  let received: string | null = null;
  let draft: string | null = null;
  for (const [at, block] of blocks.entries()) {
    if (block.kind !== "quote" || !block.text) continue;
    const fences = blocks.slice(at + 1).filter((later) => later.kind === "fence");
    if (fences[0]?.plain && fences[0].text.trim()) {
      received = block.text;
      // With several drafts, none of them is the draft.
      draft = fences.filter((later) => later.plain).length === 1 ? fences[0].text : null;
    }
  }
  const quotes = blocks.flatMap((block) =>
    block.kind === "quote" && block.text ? [block.text] : [],
  );
  return { headings, pictures, quotes, received, draft };
}

/** An option's own preview: one picture, text, or both. */
function readPreview(preview: string | undefined) {
  const text = preview?.trim();
  if (!text) return { picture: null, text: null };
  const found = picturesIn(text, -1);
  const matches = Array.from(withoutCode(text).matchAll(IMAGE));
  if (found.length !== 1 || matches.length !== 1) return { picture: null, text };
  const rest = text.replace(matches[0]![0], "").trim();
  return { picture: { alt: found[0]!.alt, source: found[0]!.source }, text: rest || null };
}

const sourceKey = (source: PictureSource) =>
  source._tag === "Direct" ? source.uri : `file:${source.path}`;

/** In a set of questions, the pictures under the heading named for this one, if there is one. */
function scopeFor(read: ReadMessage, header: string, inSet: boolean) {
  const name = words(header);
  const start = inSet ? read.headings.findIndex((heading) => startsWith(heading.words, name)) : -1;
  if (start === -1) return read.pictures;
  const level = read.headings[start]!.level;
  const after = read.headings.findIndex((heading, at) => at > start && heading.level <= level);
  const end = after === -1 ? read.headings.length : after;
  return read.pictures.filter((picture) => picture.heading >= start && picture.heading < end);
}

const contains = (whole: ReadonlyArray<string>, part: ReadonlyArray<string>) =>
  whole.some((_, at) => startsWith(whole.slice(at), part));

const JOINS = new Set(["and", "or", "vs", "versus", "beside", "with", "next", "to", "option"]);

/** Whether a text about one option also names another, such as "Lamp A next to Lamp B". */
function namesAnother(
  text: ReadonlyArray<string>,
  label: ReadonlyArray<string>,
  others: ReadonlyArray<ReadonlyArray<string>>,
) {
  return others.some((other) => {
    if (other.length === 0 || contains(label, other)) return false;
    // "a" is also a word, so a one-letter name counts only when it is joined to this one.
    if (other.length > 1 || other[0]!.length > 1) return contains(text, other);
    const joined = text.filter((word) => !JOINS.has(word));
    return (
      joined.length < text.length &&
      (contains(joined, [...label, ...other]) || contains(joined, [...other, ...label]))
    );
  });
}

/**
 * The pictures each option names, or null when any pairing is unclear: an option that names
 * more than one picture, or a picture that more than one option names. An alt text names its own
 * picture. A heading only stands above one, and a last picture may be about all options, so
 * headings count only when each option with a heading has a picture, and at least two do.
 */
function pairPictures(
  options: ReadonlyArray<{ readonly name: string; readonly picture: DesignPicture | null }>,
  pictures: ReadonlyArray<FoundPicture>,
  read: ReadMessage,
): Map<number, number> | null {
  const labels = options.map((option) => words(option.name));
  const about = (text: ReadonlyArray<string>, at: number) =>
    !namesAnother(
      text,
      labels[at]!,
      labels.filter((_, other) => other !== at),
    );
  const alts = pictures.map((picture) => words(picture.alt.replace(RECOMMENDED, "")));
  const byAlt = options.map((_, at) =>
    alts.flatMap((alt, index) => (endsWith(alt, labels[at]!) && about(alt, at) ? [index] : [])),
  );
  const headed = options.map((_, at) =>
    read.headings.flatMap((heading, index) =>
      startsWith(heading.words, labels[at]!) && about(heading.words, at) ? [index] : [],
    ),
  );
  const claimed = new Set(byAlt.flat());
  const either = options.map((_, at) =>
    byAlt[at]!.length > 0
      ? byAlt[at]!
      : pictures.flatMap((picture, index) =>
          headed[at]!.includes(picture.heading) && !claimed.has(index) ? [index] : [],
        ),
  );
  const headingsCount =
    either.filter((named) => named.length > 0).length > 1 &&
    options.every((option, at) => option.picture || !headed[at]!.length || either[at]!.length > 0);

  const pairs = new Map<number, number>();
  const taken = new Set<number>();
  for (const [at, option] of options.entries()) {
    if (option.picture) continue;
    const named = (headingsCount ? either : byAlt)[at]!;
    if (named.length === 0) continue;
    if (named.length > 1 || taken.has(named[0]!)) return null;
    taken.add(named[0]!);
    pairs.set(at, named[0]!);
  }
  return pairs;
}

/**
 * What came in. Without a draft below it, a quote counts only beside options that hold their own
 * drafts, when it is the only one and is not one of those drafts.
 */
function receivedIn(read: ReadMessage, options: ReadonlyArray<{ readonly text: string | null }>) {
  if (read.received !== null) return read.received;
  const drafts = options.flatMap((option) => (option.text ? [words(option.text)] : []));
  const quote = read.quotes.length === 1 ? read.quotes[0]! : null;
  if (quote === null || drafts.length === 0) return null;
  const said = words(quote);
  return drafts.some((draft) => contains(said, draft) || contains(draft, said)) ? null : quote;
}

/**
 * One question with what it needs to be judged. Each option's own preview comes first. Otherwise
 * the newest text of the turn that has pictures or a draft, else the newest text, fills in the
 * rest, by structure and exact names only.
 */
export function designModel(
  question: DesignQuestion,
  texts: ReadonlyArray<string>,
  inSet: boolean,
): DesignModel {
  const base = question.options.map((option) => {
    const preview = readPreview(option.preview);
    const description = option.description?.trim();
    return {
      value: option.value ?? option.label,
      name: option.label.replace(RECOMMENDED, "") || option.label,
      suggested: RECOMMENDED.test(option.label),
      description: description && description !== option.label ? description : null,
      picture: preview.picture,
      text: preview.text,
    };
  });
  const reads = texts.map((text) => ({ text, read: readMessage(text) }));
  const chosen =
    reads.findLast(({ read }) => read.pictures.length > 0 || receivedIn(read, base) !== null) ??
    reads.at(-1);
  if (!chosen) {
    return {
      header: question.header,
      question: question.question,
      options: base,
      received: null,
      draft: null,
      shown: [],
      message: null,
    };
  }
  const { read } = chosen;
  const own = new Set(
    base.flatMap((option) => (option.picture ? [sourceKey(option.picture.source)] : [])),
  );
  const seen = new Set<string>();
  const pictures = scopeFor(read, question.header, inSet).filter((picture) => {
    const key = sourceKey(picture.source);
    if (own.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const pairs = pairPictures(base, pictures, read) ?? new Map<number, number>();
  const paired = new Set(pairs.values());
  const picture = (index: number) => {
    const { alt, source } = pictures[index]!;
    return { alt, source };
  };
  return {
    header: question.header,
    question: question.question,
    options: base.map((option, at) => {
      const index = pairs.get(at);
      return index === undefined ? option : { ...option, picture: picture(index) };
    }),
    received: receivedIn(read, base),
    draft: read.draft,
    shown: pictures.flatMap((_, index) => (paired.has(index) ? [] : [picture(index)])),
    message: chosen.text,
  };
}
