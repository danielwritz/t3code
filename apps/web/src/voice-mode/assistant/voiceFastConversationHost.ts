// Fork-only: the app's real ports for the fast conversation: the server's converse endpoint,
// the voice status read, and the narration queue as the single playback owner.
import {
  converseEnvironmentVoice,
  setEnvironmentVoiceSession,
} from "@t3tools/client-runtime/voice-input";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { randomUUID } from "../../lib/utils";
import { bindVoiceThreadStatus } from "../../rpc/voiceThreadStatus";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { readEnvironmentThreadGroupsEnabled, readThreadShell } from "../../state/entities";
import { readPreparedConnection } from "../../state/session";
import {
  recordConverse,
  traceCall,
  traceHelperActions,
  traceTiming,
} from "../recording/evaluation";
import { useVoiceModeStore } from "../voiceModeStore";
import type { NarrationLineEnd, VoiceNarrationQueue } from "../voiceNarrationQueue";
import type { CallHelperGoBackResult, CallHelperWorkAction } from "./callHelper/callHelper";
import { appCallHelperHost } from "./callHelper/callHelperHost";
import { createFastConversation } from "./voiceFastConversation";
import { createNarrationSpeaker } from "./voiceNarrationSpeaker";
import { withScreenSightConverse } from "../screenSight/screenSightApp";
import { withCurrentGroup } from "./voiceStatusPort";

/** Records quiet orb cues for confirmed Call Helper start/send actions on an active call. */
export function recordHelperActionCues(
  callId: string,
  work: ReadonlyArray<CallHelperWorkAction>,
): void {
  if (work.length === 0) return;
  const store = useVoiceModeStore.getState();
  const session = store.sessions[callId];
  if (!session) return;
  const { environmentId } = session.threadRef;
  for (const action of work) {
    const threadRef = action.threadId
      ? scopeThreadRef(environmentId, action.threadId as ThreadId)
      : undefined;
    const cueId = store.recordHelperActionCue({
      kind: action.kind,
      title: action.title,
      callKey: callId,
      ...(threadRef ? { threadRef } : {}),
    });
    if (cueId !== null && !threadRef && action.threadIdReady) {
      void action.threadIdReady.then(
        (threadId) => {
          const current = useVoiceModeStore.getState();
          if (!threadId || !(callId in current.sessions)) return;
          current.attachHelperActionCueThread(
            cueId,
            scopeThreadRef(environmentId, threadId as ThreadId),
          );
        },
        () => {
          useVoiceModeStore.getState().clearHelperActionCue(cueId);
        },
      );
    }
  }
}

export function createAppFastConversation(
  queue: Pick<VoiceNarrationQueue, "enqueue" | "stopThread" | "onStop"> &
    Partial<Pick<VoiceNarrationQueue, "onLineEnd">>,
  openThread: (ref: ScopedThreadRef) => void = () => {},
  goBack?: () => CallHelperGoBackResult,
) {
  // Helper news, retries and other calls share this port. Only the live spoken turn owns a burst.
  let spoken: { callId: string; words: string } | undefined;
  const fast = createFastConversation({
    callHelper: appCallHelperHost(openThread, goBack),
    secondLook: () => useVoiceModeStore.getState().settings.secondLook,
    converse: withScreenSightConverse(
      recordConverse((environmentId, payload, signal) => {
        const prepared = readPreparedConnection(environmentId as EnvironmentId);
        if (!prepared) return Promise.reject(new Error("Environment is disconnected."));
        return runEnvironmentSpeech(
          converseEnvironmentVoice(prepared, payload, () => !signal.aborted),
          { signal },
        );
      }),
      (environmentId, callId, utterance) =>
        spoken?.callId === callId &&
        spoken.words === utterance.trim() &&
        readPreparedConnection(environmentId as EnvironmentId)?.descriptor?.capabilities
          .voiceCallHelperVision === 1,
    ),
    setSession: async (environmentId, payload) => {
      const prepared = readPreparedConnection(environmentId as EnvironmentId);
      if (!prepared) return;
      await runEnvironmentSpeech(setEnvironmentVoiceSession(prepared, payload));
    },
    bindStatus: (id) => {
      const environmentId = id as EnvironmentId;
      return withCurrentGroup(bindVoiceThreadStatus(environmentId), (threadId) =>
        readEnvironmentThreadGroupsEnabled(environmentId)
          ? (readThreadShell(scopeThreadRef(environmentId, threadId as ThreadId))?.group?.id ??
            null)
          : null,
      );
    },
    speaker: createNarrationSpeaker({
      queue,
      resolveCall: (callId) => {
        const session = useVoiceModeStore.getState().sessions[callId];
        return session
          ? {
              threadKey: callId,
              threadTitle: session.title,
              environmentId: session.threadRef.environmentId,
            }
          : null;
      },
    }),
    newId: randomUUID,
    onUsage: (callId, usage) =>
      useVoiceModeStore.getState().patchSession(callId, { fastUsage: usage }),
    onFirstPhrase: (callId) => traceCall(callId, "first-output"),
    onError: (callId, message) => traceCall(callId, "helper-error", undefined, message),
    onTiming: traceTiming,
    onHelperActions: (callId, tags, work) => {
      traceHelperActions(callId, tags);
      recordHelperActionCues(callId, work);
    },
  });
  const offLineEnd = queue.onLineEnd?.((line: NarrationLineEnd) => {
    if (line.speaker === "thread") {
      fast.recordThreadSpeech(line.threadKey, {
        text: line.text,
        threadTitle: line.threadTitle,
        interrupted: line.interrupted,
        playedChars: line.playedChars,
      });
    }
  });
  return {
    ...fast,
    async converse(callId: string, transcript: string) {
      const turn = { callId, words: transcript.trim() };
      spoken = turn;
      try {
        return await fast.converse(callId, transcript);
      } finally {
        if (spoken === turn) spoken = undefined;
      }
    },
    dispose(): void {
      offLineEnd?.();
      fast.dispose();
    },
  };
}
