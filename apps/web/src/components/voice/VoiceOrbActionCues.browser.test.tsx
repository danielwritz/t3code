import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { GlobalVoiceDock } from "./GlobalVoiceDock";

const envId = "env-local" as EnvironmentId;
const callRef = scopeThreadRef(envId, "thread-call" as ThreadId);
const kiteRef = scopeThreadRef(envId, "thread-kite" as ThreadId);
const gardenRef = scopeThreadRef(envId, "thread-garden" as ThreadId);
const lampsRef = scopeThreadRef(envId, "thread-lamps" as ThreadId);

function useCleanVoiceStore(): Disposable {
  useVoiceModeStore.getState().resetAllForTests();
  return {
    [Symbol.dispose]() {
      useVoiceModeStore.getState().resetAllForTests();
    },
  };
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe("Voice orb Call Helper action cues", () => {
  it("stacks Screen captured and up to 2 Call Helper cues without overlap in light and dark mode", async () => {
    using _voiceStore = useCleanVoiceStore();
    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: callRef, title: "Everything" });
    });
    await using _screen = await render(<GlobalVoiceDock />);

    // Idle: no shared cue area rendered.
    expect(document.querySelector("[data-voice-orb-cues]")).toBeNull();

    // Screen captured + 2 helper cues live in one shared status area with zero overlap.
    await act(async () => {
      const store = useVoiceModeStore.getState();
      store.recordScreenSightCapture({ snapshotId: "snap-cue", markCount: 1 });
      store.recordHelperActionCue({ kind: "started", title: "Fix the kite page" });
      store.recordHelperActionCue({
        kind: "sent",
        title: "Garden fence",
        threadRef: gardenRef,
      });
    });

    const status = page.getByRole("status");
    await expect.element(status).toBeVisible();

    const cueStack = document.querySelector<HTMLElement>("[data-voice-orb-cues]")!;
    expect(cueStack.getAttribute("role")).toBe("status");
    expect(getComputedStyle(cueStack).pointerEvents).toBe("none");

    const captureEl = document.querySelector<HTMLElement>("[data-screen-sight-captured]")!;
    expect(captureEl.textContent).toBe("Screen captured · 1 mark");
    const captureRect = captureEl.getBoundingClientRect();
    const helperEls = [...document.querySelectorAll<HTMLElement>("[data-voice-helper-cue]")];
    expect(helperEls.map((el) => el.textContent)).toEqual([
      "Started · Fix the kite page",
      "Sent to · Garden fence",
    ]);
    const firstRect = helperEls[0]!.getBoundingClientRect();
    const secondRect = helperEls[1]!.getBoundingClientRect();
    expect(rectsOverlap(captureRect, firstRect)).toBe(false);
    expect(rectsOverlap(firstRect, secondRect)).toBe(false);

    // A 3rd helper cue replaces the oldest, keeping at most 2, and reads cleanly in dark mode.
    document.documentElement.classList.add("dark");
    try {
      await act(async () => {
        useVoiceModeStore.getState().recordHelperActionCue({
          kind: "sent",
          title: "Porch lamps",
          threadRef: lampsRef,
        });
      });
      const updated = [...document.querySelectorAll<HTMLElement>("[data-voice-helper-cue]")];
      expect(updated).toHaveLength(2);
      expect(updated.map((el) => el.textContent)).toEqual([
        "Sent to · Garden fence",
        "Sent to · Porch lamps",
      ]);
      expect(updated[0]!.getBoundingClientRect().width).toBeGreaterThan(60);
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("opens the target thread when clicking either Started or Sent to cues and stays clear of header and Stop run", async () => {
    using _voiceStore = useCleanVoiceStore();
    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: callRef, title: "Everything" });
    });
    await using screen = await render(
      <div className="relative h-screen w-screen">
        <header data-test-header className="fixed inset-x-0 top-0 h-12" />
        <div
          data-voice-orb-anchor
          className="fixed right-4 bottom-4 left-4 flex h-24 items-end justify-end"
        >
          <button type="button" data-test-stop-run className="h-8 px-3">
            Stop run
          </button>
        </div>
        <GlobalVoiceDock />
      </div>,
    );

    let startedId: number | null = null;
    await act(async () => {
      const store = useVoiceModeStore.getState();
      startedId = store.recordHelperActionCue({ kind: "started", title: "Fix the kite page" });
      store.attachHelperActionCueThread(startedId!, kiteRef);
      store.recordHelperActionCue({
        kind: "sent",
        title: "Garden fence",
        threadRef: gardenRef,
      });
    });

    const cueStackRect = document
      .querySelector<HTMLElement>("[data-voice-orb-cues]")!
      .getBoundingClientRect();
    const headerRect = document
      .querySelector<HTMLElement>("[data-test-header]")!
      .getBoundingClientRect();
    const stopRect = document
      .querySelector<HTMLElement>("[data-test-stop-run]")!
      .getBoundingClientRect();
    expect(rectsOverlap(cueStackRect, headerRect)).toBe(false);
    expect(rectsOverlap(cueStackRect, stopRect)).toBe(false);

    // Click the Started cue to open the newly created thread.
    await page.getByRole("button", { name: /Started · Fix the kite page/ }).click();
    expect(screen.router?.state.location.pathname).toBe(`/${envId}/${kiteRef.threadId}`);
    expect(document.querySelectorAll("[data-voice-helper-cue]")).toHaveLength(1);

    // Click the Sent to cue to open the target thread.
    await page.getByRole("button", { name: /Sent to · Garden fence/ }).click();
    expect(screen.router?.state.location.pathname).toBe(`/${envId}/${gardenRef.threadId}`);
    expect(document.querySelector("[data-voice-orb-cues]")).toBeNull();
  });

  it("places Queued cues beside the orb when dragged to the header so clicks below pass through", async () => {
    using _voiceStore = useCleanVoiceStore();
    const initial = { width: window.innerWidth, height: window.innerHeight };
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(initial.width, initial.height),
    };
    await page.viewport(1280, 800);

    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: callRef, title: "Everything" });
    });

    let pageClicks = 0;
    await using screen = await render(
      <div className="fixed inset-0 bg-background text-foreground">
        <header className="h-12 border-b border-border" />
        <div className="mt-12 flex justify-center">
          <button
            type="button"
            data-test-below-header
            className="h-10 w-80 rounded-md border border-border"
            onClick={() => {
              pageClicks += 1;
            }}
          >
            Page action below header
          </button>
        </div>
        <GlobalVoiceDock />
      </div>,
    );

    // Drag the orb up into the header strip.
    const grip = document.querySelector<HTMLButtonElement>("[data-voice-orbs-grip]")!;
    const gripRect = grip.getBoundingClientRect();
    const startX = gripRect.left + gripRect.width / 2;
    const startY = gripRect.top + gripRect.height / 2;
    await act(async () => {
      grip.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: startX,
          clientY: startY,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 640,
          clientY: 28,
        }),
      );
      grip.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 640,
          clientY: 28,
        }),
      );
    });

    await act(async () => {
      useVoiceModeStore.getState().recordHelperActionCue({
        kind: "queued",
        title: "Paint the gate",
        threadRef: kiteRef,
      });
    });

    const cueStack = document.querySelector<HTMLElement>("[data-voice-orb-cues]")!;
    expect(cueStack.getAttribute("data-voice-orb-cues-side")).toBe("left");
    expect(getComputedStyle(cueStack).pointerEvents).toBe("none");
    expect(document.querySelector("[data-voice-helper-cue='queued']")?.textContent).toBe(
      "Queued · Paint the gate",
    );

    const belowBtn = document.querySelector<HTMLButtonElement>("[data-test-below-header]")!;
    expect(rectsOverlap(cueStack.getBoundingClientRect(), belowBtn.getBoundingClientRect())).toBe(
      false,
    );

    // Real click on the page button below the header succeeds cleanly.
    await page.getByRole("button", { name: "Page action below header" }).click();
    expect(pageClicks).toBe(1);

    // Clicking the Queued cue pill itself still opens the linked thread.
    await page.getByRole("button", { name: /Queued · Paint the gate/ }).click();
    expect(screen.router?.state.location.pathname).toBe(`/${envId}/${kiteRef.threadId}`);
  });
});
