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

/** One timeline batch. False stops the recording, never the call. */
export const appendRecording = (batch: string) =>
  ask({ op: "append", line: batch }).then((value) => value === true);

/** Removes every saved call from this window's storage. Resolves the number of parts removed. */
export const clearRecordings = () =>
  ask({ op: "clear" }).then((value) => (typeof value === "number" ? value : null));

export const recordingUsage = () =>
  ask({ op: "usage" }).then((value) =>
    value && typeof value === "object" && "bytes" in value && "calls" in value
      ? (value as { readonly calls: number; readonly bytes: number })
      : null,
  );

/** Asks the browser to keep this window's stored data under disk pressure. */
export function keepStorage(): Promise<boolean> {
  try {
    return (navigator.storage?.persist?.() ?? Promise.resolve(false)).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}
