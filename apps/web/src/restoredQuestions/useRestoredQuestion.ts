import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ChatAttachment, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { dismissedRestoredQuestionsAtom, rememberDismissedQuestion } from "./restoredQuestions";
import {
  deriveRestoredQuestion,
  type RestoredPendingUserInput,
  type RestoredQuestion,
  type RestoreSource,
  restoredAnswerIds,
  restoredAnswerText,
} from "./restoredQuestionRule";

// A streamed reply replaces the projection on every event; the rule reads only these slices.
const cache = new WeakMap<
  RestoreSource["runtimeRequests"],
  {
    readonly runs: RestoreSource["runs"];
    readonly turnItems: RestoreSource["turnItems"];
    readonly thread: RestoreSource["thread"];
    readonly dismissed: ReadonlySet<string>;
    readonly value: RestoredQuestion | null;
  }
>();

export function restoredQuestionOf(
  source: RestoreSource | null,
  dismissed: ReadonlySet<string>,
): RestoredQuestion | null {
  if (source === null) return null;
  const cached = cache.get(source.runtimeRequests);
  if (
    cached?.runs === source.runs &&
    cached.turnItems === source.turnItems &&
    cached.thread === source.thread &&
    cached.dismissed === dismissed
  ) {
    return cached.value;
  }
  const value = deriveRestoredQuestion(source, dismissed);
  cache.set(source.runtimeRequests, {
    runs: source.runs,
    turnItems: source.turnItems,
    thread: source.thread,
    dismissed,
    value,
  });
  return value;
}

/** The question a restart closed in this thread, while nothing has happened since. */
export function useRestoredQuestion(source: RestoreSource | null): RestoredQuestion | null {
  return restoredQuestionOf(source, useAtomValue(dismissedRestoredQuestionsAtom));
}

/**
 * Sends the answer to a restored question as a normal user message. The fixed command id makes
 * a second send, from a double click or another window, replay the first instead of repeating it.
 */
export function useRestoredQuestionAnswer() {
  const m = useMessages();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  return async (
    question: RestoredPendingUserInput,
    answers: Readonly<Record<string, unknown>>,
    target: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly attachmentsByQuestionId?: ReadonlyMap<string, ReadonlyArray<ChatAttachment>>;
    },
    reportError: (threadId: ThreadId, error: string) => void,
  ) => {
    const restored = question.restoredAfterRestart;
    const text = restoredAnswerText(restored.questions, answers);
    if (text === null) return;
    const { commandId, messageId } = restoredAnswerIds(restored.requestId);
    const attachments = [...(target.attachmentsByQuestionId?.values() ?? [])].flat();
    const result = await startTurn({
      environmentId: target.environmentId,
      input: {
        commandId,
        creationSource: "web",
        threadId: target.threadId,
        message: { messageId, role: "user", text, attachments },
        runtimeMode: restored.runtimeMode,
        interactionMode: restored.interactionMode,
        dispatchMode: "auto",
      },
    });
    if (result._tag === "Success") {
      // The new message closes it for every window; this one stops showing it at once.
      rememberDismissedQuestion(restored.requestId);
    } else if (!isAtomCommandInterrupted(result)) {
      reportError(
        target.threadId,
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to submit user input.")),
      );
    }
  };
}
