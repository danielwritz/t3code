import type { NarrationLane } from "../recording/types";
import type { NarrationItem, VoiceNarrationQueue } from "../voiceNarrationQueue";
import { useVoiceModeStore } from "../voiceModeStore";
import type { VoiceSpeakerPort } from "./voiceCallRuntime";

type CallVoice = Pick<NarrationItem, "threadKey" | "threadTitle" | "environmentId">;

interface NarrationSpeaker extends VoiceSpeakerPort {
  speak(
    callId: string,
    text: string,
    signal: AbortSignal,
    onProgress?: (spokenChars: number) => void,
    priority?: NarrationLane,
  ): Promise<void>;
}

/**
 * Maps the call runtime's speaker port onto the existing narration queue, which stays the single
 * playback owner. `resolveCall` is the trusted host's callId → voice session mapping.
 */
export function createNarrationSpeaker(input: {
  readonly queue: Pick<VoiceNarrationQueue, "enqueue" | "stopThread" | "onStop"> &
    Partial<Pick<VoiceNarrationQueue, "onLineEnd">>;
  readonly resolveCall: (callId: string) => CallVoice | null;
}): NarrationSpeaker {
  return {
    speak: (callId, text, signal, onProgress, priority = "helper_reply") =>
      new Promise<void>((resolve, reject) => {
        const voice = input.resolveCall(callId);
        if (signal.aborted) {
          resolve();
          return;
        }
        if (!voice) {
          reject(new Error("Voice playback is unavailable for this call."));
          return;
        }
        let started = false;
        let offStore: (() => void) | undefined;
        const finish = () => {
          offStop();
          offStore?.();
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const offStop = input.queue.onStop((stopped) => {
          if (stopped === null || stopped === voice.threadKey) finish();
        });
        signal.addEventListener("abort", finish, { once: true });
        const accepted = input.queue.enqueue({
          ...voice,
          text,
          kind: "reply",
          speaker: "helper",
          priority,
          ...(onProgress ? { onProgress } : {}),
          onSettled: (_interrupted, chars, failure) => {
            if (chars !== undefined) onProgress?.(chars);
            // The mic and Escape can stop the queue before the runtime aborts its turn.
            // Rejecting a normal stop would hold the result for replay on the next turn.
            if (failure && !signal.aborted) reject(failure);
            finish();
          },
        });
        if (!accepted) {
          reject(new Error("Voice playback is unavailable for this call."));
          finish();
          return;
        }
        // Older ports only expose speaking state. The real queue settles each line
        // separately, even when two consecutive lines belong to the same call.
        if (!input.queue.onLineEnd) {
          offStore = useVoiceModeStore.subscribe((state) => {
            if (state.speakingThreadKey === voice.threadKey) {
              started = true;
            } else if (started) {
              started = false;
              if (state.micPhase !== "speech-detected" && !state.stitchPending) finish();
            }
          });
        }
      }),
    stop: (callId) => {
      const voice = input.resolveCall(callId);
      if (voice) input.queue.stopThread(voice.threadKey);
    },
  };
}
