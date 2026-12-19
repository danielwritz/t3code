import { MAX_DURATION_MS, NARRATION_PRIORITY, NARRATION_STAGES, SAMPLE_RATE } from "./types.ts";
import type { NarrationStage, RecordingHeader, RecordingRow } from "./types.ts";

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_LINE_BYTES = 512 * 1024;
const MAX_FRAME_SAMPLES = 1_600;

function sampleOffset(ms: number) {
  return Math.round((ms * SAMPLE_RATE) / 1000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === "number" && value >= 0 && value <= max;
}

/** Optional stage details must never make an otherwise readable recording fail. */
export function narrationStage(row: RecordingRow): NarrationStage | null {
  if (row.kind !== "event" || row.event !== "rt-narration" || !row.text) return null;
  try {
    const data: unknown = JSON.parse(row.text);
    if (!isRecord(data)) return null;
    const { lineId, atMs, stage, backend, priorityLane, queueDepth, fallbackReason } = data;
    if (
      typeof lineId !== "string" ||
      !/^vn-\d+$/.test(lineId) ||
      !inRange(atMs, Number.MAX_SAFE_INTEGER) ||
      !NARRATION_STAGES.some((name) => name === stage) ||
      typeof backend !== "string" ||
      !["system", "local", "local-kokoro", "elevenlabs"].includes(backend) ||
      typeof priorityLane !== "string" ||
      !Object.hasOwn(NARRATION_PRIORITY, priorityLane) ||
      !inRange(queueDepth, Number.MAX_SAFE_INTEGER) ||
      !Number.isInteger(queueDepth) ||
      !(
        fallbackReason === null ||
        (typeof fallbackReason === "string" && /^[a-z_]{1,64}$/.test(fallbackReason))
      )
    )
      return null;
    return data as unknown as NarrationStage;
  } catch {
    return null;
  }
}

function readHeader(value: unknown, previous: RecordingHeader | null): RecordingHeader | null {
  if (!isRecord(value)) return null;
  const { id, startedAt, durationMs, bytes, complete, segment, format } = value;
  const legacy = format === undefined && segment === undefined;
  if (
    !legacy &&
    (format !== "pcm16le" ||
      !inRange(segment, Number.MAX_SAFE_INTEGER) ||
      !Number.isInteger(segment))
  )
    return null;
  if (
    typeof id !== "string" ||
    !id ||
    !inRange(startedAt, Number.MAX_SAFE_INTEGER) ||
    !inRange(durationMs, MAX_DURATION_MS) ||
    !inRange(bytes, MAX_FILE_BYTES) ||
    !Number.isInteger(bytes) ||
    typeof complete !== "boolean"
  ) {
    return null;
  }
  if (
    previous &&
    (id !== previous.id ||
      segment !== previous.segment ||
      format !== previous.format ||
      startedAt !== previous.startedAt ||
      durationMs < previous.durationMs ||
      bytes < previous.bytes)
  ) {
    return null;
  }
  const header = { id, startedAt, durationMs, bytes, complete };
  return typeof segment === "number" ? { ...header, segment, format: "pcm16le" } : header;
}

function readRow(value: unknown, seq: number, header: RecordingHeader): RecordingRow | null {
  const { durationMs } = header;
  if (!isRecord(value) || value.seq !== seq) return null;
  const { atMs, call, kind, event, text, pcm } = value;
  if (
    !inRange(atMs, durationMs) ||
    !inRange(call, Number.MAX_SAFE_INTEGER) ||
    !Number.isInteger(call)
  ) {
    return null;
  }
  if (kind === "event") {
    if (typeof event !== "string" || !event || (text !== undefined && typeof text !== "string")) {
      return null;
    }
    const ids: { turn?: number; work?: number; screen?: number } = {};
    for (const key of ["turn", "work", "screen"] as const) {
      const id = value[key];
      if (id === undefined) continue;
      if (!inRange(id, Number.MAX_SAFE_INTEGER) || !Number.isInteger(id)) return null;
      ids[key] = id;
    }
    return { seq, atMs, call, kind, event, ...ids, ...(text === undefined ? {} : { text }) };
  }
  if (
    (kind !== "mic" && kind !== "assistant") ||
    typeof pcm !== "string" ||
    !pcm ||
    pcm.length > 4 * Math.ceil((MAX_FRAME_SAMPLES * 4) / 3)
  ) {
    return null;
  }
  const width = header.format === "pcm16le" ? 2 : 4;
  const binary = atob(pcm);
  if (binary.length % width !== 0 || btoa(binary) !== pcm) return null;
  const count = binary.length / width;
  if (count > MAX_FRAME_SAMPLES) return null;
  if (sampleOffset(atMs) + count > sampleOffset(MAX_DURATION_MS)) return null;
  const samples = new Float32Array(count);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = width === 2 ? view.getInt16(i * 2, true) / 32_768 : view.getFloat32(i * 4, true);
    if (!Number.isFinite(sample)) return null;
    samples[i] = sample;
  }
  return { seq, atMs, call, kind, pcm: samples };
}

export function readJournal(
  bytes: Uint8Array,
): { header: RecordingHeader; rows: RecordingRow[] } | null {
  if (bytes.length > MAX_FILE_BYTES) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let header: RecordingHeader | null = null;
  const rows: RecordingRow[] = [];
  // Only a newline commits a batch. A crash can leave even a valid JSON object unfinished.
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(10, start);
    if (end < 0 || end - start > MAX_LINE_BYTES) break;
    try {
      const batch: unknown = JSON.parse(decoder.decode(bytes.subarray(start, end)));
      if (!isRecord(batch) || !Array.isArray(batch.rows)) break;
      const next = readHeader(batch.header, header);
      if (!next || batch.rows.length > 128 || rows.length + batch.rows.length > 24_000) break;
      const pending: RecordingRow[] = [];
      for (const value of batch.rows) {
        const row = readRow(value, rows.length + pending.length, next);
        if (!row) break;
        pending.push(row);
      }
      if (pending.length !== batch.rows.length) break;
      rows.push(...pending);
      header = next;
      if (next.complete) break;
    } catch {
      break;
    }
    start = end + 1;
  }
  return header ? { header, rows } : null;
}

export function reviewPoints(rows: readonly RecordingRow[]) {
  const pending = new Map<number, RecordingRow>();
  const points: RecordingRow[] = [];
  for (const row of rows) {
    if (row.kind !== "event") continue;
    if (row.work && row.event === "dispatch") pending.set(row.work, row);
    if (row.work && ["sent", "cancel", "failed"].includes(row.event)) pending.delete(row.work);
    if (
      [
        "cutoff",
        "failed",
        "utterance-gap",
        "transcript-gap",
        "text-truncated",
        "gap-system",
        "gap-excluded",
        "gap-unavailable",
        "frame-gap",
        "duration-limit",
      ].includes(row.event)
    )
      points.push(row);
  }
  return [...points, ...pending.values()].toSorted((a, b) => a.seq - b.seq);
}

export function playbackWav(durationMs: number, rows: readonly RecordingRow[]): ArrayBuffer {
  const duration = Number.isFinite(durationMs)
    ? Math.max(0, Math.min(durationMs, MAX_DURATION_MS))
    : 0;
  const frames = Math.ceil((duration * SAMPLE_RATE) / 1000);
  const wav = new ArrayBuffer(44 + frames * 4);
  const view = new DataView(wav);
  const ascii = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, wav.byteLength - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, frames * 4, true);

  for (const row of rows) {
    if (row.kind === "event" || !inRange(row.atMs, duration)) continue;
    const start = sampleOffset(row.atMs);
    const offset = 44 + start * 4 + (row.kind === "mic" ? 0 : 2);
    const count = Math.min(row.pcm.length, frames - start);
    for (let i = 0; i < count; i++) {
      const sample = Math.max(-1, Math.min(1, row.pcm[i]!));
      const value = Math.min(32_767, Math.round(sample * 32_768));
      view.setInt16(offset + i * 4, value, true);
    }
  }
  return wav;
}
