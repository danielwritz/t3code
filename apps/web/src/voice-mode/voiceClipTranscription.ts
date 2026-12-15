// Fork-only: transcribes a voice clip that is already in the thread (one sent before transcripts
// were kept, or whose background transcript failed) when the user asks for it.
import type { EnvironmentId } from "@t3tools/contracts";

import { transcribeViaT3 } from "./voiceTurnDispatch";

const TARGET_SAMPLE_RATE = 16_000;

/** Mixes channels down to mono and linearly resamples to 16 kHz. */
function resampleToMono16k(
  channels: ReadonlyArray<Float32Array>,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const length = channels[0]?.length ?? 0;
  const mono = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) mono[i]! += (channel[i] ?? 0) / channels.length;
  }
  if (sampleRate === TARGET_SAMPLE_RATE || length === 0) {
    const out = new Float32Array(new ArrayBuffer(length * 4));
    out.set(mono);
    return out;
  }
  const outLength = Math.max(1, Math.round((length * TARGET_SAMPLE_RATE) / sampleRate));
  const out = new Float32Array(new ArrayBuffer(outLength * 4));
  const step = sampleRate / TARGET_SAMPLE_RATE;
  for (let i = 0; i < outLength; i++) {
    const position = i * step;
    const index = Math.floor(position);
    const next = Math.min(index + 1, length - 1);
    const fraction = position - index;
    out[i] = mono[index]! * (1 - fraction) + mono[next]! * fraction;
  }
  return out;
}

async function decodeClipToPcm16k(bytes: ArrayBuffer): Promise<Float32Array<ArrayBuffer>> {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(bytes);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
      buffer.getChannelData(index),
    );
    return resampleToMono16k(channels, buffer.sampleRate);
  } finally {
    void context.close().catch(() => {});
  }
}

export interface VoiceClipTranscribeInput {
  readonly url: string;
  readonly environmentId: EnvironmentId | null;
  readonly signal: AbortSignal;
}

/** Downloads the clip, decodes it to 16 kHz mono and runs it through T3's speech-to-text. */
export async function transcribeRecordedVoiceClip(
  input: VoiceClipTranscribeInput,
): Promise<string> {
  if (input.environmentId === null) throw new Error("No environment to transcribe with.");
  const response = await fetch(input.url, { signal: input.signal });
  if (!response.ok) throw new Error(`Could not load the voice clip (${response.status}).`);
  const pcm16k = await decodeClipToPcm16k(await response.arrayBuffer());
  const { text } = await transcribeViaT3({
    environmentId: input.environmentId,
    pcm16k,
    signal: input.signal,
  });
  return text;
}
