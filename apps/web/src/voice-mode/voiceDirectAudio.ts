// Fork-only: WAV encoding, provider native-audio capability detection (Neon & Astra),
// and direct audio attachment upload through T3's stock attachment endpoints.
import {
  AuthOrchestrationOperateScope,
  ChatAttachmentId,
  type ChatFileAttachment,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { runAttachmentUploadCycle } from "@t3tools/client-runtime/state/attachments";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { attachmentEnvironment } from "../state/attachments";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { PcmResampler } from "../speech/pcmResampler";

class VoiceAudioUploadError extends Schema.TaggedError<VoiceAudioUploadError>()(
  "VoiceAudioUploadError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export const VOICE_WAV_SAMPLE_RATE = 16_000;
const UPLOAD_TIMEOUT_MS = 60_000;

export interface ProviderAudioCapability {
  readonly supported: boolean;
  readonly providerLabel: string;
  readonly driverKind: string | null;
  readonly reason?: string;
}

/**
 * Checks whether the thread's provider + model accepts native audio attachments directly
 * (Codex models with `supportsAudioInput`, or Antigravity `gemini-*` models).
 */
export function resolveThreadAudioCapability(input: {
  readonly modelSelection: ModelSelection | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
}): ProviderAudioCapability {
  const { modelSelection, providers } = input;
  if (!modelSelection || !providers) {
    return {
      supported: false,
      providerLabel: m(msg("Transcript")),
      driverKind: null,
      reason: "Thread model is not selected yet.",
    };
  }
  const provider = providers.find((entry) => entry.instanceId === modelSelection.instanceId);
  if (!provider) {
    return {
      supported: false,
      providerLabel: m(msg("Transcript")),
      driverKind: null,
      reason: "Provider is unavailable on this environment.",
    };
  }
  const model = provider.models.find((entry) => entry.slug === modelSelection.model);

  if (model?.supportsAudioInput === true) {
    const label = /astra/i.test(model.slug)
      ? "Astra direct audio"
      : `${model.name || model.slug} audio`;
    return {
      supported: true,
      providerLabel: label,
      driverKind: provider.driver,
    };
  }

  if (provider.driver === "antigravity" && /^gemini-/i.test(modelSelection.model)) {
    const label = /neon/i.test(modelSelection.model)
      ? "Neon direct audio"
      : /hydrogen/i.test(modelSelection.model)
        ? "Hydrogen direct audio"
        : "Gemini direct audio";
    return {
      supported: true,
      providerLabel: label,
      driverKind: provider.driver,
    };
  }

  return {
    supported: false,
    providerLabel: provider.displayName || provider.driver,
    driverKind: provider.driver,
    reason:
      provider.driver === "claudeAgent"
        ? "Claude uses text turns; using T3 speech transcription."
        : "Selected model uses text turns; using T3 speech transcription.",
  };
}

/**
 * Encodes mono Float32 PCM (at any sample rate) into a standard 16 kHz mono 16-bit RIFF/WAVE
 * byte buffer compatible with both Antigravity (`audio/wav`) and Codex (`isCodexAudio`).
 */
export function encodePcmFloat32ToWavBytes(
  samples: Float32Array,
  inputSampleRate: number = VOICE_WAV_SAMPLE_RATE,
): Uint8Array<ArrayBuffer> {
  let pcm = samples;
  if (inputSampleRate !== VOICE_WAV_SAMPLE_RATE) {
    const resampler = new PcmResampler(inputSampleRate);
    const body = resampler.push(samples);
    const tail = resampler.flush();
    const combined = new Float32Array(body.length + tail.length);
    combined.set(body, 0);
    combined.set(tail, body.length);
    pcm = combined;
  }

  const dataByteLength = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      bytes[offset + i] = value.charCodeAt(i);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM audio format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, VOICE_WAV_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_WAV_SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataByteLength, true);

  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]!));
    const int16 = Math.round(clamped * (clamped < 0 ? 32_768 : 32_767));
    view.setInt16(44 + i * 2, int16, true);
  }

  return bytes;
}

export function encodePcmFloat32ToWavBlob(
  samples: Float32Array,
  inputSampleRate: number = VOICE_WAV_SAMPLE_RATE,
): Blob {
  const bytes = encodePcmFloat32ToWavBytes(samples, inputSampleRate);
  return new Blob([bytes], { type: "audio/wav" });
}

function postAttachmentBytes(input: {
  readonly url: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly signal: AbortSignal;
}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", input.url, true);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", input.mimeType);
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Audio upload failed (${xhr.status})`));
    });
    xhr.addEventListener("error", () => reject(new Error("Audio upload failed.")));
    xhr.addEventListener("timeout", () => reject(new Error("Audio upload timed out.")));
    xhr.addEventListener("abort", () => reject(new Error("Audio upload cancelled.")));
    if (input.signal.aborted) {
      xhr.abort();
      return;
    }
    input.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(input.blob);
  });
}

/**
 * Uploads a recorded WAV clip as a T3 file attachment on `environmentId` and returns the
 * `ChatFileAttachment` descriptor ready to send in `threadEnvironment.startTurn`.
 */
export async function uploadVoiceWavAttachment(input: {
  readonly environmentId: EnvironmentId;
  readonly wavBlob: Blob;
  readonly name?: string;
  readonly signal?: AbortSignal;
}): Promise<ChatFileAttachment> {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    throw new Error("This environment cannot accept voice audio uploads.");
  }
  const fileName = input.name ?? `voice-${Date.now().toString(36)}.wav`;
  const mimeType = "audio/wav";

  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId: input.environmentId,
      upload: {
        type: "file",
        name: fileName,
        mimeType,
        sizeBytes: input.wavBlob.size,
      },
      resolveUploadUrl: (relativeUrl) => {
        const connection = readPreparedConnection(input.environmentId);
        return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (cycleSignal) => {
            const combined =
              input.signal && typeof AbortSignal.any === "function"
                ? AbortSignal.any([cycleSignal, input.signal])
                : (input.signal ?? cycleSignal);
            return postAttachmentBytes({
              url,
              blob: input.wavBlob,
              mimeType,
              signal: combined,
            });
          },
          catch: (error) =>
            new VoiceAudioUploadError({
              message: error instanceof Error ? error.message : "Audio upload failed.",
              cause: error,
            }),
        }),
    }),
  );

  if (result.status !== "uploaded") {
    const cause = result.error instanceof Error ? result.error.message : "Audio upload failed.";
    throw new Error(cause);
  }

  return {
    type: "file",
    id: ChatAttachmentId.make(result.attachmentId),
    name: fileName,
    mimeType,
    sizeBytes: input.wavBlob.size,
  };
}
