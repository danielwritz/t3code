import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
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
import { AssistantDebuggerPanel } from "./AssistantDebuggerPanel";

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
