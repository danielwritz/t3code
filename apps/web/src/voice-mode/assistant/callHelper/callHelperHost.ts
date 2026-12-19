// Fork-only: the call helper's real thread actions, through T3's own client commands. A new thread
// starts in the call thread's project with that project's normal model and permission mode. Each
// thread the helper used is watched until its turn ends; its reply then goes back to the helper.
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { movedThreadCopyKeys } from "@t3tools/client-runtime/state/threads";
import {
  type AtomCommand,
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
import { useComposerDraftStore } from "../../../composerDraftStore";
import { sendToThreadOrDraft } from "../../../lib/draftFirstSend";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { appAtomRegistry, subscribeAtomChanges } from "../../../rpc/atomRegistry";
import {
  readProject,
  readThreadShell,
  readThreadShells,
  readVisibleThreadShells,
} from "../../../state/entities";
import { readThreadVisits } from "../../../components/recentThreads/recentThreadVisitsStore";
import { readEnvironment, readEnvironmentProviders } from "../../../state/environments";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../../state/threads";
import {
  type ScreenThreadState,
  useScreenThreadStore,
} from "../../../screenThread/screenThreadState";
import { DEFAULT_INTERACTION_MODE } from "../../../types";
import { trackVoiceSentMessages } from "../../recording/evaluation";
import { typedMessageInfo, type TypedMessageSource } from "../../voiceCallTypedNote";
import type { CallHelperHost } from "../voiceFastConversation";
import { withScreenSight } from "../../screenSight/screenSightApp";
import type { ScreenSightTurn } from "../../screenSight/screenSightTurn";
import { matchThreadName, readVoiceEverythingRef } from "../../voiceCallIntents";
import type {
  CallHelperGoBackResult,
  CallHelperThread,
  LookSettled,
  ThreadSettled,
} from "./callHelper";
import type { ScreenNow, TypedLine } from "./callHelperBoard";
import type { Steer } from "./callHelperTags";
import {
  changesWork,
  forgetSecondLookRun,
  markSecondLookRun,
  probeSecondLookRun,
  secondLookRuns,
  takesOtherWords,
} from "./callHelperSecondLook";

/** A finished turn's reply may still be loading; past this the helper hears what is there. */
const REPLY_WAIT_MS = 10_000;
/** Hard cap on watching an open question card waiting to be answered or put aside. */
export const TASK_WAIT_LIMIT_MS = 30 * 60_000;
const BUSY = new Set(["preparing", "queued", "starting", "running"]);
const stateOf = (
  shell: Pick<EnvironmentThreadShell, "runtime" | "hasPendingApprovals" | "hasPendingUserInput">,
) =>
  shell.hasPendingApprovals || shell.hasPendingUserInput
    ? "waiting"
    : (shell.runtime?.status ?? "idle");
type CardShell = Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput"> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
};
/**
 * The turn stops on a question only the user's answer moves on. A Codex async question lets the
 * run keep working, and a secret or link card needs the user's own entry: neither counts.
 */
const blockedOnQuestion = (shell: CardShell) => {
  const request = shell.source.pendingRuntimeRequest;
  return request?.kind === "user_input" && request.blocking !== false && request.userOnly !== true;
};
/** What the thread waits for: an answer it can take as words, or the user's own click or entry. */
export const waitKind = (shell: CardShell) => {
  const request = shell.source.pendingRuntimeRequest;
  return !shell.hasPendingApprovals && request?.kind === "user_input" && request.userOnly !== true
    ? ("question" as const)
    : ("approval" as const);
};
/**
 * After a hard steer, the card it dropped is not news. Nor is the run's `waiting` just after the
 * card goes: the run moves on a moment later. A card with another id is a new wait.
 */
export const isDroppedWait = (
  shell: Pick<EnvironmentThreadShell, "runtime"> & Pick<CardShell, "source">,
  droppedCard: string | null,
) => {
  const card = shell.source.pendingRuntimeRequest?.id ?? null;
  return card === null ? shell.runtime?.status === "waiting" : card === droppedCard;
};
/** Thread text reaches the helper without braces, so it can never read as one of its tags. */
const plain = (text: string) => text.replace(/[{}]/g, "");
/** The board names this many of the call project's threads. */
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
  if (result._tag === "Failure") {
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

/** The board names this many busy threads from the environment's other projects. */
const OTHER_PROJECT_THREADS = 8;
/** Waiting for the user first, then working now, then the rest. */
const rank = (shell: EnvironmentThreadShell) => {
  const state = stateOf(shell);
  return state === "waiting" ? 0 : BUSY.has(state) ? 1 : 2;
};

const isSettled = (shell: EnvironmentThreadShell) =>
  shell.settledAt !== null || shell.settledOverride === "settled";
const listedIn = (shells: ReadonlyArray<EnvironmentThreadShell>, environmentId: EnvironmentId) =>
  shells
    .filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.archivedAt === null &&
        isListedThreadLineage(shell.lineage),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** The Everything call is the hub: it sees and names threads of every project. */
export const isHubCall = (call: ScopedThreadRef, everything: ScopedThreadRef | null) =>
  everything !== null &&
  everything.environmentId === call.environmentId &&
  everything.threadId === call.threadId;

/**
 * The board's threads: the call project's, waiting and working ones first, then the newest. A hub
 * call adds the busy ones from the environment's other projects, sorted the same way, each with
 * its project's name.
 */
export function boardThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
  projectId: EnvironmentThreadShell["projectId"],
  options: {
    readonly crossProject?: boolean;
    readonly projectTitle?: (projectId: EnvironmentThreadShell["projectId"]) => string | null;
  } = {},
): CallHelperThread[] {
  const listed = listedIn(shells, environmentId);
  const here = listed
    .filter((shell) => shell.projectId === projectId)
    .toSorted((a, b) => rank(a) - rank(b))
    .slice(0, BOARD_THREADS)
    .map((shell) => ({
      threadId: shell.id,
      title: plain(shell.title),
      state: STATE_WORDS[stateOf(shell)] ?? stateOf(shell),
    }));
  if (!options.crossProject) return here;
  const elsewhere = listed
    .filter((shell) => shell.projectId !== projectId && !isSettled(shell) && rank(shell) < 2)
    .toSorted((a, b) => rank(a) - rank(b))
    .slice(0, OTHER_PROJECT_THREADS)
    .map((shell) => {
      const project = plain(options.projectTitle?.(shell.projectId)?.trim() ?? "");
      const where = project ? `in project "${project}"` : "in another project";
      return {
        threadId: shell.id,
        title: plain(shell.title),
        state: `${STATE_WORDS[stateOf(shell)] ?? stateOf(shell)} · ${where}`,
        project,
      };
    });
  return [...here, ...elsewhere];
}

/**
 * A hub call's thread for a name the user said, in any project of the environment: whole title
 * first, then title words. Two that fit are "unclear"; settled threads are never found.
 */
export function hubThreadNamed(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
  name: string,
): CallHelperThread | "unclear" | undefined {
  const open = listedIn(shells, environmentId).filter((shell) => !isSettled(shell));
  const match = matchThreadName(
    name,
    open.map((shell) => ({
      threadRef: scopeThreadRef(environmentId, shell.id),
      title: shell.title,
    })),
    true,
  );
  if (match.kind === "two") return "unclear";
  if (match.kind === "none") return undefined;
  const found = match.thread;
  return { threadId: found.threadRef.threadId, title: plain(found.title) };
}

/**
 * Hard steer stops the turn and sends the words as its new input; an open card is dropped, never
 * answered. Soft steer joins a working turn or waits behind a card. Unspoken: a turn blocked on a
 * question gets hard; any other card keeps it. A stop note goes straight to the turn.
 */
export function sendPlan(
  shell: Pick<EnvironmentThreadShell, "runtime" | "latestRun"> & CardShell,
  stop = false,
  steer?: Steer,
) {
  const state = stateOf(shell);
  const busy = BUSY.has(state);
  const active = busy || state === "waiting";
  const how = steer ?? (blockedOnQuestion(shell) ? "hard" : busy ? "soft" : null);
  const runLive = [shell.runtime?.status, shell.latestRun?.status].some(
    (status) => status !== undefined && (BUSY.has(status) || status === "waiting"),
  );
  const dispatchMode = stop
    ? ("steer" as const)
    : active && how === "hard"
      ? ("restart" as const)
      : busy
        ? ("steer" as const)
        : ("queue" as const);
  return {
    dispatchMode,
    // A restart goes on in the same run, so the watch follows that run, not the next one. With no
    // live run the server starts a new one, so the old run's reply is never this send's answer.
    baselineRunId:
      busy || (dispatchMode === "restart" && runLive) ? null : (shell.latestRun?.runId ?? null),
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

/** The pending question's first prompt text for `runId`, or "". */
function readPendingQuestion(ref: ScopedThreadRef, runId: string): string {
  const asked = appAtomRegistry
    .get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref))
    .findLast(({ item }) => item.type === "user_input_request" && item.runId === runId);
  if (!asked || asked.item.type !== "user_input_request") return "";
  return asked.item.questions[0]?.question?.trim() ?? "";
}

type QuestionStepShell = Pick<
  EnvironmentThreadShell,
  "runtime" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput" | "snoozedUntil"
> &
  CardShell;

const isSnoozed = (snoozedUntil: string | null | undefined, nowMs: number) =>
  snoozedUntil != null && Date.parse(snoozedUntil) > nowMs;

/**
 * How an open question card changed since the helper announced it: still waiting, put aside
 * (snoozed/dismissed/cancelled), resumed working (or replaced by a new card), or already ended.
 */
export function questionWaitStep(
  shell: QuestionStepShell,
  cardId: string | null,
  nowMs = Date.now(),
): "waiting" | "aside" | "working" | "ended" {
  if (isSnoozed(shell.snoozedUntil, nowMs)) return "aside";
  const currentCard = shell.source.pendingRuntimeRequest?.id ?? null;
  const sameQuestion =
    waitKind(shell) === "question" &&
    (cardId === null
      ? blockedOnQuestion(shell) || shell.hasPendingUserInput
      : currentCard === cardId);
  if (sameQuestion) return "waiting";
  const status = shell.latestRun?.status ?? "completed";
  if (
    shell.hasPendingApprovals ||
    waitKind(shell) === "question" ||
    BUSY.has(status) ||
    BUSY.has(stateOf(shell))
  ) {
    return "working";
  }
  return status === "completed" || status === "failed" ? "ended" : "aside";
}

export interface WatchTurnDeps {
  readonly readShell: () => EnvironmentThreadShell | null;
  readonly subscribeShell: (onChange: (shell: EnvironmentThreadShell | null) => void) => () => void;
  readonly readReply: (runId: string) => string | null;
  readonly readQuestion: (runId: string) => string;
  readonly subscribeItems: (onChange: () => void) => () => void;
  readonly now?: () => number;
  readonly onStop?: () => void;
}

export interface WatchHandle {
  readonly stop: () => void;
  /** True while this watcher is parked waiting for an open question card to clear. */
  readonly parkedOnQuestion: () => boolean;
}

/**
 * Tracks live turn watchers per call. Starting a new watch on the same thread stops any earlier
 * watcher only while it is parked on an open question card (so a voice answer never emits a stale
 * `question-cleared`); running watchers stay alive so concurrent requests on one thread each
 * settle when the run finishes.
 */
export function createThreadWatchers() {
  const all = new Set<() => void>();
  const byThread = new Map<string, Set<WatchHandle>>();
  const remove = (threadId: string, handle: WatchHandle) => {
    all.delete(handle.stop);
    const list = byThread.get(threadId);
    if (!list) return;
    list.delete(handle);
    if (!list.size) byThread.delete(threadId);
  };
  return {
    track(stop: () => void) {
      all.add(stop);
    },
    untrack(stop: () => void) {
      all.delete(stop);
    },
    add(threadId: string, start: (onStop: () => void) => WatchHandle): WatchHandle {
      const existing = byThread.get(threadId);
      if (existing) {
        for (const handle of existing) {
          if (handle.parkedOnQuestion()) handle.stop();
        }
      }
      let stopped = false;
      let handle: WatchHandle | null = null;
      handle = start(() => {
        stopped = true;
        if (handle) remove(threadId, handle);
      });
      if (!stopped) {
        all.add(handle.stop);
        let list = byThread.get(threadId);
        if (!list) {
          list = new Set();
          byThread.set(threadId, list);
        }
        list.add(handle);
      }
      return handle;
    },
    close() {
      for (const stop of all) stop();
      all.clear();
      byThread.clear();
    },
  };
}

/**
 * Watches one thread turn through completion. An open question card stays watched (until answered,
 * dismissed, snoozed, replaced, call end, or `TASK_WAIT_LIMIT_MS`) so clearing it unblocks the
 * next waiting task on the call.
 */
export function watchTurnWith(
  deps: WatchTurnDeps,
  baselineRunId: string | null,
  settled: (outcome: ThreadSettled) => void,
  /** A hard steer: the card it drops is not the new turn's own wait. */
  pastOpenCard = false,
): WatchHandle {
  const now = deps.now ?? Date.now;
  let done = false;
  let cardGone = !pastOpenCard;
  const droppedCard = pastOpenCard
    ? (deps.readShell()?.source.pendingRuntimeRequest?.id ?? null)
    : null;
  let openQuestion: { readonly cardId: string | null } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitCap: ReturnType<typeof setTimeout> | null = null;
  const stops: Array<() => void> = [];
  const clearWaitCap = () => {
    if (waitCap) {
      clearTimeout(waitCap);
      waitCap = null;
    }
  };
  const stop = () => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    clearWaitCap();
    for (const s of stops.splice(0)) s();
    deps.onStop?.();
  };
  const finish = (outcome: ThreadSettled) => {
    if (done) return;
    stop();
    settled({ ...outcome, text: plain(outcome.text) });
  };
  const waitForText = (runId: string, failed: boolean, error: string) => {
    const check = () => {
      const text = deps.readReply(runId);
      if (text?.trim()) finish({ kind: failed ? "failed" : "done", text });
    };
    stops.push(deps.subscribeItems(check));
    timer = setTimeout(
      () => finish({ kind: failed ? "failed" : "done", text: deps.readReply(runId) ?? error }),
      REPLY_WAIT_MS,
    );
    check();
  };
  const onShell = (shell: EnvironmentThreadShell | null) => {
    const runId = shell?.latestRun?.runId;
    if (done || timer || !shell || !runId || runId === baselineRunId) return;
    if (!cardGone) {
      if (isDroppedWait(shell, droppedCard)) return;
      cardGone = true;
    }
    if (openQuestion !== null) {
      const step = questionWaitStep(shell, openQuestion.cardId, now());
      if (step === "waiting") return;
      openQuestion = null;
      clearWaitCap();
      if (step === "aside") {
        finish({ kind: "question-cleared", text: "aside" });
        return;
      }
      settled({ kind: "question-cleared", text: "working" });
      if (done) return;
      if (shell.hasPendingApprovals) return finish({ kind: "approval", text: "" });
      if (waitKind(shell) === "question") {
        openQuestion = { cardId: shell.source.pendingRuntimeRequest?.id ?? null };
        waitCap = setTimeout(stop, TASK_WAIT_LIMIT_MS);
        settled({ kind: "question", text: plain(deps.readQuestion(runId)) });
        return;
      }
      if (step === "working") return;
      const status = shell.latestRun?.status ?? "completed";
      waitForText(runId, status === "failed", shell.runtime?.lastError ?? "");
      return;
    }
    if (shell.hasPendingApprovals || shell.hasPendingUserInput || stateOf(shell) === "waiting") {
      const kind = waitKind(shell);
      if (kind === "approval") return finish({ kind: "approval", text: "" });
      if (isSnoozed(shell.snoozedUntil, now())) {
        waitCap ??= setTimeout(stop, TASK_WAIT_LIMIT_MS);
        return;
      }
      clearWaitCap();
      openQuestion = { cardId: shell.source.pendingRuntimeRequest?.id ?? null };
      waitCap = setTimeout(stop, TASK_WAIT_LIMIT_MS);
      settled({ kind: "question", text: plain(deps.readQuestion(runId)) });
      return;
    }
    clearWaitCap();
    const status = shell.latestRun?.status ?? "completed";
    if (BUSY.has(status) || BUSY.has(stateOf(shell))) return;
    waitForText(runId, status === "failed", shell.runtime?.lastError ?? "");
  };
  // Keeps the detail stream open from the start, so the reply arrives with the run.
  stops.push(deps.subscribeItems(() => {}));
  stops.push(deps.subscribeShell(onShell));
  onShell(deps.readShell());
  return { stop, parkedOnQuestion: () => !done && openQuestion !== null };
}

/**
 * Calls `settled` once, when the thread's newest run after `baselineRunId` ends (or as a waiting
 * question opens and clears). The thread's detail stays subscribed meanwhile.
 */
function watchTurn(
  ref: ScopedThreadRef,
  baselineRunId: string | null,
  settled: (outcome: ThreadSettled) => void,
  pastOpenCard = false,
  onStop?: () => void,
): WatchHandle {
  return watchTurnWith(
    {
      readShell: () => readThreadShell(ref) ?? null,
      subscribeShell: (onChange) =>
        subscribeAtomChanges(environmentThreadShells.quietThreadShellAtom(ref), (shell) =>
          onChange(shell ?? null),
        ),
      readReply: (runId) => readReply(ref, runId),
      readQuestion: (runId) => readPendingQuestion(ref, runId),
      subscribeItems: (onChange) =>
        appAtomRegistry.subscribe(
          environmentThreadDetails.quietVisibleTurnItemsAtom(ref),
          onChange,
          {
            immediate: true,
          },
        ),
      ...(onStop ? { onStop } : {}),
    },
    baselineRunId,
    settled,
    pastOpenCard,
  );
}

/**
 * Where the run that note `messageId` started stands: not there yet (null), still going, or how
 * it ended. A run that also took the user's own words is theirs, and the look ends with nothing.
 */
export function lookRunOutcome(
  thread: {
    readonly runs: ReadonlyArray<{
      readonly id: string;
      readonly userMessageId: string;
      readonly status: string;
    }>;
    readonly messages: Parameters<typeof takesOtherWords>[0];
  },
  messageId: string,
) {
  const run = thread.runs.find((r) => r.userMessageId === messageId);
  if (!run) return null;
  const state = takesOtherWords(thread.messages, run.id, messageId)
    ? ("steered" as const)
    : run.status === "waiting"
      ? ("waiting" as const)
      : BUSY.has(run.status)
        ? ("busy" as const)
        : run.status === "completed"
          ? ("completed" as const)
          : ("failed" as const);
  return { runId: run.id, state };
}

/**
 * Calls `settled` once, when the run that message `messageId` started has ended. A queued note
 * waits behind a busy turn, so it is found by its own message, never by "the next run".
 */
function watchMessageRun(
  ref: ScopedThreadRef,
  messageId: MessageId,
  settled: (outcome: LookSettled) => void,
): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stops: Array<() => void> = [];
  const stop = () => {
    done = true;
    if (timer) clearTimeout(timer);
    for (const s of stops.splice(0)) s();
  };
  let runId: string | null = null;
  /** The note's run sent, started or stopped work; reading threads does not count. */
  const acted = () =>
    appAtomRegistry
      .get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref))
      .some(({ item }) => item.runId === runId && changesWork(item));
  const finish = (outcome: ThreadSettled) => {
    if (done) return;
    const used = acted();
    stop();
    settled({ ...outcome, text: plain(outcome.text), acted: used });
  };
  const check = () => {
    if (done) return;
    const projection = appAtomRegistry.get(environmentThreadDetails.threadAtom(ref))?.projection;
    const run = projection ? lookRunOutcome(projection, messageId) : null;
    if (!run) return;
    runId = run.runId;
    if (run.state === "steered") {
      forgetSecondLookRun(run.runId);
      return finish({ kind: "done", text: "" });
    }
    markSecondLookRun(run.runId);
    if (run.state === "waiting") {
      const shell = readThreadShell(ref);
      if (shell?.hasPendingApprovals || shell?.hasPendingUserInput)
        finish({ kind: waitKind(shell), text: "" });
      return;
    }
    if (run.state === "busy") return;
    const text = readReply(ref, run.runId);
    if (run.state === "failed") return finish({ kind: "failed", text: text ?? "" });
    if (text?.trim()) return finish({ kind: "done", text });
    timer ??= setTimeout(
      () => finish({ kind: "done", text: readReply(ref, run.runId) ?? "" }),
      REPLY_WAIT_MS,
    );
  };
  stops.push(
    appAtomRegistry.subscribe(environmentThreadDetails.quietVisibleTurnItemsAtom(ref), check, {
      immediate: true,
    }),
  );
  stops.push(subscribeAtomChanges(environmentThreadDetails.threadAtom(ref), check));
  // A look can end before the first update reaches `check`: a toast asks first.
  stops.push(probeSecondLookRun(check));
  return stop;
}

const TYPED_LINES = 3;
const TYPED_CHARS = 300;

/**
 * What the user typed into the call's thread since `sinceMs`: never the helper's own briefs,
 * second looks or relayed words (`ours`), never spoken turns, agents or scheduled tasks.
 */
export function typedSince(
  messages: ReadonlyArray<TypedMessageSource>,
  sinceMs: number,
  ours: ReadonlySet<string>,
): TypedLine[] {
  return messages
    .flatMap((m): TypedLine[] => {
      const info = typedMessageInfo(m, sinceMs, (id) => ours.has(id));
      if (!info) return [];
      const text = plain(info.text).replace(/\s+/g, " ").trim();
      if (!text) return [];
      const cut = text.length > TYPED_CHARS ? `${text.slice(0, TYPED_CHARS - 1)}…` : text;
      return [{ text: cut, atMs: info.atMs }];
    })
    .slice(-TYPED_LINES);
}

/** The screen as the helper's board names it: titles only, never message text. */
export const screenNow = (state: ScreenThreadState | null): ScreenNow | null =>
  state
    ? { title: state.kind === "thread" ? plain(state.title) : null, front: state.visible }
    : null;

/** Maximum distinct recent visited thread titles surfaced on Call Helper's `<board>`. */
const SCREEN_HISTORY_LIMIT = 6;

export interface VisitedThreadEntry {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
}

/**
 * Resolves `readThreadVisits()` (newest first) to live, non-archived, non-moved thread entries,
 * deduplicated by scoped key. Matches `RecentThreadSwitcher`'s openable-thread rule.
 */
export function resolveVisitedThreads(
  visits: ReadonlyArray<string>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  limit = SCREEN_HISTORY_LIMIT,
): VisitedThreadEntry[] {
  const active = shells.filter((shell) => shell.archivedAt === null);
  const moved = movedThreadCopyKeys(active);
  const byKey = new Map<string, EnvironmentThreadShell>();
  for (const shell of active) {
    const ref = scopeThreadRef(shell.environmentId, shell.id);
    if (moved.has(threadKey(ref))) continue;
    byKey.set(scopedThreadKey(ref), shell);
  }
  const seen = new Set<string>();
  const out: VisitedThreadEntry[] = [];
  for (const key of visits) {
    if (out.length >= limit) break;
    if (seen.has(key)) continue;
    const shell = byKey.get(key);
    if (!shell) continue;
    const ref = parseScopedThreadKey(key);
    if (!ref) continue;
    seen.add(key);
    out.push({ key, ref, title: plain(shell.title) });
  }
  return out;
}

/**
 * Picks the most recent openable visited thread that is not the currently shown thread (and whose
 * resolved route does not land back on the current thread).
 */
function resolvePreviousVisitedThread(
  visits: ReadonlyArray<string>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  currentThreadKey: string | null,
  resolveOpenKey?: (ref: ScopedThreadRef) => string,
): VisitedThreadEntry | null {
  const visited = resolveVisitedThreads(visits, shells, Number.POSITIVE_INFINITY);
  for (const entry of visited) {
    if (currentThreadKey !== null) {
      if (entry.key === currentThreadKey) continue;
      if (resolveOpenKey && resolveOpenKey(entry.ref) === currentThreadKey) continue;
    }
    return entry;
  }
  return null;
}

export interface VoiceGoBackDeps {
  readonly visits: ReadonlyArray<string>;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly currentThreadKey: string | null;
  readonly resolveOpenRef?: (ref: ScopedThreadRef) => ScopedThreadRef;
  readonly openThread: (ref: ScopedThreadRef) => void;
  readonly canHistoryBack: () => boolean;
  readonly historyBack: () => void;
}

/**
 * Navigates back using T3's recent-thread visit history first, falling back to router history back
 * when no earlier visited thread exists, or returning `{ ok: false }` when there is no history.
 */
export function performVoiceGoBack(deps: VoiceGoBackDeps): CallHelperGoBackResult {
  const prior = resolvePreviousVisitedThread(
    deps.visits,
    deps.shells,
    deps.currentThreadKey,
    deps.resolveOpenRef ? (ref) => scopedThreadKey(deps.resolveOpenRef!(ref)) : undefined,
  );
  if (prior) {
    deps.openThread(prior.ref);
    return { ok: true, title: prior.title };
  }
  if (deps.canHistoryBack()) {
    deps.historyBack();
    return { ok: true, title: null };
  }
  return { ok: false };
}

/** The real host: one per call, closed with it. */
export const appCallHelperHost =
  (open: (ref: ScopedThreadRef) => void, goBack?: () => CallHelperGoBackResult): CallHelperHost =>
  (call, settled) => {
    const environmentId = call.environmentId as EnvironmentId;
    const callRef = scopeThreadRef(environmentId, ThreadId.make(call.threadId));
    const hub = isHubCall(callRef, readVoiceEverythingRef());
    const watchers = createThreadWatchers();
    /** Messages this host sent itself: never shown back as typed by the user. */
    const ours = new Set<string>();
    watchers.track(trackVoiceSentMessages(call.callId, ours));
    const watch = (ref: ScopedThreadRef, baseline: string | null, pastOpenCard = false) => {
      watchers.add(ref.threadId, (onStop) =>
        watchTurn(ref, baseline, (outcome) => settled(ref.threadId, outcome), pastOpenCard, onStop),
      );
    };
    /** A turn the helper sends for the user, with Screen sight's picture when it may go. */
    const runTurn = async (stop: boolean | undefined, turn: ScreenSightTurn) =>
      run(threadEnvironment.startTurn, await withScreenSight(turn, call.callId, stop === true));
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
        await runTurn(false, {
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
      async send({ threadId, text, stop, steer }) {
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        const shell = readThreadShell(ref);
        if (!shell && useComposerDraftStore.getState().getDraftSessionByRef(ref) !== null) {
          // The call's own new thread is still a draft: this send creates it.
          const messageId = newMessageId();
          ours.add(messageId);
          watch(ref, null);
          await sendToThreadOrDraft({
            threadRef: ref,
            titleSeed: deriveThreadTitleSeed({ text, attachments: [] }),
            turn: (draft) => {
              const createdAt = new Date().toISOString();
              if (draft) {
                return {
                  threadId: ref.threadId,
                  message: { messageId, role: "user" as const, text, attachments: [] },
                  modelSelection: draft.modelSelection,
                  runtimeMode: draft.runtimeMode,
                  interactionMode: DEFAULT_INTERACTION_MODE,
                  dispatchMode: "queue" as const,
                  createdAt,
                };
              }
              const created = readThreadShell(ref);
              if (!created) throw new Error("That thread is not loaded.");
              return sendTurnInput(created, text, messageId, createdAt);
            },
            send: (target) => run(threadEnvironment.startTurn, target),
          });
          return;
        }
        if (!shell) throw new Error("That thread is not loaded.");
        const plan = sendPlan(shell, stop, steer);
        if (!stop) watch(ref, plan.baselineRunId, plan.dispatchMode === "restart");
        const messageId = newMessageId();
        ours.add(messageId);
        await runTurn(stop, {
          environmentId,
          input: {
            ...sendTurnInput(shell, text, messageId, new Date().toISOString()),
            dispatchMode: plan.dispatchMode,
          },
        });
      },
      async look(text) {
        const shell = readThreadShell(callRef);
        if (!shell) throw new Error("The call's thread is not loaded.");
        const messageId = newMessageId();
        ours.add(messageId);
        let stop: () => void = () => {};
        const settledTurn = new Promise<LookSettled>((resolve) => {
          stop = watchMessageRun(callRef, messageId, (outcome) => {
            watchers.untrack(stop);
            resolve(outcome);
          });
          watchers.track(stop);
        });
        try {
          // Queued, never steered: the note waits for a running turn and leaves it alone.
          await run(threadEnvironment.startTurn, {
            environmentId,
            input: sendTurnInput(shell, text, messageId, new Date().toISOString()),
          });
        } catch (error) {
          stop();
          watchers.untrack(stop);
          throw error;
        }
        return settledTurn;
      },
      link: (threadId) => `t3-thread://v2/${environmentId}/${threadId}`,
      follow(threadId) {
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        const shell = readThreadShell(ref);
        // Following sends nothing, so it never stops the turn: it waits for the next one.
        watch(ref, shell ? sendPlan(shell, false, "soft").baselineRunId : null);
      },
      open(threadId) {
        open(scopeThreadRef(environmentId, ThreadId.make(threadId)));
      },
      threads() {
        const projectId = readThreadShell(callRef)?.projectId;
        return projectId
          ? boardThreads(readThreadShells(), environmentId, projectId, {
              crossProject: hub,
              projectTitle: (id) => readProject({ environmentId, projectId: id })?.title ?? null,
            })
          : [];
      },
      ...(hub
        ? {
            findThread: (name: string) => hubThreadNamed(readThreadShells(), environmentId, name),
          }
        : {}),
      latestReply() {
        const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(callRef));
        // A second look's reply is not news of the thread's own work.
        const looks = thread ? secondLookRuns(thread.projection) : new Set<string>();
        const reply = appAtomRegistry
          .get(environmentThreadDetails.quietVisibleTurnItemsAtom(callRef))
          .findLast(
            ({ item }) =>
              item.type === "assistant_message" &&
              item.delivery !== "async" &&
              !looks.has(item.runId ?? ""),
          );
        if (!reply) return null;
        const text = appAtomRegistry.get(
          environmentThreadDetails.assistantMessageTextAtom(callRef, reply.item.id),
        );
        return text?.trim() ? plain(text.trim()) : null;
      },
      typed(sinceMs) {
        const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(callRef));
        return thread ? typedSince(thread.projection.messages, sinceMs, ours) : [];
      },
      screen: () => screenNow(useScreenThreadStore.getState().current),
      screenHistory: () =>
        resolveVisitedThreads(
          readThreadVisits(),
          readVisibleThreadShells(),
          SCREEN_HISTORY_LIMIT,
        ).map((entry) => entry.title),
      ...(goBack ? { goBack } : {}),
      close() {
        watchers.close();
      },
    };
  };
