import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { GlobalVoiceDock } from "./GlobalVoiceDock";
import { SidebarVoiceBadge } from "./SidebarVoiceBadge";
import { ThreadVoiceCallButton } from "./ThreadVoiceCallButton";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-alpha" as ThreadId);
const refB = scopeThreadRef(envId, "thread-beta" as ThreadId);
const keyA = scopedThreadKey(refA);
const keyB = scopedThreadKey(refB);

function useCleanVoiceStore(): Disposable {
  useVoiceModeStore.getState().resetAllForTests();
  return {
    [Symbol.dispose]() {
      useVoiceModeStore.getState().resetAllForTests();
    },
  };
}

describe("Voice Mode UI indicators & mute controls", () => {
  it("shows idle Voice button in header, joins call on click, shows speaking & muted states", async () => {
    using _voiceStore = useCleanVoiceStore();
    await using _screen = await render(
      <div>
        <ThreadVoiceCallButton threadRef={refA} threadTitle="Everything Hub" />
        <SidebarVoiceBadge threadKey={keyA} />
      </div>,
    );

    const headerButton = page.getByRole("button", { name: "Start voice mode" });
    await expect.element(headerButton).toBeInTheDocument();
    await expect.element(headerButton).toHaveAttribute("data-voice-call-button", "idle");

    // Sidebar badge must render nothing while Voice Mode is off.
    expect(document.querySelector("[data-sidebar-voice-badge]")).toBeNull();

    // Join voice call.
    await headerButton.click();

    const activeHeader = page.getByRole("button", { name: /Leave voice mode/i });
    await expect.element(activeHeader).toHaveAttribute("data-voice-call-button", "active");
    await expect.element(activeHeader).toHaveAttribute("aria-pressed", "true");

    // Sidebar badge now appears showing active listening state.
    const badge = document.querySelector("[data-sidebar-voice-badge]");
    expect(badge?.getAttribute("data-sidebar-voice-badge")).toBe("listening");

    // Simulate agent speaking on this thread.
    await act(async () => {
      useVoiceModeStore.getState().setSpeakingState({
        speakingThreadKey: keyA,
        speakingCaption: "Your build is ready.",
        speakingLevel: 0.6,
      });
    });
    await expect.element(activeHeader).toHaveAttribute("data-voice-call-button", "speaking");
    expect(
      document
        .querySelector("[data-sidebar-voice-badge]")
        ?.getAttribute("data-sidebar-voice-badge"),
    ).toBe("speaking");

    // Click sidebar badge to mute this thread independently.
    await act(async () => {
      useVoiceModeStore.getState().setSpeakingState({ speakingThreadKey: null });
    });
    const muteBtn = page.getByRole("button", { name: /click to mute/i });
    await muteBtn.click();
    expect(useVoiceModeStore.getState().sessions[keyA]?.muted).toBe(true);
    await expect.element(activeHeader).toHaveAttribute("data-voice-call-button", "muted");
    expect(
      document
        .querySelector("[data-sidebar-voice-badge]")
        ?.getAttribute("data-sidebar-voice-badge"),
    ).toBe("muted");
  });

  it("supports multiple concurrent voice threads with distinct listening vs watching indicators", async () => {
    using _voiceStore = useCleanVoiceStore();
    await using _screen = await render(
      <div>
        <div data-testid="row-a">
          <ThreadVoiceCallButton threadRef={refA} threadTitle="Hub" />
          <SidebarVoiceBadge threadKey={keyA} />
        </div>
        <div data-testid="row-b">
          <ThreadVoiceCallButton threadRef={refB} threadTitle="Vanguard" />
          <SidebarVoiceBadge threadKey={keyB} />
        </div>
      </div>,
    );

    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
    });

    await vi.waitFor(() => {
      const badgeA = document
        .querySelector('[data-testid="row-a"] [data-sidebar-voice-badge]')
        ?.getAttribute("data-sidebar-voice-badge");
      const badgeB = document
        .querySelector('[data-testid="row-b"] [data-sidebar-voice-badge]')
        ?.getAttribute("data-sidebar-voice-badge");
      expect(badgeA).toBe("watching");
      expect(badgeB).toBe("listening");
    });

    // Global mic mute updates header button state while keeping both threads active.
    await act(async () => {
      useVoiceModeStore.getState().toggleMicMuted();
    });
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([keyA, keyB]);
    expect(useVoiceModeStore.getState().micMuted).toBe(true);
  });

  it("renders GlobalVoiceDock with multi-thread chips, mic/speaker mute, PTT, collapse, and leave-all", async () => {
    using _voiceStore = useCleanVoiceStore();
    // Start mic-muted so headless browser never prompts for microphone permissions during UI test.
    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
    useVoiceModeStore.getState().patchSession(keyB, {
      directAudioSupported: true,
      inputRouteLabel: "Astra direct audio",
    });

    await using _screen = await render(<GlobalVoiceDock />);

    const dock = document.querySelector('[data-voice-dock="expanded"]');
    expect(dock).not.toBeNull();
    expect(document.querySelectorAll("[data-voice-thread-chip]").length).toBe(2);
    expect(dock?.textContent).toContain("Astra direct audio");

    // Toggle speaker mute button in dock.
    const speakerBtn = page.getByRole("button", { name: /Mute voice audio/i });
    await speakerBtn.click();
    expect(useVoiceModeStore.getState().speakerMuted).toBe(true);

    // Unmute speaker & switch to Push-to-Talk to verify Hold to talk control.
    await page.getByRole("button", { name: /Unmute voice audio/i }).click();
    expect(useVoiceModeStore.getState().speakerMuted).toBe(false);

    await act(async () => {
      useVoiceModeStore.getState().updateSettings({ captureMode: "push-to-talk" });
      useVoiceModeStore.getState().setMicMuted(false);
    });
    const pttBtn = page.getByRole("button", { name: "Hold to talk" });
    await expect.element(pttBtn).toBeInTheDocument();

    // Collapse dock to compact pill, then expand again.
    await page.getByRole("button", { name: "Minimize voice dock" }).click();
    expect(document.querySelector('[data-voice-dock="collapsed"]')).not.toBeNull();
    await page.getByRole("button", { name: "Expand voice dock" }).click();
    expect(document.querySelector('[data-voice-dock="expanded"]')).not.toBeNull();

    // Live real-time streaming transcript shows committed + tentative text while speaking.
    await act(async () => {
      useVoiceModeStore.getState().setMicMuted(true);
    });
    await act(async () => {
      useVoiceModeStore.getState().setMicState({
        micPhase: "speech-detected",
        micError: null,
        liveTranscript: "check the build",
        liveTranscriptTentative: "status now",
      });
    });
    const liveEl = document.querySelector("[data-voice-live-transcript]");
    expect(liveEl).not.toBeNull();
    expect(liveEl?.textContent).toContain("check the build");
    expect(liveEl?.textContent).toContain("status now");

    // Whispered thinking is labelled and italicized so it never reads as a real reply.
    await act(async () => {
      useVoiceModeStore.getState().setMicState({ micPhase: "idle", liveTranscript: "" });
      useVoiceModeStore.getState().setSpeakingState({
        speakingThreadKey: keyB,
        speakingKind: "whisper",
        speakingCaption: "Maybe the cache is stale.",
      });
    });
    expect(document.querySelector("[data-voice-status]")?.textContent).toBe("Thinking aloud");
    const whisperCaption = document.querySelector<HTMLElement>('[data-voice-whisper="true"]');
    expect(whisperCaption?.textContent).toBe("Maybe the cache is stale.");
    expect(whisperCaption?.classList.contains("italic")).toBe(true);
    await act(async () => {
      useVoiceModeStore.getState().setSpeakingState({ speakingKind: "reply" });
    });
    expect(document.querySelector("[data-voice-status]")?.textContent).toBe("Speaking");
    expect(document.querySelector("[data-voice-whisper]")).toBeNull();

    // End all voice calls cleans up dock completely.
    await page.getByRole("button", { name: "End voice mode" }).click();
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([]);
    expect(document.querySelector("[data-voice-dock]")).toBeNull();
  });
});
