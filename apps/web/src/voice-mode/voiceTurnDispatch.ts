// Fork-only: turns captured 16 kHz voice audio into a live T3 thread turn via either
// Direct Provider Audio (Neon / Astra native audio attachments) or T3's built-in STT
// (Local streaming Whisper/Parakeet/Moonshine or Cloud ElevenLabs/OpenAI/OpenRouter/xAI).
import {
  getCloudSpeechKeys,
  getEnvironmentSpeechStatus,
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
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";

import { msg } from "gt-react";

import { getClientSettings } from "../hooks/useSettings";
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
  readonly onStatus?: (status: string) => void;
  readonly signal?: AbortSignal;
}

export interface VoiceDispatchResult {
  readonly route: "direct-audio" | "local-stt" | "cloud-stt";
  readonly transcript: string | null;
  readonly routeLabel: string;
}

function buildTranscriptionOptions(): SpeechTranscriptionOptions {
  const settings = getClientSettings();
  return {
    speechLanguage: settings?.speechLanguage ?? "auto",
    speechTranslateToEnglish: settings?.speechTranslateToEnglish ?? false,
    speechSilenceFiltering: settings?.speechSilenceFiltering ?? true,
    speechRemoveFillerWords: settings?.speechRemoveFillerWords ?? true,
    speechCorrectionWord: settings?.speechCorrectionWord ?? "",
    speechCustomWords: settings?.speechCustomWords ?? [],
    speechHints: [],
  };
}

function float32ToPcmBytes(samples: Float32Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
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
  const options = buildTranscriptionOptions();
  const pcmBytes = float32ToPcmBytes(input.pcm16k);
  const canSend = () => !input.signal?.aborted;

  // 1. If user explicitly configured a cloud STT destination in T3 settings, honor it first.
  if (input.preferredCloud) {
    const { text } = await runEnvironmentSpeech(
      transcribeCloudPcm(
        prepared,
        input.preferredCloud,
        pcmBytes,
        options,
        canSend,
        input.preferredCloudModel as never,
      ),
      input.signal ? { signal: input.signal } : undefined,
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

  // 2. Prefer T3's local environment STT if a model is ready (fast & $0).
  const status = await runEnvironmentSpeech(
    getEnvironmentSpeechStatus(prepared),
    input.signal ? { signal: input.signal } : undefined,
  ).catch(() => null);

  if (status && status.supported && status.state === "ready") {
    const { text } = await runEnvironmentSpeech(
      transcribeEnvironmentPcm(prepared, pcmBytes, options, canSend),
      input.signal ? { signal: input.signal } : undefined,
    );
    return { text: text.trim(), route: "local-stt", label: m(msg("Local STT")) };
  }

  // 3. Otherwise check if ElevenLabs (or another cloud STT key) is already configured on the server.
  const keys = await runEnvironmentSpeech(
    getCloudSpeechKeys(prepared),
    input.signal ? { signal: input.signal } : undefined,
  ).catch(() => null);

  const cloudCandidates: ReadonlyArray<CloudSpeechProvider> = [
    "elevenlabs",
    "openai",
    "xai",
    "openrouter",
  ];
  const availableCloud = cloudCandidates.find((provider) => keys?.[provider] === true);
  if (availableCloud) {
    const { text } = await runEnvironmentSpeech(
      transcribeCloudPcm(prepared, availableCloud, pcmBytes, options, canSend),
      input.signal ? { signal: input.signal } : undefined,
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

  context.onStatus?.("Transcribing…");
  const transcribed = await transcribeViaT3({
    environmentId: context.threadRef.environmentId,
    pcm16k: utterance.pcm16k,
    ...(context.cloudSpeechProvider ? { preferredCloud: context.cloudSpeechProvider } : {}),
    ...(context.cloudSpeechModel ? { preferredCloudModel: context.cloudSpeechModel } : {}),
    ...(context.signal ? { signal: context.signal } : {}),
  });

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
