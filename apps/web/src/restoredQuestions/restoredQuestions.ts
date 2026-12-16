import {
  type EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadShell,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { request } from "@t3tools/client-runtime/rpc";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { resolveStorage } from "../lib/storage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  closedWithoutAnswer,
  deriveRestoredQuestion,
  type RestoredQuestion,
  restoredQuestionCandidate,
  shellStillWaitsOn,
} from "./restoredQuestionRule";

const DISMISSED_KEY = "t3code:restored-questions:dismissed:v1";
const DISMISSED_LIMIT = 200;
const NOTHING_DISMISSED: ReadonlySet<string> = new Set();
const storage = resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);

function readDismissed(): ReadonlySet<string> {
  try {
    const stored = storage.getItem(DISMISSED_KEY);
    const parsed: unknown = typeof stored === "string" ? JSON.parse(stored) : [];
    return Array.isArray(parsed)
      ? new Set(parsed.filter((entry): entry is string => typeof entry === "string"))
      : NOTHING_DISMISSED;
  } catch {
    return NOTHING_DISMISSED;
  }
}

/** Questions the user dismissed in this browser, on a restored card or on T3 Code's own card. */
export const dismissedRestoredQuestionsAtom = Atom.make(readDismissed()).pipe(
  Atom.keepAlive,
  Atom.withLabel("restored-questions:dismissed"),
);

export function rememberDismissedQuestion(requestId: RuntimeRequestId): void {
  const next = [...appAtomRegistry.get(dismissedRestoredQuestionsAtom), requestId].slice(
    -DISMISSED_LIMIT,
  );
  appAtomRegistry.set(dismissedRestoredQuestionsAtom, new Set(next));
  try {
    storage.setItem(DISMISSED_KEY, JSON.stringify(next));
  } catch {
    // The card stays dismissed until this window reloads.
  }
}

/**
 * Reads one listed thread whose latest run a restart cancelled. The small runtime request list
 * comes first; only a thread with a closed, unanswered question loads its recent history.
 * Keyed by run, so a new run reads again and an old answer is never reused.
 */
const restoredQuestionProbe = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:restored-questions:probe",
  staleTimeMs: Number.POSITIVE_INFINITY,
  idleTtlMs: 5 * 60_000,
  execute: Effect.fn("RestoredQuestions.probe")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) {
    const { runtimeRequests } = yield* request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, {
      threadId: input.threadId,
      fields: ["runtimeRequests"],
    });
    if (!runtimeRequests.some(closedWithoutAnswer)) return null;
    const projection = yield* request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, {
      threadId: input.threadId,
    });
    const restored = deriveRestoredQuestion(projection, NOTHING_DISMISSED);
    return restored?.runId === input.runId ? restored : null;
  }),
});

const overlaid = new WeakMap<
  OrchestrationV2ThreadShell,
  { readonly requestId: RuntimeRequestId; readonly shell: OrchestrationV2ThreadShell }
>();

function waitingShell(thread: OrchestrationV2ThreadShell, restored: RestoredQuestion) {
  const cached = overlaid.get(thread);
  if (cached?.requestId === restored.requestId) return cached.shell;
  const shell: OrchestrationV2ThreadShell = {
    ...thread,
    pendingRuntimeRequest: {
      id: restored.requestId,
      kind: "user_input",
      createdAt: restored.createdAt,
      blocking: true,
    },
  };
  overlaid.set(thread, { requestId: restored.requestId, shell });
  return shell;
}

/**
 * Shows a thread whose question a restart closed as waiting on that question again, so every
 * list that counts waiting questions counts it. Runs on the environment's raw thread list.
 */
export function overlayRestoredQuestions(
  get: Atom.AtomContext,
  environmentId: EnvironmentId,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  let result: OrchestrationV2ThreadShell[] | undefined;
  for (const [index, thread] of threads.entries()) {
    if (!restoredQuestionCandidate(thread) || thread.latestRunId === null) continue;
    const probe = get(
      restoredQuestionProbe({
        environmentId,
        input: { threadId: thread.id, runId: thread.latestRunId },
      }),
    );
    const restored = Option.getOrNull(AsyncResult.value(probe));
    if (restored === null) continue;
    if (!shellStillWaitsOn(thread, restored, get(dismissedRestoredQuestionsAtom))) continue;
    result ??= [...threads];
    result[index] = waitingShell(thread, restored);
  }
  return result ?? threads;
}
