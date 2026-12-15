// Fork-only: builds what the voice-call model sees on each turn from typed call state.
// Pure: no stores, clocks or I/O, so the runtime (#43) and replay tests (#46) feed it snapshots.
import {
  spokenLabel,
  VOICE_INSTRUCTIONS_VERSION,
  VOICE_TOOL_DESCRIPTIONS,
  voiceInstructionText,
  type VoiceCallScope,
} from "./voiceInstructions";

export type VoiceJobState =
  | "accepted"
  | "running"
  | "waiting"
  | "failed"
  | "cancelled"
  | "complete";

/** What the trusted action layer (#42) confirmed. Absent means nothing is confirmed yet. */
export type VoiceJobReceipt =
  | { readonly kind: "task"; readonly runId: string }
  | {
      readonly kind: "goal";
      readonly runId: string;
      /** The stored native objective equals the user's objective. */
      readonly objectiveVerified: boolean;
      /** The stored goal status was read back after launch. */
      readonly statusVerified: boolean;
    }
  /** A durable subscription to the job's changes. */
  | { readonly kind: "watch"; readonly subscriptionId: string };

export interface VoiceJobView {
  readonly requestId: string;
  readonly label: string;
  /** Title of the thread the work runs in, spoken as the result's source. */
  readonly sourceTitle: string;
  readonly ownerCallId: string;
  readonly state: VoiceJobState;
  readonly receipt: VoiceJobReceipt | null;
  readonly updatedAt: string;
  /** Short result, question or failure text from the worker. Untrusted. */
  readonly resultText?: string;
}

export interface VoiceExchange {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly at: string;
  /** Assistant only: how many characters were actually played before an interruption. */
  readonly spokenChars?: number;
}

export interface VoiceIncomingEvent {
  readonly id: string;
  readonly kind: "tool-result" | "agent-message" | "progress" | "compaction";
  readonly ownerCallId: string;
  readonly sourceLabel: string;
  readonly text: string;
  readonly at: string;
}

export interface VoicePendingConfirmation {
  readonly confirmationId: string;
  readonly summary: string;
}

export interface VoiceOtherCall {
  readonly callId: string;
  readonly label: string;
  readonly unreadCount: number;
}

export type VoiceSubject =
  | { readonly kind: "job"; readonly requestId: string }
  | { readonly kind: "thread"; readonly threadId: string; readonly title: string };

export interface VoiceCallSnapshot {
  readonly sessionKind: "voice-call";
  readonly callId: string;
  readonly scope: VoiceCallScope;
  readonly now: string;
  readonly timeZone: string;
  readonly screen: { readonly threadId: string | null; readonly title: string | null };
  /** What the user last named. Keep it with `nextVoiceSubject`: events never move it. */
  readonly subject: VoiceSubject | null;
  /** Rolling recap from history compression. Never replaces jobs or confirmations below. */
  readonly recap: string;
  readonly exchanges: ReadonlyArray<VoiceExchange>;
  readonly unresolvedReferences?: ReadonlyArray<{
    readonly phrase: string;
    readonly candidates: ReadonlyArray<string>;
  }>;
  readonly jobs: ReadonlyArray<VoiceJobView>;
  readonly events: ReadonlyArray<VoiceIncomingEvent>;
  /** `resultDeliveryKey` values already spoken to this call. A badge is not a delivery. */
  readonly spokenResultKeys: ReadonlyArray<string>;
  readonly pendingConfirmations: ReadonlyArray<VoicePendingConfirmation>;
  readonly otherCalls: ReadonlyArray<VoiceOtherCall>;
  /** The local clip (#16) already acknowledged this turn, so the model must not repeat it. */
  readonly acknowledgementPlayed: boolean;
}

export interface VoiceContextBudget {
  readonly maxContextChars: number;
  readonly maxDataChars: number;
  readonly maxRecapChars: number;
  readonly staleAfterMs: number;
}

export const DEFAULT_VOICE_CONTEXT_BUDGET: VoiceContextBudget = {
  maxContextChars: 6_000,
  maxDataChars: 400,
  maxRecapChars: 800,
  staleAfterMs: 5 * 60_000,
};

export interface VoiceTurnContext {
  readonly version: string;
  readonly system: string;
  readonly context: string;
  readonly tools: typeof VOICE_TOOL_DESCRIPTIONS;
  /** Results this context lists as ready; add them to `spokenResultKeys` once the reply plays. */
  readonly announceKeys: ReadonlyArray<string>;
  readonly metrics: {
    readonly systemChars: number;
    readonly contextChars: number;
    readonly approxTokens: number;
    readonly droppedExchanges: number;
    readonly droppedEvents: number;
    readonly truncatedData: number;
    readonly excludedForeignItems: number;
  };
}

const DELIVERABLE_STATES: ReadonlySet<VoiceJobState> = new Set(["waiting", "failed", "complete"]);

export function resultDeliveryKey(job: Pick<VoiceJobView, "requestId" | "state">): string {
  return `${job.requestId}:${job.state}`;
}

function hasVerifiedGoalReceipt(job: Pick<VoiceJobView, "receipt">): boolean {
  return (
    job.receipt?.kind === "goal" && job.receipt.objectiveVerified && job.receipt.statusVerified
  );
}

/**
 * Decides which finished results reach this call. Each result is spoken once by key; only this
 * call's own jobs count. A muted or inactive call, or one mid-speech, gets badges until it can
 * hear them; badges are recomputed each time, so a badged result is still spoken on return.
 */
export function selectResultDeliveries(input: {
  readonly callId: string;
  readonly jobs: ReadonlyArray<VoiceJobView>;
  readonly spokenResultKeys: ReadonlyArray<string>;
  readonly callAudible: boolean;
  readonly atPause: boolean;
}): { readonly speak: ReadonlyArray<VoiceJobView>; readonly badge: ReadonlyArray<VoiceJobView> } {
  const delivered = new Set(input.spokenResultKeys);
  const seen = new Set<string>();
  const ready: VoiceJobView[] = [];
  for (const job of input.jobs) {
    const key = resultDeliveryKey(job);
    if (job.ownerCallId !== input.callId || !DELIVERABLE_STATES.has(job.state)) continue;
    if (delivered.has(key) || seen.has(key)) continue;
    seen.add(key);
    ready.push(job);
  }
  if (input.callAudible && input.atPause) return { speak: ready, badge: [] };
  return { speak: [], badge: ready };
}

function spokenTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone })
    .format(new Date(iso))
    .replace(/[\u202f\u00a0]/g, " ");
}

/** Keeps outside text from closing or opening the blocks the model reads as structure. */
function neutralizeTags(text: string): string {
  return text.replace(/<\/?\s*(?:data|call-state)\b[^>]*>/gi, "[tag removed]");
}

/** The newest lines that fit in `room` characters, under their header, oldest dropped first. */
function keepNewest(
  lines: ReadonlyArray<string>,
  header: string,
  room: number,
): ReadonlyArray<string> {
  const kept: string[] = [];
  let used = header.length + 1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? "";
    if (used + line.length + 1 > room) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  return kept.length > 0 ? [header, ...kept] : [];
}

function dataBlock(source: string, text: string, maxChars: number, onTruncate: () => void): string {
  let body = neutralizeTags(text).trim();
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars).trimEnd()}… (more on screen)`;
    onTruncate();
  }
  return `<data source="${spokenLabel(source)}">${body}</data>`;
}

function receiptLine(job: VoiceJobView): string {
  if (job.receipt === null) return "no receipt yet: do not say it started";
  if (job.receipt.kind === "task") return "task receipt";
  if (job.receipt.kind === "watch") return "watch receipt";
  if (hasVerifiedGoalReceipt(job)) return "verified goal receipt";
  return "goal not verified: do not say the goal is set";
}

function exchangeLine(exchange: VoiceExchange, timeZone: string): string {
  const time = spokenTime(exchange.at, timeZone);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- transcript line for the voice model, never shown in the UI
  if (exchange.role === "user") return `User (${time}): ${neutralizeTags(exchange.text)}`;
  const spoken =
    exchange.spokenChars === undefined
      ? exchange.text
      : exchange.text.slice(0, Math.max(0, exchange.spokenChars));
  // oxlint-disable-next-line t3code/no-untranslated-copy -- transcript line for the voice model, never shown in the UI
  if (spoken.length === exchange.text.length) return `You (${time}): ${neutralizeTags(spoken)}`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- transcript line for the voice model, never shown in the UI
  return `You (${time}, cut off; the rest was not heard): ${neutralizeTags(spoken.trimEnd())}`;
}

/**
 * Composes the voice-call model's input for one turn. Throws for anything but a voice-call
 * session so worker and typed threads can never pick up voice instructions.
 */
export function composeVoiceTurnContext(
  snapshot: VoiceCallSnapshot,
  budget: VoiceContextBudget = DEFAULT_VOICE_CONTEXT_BUDGET,
): VoiceTurnContext {
  if (snapshot.sessionKind !== "voice-call") {
    throw new Error("Voice instructions apply to voice-call sessions only.");
  }
  const tz = snapshot.timeZone;
  const nowMs = Date.parse(snapshot.now);
  let truncatedData = 0;
  const onTruncate = () => {
    truncatedData += 1;
  };

  const ownJobs = snapshot.jobs.filter((job) => job.ownerCallId === snapshot.callId);
  const ownEvents = snapshot.events.filter(
    (event) => event.ownerCallId === snapshot.callId && event.kind !== "compaction",
  );
  const excludedForeignItems =
    snapshot.jobs.length -
    ownJobs.length +
    snapshot.events.filter((event) => event.ownerCallId !== snapshot.callId).length;

  const head: string[] = [`<call-state version="${VOICE_INSTRUCTIONS_VERSION}">`];
  head.push(`Now: ${spokenTime(snapshot.now, tz)}`);
  head.push(
    snapshot.scope.kind === "everything"
      ? "Call: Everything"
      : `Call: thread "${spokenLabel(snapshot.scope.threadTitle)}"`,
  );
  head.push(
    snapshot.screen.threadId === null
      ? "Screen: no thread open"
      : `Screen: thread "${spokenLabel(snapshot.screen.title ?? "Untitled")}"`,
  );
  if (snapshot.subject?.kind === "job") {
    const subjectId = snapshot.subject.requestId;
    const job = ownJobs.find((candidate) => candidate.requestId === subjectId);
    head.push(
      job ? `Subject: job "${spokenLabel(job.label)}" (${job.requestId})` : "Subject: none",
    );
  } else if (snapshot.subject?.kind === "thread") {
    head.push(`Subject: thread "${spokenLabel(snapshot.subject.title)}"`);
  } else {
    head.push("Subject: none");
  }
  if (snapshot.acknowledgementPlayed) {
    head.push("Acknowledgement already played: do not add another.");
  }
  for (const call of snapshot.otherCalls) {
    if (call.unreadCount > 0) {
      head.push(
        `Other call "${spokenLabel(call.label)}" has ${call.unreadCount} update(s); contents private.`,
      );
    }
  }
  for (const confirmation of snapshot.pendingConfirmations) {
    head.push(
      `Waiting on the user to approve (${confirmation.confirmationId}): ${spokenLabel(confirmation.summary, 160)}. Only the user can approve.`,
    );
  }
  for (const reference of snapshot.unresolvedReferences ?? []) {
    head.push(
      `Unclear "${spokenLabel(reference.phrase, 40)}": could be ${reference.candidates.map((c) => `"${spokenLabel(c)}"`).join(" or ")}. Ask one brief question.`,
    );
  }
  const recap = neutralizeTags(snapshot.recap).trim();
  if (recap.length > 0) {
    head.push(
      `Recap: ${recap.length > budget.maxRecapChars ? `${recap.slice(0, budget.maxRecapChars).trimEnd()}…` : recap}`,
    );
  }

  const jobsSection: string[] = [];
  if (ownJobs.length > 0) {
    jobsSection.push("Jobs:");
    for (const job of ownJobs) {
      const age = nowMs - Date.parse(job.updatedAt);
      const stale = age > budget.staleAfterMs ? "; stale: refresh before stating" : "";
      jobsSection.push(
        `- ${job.requestId} "${spokenLabel(job.label)}" in "${spokenLabel(job.sourceTitle)}": ${job.state} since ${spokenTime(job.updatedAt, tz)}; ${receiptLine(job)}${stale}`,
      );
    }
  }

  const deliveries = selectResultDeliveries({
    callId: snapshot.callId,
    jobs: ownJobs,
    spokenResultKeys: snapshot.spokenResultKeys,
    callAudible: true,
    atPause: true,
  });
  const announceSection: string[] = [];
  if (deliveries.speak.length > 0) {
    announceSection.push("Ready to announce once, at a pause, naming the source:");
    for (const job of deliveries.speak) {
      announceSection.push(
        `- ${job.requestId} ${job.state} from "${spokenLabel(job.sourceTitle)}": ${dataBlock(job.sourceTitle, job.resultText ?? "(no text)", budget.maxDataChars, onTruncate)}`,
      );
    }
  }

  const eventLines = ownEvents
    .filter((event) => event.kind !== "progress")
    .map(
      (event) =>
        `- ${spokenTime(event.at, tz)} ${dataBlock(event.sourceLabel, event.text, budget.maxDataChars, onTruncate)}`,
    );
  const exchangeLines = snapshot.exchanges.map((exchange) => exchangeLine(exchange, tz));

  // State above is never trimmed, so compression cannot lose jobs, results or approvals.
  // Recent conversation outranks old tool output; each drops its oldest lines first.
  const fixed = [...head, ...jobsSection, ...announceSection];
  const closing = "</call-state>";
  const room = budget.maxContextChars - [...fixed, closing].join("\n").length;
  const convo = keepNewest(exchangeLines, "Recent conversation:", room);
  const convoChars = convo.reduce((sum, line) => sum + line.length + 1, 0);
  const events = keepNewest(eventLines, "Recent tool and agent output:", room - convoChars);
  const keptLines = (section: ReadonlyArray<string>) => Math.max(0, section.length - 1);

  const context = [...fixed, ...events, ...convo, closing].join("\n");
  const system = voiceInstructionText(snapshot.scope);
  return {
    version: VOICE_INSTRUCTIONS_VERSION,
    system,
    context,
    tools: VOICE_TOOL_DESCRIPTIONS,
    announceKeys: deliveries.speak.map(resultDeliveryKey),
    metrics: {
      systemChars: system.length,
      contextChars: context.length,
      approxTokens: Math.ceil((system.length + context.length) / 4),
      droppedExchanges: exchangeLines.length - keptLines(convo),
      droppedEvents: eventLines.length - keptLines(events),
      truncatedData,
      excludedForeignItems,
    },
  };
}
