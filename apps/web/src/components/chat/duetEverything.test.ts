import {
  scopeProjectRef,
  scopeThreadRef,
  scopedProjectKey,
} from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  markPromotedDraftThreadByRef,
  useComposerDraftStore,
  type DraftId,
} from "~/composerDraftStore";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import {
  everythingDraftTarget,
  everythingPromotionTarget,
  matchesEverything,
  startEverythingDraft,
} from "./duetEverything";

const env = EnvironmentId.make("local");
const dest = scopeProjectRef(env, ProjectId.make("default"));
const store = useComposerDraftStore.getState();

function setup() {
  const state: { matches: { params: { draftId?: DraftId } }[] } = { matches: [{ params: {} }] };
  const handleNewThread = createNewThreadHandler({
    state,
    navigate: async ({ params }: { params: { draftId: DraftId } }) => {
      state.matches = [{ params }];
    },
  } as unknown as AnyRouter);
  const start = async () =>
    (await startEverythingDraft(dest, state.matches[0]?.params.draftId ?? null, handleNewThread))!;
  return { handleNewThread, start };
}

describe("Everything drafts", () => {
  afterEach(() => {
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  });

  it("leaves the open blank project draft untouched and returns to it for New thread", async () => {
    const { handleNewThread, start } = setup();
    const ordinary = (await handleNewThread(dest))!;
    const original = store.getDraftSession(ordinary.draftId);
    const saved = await start();
    expect(saved.draftId).not.toBe(ordinary.draftId);
    expect(saved.threadId).not.toBe(ordinary.threadId);
    expect(store.getDraftSession(ordinary.draftId)).toBe(original);
    expect(store.getDraftSessionByLogicalProjectKey(scopedProjectKey(dest))).toMatchObject(
      ordinary,
    );
    expect(await handleNewThread(dest)).toEqual(ordinary);
    expect(everythingDraftTarget(saved)).toEqual(saved);
  });

  it("keeps the first New thread visible and only renames the promoted Everything thread", async () => {
    const { handleNewThread, start } = setup();
    const saved = await start();
    expect(store.getDraftSessionByLogicalProjectKey(scopedProjectKey(dest))).toBeNull();
    const ordinary = (await handleNewThread(dest))!;
    expect(ordinary.draftId).not.toBe(saved.draftId);
    expect(ordinary.threadId).not.toBe(saved.threadId);
    const normalRef = scopeThreadRef(env, ordinary.threadId);
    markPromotedDraftThreadByRef(normalRef);
    expect(everythingPromotionTarget(saved, normalRef)).toBeNull();
    expect(matchesEverything(saved, normalRef)).toBe(false);
    expect(everythingDraftTarget(saved)).toEqual(saved);
    const everythingRef = scopeThreadRef(env, saved.threadId);
    markPromotedDraftThreadByRef(everythingRef);
    expect(everythingPromotionTarget(saved, everythingRef)).toEqual(everythingRef);
    expect(matchesEverything(saved, everythingRef)).toBe(true);
    expect(everythingPromotionTarget(everythingRef, everythingRef)).toBeNull();
    store.finalizePromotedDraftThread(saved.draftId);
    expect(everythingDraftTarget(saved)).toEqual(everythingRef);
  });

  it("keeps the open blank Everything draft in place and starts fresh after typing or discard", async () => {
    const { start } = setup();
    const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    store.setStickyModelSelection(model);
    const first = await start();
    const original = store.getDraftSession(first.draftId);
    expect(await start()).toEqual(first);
    expect(store.getDraftSession(first.draftId)).toBe(original);
    expect(store.getDraftSessionByLogicalProjectKey(scopedProjectKey(dest))).toBeNull();
    store.setPrompt(first.draftId, "Keep this");
    const next = await start();
    expect(store.getComposerDraft(first.draftId)?.prompt).toBe("Keep this");
    expect(next.draftId).not.toBe(first.draftId);
    expect(next.threadId).not.toBe(first.threadId);
    const composer = store.getComposerDraft(next.draftId);
    expect(composer?.modelSelectionByProvider[model.instanceId]).toMatchObject(model);
    store.clearDraftThread(next.draftId);
    expect(everythingDraftTarget(next)).toBeNull();
    const replacement = await start();
    expect(replacement.draftId).not.toBe(next.draftId);
    expect(everythingDraftTarget(replacement)).toEqual(replacement);
  });

  it("keeps the destination's blank draft when Everything moves to another project", async () => {
    const { handleNewThread, start } = setup();
    const project = scopeProjectRef(env, ProjectId.make("other"));
    const ordinary = await handleNewThread(project);
    const saved = await start();
    store.setPrompt(saved.draftId, "Plan");
    store.setLogicalProjectDraftThreadId(scopedProjectKey(project), project, saved.draftId);
    expect(store.getDraftSession(saved.draftId)?.projectId).toBe(project.projectId);
    store.setPrompt(saved.draftId, "");
    expect(await handleNewThread(project)).toEqual(ordinary);
  });
});
