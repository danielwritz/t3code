// Fork-only: the readout gate. Before a call hears something the user did not ask for, it
// decides whether that is spoken, signalled with a chime, or left on screen. Tier 0 is local
// rules; a Tier 1 judge may answer the cases Tier 0 marks `escalate`, with Tier 0 as fallback.

/** Bump on any rule change here, and rerun `voiceReadoutGate.test.ts` (its gold cases). */
export const READOUT_GATE_VERSION = "readout-gate@1.4.0";
/** A Tier 1 judge slower than this loses; the Tier 0 decision stands. */
const READOUT_JUDGE_TIMEOUT_MS = 350;

export type ReadoutDecision = "speak" | "brief_chime" | "hold_silent";

/**
 * Who started the run a reply belongs to. `thread_followup` is a turn T3's server started to carry
 * on the thread's own work (a helper's result, a restart or usage-limit resume, a watched PR).
 */
export type RunOrigin =
  | "user_solicited"
  | "thread_followup"
  | "agent_message"
  | "scheduled_task"
  | "second_look";

export type ReadoutCandidate =
  | {
      readonly kind: "reply";
      readonly origin: RunOrigin;
      /** The reply so far; `final` once it stopped streaming. */
      readonly text: string;
      readonly final: boolean;
    }
  | { readonly kind: "thinking"; readonly origin: RunOrigin }
  /** A question or approval waiting on the thread. */
  | { readonly kind: "pending_request"; readonly helperOwnsThread: boolean }
  | { readonly kind: "helper_done"; readonly failed: boolean; readonly helperOnCall: boolean };

export interface ReadoutVerdict {
  readonly version: typeof READOUT_GATE_VERSION;
  readonly decision: ReadoutDecision;
  readonly tier: "tier0" | "tier1";
  readonly reason: string;
  /**
   * Tier 0 is unsure: a Tier 1 judge may answer instead, and `decision` is its fallback. Never set
   * on a reply that asks the user something or reports trouble, so no judge can silence those.
   */
  readonly escalate: boolean;
}

/** Phase 2's hook: a fast model judging one unsolicited reply. A rejection keeps Tier 0. */
export type ReadoutJudge = (
  candidate: Extract<ReadoutCandidate, { readonly kind: "reply" }>,
  signal: AbortSignal,
) => Promise<ReadoutDecision>;

interface OriginMessage {
  readonly id: string;
  readonly createdBy?: string | undefined;
  readonly scheduledTaskId?: string | undefined;
  readonly senderThreadId?: string | undefined;
  readonly linkedSender?: unknown;
}

/**
 * The origin of the run `runId`, read from the message that started it. Anything unknown counts
 * as the user's own, so a missing record never silences a reply.
 */
export function runOrigin(
  thread: {
    readonly runs: ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>;
    readonly messages: ReadonlyArray<OriginMessage>;
  },
  runId: string | null | undefined,
  lookRuns: ReadonlySet<string>,
  threadId?: string,
): RunOrigin {
  if (!runId) return "user_solicited";
  if (lookRuns.has(runId)) return "second_look";
  const messageId = thread.runs.find((run) => run.id === runId)?.userMessageId;
  const message = thread.messages.find((m) => m.id === messageId);
  if (!message) return "user_solicited";
  if (message.scheduledTaskId !== undefined) return "scheduled_task";
  // A worktree handoff names the thread itself as sender: that is its own work carrying on.
  const fromElsewhere =
    (message.senderThreadId !== undefined && message.senderThreadId !== threadId) ||
    message.linkedSender !== undefined;
  if (fromElsewhere) return "agent_message";
  return message.createdBy === "agent" || message.createdBy === "system"
    ? "thread_followup"
    : "user_solicited";
}

// Curly quotes fold to straight ones, so "couldn’t" matches like "couldn't".
const CURLY_SINGLE = /[\u2018\u2019\u201B\u2032]/g;
const CURLY_DOUBLE = /[\u201C\u201D\u201F\u2033]/g;
// A fenced block is never read aloud, so it is not judged either.
const FENCED = /```[\s\S]*?(?:```|$)/g;
// Inline code is checked for trouble ("result: `FAILED`"), but its `?` asks nothing.
const INLINE_CODE = /`[^`\n]*`/g;
const URL = /\bhttps?:\/\/\S+/g;
// "No errors", "0 failed", "none blocked": a clean report, not trouble.
const NO_TROUBLE =
  /\b(?:no|none|zero|0|nothing|without)\s+(?:\w+\s+)?(?:fail(?:ed|ures?|s)?|errors?|blockers?|blocked|alerts?|warnings?|issues?|problems?|conflicts?)\b/gi;
const ASKS_USER = [
  /\?/,
  /^\s*(?:question|decision(?: needed)?|needs you|action needed)\s*:/im,
  /\bheads[- ]up\b/i,
  // The user named in the third person: "Needs Robin:", "waits for Robin's click", "Robin's call".
  /\b(?:[Nn]eeds?|[Ww]ait(?:s|ing)? (?:on|for)) [A-Z][a-z]+(?:'s)?\b/,
  /\b[A-Z][a-z]+'s (?:call|ok|okay|yes|go|click|review|decision|pick|choice|word|sign-?off)\b/,
  /\b[A-Z][a-z]+ (?:still )?(?:should|must|has to|needs to|will need|gets to|picks|decides|approves|reviews|gives|signs)\b/,
  /\b(?:approve|approval|sign[- ]off|go-ahead|go or no-go|green light|okay to|ok to)\b/i,
  /\b(?:needed|required|requires|must)\b/i,
  /\b(?:you|your|you're|you'll|yourself)\b/i,
  /\b(?:please|let me know|tell me|get back to me|up to you|when you can|decision card|card|click|in tasks)\b/i,
  /\b(?:pick|picks|choose|chooses|decide|decides|confirm|override)\b/i,
  /\b(?:should|shall|can|could|may) i\b|\b(?:do you want|want me to|would you like)\b/i,
];
const TROUBLE = [
  /\b(?:urgent|asap|blocked|blocker|blocking|stuck|stalled|hung|wedged|crash(?:ed|es|ing)?|broke|broken|outage|died|dead|bailed|choked|blew up)\b/i,
  /\b(?:is|are|went|goes|was|were) down\b|\b(?:offline|unreachable|unavailable|degraded|not responding)\b/i,
  /\bfail(?:s|ed|ing|ure|ures)?\b|\berror(?:s|ed)?\b/i,
  /\b(?:rejected|refused|denied|declined|aborted|cancell?ed|killed|reverted|rolled back|lost|missing|corrupt(?:ed)?)\b/i,
  /\b(?:timed? ?out|time-?out|throttled|rate[- ]limit(?:ed)?|quota|limit (?:is |was |has been )?(?:reached|hit|exceeded))\b/i,
  /\b(?:is|are|almost|nearly|disk) full\b|\d+% full\b|\b(?:expires?|expired|expiring|overdue|deadline|running out|almost out)\b/i,
  // Security, money and data loss: news to hear even when it ends in a success word.
  /\b(?:secrets?|tokens?|credentials?|passwords?|api keys?|private keys?|leak(?:s|ed)?|exposed|breach(?:ed)?|alerts?|login|unknown device|hacked|compromised|phishing|vulnerab\w*)\b/i,
  /\b(?:charge[ds]?|chargebacks?|refund(?:s|ed)?|disputes?|payouts?|payments?|invoices?|revenue|prices?|pricing|bill(?:ed|ing)|bounced|overcharged)\b/i,
  /\b(?:deleted|wiped|erased|dropped|overwr(?:ote|itten)|by mistake|accidentally|mistakenly|twice|duplicated?)\b/i,
  // Nothing worked: "0 of 12 checks passed", "none of the tests passed", "nothing shipped".
  /\b(?:0|zero|none|no|nothing|neither)\s+(?:of\s+)?(?:\w+\s+){0,3}?(?:passed|succeeded|worked|shipped|saved|ran|loaded|synced|deployed|went out|completed|finished|arrived)\b/i,
  /\bwithout (?:a |any )?(?:review|approval|tests?|checks?|backups?|sign-?off)\b/i,
  // HTTP failures: "serving 500s", "5xx", "returns 404".
  /\b[45]\d\ds\b|\b[45]xx\b|\b(?:http|status|code|serving|serves|returns?|returning|got)\s+(?:an? )?[45]\d\d\b/i,
  /\b(?:can't|cannot|can not|couldn't|could not|won't|will not|unable to|don't have|doesn't|isn't|aren't|wasn't|not)\b/i,
  /\b(?:but|however|though|although|except|unless|until|yet|still|only|instead|warning|problem|conflict|retry|retries|again|paused|halted|stopped|idle|waiting|holding|skipped|flaky|unexpected|wrong|unsure|seems|looks like|may have|might)\b/i,
];
// A reply is held only if every clause fits a tight status template. Clauses break at
// punctuation, dashes, brackets and joining words, so "Merged and nobody can log in" is two.
const BULLET = /^\s*(?:[-*\u2022]|\d+[.)])\s+/gm;
const CLAUSE_BREAK =
  /[.!?;,()[\]{}\n]+|\s+[-\u2013\u2014]+\s+|[\u2013\u2014]+|\s+(?:and|but|so|with|while|though|then|yet|because|since|or|when|after|before|until|unless|which|where)\s+/i;
// Up to four words before a colon are a label ("Daily check:"), judged by what follows.
const LABEL_MAX_WORDS = 4;
const ROUTINE_MAX_WORDS = 40;
const ROUTINE_VERB =
  "filed|merged|pushed|synced|updated|saved|started|fixed|verified|finished|completed|deployed|shipped|generated|created|built|added|cleaned up|wrapped up|rebuilt|ran";
const ROUTINE_STATE = `${ROUTINE_VERB}|done|complete|running|processing|in progress|queued|passed|passing|green|healthy|clean|steady|stable|fine|good|ok|okay|normal|live|ready|up to date|looks (?:right|good|fine)|on schedule|on track|on time`;
const VERB_FIRST = new RegExp(`^(?:i |we )?(?:have |'ve )?(?:${ROUTINE_VERB})((?: \\S+){0,8})$`);
const STATE_LAST = new RegExp(
  `^((?:\\S+ ){0,8}?)(?:(?:is|are|was|were|has been|have been|got|went|all|now) )*(?:${ROUTINE_STATE})$`,
);
const STOCK =
  /^(?:thanks|thank you|done|noted|fyi|all good|allclear|tally|got the report|no changes(?: this week)?|nothing (?:else|new)(?: to do)?(?: here)?|(?:it )?(?:takes|will take|should take|took) (?:about |around )?\S+ (?:seconds?|minutes?|hours?)|(?:i )?will (?:ping|report back|check back|keep)(?: \S+){0,8})$/;
// Endings a status may carry: fixed ones as they are, and a place ("to the help page") only
// if its words pass the same check as the subject, so "live to everyone" is news.
const TAIL =
  /\s+(?:now|today|tonight|already|fine|cleanly|ok|okay|normally|successfully|as (?:planned|expected|usual)|on (?:time|schedule|track)|for review|in (?:about |under |around |just )?\S+ (?:seconds?|minutes?|hours?))$/;
const PLACE_TAIL = /\s+(?:on|to|into|for|from|at)\s+((?:\S+ ){0,5}\S+)$/;
// In a subject or object these make a status line news: who it reaches, negation, or a count
// that is not a full pass ("3 of 40", "0 products").
const NOT_ROUTINE_WORD =
  /\d|\b(?:who|which|that|we|they|it|he|she|you|nobody|nothing|never|no|not|none|can|will|would|should|could|must|might|has|have|had|does|did|everyone|anyone|everybody|anybody|everywhere|nowhere|world|strangers|outside|external|guests?|anonymous|public|internet|shoppers?|customers?|users?|production|prod|wrong|empty|blank|only|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|thousand|million|half|few|some|most|partly|partially|mostly|accident|untested|unreviewed|unsigned|unapproved|early|late|test mode|sandbox|staging|maintenance|reverts?|rollbacks?|closed|gone|down|old|stale|over|instead)\b/;

/** The clause in lower case with its endings taken off, or null if an ending is news. */
function normalizeClause(clause: string): string | null {
  let text = clause
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b(\S+) of \1\b/g, "tally")
    .replace(/\ball \d[\d,]*\b/g, "all")
    .replace(
      /\b(worker|step|pr|issue|build|version|order|row|line|page|port|job|run)\s*#?\d+\b/g,
      "$1 id",
    )
    .replace(/#\d+\b/g, "id");
  for (let previous = ""; previous !== text;) {
    previous = text;
    text = text.replace(TAIL, "");
    const place = PLACE_TAIL.exec(text);
    if (place && text === previous) {
      if (NOT_ROUTINE_WORD.test(place[1] ?? "")) return null;
      text = text.slice(0, place.index);
    }
  }
  return text;
}

function isRoutineClause(clause: string | null): boolean {
  if (clause === null) return false;
  if (STOCK.test(clause)) return true;
  const match = VERB_FIRST.exec(clause) ?? STATE_LAST.exec(clause);
  return match !== null && !NOT_ROUTINE_WORD.test(match[1] ?? "");
}

/** Why a reply is for the user: it asks something, or reports trouble. Never silenced. */
function needsUser(prose: string, code: string): "asks_user" | "trouble" | null {
  const clean = prose.replace(NO_TROUBLE, " ");
  if (ASKS_USER.some((pattern) => pattern.test(clean))) return "asks_user";
  const checked = `${clean} ${code.replace(NO_TROUBLE, " ")}`;
  if (TROUBLE.some((pattern) => pattern.test(checked))) return "trouble";
  return null;
}

/** Arrows, pipes, slashes and emoji can stand for words ("Deployed → checkout gone"). */
const SYMBOL = /[^\p{L}\p{N}\s.,;:!?'"()[\]{}#*$%&\u2022\u2013\u2014-]/u;

/** Short, and every clause a plain status: the only kind of unsolicited reply held silent. */
function isPlainRoutine(prose: string): boolean {
  if (SYMBOL.test(prose)) return false;
  if (prose.split(/\s+/).filter(Boolean).length > ROUTINE_MAX_WORDS) return false;
  const clauses: Array<string | null> = [];
  const marked = prose.replace(BULLET, "").replace(NO_TROUBLE, " allclear ");
  for (const piece of marked.split(CLAUSE_BREAK)) {
    const parts = piece.split(":");
    parts.forEach((part, index) => {
      const words = part.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) return;
      if (index < parts.length - 1 && words.length <= LABEL_MAX_WORDS) return;
      clauses.push(normalizeClause(part));
    });
  }
  return clauses.length > 0 && clauses.every(isRoutineClause);
}

const verdict = (decision: ReadoutDecision, reason: string, escalate = false): ReadoutVerdict => ({
  version: READOUT_GATE_VERSION,
  decision,
  tier: "tier0",
  reason,
  escalate,
});

/**
 * Tier 0, local and synchronous. Null only for an unsolicited reply still streaming with nothing
 * yet that needs the user: it is held until it ends, so a question in its last line still speaks.
 */
export function readoutTier0(candidate: ReadoutCandidate): ReadoutVerdict | null {
  switch (candidate.kind) {
    case "pending_request":
      // The call helper relays questions and approvals on threads it works with.
      return candidate.helperOwnsThread
        ? verdict("hold_silent", "helper_relays_request")
        : verdict("speak", "pending_request");
    case "helper_done":
      if (candidate.failed) return verdict("speak", "helper_failed");
      return candidate.helperOnCall
        ? verdict("hold_silent", "helper_tells_news")
        : verdict("speak", "helper_done");
    case "thinking":
      return candidate.origin === "user_solicited" || candidate.origin === "thread_followup"
        ? verdict("speak", candidate.origin)
        : verdict("hold_silent", `unsolicited_thinking:${candidate.origin}`);
    case "reply": {
      if (candidate.origin === "user_solicited" || candidate.origin === "thread_followup") {
        return verdict("speak", candidate.origin);
      }
      if (candidate.origin === "second_look") return verdict("hold_silent", "second_look");
      const text = candidate.text
        .replace(CURLY_SINGLE, "'")
        .replace(CURLY_DOUBLE, '"')
        .replace(FENCED, " ");
      const code = (text.match(INLINE_CODE) ?? []).join(" ");
      const prose = text.replace(INLINE_CODE, " ").replace(URL, " ");
      const need = needsUser(prose, code);
      if (need) return verdict("speak", `${need}:${candidate.origin}`);
      if (!candidate.final) return null;
      return isPlainRoutine(prose)
        ? verdict("hold_silent", `routine:${candidate.origin}`, true)
        : verdict("speak", `unsure:${candidate.origin}`, true);
    }
  }
}

/**
 * Decides once and hands the verdict to `apply`: at once from Tier 0, or from `judge` when Tier 0
 * escalates (only replies with no ask and no trouble). Returns false while the reply should be
 * held for more text, and then decides nothing.
 */
export function decideReadout(
  candidate: ReadoutCandidate,
  apply: (verdict: ReadoutVerdict) => void,
  judge?: ReadoutJudge,
  timeoutMs = READOUT_JUDGE_TIMEOUT_MS,
): boolean {
  const tier0 = readoutTier0(candidate);
  if (!tier0) return false;
  if (!tier0.escalate || !judge || candidate.kind !== "reply") {
    apply(tier0);
    return true;
  }
  const controller = new AbortController();
  let done = false;
  const settle = (next: ReadoutVerdict) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    controller.abort();
    apply(next);
  };
  const timer = setTimeout(() => settle(tier0), timeoutMs);
  judge(candidate, controller.signal).then(
    (decision) => settle({ ...tier0, tier: "tier1", escalate: false, decision }),
    () => settle(tier0),
  );
  return true;
}
