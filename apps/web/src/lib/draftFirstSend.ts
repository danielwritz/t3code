// Fork-only: a draft thread's first send creates it. The typed composer and a voice call
// build that bootstrap here, so a thread started by talking starts like one started by typing.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import {
  DEFAULT_MODEL,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadGroup,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings, resolveSendEnvMode } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { mSource as m, msg } from "gt-react";

import { resolveEffectiveEnvMode } from "../components/BranchToolbar.logic";
import { planComposerTurn, recallCheckoutIsRepo } from "../components/ChatView.logic";
import { getComposerPromptInjectionState } from "../components/chat/composerProviderState";
import { resolveComposerProviderModel } from "../components/chat/useComposerProviderModel";
import {
  type DraftId,
  type DraftSessionState,
  type DraftThreadEnvMode,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  useComposerDraftStore,
} from "../composerDraftStore";
import { getClientSettings, mergeEnvironmentSettings } from "../hooks/useSettings";
import {
  NO_PROVIDER_MODEL_SELECTION,
  resolveProjectDefaultProviderModelSelection,
} from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readThreadShell } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { DEFAULT_INTERACTION_MODE } from "../types";
import {
  readRememberedWorktreeRepositories,
  readWorktreeBaseBranch,
} from "../worktreeRepositoryChoiceStore";
import { draftSendGroup } from "./draftThreadGroup";

type FirstSendBootstrap = NonNullable<StartThreadTurnInput["bootstrap"]>;

interface FirstSendBootstrapInput {
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  /** A draft's new thread. Null for a server thread, which can still get a worktree. */
  readonly createThread: {
    readonly title: string;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly createdAt: string;
    readonly group: ThreadGroup | undefined;
  } | null;
  readonly existingThreadTitle: string;
  /** Null: no new worktree. Undefined: a new worktree whose base the server picks. */
  readonly baseBranchForWorktree: string | null | undefined;
  readonly plainProjectBaseBranch: string;
  readonly startFromOrigin: boolean;
  readonly worktreeRepositories: ReadonlyArray<{ readonly path: string }> | undefined;
}

/** What a first send carries to create its thread and worktree; undefined when it needs neither. */
export function buildFirstSendBootstrap(
  input: FirstSendBootstrapInput,
): FirstSendBootstrap | undefined {
  const { createThread, baseBranchForWorktree, plainProjectBaseBranch } = input;
  const prepareWorktree = baseBranchForWorktree !== null;
  if (createThread === null && !prepareWorktree) return undefined;
  return {
    ...(createThread
      ? {
          createThread: {
            projectId: input.projectId,
            title: createThread.title,
            modelSelection: createThread.modelSelection,
            runtimeMode: createThread.runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: createThread.branch,
            worktreePath: createThread.worktreePath,
            createdAt: createThread.createdAt,
            ...(createThread.group ? { group: createThread.group } : {}),
          },
        }
      : {
          existingThread: {
            projectId: input.projectId,
            title: input.existingThreadTitle,
          },
        }),
    ...(prepareWorktree
      ? {
          prepareWorktree: {
            projectCwd: input.projectCwd,
            ...(baseBranchForWorktree === undefined
              ? plainProjectBaseBranch && { plainProjectBaseBranch }
              : { baseBranch: baseBranchForWorktree }),
            ...(input.startFromOrigin ? { startFromOrigin: true } : {}),
            ...(input.worktreeRepositories ? { repositories: input.worktreeRepositories } : {}),
          },
          runSetupScript: true,
        }
      : {}),
  };
}

/** A draft that has not been sent: no send is creating it and the server has no such thread. */
function unsentDraft(
  threadRef: ScopedThreadRef,
): { readonly draftId: DraftId; readonly draft: DraftSessionState } | null {
  const store = useComposerDraftStore.getState();
  const draftId = store.getDraftIdByRef(threadRef);
  const draft = draftId === null ? null : store.getDraftSession(draftId);
  if (draftId === null || draft === null || draft.promotedTo) return null;
  return readThreadShell(threadRef) === null ? { draftId, draft } : null;
}

export interface DraftFirstSend {
  /** The turn's model, as the composer on this draft would send it. */
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  /** Why the draft cannot start yet, in the words a typed send shows. */
  readonly blockedReason: string | null;
  readonly bootstrap: (title: string) => FirstSendBootstrap | undefined;
}

/**
 * The settings a typed first send on this draft would use, read now from the stores the
 * composer reads: the draft, its composer model choice, settings and providers. Null when the
 * thread is no longer an unsent draft, or its project is not loaded.
 */
export function resolveDraftFirstSend(
  threadRef: ScopedThreadRef,
  now: number = Date.now(),
): DraftFirstSend | null {
  const unsent = unsentDraft(threadRef);
  if (unsent === null) return null;
  const { draftId, draft } = unsent;
  const environmentId: EnvironmentId = threadRef.environmentId;
  const project = readProject({ environmentId, projectId: draft.projectId });
  if (!project) return null;
  const gitCwd = projectScriptCwd({
    project: { cwd: project.workspaceRoot },
    worktreePath: draft.worktreePath,
  });
  return draftFirstSendFrom({
    draft,
    composerDraft: useComposerDraftStore.getState().getComposerDraft(draftId),
    project,
    settings: mergeEnvironmentSettings(
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId)) ??
        DEFAULT_SERVER_SETTINGS,
      getClientSettings(),
    ),
    providers: readEnvironmentProviders(environmentId) ?? [],
    knownIsGitRepo: recallCheckoutIsRepo(environmentId, draft.worktreePath ?? gitCwd),
    scratchWorkspaceRoot:
      readEnvironment(environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    plainProjectBaseBranch: readWorktreeBaseBranch(project),
    rememberedRepositories: readRememberedWorktreeRepositories(project),
    group: draftSendGroup(draft.group, environmentId),
    now,
  });
}

type DraftModelState = Parameters<typeof resolveComposerProviderModel>[0]["draftModelState"];

/** Everything a draft's first send reads, gathered from the stores. */
export interface DraftFirstSendSources {
  readonly draft: DraftSessionState;
  readonly composerDraft:
    | (Partial<DraftModelState> & { readonly runtimeMode?: RuntimeMode | null })
    | null;
  readonly project: EnvironmentProject;
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** Undefined until the folder's Git status has been seen. */
  readonly knownIsGitRepo: boolean | undefined;
  readonly scratchWorkspaceRoot: string | null;
  readonly plainProjectBaseBranch: string;
  readonly rememberedRepositories: ReadonlyArray<string> | undefined;
  readonly group: ThreadGroup | undefined;
  readonly now: number;
}

/** The first send's settings from what the stores hold, the same way the composer derives them. */
export function draftFirstSendFrom(sources: DraftFirstSendSources): DraftFirstSend {
  const { draft, composerDraft, project, settings, providers, knownIsGitRepo, now } = sources;
  const worktreePath = draft.worktreePath;
  const gitCwd = projectScriptCwd({ project: { cwd: project.workspaceRoot }, worktreePath });

  // The model: the project's default (or its usage fallback), then the composer's own choice.
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  const draftDefault = projectSettings.defaultModelSelection;
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      draftDefault ??
      resolveProjectDefaultProviderModelSelection(providers, settings, draft.projectId),
    fallbackSelection: settings.fallbackModelSelection,
    providers,
    settings,
    projectId: draft.projectId,
    now,
  });
  const fallback = resolution.fallback ? resolution.selection : null;
  const threadModelSelection = fallback ?? draftDefault ?? NO_PROVIDER_MODEL_SELECTION;
  const projectModelSelection = fallback ?? projectSettings.defaultModelSelection;
  const resolved = resolveComposerProviderModel({
    providerStatuses: resolveProvidersForCwd(providers, gitCwd),
    settings,
    activeProjectId: project.id,
    threadModelSelection,
    projectModelSelection,
    // The spoken words are not the composer's prompt, so no model mention in it applies.
    promptInjectionState: getComposerPromptInjectionState(""),
    threadStarted: false,
    candidateInstanceIds: [threadModelSelection.instanceId, projectModelSelection?.instanceId],
    lockedProvider: null,
    lockedInstanceId: threadModelSelection.instanceId,
    draftModelState: {
      activeProvider: composerDraft?.activeProvider ?? null,
      modelSelectionByProvider: composerDraft?.modelSelectionByProvider ?? {},
      modelSelectionExplicit: composerDraft?.modelSelectionExplicit === true,
    },
  });
  const modelSelection = createModelSelection(
    resolved.selectedInstanceId,
    resolved.selectedModel,
    resolved.composerProviderState.modelOptionsForDispatch,
  );
  const runtimeMode =
    composerDraft?.runtimeMode ??
    resolveProjectSettings(settings, draft.projectId).settings.defaultRuntimeMode;

  // The workspace: the draft's choice, checked against what is known about the folder.
  // Tracked folders load in the composer; until then the server plans the worktree.
  const tracksFolders = (project.trackedFolders?.length ?? 0) > 0;
  const envMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath: worktreePath,
    hasServerThread: false,
    draftThreadEnvMode: draft.envMode,
  });
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo: knownIsGitRepo ?? true,
    tracksGitRepositories: tracksFolders,
  });
  const plainProjectBaseBranch = sources.plainProjectBaseBranch;
  const plan = planComposerTurn({
    messageText: "",
    sendQueuesBehindSetup: false,
    isServerThread: false,
    activeMessageCount: 0,
    sendEnvMode,
    worktreePath,
    activeThreadBranch: draft.branch,
    projectIsGitRepo: knownIsGitRepo,
    plainProjectBaseBranch,
    isScratchProject: isScratchProject(project, sources.scratchWorkspaceRoot),
    resumeCompactionTokens: null,
    keepFullHistory: false,
    phase: "ready",
    dispatchMode: "auto",
    freshContext: false,
  });
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: tracksFolders ? null : [],
    chosen: draft.worktreeRepositories ?? sources.rememberedRepositories,
  }).strategyRepositories;
  const threadCreateModelSelection = createModelSelection(
    modelSelection.instanceId,
    resolved.selectedModel || projectModelSelection?.model || DEFAULT_MODEL,
    modelSelection.options,
  );
  return {
    modelSelection,
    runtimeMode,
    blockedReason: plan.missingWorktreeBaseBranch
      ? m(msg("Select a base branch before sending in New worktree mode."))
      : null,
    bootstrap: (title) =>
      buildFirstSendBootstrap({
        projectId: project.id,
        projectCwd: project.workspaceRoot,
        createThread: {
          title,
          modelSelection: threadCreateModelSelection,
          runtimeMode,
          branch: draft.branch,
          worktreePath,
          createdAt: draft.createdAt,
          group: sources.group,
        },
        existingThreadTitle: title,
        baseBranchForWorktree: plan.baseBranchForWorktree,
        plainProjectBaseBranch,
        startFromOrigin: draft.startFromOrigin,
        worktreeRepositories,
      }),
  };
}

type TurnTarget = {
  readonly environmentId: EnvironmentId;
  readonly input: StartThreadTurnInput;
};

/** Sends that are creating a draft's thread, by thread key. */
const creating = new Map<string, Promise<void>>();

/**
 * Sends a turn to `threadRef`. While that is still an unsent draft, this send carries the
 * draft's first-send bootstrap, so it creates the thread. A send that arrives meanwhile waits
 * for it and then goes to the new thread, never with a second bootstrap. A failed first send
 * puts the draft back as it was, so the next send creates the thread instead.
 */
export async function sendToThreadOrDraft(request: {
  readonly threadRef: ScopedThreadRef;
  readonly titleSeed: string;
  /** The turn; `draft` is set when this send creates the thread from the draft. */
  readonly turn: (draft: DraftFirstSend | null) => StartThreadTurnInput;
  readonly send: (target: TurnTarget) => Promise<void>;
  /** Tests pass settings here instead of loading a project. */
  readonly resolve?: (threadRef: ScopedThreadRef) => DraftFirstSend | null;
}): Promise<void> {
  const { threadRef } = request;
  const environmentId = threadRef.environmentId;
  const key = scopedThreadKey(threadRef);
  let pending = creating.get(key);
  while (pending) {
    await pending.catch(() => undefined);
    pending = creating.get(key);
  }
  // Nothing below awaits until this send is registered, so two sends never both create.
  const unsent = unsentDraft(threadRef);
  if (unsent === null) {
    return request.send({ environmentId, input: request.turn(null) });
  }
  const draft = (request.resolve ?? resolveDraftFirstSend)(threadRef);
  if (draft === null) throw new Error("This new thread's project is not loaded yet.");
  if (draft.blockedReason !== null) throw new Error(draft.blockedReason);
  const bootstrap = draft.bootstrap(request.titleSeed);
  const input: StartThreadTurnInput = {
    ...request.turn(draft),
    titleSeed: request.titleSeed,
    ...(bootstrap ? { bootstrap } : {}),
  };
  // Keeps new-thread flows from reusing this draft while it starts, as a typed send does.
  markPromotedDraftThreadByRef(threadRef);
  const task = Promise.resolve().then(() => request.send({ environmentId, input }));
  creating.set(key, task);
  try {
    await task;
  } catch (error) {
    restoreFailedDraftThread(unsent.draftId, unsent.draft, unsent.draft.threadId);
    throw error;
  } finally {
    if (creating.get(key) === task) creating.delete(key);
  }
}
