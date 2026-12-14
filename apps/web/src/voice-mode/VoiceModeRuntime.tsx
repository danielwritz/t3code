// Fork-only: headless runtime that drives live multi-thread Voice Mode —
// keeps thread streams mounted for every active voice thread, extracts streaming sentences
// into the low-latency TTS queue, speaks proactive updates (delegated tasks & questions),
// runs hands-free VAD / Push-to-Talk mic capture, and handles barge-in + mute shortcuts.
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { getCloudSpeechKeys, getSpeechSynthesisModels } from "@t3tools/client-runtime/voice-input";
import { useEffect, useRef } from "react";
import * as Option from "effect/Option";
import { msg } from "gt-react";

import { m } from "../i18n/messages";

import { useEnvironmentProviders } from "../state/environments";
import { useThreadShell } from "../state/entities";
import { readPreparedConnection } from "../state/session";
import { useEnvironmentThread } from "../state/threads";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { useVoiceTranscriptionDestination } from "../speech/useEnvironmentSpeechInput";
import { resolveThreadAudioCapability } from "./voiceDirectAudio";
import { VoiceMicCapture, type CapturedVoiceUtterance } from "./voiceMicCapture";
import { useVoiceModeStore, type VoiceThreadSession } from "./voiceModeStore";
import { playSoftVoiceChime, voiceNarrationQueue } from "./voiceNarrationQueue";
import { StreamingSentenceExtractor } from "./voiceTextFormatter";
import { dispatchVoiceUtterance } from "./voiceTurnDispatch";

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

function VoiceThreadWatcher({ session }: { readonly session: VoiceThreadSession }) {
  const { threadKey, threadRef } = session;
  const threadState = useEnvironmentThread(threadRef.environmentId, threadRef.threadId);
  const shell = useThreadShell(threadRef);
  const providersByEnv = useEnvironmentProviders();
  const providers = providersByEnv.get(threadRef.environmentId);

  const initializedRef = useRef(false);
  const completedMessagesRef = useRef<Set<string>>(new Set());
  const extractorsRef = useRef<Map<string, StreamingSentenceExtractor>>(new Map());
  const seenRequestsRef = useRef<Set<string>>(new Set());
  const subagentStatusesRef = useRef<Map<string, string>>(new Map());

  const projection = Option.getOrUndefined(threadState.data);
  const title = projection?.thread.title || shell?.title || session.title;
  const modelSelection = projection?.thread.modelSelection ?? shell?.modelSelection;
  const inputMode = useVoiceModeStore((s) => s.settings.inputMode);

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
    const prepared = readPreparedConnection(threadRef.environmentId);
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
      const localModelInstalled =
        localCatalog?.models.some((model) => model.install?.state === "installed") === true;
      voiceNarrationQueue.setEnvironmentCapabilities({
        elevenLabsKeyAvailable,
        localModelInstalled,
      });
    });
    return () => abort.abort();
  }, [threadRef.environmentId]);

  // Observe live streaming assistant messages, pending requests, and delegated subagents.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives imperative streaming TTS queue and proactive alerts from live thread projections
  useEffect(() => {
    if (!projection) return;

    const assistantItems = projection.turnItems.filter(
      (item): item is Extract<typeof item, { readonly type: "assistant_message" }> =>
        item.type === "assistant_message",
    );

    // First hydration: snapshot existing items so joining Voice Mode never replays old history.
    if (!initializedRef.current) {
      initializedRef.current = true;
      for (const item of assistantItems) {
        if (!item.streaming) {
          completedMessagesRef.current.add(item.id);
        }
      }
      for (const req of projection.runtimeRequests) {
        seenRequestsRef.current.add(req.id);
      }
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

    // 1. Stream spoken sentences from live assistant messages.
    for (const item of assistantItems) {
      if (completedMessagesRef.current.has(item.id)) continue;
      let extractor = extractorsRef.current.get(item.id);
      if (!extractor) {
        extractor = new StreamingSentenceExtractor({ skipCodeBlocks: true });
        extractorsRef.current.set(item.id, extractor);
      }

      const chunks = item.streaming ? extractor.push(item.text) : extractor.flush(item.text);
      for (const sentence of chunks) {
        voiceNarrationQueue.enqueue({
          threadKey,
          threadTitle: title,
          environmentId: threadRef.environmentId,
          text: sentence,
        });
      }

      if (!item.streaming) {
        completedMessagesRef.current.add(item.id);
        extractorsRef.current.delete(item.id);
      }
    }

    // 2. Proactively announce newly arrived pending questions or approvals.
    if (store.settings.proactiveAnnouncements) {
      for (const req of pendingRequests) {
        if (seenRequestsRef.current.has(req.id)) continue;
        seenRequestsRef.current.add(req.id);
        if (store.settings.speakerChimes && !store.speakerMuted && !currentSession.muted) {
          playSoftVoiceChime("alert");
        }
        const prompt =
          req.kind === "user_input"
            ? "I have a question waiting for your answer."
            : "Waiting for your approval to continue.";
        voiceNarrationQueue.enqueue({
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
            playSoftVoiceChime("ready");
          }
          voiceNarrationQueue.enqueue({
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
  }, [projection, threadKey, threadRef.environmentId, title]);

  // Stop any queued/playing speech for this thread if muted or unmounted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- halts audio stream when this thread is muted or leaves voice mode
  useEffect(() => {
    if (session.muted) {
      voiceNarrationQueue.stopThread(threadKey);
    }
  }, [session.muted, threadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up active speech for this thread on leave
  useEffect(
    () => () => {
      voiceNarrationQueue.stopThread(threadKey);
    },
    [threadKey],
  );

  return null;
}

/**
 * Mounted once at the root `_chat` layout so Voice Mode stays continuously live across
 * thread switches, multi-thread calls, and background completions.
 */
export function VoiceModeRuntime() {
  const sessionOrder = useVoiceModeStore((s) => s.sessionOrder);
  const sessions = useVoiceModeStore((s) => s.sessions);
  const micTargetKey = useVoiceModeStore((s) => s.micTargetKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const captureMode = useVoiceModeStore((s) => s.settings.captureMode);

  const providersByEnv = useEnvironmentProviders();
  const speechDestination = useVoiceTranscriptionDestination();
  const micTargetSession = micTargetKey ? sessions[micTargetKey] : undefined;
  const targetShell = useThreadShell(micTargetSession?.threadRef ?? null);

  const providersRef = useRef(providersByEnv);
  const targetShellRef = useRef(targetShell);
  const speechDestRef = useRef(speechDestination);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative mic callback refs synchronized with live atoms
  useEffect(() => {
    providersRef.current = providersByEnv;
    targetShellRef.current = targetShell;
    speechDestRef.current = speechDestination;
  }, [providersByEnv, targetShell, speechDestination]);

  const micRef = useRef<VoiceMicCapture | null>(null);
  const dispatchAbortRef = useRef<AbortController | null>(null);
  const activeCount = sessionOrder.length;
  const shouldCaptureMic = activeCount > 0 && !micMuted && micTargetKey !== null;

  // Immediately stop narration when global speaker mute is turned on or all calls end.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops audio output immediately on global speaker mute or call end
  useEffect(() => {
    if (speakerMuted || activeCount === 0) {
      voiceNarrationQueue.stopAll();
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
      useVoiceModeStore.getState().setMicState({
        micPhase: "idle",
        micLevel: 0,
      });
      return;
    }

    const handleUtterance = async (utterance: CapturedVoiceUtterance) => {
      const store = useVoiceModeStore.getState();
      const targetKey = store.micTargetKey;
      const targetSession = targetKey ? store.sessions[targetKey] : undefined;
      if (!targetSession) return;

      dispatchAbortRef.current?.abort();
      const abort = new AbortController();
      dispatchAbortRef.current = abort;

      store.setMicState({
        micPhase: "processing",
        micError: null,
        liveTranscript: "Sending…",
      });
      store.patchSession(targetSession.threadKey, { phase: "sending", lastError: null });

      try {
        const shell = targetShellRef.current;
        const providers = providersRef.current.get(targetSession.threadRef.environmentId);
        const dest = speechDestRef.current;
        const result = await dispatchVoiceUtterance(utterance, {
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

        if (abort.signal.aborted) return;
        if (result) {
          useVoiceModeStore.getState().patchSession(targetSession.threadKey, {
            phase: "thinking",
            inputRouteLabel: result.routeLabel,
            lastError: null,
          });
          useVoiceModeStore.getState().setMicState({
            micPhase: "listening",
            liveTranscript: result.transcript ?? "",
            micError: null,
          });
        } else {
          useVoiceModeStore.getState().patchSession(targetSession.threadKey, {
            phase: "listening",
          });
          useVoiceModeStore.getState().setMicState({
            micPhase: "listening",
            liveTranscript: "",
          });
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Could not send voice message.";
        useVoiceModeStore.getState().patchSession(targetSession.threadKey, {
          phase: "error",
          lastError: message,
        });
        useVoiceModeStore.getState().setMicState({
          micPhase: "listening",
          micError: message,
          liveTranscript: "",
        });
      }
    };

    const capture = new VoiceMicCapture({
      getCaptureMode: () => useVoiceModeStore.getState().settings.captureMode,
      isPttPressed: () => useVoiceModeStore.getState().pttActive,
      getSensitivity: () => useVoiceModeStore.getState().settings.vadSensitivity,
      getSilenceMs: () => useVoiceModeStore.getState().settings.silenceMs,
      isAgentSpeaking: () => voiceNarrationQueue.isSpeaking(),
      isBargeInEnabled: () => useVoiceModeStore.getState().settings.bargeInEnabled,
      onLevel: (level) => {
        useVoiceModeStore.getState().setMicState({ micLevel: level });
      },
      onSpeechStart: (bargeIn) => {
        const store = useVoiceModeStore.getState();
        if (bargeIn && store.settings.bargeInEnabled) {
          voiceNarrationQueue.stopAll();
        }
        store.setMicState({
          micPhase: "speech-detected",
          micError: null,
          liveTranscript: "Listening…",
        });
        if (store.micTargetKey) {
          store.patchSession(store.micTargetKey, { phase: "capturing" });
        }
      },
      onUtterance: (utterance) => {
        void handleUtterance(utterance);
      },
      onError: (message) => {
        useVoiceModeStore.getState().setMicState({
          micPhase: "error",
          micError: message,
        });
      },
      onReady: () => {
        useVoiceModeStore.getState().setMicState({
          micPhase: "listening",
          micError: null,
        });
      },
    });

    micRef.current = capture;
    useVoiceModeStore.getState().setMicState({ micPhase: "starting", micError: null });
    void capture.start();

    return () => {
      dispatchAbortRef.current?.abort();
      dispatchAbortRef.current = null;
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
      if (event.key === "Escape" && voiceNarrationQueue.isSpeaking()) {
        voiceNarrationQueue.stopAll();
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
        return session ? <VoiceThreadWatcher key={key} session={session} /> : null;
      })}
    </>
  );
}
