import { create } from "zustand";
import { useVoiceModeStore } from "../voiceModeStore";
import { createCapture, type TracePoint } from "./capture";
import { subscribePlaybackReference } from "./playbackReference";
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
const pending = new Map<string, { joinedAt: number; append: AppendBatch }>();
let cancelPending: (() => void) | undefined;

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

function startSession(append: AppendBatch) {
  const timeline: ReturnType<typeof createTimeline> = createTimeline(append, () => {
    if (session?.capture === capture) finish("failed");
    else if (!session) show("failed");
  });
  const capture = createCapture(timeline);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const stop = () => finish("off");
  let unsubscribe: (() => void) | undefined;
  const refresh = () => {
    const state = useVoiceModeStore.getState();
    if (
      !state.sessionOrder.length ||
      state.micPhase === "error" ||
      !visible() ||
      !source ||
      !live(source) ||
      !capture.canContinue(state, document.hasFocus())
    )
      return stop();
    const gate = capture.update(state, true, source.context.currentTime);
    if (session?.capture !== capture) return;
    if (!gate.remaining) return stop();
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
    if (
      !visible() ||
      !source ||
      !live(source) ||
      !capture.canContinue(useVoiceModeStore.getState(), document.hasFocus())
    ) {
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
      next.micPhase !== prev.micPhase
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
    }),
  );
  return {
    capture,
    refresh,
    eligible,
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
    session ??= startSession(call.append);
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
}

export function noteHumanCall(event: Event, key: string) {
  const bridge = window.desktopBridge;
  const call = useVoiceModeStore.getState().sessions[key];
  if (
    !bridge?.voiceEvaluation ||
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
  const writer = bridge.voiceEvaluation;
  const before = generation;
  void Promise.all([writer.enabled(), bridge.getHostEnvironmentId?.()])
    .then(([enabled, host]) => {
      const state = useVoiceModeStore.getState();
      if (
        enabled !== true ||
        !host ||
        host !== call.threadRef.environmentId ||
        !foreground() ||
        generation !== before ||
        state.sessions[key]?.joinedAt !== call.joinedAt ||
        state.micPhase === "error"
      )
        return;
      pending.set(key, { joinedAt: call.joinedAt, append: writer.append });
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
  if (source) finish("off");
  const mic = { context, track };
  source = mic;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const lost = () => {
    if (mic === source) finish("off");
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
  return () => {
    controller.abort();
    if (mic !== source) return;
    source = undefined;
    finish("off");
  };
}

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

export function traceCall(key: string, event: TracePoint, token?: object) {
  if (session?.eligible()) session.capture.trace(key, event, token);
}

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
