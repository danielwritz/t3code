import { useSyncExternalStore } from "react";

// Only a published custom frontend carries this file: "<T3 tag> <full commit>". A normal install
// answers the same path with its own page, so the format check is what tells them apart.
const MARKER_PATH = "/.rings-version";
const BUILD_MARKER = /^\S+ [0-9a-f]{40}$/;
const ENTRY_SCRIPT = /<script\b(?=[^>]*\btype="module")[^>]*\bsrc="([^"]+)"/;
const CHECK_EVERY_MS = 5 * 60_000;
const MIN_GAP_MS = 60_000;

type ReadText = (path: string) => Promise<string | null>;
type BuildCheck = "new" | "same" | "unknown" | "not-custom";

async function checkForNewBuild(read: ReadText, runningEntry: string): Promise<BuildCheck> {
  const marker = await read(MARKER_PATH);
  if (marker === null || !BUILD_MARKER.test(marker.trim())) return "not-custom";
  // Every build names a new hashed entry script, and the page knows the one it loaded.
  const html = await read("/index.html");
  const published = html === null ? null : (ENTRY_SCRIPT.exec(html)?.[1] ?? null);
  if (published === null) return "unknown";
  return published === runningEntry ? "same" : "new";
}

export function createNewBuildWatcher({
  read,
  runningEntry,
  focusTarget,
}: {
  readonly read: ReadText;
  readonly runningEntry: string | null;
  readonly focusTarget: EventTarget;
}) {
  const listeners = new Set<() => void>();
  let ready = false;
  let stopped = runningEntry === null;
  let markerSeen = false;
  let checking = false;
  let lastCheckAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setInterval> | undefined;

  function detach() {
    focusTarget.removeEventListener("focus", onFocus);
    clearInterval(timer);
    timer = undefined;
  }
  function stop() {
    stopped = true;
    detach();
  }
  function onFocus() {
    void check();
  }
  async function check() {
    if (stopped || checking || runningEntry === null || Date.now() - lastCheckAt < MIN_GAP_MS) {
      return;
    }
    checking = true;
    lastCheckAt = Date.now();
    const result = await checkForNewBuild(read, runningEntry).catch((): BuildCheck => "unknown");
    checking = false;
    if (result === "not-custom") {
      // A later miss can be a publish in progress; only a first miss means a normal install.
      if (!markerSeen) stop();
      return;
    }
    markerSeen = true;
    if (result !== "new") return;
    ready = true;
    stop();
    for (const listener of listeners) listener();
  }

  return {
    isReady: () => ready,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1 && !stopped) {
        focusTarget.addEventListener("focus", onFocus);
        timer = setInterval(onFocus, CHECK_EVERY_MS);
        void check();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) detach();
      };
    },
  };
}

async function readFresh(path: string): Promise<string | null> {
  const response = await fetch(path, { cache: "no-store" });
  return response.ok ? response.text() : null;
}

let pageWatcher: ReturnType<typeof createNewBuildWatcher> | undefined;

function getPageWatcher() {
  pageWatcher ??= createNewBuildWatcher({
    read: readFresh,
    runningEntry: document.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null,
    focusTarget: window,
  });
  return pageWatcher;
}

export function useNewBuildReady(): boolean {
  const watcher = getPageWatcher();
  return useSyncExternalStore(watcher.subscribe, watcher.isReady, () => false);
}

export function reloadForNewBuild(): void {
  window.location.reload();
}
