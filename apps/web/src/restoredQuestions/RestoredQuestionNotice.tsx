import { T } from "gt-react";

import type { PendingUserInput } from "../session-logic";
import { isRestoredQuestion } from "./restoredQuestionRule";

/** Says why a question the agent can no longer receive is open again. */
export function RestoredQuestionNotice({ prompt }: { readonly prompt: PendingUserInput }) {
  if (!isRestoredQuestion(prompt)) return null;
  return (
    <p className="pt-0.5 pb-1 text-secondary-label text-xs" data-restored-question-notice>
      <T>
        T3 Code restarted while this question was waiting. Your answer goes to the agent as a new
        message.
      </T>
    </p>
  );
}
