import workletUrl from "../../speech/pcmWorklet.ts?worker&url";

export interface PlaybackScope {
  readonly threadKey: string;
  readonly joinedAt: number;
  readonly local: boolean;
}

export type PlaybackReference = PlaybackScope & { readonly atMs: number } & (
    | { readonly kind: "pcm"; readonly pcm: Float32Array; readonly sampleRate: 16000 }
    | { readonly kind: "gap"; readonly reason: "starting" | "system" | "excluded" | "unavailable" }
    | { readonly kind: "end"; readonly interrupted: boolean }
  );

export function loopbackOrigin(value: string) {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    )
      return url.origin;
  } catch {
    return undefined;
  }
  return undefined;
}

type Listener = (frame: PlaybackReference) => void;
type Filter = (scope: PlaybackScope) => boolean;
const listeners = new Map<Listener, Filter>();
const taps = new Map<() => void, Set<Listener>>();

export function subscribePlaybackReference(listener: Listener, allow: Filter = () => true) {
  listeners.set(listener, allow);
  return () => {
    listeners.delete(listener);
    for (const [stop, observers] of taps) {
      observers.delete(listener);
      if (!observers.size) stop();
    }
  };
}

// Called only by the player on playing/onstart. This stream never connects to a speaker or a mic.
export function beginPlaybackReference(scope: PlaybackScope, audio?: HTMLAudioElement) {
  if (!listeners.size) return;
  const observers = new Set<Listener>();
  for (const [listener, allow] of listeners) {
    try {
      if (allow(scope)) observers.add(listener);
    } catch {
      // A failed scope check never authorizes the tap.
    }
  }
  if (!observers.size) return;
  let closed = false;
  let context: AudioContext | undefined;
  let node: AudioWorkletNode | undefined;
  let stream: MediaStream | undefined;
  const emit = (frame: PlaybackReference) => {
    if (closed) return;
    for (const listener of observers) {
      try {
        listener(frame);
      } catch {
        // Observers cannot interrupt speech.
      }
    }
  };
  const gap = (reason: Extract<PlaybackReference, { kind: "gap" }>["reason"]) =>
    emit({ ...scope, atMs: performance.now(), kind: "gap", reason });
  const stop = (interrupted = true) => {
    if (closed) return;
    taps.delete(stop);
    emit({ ...scope, atMs: performance.now(), kind: "end", interrupted });
    closed = true;
    node?.port.close();
    node?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
  };
  taps.set(stop, observers);
  if (!audio || !scope.local || !audio.currentSrc || audio.currentSrc !== audio.src) {
    gap(audio ? "excluded" : "system");
    return stop;
  }
  const sourceUrl = audio.currentSrc;
  gap("starting");
  const connect = async () => {
    const capture = (audio as HTMLAudioElement & { captureStream?: () => MediaStream })
      .captureStream;
    if (closed || !capture || audio.paused || audio.ended || audio.muted || audio.volume === 0) {
      return gap("unavailable");
    }
    stream = capture.call(audio);
    const track = stream.getAudioTracks()[0];
    if (!track) return gap("unavailable");
    const ctx = new AudioContext();
    context = ctx;
    await ctx.audioWorklet.addModule(workletUrl);
    if (closed) return;
    node = new AudioWorkletNode(ctx, "t3-pcm-capture", {
      numberOfOutputs: 0,
      processorOptions: { timed: true, playbackReference: true },
    });
    node.onprocessorerror = () => gap("unavailable");
    node.port.onmessage = ({
      data,
    }: MessageEvent<number | { startTime: number; pcm: Float32Array }>) => {
      if (closed || typeof data === "number") return;
      if (
        audio.currentSrc !== sourceUrl ||
        audio.src !== sourceUrl ||
        audio.paused ||
        audio.ended ||
        audio.muted ||
        !audio.volume ||
        track.muted ||
        track.readyState !== "live" ||
        ctx.state !== "running"
      ) {
        gap("unavailable");
        stop();
        return;
      }
      emit({
        ...scope,
        kind: "pcm",
        sampleRate: 16000,
        atMs: performance.now() - (ctx.currentTime - data.startTime) * 1000,
        pcm: data.pcm,
      });
    };
    ctx.createMediaStreamSource(stream).connect(node);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePort
    node.port.postMessage("start");
    await ctx.resume();
  };
  void connect().catch(() => gap("unavailable"));
  return stop;
}
