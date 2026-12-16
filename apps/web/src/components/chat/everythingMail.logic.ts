import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type MessageSource = Pick<
  OrchestrationV2ConversationMessage,
  | "role"
  | "createdBy"
  | "creationSource"
  | "notification"
  | "delegatedCompletion"
  | "senderThreadId"
  | "linkedSender"
>;

/**
 * A message another thread's agent sent to this thread: a send over T3's tools or from a linked
 * machine. T3's own wake-ups (a finished helper, a helper's question) are signals, not messages.
 */
export function fromOtherThread(message: MessageSource | undefined): boolean {
  return (
    message !== undefined &&
    message.role === "user" &&
    message.createdBy === "agent" &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    (message.creationSource === "mcp" || message.linkedSender !== undefined)
  );
}

/**
 * The user's own queued messages, and in Everything only, the ones other threads sent, which
 * fold away below them. Each part keeps its queue order.
 */
export function splitQueue<T extends { readonly message?: MessageSource | undefined }>(
  queued: ReadonlyArray<T>,
  everything: boolean,
): { readonly own: ReadonlyArray<T>; readonly others: ReadonlyArray<T> } {
  if (!everything) return { own: queued, others: [] };
  return {
    own: queued.filter((entry) => !fromOtherThread(entry.message)),
    others: queued.filter((entry) => fromOtherThread(entry.message)),
  };
}

/**
 * Where a row moved down past the last of its own part lands: just after the row it passed, so
 * the user's message never jumps behind every message another thread sent. When the part is the
 * whole queue, this is the queue's own answer.
 */
export function landBefore<Id>(
  queued: ReadonlyArray<{ readonly run: { readonly id: Id } }>,
  group: ReadonlyArray<{ readonly run: { readonly id: Id } }>,
  index: number,
  beforeRunId: Id | null,
): Id | null {
  if (beforeRunId !== null) return beforeRunId;
  const passed = group[index + 1];
  if (!passed) return null;
  const at = queued.findIndex((entry) => entry.run.id === passed.run.id);
  return queued[at + 1]?.run.id ?? null;
}

const SEND_HEADER = /^\s*FROM .+·\s*agent message\s*$/iu;
const T3_NOTE = /^\s*\[T3 Code: [^\]]*\]\s*$/u;

/** The message's first line of real text, without the sender line agents put on top. */
export function mailLine(text: string, length = 160): string {
  const lines = text.split(/\r?\n/);
  while (lines[0] !== undefined && (SEND_HEADER.test(lines[0]) || T3_NOTE.test(lines[0]))) {
    lines.shift();
  }
  const line = lines
    .map((candidate) =>
      candidate
        .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/, "")
        .replace(/(\*\*|__|~~|`)(.*?)\1/g, "$2")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((candidate) => /[\p{L}\p{N}]/u.test(candidate));
  if (!line) return "";
  return line.length > length ? `${line.slice(0, length - 1).trimEnd()}…` : line;
}

export interface Mail {
  readonly id: MessageId;
  readonly line: string;
  readonly at: number;
  /** Still queued: Everything has not taken it yet. */
  readonly waiting: boolean;
  /** The sending thread's key, or null when the message names no thread. */
  readonly sender: string | null;
  readonly senderTitle: string | null;
}

type MailProjection = {
  readonly messages: ReadonlyArray<
    MessageSource & Pick<OrchestrationV2ConversationMessage, "id" | "runId" | "text" | "createdAt">
  >;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "userMessageId" | "startedAt">
  >;
};

/**
 * Messages from other threads that this window holds for the Everything thread, newest first.
 * One the user removed from the queue before it started is gone; every other one was taken.
 */
export function everythingMail(
  projection: MailProjection,
  everything: ScopedThreadRef,
  titleOf: (key: string) => string | null,
): Mail[] {
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const queued = new Set(
    projection.runs.flatMap((run) => (run.status === "queued" ? [run.userMessageId] : [])),
  );
  return projection.messages
    .flatMap((message): Mail[] => {
      if (!fromOtherThread(message)) return [];
      const run = message.runId === null ? undefined : runs.get(message.runId);
      const removed =
        run?.status === "cancelled" && run.userMessageId === message.id && run.startedAt === null;
      if (removed) return [];
      const linked = message.linkedSender;
      const sender = linked
        ? scopedThreadKey(scopeThreadRef(linked.environmentId, linked.threadId))
        : message.senderThreadId
          ? scopedThreadKey(scopeThreadRef(everything.environmentId, message.senderThreadId))
          : null;
      return [
        {
          id: message.id,
          line: mailLine(message.text),
          at: DateTime.toEpochMillis(message.createdAt),
          waiting: queued.has(message.id),
          sender,
          senderTitle: (sender && titleOf(sender)) ?? linked?.title ?? null,
        },
      ];
    })
    .toSorted((left, right) => right.at - left.at);
}

/** Taken messages kept per row; waiting ones are all kept. */
export const TAKEN_PER_ROW = 5;

/**
 * Each message goes in exactly one place: the Working row of its sender's job, or, for anything
 * else, the From other threads row. `toRead` counts exactly the waiting messages placed.
 */
export function placeMail(
  mail: ReadonlyArray<Mail>,
  jobOf: ReadonlyMap<string, string>,
  rows: ReadonlySet<string>,
) {
  const byJob = new Map<string, Mail[]>();
  const others: Mail[] = [];
  const taken = new Map<string, number>();
  const other = "\u0000other";
  let toRead = 0;
  for (const item of mail) {
    const job = item.sender === null ? null : (jobOf.get(item.sender) ?? item.sender);
    const row = job !== null && rows.has(job) ? job : null;
    const place = row ?? other;
    if (!item.waiting) {
      const count = taken.get(place) ?? 0;
      if (count >= TAKEN_PER_ROW) continue;
      taken.set(place, count + 1);
    } else {
      toRead += 1;
    }
    if (row === null) others.push(item);
    else byJob.set(row, [...(byJob.get(row) ?? []), item]);
  }
  return { byJob, others, toRead };
}
