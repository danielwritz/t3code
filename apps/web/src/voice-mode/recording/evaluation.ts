import { create } from "zustand";
import { readTags, type HelperTag } from "../assistant/callHelper/callHelperTags";
import { typedMessageInfo, type TypedMessageSource } from "../voiceCallTypedNote";
import { useVoiceModeStore } from "../voiceModeStore";
import { createCapture, type TracePoint, type VoiceStage } from "./capture";
import { subscribePlaybackReference } from "./playbackReference";
import {
  appendRecording,
  clearRecordings,
  keepStorage,
  pruneRecordings,
  recordingUsage,
} from "./recordingStore";
import { createTimeline, type AppendBatch } from "./timeline";

type Status = "off" | "waiting" | "active" | "withheld" | "failed";
export const useEvaluationStatus = create<{ status: Status }>(() => ({ status: "off" }));
const show = (status: Status) => {
  if (useEvaluationStatus.getState().status !== status) useEvaluationStatus.setState({ status });
};

interface Source {
  readonly context: AudioContext;
  readonly track: MediaStreamTrack;
}

let source: Source | undefined;
let indicator: HTMLElement | null = null;
let session: ReturnType<typeof startSession> | undefined;
let generation = 0;
/** `onThisPc`: the Voice settings switch, written to this window's own storage. */
interface Writer {
  readonly append: AppendBatch;
  readonly onThisPc: boolean;
}
const pending = new Map<string, { joinedAt: number; writer: Writer }>();
let cancelPending: (() => void) | undefined;
/** Deleting refuses the stopped call's last batch; that is not a failure to show. */
let deleting = false;
/** The window is unloading: a recording that ends now must not start again. */
let leaving = false;

const foreground = () => document.visibilityState === "visible" && document.hasFocus();
const visible = () =>
  document.visibilityState === "visible" &&
  indicator?.isConnected &&
  indicator.checkVisibility?.({ visibilityProperty: true, opacityProperty: true });
const live = (mic: Source) =>
  mic.context.state === "running" &&
  mic.track.readyState === "live" &&
  mic.track.enabled &&
  !mic.track.muted;

/**
 * The desktop app's own window, read at each use. Its preload gives the bridge only to the app's
 * top-level window; a browser tab, a remote client or a framed page never has it.
 */
export function isDesktopWindow() {
  return typeof window !== "undefined" && !!window.desktopBridge;
}

/**
 * The Voice settings switch is the user's consent, so it records every live call however it
 * started, hidden or not. Sound stays gated by mute and push-to-talk; the mark must be on screen.
 */
function switchDecision(): "off" | "wait" | "record" {
  const state = useVoiceModeStore.getState();
  if (!state.settings.recordCalls || !isDesktopWindow() || !state.sessionOrder.length || leaving)
    return "off";
  return indicator?.isConnected ? "record" : "wait";
}

/** Starts, keeps or ends the switch's recording to match the calls, the switch and the mark. */
function autoArm() {
  if (session && !session.onThisPc) return;
  const decision = switchDecision();
  if (decision === "record") {
    session ??= startSession({ append: appendRecording, onThisPc: true });
    session.refresh();
  } else if (decision === "wait") {
    if (session) finish("waiting");
    else show("waiting");
  } else if (session || (!pending.size && useEvaluationStatus.getState().status === "waiting")) {
    finish("off");
  }
}

function startSession(writer: Writer) {
  const timeline: ReturnType<typeof createTimeline> = createTimeline(writer.append, () => {
    if (session?.capture === capture) finish("failed");
    else if (!session && !deleting) show("failed");
  });
  const capture = createCapture(timeline);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  // The switch's route ends as the switch decides: "off", or "waiting" while the mark is away.
  const stop = () => (writer.onThisPc ? autoArm() : finish("off"));
  let unsubscribe: (() => void) | undefined;
  /** The older desktop-flag route also needs focus, a visible window and the call it was given. */
  const flagGate = (state: ReturnType<typeof useVoiceModeStore.getState>) =>
    state.sessionOrder.length > 0 &&
    state.micPhase !== "error" &&
    visible() &&
    !!source &&
    live(source) &&
    capture.canContinue(state, document.hasFocus());
  const refresh = () => {
    const state = useVoiceModeStore.getState();
    if (writer.onThisPc ? switchDecision() !== "record" : !flagGate(state)) return stop();
    if (writer.onThisPc) {
      for (const key of state.sessionOrder) {
        const call = state.sessions[key];
        if (call) capture.add(key, call.joinedAt);
      }
    }
    // Without a live mic the call's sound is withheld, and the recording stays open for its return.
    const mic = source && live(source) && state.micPhase !== "error" ? source : undefined;
    const gate = capture.update(state, !!mic, mic?.context.currentTime ?? 0);
    if (session?.capture !== capture) return;
    if (!gate.remaining) return finish("off");
    if (gate.focused || !gate.output) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
    if (gate.output && !unsubscribe) {
      unsubscribe = subscribePlaybackReference(
        (frame) => {
          if (eligible()) capture.output(frame);
        },
        (scope) => eligible() && capture.allowsOutput(scope),
      );
    }
    show(gate.input || gate.output ? "active" : "withheld");
  };
  const eligible = () => {
    if (session?.capture !== capture) return false;
    const state = useVoiceModeStore.getState();
    if (writer.onThisPc ? switchDecision() !== "record" : !flagGate(state)) {
      stop();
      return false;
    }
    return true;
  };
  const unwatch = useVoiceModeStore.subscribe((next, prev) => {
    if (
      next.sessions !== prev.sessions ||
      next.micTargetKey !== prev.micTargetKey ||
      next.settings.captureMode !== prev.settings.captureMode ||
      next.micMuted !== prev.micMuted ||
      next.speakerMuted !== prev.speakerMuted ||
      next.pttActive !== prev.pttActive ||
      next.micPhase !== prev.micPhase ||
      next.settings.recordCalls !== prev.settings.recordCalls
    )
      refresh();
  });
  window.addEventListener("blur", refresh, options);
  window.addEventListener("pagehide", stop, options);
  document.addEventListener("visibilitychange", refresh, options);
  const flush = setInterval(() => {
    if (eligible()) timeline.flush();
  }, 500);
  timeline.event(
    0,
    "start",
    JSON.stringify({
      build: import.meta.env.APP_VERSION ?? "unknown",
      inputRate: source?.context.sampleRate,
      clock: "performance.now",
      format: "mono pcm16le 16000 per track",
      mic: "OS/browser processed, resampled, before VAD",
      assistant: "HTMLMediaElement.captureStream, physical playback unknown",
      store: writer.onThisPc ? "window" : "desktop",
    }),
  );
  if (writer.onThisPc) {
    void keepStorage().then((kept) => {
      if (session?.capture === capture) timeline.event(0, "storage", kept ? "kept" : "best-effort");
    });
  }
  return {
    capture,
    refresh,
    eligible,
    startedAt: Date.now(),
    onThisPc: writer.onThisPc,
    /** Helper sessions whose rules are already in this recording. */
    rules: new Set<string>(),
    threads: new Map<string, ThreadSeen>(),
    seenTyped: new Map<string, Set<string>>(),
    close() {
      controller.abort();
      clearInterval(flush);
      unwatch();
      unsubscribe?.();
      timeline.close("stop");
    },
  };
}

function arm() {
  const state = useVoiceModeStore.getState();
  if (!foreground() || !state.sessionOrder.length || state.micPhase === "error") {
    finish("off");
    return;
  }
  for (const [key, call] of pending) {
    if (state.sessions[key]?.joinedAt !== call.joinedAt) pending.delete(key);
  }
  if (!pending.size) {
    cancelPending?.();
    cancelPending = undefined;
    if (!session) finish("off");
    return;
  }
  if (!visible() || !source || !live(source) || state.micMuted !== false) return;
  for (const [key, call] of pending) {
    session ??= startSession(call.writer);
    session.capture.add(key, call.joinedAt);
  }
  pending.clear();
  cancelPending?.();
  cancelPending = undefined;
  session?.refresh();
}

function finish(reason: Status) {
  cancelPending?.();
  cancelPending = undefined;
  pending.clear();
  generation++;
  const previous = session;
  session = undefined;
  previous?.close();
  show(reason);
}

export function evaluationIndicator(element: HTMLElement | null) {
  indicator = element;
  if (!element && (session || pending.size)) finish("off");
  else if (pending.size) arm();
  else session?.refresh();
  autoArm();
}

export function noteHumanCall(event: Event, key: string) {
  const bridge = window.desktopBridge;
  const { sessions, settings } = useVoiceModeStore.getState();
  // The switch records every call on its own; the click gate is only the desktop-flag route's.
  if (settings.recordCalls) return autoArm();
  const call = sessions[key];
  const desktop = bridge?.voiceEvaluation;
  if (
    !desktop ||
    !(event instanceof MouseEvent) ||
    !event.isTrusted ||
    event.type !== "click" ||
    !navigator.userActivation?.isActive ||
    !foreground() ||
    !call ||
    location.protocol !== "t3code:" ||
    location.host !== "app" ||
    window.top !== window
  )
    return;
  const writer: Writer = { append: desktop.append, onThisPc: false };
  const before = generation;
  void Promise.all([desktop.enabled(), bridge?.getHostEnvironmentId?.()])
    .then(([enabled, host]) => {
      const state = useVoiceModeStore.getState();
      if (
        state.settings.recordCalls ||
        enabled !== true ||
        !host ||
        host !== call.threadRef.environmentId ||
        !foreground() ||
        generation !== before ||
        state.sessions[key]?.joinedAt !== call.joinedAt ||
        state.micPhase === "error"
      )
        return;
      pending.set(key, { joinedAt: call.joinedAt, writer });
      if (!session) show("waiting");
      if (!cancelPending) {
        const unwatch = useVoiceModeStore.subscribe(arm);
        const cancel = () => finish("off");
        window.addEventListener("pagehide", cancel);
        cancelPending = () => {
          unwatch();
          window.removeEventListener("pagehide", cancel);
        };
      }
      arm();
    })
    .catch(() => {});
}

export function attachEvaluationMic(context: AudioContext, track: MediaStreamTrack) {
  if (source && !session?.onThisPc) finish("off");
  const mic = { context, track };
  source = mic;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const lost = () => {
    if (mic !== source) return;
    // The switch's recording outlives the mic: its sound is withheld until a mic is back.
    if (session?.onThisPc) session.refresh();
    else finish("off");
  };
  track.addEventListener("ended", lost, options);
  track.addEventListener("mute", lost, options);
  context.addEventListener(
    "statechange",
    () => {
      if (context.state !== "running") lost();
    },
    options,
  );
  if (pending.size) arm();
  else session?.refresh();
  autoArm();
  return () => {
    controller.abort();
    if (mic !== source) return;
    source = undefined;
    if (session?.onThisPc) session.refresh();
    else finish("off");
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    leaving = true;
    autoArm();
  });
}
useVoiceModeStore.subscribe((next, prev) => {
  for (const [key, prior] of Object.entries(prev.sessions)) {
    if (next.sessions[key]?.joinedAt !== prior.joinedAt) clearVoiceSentMessages(key);
  }
  if (
    next.settings.recordCalls !== prev.settings.recordCalls ||
    next.sessionOrder !== prev.sessionOrder
  )
    autoArm();
});

export function observeMic(
  context: AudioContext,
  startTime: number,
  atMs: number,
  pcm: Float32Array,
  utteranceKey: string | null,
) {
  if (session && source?.context === context && session.eligible()) {
    session.capture.mic(startTime, atMs, pcm, utteranceKey);
  }
}

/** Ends any recording now: the Voice settings switch was turned off or saved calls are deleted. */
export function stopRecording() {
  if (session || pending.size) finish("off");
}

/** Once per launch: the 14 days hold even if the switch is off and no call is made. */
export function pruneAtLaunch() {
  if (isDesktopWindow()) pruneRecordings();
}

/** Stops any recording and removes every saved call from this window's storage. */
export async function deleteRecordings() {
  deleting = true;
  try {
    stopRecording();
    const removed = await clearRecordings();
    // The store answers in order: once this returns, the refused last batch has been answered.
    await recordingUsage();
    return removed;
  } finally {
    deleting = false;
  }
}

export const traceCall = quietly(
  (key: string, event: TracePoint, token?: object, text?: string) => {
    if (!session?.eligible()) return;
    const detail = text ?? (event === "speech-end" ? spoken(token) : undefined);
    session.capture.trace(key, event, token, detail);
  },
);

/** The clip's length and the quiet the mic waited for before it ended the turn. */
function spoken(token?: object) {
  const { durationMs, quietMs } = (token ?? {}) as { durationMs?: unknown; quietMs?: unknown };
  return JSON.stringify({
    ...(typeof durationMs === "number" ? { durationMs } : {}),
    ...(typeof quietMs === "number" ? { quietMs } : {}),
  });
}

/** A clip made by joining clips keeps the first clip's turn. */
export const noteStitched = quietly((merged: object, parts: readonly object[]) => {
  if (session?.eligible()) session.capture.link(merged, parts);
});

interface HelperPayload {
  readonly sessionId: string;
  readonly instructions: string;
  readonly context: string;
  readonly utterance: string;
  readonly helper?: string;
}
interface HelperReply {
  readonly text?: string;
  readonly speech: string;
  readonly action: string;
  readonly hold: boolean;
  readonly warm: boolean;
  readonly usage: { readonly model: string; readonly durationMs: number } | null;
}
type Converse<P, R> = (environmentId: string, payload: P, signal: AbortSignal) => Promise<R>;

const helperEvent = quietly((event: TracePoint, detail: unknown) => {
  const owner = session;
  if (!owner?.eligible()) return;
  const key = owner.capture.dispatchKey();
  if (!key) return;
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  owner.capture.trace(key, event, undefined, text);
});

const helperInput = quietly((payload: HelperPayload) => {
  const owner = session;
  if (!owner?.eligible() || !owner.capture.dispatchKey()) return;
  if (!owner.rules.has(payload.sessionId)) {
    owner.rules.add(payload.sessionId);
    helperEvent("helper-rules", { session: payload.sessionId, rules: payload.instructions });
  }
  helperEvent("helper-input", {
    session: payload.sessionId,
    utterance: payload.utterance,
    context: payload.context,
  });
});

/** Records what the fast helper got and what it decided, for the turn being sent. */
export function recordConverse<P extends HelperPayload, R extends HelperReply>(
  converse: Converse<P, R>,
): Converse<P, R> {
  return (environmentId, payload, signal) => {
    const started = performance.now();
    helperInput(payload);
    const reply = converse(environmentId, payload, signal);
    void reply.then(
      (value) =>
        helperEvent("helper-reply", {
          action: value.action,
          hold: value.hold,
          speech: value.speech,
          warm: value.warm,
          model: value.usage?.model ?? null,
          modelMs: value.usage?.durationMs ?? null,
          roundTripMs: Math.round(performance.now() - started),
          // Call Helper acts on tags the window reads from the model's text; the server says none.
          ...(payload.helper === "call" && typeof value.text === "string"
            ? { tags: readTags(value.text) }
            : {}),
        }),
      (error: unknown) =>
        helperEvent(
          "helper-error",
          signal.aborted ? "aborted" : error instanceof Error ? error.message : "failed",
        ),
    );
    return reply;
  };
}

/** The fast helper's own timing marks (#46), on the turn being sent or the action's turn. */
export const traceTiming = quietly(
  (event: { readonly kind: string; readonly callId: string; readonly requestId?: string }) => {
    if (session?.eligible()) {
      const { callId, kind, requestId } = event;
      session.capture.trace(callId, `rt-${kind}`, undefined, undefined, requestId);
    }
  },
);

/** The exact message the thread gets: words, call history block and target thread. */
export const traceHandoff = quietly(
  (detail: {
    readonly threadId: string;
    readonly route: string;
    readonly request: string;
    readonly history: string | null;
    readonly content: string;
  }) => helperEvent("handoff", detail),
);

/** The window did what the words asked itself (moved the call, opened a thread): no one else got them. */
export const traceWindowAction = quietly((action: string) => helperEvent("window-action", action));

/** The tags Call Helper actually ran (confirmed actions, never refused or discarded ones). */
export const traceHelperActions = quietly((callId: string, tags: ReadonlyArray<HelperTag>) => {
  const owner = session;
  if (!owner?.eligible()) return;
  owner.capture.trace(callId, "helper-action", undefined, JSON.stringify({ tags }));
});

/**
 * Call-scoped tracker of message IDs sent by voice dispatch or Call Helper so they are never
 * mistaken for user-typed messages. Cleared when a call ends or rejoins, and capped per call.
 */
export function createCallSentTracker(limit = 256) {
  const idsByCall = new Map<string, Set<string>>();
  const setsByCall = new Map<string, Set<ReadonlySet<string>>>();
  return {
    note(callKey: string, messageId: string) {
      let ids = idsByCall.get(callKey);
      if (!ids) {
        ids = new Set();
        idsByCall.set(callKey, ids);
      }
      ids.add(messageId);
      if (ids.size > limit) {
        const oldest = ids.values().next().value;
        if (oldest !== undefined) ids.delete(oldest);
      }
    },
    trackSet(callKey: string, set: ReadonlySet<string>) {
      let sets = setsByCall.get(callKey);
      if (!sets) {
        sets = new Set();
        setsByCall.set(callKey, sets);
      }
      sets.add(set);
      return () => {
        sets?.delete(set);
        if (sets?.size === 0) setsByCall.delete(callKey);
      };
    },
    has(callKey: string, messageId: string) {
      if (idsByCall.get(callKey)?.has(messageId)) return true;
      const sets = setsByCall.get(callKey);
      if (!sets) return false;
      for (const set of sets) if (set.has(messageId)) return true;
      return false;
    },
    clear(callKey: string) {
      idsByCall.delete(callKey);
      setsByCall.delete(callKey);
    },
  };
}

const callSentTracker = createCallSentTracker();

/** Marks one message ID sent by the voice runtime on `callKey` so it is never recorded as typed. */
export const noteVoiceSentMessage = (callKey: string, messageId: string) =>
  callSentTracker.note(callKey, messageId);

/** Shares a call's helper-sent ID set while that call is open; call the disposer on close. */
export const trackVoiceSentMessages = (callKey: string, set: ReadonlySet<string>) =>
  callSentTracker.trackSet(callKey, set);

/** Drops all tracked voice/helper sent IDs for a call when it ends or rejoins. */
export const clearVoiceSentMessages = (callKey: string) => callSentTracker.clear(callKey);

/**
 * Picks newly-arrived user-typed messages since `sinceMs`, returning only time and length
 * (text stays in the thread) and remembering seen IDs so each message makes one mark.
 */
export function collectTypedMarks(
  messages: ReadonlyArray<TypedMessageSource>,
  sinceMs: number,
  seen: Set<string>,
  isOwn: (id: string) => boolean,
): Array<{ readonly at: number; readonly length: number }> {
  const out: Array<{ readonly at: number; readonly length: number }> = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    const info = typedMessageInfo(message, sinceMs, isOwn);
    if (info) out.push({ at: info.atMs, length: info.length });
  }
  return out;
}

/** Records a `typed` mark (time and length only) for each new user-typed message in the call. */
export const noteTypedMessages = quietly(
  (key: string, messages: ReadonlyArray<TypedMessageSource>, joinedAt: number) => {
    const owner = session;
    if (!owner?.eligible()) return;
    let seen = owner.seenTyped.get(key);
    if (!seen) {
      seen = new Set();
      owner.seenTyped.set(key, seen);
    }
    const sinceMs = Math.max(joinedAt, owner.startedAt);
    const marks = collectTypedMarks(messages, sinceMs, seen, (id) => callSentTracker.has(key, id));
    for (const mark of marks) {
      owner.capture.trace(key, "typed", undefined, JSON.stringify(mark));
    }
  },
);

/** Builds the detail payload for a stopped voice line, only when a real count (> 0) was measured. */
export function voiceStopDetail(
  stage: VoiceStage,
  textLength: number,
  playedChars?: number,
): string | undefined {
  if (
    stage !== "stopped" ||
    typeof playedChars !== "number" ||
    !Number.isFinite(playedChars) ||
    playedChars <= 0
  ) {
    return undefined;
  }
  return JSON.stringify({ playedChars: Math.min(textLength, Math.floor(playedChars)) });
}

/** A spoken line: queued with its text, then played, stopped or failed. */
export const traceVoice = quietly(
  (
    stage: "queued" | "play" | "end" | "failed",
    entry: {
      readonly item: {
        readonly threadKey: string;
        readonly speaker?: "helper" | "window";
        readonly kind?: string;
      };
      readonly effectiveText: string;
      readonly abort: AbortController;
    },
    playedChars?: number,
  ) => {
    if (!session?.eligible()) return;
    const final: VoiceStage =
      stage === "queued" || stage === "play"
        ? stage
        : entry.abort.signal.aborted
          ? "stopped"
          : stage === "end"
            ? "done"
            : "failed";
    const text =
      stage === "queued"
        ? JSON.stringify({
            speaker: entry.item.speaker ?? "thread",
            kind: entry.item.kind ?? "reply",
            text: entry.effectiveText,
          })
        : voiceStopDetail(final, entry.effectiveText.length, playedChars);
    session.capture.voice(entry.item.threadKey, final, entry, entry.item.speaker ?? "thread", text);
  },
);

interface ThreadSeen {
  running: boolean;
  readonly items: Map<string, string>;
}
const TOOLS = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "approval_request",
  "subagent",
]);

/**
 * The thread's slow path after a hand-off: run start, first words of each reply, tools by kind and
 * status (never their payloads), errors and the run's end. Items already there are not news.
 */
export const noteThreadActivity = quietly(
  (
    key: string,
    items: ReadonlyArray<{ readonly id: string; readonly type: string; readonly status: string }>,
    running: boolean,
  ) => {
    const owner = session;
    if (!owner?.eligible()) return;
    const seen = owner.threads.get(key);
    if (!seen) {
      owner.threads.set(key, {
        running,
        items: new Map(items.map((item) => [item.id, item.status])),
      });
      return;
    }
    const trace = (event: TracePoint, text?: string) =>
      owner.capture.trace(key, event, undefined, text);
    if (running && !seen.running) trace("slow-start");
    for (const item of items) {
      const before = seen.items.get(item.id);
      if (before === item.status) continue;
      if (item.type === "assistant_message") {
        if (before !== undefined) continue;
        const text = (item as { readonly text?: unknown }).text;
        if (typeof text !== "string" || !text.trim()) continue;
        trace("slow-words", text.slice(0, 600));
      } else if (TOOLS.has(item.type)) {
        trace("slow-tool", `${item.type} ${item.status}`);
      } else if (item.type === "error" && before === undefined) {
        const { failure } = item as {
          readonly failure?: { readonly class?: unknown; readonly message?: unknown };
        };
        trace("slow-error", `${String(failure?.class ?? "error")}: ${String(failure?.message)}`);
      }
      seen.items.set(item.id, item.status);
    }
    if (!running && seen.running) trace("slow-finish");
    seen.running = running;
  },
);

export function noteVisibleThread(key: string | null) {
  if (session?.eligible()) session.capture.screen(key);
}

/** Runs a recorder step so its errors never reach the caller's captions or transcript. */
export function quietly<A extends readonly unknown[], R>(step: (...args: A) => R) {
  return (...args: A): R | undefined => {
    try {
      return step(...args);
    } catch {
      return undefined;
    }
  };
}

export const observeTranscript = quietly((key: string, initial: readonly Float32Array[]) => {
  const owner = session;
  if (!owner?.eligible()) return;
  const receive = owner.capture.transcript(key, initial);
  if (!receive) return;
  return quietly((kind: "partial" | "final", text: string) => {
    if (owner.eligible()) receive(kind, text);
  });
});
