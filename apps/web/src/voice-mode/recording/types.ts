export const SAMPLE_RATE = 16_000;
export const MAX_DURATION_MS = 5 * 60_000;

export const NARRATION_PRIORITY = {
  user_hold: 1,
  helper_reply: 2,
  requested_readout: 3,
  urgent_question: 4,
  worker_summary: 5,
  unsolicited_update: 6,
  thinking_whisper: 7,
} as const;

export type NarrationLane = keyof typeof NARRATION_PRIORITY;

export const NARRATION_STAGES = [
  "queued",
  "synthesis_requested",
  "synthesis_ready",
  "speech_gate_entered",
  "speech_gate_released",
  "player_requested",
  "player_started",
  "first_audio_observed",
  "player_ended",
] as const;

export interface NarrationStage {
  readonly lineId: string;
  /** Monotonic browser clock. The journal row also has the call-relative time. */
  readonly atMs: number;
  readonly stage: (typeof NARRATION_STAGES)[number];
  readonly backend: "local-kokoro" | "local" | "elevenlabs" | "system";
  readonly priorityLane: NarrationLane;
  readonly queueDepth: number;
  readonly fallbackReason: string | null;
}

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
