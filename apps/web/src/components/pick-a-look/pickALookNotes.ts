import {
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
} from "@t3tools/client-runtime/state/thread-requests";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";
import type { LookNote } from "./pickALook.logic";

const NO_NOTES: ReadonlyArray<LookNote> = [];

/**
 * Unsent notes by `userInputDraftKey`, then question id. Kept apart from the typed answer draft,
 * which the card's answer box rewrites on every key, and saved so a reload keeps them.
 */
const useNotesStore = create<{
  readonly notes: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<LookNote>>>>>;
}>()(
  persist(() => ({ notes: {} }), {
    name: "t3code:pick-a-look-notes:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
  }),
);

export function useLookNotes(draftKey: string, questionId: string) {
  return useNotesStore((state) => state.notes[draftKey]?.[questionId] ?? NO_NOTES);
}

/** The notes as stored now, for a handler that runs after a change in the same event. */
export function readLookNotes(draftKey: string, questionId: string) {
  return useNotesStore.getState().notes[draftKey]?.[questionId] ?? NO_NOTES;
}

export function updateLookNotes(
  draftKey: string,
  questionId: string,
  update: (notes: ReadonlyArray<LookNote>) => ReadonlyArray<LookNote>,
) {
  useNotesStore.setState((state) => ({
    notes: {
      ...state.notes,
      [draftKey]: {
        ...state.notes[draftKey],
        [questionId]: update(state.notes[draftKey]?.[questionId] ?? NO_NOTES),
      },
    },
  }));
}

// Notes leave with their question, however it ended: sent from here, answered elsewhere, or
// cancelled. A send that fails leaves the question open, so its notes stay.
onThreadRequestsResolved(({ environmentId, threadId, pendingRequestIds }) => {
  useNotesStore.setState((state) => {
    const notes = pruneResolvedUserInputDrafts(
      state.notes,
      environmentId,
      threadId,
      pendingRequestIds,
    );
    return notes === state.notes ? state : { notes };
  });
});
