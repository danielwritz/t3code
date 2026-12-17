import { describe, expect, it } from "vite-plus/test";

import { createCallStore, partName, RECORDING_MARKER, type CallFolder } from "./callStore";
import { readJournal } from "./journal";

const DAY = 24 * 60 * 60_000;
const START = 1_765_000_000_000;
const ID = "0f0e0d0c-0b0a-4908-8706-050403020100";
const OTHER = "1f1e1d1c-1b1a-4918-8716-151413121110";

function memoryFolder(free = 50 * 1024 ** 3) {
  const files = new Map<string, Uint8Array>();
  const writes: { readonly name: string; readonly at: number }[] = [];
  const state = { free, failures: 0 };
  const folder: CallFolder = {
    list: async () => Array.from(files, ([name, bytes]) => ({ name, size: bytes.length })),
    async write(name, bytes, at) {
      if (state.failures > 0) {
        state.failures--;
        throw new Error("disk refused");
      }
      const old = files.get(name) ?? new Uint8Array(0);
      const next = new Uint8Array(Math.max(old.length, at + bytes.length));
      next.set(old);
      next.set(bytes, at);
      files.set(name, next);
      writes.push({ name, at });
    },
    remove: async (name) => void files.delete(name),
    free: async () => state.free,
  };
  return { folder, files, writes, state };
}

function batch(segment: number, seq: number, options: { id?: string; complete?: boolean } = {}) {
  return JSON.stringify({
    header: {
      id: options.id ?? ID,
      startedAt: START,
      segment,
      format: "pcm16le",
      durationMs: 1_000,
      bytes: 10,
      complete: options.complete ?? false,
    },
    rows: [{ seq, atMs: 0, call: 1, kind: "event", event: "mark" }],
  });
}

const read = (bytes: Uint8Array | undefined) => readJournal(bytes ?? new Uint8Array(0));
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe("call recording store", () => {
  it("writes each part with the marker, batch by batch, and each part reads on its own", async () => {
    const { folder, files, writes } = memoryFolder();
    const store = createCallStore(folder, () => START);
    expect(await store.append(batch(0, 0))).toBe(true);
    expect(await store.append(batch(0, 1))).toBe(true);
    expect(await store.append(batch(1, 0))).toBe(true);
    // A batch out of order is refused rather than written over the part.
    expect(await store.append(batch(1, 5))).toBe(false);

    const first = files.get(partName(START, ID, 0));
    expect(text(first).startsWith(RECORDING_MARKER)).toBe(true);
    expect(text(first).split("\n").filter(Boolean)).toHaveLength(2);
    const firstLine = RECORDING_MARKER + batch(0, 0).slice(1) + "\n";
    expect(writes.map((write) => write.at)).toEqual([0, firstLine.length, 0]);
    // Neither part has an end marker yet: a reload or crash here still leaves both readable.
    expect(read(first)).toMatchObject({ header: { segment: 0, complete: false } });
    expect(read(first)?.rows).toHaveLength(2);
    expect(read(files.get(partName(START, ID, 1)))?.rows).toHaveLength(1);
  });

  it("removes the oldest calls first, past 14 days or near the size limit, never the live call", async () => {
    const { folder, files } = memoryFolder();
    const old = partName(START - 20 * DAY, OTHER, 0);
    const middle = partName(START - 3 * DAY, "2f2e2d2c-2b2a-4928-8726-252423222120", 0);
    const recent = partName(START - DAY, "3f3e3d3c-3b3a-4938-8736-353433323130", 0);
    files.set(old, new Uint8Array(100));
    files.set(middle, new Uint8Array(480));
    files.set(recent, new Uint8Array(480));
    const store = createCallStore(folder, () => START, {
      maxBytes: 1_000,
      maxAgeMs: 14 * DAY,
      reserveBytes: 0,
    });
    expect(await store.append(batch(0, 0))).toBe(true);
    // The 20-day-old call goes for its age; the next oldest goes because 960 bytes is over 90%.
    expect([...files.keys()].toSorted()).toEqual([partName(START, ID, 0), recent].toSorted());
  });

  it("removes a 15-day-old call when the size is read, with no new call", async () => {
    const { folder, files } = memoryFolder();
    const recent = partName(START - 13 * DAY, ID, 0);
    files.set(partName(START - 15 * DAY, OTHER, 0), new Uint8Array(100));
    files.set(partName(START - 15 * DAY, OTHER, 1), new Uint8Array(100));
    files.set(recent, new Uint8Array(40));
    const store = createCallStore(folder, () => START);
    expect(await store.usage()).toEqual({ calls: 1, bytes: 40 });
    expect([...files.keys()]).toEqual([recent]);
    // A part another program holds open is left for next time; the count still answers.
    const locked = createCallStore(
      { ...folder, remove: () => Promise.reject(new Error("in use")) },
      () => START + 2 * DAY,
    );
    expect(await locked.usage()).toEqual({ calls: 1, bytes: 40 });
  });

  it("stops and says why on low space, the size limit or a write error, then refuses the call", async () => {
    const low = memoryFolder(0);
    const lowStore = createCallStore(low.folder, () => START);
    expect(await lowStore.append(batch(0, 0))).toBe(false);
    expect(await lowStore.append(batch(0, 0))).toBe(false);
    expect(read(low.files.get(partName(START, ID, 0)))).toMatchObject({
      header: { complete: true },
      rows: [{ event: "recording-stopped", text: "low-space" }],
    });

    const full = memoryFolder();
    const fullStore = createCallStore(full.folder, () => START, {
      maxBytes: 400,
      maxAgeMs: 14 * DAY,
      reserveBytes: 0,
    });
    expect(await fullStore.append(batch(0, 0))).toBe(true);
    expect(await fullStore.append(batch(0, 1))).toBe(false);
    expect(read(full.files.get(partName(START, ID, 0)))?.rows.at(-1)).toMatchObject({
      event: "recording-stopped",
      text: "size-limit",
    });

    const broken = memoryFolder();
    const brokenStore = createCallStore(broken.folder, () => START);
    expect(await brokenStore.append(batch(0, 0))).toBe(true);
    broken.state.failures = 1;
    expect(await brokenStore.append(batch(0, 1))).toBe(false);
    expect(await brokenStore.append(batch(0, 2))).toBe(false);
    expect(read(broken.files.get(partName(START, ID, 0)))?.rows.map((row) => row.seq)).toEqual([
      0, 1,
    ]);
    expect(read(broken.files.get(partName(START, ID, 0)))?.rows.at(-1)).toMatchObject({
      text: "write-error",
    });
    // Another call still records.
    expect(await brokenStore.append(batch(0, 0, { id: OTHER }))).toBe(true);
  });

  it("deletes every saved call and offers the window no way to read one back", async () => {
    const { folder, files } = memoryFolder();
    const store = createCallStore(folder, () => START);
    await store.append(batch(0, 0));
    await store.append(batch(0, 0, { id: OTHER, complete: true }));
    expect(Object.keys(store).toSorted()).toEqual(["append", "clear", "usage"]);
    expect(await store.usage()).toEqual({ calls: 2, bytes: expect.any(Number) });
    expect(await store.clear()).toBe(2);
    expect(files.size).toBe(0);
    expect(await store.usage()).toEqual({ calls: 0, bytes: 0 });
  });
});
