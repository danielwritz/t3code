import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import type { Atom } from "effect/reactivity";

import { environmentThreadDetails } from "../state/threads";
import { dismissedRestoredQuestionsAtom } from "./restoredQuestions";
import { withRestoredQuestion } from "./restoredQuestionRule";
import { restoredQuestionOf } from "./useRestoredQuestion";

/** What a thread waits on, with the question a restart closed when nothing else is pending. */
export function pendingRequestsWithRestored(get: Atom.AtomContext, ref: ScopedThreadRef) {
  const pending = get(environmentThreadDetails.pendingRequestsAtom(ref));
  if (pending === null || pending.userInputs.length > 0 || pending.approvals.length > 0) {
    return pending;
  }
  const projection = Option.getOrNull(get(environmentThreadDetails.stateAtom(ref)).data);
  const dismissed = get(dismissedRestoredQuestionsAtom);
  return withRestoredQuestion(pending, restoredQuestionOf(projection, dismissed));
}
