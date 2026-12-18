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
import type { VoiceNarrationQueue } from "../voiceNarrationQueue";
import { appCallHelperHost } from "./callHelper/callHelperHost";
import { createFastConversation } from "./voiceFastConversation";
import { createNarrationSpeaker } from "./voiceNarrationSpeaker";
import { withScreenSightConverse } from "../screenSight/screenSightApp";
import { withCurrentGroup } from "./voiceStatusPort";

export function createAppFastConversation(
  queue: Pick<VoiceNarrationQueue, "enqueue" | "stopThread" | "onStop">,
  openThread: (ref: ScopedThreadRef) => void = () => {},
) {
  return createFastConversation({
    callHelper: appCallHelperHost(openThread),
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
    onHelperActions: traceHelperActions,
  });
}
