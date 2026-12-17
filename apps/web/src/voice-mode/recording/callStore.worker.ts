// Fork-only (#47): writes call recordings off the call's main thread. Each batch opens its part,
// writes, flushes and closes it again, so a local reader never meets a part held open.
import { createCallStore, RECORDING_FOLDER, type CallFolder } from "./callStore";

export type CallStoreRequest =
  | { readonly id: number; readonly op: "append"; readonly line: string }
  | { readonly id: number; readonly op: "clear" | "usage" };
export type CallStoreResponse =
  | { readonly id: number; readonly value: unknown }
  | { readonly id: number; readonly failed: true };

interface SyncHandle {
  write(buffer: Uint8Array, options: { readonly at: number }): number;
  flush(): void;
  close(): void;
}
type SyncFile = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncHandle> };
type Folder = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
};

let folder: Promise<Folder> | undefined;
const open = () => {
  folder ??= navigator.storage
    .getDirectory()
    .then((root) => root.getDirectoryHandle(RECORDING_FOLDER, { create: true }) as Promise<Folder>);
  return folder.catch((error: unknown) => {
    folder = undefined;
    throw error;
  });
};

const opfs: CallFolder = {
  async list() {
    const parts = [];
    for await (const [name, handle] of (await open()).entries()) {
      if (handle.kind !== "file") continue;
      parts.push({ name, size: (await (handle as FileSystemFileHandle).getFile()).size });
    }
    return parts;
  },
  async write(name, bytes, at) {
    const file = (await (await open()).getFileHandle(name, { create: true })) as SyncFile;
    const handle = await file.createSyncAccessHandle();
    try {
      if (handle.write(bytes, { at }) !== bytes.length) throw new Error("Short write");
      handle.flush();
    } finally {
      handle.close();
    }
  },
  async remove(name) {
    await (await open()).removeEntry(name);
  },
  async free() {
    const { quota = 0, usage = 0 } = await navigator.storage.estimate();
    return quota - usage;
  },
};

const store = createCallStore(opfs);

self.addEventListener("message", (event: MessageEvent<CallStoreRequest>) => {
  const request = event.data;
  const task: Promise<unknown> =
    request.op === "append"
      ? store.append(request.line)
      : request.op === "clear"
        ? store.clear()
        : store.usage();
  void task.then(
    (value) =>
      self.postMessage({ id: request.id, value } satisfies CallStoreResponse, { transfer: [] }),
    () =>
      self.postMessage({ id: request.id, failed: true } satisfies CallStoreResponse, {
        transfer: [],
      }),
  );
});
