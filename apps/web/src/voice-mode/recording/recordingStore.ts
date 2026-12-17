// Fork-only (#47): the window's side of the call recording store. Writing never waits on the
// call: the timeline queues batches and stops the recording if the store falls behind.
import type { CallStoreRequest, CallStoreResponse } from "./callStore.worker";

type Request =
  | { readonly op: "append"; readonly line: string }
  | { readonly op: "clear" | "usage" };

let worker: Worker | undefined;
let nextId = 0;
const waiting = new Map<number, (value: unknown) => void>();

function settleAll() {
  for (const resolve of waiting.values()) resolve(undefined);
  waiting.clear();
}

function ask(request: Request): Promise<unknown> {
  try {
    worker ??= startWorker();
  } catch {
    return Promise.resolve(undefined);
  }
  const id = ++nextId;
  const target = worker;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    const message: CallStoreRequest = { ...request, id };
    target.postMessage(message, []);
  });
}

function startWorker() {
  const started = new Worker(new URL("./callStore.worker.ts", import.meta.url), {
    type: "module",
    name: "t3-call-recordings",
  });
  started.addEventListener("message", (event: MessageEvent<CallStoreResponse>) => {
    const resolve = waiting.get(event.data.id);
    waiting.delete(event.data.id);
    resolve?.("failed" in event.data ? undefined : event.data.value);
  });
  started.addEventListener("error", () => {
    if (worker === started) worker = undefined;
    started.terminate();
    settleAll();
  });
  return started;
}

/** Set while calls may be saved, so a launch with nothing saved starts no worker. */
const SAVED_KEY = "t3code:voice-call-recordings-saved:v1";
function noteSaved(saved: boolean) {
  try {
    if (!saved) localStorage.removeItem(SAVED_KEY);
    else if (!localStorage.getItem(SAVED_KEY)) localStorage.setItem(SAVED_KEY, "1");
  } catch {
    // Without this storage the limits are still applied when the size is read or a call records.
  }
}

/** One timeline batch. False stops the recording, never the call. */
export const appendRecording = (batch: string) =>
  ask({ op: "append", line: batch }).then((value) => {
    if (value === true) noteSaved(true);
    return value === true;
  });

/** Removes every saved call from this window's storage. Resolves the number of parts removed. */
export const clearRecordings = () =>
  ask({ op: "clear" }).then((value) => (typeof value === "number" ? value : null));

/** Applies the age and size limits, then counts what is left. */
export const recordingUsage = () =>
  ask({ op: "usage" }).then((value) => {
    if (!value || typeof value !== "object" || !("bytes" in value) || !("calls" in value))
      return null;
    const usage = value as { readonly calls: number; readonly bytes: number };
    if (usage.bytes === 0) noteSaved(false);
    return usage;
  });

/** Removes calls past the limits, with the switch on or off. Starts no worker if none are saved. */
export function pruneRecordings() {
  try {
    if (localStorage.getItem(SAVED_KEY)) void recordingUsage();
  } catch {
    // No storage to read the mark from.
  }
}

/** Asks the browser to keep this window's stored data under disk pressure. */
export function keepStorage(): Promise<boolean> {
  try {
    return (navigator.storage?.persist?.() ?? Promise.resolve(false)).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}
