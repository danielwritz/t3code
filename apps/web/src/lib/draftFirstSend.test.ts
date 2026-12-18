import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  DraftId,
  type DraftSessionState,
  markPromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../composerDraftStore";
import {
  buildFirstSendBootstrap,
  type DraftFirstSend,
  draftFirstSendFrom,
  type DraftFirstSendSources,
  sendToThreadOrDraft,
} from "./draftFirstSend";

const environmentId = EnvironmentId.make("environment-garden");
const projectId = ProjectId.make("project-garden");
const codexId = ProviderInstanceId.make("codex");
const claudeId = ProviderInstanceId.make("claudeAgent");

function provider(instanceId: string, models: ReadonlyArray<string>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      ...(index === 0 ? { isDefault: true } : {}),
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

const providers = [provider("codex", ["gpt-5.6"]), provider("claudeAgent", ["claude-opus-4-8"])];
const project = {
  id: projectId,
  environmentId,
  title: "Garden lamps",
  workspaceRoot: "/work/garden-lamps",
} as unknown as EnvironmentProject;

function draftSession(overrides: Partial<DraftSessionState> = {}): DraftSessionState {
  return {
    threadId: ThreadId.make("thread-porch-lamp"),
    environmentId,
    projectId,
    logicalProjectKey: "garden-lamps",
    createdAt: "2026-12-18T15:00:00.000Z",
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    envMode: "worktree",
    startFromOrigin: false,
    ...overrides,
  };
}

function sources(overrides: Partial<DraftFirstSendSources> = {}): DraftFirstSendSources {
  return {
    draft: draftSession(),
    composerDraft: {
      activeProvider: codexId,
      modelSelectionByProvider: { [codexId]: createModelSelection(codexId, "gpt-5.6") },
      modelSelectionExplicit: true,
      runtimeMode: "approval-required",
    },
    project,
    settings: {
      ...DEFAULT_UNIFIED_SETTINGS,
      defaultModelSelection: createModelSelection(claudeId, "claude-opus-4-8"),
    },
    providers,
    knownIsGitRepo: true,
    scratchWorkspaceRoot: null,
    plainProjectBaseBranch: "",
    rememberedRepositories: undefined,
    group: undefined,
    now: Date.parse("2026-12-18T15:00:00.000Z"),
    ...overrides,
  };
}

describe("buildFirstSendBootstrap", () => {
  const base = {
    projectId,
    projectCwd: "/work/garden-lamps",
    existingThreadTitle: "Porch lamp",
    plainProjectBaseBranch: "",
    startFromOrigin: false,
    worktreeRepositories: undefined,
  };
  const createThread = {
    title: "Fix the porch lamp",
    modelSelection: createModelSelection(codexId, "gpt-5.6"),
    runtimeMode: "approval-required" as const,
    branch: "main",
    worktreePath: null,
    createdAt: "2026-12-18T15:00:00.000Z",
    group: undefined,
  };

  it("creates a draft's thread and its new worktree", () => {
    expect(
      buildFirstSendBootstrap({ ...base, createThread, baseBranchForWorktree: "main" }),
    ).toEqual({
      createThread: {
        projectId,
        title: "Fix the porch lamp",
        modelSelection: createThread.modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        createdAt: "2026-12-18T15:00:00.000Z",
      },
      prepareWorktree: { projectCwd: "/work/garden-lamps", baseBranch: "main" },
      runSetupScript: true,
    });
  });

  it("carries nothing for a server thread that keeps its folder", () => {
    expect(
      buildFirstSendBootstrap({ ...base, createThread: null, baseBranchForWorktree: null }),
    ).toBeUndefined();
  });

  it("names a server thread that gets a worktree, without creating it again", () => {
    const bootstrap = buildFirstSendBootstrap({
      ...base,
      createThread: null,
      baseBranchForWorktree: undefined,
    });
    expect(bootstrap).toEqual({
      existingThread: { projectId, title: "Porch lamp" },
      prepareWorktree: { projectCwd: "/work/garden-lamps" },
      runSetupScript: true,
    });
  });
});

describe("draftFirstSendFrom", () => {
  it("starts on the composer's model and mode, in the draft's new worktree", () => {
    const first = draftFirstSendFrom(sources());
    expect(first.modelSelection).toMatchObject({ instanceId: codexId, model: "gpt-5.6" });
    expect(first.runtimeMode).toBe("approval-required");
    expect(first.blockedReason).toBeNull();
    expect(first.bootstrap("Fix the porch lamp")).toMatchObject({
      createThread: {
        projectId,
        title: "Fix the porch lamp",
        modelSelection: { instanceId: codexId, model: "gpt-5.6" },
        runtimeMode: "approval-required",
        branch: "main",
        createdAt: "2026-12-18T15:00:00.000Z",
      },
      prepareWorktree: { projectCwd: "/work/garden-lamps", baseBranch: "main" },
    });
  });

  it("stays in the project folder when the draft chose Local", () => {
    const first = draftFirstSendFrom(sources({ draft: draftSession({ envMode: "local" }) }));
    expect(first.bootstrap("Water the garden")).not.toHaveProperty("prepareWorktree");
  });

  it("falls back to the project's model and mode when the composer chose nothing", () => {
    const first = draftFirstSendFrom(sources({ composerDraft: null }));
    expect(first.modelSelection).toMatchObject({ instanceId: claudeId, model: "claude-opus-4-8" });
    expect(first.runtimeMode).toBe(DEFAULT_UNIFIED_SETTINGS.defaultRuntimeMode);
  });

  it("refuses a new worktree with no base branch in a Git project, like a typed send", () => {
    const blocked = draftFirstSendFrom(sources({ draft: draftSession({ branch: null }) }));
    expect(blocked.blockedReason).toBe("Select a base branch before sending in New worktree mode.");
    // Not while the folder's Git status is unknown, and not for a draft that stays local.
    expect(
      draftFirstSendFrom(
        sources({ draft: draftSession({ branch: null }), knownIsGitRepo: undefined }),
      ).blockedReason,
    ).toBeNull();
    expect(
      draftFirstSendFrom(sources({ draft: draftSession({ branch: null, envMode: "local" }) }))
        .blockedReason,
    ).toBeNull();
  });
});

describe("sendToThreadOrDraft", () => {
  const draftId = DraftId.make("draft-porch-lamp");
  const threadId = ThreadId.make("thread-porch-lamp");
  const threadRef = scopeThreadRef(environmentId, threadId);
  const first: DraftFirstSend = {
    modelSelection: createModelSelection(codexId, "gpt-5.6"),
    runtimeMode: "approval-required",
    blockedReason: null,
    bootstrap: (title) =>
      buildFirstSendBootstrap({
        projectId,
        projectCwd: "/work/garden-lamps",
        createThread: {
          title,
          modelSelection: createModelSelection(codexId, "gpt-5.6"),
          runtimeMode: "approval-required",
          branch: "main",
          worktreePath: null,
          createdAt: "2026-12-18T15:00:00.000Z",
          group: undefined,
        },
        existingThreadTitle: title,
        baseBranchForWorktree: "main",
        plainProjectBaseBranch: "",
        startFromOrigin: false,
        worktreeRepositories: undefined,
      }),
  };

  function turn(text: string) {
    return (draft: DraftFirstSend | null): StartThreadTurnInput => ({
      threadId,
      message: { messageId: `message-${text}` as never, role: "user", text, attachments: [] },
      runtimeMode: "full-access",
      interactionMode: "default",
      ...(draft ? { modelSelection: draft.modelSelection, runtimeMode: draft.runtimeMode } : {}),
    });
  }

  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      backgroundSubmissionThreadKeys: {},
      promotedDraftRedirects: {},
    });
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId({ environmentId, projectId }, draftId, { threadId });
  });

  const promotedTo = () => useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo;

  it("creates the thread from the draft on the first send, then sends plainly", async () => {
    const sent: StartThreadTurnInput[] = [];
    const send = async (target: { readonly input: StartThreadTurnInput }) => {
      sent.push(target.input);
    };
    await sendToThreadOrDraft({
      threadRef,
      titleSeed: "Fix the porch lamp",
      turn: turn("fix the porch lamp"),
      send,
      resolve: () => first,
    });
    expect(sent[0]).toMatchObject({
      threadId,
      titleSeed: "Fix the porch lamp",
      modelSelection: { model: "gpt-5.6" },
      runtimeMode: "approval-required",
      bootstrap: {
        createThread: { title: "Fix the porch lamp", runtimeMode: "approval-required" },
        prepareWorktree: { baseBranch: "main" },
      },
    });
    // Handed to the same promotion as a typed send, which clears the draft once the thread shows.
    expect(promotedTo()).toEqual(threadRef);

    await sendToThreadOrDraft({
      threadRef,
      titleSeed: "And the gate light",
      turn: turn("and the gate light"),
      send,
      resolve: () => first,
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toHaveProperty("bootstrap");
    expect(sent[1]?.threadId).toBe(threadId);
  });

  it("sends a racing second message to the same thread after the first, with no second bootstrap", async () => {
    const sent: StartThreadTurnInput[] = [];
    let finishFirst: () => void = () => {};
    const firstDone = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const send = async (target: { readonly input: StartThreadTurnInput }) => {
      sent.push(target.input);
      if (sent.length === 1) await firstDone;
    };
    const one = sendToThreadOrDraft({
      threadRef,
      titleSeed: "Fix the porch lamp",
      turn: turn("fix the porch lamp"),
      send,
      resolve: () => first,
    });
    const two = sendToThreadOrDraft({
      threadRef,
      titleSeed: "And the gate light",
      turn: turn("and the gate light"),
      send,
      resolve: () => first,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    finishFirst();
    await Promise.all([one, two]);
    expect(sent.map((input) => input.message.text)).toEqual([
      "fix the porch lamp",
      "and the gate light",
    ]);
    expect(sent.filter((input) => input.bootstrap !== undefined)).toHaveLength(1);
    expect(sent[1]?.threadId).toBe(threadId);
  });

  it("puts the draft back when the first send fails, so the next one creates the thread", async () => {
    const sent: StartThreadTurnInput[] = [];
    let fail = true;
    const send = async (target: { readonly input: StartThreadTurnInput }) => {
      sent.push(target.input);
      if (fail) throw new Error("The garden server is offline.");
    };
    await expect(
      sendToThreadOrDraft({
        threadRef,
        titleSeed: "Fix the porch lamp",
        turn: turn("fix the porch lamp"),
        send,
        resolve: () => first,
      }),
    ).rejects.toThrow("The garden server is offline.");
    expect(promotedTo()).toBeNull();
    fail = false;
    await sendToThreadOrDraft({
      threadRef,
      titleSeed: "Fix the porch lamp",
      turn: turn("fix the porch lamp"),
      send,
      resolve: () => first,
    });
    expect(sent[1]).toHaveProperty("bootstrap");
  });

  it("never bootstraps a server thread or a draft another send is already creating", async () => {
    const sent: StartThreadTurnInput[] = [];
    const send = async (target: { readonly input: StartThreadTurnInput }) => {
      sent.push(target.input);
    };
    let resolved = 0;
    const resolve = () => {
      resolved += 1;
      return first;
    };
    const serverRef = scopeThreadRef(environmentId, ThreadId.make("thread-library-books"));
    await sendToThreadOrDraft({
      threadRef: serverRef,
      titleSeed: "List the books",
      turn: turn("list the books"),
      send,
      resolve,
    });
    markPromotedDraftThreadByRef(threadRef);
    await sendToThreadOrDraft({
      threadRef,
      titleSeed: "Fix the porch lamp",
      turn: turn("fix the porch lamp"),
      send,
      resolve,
    });
    expect(sent.map((input) => input.bootstrap)).toEqual([undefined, undefined]);
    expect(resolved).toBe(0);
  });

  it("refuses a draft that cannot start yet and leaves it a draft", async () => {
    const sent: StartThreadTurnInput[] = [];
    await expect(
      sendToThreadOrDraft({
        threadRef,
        titleSeed: "Fix the porch lamp",
        turn: turn("fix the porch lamp"),
        send: async (target) => {
          sent.push(target.input);
        },
        resolve: () => ({ ...first, blockedReason: "Select a base branch first." }),
      }),
    ).rejects.toThrow("Select a base branch first.");
    expect(sent).toEqual([]);
    expect(promotedTo()).toBeFalsy();
  });
});
