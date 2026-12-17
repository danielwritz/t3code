// Fork-only (#47): keeps call recordings in this window's private file storage on this PC.
// Every part starts with the marker line, so a local reader finds it on disk without a path.

/** The first bytes of every part. The disk reader keeps only files that start with it. */
export const RECORDING_MARKER = '{"owner":"t3code-private-voice-v2/opfs",';
export const RECORDING_FOLDER = "t3-voice-calls";

export const RECORDING_LIMITS = {
  /** About 10 to 15 hours of calls at 200 to 300 MB per call hour. */
  maxBytes: 3 * 1024 ** 3,
  maxAgeMs: 14 * 24 * 60 * 60_000,
  /** Stop well before the browser itself runs short and starts evicting stored data. */
  reserveBytes: 1024 ** 3,
} as const;
interface Limits {
  readonly maxBytes: number;
  readonly maxAgeMs: number;
  readonly reserveBytes: number;
}

export interface StoredPart {
  readonly name: string;
  readonly size: number;
}

export interface CallFolder {
  list(): Promise<StoredPart[]>;
  /** Writes `bytes` at `at`, flushes and closes, so no part stays open between batches. */
  write(name: string, bytes: Uint8Array, at: number): Promise<void>;
  remove(name: string): Promise<void>;
  /** Bytes this window may still store. */
  free(): Promise<number>;
}

export type StopReason = "low-space" | "size-limit" | "write-error";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PART = /^call-(\d{13})-([a-f0-9-]{36})-(\d{4,})\.ndjson$/;
const FREE_CHECK_BYTES = 8 * 1024 * 1024;
const MAX_LINE = 512 * 1024;

interface Header {
  readonly id: string;
  readonly startedAt: number;
  readonly segment: number;
  readonly format: "pcm16le";
  readonly durationMs: number;
  readonly bytes: number;
  readonly complete: boolean;
}

interface Open {
  readonly name: string;
  size: number;
  next: number;
  header: Header;
}

export const partName = (startedAt: number, id: string, segment: number) =>
  `call-${startedAt}-${id}-${String(segment).padStart(4, "0")}.ndjson`;

function readBatch(line: string): { header: Header; first: number; count: number } | null {
  if (line.length > MAX_LINE || /[\r\n]/.test(line)) return null;
  const batch: unknown = JSON.parse(line);
  if (typeof batch !== "object" || batch === null) return null;
  const { header, rows } = batch as { header?: Partial<Header>; rows?: unknown };
  if (
    !header ||
    typeof header.id !== "string" ||
    !UUID.test(header.id) ||
    header.format !== "pcm16le" ||
    !Number.isSafeInteger(header.segment) ||
    header.segment! < 0 ||
    !Number.isSafeInteger(header.startedAt) ||
    String(header.startedAt).length !== 13 ||
    typeof header.durationMs !== "number" ||
    typeof header.bytes !== "number" ||
    typeof header.complete !== "boolean" ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 128
  )
    return null;
  const first = (rows[0] as { seq?: unknown }).seq;
  if (typeof first !== "number") return null;
  if (rows.some((row, i) => (row as { seq?: unknown }).seq !== first + i)) return null;
  return { header: header as Header, first, count: rows.length };
}

export function createCallStore(
  folder: CallFolder,
  now: () => number = Date.now,
  limits: Limits = RECORDING_LIMITS,
) {
  const encoder = new TextEncoder();
  const open = new Map<string, Open>();
  const stopped = new Map<string, StopReason>();
  let total = 0;
  let sinceCheck = 0;
  let tail: Promise<unknown> = Promise.resolve();

  const serial = <A>(step: () => Promise<A>): Promise<A> => {
    const next = tail.then(step, step);
    tail = next.catch(() => {});
    return next;
  };

  /** Oldest call first: past the age limit, or while above 90% of the size limit. */
  async function prune(keep?: string) {
    const calls = new Map<string, { startedAt: number; size: number; names: string[] }>();
    let sum = 0;
    for (const part of await folder.list()) {
      sum += part.size;
      const match = PART.exec(part.name);
      if (!match) continue;
      const call = calls.get(match[2]!) ?? { startedAt: Number(match[1]), size: 0, names: [] };
      call.size += part.size;
      call.names.push(part.name);
      calls.set(match[2]!, call);
    }
    const busy = new Set([keep, ...Array.from(open.values(), (part) => part.header.id)]);
    const cutoff = now() - limits.maxAgeMs;
    for (const [id, call] of [...calls].toSorted((a, b) => a[1].startedAt - b[1].startedAt)) {
      if (busy.has(id)) continue;
      if (call.startedAt >= cutoff && sum <= limits.maxBytes * 0.9) break;
      for (const name of call.names) await folder.remove(name);
      sum -= call.size;
    }
    total = sum;
  }

  /** Ends the call's recording with a last line that says why, then refuses its later batches. */
  async function stop(part: Open, reason: StopReason) {
    stopped.set(part.header.id, reason);
    for (const [key, other] of open) if (other.header.id === part.header.id) open.delete(key);
    const header = { ...part.header, complete: true };
    const row = {
      seq: part.next,
      atMs: header.durationMs,
      call: 0,
      kind: "event",
      event: "recording-stopped",
      text: reason,
    };
    const line = JSON.stringify({ header, rows: [row] });
    const bytes = encoder.encode((part.size ? line : RECORDING_MARKER + line.slice(1)) + "\n");
    await folder.write(part.name, bytes, part.size).catch(() => {});
    return false;
  }

  async function append(line: string): Promise<boolean> {
    let batch: ReturnType<typeof readBatch>;
    try {
      batch = readBatch(line);
    } catch {
      return false;
    }
    if (!batch || stopped.has(batch.header.id)) return false;
    const { header } = batch;
    const key = header.id + "/" + header.segment;
    let part = open.get(key);
    if (!part) {
      if (batch.first !== 0) return false;
      const name = partName(header.startedAt, header.id, header.segment);
      part = { name, size: 0, next: 0, header };
      try {
        await prune(header.id);
        if ((await folder.free()) < limits.reserveBytes) return stop(part, "low-space");
      } catch {
        return stop(part, "write-error");
      }
      sinceCheck = 0;
      open.set(key, part);
    } else if (batch.first !== part.next) {
      return false;
    }
    const bytes = encoder.encode((part.size ? line : RECORDING_MARKER + line.slice(1)) + "\n");
    if (total + bytes.length > limits.maxBytes) return stop(part, "size-limit");
    try {
      if (sinceCheck + bytes.length > FREE_CHECK_BYTES) {
        sinceCheck = 0;
        if ((await folder.free()) < limits.reserveBytes) return stop(part, "low-space");
      }
      await folder.write(part.name, bytes, part.size);
    } catch {
      return stop(part, "write-error");
    }
    part.size += bytes.length;
    part.next += batch.count;
    part.header = header;
    total += bytes.length;
    sinceCheck += bytes.length;
    if (header.complete) open.delete(key);
    return true;
  }

  return {
    append: (line: string) => serial(() => append(line)),
    /** Removes every part, including this session's; later batches of an open call are refused. */
    clear: () =>
      serial(async () => {
        for (const part of open.values()) stopped.set(part.header.id, "write-error");
        open.clear();
        let removed = 0;
        for (const part of await folder.list()) {
          await folder.remove(part.name);
          removed++;
        }
        total = 0;
        return removed;
      }),
    usage: () =>
      serial(async () => {
        // The limits hold without a new call too; a part held open elsewhere waits for next time.
        await prune().catch(() => {});
        const parts = await folder.list();
        const calls = new Set(parts.flatMap((part) => PART.exec(part.name)?.[2] ?? []));
        return { calls: calls.size, bytes: parts.reduce((sum, part) => sum + part.size, 0) };
      }),
  };
}

export type CallStore = ReturnType<typeof createCallStore>;
