import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createNewBuildWatcher } from "./newBuildCheck";

const RUNNING = "/assets/index-Aa11.js";
const MARKER = "v0.1.17-nightly.20990101.1 0123456789abcdef0123456789abcdef01234567\n";
const page = (entry: string) =>
  `<!doctype html><script>window.x=1</script><script type="module" crossorigin src="${entry}"></script>`;

function setup(files: Record<string, string | null>, runningEntry: string | null = RUNNING) {
  const reads: string[] = [];
  const read = vi.fn(async (path: string) => {
    reads.push(path);
    return files[path] ?? null;
  });
  const focus = new EventTarget();
  const watcher = createNewBuildWatcher({ read, runningEntry, focusTarget: focus });
  const changes = vi.fn();
  const unsubscribe = watcher.subscribe(changes);
  return { files, reads, focus, watcher, changes, unsubscribe };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const focusAfter = async (focus: EventTarget, ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  focus.dispatchEvent(new Event("focus"));
  await settle();
};

describe("createNewBuildWatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays quiet while the published build is the one running", async () => {
    const { reads, watcher, changes } = setup({
      "/.rings-version": MARKER,
      "/index.html": page(RUNNING),
    });
    await settle();
    expect(reads).toEqual(["/.rings-version", "/index.html"]);
    expect(watcher.isReady()).toBe(false);
    expect(changes).not.toHaveBeenCalled();
  });

  it("is ready once a newer build is published, then stops reading", async () => {
    const { files, reads, focus, watcher, changes } = setup({
      "/.rings-version": MARKER,
      "/index.html": page(RUNNING),
    });
    await settle();
    files["/index.html"] = page("/assets/index-Bb22.js");
    await focusAfter(focus, 60_000);
    expect(watcher.isReady()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);

    const readsWhenReady = reads.length;
    await focusAfter(focus, 60 * 60_000);
    expect(reads.length).toBe(readsWhenReady);
  });

  it("checks on focus at most once a minute and every five minutes on its own", async () => {
    const { reads, focus } = setup({ "/.rings-version": MARKER, "/index.html": page(RUNNING) });
    await settle();
    const markerReads = () => reads.filter((path) => path === "/.rings-version").length;
    expect(markerReads()).toBe(1);

    for (let i = 0; i < 5; i++) await focusAfter(focus, 1_000);
    expect(markerReads()).toBe(1);
    await focusAfter(focus, 60_000);
    expect(markerReads()).toBe(2);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(markerReads()).toBe(3);
  });

  it.each([
    ["a normal install that answers with its page", page(RUNNING)],
    ["a missing marker", null],
    ["a marker in an unknown format", "dev build\n"],
  ])("never reads again after %s", async (_name, marker) => {
    const { reads, focus, watcher } = setup({
      "/.rings-version": marker,
      "/index.html": page("/assets/index-Bb22.js"),
    });
    await settle();
    expect(reads).toEqual(["/.rings-version"]);
    await focusAfter(focus, 60_000);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(reads).toEqual(["/.rings-version"]);
    expect(watcher.isReady()).toBe(false);
  });

  it("shows nothing when the published page cannot be read, and tries again later", async () => {
    const { files, focus, watcher } = setup({ "/.rings-version": MARKER, "/index.html": null });
    await settle();
    expect(watcher.isReady()).toBe(false);

    files["/index.html"] = "<html>no entry script</html>";
    await focusAfter(focus, 60_000);
    expect(watcher.isReady()).toBe(false);

    files["/.rings-version"] = null;
    await focusAfter(focus, 60_000);
    expect(watcher.isReady()).toBe(false);

    files["/.rings-version"] = MARKER;
    files["/index.html"] = page("/assets/index-Bb22.js");
    await focusAfter(focus, 60_000);
    expect(watcher.isReady()).toBe(true);
  });

  it("treats a failed read as unknown", async () => {
    const read = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const watcher = createNewBuildWatcher({
      read,
      runningEntry: RUNNING,
      focusTarget: new EventTarget(),
    });
    watcher.subscribe(() => {});
    await settle();
    expect(watcher.isReady()).toBe(false);
  });

  it("reads nothing when the running page has no entry script", async () => {
    const { reads, focus } = setup({ "/.rings-version": MARKER }, null);
    await focusAfter(focus, 60 * 60_000);
    expect(reads).toEqual([]);
  });

  it("stops its timer and focus check when nothing listens", async () => {
    const { reads, focus, unsubscribe } = setup({
      "/.rings-version": MARKER,
      "/index.html": page(RUNNING),
    });
    await settle();
    unsubscribe();
    const before = reads.length;
    await focusAfter(focus, 60 * 60_000);
    expect(reads.length).toBe(before);
  });
});
