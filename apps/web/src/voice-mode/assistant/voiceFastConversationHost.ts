// Fork-only: the app's real ports for the fast conversation: the server's converse endpoint,
// the voice status read, and the narration queue as the single playback owner.
import {
  converseEnvironmentVoice,
  setEnvironmentVoiceSession,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts";

import { randomUUID } from "../../lib/utils";
import { bindVoiceThreadStatus } from "../../rpc/voiceThreadStatus";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { readPreparedConnection } from "../../state/session";
import { traceCall } from "../recording/evaluation";
import { useVoiceModeStore } from "../voiceModeStore";
import type { VoiceNarrationQueue } from "../voiceNarrationQueue";
import { createFastConversation } from "./voiceFastConversation";
import { createNarrationSpeaker } from "./voiceNarrationSpeaker";

export function createAppFastConversation(
  queue: Pick<VoiceNarrationQueue, "enqueue" | "stopThread" | "onStop">,
) {
  return createFastConversation({
    converse: (environmentId, payload, signal) => {
      const prepared = readPreparedConnection(environmentId as EnvironmentId);
      if (!prepared) return Promise.reject(new Error("Environment is disconnected."));
      return runEnvironmentSpeech(
        converseEnvironmentVoice(prepared, payload, () => !signal.aborted),
        { signal },
      );
    },
    setSession: async (environmentId, payload) => {
      const prepared = readPreparedConnection(environmentId as EnvironmentId);
      if (!prepared) return;
      await runEnvironmentSpeech(setEnvironmentVoiceSession(prepared, payload));
    },
    bindStatus: (environmentId) => bindVoiceThreadStatus(environmentId as EnvironmentId),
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
  });
}
