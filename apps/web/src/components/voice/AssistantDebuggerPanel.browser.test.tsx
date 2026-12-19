import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../../test/render";
import {
  beginAssistantTurn,
  recordAssistantActivation,
  recordTurnLatency,
  resetAssistantDebugForTests,
  useAssistantDebugStore,
} from "../../voice-mode/assistant/assistantDebugStore";
import type {
  ScreenSightV2ControlAction,
  ScreenSightV2DebugResponse,
} from "../../voice-mode/screenSight/screenSightBridge";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { AssistantDebuggerPanel } from "./AssistantDebuggerPanel";
import { closeAssistantDebuggerWindow, useAssistantDebuggerStore } from "./assistantDebuggerWindow";
import { GlobalVoiceDock } from "./GlobalVoiceDock";

const PAUSED_DEBUG: ScreenSightV2DebugResponse = {
  ok: true,
  protocolVersion: 2,
  state: "ambient",
  callId: null,
  pausedReason: null,
  capture: {
    backend: "wgc",
    targetFps: 8,
    actualFps: 7.9,
    ambientFrames: 12,
    ambientBytes: 640_000,
    burstFrames: 0,
    burstBytes: 0,
    lastCaptureMs: 6.1,
    targetWindowTitle: "Garden Fence — Paint Shop",
    targetMonitor: null,
  },
  cursor: {
    sampleRateHz: 60,
    samplesInRing: 600,
    screenXY: null,
    windowXY: null,
    dwellMs: 0,
    velocityPxS: 0,
    circling: false,
    uiaHint: null,
  },
  trigger: {
    lastUtterance: null,
    lastTriggerTier: "none",
    lastTriggerReason: null,
    tier0LatencyMs: null,
    lastJevMs: null,
    lastJevScores: null,
  },
  privacy: {
    allowJevApi: false,
    allowLocalGemini: true,
    winEventHookActive: true,
    blockedCount: 0,
    lastBlockedBy: null,
  },
  paperTrail: {
    logDir: "screen-sight-log",
    retentionHours: 72,
    maxBytes: 1_000_000_000,
    usedBytes: 0,
    refCount: 0,
    lastCleanupIso: null,
  },
  recentRefs: [],
};

function seedPaintShopTurn() {
  const turn = beginAssistantTurn({ words: "Ask the paint shop about fence stain" });
  recordAssistantActivation({ kind: "worker", status: "running", label: "Started Paint Shop" });
  recordAssistantActivation({
    kind: "second_look",
    status: "corrected",
    label: "Second Look",
    summary: "Garden Fence → Paint Shop",
    durationMs: 420,
    input: "Send to Garden Fence",
    output: "Send to Paint Shop",
    stages: [{ label: "Check", ms: 420 }],
  });
  recordTurnLatency({ turnId: turn, wait1SilenceMs: 700, wait2SttMs: 300, wait4HelperMs: 1_000 });
}

describe("AssistantDebuggerPanel", () => {
  it("opens on Live Activations, keeps Screen Sight controls one tab away, and moves by arrow keys", async () => {
    resetAssistantDebugForTests();
    const actions: ScreenSightV2ControlAction[] = [];
    await using screen = await render(
      <AssistantDebuggerPanel
        onClose={() => undefined}
        fetchDebug={async () => PAUSED_DEBUG}
        sendControl={async (action) => {
          actions.push(action);
          return null;
        }}
        pollIntervalMs={60_000}
      />,
    );

    await expect.element(screen.getByText(/No call turns yet/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    // Telemetry has loaded (header badge), yet its controls stay out of view on this tab.
    await expect.element(screen.getByText("Ambient")).toBeVisible();
    expect(screen.getByRole("button", { name: "Pause" }).query()).toBeNull();

    await screen.getByRole("tab", { name: "Screen Sight" }).click();
    await expect.element(screen.getByText("7.9 / 8.0 fps")).toBeVisible();
    await screen.getByRole("button", { name: "Pause" }).click();
    await screen.getByRole("button", { name: "Stop & wipe" }).click();
    expect(actions).toEqual(["pause", "stop"]);

    // After a mouse click inside the tab, arrow keys still move between tabs.
    await screen.getByRole("tab", { name: "Screen Sight" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(screen.getByRole("tab", { name: "Waterfall" })).toHaveFocus();
    await expect.element(screen.getByText(/No timed turns yet/)).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(screen.getByRole("tab", { name: "Activations" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("shows counts, a red-outlined corrected row with its local detail, a waterfall bar, and Clear", async () => {
    resetAssistantDebugForTests();
    await using screen = await render(
      <AssistantDebuggerPanel
        onClose={vi.fn()}
        fetchDebug={async () => PAUSED_DEBUG}
        pollIntervalMs={60_000}
      />,
    );
    await act(() => seedPaintShopTurn());

    await expect.element(screen.getByText("Tools fired 1 · corrected 1")).toBeVisible();
    await expect
      .element(screen.getByText("You: “Ask the paint shop about fence stain”"))
      .toBeVisible();
    const corrected = screen.getByRole("button", { name: /Second Look/ });
    expect(corrected.element().closest("[data-assistant-activation-flagged]")).not.toBeNull();
    const running = screen.getByRole("button", { name: /Started Paint Shop/ });
    expect(running.element().closest("[data-assistant-activation-flagged]")).toBeNull();

    await corrected.click();
    await expect.element(corrected).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Send to Paint Shop")).toBeVisible();

    await screen.getByRole("tab", { name: "Waterfall" }).click();
    await expect.element(screen.getByText("Dead air 2.00 s")).toBeVisible();
    await expect.element(screen.getByText("#1 700 ms · #2 300 ms · #4 1.00 s")).toBeVisible();

    await screen.getByRole("tab", { name: "Activations" }).click();
    await screen.getByRole("button", { name: "Clear" }).click();
    await expect.element(screen.getByText(/No call turns yet/)).toBeVisible();
    expect(useAssistantDebugStore.getState().turns).toHaveLength(0);
  });
});

/** A Porch Lamp call with the desktop app's pop-out bridge, reset after the test. */
function usePorchLampCall(bridge: Record<string, unknown>): Disposable {
  const stub = stubGlobal("desktopBridge", bridge);
  const reset = () => {
    closeAssistantDebuggerWindow();
    useAssistantDebuggerStore.setState({ popout: null, inline: false });
    useVoiceModeStore.getState().resetAllForTests();
  };
  reset();
  useVoiceModeStore.getState().joinThread({
    threadRef: scopeThreadRef("env-porch" as EnvironmentId, "thread-porch-lamp" as ThreadId),
    title: "Porch Lamp",
  });
  return {
    [Symbol.dispose]() {
      reset();
      stub[Symbol.dispose]();
    },
  };
}

const click = (element: Element | null | undefined) =>
  act(() => (element as HTMLElement | null | undefined)?.click());
const trigger = () => document.querySelector("[data-assistant-debugger-trigger]");
const openVoiceCard = () => click(document.querySelector("[data-voice-orbs-controls]"));

describe("Assistant debugger in its own window", () => {
  it("opens from the Voice Card, outlives the card, raises on a second press, and docks back", async () => {
    const bridge = {
      allowThreadPopout: vi.fn(async (_name: string) => undefined),
      revealThreadPopout: vi.fn(async (_name: string) => undefined),
      revealWindow: vi.fn(async () => undefined),
    };
    using _call = usePorchLampCall(bridge);
    using open = vi.spyOn(window, "open");
    const debug = vi.fn(async () => PAUSED_DEBUG);
    await using _screen = await render(<GlobalVoiceDock screenSightDebug={debug} />);

    await openVoiceCard();
    await click(trigger());
    await expect.poll(() => useAssistantDebuggerStore.getState().popout).not.toBeNull();
    const popout = useAssistantDebuggerStore.getState().popout!;
    expect(popout.name).toMatch(/^t3-assistant-debugger:\d+$/);
    expect(bridge.allowThreadPopout).toHaveBeenCalledWith(popout.name);
    expect(open).toHaveBeenCalledWith("about:blank", popout.name, "popup,width=560,height=720");
    expect(popout.window.document.title).toBe("Assistant debugger");
    const panel = popout.window.document.querySelector("[data-assistant-debugger='window']");
    expect(panel?.querySelector("[data-assistant-debugger-titlebar]")?.className).toContain(
      "drag-region",
    );
    await expect.poll(() => debug.mock.calls.length).toBeGreaterThan(0);
    expect(document.querySelector("[data-assistant-debugger]")).toBeNull();
    expect(trigger()?.getAttribute("data-assistant-debugger-trigger")).toBe("window");

    // Closing the Voice Card leaves the window open and drawing.
    await click(document.querySelector("[aria-label='Close voice card']"));
    expect(trigger()).toBeNull();
    expect(popout.window.closed).toBe(false);
    expect(
      popout.window.document.querySelector("[data-assistant-debugger='window']"),
    ).not.toBeNull();

    // A second press raises the same window instead of opening another.
    await openVoiceCard();
    await click(trigger());
    expect(bridge.revealThreadPopout).toHaveBeenCalledWith(popout.name);
    expect(open).toHaveBeenCalledTimes(1);

    // Dock inside card closes the window and shows the debugger in the card.
    await click(popout.window.document.querySelector("[data-assistant-debugger-dock]"));
    await expect.poll(() => popout.window.closed).toBe(true);
    expect(useAssistantDebuggerStore.getState().popout).toBeNull();
    expect(bridge.revealWindow).toHaveBeenCalled();
    expect(document.querySelector("[data-assistant-debugger]")).not.toBeNull();

    // Pop out to window moves it back out of the card.
    await click(document.querySelector("[data-assistant-debugger-popout]"));
    await expect.poll(() => useAssistantDebuggerStore.getState().popout).not.toBeNull();
    const second = useAssistantDebuggerStore.getState().popout!;
    expect(second.name).not.toBe(popout.name);
    expect(document.querySelector("[data-assistant-debugger]")).toBeNull();

    // The user closing the window ends it: nothing is left drawing or listening.
    await act(() => second.window.dispatchEvent(new Event("pagehide")));
    expect(useAssistantDebuggerStore.getState()).toMatchObject({ popout: null, inline: false });
    await expect.poll(() => second.window.closed).toBe(true);
    expect(trigger()?.getAttribute("data-assistant-debugger-trigger")).toBe("closed");
  });

  it("shows the debugger inside the card when the window is blocked", async () => {
    using _call = usePorchLampCall({
      allowThreadPopout: vi.fn(async () => undefined),
      revealThreadPopout: vi.fn(async () => undefined),
    });
    using _open = vi.spyOn(window, "open").mockReturnValue(null);
    await using _screen = await render(
      <GlobalVoiceDock screenSightDebug={async () => PAUSED_DEBUG} />,
    );

    await openVoiceCard();
    await click(trigger());
    await expect.poll(() => document.querySelector("[data-assistant-debugger]")).not.toBeNull();
    expect(useAssistantDebuggerStore.getState().popout).toBeNull();
    expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
  });
});
