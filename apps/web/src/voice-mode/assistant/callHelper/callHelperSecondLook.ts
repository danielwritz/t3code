// Fork-only: the second look. After a user turn hands work to other threads, the call's main
// thread gets one note to check the helper's reading. Its reply reaches the call only through the
// helper: the fixed word is dropped, a correction is told once as news.

import {
  resolveT3McpSummaryAction,
  resolveT3McpToolId,
} from "@t3tools/shared/t3McpToolPresentation";

import { saidAloud, screenLine, type ScreenNow } from "./callHelperBoard";
import { oneLine, STT_WORDS_NOTE, type TalkLine } from "./callHelperWords";

/** Starts every note. The voice and the timeline find a second-look turn by it: never change it. */
export const SECOND_LOOK_HEADER =
  "[Second look: a check from T3 Code's call helper on this thread's live voice call]";

/** The call thread the second look runs on: the hub call. */
export const SECOND_LOOK_THREAD = "Everything";

/** A user message that is a second-look note. */
export const isSecondLookNote = (text: string) => text.trimStart().startsWith(SECOND_LOOK_HEADER);

/** T3 tool actions that send, start or stop thread work. Reads, lists and waits change nothing. */
const CHANGES_WORK = new Set([
  "thread-send",
  "thread-create",
  "thread-interrupt",
  "delegate",
  "task-cancel",
  "attachment-send",
]);

/**
 * T3 tools that share the "thread-send" action but never move a thread's work: workflow runs
 * (often only a list or a read) and a task's own result.
 */
const NOT_THREAD_WORK = new Set(["t3_workflow", "t3_submit_output"]);

/** A turn item that sent, started or stopped work: what makes a second look a correction. */
export const changesWork = (
  item:
    | { readonly type: string; readonly toolName?: string | null; readonly input?: unknown }
    | undefined,
) =>
  item?.type === "thread_created" ||
  (item?.type === "dynamic_tool" &&
    !NOT_THREAD_WORK.has(resolveT3McpToolId(item.toolName) ?? "") &&
    CHANGES_WORK.has(resolveT3McpSummaryAction(item.toolName, item.input) ?? ""));

interface ThreadMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly runId?: string | null;
}

/**
 * Words the user sent to a busy thread are steered into its running turn. When that turn is a
 * second look, it is no longer one: its answer is the user's, so it is read and shown as usual.
 */
export const takesOtherWords = (
  messages: ReadonlyArray<ThreadMessage>,
  runId: string,
  noteId: string,
) => messages.some((m) => m.role === "user" && m.runId === runId && m.id !== noteId);

/** The runs a second-look note started and that took no other user message, by run id. */
export function secondLookRuns(thread: {
  readonly runs: ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>;
  readonly messages: ReadonlyArray<ThreadMessage>;
}): ReadonlySet<string> {
  const notes = new Set(thread.messages.filter((m) => isSecondLookNote(m.text)).map((m) => m.id));
  if (!notes.size) return notes;
  return new Set(
    thread.runs
      .filter(
        (run) =>
          notes.has(run.userMessageId) &&
          !takesOtherWords(thread.messages, run.id, run.userMessageId),
      )
      .map((run) => run.id),
  );
}

const sentRuns = new Set<string>();
/** A second-look run this window sent: its finish raises no notification here. */
export function markSecondLookRun(runId: string): void {
  sentRuns.add(runId);
  if (sentRuns.size > 200) sentRuns.delete(sentRuns.values().next().value ?? "");
}
/** A run that turned out to be the user's own turn: its finish notifies as usual again. */
export function forgetSecondLookRun(runId: string): void {
  sentRuns.delete(runId);
}
/** Watches of second looks whose run may not be marked yet: each reads its thread once more. */
const probes = new Set<() => void>();
/** Lets a look's watch mark its run when a notification asks, before its own update arrives. */
export function probeSecondLookRun(probe: () => void): () => void {
  probes.add(probe);
  return () => {
    probes.delete(probe);
  };
}
/**
 * A second-look run this window sent. A look can end before its watch first sees it, so the
 * watches still open look again first: the run is then known by the time a toast would be shown.
 */
export const isSecondLookRun = (runId: string | null | undefined) => {
  if (runId == null) return false;
  if (!sentRuns.has(runId)) for (const probe of probes) probe();
  return sentRuns.has(runId);
};

/** Only the bare word, in quotes or not, means the reading was right: "Fine, but…" corrects. */
export const isFineReply = (text: string) => {
  const word = text.trim().replace(/^["'“‘]+|["'”’.!]+$/g, "");
  return word.toLowerCase() === "fine";
};

/** One thing the helper did in a thread other than the main thread. */
export interface LookJob {
  readonly how: "new" | "existing" | "more" | "resume" | "stop";
  readonly thread: string;
  readonly link: string | null;
  readonly topic: string;
  /** The words the thread got, when they differ from the whole utterance. */
  readonly got: string | null;
  readonly waiting: boolean;
}

const DID: Readonly<Record<LookJob["how"], (thread: string) => string>> = {
  new: (thread) => `Started a new thread "${thread}"`,
  existing: (thread) => `Gave the job to the existing thread "${thread}"`,
  more: (thread) => `Sent more words to its earlier request in "${thread}"`,
  resume: (thread) => `Told "${thread}" to go on with its request`,
  stop: (thread) => `Told "${thread}" to stop its request`,
};

/** Bump on any wording change to `secondLookNote`; `SECOND_LOOK_HEADER` itself never changes. */
export const SECOND_LOOK_VERSION = "second-look@1.0.0";

/**
 * The note for one user turn: the words as heard, every job, and the cheap way to answer. It says
 * plainly where it comes from, so a careful model can check it instead of distrusting it.
 */
export function secondLookNote(input: {
  readonly heard: string;
  readonly at: string;
  readonly jobs: ReadonlyArray<LookJob>;
  /** What the user sees, as on the board. */
  readonly screen: ScreenNow | null;
  /** The call's talk as the user heard it, oldest first; the last 2 lines are shown. */
  readonly talk: ReadonlyArray<TalkLine>;
}): string {
  const first = input.jobs[0]?.topic ?? "";
  const example = first.replace(/^./, (c) => c.toUpperCase());
  const jobs = input.jobs.map((job) => {
    const where = job.link ? ` (${job.link})` : "";
    const wait = job.waiting ? " It waits for a free thread." : "";
    const got = job.got ? `\n  It got: "${job.got}"` : "";
    return `- ${DID[job.how](job.thread)}${where}, topic "${job.topic}".${wait}${got}`;
  });
  return [
    SECOND_LOOK_HEADER,
    "The user is on a voice call in this thread and hears only the call helper, T3 Code's quick voice. The helper heard the words below and handed out the jobs below. You are the call's main thread: check its reading for the user. This is a check, not a new job: do not do the jobs yourself and do not start them again.",
    "Reply in plain text. Your reply is not read aloud; the helper tells the user any change. The voice call is still on.",
    `Heard at ${input.at}, exactly as transcribed: "${input.heard}"`,
    STT_WORDS_NOTE,
    screenLine(input.screen),
    ...(input.talk.length
      ? [
          "Last talk on the call, oldest first:",
          ...input.talk.slice(-2).map((t) => oneLine(saidAloud(t))),
        ]
      : []),
    "What the helper did:",
    ...jobs,
    "",
    "If the helper read the words right (right thread, right names, nothing left out), reply with exactly: Fine.",
    "Use no tools for that. Most notes are fine.",
    `If it read them wrong and the words show what was meant, fix it yourself with your thread tools: send the owning thread the right words, or tell the wrong thread to stop and give the job to the right one. Then reply with one short sentence for the user, under 20 words, that starts with the job's topic, never a thread's name, like: "${example}: I moved it to the right thread."`,
    `If the words do not show what was meant, change nothing and reply with one short question for the user that starts with the job's topic, like: "${example}: which thread should do it?" The helper asks it.`,
  ].join("\n");
}
