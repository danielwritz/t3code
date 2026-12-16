import type { NarrationItem, VoiceNarrationQueue } from "../voiceNarrationQueue";
import { useVoiceModeStore } from "../voiceModeStore";
import type { VoiceSpeakerPort } from "./voiceCallRuntime";

type CallVoice = Pick<NarrationItem, "threadKey" | "threadTitle" | "environmentId">;

/**
 * Maps the call runtime's speaker port onto the existing narration queue, which stays the single
 * playback owner. `resolveCall` is the trusted host's callId → voice session mapping.
 */
export function createNarrationSpeaker(input: {
  readonly queue: Pick<VoiceNarrationQueue, "enqueue" | "stopThread" | "onStop">;
  readonly resolveCall: (callId: string) => CallVoice | null;
}): VoiceSpeakerPort {
  return {
    speak: (callId, text, signal) =>
      new Promise<void>((resolve, reject) => {
        const voice = input.resolveCall(callId);
        if (signal.aborted) {
          resolve();
          return;
        }
        if (!voice || !input.queue.enqueue({ ...voice, text, kind: "reply", speaker: "helper" })) {
          reject(new Error("Voice playback is unavailable for this call."));
          return;
        }
        let started = false;
        const finish = () => {
          offStop();
          offStore();
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const offStop = input.queue.onStop((stopped) => {
          if (stopped === null || stopped === voice.threadKey) finish();
        });
        // The queue exposes no per-line completion; a line is done once its thread stops speaking.
        // If the user is talking, the queue requeued the line (`userIsTalking`): wait for it to restart.
        const offStore = useVoiceModeStore.subscribe((state) => {
          if (state.speakingThreadKey === voice.threadKey) {
            started = true;
          } else if (started) {
            started = false;
            if (state.micPhase !== "speech-detected" && !state.stitchPending) finish();
          }
        });
        signal.addEventListener("abort", finish, { once: true });
      }),
    stop: (callId) => {
      const voice = input.resolveCall(callId);
      if (voice) input.queue.stopThread(voice.threadKey);
    },
  };
}
