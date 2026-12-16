import {
  CommandId,
  isProviderNativeSubagentThread,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadShell,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import * as DateTime from "effect/DateTime";

/**
 * A question card the server closed because T3 Code restarted while it waited. The provider
 * session that asked is gone, so the answer goes to the thread as a normal user message.
 */
export interface RestoredQuestion {
  readonly requestId: RuntimeRequestId;
  readonly runId: RunId;
  readonly createdAt: DateTime.Utc;
  /** When the restart cancelled its run. */
  readonly cutAt: DateTime.Utc;
  readonly questions: ThreadPendingUserInput["questions"];
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export type RestoredPendingUserInput = ThreadPendingUserInput & {
  readonly restoredAfterRestart: RestoredQuestion;
};

type TurnItem = ThreadStructure["turnItems"][number];
type ItemOf<K extends TurnItem["type"]> = Extract<TurnItem, { readonly type: K }>;
type ReadItemType =
  | "user_input_request"
  | "user_message"
  | "system_notice"
  | "run_interrupt_request";

/** The parts of a thread record the rule reads; a thread projection is one. */
export interface RestoreSource {
  readonly thread: Pick<
    ThreadStructure["thread"],
    "archivedAt" | "deletedAt" | "lineage" | "creationSource" | "runtimeMode" | "interactionMode"
  >;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "completedAt" | "queueHeld">
  >;
  readonly runtimeRequests: ReadonlyArray<ClosedRequest>;
  readonly turnItems: ReadonlyArray<
    | Pick<ItemOf<"user_input_request">, "type" | "id" | "runId" | "requestId" | "questions">
    | Pick<ItemOf<"user_message">, "type" | "id" | "runId" | "startedAt" | "updatedAt">
    | Pick<ItemOf<"system_notice" | "run_interrupt_request">, "type" | "id" | "runId">
    | {
        readonly type: Exclude<TurnItem["type"], ReadItemType>;
        readonly id: string;
        readonly runId: RunId | null;
      }
  >;
}

type ClosedRequest = Pick<
  OrchestrationV2RuntimeRequest,
  "id" | "kind" | "status" | "createdAt" | "resolvedAt" | "decision" | "answers"
> & {
  readonly responseCapability: {
    readonly type: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
  };
};

// The server's restart recovery writes this notice into every run it cuts (`runSignalTurnItem`).
const RESTART_NOTICE_ID_SUFFIX = ":signal:server-recovery";
// Startup keeps a delegated task's question, then dismisses it about a second later because the
// task's run was cancelled (`finalizeAppOwnedSubagent`). Seen: 0.7 to 1.8 s.
const SERVER_DISMISS_WINDOW_MS = 30_000;

const millis = (value: DateTime.Utc) => DateTime.toEpochMillis(value);

/** A question the server closed without an answer. Cheap enough to read every request with. */
export function closedWithoutAnswer(request: ClosedRequest): boolean {
  if (request.kind !== "user_input" || request.answers !== undefined) return false;
  if (request.status === "cancelled" || request.status === "expired") return true;
  return (
    request.status === "resolved" &&
    request.decision === "cancel" &&
    request.responseCapability.type === "message"
  );
}

/**
 * A user's dismiss leaves the same record as the server's dismiss of a delegated task's question,
 * so a dismissed one counts only in a delegated thread and only moments after the restart.
 */
function closedByRestart(request: ClosedRequest, cutAt: number, delegated: boolean): boolean {
  if (!closedWithoutAnswer(request)) return false;
  if (request.status !== "resolved") return true;
  if (!delegated || request.resolvedAt === null) return false;
  const after = millis(request.resolvedAt) - cutAt;
  return after >= 0 && after <= SERVER_DISMISS_WINDOW_MS;
}

/**
 * A question card (never an approval or a secret) the server closed unanswered in the latest run,
 * which a restart cut: `cancelled` with the restart notice, where a Stop leaves it `interrupted`.
 * Nothing may be pending, and no message may be newer except one held in the queue before the cut.
 */
export function deriveRestoredQuestion(
  source: RestoreSource,
  dismissed: ReadonlySet<string>,
): RestoredQuestion | null {
  const { thread } = source;
  if (thread.archivedAt !== null || thread.deletedAt !== null) return null;
  if (isProviderNativeSubagentThread(thread)) return null;
  // Like the thread list (`latestUnheldRun`): a queue held behind the cut run is not newer work.
  const held = (run: RestoreSource["runs"][number]) =>
    run.status === "queued" && run.queueHeld === true;
  let latestRun: RestoreSource["runs"][number] | undefined;
  for (const run of source.runs) {
    if (held(run)) continue;
    if (latestRun === undefined || run.ordinal > latestRun.ordinal) latestRun = run;
  }
  if (latestRun?.status !== "cancelled") return null;
  const cutAt = latestRun.completedAt;
  if (cutAt === null) return null;
  const delegated = thread.lineage.relationshipToParent === "subagent";
  if (source.runtimeRequests.some((request) => request.status === "pending")) return null;

  let restartNotice = false;
  const questionItems = new Map<string, ThreadPendingUserInput["questions"]>();
  for (const item of source.turnItems) {
    if (item.runId !== latestRun.id) continue;
    if (item.type === "run_interrupt_request") return null;
    if (item.type === "system_notice" && item.id.endsWith(RESTART_NOTICE_ID_SUFFIX)) {
      restartNotice = true;
    } else if (item.type === "user_input_request") {
      questionItems.set(
        item.requestId,
        item.questions.map((question) => ({
          ...question,
          multiSelect: question.multiSelect ?? false,
        })),
      );
    }
  }
  if (!restartNotice) return null;

  let latest: (typeof source.runtimeRequests)[number] | undefined;
  for (const request of source.runtimeRequests) {
    if (
      !closedByRestart(request, millis(cutAt), delegated) ||
      !questionItems.has(request.id) ||
      dismissed.has(request.id)
    )
      continue;
    if (latest === undefined || millis(request.createdAt) > millis(latest.createdAt)) {
      latest = request;
    }
  }
  if (latest === undefined) return null;
  const questions = questionItems.get(latest.id) ?? [];
  if (questions.length === 0 || questions.some((question) => !question.question.trim())) {
    return null;
  }

  const askedAt = millis(latest.createdAt);
  const heldRunIds = new Set(source.runs.flatMap((run) => (held(run) ? [run.id] : [])));
  const newerMessage = source.turnItems.some((item) => {
    if (item.type !== "user_message") return false;
    const sentAt = millis(item.startedAt ?? item.updatedAt);
    if (sentAt <= askedAt) return false;
    // The server holds messages that came in before the cut until someone continues the thread.
    return !(item.runId !== null && heldRunIds.has(item.runId) && sentAt <= millis(cutAt));
  });
  if (newerMessage) return null;

  return {
    requestId: latest.id,
    runId: latestRun.id,
    createdAt: latest.createdAt,
    cutAt,
    questions,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
  };
}

/** The live shell still matches the restored question: nothing has happened in the thread since. */
export function shellStillWaitsOn(
  shell: OrchestrationV2ThreadShell,
  restored: RestoredQuestion,
  dismissed: ReadonlySet<string>,
): boolean {
  return (
    restoredQuestionCandidate(shell) &&
    shell.latestRunId === restored.runId &&
    !dismissed.has(restored.requestId) &&
    (shell.latestUserMessageAt === null ||
      millis(shell.latestUserMessageAt) <= millis(restored.cutAt))
  );
}

/** A cheap first look at a list row: only these threads are worth reading for a lost question. */
export function restoredQuestionCandidate(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.status === "cancelled" &&
    shell.latestRunId !== null &&
    shell.activeRunId === null &&
    shell.pendingRuntimeRequest === null &&
    shell.archivedAt === null &&
    shell.deletedAt === null &&
    !isProviderNativeSubagentThread(shell)
  );
}

export function isRestoredQuestion(
  input: ThreadPendingUserInput | null | undefined,
): input is RestoredPendingUserInput {
  return input != null && "restoredAfterRestart" in input;
}

function restoredPendingUserInput(restored: RestoredQuestion): RestoredPendingUserInput {
  return {
    requestId: restored.requestId,
    createdAt: DateTime.formatIso(restored.createdAt),
    questions: restored.questions,
    responseCapability: "message",
    responseMode: "message",
    dismissible: true,
    restoredAfterRestart: restored,
  };
}

/** Adds the restored question to what a thread waits on, when the server shows nothing pending. */
export function withRestoredQuestion(
  requests: PendingThreadRequests,
  restored: RestoredQuestion | null,
): PendingThreadRequests {
  if (restored === null) return requests;
  if (requests.userInputs.length > 0 || requests.approvals.length > 0) return requests;
  return { ...requests, userInputs: [restoredPendingUserInput(restored)] };
}

function answerLabel(question: RestoredQuestion["questions"][number], entry: string): string {
  const option = question.options.find(
    (candidate) => candidate.value === entry || candidate.label === entry,
  );
  return option?.label ?? entry;
}

/** An option's value shows as its label, the way the server writes a message-mode answer. */
function answerText(question: RestoredQuestion["questions"][number], answer: unknown): string {
  if (typeof answer === "string") return answerLabel(question, answer).trim();
  if (!Array.isArray(answer)) return "";
  const entries = answer.filter((entry): entry is string => typeof entry === "string");
  return entries
    .map((entry) => answerLabel(question, entry))
    .join(", ")
    .trim();
}

/**
 * The user message that answers a restored question: each question, then its answer, the way the
 * server writes an answer to a message-mode question. Null when a required answer is missing.
 */
export function restoredAnswerText(
  questions: RestoredQuestion["questions"],
  answers: Readonly<Record<string, unknown>>,
): string | null {
  const replies: string[] = [];
  for (const question of questions) {
    const answer = answers[question.id];
    if (
      question.multiSelect &&
      question.required !== true &&
      Array.isArray(answer) &&
      answer.length === 0
    ) {
      replies.push(`${question.question}\nNone selected`);
      continue;
    }
    const text = answerText(question, answer);
    if (text.length === 0) {
      if (question.required === false) continue;
      return null;
    }
    replies.push(`${question.question}\n${text}`);
  }
  return replies.length === 0 ? null : replies.join("\n\n");
}

/**
 * One answer per question, from any window: the server keeps a receipt per command id and
 * replays it for a second send instead of running it again.
 */
export function restoredAnswerIds(requestId: RuntimeRequestId) {
  return {
    commandId: CommandId.make(`restored-question-answer:${requestId}`),
    messageId: MessageId.make(`restored-question-answer:${requestId}`),
  };
}
