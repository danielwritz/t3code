import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { DraftId, PRIVATE_DRAFT_PREFIX, useComposerDraftStore } from "~/composerDraftStore";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export const everythingKey = "t3code:duet-everything-thread:v1";
// Replacing this slot keeps any previous draft with user text.
export const everythingDraftOptions = { freshSlot: `${PRIVATE_DRAFT_PREFIX}duet-everything` };
export const everythingSchema = Schema.NullOr(
  Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    draftId: Schema.optional(DraftId),
    autoSettleSetByUs: Schema.optional(Schema.Boolean),
  }),
);
export type EverythingPointer = NonNullable<typeof everythingSchema.Type>;
export function useEverythingThread() {
  return useLocalStorage(everythingKey, null, everythingSchema);
}
export function matchesEverything(saved: ScopedThreadRef | null, ref: ScopedThreadRef | null) {
  return (
    !!saved && !!ref && saved.environmentId === ref.environmentId && saved.threadId === ref.threadId
  );
}

export function everythingDraftTarget(saved: EverythingPointer): EverythingPointer | null {
  if (!saved.draftId) return saved;
  const store = useComposerDraftStore.getState();
  const draft = store.getDraftSession(saved.draftId);
  if (!draft) return store.getPromotedDraftRedirect(saved.draftId);
  return draft.promotedTo ?? saved;
}

export function everythingPromotionTarget(current: EverythingPointer | null, ref: ScopedThreadRef) {
  return current?.draftId && matchesEverything(current, ref) ? ref : null;
}
