// Fork-only: headless runtime that drives live multi-thread Voice Mode —
// keeps thread streams mounted for every active voice thread, extracts streaming sentences
// into the low-latency TTS queue, speaks proactive updates (delegated tasks & questions),
// runs hands-free VAD / Push-to-Talk mic capture, and handles barge-in + mute shortcuts.
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { getCloudSpeechKeys, getSpeechSynthesisModels } from "@t3tools/client-runtime/voice-input";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { msg } from "gt-react";
import { useEffect, useRef } from "react";

import { m } from "../i18n/messages";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentProviders } from "../state/environments";
import { useThreadShell } from "../state/entities";
import { readPreparedConnection } from "../state/session";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { useVoiceTranscriptionDestination } from "../speech/useEnvironmentSpeechInput";
import { resolveThreadAudioCapability } from "./voiceDirectAudio";
import { VoiceMicCapture, type CapturedVoiceUtterance } from "./voiceMicCapture";
import { useVoiceModeStore, type VoiceThreadSession } from "./voiceModeStore";
import type { VoiceNarrationQueue } from "./voiceNarrationQueue";
import { playSoftVoiceChime, voiceNarrationQueue } from "./voiceNarrationQueue";
import { StreamingSentenceExtractor } from "./voiceTextFormatter";
import { dispatchVoiceUtterance } from "./voiceTurnDispatch";

export interface VoiceRuntimeDrivers {
  readonly readThreadProjection?: (
    ref: VoiceThreadSession["threadRef"],
  ) => Option.Option.Value<ReturnType<typeof useEnvironmentThread>["data"]> | undefined;
  readonly readShell?: (ref: VoiceThreadSession["threadRef"]) => ReturnType<typeof useThreadShell>;
  readonly getShell: (ref: VoiceThreadSession["threadRef"]) => ReturnType<typeof useThreadShell>;
  readonly readProviders?: (
    environmentId: VoiceThreadSession["threadRef"]["environmentId"],
  ) => ReturnType<ReturnType<typeof useEnvironmentProviders>["get"]>;
  readonly readConnection: typeof readPreparedConnection;
  readonly readTranscriptionDestination?: () => Partial<
    ReturnType<typeof useVoiceTranscriptionDestination>
  >;
  readonly createMicCapture: (
    config: ConstructorParameters<typeof VoiceMicCapture>[0],
  ) => Pick<VoiceMicCapture, "start" | "stop" | "flushPushToTalk">;
  readonly dispatchUtterance: typeof dispatchVoiceUtterance;
  readonly narrationQueue: Pick<
    VoiceNarrationQueue,
    "setEnvironmentCapabilities" | "isSpeaking" | "enqueue" | "onStop" | "stopAll" | "stopThread"
  >;
  readonly playChime: typeof playSoftVoiceChime;
}

const DEFAULT_RUNTIME_DRIVERS: VoiceRuntimeDrivers = {
  getShell: (ref) => appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)),
  readConnection: readPreparedConnection,
  createMicCapture: (config) => new VoiceMicCapture(config),
  dispatchUtterance: dispatchVoiceUtterance,
  narrationQueue: voiceNarrationQueue,
  playChime: playSoftVoiceChime,
};

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

function timestampEpochMs(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (DateTime.isDateTime(value)) {
    return DateTime.toEpochMillis(value);
  }
  return 0;
}

function turnItemTimestampMs(item: {
  readonly startedAt?: unknown;
  readonly completedAt?: unknown;
  readonly updatedAt?: unknown;
}): number {
  return (
    timestampEpochMs(item.startedAt) ||
    timestampEpochMs(item.completedAt) ||
    timestampEpochMs(item.updatedAt)
  );
}

function VoiceThreadWatcher({
  session,
  drivers,
}: {
  readonly session: VoiceThreadSession;
  readonly drivers: VoiceRuntimeDrivers;
}) {
  const { threadKey, threadRef } = session;
  const threadState = useEnvironmentThread(threadRef.environmentId, threadRef.threadId);
  const liveShell = useThreadShell(threadRef);
  const providersByEnv = useEnvironmentProviders();

  const projection = drivers.readThreadProjection
    ? drivers.readThreadProjection(threadRef)
    : Option.getOrUndefined(threadState.data);
  const shell = drivers.readShell ? drivers.readShell(threadRef) : liveShell;
  const providers = drivers.readProviders
    ? drivers.readProviders(threadRef.environmentId)
    : providersByEnv.get(threadRef.environmentId);
  const title = projection?.thread.title || shell?.title || session.title;
  const modelSelection = projection?.thread.modelSelection ?? shell?.modelSelection;
  const inputMode = useVoiceModeStore((s) => s.settings.inputMode);

  const initializedRef = useRef(false);
  const joinMaxOrdinalRef = useRef(-1);
  const joinMaxTimestampMsRef = useRef(0);
  const joinMaxRequestTimeMsRef = useRef(0);
  const completedMessagesRef = useRef<Set<string>>(new Set());
  const streamedMessagesRef = useRef<Set<string>>(new Set());
  const extractorsRef = useRef<Map<string, StreamingSentenceExtractor>>(new Map());
  const seenRequestsRef = useRef<Set<string>>(new Set());
  const subagentStatusesRef = useRef<Map<string, string>>(new Map());
  const latestProjectionRef = useRef<typeof projection>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest projection readable from synchronous barge-in/stop listeners
  useEffect(() => {
    latestProjectionRef.current = projection;
  }, [projection]);

  // On barge-in, Esc, Stop, or mute, mark currently-streaming messages finished for speech
  // so subsequent chunks of the interrupted reply never restart playback.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to imperative narration queue stop events to suppress interrupted streams
  useEffect(() => {
    return drivers.narrationQueue.onStop((stoppedThreadKey) => {
      if (stoppedThreadKey !== null && stoppedThreadKey !== threadKey) return;
      for (const activeMessageId of extractorsRef.current.keys()) {
        completedMessagesRef.current.add(activeMessageId);
      }
      extractorsRef.current.clear();
      for (const streamingId of streamedMessagesRef.current) {
        completedMessagesRef.current.add(streamingId);
      }
      streamedMessagesRef.current.clear();
      const latest = latestProjectionRef.current;
      if (!latest) return;
      for (const item of latest.turnItems) {
        if (item.type === "assistant_message" && item.streaming) {
          completedMessagesRef.current.add(item.id);
        }
      }
    });
  }, [drivers, threadKey]);

  // Keep provider capability & title synced for this voice session.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors live thread metadata and audio-input capability into the external voice store
  useEffect(() => {
    const store = useVoiceModeStore.getState();
    if (!modelSelection || !providers) {
      store.patchSession(threadKey, { title });
      return;
    }
    const cap = resolveThreadAudioCapability({ modelSelection, providers });
    const routeLabel =
      cap.supported && (inputMode === "auto" || inputMode === "direct-audio")
        ? cap.providerLabel
        : "T3 STT";
    store.patchSession(threadKey, {
      title,
      directAudioSupported: cap.supported,
      inputRouteLabel: routeLabel,
    });
  }, [inputMode, modelSelection, providers, threadKey, title]);

  // Probe environment TTS capabilities once per environment while active.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes stock T3 environment speech keys and local TTS catalog once per connection
  useEffect(() => {
    const prepared = drivers.readConnection(threadRef.environmentId);
    if (!prepared) return;
    const abort = new AbortController();
    void Promise.all([
      runEnvironmentSpeech(getCloudSpeechKeys(prepared), { signal: abort.signal }).catch(
        () => null,
      ),
      runEnvironmentSpeech(getSpeechSynthesisModels(prepared, "local"), {
        signal: abort.signal,
      }).catch(() => null),
    ]).then(([keys, localCatalog]) => {
      if (abort.signal.aborted) return;
      const elevenLabsKeyAvailable = keys?.elevenlabs === true;
      drivers.narrationQueue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable,
        localCatalog,
      });
    });
    return () => abort.abort();
  }, [drivers, threadRef.environmentId]);

  // Observe live streaming assistant messages, pending requests, and delegated subagents.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives imperative streaming TTS queue and proactive alerts from live thread projections
  useEffect(() => {
    if (!projection) return;

    const assistantItems = projection.turnItems.filter(
      (item): item is Extract<typeof item, { readonly type: "assistant_message" }> =>
        item.type === "assistant_message",
    );

    // First hydration: snapshot existing items & join watermark so older history loaded on scroll-up never speaks.
    if (!initializedRef.current) {
      initializedRef.current = true;
      let maxOrdinal = -1;
      let maxTimestampMs = 0;
      for (const item of projection.turnItems) {
        if (typeof item.ordinal === "number" && item.ordinal > maxOrdinal) {
          maxOrdinal = item.ordinal;
        }
        const ts = turnItemTimestampMs(item);
        if (ts > maxTimestampMs) maxTimestampMs = ts;
      }
      joinMaxOrdinalRef.current = maxOrdinal;
      joinMaxTimestampMsRef.current = maxTimestampMs;
      for (const item of assistantItems) {
        if (!item.streaming) {
          completedMessagesRef.current.add(item.id);
        } else {
          streamedMessagesRef.current.add(item.id);
        }
      }
      let maxRequestMs = 0;
      for (const req of projection.runtimeRequests) {
        seenRequestsRef.current.add(req.id);
        const reqTs = timestampEpochMs((req as { readonly createdAt?: unknown }).createdAt);
        if (reqTs > maxRequestMs) maxRequestMs = reqTs;
      }
      joinMaxRequestTimeMsRef.current = maxRequestMs;
      for (const sub of projection.subagents) {
        subagentStatusesRef.current.set(sub.id, sub.status);
      }
      return;
    }

    const store = useVoiceModeStore.getState();
    const currentSession = store.sessions[threadKey];
    if (!currentSession) return;

    const isRunActive = projection.runs.some((run) => RUNNING_STATUSES.has(run.status));
    const pendingRequests = projection.runtimeRequests.filter((req) => req.status === "pending");

    // 1. Stream spoken sentences from live assistant messages (never older paged-in history).
    for (const item of assistantItems) {
      if (completedMessagesRef.current.has(item.id)) continue;
      if (item.streaming) {
        streamedMessagesRef.current.add(item.id);
      } else if (!streamedMessagesRef.current.has(item.id)) {
        const hasOrdinalWatermark =
          joinMaxOrdinalRef.current >= 0 && typeof item.ordinal === "number";
        const itemTs = turnItemTimestampMs(item);
        const isOlderHistory = hasOrdinalWatermark
          ? item.ordinal <= joinMaxOrdinalRef.current
          : joinMaxTimestampMsRef.current > 0 &&
            itemTs > 0 &&
            itemTs <= joinMaxTimestampMsRef.current;
        if (isOlderHistory) {
          completedMessagesRef.current.add(item.id);
          continue;
        }
      }

      let extractor = extractorsRef.current.get(item.id);
      if (!extractor) {
        extractor = new StreamingSentenceExtractor({ skipCodeBlocks: true });
        extractorsRef.current.set(item.id, extractor);
      }

      const chunks = item.streaming ? extractor.push(item.text) : extractor.flush(item.text);
      for (const sentence of chunks) {
        drivers.narrationQueue.enqueue({
          threadKey,
          threadTitle: title,
          environmentId: threadRef.environmentId,
          text: sentence,
        });
      }

      if (!item.streaming) {
        completedMessagesRef.current.add(item.id);
        streamedMessagesRef.current.delete(item.id);
        extractorsRef.current.delete(item.id);
      }
    }

    // 2. Proactively announce newly arrived pending questions or approvals.
    if (store.settings.proactiveAnnouncements) {
      for (const req of pendingRequests) {
        if (seenRequestsRef.current.has(req.id)) continue;
        seenRequestsRef.current.add(req.id);
        const reqTs = timestampEpochMs((req as { readonly createdAt?: unknown }).createdAt);
        if (
          joinMaxRequestTimeMsRef.current > 0 &&
          reqTs > 0 &&
          reqTs <= joinMaxRequestTimeMsRef.current
        ) {
          continue;
        }
        if (store.settings.speakerChimes && !store.speakerMuted && !currentSession.muted) {
          drivers.playChime("alert");
        }
        const prompt =
          req.kind === "user_input"
            ? m(msg("I have a question waiting for your answer on screen."))
            : m(msg("Waiting for your approval to continue."));
        drivers.narrationQueue.enqueue({
          threadKey,
          threadTitle: title,
          environmentId: threadRef.environmentId,
          text: prompt,
          priority: "high",
          announceSpeaker: true,
        });
      }

      // 3. Proactively announce delegated child tasks completing or failing.
      for (const sub of projection.subagents) {
        const previous = subagentStatusesRef.current.get(sub.id);
        subagentStatusesRef.current.set(sub.id, sub.status);
        const wasWorking = previous === "running" || previous === "pending";
        if (wasWorking && (sub.status === "completed" || sub.status === "failed")) {
          const taskLabel = (sub.title || m(msg("Background task"))).slice(0, 56);
          if (store.settings.speakerChimes && !store.speakerMuted && !currentSession.muted) {
            drivers.playChime("ready");
          }
          drivers.narrationQueue.enqueue({
            threadKey,
            threadTitle: title,
            environmentId: threadRef.environmentId,
            text:
              sub.status === "completed"
                ? m(msg`${{ taskLabel }} finished.`)
                : m(msg`${{ taskLabel }} ran into an error.`),
            announceSpeaker: true,
          });
        }
      }
    }

    // 4. Sync session phase cleanly.
    if (store.speakingThreadKey === threadKey) {
      store.patchSession(threadKey, { phase: "speaking" });
    } else if (pendingRequests.length > 0) {
      store.patchSession(threadKey, { phase: "needs-input" });
    } else if (isRunActive) {
      if (currentSession.phase !== "sending" && currentSession.phase !== "capturing") {
        store.patchSession(threadKey, { phase: "thinking" });
      }
    } else if (currentSession.phase !== "sending" && currentSession.phase !== "capturing") {
      store.patchSession(threadKey, {
        phase: store.micTargetKey === threadKey ? "listening" : "watching",
      });
    }
  }, [drivers, projection, threadKey, threadRef.environmentId, title]);

  // Stop any queued/playing speech for this thread if muted or unmounted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- halts audio stream when this thread is muted or leaves voice mode
  useEffect(() => {
    if (session.muted) {
      drivers.narrationQueue.stopThread(threadKey);
    }
  }, [drivers, session.muted, threadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up active speech for this thread on leave
  useEffect(
    () => () => {
      drivers.narrationQueue.stopThread(threadKey);
    },
    [drivers, threadKey],
  );

  return null;
}

/**
 * Mounted once at the root `_chat` layout so Voice Mode stays continuously live across
 * thread switches, multi-thread calls, and background completions.
 */
export function VoiceModeRuntime(
  props: {
    readonly paused?: boolean;
    readonly drivers?: Partial<VoiceRuntimeDrivers>;
  } = {},
) {
  const drivers: VoiceRuntimeDrivers = props.drivers
    ? { ...DEFAULT_RUNTIME_DRIVERS, ...props.drivers }
    : DEFAULT_RUNTIME_DRIVERS;
  const driversRef = useRef<VoiceRuntimeDrivers>(DEFAULT_RUNTIME_DRIVERS);

  const sessionOrder = useVoiceModeStore((s) => s.sessionOrder);
  const sessions = useVoiceModeStore((s) => s.sessions);
  const micTargetKey = useVoiceModeStore((s) => s.micTargetKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const captureMode = useVoiceModeStore((s) => s.settings.captureMode);

  const providersByEnv = useEnvironmentProviders();
  const liveSpeechDestination = useVoiceTranscriptionDestination();
  const micTargetSession = micTargetKey ? sessions[micTargetKey] : undefined;
  const liveTargetShell = useThreadShell(micTargetSession?.threadRef ?? null);
  const targetShell =
    micTargetSession && drivers.readShell
      ? drivers.readShell(micTargetSession.threadRef)
      : liveTargetShell;
  const speechDestination = drivers.readTranscriptionDestination
    ? drivers.readTranscriptionDestination()
    : liveSpeechDestination;

  const providersRef = useRef(providersByEnv);
  const targetShellRef = useRef(targetShell);
  const speechDestRef = useRef(speechDestination);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative mic callback refs synchronized with live atoms
  useEffect(() => {
    driversRef.current = drivers;
    providersRef.current = providersByEnv;
    targetShellRef.current = targetShell;
    speechDestRef.current = speechDestination;
  }, [drivers, providersByEnv, targetShell, speechDestination]);

  const micRef = useRef<Pick<VoiceMicCapture, "start" | "stop" | "flushPushToTalk"> | null>(null);
  const utteranceTargetKeyRef = useRef<string | null>(null);
  const pendingUtterancesRef = useRef<
    Array<{ readonly utterance: CapturedVoiceUtterance; readonly targetKey: string }>
  >([]);
  const activeDispatchRef = useRef<{
    readonly threadKey: string;
    readonly abort: AbortController;
  } | null>(null);
  const drainingRef = useRef(false);
  const activeCount = sessionOrder.length;
  const shouldCaptureMic =
    activeCount > 0 && !micMuted && micTargetKey !== null && props.paused !== true;

  // Cancel queued or in-flight dispatches ONLY for threads the user explicitly left.
  // Muting the mic stops capture only and never aborts a finished utterance.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts pending voice uploads only when the user leaves that thread's call
  useEffect(() => {
    pendingUtterancesRef.current = pendingUtterancesRef.current.filter(
      (entry) => entry.targetKey in sessions,
    );
    const active = activeDispatchRef.current;
    if (active && !(active.threadKey in sessions)) {
      active.abort.abort();
      activeDispatchRef.current = null;
    }
  }, [sessions]);

  // Abort everything on full runtime unmount.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up pending voice dispatches on unmount
  useEffect(
    () => () => {
      pendingUtterancesRef.current = [];
      activeDispatchRef.current?.abort.abort();
      activeDispatchRef.current = null;
    },
    [],
  );

  // Immediately stop narration when global speaker mute is turned on or all calls end.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops audio output immediately on global speaker mute or call end
  useEffect(() => {
    if (speakerMuted || activeCount === 0) {
      driversRef.current.narrationQueue.stopAll();
    }
  }, [speakerMuted, activeCount]);

  // Flush push-to-talk immediately on release.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes buffered PTT audio when user releases push-to-talk
  useEffect(() => {
    if (captureMode === "push-to-talk" && !pttActive) {
      micRef.current?.flushPushToTalk();
    }
  }, [captureMode, pttActive]);

  // Own the single continuous microphone stream while >=1 voice thread is active and unmuted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages Web Audio microphone capture lifecycle for active voice sessions
  useEffect(() => {
    if (!shouldCaptureMic) {
      micRef.current?.stop();
      micRef.current = null;
      utteranceTargetKeyRef.current = null;
      useVoiceModeStore.getState().setMicState({
        micPhase: activeDispatchRef.current ? "processing" : "idle",
        micLevel: 0,
      });
      return;
    }

    const drainUtteranceQueue = async () => {
      if (drainingRef.current) return;
      drainingRef.current = true;
      try {
        while (pendingUtterancesRef.current.length > 0) {
          const next = pendingUtterancesRef.current.shift()!;
          const store = useVoiceModeStore.getState();
          const targetSession = store.sessions[next.targetKey];
          if (!targetSession) continue;

          const abort = new AbortController();
          activeDispatchRef.current = { threadKey: targetSession.threadKey, abort };

          store.setMicState({
            micPhase: "processing",
            micError: null,
            liveTranscript: m(msg("Sending…")),
          });
          store.patchSession(targetSession.threadKey, { phase: "sending", lastError: null });

          try {
            const shell =
              driversRef.current.getShell(targetSession.threadRef) ?? targetShellRef.current;
            const providers = driversRef.current.readProviders
              ? driversRef.current.readProviders(targetSession.threadRef.environmentId)
              : providersRef.current.get(targetSession.threadRef.environmentId);
            const dest = speechDestRef.current;
            const result = await driversRef.current.dispatchUtterance(next.utterance, {
              threadRef: targetSession.threadRef,
              modelSelection: shell?.modelSelection,
              runtimeMode: shell?.runtimeMode,
              threadRunning: threadRuntimeIsActive(shell?.runtime),
              providers,
              inputMode: store.settings.inputMode,
              conciseVoiceHint: store.settings.conciseVoiceHint,
              ...(dest.cloudProvider ? { cloudSpeechProvider: dest.cloudProvider } : {}),
              ...(dest.cloudModel ? { cloudSpeechModel: dest.cloudModel } : {}),
              onStatus: (status) => {
                if (!abort.signal.aborted) {
                  useVoiceModeStore.getState().setMicState({ liveTranscript: status });
                }
              },
              signal: abort.signal,
            });

            if (abort.signal.aborted) continue;
            const latestStore = useVoiceModeStore.getState();
            const postMicPhase = latestStore.micMuted ? "idle" : "listening";
            if (result) {
              latestStore.patchSession(targetSession.threadKey, {
                phase: "thinking",
                inputRouteLabel: result.routeLabel,
                lastError: null,
              });
              latestStore.setMicState({
                micPhase: postMicPhase,
                liveTranscript: result.transcript ?? "",
                micError: null,
              });
            } else {
              latestStore.patchSession(targetSession.threadKey, {
                phase:
                  latestStore.micTargetKey === targetSession.threadKey ? "listening" : "watching",
              });
              latestStore.setMicState({
                micPhase: postMicPhase,
                liveTranscript: "",
              });
            }
          } catch (error) {
            if (abort.signal.aborted) continue;
            const message =
              error instanceof Error ? error.message : m(msg("Could not send voice message."));
            const latestStore = useVoiceModeStore.getState();
            latestStore.patchSession(targetSession.threadKey, {
              phase: "error",
              lastError: message,
            });
            latestStore.setMicState({
              micPhase: latestStore.micMuted ? "idle" : "listening",
              micError: message,
              liveTranscript: "",
            });
          } finally {
            if (activeDispatchRef.current?.abort === abort) {
              activeDispatchRef.current = null;
            }
          }
        }
      } finally {
        drainingRef.current = false;
      }
    };

    const capture = driversRef.current.createMicCapture({
      getCaptureMode: () => useVoiceModeStore.getState().settings.captureMode,
      isPttPressed: () => useVoiceModeStore.getState().pttActive,
      getSensitivity: () => useVoiceModeStore.getState().settings.vadSensitivity,
      getSilenceMs: () => useVoiceModeStore.getState().settings.silenceMs,
      isAgentSpeaking: () => driversRef.current.narrationQueue.isSpeaking(),
      isBargeInEnabled: () => useVoiceModeStore.getState().settings.bargeInEnabled,
      onLevel: (level) => {
        useVoiceModeStore.getState().setMicState({ micLevel: level });
      },
      onSpeechStart: (bargeIn) => {
        const store = useVoiceModeStore.getState();
        utteranceTargetKeyRef.current = store.micTargetKey;
        if (bargeIn && store.settings.bargeInEnabled) {
          driversRef.current.narrationQueue.stopAll();
        }
        store.setMicState({
          micPhase: "speech-detected",
          micError: null,
          liveTranscript: m(msg("Listening…")),
        });
        if (store.micTargetKey) {
          store.patchSession(store.micTargetKey, { phase: "capturing" });
        }
      },
      onUtterance: (utterance) => {
        const store = useVoiceModeStore.getState();
        const targetKey = utteranceTargetKeyRef.current ?? store.micTargetKey;
        utteranceTargetKeyRef.current = null;
        if (!targetKey) return;
        pendingUtterancesRef.current.push({ utterance, targetKey });
        void drainUtteranceQueue();
      },
      onError: (message) => {
        useVoiceModeStore.getState().setMicState({
          micPhase: "error",
          micError: message,
        });
      },
      onReady: () => {
        useVoiceModeStore.getState().setMicState({
          micPhase: activeDispatchRef.current ? "processing" : "listening",
          micError: null,
        });
      },
    });

    micRef.current = capture;
    useVoiceModeStore.getState().setMicState({
      micPhase: activeDispatchRef.current ? "processing" : "starting",
      micError: null,
    });
    void capture.start();

    return () => {
      capture.stop();
      if (micRef.current === capture) micRef.current = null;
    };
  }, [shouldCaptureMic]);

  // Global Voice Mode keyboard shortcuts while at least one call is active.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers window keydown listener while voice calls are active
  useEffect(() => {
    if (activeCount === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        if (event.shiftKey) {
          useVoiceModeStore.getState().toggleSpeakerMuted();
        } else {
          useVoiceModeStore.getState().toggleMicMuted();
        }
        return;
      }
      if (event.key === "Escape" && driversRef.current.narrationQueue.isSpeaking()) {
        driversRef.current.narrationQueue.stopAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeCount]);

  if (activeCount === 0) return null;

  return (
    <>
      {sessionOrder.map((key) => {
        const session = sessions[key];
        return session ? (
          <VoiceThreadWatcher key={key} session={session} drivers={drivers} />
        ) : null;
      })}
    </>
  );
}
