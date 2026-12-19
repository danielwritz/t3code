// Fork-only (#47): one plain report per recorded call, made from the saved parts. Runs in Node
// too (callReportCommand.ts), so it imports with file extensions and nothing else.
import { narrationStage } from "./journal.ts";
import { MAX_DURATION_MS } from "./types.ts";
import type { RecordingHeader, RecordingRow } from "./types.ts";

export interface RecordingPart {
  readonly header: RecordingHeader;
  readonly rows: readonly RecordingRow[];
}

type Row = Extract<RecordingRow, { readonly kind: "event" }>;
interface Mark extends Row {
  /** Milliseconds from the start of the recording. */
  readonly t: number;
}

interface Step {
  readonly t: number;
  readonly label: string;
}

interface Turn {
  readonly id: number;
  readonly marks: Mark[];
}

export interface CallReport {
  readonly id: string;
  readonly startedAt: number;
  readonly turns: number;
  readonly problems: number;
  readonly gaps: number;
  readonly markdown: string;
}

const STOP_REASONS: Readonly<Record<string, string>> = {
  "low-space": "the PC was low on space",
  "size-limit": "the recordings reached their size limit",
  "write-error": "saving failed",
};

/** Why a spoken line has no recorded sound: a short form for the table, a long one for details. */
const SOUND_GAPS: Readonly<Record<string, readonly [string, string]>> = {
  "gap-system": ["system voice", "spoken by the system voice, which cannot be recorded"],
  "gap-excluded": ["source not recorded", "played from a source that is not recorded"],
  "gap-unavailable": ["capture failed", "its sound could not be captured"],
};

function parse(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const cell = (text: string, max = 80) => {
  const flat = text.replace(/\s+/g, " ").trim().replaceAll("|", "\\|");
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
};
const fence = (text: string) => "~~~~~text\n" + text.replaceAll("~~~~~", "~ ~ ~") + "\n~~~~~";
const ms = (value: number) => `${Math.round(value)} ms`;
const seconds = (value: number) => `${(value / 1000).toFixed(1)} s`;
const quote = (text: string) => `"${cell(text, 200)}"`;
/** A wait longer than this is dead air the user sat through. */
const SILENCE_MS = 5_000;

function clock(t: number) {
  const seconds = Math.max(0, t) / 1000;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, "0")}`;
}

/** One Call Helper tag in plain words. The window reads the tags; the server only says `none`. */
function tagLabel(tag: unknown): string {
  const data = (typeof tag === "object" && tag !== null ? tag : {}) as Record<string, unknown>;
  const ref = str(data.ref);
  switch (data.kind) {
    case "work-new":
      return `started work "${ref}"${str(data.under) ? ` under ${str(data.under)}` : ""}`;
    case "work-in":
      return `sent work "${ref}" to ${str(data.thread)}`;
    case "work-same":
      return `added to ${ref}`;
    case "stop":
      return `stopped ${ref}`;
    case "resume":
      return `resumed ${ref}`;
    case "open":
      return `opened ${ref}`;
    case "back":
      return "went back to previous screen";
    case "later":
      return `put ${ref} aside`;
    case "ask":
      return "asked which one";
    case "hold":
      return "held the reply";
    case "silent":
    case "quiet":
      return "stayed quiet";
    default:
      return str(data.kind) || "?";
  }
}
const ACTING = new Set([
  "work-new",
  "work-in",
  "work-same",
  "stop",
  "resume",
  "open",
  "back",
  "later",
]);

/** The Call Helper's tags on a reply, or null for a reply recorded without them. */
function helperTags(reply: Record<string, unknown>) {
  return Array.isArray(reply.tags) ? (reply.tags as unknown[]) : null;
}

/** Plain step names, in the words the report uses everywhere. */
function stepLabel(mark: Mark): string | null {
  const data = parse(mark.text);
  switch (mark.event) {
    case "speech":
      return mark.text === "barge-in" ? "started speaking over the assistant" : "started speaking";
    case "speech-end":
      return "quiet gap ended, turn closed";
    case "speech-cancel":
      return "speech dropped as a blip";
    case "turn":
      return "live words started";
    case "final":
      return "final words";
    case "held":
      return "held for a mid-thought pause";
    case "queued":
      return "queued to send";
    case "joined":
      return "joined to the clip before it";
    case "dispatch":
      return "sending";
    case "helper-input":
      return "helper got the words";
    case "helper-reply": {
      const tags = helperTags(data);
      const decided = tags ? tags.map(tagLabel).join(", ") || "no tags" : str(data.action) || "?";
      return `helper decided: ${decided}${data.hold === true ? " (hold)" : ""}`;
    }
    case "helper-action": {
      const tags = helperTags(data);
      return `app acted: ${tags?.map(tagLabel).join(", ") || "no tags ran"}`;
    }
    case "typed": {
      const length = num(data.length);
      return length !== null ? `user typed (${length} chars)` : "user typed";
    }
    case "helper-error":
      return "helper failed";
    case "rt-first-phrase":
      return "helper's first phrase ready";
    case "rt-call-free":
      return "helper free again";
    case "rt-action-submitted":
      return "status check sent";
    case "rt-receipt":
      return "status check answered";
    case "handoff":
      return "handed to the thread";
    case "window-action":
      return `window acted itself: ${mark.text ?? "?"}`;
    case "sent":
      return "send finished";
    case "cancel":
      return "send dropped";
    case "failed":
      return "send failed";
    case "slow-start":
      return "thread started";
    case "slow-words":
      return "thread's words";
    case "slow-tool":
      return `thread tool: ${mark.text ?? "?"}`;
    case "slow-error":
      return "thread error";
    case "slow-finish":
      return "thread finished";
    case "voice-queued":
      return `line queued (${str(data.speaker) || "?"})`;
    case "synthesis":
      return "voice being made";
    case "voice-play":
      return "line starts playing";
    case "digital-output":
      return "sound starts";
    case "ended":
      return "sound ends";
    case "cutoff":
      return "sound cut off";
    case "voice-done":
      return "line done";
    case "voice-stopped":
      return "line stopped (interrupted)";
    case "voice-failed":
      return "line failed";
    case "turn-joined":
      return `turn ${mark.text ?? "?"} joined into this one`;
    default:
      if (mark.event === "gap-starting") return "sound capture starting";
      return SOUND_GAPS[mark.event] ? `no sound recorded: ${SOUND_GAPS[mark.event]![1]}` : null;
  }
}

/** A line's own playing time is its length, not a wait. */
const PLAYED = new Set(["sound ends", "sound cut off", "line done", "line stopped (interrupted)"]);
const LINE_ENDS = ["voice-done", "voice-stopped", "voice-failed"];
const SOUND = /^(digital-output|gap-(system|excluded|unavailable))$/;

const has = (marks: readonly Mark[], ...events: string[]) =>
  marks.some((mark) => events.includes(mark.event));
const first = (marks: readonly Mark[], event: string) => marks.find((m) => m.event === event);

/**
 * Where the user's words ended up, only from what was recorded: "lost" when the send failed and
 * neither the helper answered nor the thread got them, "unsent" when they were never sent.
 */
function wordsFate(marks: readonly Mark[]): "lost" | "unsent" | null {
  const answered = marks.some(
    (m) => m.event === "helper-reply" && str(parse(m.text).action) !== "handoff",
  );
  const acted = has(marks, "window-action");
  if (answered || acted || (has(marks, "handoff") && has(marks, "sent"))) return null;
  if (has(marks, "failed")) return "lost";
  if (has(marks, "speech-end") && !has(marks, "dispatch", "speech-cancel", "turn-joined"))
    return "unsent";
  return null;
}

/** Missing steps, written as gaps. Nothing is filled in. */
function turnGaps(marks: readonly Mark[]): string[] {
  const gaps: string[] = [];
  if (has(marks, "speech") && !has(marks, "speech-end", "speech-cancel"))
    gaps.push("no end of speech");
  if (has(marks, "speech-end") && !has(marks, "final", "helper-input", "handoff", "speech-cancel"))
    gaps.push("no final words");
  if (has(marks, "dispatch") && !has(marks, "sent", "cancel", "failed"))
    gaps.push("send never finished");
  if (has(marks, "helper-input") && !has(marks, "helper-reply", "helper-error"))
    gaps.push("helper never answered");
  const handoffs = marks.filter((m) => m.event === "handoff").length;
  if (handoffs && !has(marks, "slow-start")) gaps.push("thread start not seen");
  if (has(marks, "slow-start") && !has(marks, "slow-finish")) gaps.push("thread finish not seen");
  const lines = new Map<number, Set<string>>();
  for (const mark of marks) {
    if (!mark.work || !mark.event.startsWith("voice-")) continue;
    const seen = lines.get(mark.work) ?? new Set<string>();
    seen.add(mark.event);
    lines.set(mark.work, seen);
  }
  for (const [work, seen] of lines) {
    if (!seen.has("voice-queued")) continue;
    if (!seen.has("voice-play") && !seen.has("voice-stopped") && !seen.has("voice-failed"))
      gaps.push(`line ${work} never played`);
    else if (seen.has("voice-play") && !LINE_ENDS.some((event) => seen.has(event)))
      gaps.push(`line ${work} end not seen`);
    else if (seen.has("voice-play") && !marks.some((m) => m.work === work && SOUND.test(m.event)))
      gaps.push(`line ${work} sound start not seen`);
  }
  return gaps;
}

function turnSteps(marks: readonly Mark[]) {
  const steps: Step[] = [];
  const end = first(marks, "speech-end");
  const quietMs = num(parse(end?.text).quietMs);
  let lastVoiced: number | null = null;
  if (end && quietMs !== null) {
    lastVoiced = end.t - quietMs;
    // oxlint-disable-next-line t3code/no-untranslated-copy -- the report is a file for agents, like log output
    steps.push({ t: lastVoiced, label: "last voiced sound" });
  }
  let partials = 0;
  for (const mark of marks) {
    if (mark.event === "partial") {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- the report is a file for agents, like log output
      if (++partials === 1) steps.push({ t: mark.t, label: "first live words" });
      continue;
    }
    if (mark.event === "slow-words" && steps.some((s) => s.label === "thread's words")) continue;
    const tools = steps.filter((s) => s.label.startsWith("thread tool")).length;
    if (mark.event === "slow-tool" && tools > 5) continue;
    const label = stepLabel(mark);
    if (label) steps.push({ t: mark.t, label });
  }
  steps.sort((a, b) => a.t - b.t);
  const anchor = lastVoiced ?? end?.t ?? steps[0]?.t ?? 0;
  // Speaking and the set pause are the user's; the slowest step is the app's, after the turn ends.
  const from = end?.t ?? Number.NEGATIVE_INFINITY;
  let slowest = -1;
  let slowestMs = -1;
  for (let i = 1; i < steps.length; i++) {
    if (steps[i - 1]!.t < from || PLAYED.has(steps[i]!.label)) continue;
    const took = steps[i]!.t - steps[i - 1]!.t;
    if (took > slowestMs) {
      slowestMs = took;
      slowest = i;
    }
  }
  const sound = marks.find((m) => m.event === "digital-output");
  const play = marks.find((m) => m.event === "voice-play");
  return { steps, anchor, lastVoiced, quietMs, slowest, slowestMs, partials, sound, play };
}

/** What the user said in a turn, from the live words, the helper's input or the hand-off. */
function saidIn(marks: readonly Mark[]) {
  const final = first(marks, "final")?.text;
  return (
    final ??
    (str(parse(first(marks, "helper-input")?.text).utterance) ||
      str(parse(first(marks, "handoff")?.text).request))
  );
}

interface Line {
  estimated?: boolean;
  readonly work: number;
  readonly turn: number | undefined;
  readonly speaker: string;
  readonly text: string;
  readonly queued: number;
  play?: number;
  end?: {
    readonly t: number;
    readonly how: "done" | "stopped" | "failed";
    readonly playedChars?: number;
  };
}

function spokenLines(marks: readonly Mark[]) {
  const lines = new Map<number, Line>();
  for (const mark of marks) {
    if (!mark.work) continue;
    if (mark.event === "voice-queued") {
      const data = parse(mark.text);
      lines.set(mark.work, {
        work: mark.work,
        turn: mark.turn,
        speaker: str(data.speaker) || "?",
        text: str(data.text),
        queued: mark.t,
      });
      continue;
    }
    const line = lines.get(mark.work);
    if (!line) continue;
    const stage = narrationStage(mark);
    if (stage?.stage === "player_started") line.estimated = stage.backend !== "system";
    if (mark.event === "voice-play") line.play ??= mark.t;
    else if (!line.end && mark.event === "voice-done") line.end = { t: mark.t, how: "done" };
    else if (mark.event === "voice-stopped" || mark.event === "cutoff") {
      const raw = num(parse(mark.text).playedChars);
      const playedChars = raw !== null && raw > 0 ? Math.floor(raw) : undefined;
      if (!line.end) {
        line.end = {
          t: mark.t,
          how: "stopped",
          ...(playedChars !== undefined ? { playedChars } : {}),
        };
      } else if (
        line.end.how === "stopped" &&
        line.end.playedChars === undefined &&
        playedChars !== undefined
      ) {
        line.end = { ...line.end, playedChars };
      }
    } else if (!line.end && mark.event === "voice-failed") line.end = { t: mark.t, how: "failed" };
  }
  return [...lines.values()];
}

/** Exact split from a real played-character count (> 0). */
function splitExact(text: string, playedChars: number) {
  if (playedChars >= text.length) return { heard: text, unheard: "" };
  const heard = text.slice(0, playedChars).trim();
  if (!heard) return null;
  return { heard, unheard: text.slice(playedChars).trim() };
}

/**
 * Fallback when no real played-character count was recorded: estimates the heard part from
 * playing time at the pace of the lines that played in full on this call.
 */
function splitHeard(line: Line, charsPerMs: number | null) {
  if (charsPerMs === null || line.play === undefined || !line.end) return null;
  const reach = Math.max(0, Math.round((line.end.t - line.play) * charsPerMs));
  if (reach >= line.text.length) return { heard: line.text, unheard: "" };
  const space = line.text.lastIndexOf(" ", reach);
  const cut = space > 0 ? space : 0;
  return { heard: line.text.slice(0, cut).trim(), unheard: line.text.slice(cut).trim() };
}

/* oxlint-disable t3code/no-untranslated-copy -- the report is a file for agents, like log output */
/** A time-ordered replay in the user's terms: spoke, typed, heard, cut off, silence, what the app did. */
function experienced(marks: readonly Mark[], turns: readonly Turn[], joined: ReadonlySet<number>) {
  const events: Step[] = [];
  let blips = 0;
  for (const mark of marks) {
    if (mark.event === "typed") {
      const length = num(parse(mark.text).length);
      events.push({
        t: mark.t,
        label:
          length !== null
            ? `**typed** (${length} chars, text in thread)`
            : "**typed** (text in thread)",
      });
    } else if (mark.event === "helper-action" && !mark.turn) {
      const acts = (helperTags(parse(mark.text)) ?? []).filter((tag) =>
        ACTING.has(str((tag as Record<string, unknown> | null)?.kind)),
      );
      if (acts.length)
        events.push({ t: mark.t, label: `**app acted:** ${acts.map(tagLabel).join(", ")}` });
    }
  }
  for (const turn of turns) {
    if (joined.has(turn.id)) continue;
    const said = saidIn(turn.marks);
    if (!said) {
      blips++;
      continue;
    }
    const speech = first(turn.marks, "speech");
    const over = speech?.text === "barge-in" ? " over the assistant" : "";
    events.push({
      t: (speech ?? turn.marks[0]!).t,
      label: `**spoke**${over} (turn ${turn.id}): ${quote(said)}`,
    });
    const { anchor, sound, play } = turnSteps(turn.marks);
    const reply = [sound, play].filter((m) => m !== undefined).toSorted((a, b) => a.t - b.t)[0];
    if (reply && reply.t - anchor > SILENCE_MS) {
      const what = reply.event === "digital-output" ? "the first sound" : "the first line played";
      events.push({ t: anchor, label: `**silence ${seconds(reply.t - anchor)}** before ${what}` });
    } else if (!reply && has(turn.marks, "speech-end")) {
      events.push({ t: anchor, label: "**no sound came back** for these words" });
    }
    const hasConfirmed = has(turn.marks, "helper-action");
    for (const mark of turn.marks) {
      if (mark.event === "window-action")
        events.push({ t: mark.t, label: `**app acted:** ${mark.text ?? "?"}` });
      else if (mark.event === "handoff")
        events.push({ t: mark.t, label: "**app acted:** sent the words to a thread" });
      else if (mark.event === "helper-action") {
        const acts = (helperTags(parse(mark.text)) ?? []).filter((tag) =>
          ACTING.has(str((tag as Record<string, unknown> | null)?.kind)),
        );
        if (acts.length)
          events.push({ t: mark.t, label: `**app acted:** ${acts.map(tagLabel).join(", ")}` });
      } else if (!hasConfirmed && mark.event === "helper-reply") {
        const acts = (helperTags(parse(mark.text)) ?? []).filter((tag) =>
          ACTING.has(str((tag as Record<string, unknown> | null)?.kind)),
        );
        if (acts.length)
          events.push({ t: mark.t, label: `**helper asked:** ${acts.map(tagLabel).join(", ")}` });
      }
    }
  }
  const lines = spokenLines(marks);
  let chars = 0;
  let playedMs = 0;
  for (const line of lines) {
    if (line.play === undefined || line.end?.how !== "done" || line.end.t <= line.play) continue;
    chars += line.text.length;
    playedMs += line.end.t - line.play;
  }
  const pace = playedMs > 0 ? chars / playedMs : null;
  for (const line of lines) {
    const who = `${line.speaker}${line.turn ? "" : ", unprompted"}`;
    if (
      line.play === undefined ||
      (line.end && line.end.how !== "done" && line.end.t < line.play)
    ) {
      const why =
        line.end?.how === "stopped"
          ? "stopped before it played"
          : line.end?.how === "failed"
            ? "failed before it played"
            : "never played";
      events.push({ t: line.queued, label: `**not heard** (${who}, ${why}): ${quote(line.text)}` });
    } else if (!line.end || line.end.how === "done") {
      const tail = line.end ? "" : ", end not recorded";
      events.push({ t: line.play, label: `**heard** (${who}${tail}): ${quote(line.text)}` });
    } else {
      const after = `after ${seconds(line.end.t - line.play)}`;
      const how = line.end.how === "stopped" ? "cut off" : "failed";
      const exact =
        !line.estimated && line.end.playedChars !== undefined
          ? splitExact(line.text, line.end.playedChars)
          : null;
      if (exact) {
        events.push({
          t: line.play,
          label: exact.unheard
            ? `**${how}** (${who}) ${after}: heard ${quote(exact.heard)} · **unheard:** ${quote(exact.unheard)}`
            : `**${how}** (${who}) ${after}, near its end: ${quote(line.text)}`,
        });
      } else {
        const split =
          line.estimated && line.end.playedChars !== undefined
            ? splitExact(line.text, line.end.playedChars)
            : splitHeard(line, pace);
        events.push({
          t: line.play,
          label: !split
            ? `**${how}** (${who}) ${after}; how much heard is not known: ${quote(line.text)}`
            : split.unheard
              ? `**${how}** (${who}) ${after}: heard about ${quote(split.heard)} · **unheard (estimate):** ${quote(split.unheard)}`
              : `**${how}** (${who}) ${after}, near its end: ${quote(line.text)}`,
        });
      }
    }
  }
  events.sort((a, b) => a.t - b.t);
  const out = events.map((event) => `- ${clock(event.t)} · ${event.label}`);
  if (blips) out.push(`- ${blips} mic start(s) with no words are left out.`);
  return out;
}
/* oxlint-enable t3code/no-untranslated-copy */

/** Builds the report for one recording, from all of its saved parts. */
export function buildCallReport(
  parts: readonly RecordingPart[],
  options: { readonly timeZone?: string; readonly unreadable?: number } = {},
): CallReport {
  const sorted = [...parts].sort((a, b) => (a.header.segment ?? 0) - (b.header.segment ?? 0));
  const header = sorted[0]!.header;
  const marks: Mark[] = [];
  const audio = { mic: 0, assistant: 0 };
  for (const part of sorted) {
    const offset = (part.header.segment ?? 0) * MAX_DURATION_MS;
    for (const row of part.rows) {
      if (row.kind === "event") marks.push({ ...row, t: offset + row.atMs });
      else audio[row.kind] += row.pcm.length / 16_000;
    }
  }
  const problems: string[] = [];
  const segments = sorted.map((part) => part.header.segment ?? 0);
  const lastSegment = Math.max(...segments);
  for (let index = 0; index <= lastSegment; index++) {
    if (!segments.includes(index))
      problems.push(`Part ${index + 1} is missing (locked when read, deleted, or never saved).`);
  }
  if (options.unreadable) {
    problems.push(`${options.unreadable} stored file(s) could not be read; they may hold parts.`);
  }
  const stopped = marks.find((m) => m.event === "recording-stopped");
  if (stopped) {
    problems.push(
      `Recording stopped at ${clock(stopped.t)}: ${STOP_REASONS[stopped.text ?? ""] ?? stopped.text}. Nothing after that was saved.`,
    );
  }
  if (!has(marks, "stop", "recording-stopped")) {
    problems.push(
      "The recording has no normal end: the window reloaded, T3 closed or crashed, saving fell behind, or the last part was still being written when it was read.",
    );
  }
  const counts = (event: string) => marks.filter((m) => m.event === event).length;
  for (const [event, words] of [
    ["frame-gap", "sound frame(s) could not be placed on the timeline"],
    ["text-truncated", "text(s) were too long and were cut"],
    ["transcript-gap", "time(s) the live words could not be recorded"],
    ["utterance-gap", "time(s) speech for another call was left out"],
  ] as const) {
    if (counts(event)) problems.push(`${counts(event)} ${words}.`);
  }
  const unheard = marks.filter((m) => SOUND_GAPS[m.event]);
  for (const reason of new Set(unheard.map((m) => SOUND_GAPS[m.event]![1]))) {
    const count = unheard.filter((m) => SOUND_GAPS[m.event]![1] === reason).length;
    problems.push(`${count} spoken line(s) have no recorded sound: ${reason}.`);
  }
  const errors = marks.filter((m) =>
    ["helper-error", "failed", "slow-error", "voice-failed"].includes(m.event),
  );
  for (const error of errors) {
    problems.push(
      `Error at ${clock(error.t)}${error.turn ? ` in turn ${error.turn}` : ""}: ${stepLabel(error)}${error.text ? ` (${cell(error.text, 160)})` : ""}.`,
    );
  }

  const lost: string[] = [];
  const byTurn = new Map<number, Turn>();
  for (const mark of marks) {
    if (!mark.turn) continue;
    const turn = byTurn.get(mark.turn) ?? { id: mark.turn, marks: [] };
    turn.marks.push(mark);
    byTurn.set(mark.turn, turn);
  }
  const joinedInto = new Map<number, number>();
  for (const mark of marks) {
    if (mark.event === "turn-joined" && mark.turn) joinedInto.set(Number(mark.text), mark.turn);
  }
  const turns = [...byTurn.values()].sort((a, b) => a.id - b.id);

  const start = parse(first(marks, "start")?.text);
  const storage = first(marks, "storage")?.text;
  const calls = new Set(marks.filter((m) => m.event === "join").map((m) => m.call));
  const withheld = marks.filter((m) => m.event === "input-gap" || m.event === "ptt-gap").length;
  const duration = Math.max(0, ...marks.map((m) => m.t));
  const timeZone = options.timeZone;
  const when = new Date(header.startedAt).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    ...(timeZone ? { timeZone } : {}),
  });

  const rows: string[] = [];
  const details: string[] = [];
  let gapCount = 0;
  for (const turn of turns) {
    const into = joinedInto.get(turn.id);
    const input = parse(first(turn.marks, "helper-input")?.text);
    const said = saidIn(turn.marks);
    const replyMarks = turn.marks.filter((m) => m.event === "helper-reply");
    const reply = parse(replyMarks.at(-1)?.text);
    const tags = helperTags(reply);
    const actionMarks = turn.marks.filter((m) => m.event === "helper-action");
    const ranTags = actionMarks.flatMap((m) => helperTags(parse(m.text)) ?? []);
    let helperOutcome = "";
    if (actionMarks.length) {
      if (ranTags.length) {
        helperOutcome = `app acted: ${ranTags.map(tagLabel).join(", ")}`;
      } else if (tags?.length) {
        const nonActing = tags.filter(
          (tag) => !ACTING.has(str((tag as Record<string, unknown> | null)?.kind)),
        );
        if (nonActing.length) helperOutcome = `helper asked: ${nonActing.map(tagLabel).join(", ")}`;
      }
    } else if (tags) {
      if (tags.length) helperOutcome = `helper asked: ${tags.map(tagLabel).join(", ")}`;
    } else if (str(reply.action)) {
      helperOutcome = `helper: ${str(reply.action)}`;
    }
    const cut = turn.marks.find((m) => m.event === "cutoff" || m.event === "voice-stopped");
    const cutBy = cut
      ? turns.find((other) => {
          const speech = first(other.marks, "speech");
          return speech?.text === "barge-in" && speech.t <= cut.t && speech.t >= cut.t - 2_000;
        })
      : undefined;
    const outcome = into
      ? [`joined into turn ${into}`]
      : [
          has(turn.marks, "handoff") ? "handed to thread" : "",
          first(turn.marks, "window-action")
            ? `window ${first(turn.marks, "window-action")!.text}`
            : "",
          helperOutcome,
          has(turn.marks, "helper-error") ? "helper failed" : "",
          has(turn.marks, "failed") ? "send failed" : "",
          has(turn.marks, "cancel") && !has(turn.marks, "window-action") ? "send dropped" : "",
          has(turn.marks, "speech-cancel") ? "dropped as a blip" : "",
          cut ? (cutBy ? `cut off by turn ${cutBy.id}` : "cut off") : "",
        ].filter(Boolean);
    const { steps, anchor, lastVoiced, quietMs, slowest, slowestMs, partials, sound, play } =
      turnSteps(turn.marks);
    const gaps = into ? [] : turnGaps(turn.marks);
    gapCount += gaps.length;
    const fate = into ? null : wordsFate(turn.marks);
    if (fate === "lost") {
      const why = has(turn.marks, "helper-error")
        ? "the helper failed and the send failed"
        : "the send failed";
      lost.push(
        `The user's words never reached anyone in turn ${turn.id}: ${why}, and no later send of them was recorded.`,
      );
    } else if (fate === "unsent") {
      lost.push(
        `The user's words in turn ${turn.id} were never sent; nothing shows they reached anyone.`,
      );
    }
    const unrecorded = turn.marks.find((m) => SOUND_GAPS[m.event]);
    const fromEnd = lastVoiced === null ? " (from turn end)" : "";
    const heard = sound
      ? `${ms(sound.t - anchor)}${fromEnd}`
      : play
        ? `${ms(play.t - anchor)} (play start${lastVoiced === null ? ", from turn end" : ""})`
        : unrecorded
          ? `not recorded: ${SOUND_GAPS[unrecorded.event]![0]}`
          : "-";
    const slow = slowest > 0 ? `${steps[slowest]!.label} (${ms(slowestMs)})` : "-";
    rows.push(
      [
        "",
        String(turn.id),
        String(turn.marks[0]!.call),
        cell(said || "(no words)", 60),
        cell(outcome.join(", ") || "-", 60),
        quietMs === null ? "-" : ms(quietMs),
        heard,
        cell(slow, 50),
        gaps.length ? cell(gaps.join("; "), 80) : "-",
        "",
      ]
        .join(" | ")
        .trim(),
    );

    const lines: string[] = [`### Turn ${turn.id}`, ""];
    lines.push(
      `Call ${turn.marks[0]!.call}, at ${clock(turn.marks[0]!.t)}. Times are from the ${lastVoiced === null ? "end of the turn (no pause measured: push-to-talk, a 90 s cut or a gap)" : "last voiced sound"}.`,
      "",
    );
    if (gaps.length) lines.push(`**Gaps:** ${gaps.join("; ")}.`, "");
    steps.forEach((step, index) => {
      const mark = index === slowest ? " **← slowest step**" : "";
      lines.push(`- ${ms(step.t - anchor).padStart(9)} · ${step.label}${mark}`);
    });
    if (partials > 1) lines.push(`- ${partials} live word updates in all`);
    lines.push("");
    if (said) lines.push("**What was said**", "", fence(said), "");
    const heardByHelper = str(input.utterance);
    if (heardByHelper && heardByHelper !== said) {
      lines.push(
        "**Words the helper got** (differ from the live words)",
        "",
        fence(heardByHelper),
        "",
      );
    }
    const rules = str(input.session);
    if (first(turn.marks, "helper-input")) {
      lines.push(
        `**Helper input** (session ${rules ? rules.slice(0, 8) : "?"}; its rules are under Helper rules)`,
        "",
        fence(str(input.context)),
        "",
      );
    }
    if (first(turn.marks, "helper-reply")) {
      const read = tags
        ? `The window read the tags from the model's text: ${tags.map(tagLabel).join(", ") || "none"}; the server's action does not see them.`
        : "The tag itself is read on the server; the window sees the action.";
      lines.push(
        `**Helper decision:** action \`${str(reply.action)}\`, hold ${reply.hold === true ? "yes" : "no"}, warm ${reply.warm === true ? "yes" : "no"}, model ${str(reply.model) || "not reported (the server names it only with usage figures)"}, model time ${num(reply.modelMs) ?? "unknown"} ms, round trip ${num(reply.roundTripMs) ?? "unknown"} ms. ${read}`,
        "",
      );
      if (str(reply.speech)) lines.push("Spoken by the helper:", "", fence(str(reply.speech)), "");
    }
    for (const mark of turn.marks.filter((m) => m.event === "handoff")) {
      const data = parse(mark.text);
      lines.push(
        `**Hand-off** to thread \`${str(data.threadId)}\` by ${str(data.route)} at ${clock(mark.t)}.`,
        "",
        "History block:",
        "",
        data.history ? fence(str(data.history)) : "(none)",
        "",
        "Exact message:",
        "",
        fence(str(data.content)),
        "",
      );
    }
    const words = turn.marks.filter((m) => m.event === "slow-words");
    if (words.length) {
      lines.push("**Thread's first words**", "");
      for (const mark of words.slice(0, 5)) lines.push(fence(mark.text ?? ""), "");
    }
    const queued = turn.marks.filter((m) => m.event === "voice-queued");
    if (queued.length) {
      lines.push("**Lines queued to speak**", "");
      for (const mark of queued) {
        const data = parse(mark.text);
        lines.push(
          `- line ${mark.work ?? "?"} (${str(data.speaker)}, ${str(data.kind)}): ${cell(str(data.text), 200)}`,
        );
      }
      lines.push("");
    }
    details.push(lines.join("\n"));
  }

  const outside = marks.filter(
    (m) =>
      !m.turn &&
      m.event !== "rt-narration" &&
      (m.event.startsWith("rt-") ||
        m.event.startsWith("slow-") ||
        m.event.startsWith("voice-") ||
        ["cutoff", "helper-action", "helper-error", "failed", "typed"].includes(m.event)),
  );
  const out = [
    `# Voice call report · ${when}`,
    "",
    `Recording \`${header.id}\`. ${turns.length} turn(s), ${clock(duration)} long, ${calls.size} call(s). Mic sound ${audio.mic.toFixed(1)} s, assistant sound ${audio.assistant.toFixed(1)} s. Build ${str(start.build) || "?"}, saved in ${str(start.store) || "?"} storage${storage ? ` (${storage})` : ""}.`,
    "",
    "## What the user experienced",
    "",
    "In time order, as the user lived it. *Spoke* is the mic's words; *typed* is a message typed into the call's thread (its text stays in the thread); *heard* is a line that played. A cut-off line uses its played-character count when recorded, or estimates from playing time otherwise. *App acted* is a confirmed action the window or helper ran. *Helper asked* is a tag in an older recording before confirmed actions were logged.",
    "",
    ...experienced(marks, turns, new Set(joinedInto.keys())),
    "",
    "## Problems",
    "",
    ...(lost.length || problems.length
      ? [...lost, ...problems].map((p) => `- ${p}`)
      : ["- None found."]),
    ...(gapCount ? [`- ${gapCount} missing step(s) in turns; see the Gaps column.`] : []),
    "",
    "## Turns",
    "",
    "Times are from the last voiced sound unless the turn says otherwise. *Quiet gap* is the pause the mic waited for before it closed the turn. *First sound* is the first sound played for that turn; with no sound mark (the system voice) it is when the first line started playing, marked *(play start)*. *Slowest step after the turn* is the longest wait between two steps once the turn closed, named by the step it waited for; a line's own playing time is not counted.",
    "",
    "| Turn | Call | What was said | Outcome | Quiet gap | First sound | Slowest step after the turn | Gaps |",
    "| ---: | ---: | --- | --- | ---: | ---: | --- | --- |",
    ...rows,
    "",
    ...(withheld
      ? [
          `Mic withheld ${withheld} time(s) (muted, push-to-talk released, or no live mic): that sound is not kept.`,
          "",
        ]
      : []),
    "## Turn details",
    "",
    ...details,
  ];
  const stages = marks.flatMap((mark) => {
    const stage = narrationStage(mark);
    if (!stage) return [];
    const { lineId, backend, priorityLane, queueDepth, fallbackReason } = stage;
    return [
      `- ${Math.round(mark.t)} ms · call ${mark.call} · line ${mark.work ?? "?"} (${lineId}) · ${stage.stage} · ${backend} · ${priorityLane} · queue ${queueDepth}${fallbackReason ? ` · ${fallbackReason}` : ""}`,
    ];
  });
  if (stages.length) {
    out.push(
      "## Narration timing",
      "",
      "Times from recording start. Audio observation uses media progress or a speech boundary. Physical sound is unknown.",
      "",
      ...stages,
      "",
    );
  }
  const ruleMarks = marks.filter((m) => m.event === "helper-rules");
  if (ruleMarks.length) {
    out.push("## Helper rules", "");
    for (const mark of ruleMarks) {
      const data = parse(mark.text);
      out.push(
        `Session ${str(data.session).slice(0, 8)}, from ${clock(mark.t)}:`,
        "",
        fence(str(data.rules)),
        "",
      );
    }
  }
  if (outside.length) {
    out.push("## Events outside a turn", "");
    for (const mark of outside) {
      out.push(
        `- ${clock(mark.t)} · call ${mark.call} · ${stepLabel(mark) ?? mark.event}${mark.text ? `: ${cell(mark.text, 120)}` : ""}`,
      );
    }
    out.push("");
  }
  return {
    id: header.id,
    startedAt: header.startedAt,
    turns: turns.length,
    problems: lost.length + problems.length,
    gaps: gapCount,
    markdown: out.join("\n") + "\n",
  };
}
