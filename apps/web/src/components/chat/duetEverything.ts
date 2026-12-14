import {
  EnvironmentId,
  ThreadId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  composerDraftHasUserContent,
  DraftId,
  PRIVATE_DRAFT_PREFIX,
  useComposerDraftStore,
} from "~/composerDraftStore";
import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { readThreadShell } from "~/state/entities";

export const everythingKey = "t3code:duet-everything-thread:v1";
// Replacing this slot keeps any previous draft with user text.
const freshSlot = `${PRIVATE_DRAFT_PREFIX}duet-everything`;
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

export async function startEverythingDraft(
  dest: ScopedProjectRef,
  routeDraftId: DraftId | null,
  handleNewThread: NewThreadHandler,
) {
  // Replacing an empty slot removes its draft before the router can leave it.
  const store = useComposerDraftStore.getState();
  const draft = store.getDraftSessionByLogicalProjectKey(freshSlot);
  if (
    draft &&
    draft.draftId === routeDraftId &&
    !composerDraftHasUserContent(store.getComposerDraft(routeDraftId)) &&
    !readThreadShell(draft)
  ) {
    return { environmentId: draft.environmentId, threadId: draft.threadId, draftId: routeDraftId };
  }
  const opened = await handleNewThread(dest, { freshSlot });
  return opened && { environmentId: dest.environmentId, ...opened };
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
