// Fork-only: the Call Lab's word rules for the call helper, ported as they are. They decide what
// the user already heard, which job words name, and when a spoken line claims work nobody started.

/** A job as these rules see it. */
export interface JobWords {
  readonly id: string;
  readonly short: string;
  readonly topic: string;
  readonly thread: string;
  readonly main: boolean;
  readonly kid?: boolean;
  readonly state: string;
  readonly startedAtMs: number;
  readonly result?: string | undefined;
  readonly toldResult?: string | undefined;
}

const SKIP = new Set(
  (
    "the a an my our your this that these those some any me us it its them i we you he she they " +
    "so ok okay oh um uh well yeah hey please just also actually now then and or but too really maybe " +
    "their his her own there here separate other another more again if whether which what how when " +
    "today tonight tomorrow week week's weekly today's sunday's saturday's monday's thread threads request"
  ).split(" "),
);
// Verbs and vague words are skipped only before the job's first noun: "chart the rain" but "rain chart".
const LEAD = new Set(
  (
    "need want like would could can will should must let lets let's go get got make made do does did " +
    "find check look looking see show tell give put add plan chart sort figure work start try keep move " +
    "search fix set write read open bring take pick call ask send update change one ones thing things " +
    "forget drop cancel skip stop bother leave shorten lengthen water retry redo job jobs part new"
  ).split(" "),
);
const PREP = new Set(
  "to for of in on at by with without from into onto about next near before after under over than out every each is are was were be been being".split(
    " ",
  ),
);
const NUM = /^(\d+|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third)$/;

const lowerWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\w\s'-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

function head(clause: string): string[] {
  const out: string[] = [];
  for (const w of lowerWords(clause)) {
    if (PREP.has(w)) {
      if (out.length) break;
      continue;
    }
    if (SKIP.has(w) || NUM.test(w) || (!out.length && LEAD.has(w))) continue;
    out.push(w);
  }
  return out;
}

const clausesOf = (text: string) =>
  text
    .split(/[.!?;,:]|\s(?:and|but|then)\s/i)
    .map(head)
    .filter((h) => h.length);

/** A short noun phrase (1 to 3 words) for a job topic: its first clause that names something. */
export function nounPhrase(topic: string, max = 3): string {
  return (clausesOf(topic)[0] ?? []).slice(-max).join(" ");
}

/** The same from a user's own words: the clause with the most to name. */
export function nounPhraseFromWords(words: string, max = 3): string {
  const all = clausesOf(words);
  if (!all.length) return "";
  return all
    .reduce((a, b) => (b.length > a.length ? b : a))
    .slice(-max)
    .join(" ");
}

/** A job's name: a short noun phrase from the job, never its first words. */
export const shortName = (topic: string) =>
  nounPhrase(topic) || nounPhraseFromWords(topic) || "new job";

/** A line of talk; `heardChars` is set when the user cut the voice off there. */
export interface TalkLine {
  readonly who: "user" | "helper" | "thread";
  readonly text: string;
  readonly atMs: number;
  /** Thread only: title of the thread that spoke this line aloud. */
  readonly threadTitle?: string;
  readonly heardChars?: number;
  /**
   * The line was stopped while playing (the user spoke over it, muted, or the voice failed). The
   * app does not measure how much played, so `heardChars` 0 then means "not known".
   */
  readonly interrupted?: boolean;
  /**
   * Earlier sentences up to `heardChars` finished playing; the remaining tail was cut off with
   * unknown playback progress.
   */
  readonly partialUncertain?: boolean;
  /** The same line on every turn: `atMs` is rebuilt from two clocks and can move by 1 ms. */
  readonly key?: number;
}

export const isCut = (line: Pick<TalkLine, "text" | "heardChars">) =>
  line.heardChars !== undefined && line.heardChars < line.text.length;
export const heardPart = (line: Pick<TalkLine, "text" | "heardChars">) =>
  isCut(line) ? line.text.slice(0, line.heardChars).trim() : line.text;
export const unheardPart = (line: Pick<TalkLine, "text" | "heardChars">) =>
  isCut(line) ? line.text.slice(line.heardChars).trim() : "";

/** Said once wherever a model reads the user's transcribed words. */
export const STT_WORDS_NOTE =
  'These are speech-to-text words; similar-sounding words may be mistaken (for example "threat" for "thread").';

/** The longest single line a model is given about one thing said on the call. */
export const LINE_CHARS = 300;

/** Text on one line, cut to `max` characters with an ellipsis. */
export const oneLine = (text: string, max = LINE_CHARS) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…` : flat;
};

/** A talk line as the user knows it, for the helper and the threads. */
export function asHeard(line: TalkLine): string {
  if (!isCut(line)) return line.text;
  const heard = heardPart(line);
  if (!heard && line.interrupted) {
    return `[CUT OFF; how much the user heard is not known: "${line.text}"]`;
  }
  if (!heard) return `[NOT HEARD by the user: "${line.text}"]`;
  if (line.partialUncertain) {
    return `${heard} [CUT OFF during the rest; how much of this the user heard is not known: "${unheardPart(line)}"]`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
  return `${heard} [CUT OFF. The user did not hear the rest: "${unheardPart(line)}"]`;
}

/** Sentences, split only where a sentence ends: "7 p.m., daily" and "17.6 mm" stay whole. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const STATUS =
  /\b(what'?s (still|left|open|new|happening|going on|done|finished)|where (are|were) we|where do we stand|status|anything (new|else)|are we (set|done)|how'?s|who'?s on|what needs|update me|recap|summar\w*|sum (it |that )?up|(what|everything) (got|has been|we|you|i) ?(got )?(done|finished)|what (did|have) (we|you) (get |got )?(done|finish\w*)|read (me|it|that|them) (back|out|what)|go over|run (me )?through|remind me|tell me (again|what)|wrap (it |that )?up)\b/i;
/** A status question or a request for a summary: every fact may be said again. */
export const isSummaryAsk = (words: string) => STATUS.test(words);

const spaced = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ")} `;
const stem = (w: string) => w.replace(/(ies|es|s)$/, "");
const SMALL = new Set(
  "the and for new job our its one two all any out off get set put see run way now too yet but not who how why can may did has had was are".split(
    " ",
  ),
);
const nameWords = (job: JobWords) => [
  ...new Set(
    `${job.short} ${nounPhrase(job.topic)} ${job.main ? "" : job.thread}`
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2 && !SMALL.has(w))
      .map(stem),
  ),
];
/** Does `text` name job `job`? */
export const names = (text: string, job: JobWords) =>
  nameWords(job).some((w) => spaced(text).includes(` ${w}`));

const LEAD_IN = /^\s*((and|so|but|ok|okay|oh|um|uh|well|then|also|right|hey|now)\b[\s,]*)*/i;
export const isQuestion = (words: string) =>
  /\?\s*$/.test(words.trim()) ||
  /^(what|which|how|where|when|who|why|did|does|do|is|are|was|were|can|could|has|have)\b/i.test(
    words.replace(LEAD_IN, ""),
  );

const ASKS = /\b(again|repeat|remind|tell|say|read)\b/i;
const PLAIN = new Set(
  "said found done finished ready came back result also still just already yes that this with from into".split(
    " ",
  ),
);
const factWords = (text: string, job: JobWords) => {
  const own = nameWords(job);
  return spaced(text)
    .split(/\s+/)
    .filter((w) => w.length > 2 && !SMALL.has(w) && !PLAIN.has(w))
    .map(stem)
    .filter((w) => !own.some((n) => w.startsWith(n) || n.startsWith(w)));
};

function repeats(sentence: string, job: JobWords): boolean {
  if (job.toldResult == null || job.toldResult !== job.result || !names(sentence, job))
    return false;
  const told = new Set(factWords(job.toldResult, job));
  const facts = factWords(sentence, job);
  return facts.filter((w) => told.has(w)).length >= 0.6 * facts.length;
}

/**
 * Leaves out sentences that only repeat a result the user already heard and did not ask for. A
 * summary drops nothing; a question drops repeats only when it names another job. `fresh`: news
 * being told in this very turn.
 */
export function dropRepeats(
  speech: string,
  input: {
    readonly words: string;
    readonly jobs: ReadonlyArray<JobWords>;
    readonly fresh: ReadonlyArray<string>;
  },
): { readonly speech: string; readonly dropped: ReadonlyArray<JobWords> } {
  const { words, fresh } = input;
  if (!speech || isSummaryAsk(words)) return { speech, dropped: [] };
  const jobs = input.jobs.filter((job) => !job.kid);
  if (isQuestion(words) && !jobs.some((job) => names(words, job))) return { speech, dropped: [] };
  const keep: string[] = [];
  const dropped = new Set<JobWords>();
  for (const s of sentences(speech)) {
    const old = jobs.filter(
      (job) =>
        !fresh.includes(job.id) &&
        repeats(s, job) &&
        !((isQuestion(words) || ASKS.test(words)) && names(words, job)),
    );
    if (old.length) for (const job of old) dropped.add(job);
    else keep.push(s);
  }
  if (!dropped.size || (!keep.length && isQuestion(words))) return { speech, dropped: [] };
  return { speech: keep.join(" "), dropped: [...dropped] };
}

/** A voice line cut off halfway: the jobs it told that the user really heard, by whole sentence. */
export function heardJobs<J extends JobWords>(line: TalkLine, jobs: ReadonlyArray<J>): J[] {
  if (!isCut(line)) return [...jobs];
  const heard = heardPart(line);
  const said = sentences(line.text);
  return jobs.filter((job) => said.some((s) => names(s, job) && heard.includes(s)));
}

const PROMISE =
  /^(checking|looking|adding|finding|sorting|putting|moving|starting|sending|shortening|trying|retrying|planning|making|getting|asking|charting|setting)\b|\b(i'?ll|i will|we'?ll|it'?ll|going to|will now)\s+(have|get|ask|send|start|set|look|check|add|put|move|sort|find|try|make|pass)\b/;
const STATE = /\b(started|on it|kicked off|sent|passed|working on|set up)\b/;
const COUNT: Readonly<Record<string, number>> = {
  two: 2,
  both: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const RECENT_MS = 5 * 60_000;
const ENDED = new Set(["done", "failed", "cancelled"]);
/** Words that make a past-tense line about an ended job a new action: "sent it again". */
const FRESH =
  /\b(again|just|another|second|third|next|new|more|other|re-?(sent|started|ran|done))\b/;
const SAYS_END: Readonly<Record<string, RegExp>> = {
  failed: /\b(fail\w*|did ?n[o']?t (work|go)|could ?n[o']?t|went wrong|error)\b/,
  cancelled: /\b(cancel\w*|stopp\w*|dropp\w*|called off)\b/,
};
/** The line names the job by its short name or thread, as whole words, not by topic words. */
const namedWhole = (s: string, job: JobWords) =>
  `${job.short} ${job.main ? "" : job.thread}`
    .toLowerCase()
    .split(/\W+/)
    .some((w) => w.length > 3 && !(w in COUNT) && spaced(s).includes(` ${w} `));
/**
 * A past-tense line about a job that started earlier is true. An ended job makes it true only
 * when the user asked about work (not for new work), the line names that job, claims no new
 * action, and, for a failed or cancelled job, says so.
 */
const reportsTruly = (s: string, job: JobWords, asksAbout: boolean) =>
  !ENDED.has(job.state) ||
  (asksAbout && namedWhole(s, job) && !FRESH.test(s) && (SAYS_END[job.state]?.test(s) ?? true));

/** The sentences of `speech` that claim work, minus those the board already makes true. */
export function workClaims(
  speech: string,
  input: {
    readonly jobs: ReadonlyArray<JobWords>;
    readonly atMs: number;
    /** The user's words this turn, when known: an ended job excuses a line only for a question. */
    readonly words?: string;
  },
): string[] {
  const { jobs, atMs, words } = input;
  const asksAbout = words === undefined || isQuestion(words) || isSummaryAsk(words);
  const out: string[] = [];
  const running = jobs.filter(
    (job) => job.state === "working" && !job.kid && job.startedAtMs < atMs,
  );
  for (const sentence of speech.split(/(?<=[.!?])\s+/)) {
    const s = sentence
      .toLowerCase()
      .trim()
      .replace(/\b(start(s|ing)?|set up) (at|on|from|around|by) [\w:]+/g, " ");
    const promise = PROMISE.test(s);
    if (!promise && !STATE.test(s)) continue;
    const named = jobs.filter((job) =>
      [job.short, job.thread, job.topic].some((n) =>
        n
          .toLowerCase()
          .split(/\W+/)
          .some((w) => w.length > 3 && !(w in COUNT) && s.includes(w)),
      ),
    );
    if (named.some((job) => running.includes(job))) continue;
    const digits = /\b(\d+)\b/.exec(s)?.[1];
    const word = /\b(two|both|three|four|five|six|seven|eight|nine|ten)\b/.exec(s)?.[1];
    const n = digits
      ? Number(digits)
      : word
        ? (COUNT[word] ?? 0)
        : /\b(they|them|those|all)\b/.test(s)
          ? 1
          : 0;
    if (
      !named.length &&
      n &&
      running.filter((job) => atMs - job.startedAtMs < RECENT_MS).length >= n
    )
      continue;
    if (!promise && named.some((job) => job.startedAtMs < atMs && reportsTruly(s, job, asksAbout)))
      continue;
    out.push(sentence.trim());
  }
  return out;
}

/** The voice talks to "you": a sentence about "the user" or the reply's tags is its own notes. */
export function dropNotes(speech: string): { readonly speech: string; readonly dropped: string } {
  const all = speech.split(/(?<=[.!?])\s+/);
  const keep = all.filter((s) => !/\b(the user|tags?)\b/i.test(s));
  return {
    speech: keep.join(" ").trim(),
    dropped: all
      .filter((s) => !keep.includes(s))
      .join(" ")
      .trim(),
  };
}

/** Words that point at something without naming it: "that other one", "the other", "it". */
export function isVague(words: string): boolean {
  const w = words
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "");
  return (
    w.split(/\s+/).length <= 6 && /\b(th(at|is|e) (other )?ones?|the other|that|it|there)\b/.test(w)
  );
}

/** The first sentence when it is short (1 to 4 words) and more words follow it; else null. */
export function leadAnswer(words: string): string | null {
  const m = /^\s*([^.!?]+[.!?])\s+(\S.*)$/s.exec(words);
  const first = m?.[1]?.trim();
  return first && first.split(/\s+/).length <= 4 ? first : null;
}

/** The note for the helper's next turn, or "" when nothing earlier is waiting for a reply. */
export function shortAnswerNote(input: {
  readonly words: string;
  readonly ownAsk: boolean;
  readonly lastVague: { readonly words: string; readonly did: string } | null;
  readonly threadAsk: {
    readonly ids: ReadonlyArray<string>;
    readonly names: string;
    readonly text: string;
  } | null;
}): string {
  const { words, ownAsk, lastVague, threadAsk } = input;
  const lead = leadAnswer(words);
  const notes: string[] = [];
  if (threadAsk && lead)
    notes.push(
      `Your last turn read out a question from ${threadAsk.names}: "${threadAsk.text}". The words start with a short reply, "${lead}": send it to the thread that asked ({work same ${threadAsk.ids[0]} "${lead}"}), then do the rest.`,
    );
  if (lastVague)
    notes.push(
      `Your last turn acted on vague words, "${lastVague.words}" (you did: ${lastVague.did}). If these words name a different one, they correct you: do what they name instead.`,
    );
  if (lead && !threadAsk && (ownAsk || lastVague))
    notes.push(
      `The words start with a short reply, "${lead}". Treat it as the reply to your last turn and act on it first (for example open the thread it names), then do the rest.`,
    );
  return notes.length ? `\n\n${notes.join(" ")}` : "";
}

const NUM_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
};

/** Every number in `text`, as digits, whether written as digits or words. */
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/\d+(?:[.,]\d+)?|[a-z]+/g)) {
    const w = m[0];
    if (/^\d/.test(w)) out.add(String(Number(w.replace(",", "."))));
    else if (w in NUM_WORDS) out.add(String(NUM_WORDS[w]));
  }
  return out;
}
