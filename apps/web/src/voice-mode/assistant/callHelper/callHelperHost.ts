// Fork-only: the call helper's real thread actions, through T3's own client commands. A new thread
// starts in the call thread's project with that project's normal model and permission mode. Each
// thread the helper used is watched until its turn ends; its reply then goes back to the helper.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type MessageId,
  isListedThreadLineage,
  type ModelSelection,
  type RuntimeMode,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { newMessageId, newThreadId } from "../../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { appAtomRegistry, subscribeAtomChanges } from "../../../rpc/atomRegistry";
import { readProject, readThreadShell, readThreadShells } from "../../../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../../../state/environments";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../../state/threads";
import { DEFAULT_INTERACTION_MODE } from "../../../types";
import type { CallHelperHost } from "../voiceFastConversation";
import type { ThreadSettled } from "./callHelper";

/** A finished turn's reply may still be loading; past this the helper hears what is there. */
const REPLY_WAIT_MS = 10_000;
const BUSY = new Set(["preparing", "queued", "starting", "running"]);
const stateOf = (
  shell: Pick<EnvironmentThreadShell, "runtime" | "hasPendingApprovals" | "hasPendingUserInput">,
) =>
  shell.hasPendingApprovals || shell.hasPendingUserInput
    ? "waiting"
    : (shell.runtime?.status ?? "idle");
/** Thread text reaches the helper without braces, so it can never read as one of its tags. */
const plain = (text: string) => text.replace(/[{}]/g, "");
/** The board names this many of the project's threads, the working ones first. */
const BOARD_THREADS = 15;
const STATE_WORDS: Readonly<Record<string, string>> = {
  idle: "idle",
  preparing: "working now",
  queued: "working now",
  starting: "working now",
  running: "working now",
  waiting: "waiting for the user",
  completed: "finished its last work",
  failed: "stopped with an error",
  interrupted: "was stopped",
  cancelled: "was stopped",
  rolled_back: "was stopped",
};

const run = async <W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<void> => {
  const result = await runAtomCommand(appAtomRegistry, command, input, {
    reportFailure: false,
  });
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    throw squashAtomCommandFailure(result);
  }
};

/** The model and permission mode a new thread in this project starts with. */
function newThreadDefaults(
  environmentId: EnvironmentId,
  callShell: EnvironmentThreadShell | null,
): { readonly modelSelection: ModelSelection; readonly runtimeMode: RuntimeMode } | null {
  if (!callShell) return null;
  const projectRef = { environmentId, projectId: callShell.projectId };
  const project = readProject(projectRef) ?? undefined;
  const settings = readEnvironment(environmentId)?.serverConfig?.settings;
  if (!settings) {
    return { modelSelection: callShell.modelSelection, runtimeMode: callShell.runtimeMode };
  }
  const providers = readEnvironmentProviders(environmentId) ?? [];
  const resolved = resolveProjectSettings(settings, callShell.projectId, project).settings;
  const configured = resolved.defaultModelSelection ?? null;
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      configured ??
      resolveProjectDefaultProviderModelSelection(providers, settings, callShell.projectId),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: callShell.projectId,
    now: Date.now(),
  });
  const modelSelection =
    (resolution.fallback ? resolution.selection : configured) ?? callShell.modelSelection;
  return { modelSelection, runtimeMode: resolved.defaultRuntimeMode };
}

/** The project's threads for the board: working ones first, then the newest, with real states. */
export function boardThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
  projectId: EnvironmentThreadShell["projectId"],
) {
  const listed = shells
    .filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.projectId === projectId &&
        shell.archivedAt === null &&
        isListedThreadLineage(shell.lineage),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [
    ...listed.filter((shell) => BUSY.has(stateOf(shell))),
    ...listed.filter((shell) => !BUSY.has(stateOf(shell))),
  ]
    .slice(0, BOARD_THREADS)
    .map((shell) => ({
      threadId: shell.id,
      title: plain(shell.title),
      state: STATE_WORDS[stateOf(shell)] ?? stateOf(shell),
    }));
}

/**
 * Stops the helper's words in a thread. When they joined a turn already running, that turn may
 * hold other work, so the thread gets a note instead; only a turn they started is interrupted.
 */
export function createStopper(io: {
  readonly interrupt: (threadId: string) => Promise<void>;
  readonly note: (threadId: string, text: string) => Promise<void>;
}) {
  const joined = new Set<string>();
  return {
    sent(threadId: string, joinedRunningTurn: boolean) {
      if (joinedRunningTurn) joined.add(threadId);
      else joined.delete(threadId);
    },
    stop(threadId: string, topic: string): Promise<void> {
      if (!joined.has(threadId)) return io.interrupt(threadId);
      return io.note(
        threadId,
        `The user cancelled this on the call: "${topic}". Drop only that and go on with your other work.`,
      );
    },
  };
}

/**
 * How words reach an existing thread, like today's voice: a busy thread takes them into the turn
 * it is running, so they are part of that turn; an idle thread starts a turn of their own.
 */
export function sendPlan(
  shell: Pick<
    EnvironmentThreadShell,
    "runtime" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
  >,
) {
  const busy = BUSY.has(stateOf(shell));
  return {
    dispatchMode: busy ? ("steer" as const) : ("queue" as const),
    joinsRunningTurn: busy,
    baselineRunId: busy ? null : (shell.latestRun?.runId ?? null),
  };
}

/** Words the helper sends to an existing thread keep that thread's own model and modes. */
export function sendTurnInput(
  shell: Pick<EnvironmentThreadShell, "id" | "modelSelection" | "runtimeMode" | "interactionMode">,
  text: string,
  messageId: MessageId,
  createdAt: string,
) {
  return {
    threadId: shell.id,
    message: { messageId, role: "user" as const, text, attachments: [] },
    modelSelection: shell.modelSelection,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    dispatchMode: "queue" as const,
    createdAt,
  };
}

/** The reply text of run `runId`, once it is there. */
function readReply(ref: ScopedThreadRef, runId: string): string | null {
  const reply = appAtomRegistry
    .get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref))
    .findLast(
      ({ item }) =>
        item.type === "assistant_message" && item.runId === runId && item.delivery !== "async",
    );
  if (!reply) return null;
  return appAtomRegistry.get(environmentThreadDetails.assistantMessageTextAtom(ref, reply.item.id));
}

/**
 * Calls `settled` once, when the thread's newest run after `baselineRunId` ends. The thread's
 * detail stays subscribed meanwhile, so its reply is there to read.
 */
function watchTurn(
  ref: ScopedThreadRef,
  baselineRunId: string | null,
  settled: (outcome: ThreadSettled) => void,
): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stops: Array<() => void> = [];
  const stop = () => {
    done = true;
    if (timer) clearTimeout(timer);
    for (const s of stops.splice(0)) s();
  };
  const finish = (outcome: ThreadSettled) => {
    if (done) return;
    stop();
    settled({ ...outcome, text: plain(outcome.text) });
  };
  const waitForText = (runId: string, failed: boolean, error: string) => {
    const check = () => {
      const text = readReply(ref, runId);
      if (text?.trim()) finish({ kind: failed ? "failed" : "done", text });
    };
    stops.push(
      subscribeAtomChanges(environmentThreadDetails.quietVisibleTurnItemsAtom(ref), check),
    );
    timer = setTimeout(
      () => finish({ kind: failed ? "failed" : "done", text: readReply(ref, runId) ?? error }),
      REPLY_WAIT_MS,
    );
    check();
  };
  const onShell = (shell: EnvironmentThreadShell | null) => {
    const runId = shell?.latestRun?.runId;
    if (done || timer || !shell || !runId || runId === baselineRunId) return;
    if (shell.hasPendingApprovals || shell.hasPendingUserInput || stateOf(shell) === "waiting")
      return finish({ kind: "approval", text: "" });
    const status = shell.latestRun?.status ?? "completed";
    if (BUSY.has(status) || BUSY.has(stateOf(shell))) return;
    waitForText(runId, status === "failed", shell.runtime?.lastError ?? "");
  };
  // Keeps the detail stream open from the start, so the reply arrives with the run.
  stops.push(
    appAtomRegistry.subscribe(environmentThreadDetails.quietVisibleTurnItemsAtom(ref), () => {}, {
      immediate: true,
    }),
  );
  stops.push(
    subscribeAtomChanges(environmentThreadShells.quietThreadShellAtom(ref), (shell) =>
      onShell(shell ?? null),
    ),
  );
  onShell(readThreadShell(ref) ?? null);
  return stop;
}

/** The real host: one per call, closed with it. */
export const appCallHelperHost =
  (open: (ref: ScopedThreadRef) => void): CallHelperHost =>
  (call, settled) => {
    const environmentId = call.environmentId as EnvironmentId;
    const callRef = scopeThreadRef(environmentId, ThreadId.make(call.threadId));
    const watches = new Set<() => void>();
    const stopper = createStopper({
      interrupt: (threadId) =>
        run(threadEnvironment.interruptTurn, {
          environmentId,
          input: { threadId: ThreadId.make(threadId) },
        }),
      note: async (threadId, text) => {
        const shell = readThreadShell(scopeThreadRef(environmentId, ThreadId.make(threadId)));
        if (!shell) throw new Error("That thread is not loaded.");
        await run(threadEnvironment.startTurn, {
          environmentId,
          input: {
            ...sendTurnInput(shell, text, newMessageId(), new Date().toISOString()),
            dispatchMode: "steer",
          },
        });
      },
    });
    const watch = (ref: ScopedThreadRef, baseline: string | null) => {
      const stop = watchTurn(ref, baseline, (outcome) => {
        watches.delete(stop);
        settled(ref.threadId, outcome);
      });
      watches.add(stop);
    };
    return {
      async start({ title, text }) {
        const defaults = newThreadDefaults(environmentId, readThreadShell(callRef) ?? null);
        if (!defaults) throw new Error("The call's thread is not loaded.");
        const shell = readThreadShell(callRef);
        if (!shell) throw new Error("The call's thread is not loaded.");
        const threadId = newThreadId();
        const createdAt = new Date().toISOString();
        const ref = scopeThreadRef(environmentId, threadId);
        watch(ref, null);
        await run(threadEnvironment.startTurn, {
          environmentId,
          input: {
            threadId,
            message: { messageId: newMessageId(), role: "user", text, attachments: [] },
            modelSelection: defaults.modelSelection,
            runtimeMode: defaults.runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            bootstrap: {
              createThread: {
                projectId: shell.projectId,
                title,
                modelSelection: defaults.modelSelection,
                runtimeMode: defaults.runtimeMode,
                interactionMode: DEFAULT_INTERACTION_MODE,
                branch: null,
                worktreePath: null,
                createdAt,
              },
            },
            createdAt,
          },
        });
        return threadId;
      },
      async send({ threadId, text }) {
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        const shell = readThreadShell(ref);
        if (!shell) throw new Error("That thread is not loaded.");
        const plan = sendPlan(shell);
        stopper.sent(threadId, plan.joinsRunningTurn);
        watch(ref, plan.baselineRunId);
        await run(threadEnvironment.startTurn, {
          environmentId,
          input: {
            ...sendTurnInput(shell, text, newMessageId(), new Date().toISOString()),
            dispatchMode: plan.dispatchMode,
          },
        });
      },
      stop: (threadId, topic) => stopper.stop(threadId, topic),
      follow(threadId) {
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        const shell = readThreadShell(ref);
        // Idle: wait for the turn the handed words start. Working: the words join the turn now running.
        const working = shell ? BUSY.has(stateOf(shell)) : false;
        stopper.sent(threadId, working);
        watch(ref, working ? null : (shell?.latestRun?.runId ?? null));
      },
      open(threadId) {
        open(scopeThreadRef(environmentId, ThreadId.make(threadId)));
      },
      threads() {
        const projectId = readThreadShell(callRef)?.projectId;
        return projectId ? boardThreads(readThreadShells(), environmentId, projectId) : [];
      },
      latestReply() {
        const reply = appAtomRegistry
          .get(environmentThreadDetails.quietVisibleTurnItemsAtom(callRef))
          .findLast(({ item }) => item.type === "assistant_message" && item.delivery !== "async");
        if (!reply) return null;
        const text = appAtomRegistry.get(
          environmentThreadDetails.assistantMessageTextAtom(callRef, reply.item.id),
        );
        return text?.trim() ? plain(text.trim()) : null;
      },
      close() {
        for (const stop of watches) stop();
        watches.clear();
      },
    };
  };
