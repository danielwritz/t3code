// Fork-only: turns captured 16 kHz voice audio into a live T3 thread turn via either
// Direct Provider Audio (Neon / Astra native audio attachments) or T3's built-in STT
// (Local streaming Whisper/Parakeet/Moonshine or Cloud ElevenLabs/OpenAI/OpenRouter/xAI).
import {
  getCloudSpeechKeys,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
} from "@t3tools/client-runtime/voice-input";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_RUNTIME_MODE,
  type CloudSpeechProvider,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { encodeSpeechPcm16 } from "@t3tools/shared/speech";

import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { newMessageId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { readPreparedConnection } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { DEFAULT_INTERACTION_MODE } from "../types";
import {
  encodePcmFloat32ToWavBlob,
  resolveThreadAudioCapability,
  uploadVoiceWavAttachment,
} from "./voiceDirectAudio";
import {
  buildVoiceTranscriptionOptions,
  getCachedSpeechStatus,
  invalidateCachedSpeechStatus,
  type LiveSpeechStreamHandle,
} from "./voiceLiveTranscriber";
import type { CapturedVoiceUtterance } from "./voiceMicCapture";
import type { VoiceInputMode } from "./voiceModeStore";

const CONCISE_VOICE_TEXT_HINT =
  "[Voice call: keep your reply concise, clear, and natural to hear spoken aloud.]";
const DIRECT_AUDIO_CONCISE_PROMPT =
  "Listen to the attached voice clip and reply concisely in clear spoken prose (avoid raw markdown tables or long code dumps unless asked).";
const DIRECT_AUDIO_PLAIN_PROMPT = "Listen to the attached voice clip and respond.";

export interface VoiceDispatchContext {
  readonly threadRef: ScopedThreadRef;
  readonly modelSelection: ModelSelection | null | undefined;
  readonly runtimeMode: RuntimeMode | null | undefined;
  readonly threadRunning: boolean;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly inputMode: VoiceInputMode;
  readonly conciseVoiceHint: boolean;
  readonly cloudSpeechProvider?: CloudSpeechProvider;
  readonly cloudSpeechModel?: string;
  /** Optional real-time WebSocket stream already fed with this utterance's audio. */
  readonly liveStream?: LiveSpeechStreamHandle | null;
  readonly onStatus?: (status: string) => void;
  readonly signal?: AbortSignal;
}

export interface VoiceDispatchResult {
  readonly route: "direct-audio" | "local-stt" | "cloud-stt";
  readonly transcript: string | null;
  readonly routeLabel: string;
}

const BATCH_TRANSCRIBE_TIMEOUT_MS = 45_000;

function combineTimeoutSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
  readonly didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("Voice transcription timed out."));
  }, timeoutMs);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
    didTimeout: () => timedOut,
  };
}

async function transcribeViaT3(input: {
  readonly environmentId: EnvironmentId;
  readonly pcm16k: Float32Array<ArrayBuffer>;
  readonly preferredCloud?: CloudSpeechProvider;
  readonly preferredCloudModel?: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly text: string;
  readonly route: "local-stt" | "cloud-stt";
  readonly label: string;
}> {
  const prepared = readPreparedConnection(input.environmentId);
  if (!prepared) {
    throw new Error("Environment is disconnected.");
  }
  const options = buildVoiceTranscriptionOptions();
  // Send compact 16-bit PCM (half the payload size of Float32); older servers auto-widen.
  const pcm16 = { s16le: encodeSpeechPcm16(input.pcm16k) };
  const guard = combineTimeoutSignal(input.signal, BATCH_TRANSCRIBE_TIMEOUT_MS);
  const canSend = () => !guard.signal.aborted;

  try {
    // 1. If user explicitly configured a cloud STT destination in T3 settings, honor it first.
    if (input.preferredCloud) {
      const { text } = await runEnvironmentSpeech(
        transcribeCloudPcm(
          prepared,
          input.preferredCloud,
          pcm16,
          options,
          canSend,
          input.preferredCloudModel as never,
        ),
        { signal: guard.signal },
      );
      return {
        text: text.trim(),
        route: "cloud-stt",
        label:
          input.preferredCloud === "elevenlabs"
            ? m(msg("ElevenLabs STT"))
            : `${input.preferredCloud} STT`,
      };
    }

    // 2. Prefer T3's local environment STT if a model is installed (fast & $0).
    const status = await getCachedSpeechStatus(prepared, { signal: guard.signal }).catch(
      () => null,
    );

    if (status && status.supported && status.state !== "missing-model") {
      try {
        const { text } = await runEnvironmentSpeech(
          transcribeEnvironmentPcm(prepared, pcm16, options, canSend),
          { signal: guard.signal },
        );
        return { text: text.trim(), route: "local-stt", label: m(msg("Local STT")) };
      } catch (error) {
        if (guard.didTimeout()) {
          throw new Error("Voice transcription timed out.", { cause: error });
        }
        invalidateCachedSpeechStatus(prepared);
        throw error;
      }
    }

    // 3. Otherwise check if ElevenLabs (or another cloud STT key) is already configured on the server.
    const keys = await runEnvironmentSpeech(getCloudSpeechKeys(prepared), {
      signal: guard.signal,
    }).catch(() => null);

    const cloudCandidates: ReadonlyArray<CloudSpeechProvider> = [
      "elevenlabs",
      "openai",
      "xai",
      "openrouter",
    ];
    const availableCloud = cloudCandidates.find((provider) => keys?.[provider] === true);
    if (availableCloud) {
      const { text } = await runEnvironmentSpeech(
        transcribeCloudPcm(prepared, availableCloud, pcm16, options, canSend),
        { signal: guard.signal },
      );
      return {
        text: text.trim(),
        route: "cloud-stt",
        label: availableCloud === "elevenlabs" ? m(msg("ElevenLabs STT")) : `${availableCloud} STT`,
      };
    }

    throw new Error(
      "No speech-to-text model is ready for this text-only model. Download a local speech model or add an ElevenLabs key in Settings → Voice, or switch this thread to Gemini 4 Neon / GPT-6.3 Astra for direct audio.",
    );
  } catch (error) {
    if (guard.didTimeout()) {
      throw new Error("Voice transcription timed out.", { cause: error });
    }
    throw error;
  } finally {
    guard.cleanup();
  }
}

/**
 * Dispatches one captured voice utterance to `context.threadRef`.
 * Automatically picks Direct Provider Audio (Neon/Astra) when configured & supported, or
 * transcribes via T3's local/cloud STT and sends a clean text turn.
 */
export async function dispatchVoiceUtterance(
  utterance: CapturedVoiceUtterance,
  context: VoiceDispatchContext,
): Promise<VoiceDispatchResult | null> {
  const capability = resolveThreadAudioCapability({
    modelSelection: context.modelSelection,
    providers: context.providers,
  });

  const useDirectAudio =
    capability.supported && (context.inputMode === "direct-audio" || context.inputMode === "auto");

  const dispatchMode = context.threadRunning ? "steer" : "queue";
  const runtimeMode = context.runtimeMode ?? DEFAULT_RUNTIME_MODE;

  if (useDirectAudio) {
    context.liveStream?.cancel();
    context.onStatus?.(`Uploading audio to ${capability.providerLabel}…`);
    const wavBlob = encodePcmFloat32ToWavBlob(utterance.pcm16k, utterance.sampleRate);
    const attachment = await uploadVoiceWavAttachment({
      environmentId: context.threadRef.environmentId,
      wavBlob,
      ...(context.signal ? { signal: context.signal } : {}),
    });
    const text = context.conciseVoiceHint ? DIRECT_AUDIO_CONCISE_PROMPT : DIRECT_AUDIO_PLAIN_PROMPT;
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId: context.threadRef.environmentId,
        input: {
          threadId: context.threadRef.threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text,
            attachments: [attachment],
          },
          ...(context.modelSelection ? { modelSelection: context.modelSelection } : {}),
          runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          dispatchMode,
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error("Could not send voice clip to thread.");
    }
    return {
      route: "direct-audio",
      transcript: `Voice clip (${(utterance.durationMs / 1000).toFixed(1)}s)`,
      routeLabel: capability.providerLabel,
    };
  }

  let transcribed: {
    readonly text: string;
    readonly route: "local-stt" | "cloud-stt";
    readonly label: string;
  } | null = null;

  if (context.liveStream) {
    const streamed = await context.liveStream.finish(context.signal);
    if (streamed !== null) {
      transcribed = {
        text: streamed.text,
        route: "local-stt",
        label: streamed.routeLabel,
      };
    }
  }

  if (!transcribed) {
    context.onStatus?.("Transcribing…");
    transcribed = await transcribeViaT3({
      environmentId: context.threadRef.environmentId,
      pcm16k: utterance.pcm16k,
      ...(context.cloudSpeechProvider ? { preferredCloud: context.cloudSpeechProvider } : {}),
      ...(context.cloudSpeechModel ? { preferredCloudModel: context.cloudSpeechModel } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });
  }

  if (!transcribed.text) {
    return null;
  }

  context.onStatus?.(transcribed.text);
  const outgoingText = context.conciseVoiceHint
    ? `${transcribed.text}\n\n${CONCISE_VOICE_TEXT_HINT}`
    : transcribed.text;

  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: context.threadRef.environmentId,
      input: {
        threadId: context.threadRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: outgoingText,
          attachments: [],
        },
        ...(context.modelSelection ? { modelSelection: context.modelSelection } : {}),
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode,
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    const error = squashAtomCommandFailure(result);
    throw error instanceof Error ? error : new Error("Could not send voice message to thread.");
  }

  return {
    route: transcribed.route,
    transcript: transcribed.text,
    routeLabel: transcribed.label,
  };
}
