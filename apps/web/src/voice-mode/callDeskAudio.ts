// Fork-only: microphone capture and gapless speaker playback for one Call Desk phone call.
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import workletUrl from "../speech/pcmWorklet.ts?worker&url";
import { NEUTRAL_VOICE_TONE, smoothVoiceTone, zeroCrossingTone } from "./voiceTone";

const DEFAULT_OUTPUT_RATE = 16_000;
/** The capture worklet hands over 16 kHz mono chunks. */
const MIC_RATE = 16_000;
/** A small cushion before the first chunk, so a late second chunk does not click. */
const START_CUSHION_SECONDS = 0.06;

export interface CallDeskAudio {
  readonly play: (base64Pcm16: string) => void;
  /** Drops everything queued at once, for barge-in and hang-up. */
  readonly flush: () => void;
  readonly setOutputRate: (rate: number) => void;
  readonly setMicMuted: (muted: boolean) => void;
  readonly setSpeakerMuted: (muted: boolean) => void;
  readonly isPlaying: () => boolean;
  readonly outputLevel: () => number;
  /** 0 deep … 1 bright: the tone of what the desk is saying, read with `outputLevel`. */
  readonly outputTone: () => number;
  readonly close: () => void;
}

export interface CallDeskAudioInput {
  readonly onChunk: (pcm16k: Float32Array) => void;
  readonly onMicLevel: (level: number) => void;
  /** Raw tone reading (0 deep … 1 bright) per mic chunk, or -1 when the chunk is too quiet. */
  readonly onMicTone?: (reading: number) => void;
  readonly onMicLost: () => void;
}

type SpeakerContext = Pick<
  AudioContext,
  | "currentTime"
  | "destination"
  | "sampleRate"
  | "createAnalyser"
  | "createBuffer"
  | "createBufferSource"
>;

export class CallDeskSpeaker {
  outputRate = DEFAULT_OUTPUT_RATE;
  private readonly context: SpeakerContext;
  private readonly analyser: AnalyserNode;
  private readonly wave: Float32Array<ArrayBuffer>;
  private readonly sources = new Set<AudioBufferSourceNode>();
  /** When queued audio runs out, in context time. Advances while muted so turn timing holds. */
  private queuedUntil = 0;
  private muted = false;
  private lastTone = NEUTRAL_VOICE_TONE;

  constructor(context: SpeakerContext) {
    this.context = context;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.connect(context.destination);
    this.wave = new Float32Array(this.analyser.fftSize);
  }

  play(base64Pcm16: string): void {
    const bytes = Uint8Array.from(atob(base64Pcm16), (char) => char.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    if (pcm.length === 0) return;
    const now = this.context.currentTime;
    const startAt = this.queuedUntil > now ? this.queuedUntil : now + START_CUSHION_SECONDS;
    this.queuedUntil = startAt + pcm.length / this.outputRate;
    if (this.muted) return;

    const buffer = this.context.createBuffer(1, pcm.length, this.outputRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i]! / 32_768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    source.addEventListener("ended", () => this.sources.delete(source), { once: true });
    source.start(startAt);
    this.sources.add(source);
  }

  flush(): void {
    this.silence();
    this.queuedUntil = 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.silence();
  }

  isPlaying(): boolean {
    return this.queuedUntil > this.context.currentTime;
  }

  /** Loudness of what is playing now; also refreshes `tone()` from the same samples. */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.wave);
    let energy = 0;
    for (const sample of this.wave) energy += sample * sample;
    const reading = zeroCrossingTone(this.wave, this.context.sampleRate || 48_000);
    this.lastTone = smoothVoiceTone(this.lastTone, reading);
    return Math.min(1, Math.sqrt(energy / this.wave.length) * 4);
  }

  /** 0 deep … 1 bright, as of the last `level()` read. */
  tone(): number {
    return this.lastTone;
  }

  private silence(): void {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
  }
}

function errorName(error: unknown): string {
  return typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
}

/** Echo cancellation stays on so the desk's own voice never counts as the caller interrupting. */
async function openCallMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(m(msg("This window cannot use the microphone.")));
  }
  const processing = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  const microphoneId = await chooseRecordingMicrophone();
  if (microphoneId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...processing, deviceId: { exact: microphoneId } },
      });
    } catch (error) {
      const name = errorName(error);
      if (name !== "OverconstrainedError" && name !== "NotFoundError") throw error;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: processing });
}

function microphoneErrorMessage(error: unknown): string {
  switch (errorName(error)) {
    case "NotAllowedError":
      return m(msg("The microphone is blocked. Allow it, then start the call again."));
    case "NotFoundError":
      return m(msg("No microphone was found. Plug one in, then start the call again."));
    case "NotReadableError":
      return m(msg("Another app is using the microphone. Close it, then start the call again."));
    default:
      return error instanceof Error ? error.message : m(msg("The microphone could not start."));
  }
}

export async function openCallDeskAudio(input: CallDeskAudioInput): Promise<CallDeskAudio> {
  // Created before any await, while the click still counts as a user gesture for autoplay.
  const context = new AudioContext({ latencyHint: "interactive" });
  const [microphone, worklet] = await Promise.allSettled([
    openCallMicrophone(),
    context.audioWorklet.addModule(workletUrl),
  ]);

  let capture: AudioWorkletNode | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    capture?.port.close();
    capture?.disconnect();
    if (microphone.status === "fulfilled") {
      microphone.value.getTracks().forEach((track) => track.stop());
    }
    void context.close().catch(() => {});
  };

  if (microphone.status === "rejected") {
    close();
    throw new Error(microphoneErrorMessage(microphone.reason));
  }
  if (worklet.status === "rejected") {
    close();
    throw new Error(m(msg("The call audio did not load. Reload T3 Code and try again.")));
  }

  const stream = microphone.value;
  const node = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
  capture = node;
  node.port.onmessage = ({ data }: MessageEvent<Float32Array | number | "stopped">) => {
    if (closed || data === "stopped") return;
    if (typeof data === "number") input.onMicLevel(data);
    else {
      input.onMicTone?.(zeroCrossingTone(data, MIC_RATE));
      input.onChunk(data);
    }
  };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener(
      "ended",
      () => {
        if (!closed) input.onMicLost();
      },
      { once: true },
    );
  }
  context.createMediaStreamSource(stream).connect(node);
  node.connect(context.destination);
  void context.resume();
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
  node.port.postMessage("start");

  const speaker = new CallDeskSpeaker(context);
  return {
    play: (base64) => speaker.play(base64),
    flush: () => speaker.flush(),
    setOutputRate: (rate) => {
      speaker.outputRate = rate;
    },
    // A disabled track still yields silent chunks, which keep the far end's turn timing alive.
    setMicMuted: (muted) => {
      for (const track of stream.getAudioTracks()) track.enabled = !muted;
    },
    setSpeakerMuted: (muted) => speaker.setMuted(muted),
    isPlaying: () => speaker.isPlaying(),
    outputLevel: () => speaker.level(),
    outputTone: () => speaker.tone(),
    close: () => {
      speaker.flush();
      close();
    },
  };
}
