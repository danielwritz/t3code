import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  MAX_DURATION_MS,
  SAMPLE_RATE,
  type RecordingEntry,
  type RecordingHeader,
  type RecordingRow,
  type TraceIds,
} from "./types";

export type AppendBatch = (batch: string) => Promise<boolean>;

const BATCH_SIZE = 32;
const MAX_PENDING = BATCH_SIZE * 2;
/** Keeps a batch line well under the reader's and writers' 512 KiB line limit. */
const MAX_BATCH_BYTES = 256 * 1024;
/** Longest text one event keeps, such as the helper's full input. */
export const DETAIL_LIMIT = 24_000;
const SEGMENT_SAMPLES = (MAX_DURATION_MS / 1000) * SAMPLE_RATE;
const SAMPLES_PER_MS = SAMPLE_RATE / 1000;

function encode(row: RecordingRow) {
  if (row.kind === "event") return row;
  const bytes = new Uint8Array(row.pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < row.pcm.length; i++) {
    const value = Math.round(row.pcm[i]! * 32_768);
    if (!Number.isFinite(value)) throw new Error("Invalid PCM");
    view.setInt16(i * 2, Math.max(-32_768, Math.min(32_767, value)), true);
  }
  return { ...row, pcm: btoa(String.fromCharCode(...bytes)) };
}

function rowBytes(row: RecordingEntry) {
  return row.kind === "event"
    ? 192 + (row.text?.length ?? 0) * 3
    : 96 + Math.ceil((row.pcm.length * 8) / 3);
}

function segment(index: number) {
  return { index, seq: 0, bytes: 0, durationMs: 0 };
}
type Segment = ReturnType<typeof segment>;

export function createTimeline(
  append: AppendBatch,
  onFailure: () => void,
  now = () => performance.now(),
) {
  const started = now();
  const id = SecureRandom.uuidV4Unsafe();
  const startedAt = Date.now();
  let current = segment(0);
  let previous: Segment | undefined;
  let closed = false;
  let failed = false;
  let writing = false;
  const pending: { part: Segment; row: RecordingRow; last: boolean }[] = [];
  const fail = () => {
    if (failed) return;
    failed = true;
    pending.length = 0;
    onFailure();
  };
  const drain = async () => {
    if (writing || failed || !pending.length) return;
    writing = true;
    try {
      const part = pending[0]!.part;
      let count = 0;
      let size = 0;
      while (count < Math.min(pending.length, BATCH_SIZE) && pending[count]!.part === part) {
        size += rowBytes(pending[count]!.row);
        if (count && size > MAX_BATCH_BYTES) break;
        count++;
      }
      const batch = pending.splice(0, count);
      const header: RecordingHeader = {
        id,
        startedAt,
        segment: part.index,
        format: "pcm16le",
        bytes: part.bytes,
        durationMs: part.durationMs,
        complete: batch.at(-1)!.last,
      };
      const rows = batch.map(({ row }) => encode(row));
      if (!(await append(JSON.stringify({ header, rows })))) fail();
    } catch {
      fail();
    } finally {
      writing = false;
      if (pending.length) queueMicrotask(() => void drain());
    }
  };
  const push = (part: Segment, row: RecordingEntry, last = false) => {
    if (failed || closed) return;
    if (pending.length >= MAX_PENDING || part.seq >= 24_000) return fail();
    const audio = row.kind !== "event";
    part.bytes += audio ? row.pcm.length * 2 : 128 + (row.text?.length ?? 0) * 2;
    const end = row.atMs + (audio ? row.pcm.length / SAMPLES_PER_MS : 0);
    part.durationMs = Math.min(MAX_DURATION_MS, Math.max(part.durationMs, end));
    pending.push({ part, row: { ...row, seq: part.seq++ }, last });
    if (pending.length === BATCH_SIZE || part.seq === 1 || last) queueMicrotask(() => void drain());
  };
  const sealPrevious = () => {
    if (!previous) return;
    push(previous, { kind: "event", call: 0, atMs: MAX_DURATION_MS, event: "segment-end" }, true);
    previous = undefined;
  };
  // Mic blocks arrive after their start time. Keep a short overlap for the straddling block.
  const advance = () => {
    const elapsed = now() - started;
    const index = Math.floor(elapsed / MAX_DURATION_MS);
    if (index > current.index + 1 || index < current.index) {
      fail();
      return 0;
    }
    if (index > current.index) {
      sealPrevious();
      previous = current;
      current = segment(index);
      push(current, { kind: "event", call: 0, atMs: 0, event: "segment-start" });
    }
    const atMs = elapsed - index * MAX_DURATION_MS;
    if (atMs >= 500) sealPrevious();
    return atMs;
  };
  return {
    event(call: number, event: string, text?: string, ids?: TraceIds, limit = 1024) {
      if (closed || failed) return;
      const atMs = advance();
      if (text && text.length > limit) {
        push(current, { kind: "event", call, atMs, event: "text-truncated", ...ids });
      }
      push(current, {
        kind: "event",
        call,
        atMs,
        event,
        ...ids,
        ...(text ? { text: text.slice(0, limit) } : {}),
      });
    },
    audio(call: number, kind: "mic" | "assistant", at: number, pcm: Float32Array) {
      if (closed || failed || !Number.isFinite(at) || !pcm.length || pcm.length > 1600)
        return false;
      const atMs = advance();
      const first = Math.round((at - started) * SAMPLES_PER_MS) - current.index * SEGMENT_SAMPLES;
      if (failed) return false;
      if (
        first < -SEGMENT_SAMPLES ||
        (first < 0 && !previous) ||
        first + pcm.length > SEGMENT_SAMPLES
      ) {
        push(current, { kind: "event", call, atMs, event: "frame-gap" });
        return false;
      }
      if (first < 0 && previous) {
        push(previous, {
          kind,
          call,
          atMs: (SEGMENT_SAMPLES + first) / SAMPLES_PER_MS,
          pcm: pcm.slice(0, -first),
        });
      }
      if (first + pcm.length > 0) {
        push(current, {
          kind,
          call,
          atMs: Math.max(0, first) / SAMPLES_PER_MS,
          pcm: pcm.slice(Math.max(0, -first)),
        });
      }
      return !failed;
    },
    flush() {
      if (!closed && !failed) advance();
      void drain();
    },
    close(reason: string) {
      if (closed || failed) return;
      const atMs = advance();
      sealPrevious();
      push(current, { kind: "event", call: 0, event: reason, atMs }, true);
      closed = true;
    },
  };
}
