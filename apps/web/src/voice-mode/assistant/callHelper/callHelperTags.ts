// Fork-only: reads the call helper's curly tags, as the Call Lab does. The server hands back the
// model's own text, so a later change to these rules needs no new server.
import { isQuestion } from "./callHelperWords";

/** "hard": stop the thread now, then send. "soft": send; it reads the words at its next chance. */
export type Steer = "hard" | "soft";

export type HelperTag =
  | {
      readonly kind: "work-in";
      readonly thread: string;
      readonly ref: string;
      readonly steer?: Steer;
    }
  | { readonly kind: "work-new"; readonly ref: string; readonly under?: string }
  | {
      readonly kind: "work-same";
      readonly ref: string;
      readonly text?: string;
      readonly steer?: Steer;
    }
  | { readonly kind: "stop" | "resume" | "open" | "later"; readonly ref: string }
  | { readonly kind: "ask" | "hold" | "silent" | "quiet" | "back" };

const Q = String.raw`["“]([^"”]*)["”]`;
const id = (s: string | undefined) => (s ?? "").toUpperCase();
const text = (s: string | undefined) => (s ?? "").trim();
/** An optional last word: "hard" or "soft" steer. Any other word is read and ignored. */
const LAST = String.raw`(?:\s+([a-z]+))?`;
const steerOf = (s: string | undefined): { readonly steer?: Steer } => {
  const word = (s ?? "").toLowerCase();
  return word === "hard" || word === "soft" ? { steer: word } : {};
};

const FORMS: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => HelperTag]> = [
  [
    new RegExp(String.raw`^work\s+in\s+${Q}\s+${Q}${LAST}$`, "i"),
    (m) => ({ kind: "work-in", thread: text(m[1]), ref: text(m[2]), ...steerOf(m[3]) }),
  ],
  [
    new RegExp(String.raw`^work\s+new\s+${Q}(?:\s+under\s+(R\d+))?$`, "i"),
    (m) => ({ kind: "work-new", ref: text(m[1]), ...(m[2] ? { under: id(m[2]) } : {}) }),
  ],
  [/^work\s+new\s+([^"“”{}]+?)$/i, (m) => ({ kind: "work-new", ref: text(m[1]) })],
  [
    new RegExp(String.raw`^work\s+same\s+(R\d+)\s+${Q}${LAST}$`, "i"),
    (m) => ({ kind: "work-same", ref: id(m[1]), text: text(m[2]), ...steerOf(m[3]) }),
  ],
  [
    new RegExp(String.raw`^work\s+same\s+(R\d+)${LAST}$`, "i"),
    (m) => ({ kind: "work-same", ref: id(m[1]), ...steerOf(m[2]) }),
  ],
  [/^stop\s+(R\d+)$/i, (m) => ({ kind: "stop", ref: id(m[1]) })],
  [/^resume\s+(R\d+)$/i, (m) => ({ kind: "resume", ref: id(m[1]) })],
  [/^later\s+(R\d+)$/i, (m) => ({ kind: "later", ref: id(m[1]) })],
  [new RegExp(String.raw`^open\s+${Q}$`, "i"), (m) => ({ kind: "open", ref: text(m[1]) })],
  [/^open\s+([^"“”{}]+?)$/i, (m) => ({ kind: "open", ref: text(m[1]) })],
  [
    /^(ask|hold|silent|quiet|back)$/i,
    (m) => ({
      kind: (m[1] ?? "").toLowerCase() as "ask" | "hold" | "silent" | "quiet" | "back",
    }),
  ],
];

/** Every action tag in `raw`, in order. News tags are read by `readNewsTags`. */
export function readTags(raw: string): HelperTag[] {
  const tags: HelperTag[] = [];
  for (const m of raw.matchAll(/\{\s*([^{}]*?)\s*\}/g)) {
    for (const [re, make] of FORMS) {
      const hit = re.exec(m[1] ?? "");
      if (hit) {
        tags.push(make(hit));
        break;
      }
    }
  }
  return tags;
}

export interface NewsTags {
  readonly told: string[];
  readonly asks: string[];
  readonly answers: Array<{ readonly req: string; readonly text: string }>;
  readonly reads: string[];
  later: boolean;
}

const ids = (s: string | undefined) => (s?.match(/R\d+/gi) ?? []).map(id);

/** `{told R2}`, `{ask R2 R3}`, `{answer R2 "…"}`, `{read R2}` and `{later}`. */
export function readNewsTags(raw: string): NewsTags {
  const out: NewsTags = { told: [], asks: [], answers: [], reads: [], later: false };
  for (const m of raw.matchAll(/\{\s*([^{}]*?)\s*\}/g)) {
    const t = m[1] ?? "";
    let x: RegExpExecArray | null;
    if ((x = /^told\s+((?:R\d+[\s,]*)+)$/i.exec(t))) out.told.push(...ids(x[1]));
    else if ((x = /^ask\s+((?:R\d+[\s,]*)+)$/i.exec(t))) out.asks.push(...ids(x[1]));
    else if ((x = /^answer\s+(R\d+)\s+["“]([^"”]*)["”]$/i.exec(t)))
      out.answers.push({ req: id(x[1]), text: x[2] ?? "" });
    else if ((x = /^read\s+(R\d+)$/i.exec(t))) out.reads.push(id(x[1]));
    else if (/^later$/i.test(t)) out.later = true;
  }
  return out;
}

/** The words to say: the reply without its tags. */
export const spokenPart = (raw: string) =>
  raw
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Past this many words a reply is not speech: it keeps its tags and says its first sentence. */
export const SPOKEN_WORD_LIMIT = 60;
/** Higher limit when the user asks for an eyes-free readout of a waiting task or its options. */
export const TASK_READOUT_WORD_LIMIT = 150;

const TASK_READOUT_ASK =
  /\b(?:options?|choices?|alternatives?|visuals?|pictures?|images?|screenshots?|mockups?|rendered\s+pages?|what(?:'s|\s+is|\s+are|\s+does|\s+do)\s+(?:it|that|this|they|the\s+(?:task|card|thread|question|one)|[a-z]+(?:\s+[a-z]+){0,2})\s+(?:asking|need(?:ing)?|want(?:ing)?|saying|waiting\s+(?:on|for))|what(?:'s|\s+is)\s+(?:waiting|in\s+tasks|the\s+(?:task|question|card|choice|decision))|read\s+(?:it|that|this|them|the\s+(?:task|card|question|options?|choices?))(?:\s+(?:out|aloud|to\s+me))?|walk\s+me\s+through|tell\s+me\s+(?:about\s+the\s+(?:task|card|question)|what\s+it(?:'s|\s+is)\s+asking|what\s+it\s+needs)|give\s+me\s+the\s+details|explain\s+the\s+(?:task|card|question|options?|choices?)|any\s+(?:visuals?|pictures?|images?|screenshots?|mockups?)|does\s+it\s+have\s+(?:any\s+)?(?:visuals?|pictures?|images?|screenshots?|mockups?|a\s+page|pages?))\b/i;

/** True when the user's words ask what a waiting task needs, what its options/visuals are, or to read it out. */
export function isTaskReadoutAsk(utterance: string): boolean {
  const normalized = utterance
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 && TASK_READOUT_ASK.test(normalized);
}

const ASK_TO_SEE =
  /\b(?:open|show|take (?:me|us)|bring (?:me|us)|(?:bring|pull) (?:(?:it|that(?: one)?) )?up|go (?:back to|(?:over )?there)|(?:go|switch|jump) (?:over )?to|let me see|can i see|look at|navigate to|head to|send (?:me|us) to|put (?:me|us) (?:on|in))\b/i;
const NEGATED_OPEN_GUARD = new RegExp(
  String.raw`\b(?:don['’]?t|never|(?<!why )not)(?: (?:please|just|ever|want to))? ${ASK_TO_SEE.source}`,
  "i",
);
/** A plain yes to an offer, with nothing else asked. */
const YES_WORD = String.raw`(yes|yeah|yep|sure|ok(ay)?|please|do it|go ahead|go for it|start it|i want (it|that))`;
export const SAYS_YES = new RegExp(String.raw`^\W*${YES_WORD}(\W+${YES_WORD})*[\s.!,]*$`, "i");
const OPEN_YES = new RegExp(String.raw`\b(?:please do(?: it)?|absolutely|${YES_WORD})\b`);
const OPEN_FILLER = `(?:uh|um|so|just|${OPEN_YES.source})`;
const OPEN_PREFIX = new RegExp(`^(?:${OPEN_FILLER}(?: |$))+`);
const OPEN_SUFFIX = new RegExp(`(?: ${OPEN_FILLER})+$`);
const OPEN_CHOICE =
  /^(?:(?:the )?(?:first|second|third|other|last)(?: one)?|that one|that s the one|number (?:one|two|three|[1-3]))$/;
const BACK_TO_EVERYTHING_GUARD = /\b(?:back|return)\s+to\s+everything\b/i;
const NEGATED_BACK_GUARD =
  /\b(?:don't|dont|do\s+not|never|not)\s+(?:go|take\s+(?:me|us)|bring\s+(?:me|us)|put\s+(?:me|us)|switch|jump|flip|head|return)\s+back\b/i;
const ASK_TO_GO_BACK =
  /^(?:(?:ok|okay|so|and|now|hey|please|just) )*back(?: please| now)?$|\b(?:go|take\s+(?:me|us)|bring\s+(?:me|us)|put\s+(?:me|us)|switch|jump|flip|head|return)\s+back\b|\b(?:previous|prior|last|earlier)\s+(?:thread|screen|chat|view|page|one)\b|\b(?:back|return)\s+to\s+(?:(?:the\s+)?(?:previous|prior|last|earlier)\s+(?:thread|screen|chat|view|page|one)|(?:the\s+)?(?:thread|screen|chat|view|page|one)\s+(?:i|we)\s+(?:was|were)|(?:where|what)\s+(?:i|we)\s+(?:was|were))\b|\b(?:the\s+)?(?:thread|screen|chat|view|page|one)\s+(?:i|we)\s+(?:was|were)\s+(?:just\s+)?(?:looking\s+at|on|viewing|reading)\b/i;

/** True when the user's words ask to return to a previous thread or screen (never "back to Everything"). */
function askedToGoBack(utterance: string): boolean {
  const normalized = utterance
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (
    !normalized ||
    BACK_TO_EVERYTHING_GUARD.test(normalized) ||
    NEGATED_BACK_GUARD.test(normalized)
  ) {
    return false;
  }
  return ASK_TO_GO_BACK.test(normalized);
}
const wordsOf = (t: string) => t.toLowerCase().match(/[a-z]{3,}/g) ?? [];
const near = (a: string, b: string) => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    a.slice(i) === b.slice(i + 1)
  );
};
const soundsNamed = (name: string, utterance: string) => {
  const said = wordsOf(utterance);
  return wordsOf(name)
    .filter((w) => w !== "thread")
    .some((w) => said.some((u) => near(w, u)));
};

const titleWords = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/** A spoken title may omit decorations and a trailing project label. */
export function matchesOpenTitle(title: string, name: string): boolean {
  if (title.toLowerCase() === name.toLowerCase()) return true;
  const key = titleWords(name);
  return (
    key !== "" &&
    (titleWords(title) === key || titleWords(title.replace(/\s*\([^()]*\)\s*$/, "")) === key)
  );
}

/** A choice can be just the project label, as in "the paint shop one". */
function answersOpen(name: string, words: string): boolean {
  if (words.includes("?") || /\b(?:no|nope|never|not|don['’]?t)\b/i.test(words)) return false;
  const spoken = titleWords(words);
  const answer = spoken.replace(OPEN_PREFIX, "").replace(OPEN_SUFFIX, "");
  // The question detector treats a leading "do" as a question, even in "Do it".
  if (!answer) return OPEN_YES.test(spoken);
  if (isQuestion(words)) return false;
  const choice = answer.replace(/^(?:go with|i mean) /, "");
  if (OPEN_CHOICE.test(choice) || matchesOpenTitle(name, choice)) return true;
  const part = choice.replace(/^the /, "").replace(/ one$/, "");
  return part !== "" && ` ${titleWords(name)} `.includes(` ${part} `);
}

export interface HelperRead {
  readonly tags: HelperTag[];
  readonly speech: string;
  /** Set when the reply cannot be used as it is; the caller decides what happens instead. */
  readonly guard?: "tag spoken as words" | "too long";
  /** An open the words did not ask for was dropped; the line says so instead of the claim. */
  readonly openDropped?: { readonly claimed: string; readonly name: string };
  /** A back navigation the words did not ask for was dropped; the line says so instead. */
  readonly backDropped?: { readonly claimed: string };
}

/**
 * The reply as the call uses it. An open stands only when the words ask to see something and it
 * names a thread that exists, or one word of the name sounds like the user's. After the helper's
 * own question, a short name, choice or confirmation can open a known thread.
 * `{back}` stands only when the words ask to go back.
 */
const WORK_TAG_KINDS = new Set(["work-new", "work-in", "work-same", "resume", "stop"]);

export function readReply(
  raw: string,
  utterance: string,
  input: {
    readonly afterAsk: boolean;
    readonly names: ReadonlyArray<string>;
    readonly canOpen?: (name: string) => boolean;
    readonly hasWaitingTask?: boolean;
  },
): HelperRead {
  const all = readTags(raw);
  const speech = spokenPart(raw);
  if (/^\W*(work (new|same|in)|new "|in "|same R\d|stop R\d|open ")/i.test(speech))
    return { tags: all, speech: "", guard: "tag spoken as words" };
  const wordLimit =
    input.hasWaitingTask &&
    !all.some((tag) => WORK_TAG_KINDS.has(tag.kind)) &&
    isTaskReadoutAsk(utterance)
      ? TASK_READOUT_WORD_LIMIT
      : SPOKEN_WORD_LIMIT;
  const words = utterance.replace(/\s+/g, " ").trim();
  const asked = (name: string) => {
    if (!name || NEGATED_OPEN_GUARD.test(words)) return false;
    const explicit = ASK_TO_SEE.test(words);
    if (!explicit && !(input.afterAsk && answersOpen(name, words))) return false;
    return (
      input.names.some((title) => matchesOpenTitle(title, name)) ||
      input.canOpen?.(name) ||
      (explicit && soundsNamed(name, words))
    );
  };
  const wantsBack = askedToGoBack(utterance);
  const tags = all.filter(
    (tag) => (tag.kind !== "open" || asked(tag.ref)) && (tag.kind !== "back" || wantsBack),
  );
  const dropped = all.find((tag) => tag.kind === "open" && !tags.includes(tag));
  if (dropped && dropped.kind === "open") {
    return {
      tags,
      speech: `I stayed here. Say "open ${dropped.ref}" to see it.`,
      openDropped: { claimed: speech, name: dropped.ref },
    };
  }
  const droppedBack = all.find((tag) => tag.kind === "back" && !tags.includes(tag));
  if (droppedBack) {
    return {
      tags,
      speech: 'I stayed here. Say "go back" to return to your previous thread.',
      backDropped: { claimed: speech },
    };
  }
  if (speech.split(/\s+/).length > wordLimit) return { tags, speech, guard: "too long" };
  return { tags, speech };
}
