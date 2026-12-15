export const SAMPLE_RATE = 16_000;
export const MAX_DURATION_MS = 5 * 60_000;

export interface RecordingHeader {
  readonly id: string;
  readonly startedAt: number;
  readonly segment?: number;
  readonly format?: "pcm16le";
  readonly durationMs: number;
  readonly bytes: number;
  readonly complete: boolean;
}

export interface TraceIds {
  readonly turn?: number;
  readonly work?: number;
  readonly screen?: number;
}

export type RecordingRow = RecordingEntry & { readonly seq: number };

export type RecordingEntry = {
  readonly atMs: number;
  readonly call: number;
} & (
  | { readonly kind: "mic" | "assistant"; readonly pcm: Float32Array }
  | (TraceIds & { readonly kind: "event"; readonly event: string; readonly text?: string })
);
