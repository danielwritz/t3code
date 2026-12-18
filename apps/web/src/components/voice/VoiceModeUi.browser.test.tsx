import "~/index.css";

import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import {
  CONCISE_VOICE_TEXT_HINT,
  DIRECT_AUDIO_CONCISE_PROMPT,
} from "../../voice-mode/voiceMessageFormat";
import { useVoiceTranscriptStore } from "../../voice-mode/voiceTranscriptStore";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { GlobalVoiceDock } from "./GlobalVoiceDock";
import { SidebarVoiceBadge } from "./SidebarVoiceBadge";
import { ThreadVoiceCallButton } from "./ThreadVoiceCallButton";
import { VoiceOrbAppearanceSettings } from "./VoiceOrbAppearanceSettings";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
import { ThreadVoiceCard } from "./VoiceOrbPopover";
import { VoiceSettingsPopover } from "./VoiceSettingsPopover";
import { VoiceUserMessageContent } from "./VoiceUserMessageContent";
import { ORB_CANVAS, readBarHalfHeights, readWavePeak } from "./voiceOrbModel";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-alpha" as ThreadId);
const refB = scopeThreadRef(envId, "thread-beta" as ThreadId);
const keyA = scopedThreadKey(refA);
const keyB = scopedThreadKey(refB);

const VOICE_SETTINGS_KEY = "t3code:voice-mode-settings:v1";

function useCleanVoiceStore(): Disposable {
  window.localStorage.removeItem(VOICE_SETTINGS_KEY);
  useVoiceModeStore.getState().resetAllForTests();
  return {
    [Symbol.dispose]() {
      window.localStorage.removeItem(VOICE_SETTINGS_KEY);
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

    const headerButton = page.getByRole("button", { name: "Start a call" });
    await expect.element(headerButton).toBeInTheDocument();
    await expect.element(headerButton).toHaveAttribute("data-voice-call-button", "idle");
    // The retired Call Desk button is gone: the header holds only the Voice button.
    expect(document.querySelector("[data-call-desk-button]")).toBeNull();
    expect(document.body.textContent).not.toContain("Call Desk");

    // Sidebar badge must render nothing while Voice Mode is off.
    expect(document.querySelector("[data-sidebar-voice-badge]")).toBeNull();

    // Join voice call.
    await headerButton.click();

    const activeHeader = page.getByRole("button", { name: /End call/i });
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
          <ThreadVoiceCallButton threadRef={refB} threadTitle="Library" />
          <SidebarVoiceBadge threadKey={keyB} />
        </div>
      </div>,
    );

    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
      useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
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

  it("draws a distinct mouth and colour for every orb state", async () => {
    const states = [
      "idle",
      "user-speaking",
      "user-pause",
      "speaking",
      "whisper",
      "working",
      "muted",
    ] as const;
    await using _screen = await render(
      <div>
        {states.map((state) => (
          <VoiceOrbGlyph
            key={state}
            state={state}
            palette={state === "speaking" ? "peach" : "violet"}
            level={0.7}
            badge={state === "muted" ? "mic-off" : null}
          />
        ))}
      </div>,
    );
    const orb = (state: string) =>
      document.querySelector<HTMLElement>(`[data-voice-orb][data-orb-state="${state}"]`)!;
    const bars = (state: string) =>
      readBarHalfHeights(orb(state).querySelector("[data-orb-path=bars]")!.getAttribute("d")!);
    const wavePeak = (state: string) =>
      readWavePeak(orb(state).querySelector("[data-orb-path=wave]")!.getAttribute("d")!);
    const shown = (state: string, part: "bars" | "wave") =>
      Number(orb(state).querySelector(`[data-orb-path=${part}]`)!.getAttribute("opacity"));

    expect(orb("user-speaking").dataset.orbMouth).toBe("bars");
    expect(orb("user-pause").dataset.orbMouth).toBe("dots");
    expect(orb("speaking").dataset.orbMouth).toBe("wave");
    expect(orb("idle").dataset.orbMouth).toBe("line");
    expect(orb("muted").dataset.orbBadge).toBe("mic-off");

    await vi.waitFor(() => {
      // Listening: 13 vertical bars, tall in the middle.
      expect(bars("user-speaking")).toHaveLength(13);
      expect(Math.max(...bars("user-speaking"))).toBeGreaterThan(4);
      expect(shown("user-speaking", "bars")).toBe(1);
      // Pause: the same 13 bars shrunk to dots.
      expect(Math.max(...bars("user-pause"))).toBeLessThan(0.3);
      // Speaking: a continuous wave, clearly taller than a whisper; idle stays a hand-drawn line
      // that only wobbles by a pencil's width.
      expect(wavePeak("speaking")).toBeGreaterThan(6);
      expect(shown("speaking", "wave")).toBe(1);
      expect(wavePeak("whisper")).toBeGreaterThan(1.2);
      expect(wavePeak("whisper")).toBeLessThan(wavePeak("speaking") / 1.8);
      expect(wavePeak("idle")).toBeLessThan(2.5);
      expect(wavePeak("working")).toBeLessThan(2.5);
    });

    // Even a resting line boils: its hand-drawn path changes as the 8 fps frames step.
    const idleWave = orb("idle").querySelector("[data-orb-path=wave]")!;
    const firstIdle = idleWave.getAttribute("d");
    await vi.waitFor(() => expect(idleWave.getAttribute("d")).not.toBe(firstIdle), {
      timeout: 1_000,
    });

    // Each palette draws its own shape: the speaking orb is a circle, the violet ones diamonds.
    expect(orb("speaking").dataset.voiceOrbShape).toBe("circle");
    expect(orb("idle").dataset.voiceOrbShape).toBe("diamond");
    expect(orb("idle").querySelector("[data-orb-part=disc]")!.tagName.toLowerCase()).toBe("path");

    // Speaking deepens the fill; listening keeps the soft pastel.
    await vi.waitFor(() => {
      const fill = (state: string) =>
        getComputedStyle(orb(state).querySelector("[data-orb-part=disc]")!).fill;
      expect(fill("speaking")).toBe("rgb(226, 120, 88)");
      expect(fill("idle")).toBe("rgb(206, 193, 240)");
    });

    // Daniel's preset: a 48px shape with 12px of mouth overhang on a 72×56 canvas, 3px strokes.
    await page.viewport(1280, 800);
    const box = orb("speaking").getBoundingClientRect();
    expect(box.width).toBe(72);
    expect(box.height).toBe(56);
    expect(orb("speaking").querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 72 56");
    expect(
      orb("speaking").querySelector("[data-orb-path=wave]")!.getAttribute("stroke-width"),
    ).toBe("3");
    expect(orb("whisper").querySelector("[data-orb-path=wave]")!.getAttribute("stroke-width")).toBe(
      "2.2",
    );
    // A full speaking wave reaches past the old 15.5px cap yet stays inside the canvas.
    let tallest = 0;
    await vi.waitFor(
      () => {
        const peak = wavePeak("speaking");
        expect(peak).toBeLessThan(ORB_CANVAS.cy - 1.5);
        tallest = Math.max(tallest, peak);
        expect(tallest).toBeGreaterThan(15.5);
      },
      { timeout: 4_000, interval: 20 },
    );
  });

  it("pairs any colour with any shape", async () => {
    await using _screen = await render(
      <div>
        <VoiceOrbGlyph palette="cyan" shape="hexagon" state="idle" />
        <VoiceOrbGlyph palette="peach" shape="clover" state="speaking" level={0.5} />
        <VoiceOrbGlyph palette="violet" state="idle" />
      </div>,
    );
    const orbs = [...document.querySelectorAll<HTMLElement>("[data-voice-orb]")];
    expect(orbs.map((orb) => [orb.dataset.voiceOrbPalette, orb.dataset.voiceOrbShape])).toEqual([
      ["cyan", "hexagon"],
      ["peach", "clover"],
      ["violet", "diamond"],
    ]);
    // The hexagon draws six rounded corners; the colour stays cyan's.
    const body = orbs[0]!.querySelector("[data-orb-part=disc]")!.getAttribute("d")!;
    expect(body.match(/Q/g)).toHaveLength(6);
    await vi.waitFor(() => {
      expect(getComputedStyle(orbs[0]!.querySelector("[data-orb-part=disc]")!).fill).toBe(
        "rgb(179, 224, 236)",
      );
      expect(getComputedStyle(orbs[1]!.querySelector("[data-orb-part=disc]")!).fill).toBe(
        "rgb(226, 120, 88)",
      );
    });
  });

  it("picks orb shapes and colours in Settings → Voice and shows them live", async () => {
    using _voiceStore = useCleanVoiceStore();
    await page.viewport(1280, 800);
    await using screen = await render(<VoiceOrbAppearanceSettings />);
    const settings = () => useVoiceModeStore.getState().settings;
    const preview = (item: string) =>
      document.querySelector<HTMLElement>(
        `[data-voice-orb-preview-item="${item}"] [data-voice-orb]`,
      )!;

    await expect.element(screen.getByRole("heading", { name: "Voice orbs" })).toBeVisible();
    // The retired Call Desk preview orb and pickers are gone.
    expect(document.querySelector('[data-voice-orb-preview-item="call-desk"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Call Desk");
    // Defaults: the first sample thread wears Daniel's amber hexagon, speaking in the preview.
    expect(preview("preview-thread-1").dataset.voiceOrbPalette).toBe("amber");
    expect(preview("preview-thread-1").dataset.voiceOrbShape).toBe("hexagon");
    expect(preview("preview-thread-1").dataset.orbState).toBe("speaking");
    // Auto samples stand apart from each other.
    const samples = ["preview-thread-1", "preview-thread-2", "preview-thread-3"];
    expect(new Set(samples.map((item) => preview(item).dataset.voiceOrbPalette)).size).toBe(3);
    expect(new Set(samples.map((item) => preview(item).dataset.voiceOrbShape)).size).toBe(3);

    // The preview state toggle switches the first orb's mouth.
    await screen
      .getByRole("group", { name: "Preview state" })
      .getByRole("button", {
        name: "Listening",
      })
      .click();
    await vi.waitFor(() => expect(preview("preview-thread-1").dataset.orbMouth).toBe("bars"));

    // A fixed default applies to every sample, live and saved.
    const shapes = screen.getByRole("group", { name: "Orb shape" });
    await expect
      .element(shapes.getByRole("button", { name: "Auto shape" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen
      .getByRole("group", { name: "Orb colour" })
      .getByRole("button", { name: "Violet" })
      .click();
    await shapes.getByRole("button", { name: "Clover" }).click();
    expect(settings()).toMatchObject({ threadOrbPalette: "violet", threadOrbShape: "clover" });
    await vi.waitFor(() => {
      for (const item of samples) {
        expect(preview(item).dataset.voiceOrbPalette).toBe("violet");
        expect(preview(item).dataset.voiceOrbShape).toBe("clover");
      }
    });
    const saved = JSON.parse(window.localStorage.getItem(VOICE_SETTINGS_KEY)!);
    expect(saved).toMatchObject({ threadOrbPalette: "violet", threadOrbShape: "clover" });

    // Reset puts Daniel's preset back.
    await screen.getByRole("button", { name: "Reset orbs" }).click();
    expect(settings()).toMatchObject({ threadOrbPalette: "auto", threadOrbShape: "auto" });
    await vi.waitFor(() => {
      expect(preview("preview-thread-1").dataset.voiceOrbPalette).toBe("amber");
      expect(preview("preview-thread-1").dataset.voiceOrbShape).toBe("hexagon");
    });

    // Spoken acknowledgments defaults to on and toggles cleanly in Settings → Voice.
    const ackSwitch = screen.getByRole("switch", { name: "Spoken acknowledgments" });
    await expect.element(ackSwitch).toBeChecked();
    await ackSwitch.click();
    expect(settings().spokenAcknowledgments).toBe(false);
  });

  it("shows each Thread Voice session as its own coloured orb; the … button opens full cards that pin", async () => {
    using _voiceStore = useCleanVoiceStore();
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
    // Mute the mic before render so headless browser never prompts for microphone permissions.
    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().patchSession(keyB, {
      directAudioSupported: true,
      inputRouteLabel: "Astra direct audio",
    });

    await using _screen = await render(<GlobalVoiceDock />);

    // One cluster, no old corner dock, one orb per thread in its own colour.
    expect(document.querySelectorAll("[data-voice-orbs]").length).toBe(1);
    expect(document.querySelector("[data-voice-dock]")).toBeNull();
    const orbButtons = [...document.querySelectorAll<HTMLElement>("[data-voice-orb-button]")];
    expect(orbButtons.map((orb) => orb.dataset.voiceOrbButton)).toEqual([keyA, keyB]);
    const palettes = orbButtons.map((orb) =>
      orb.querySelector("[data-voice-orb]")?.getAttribute("data-voice-orb-palette"),
    );
    // Design Lab preset order: amber first, cyan second.
    expect(palettes).toEqual(["amber", "cyan"]);
    // The first thread uses the amber hexagon.
    const firstGlyph = orbButtons[0]!.querySelector<HTMLElement>("[data-voice-orb]")!;
    expect(firstGlyph.dataset.voiceOrbPalette).toBe("amber");
    expect(firstGlyph.dataset.voiceOrbShape).toBe("hexagon");
    expect(document.querySelector("[data-call-desk]")).toBeNull();
    // Library holds the (muted) mic; Hub is watching, so it does not hear the user either.
    const orbState = (key: string) =>
      document
        .querySelector(`[data-voice-orb-button="${key}"] [data-voice-orb]`)
        ?.getAttribute("data-orb-state");
    expect(orbState(keyB)).toBe("muted");
    expect(orbState(keyA)).toBe("muted");

    // Hover raises the small card; leaving drops it after a short grace.
    const orbA = page.getByRole("button", { name: /^Hub voice:/ });
    const orbB = page.getByRole("button", { name: /^Library voice:/ });
    const card = page.getByRole("region", { name: "Voice card" });
    await orbA.hover();
    await expect.element(card).toMatchTextContent(/Hub/);
    await expect.element(card).toHaveAttribute("data-voice-card-size", "mini");
    await commands.resetPointer();
    await expect.element(card).not.toBeInTheDocument();

    // The … button opens the full card. With it open, hovering Hub shows Hub's full card, and
    // pinning it keeps it; hovering Library previews it for a moment, then Hub's card returns.
    await page.getByRole("button", { name: "Open voice controls" }).click();
    await expect.element(card).toHaveAttribute("data-voice-card-size", "full");
    await orbA.hover();
    await expect.element(card).toMatchTextContent(/Hub/);
    await expect.element(card).toMatchTextContent(/Watching/);
    await card.getByRole("button", { name: "Pin card open" }).click();
    await expect.element(orbA).toHaveAttribute("data-orb-pinned", "true");
    await orbB.hover();
    await expect.element(card).toMatchTextContent(/Astra direct audio/);
    await commands.resetPointer();
    await expect.element(card).toMatchTextContent(/Hub/);
    await expect.element(card).not.toMatchTextContent(/Astra direct audio/);

    // The card's settings pick Hub's own orb shape and colour, live on its orb.
    await card.getByRole("button", { name: "Voice mode settings" }).click();
    const orbShape = page.getByRole("group", { name: "Orb shape" });
    await orbShape.getByRole("button", { name: "Hexagon" }).click();
    await page
      .getByRole("group", { name: "Orb colour" })
      .getByRole("button", { name: "Mint" })
      .click();
    expect(useVoiceModeStore.getState().settings.perThreadOrb[keyA]).toEqual({
      shape: "hexagon",
      palette: "mint",
    });
    const hubGlyph = () =>
      document.querySelector<HTMLElement>(`[data-voice-orb-button="${keyA}"] [data-voice-orb]`)!;
    await vi.waitFor(() => {
      expect(hubGlyph().dataset.voiceOrbShape).toBe("hexagon");
      expect(hubGlyph().dataset.voiceOrbPalette).toBe("mint");
    });
    await orbShape.getByRole("button", { name: "Auto shape" }).click();
    expect(useVoiceModeStore.getState().settings.perThreadOrb[keyA]).toEqual({ palette: "mint" });
    await userEvent.keyboard("{Escape}");
    await expect.element(orbShape).not.toBeInTheDocument();

    // Unmuting Hub gives it the mic (no separate Focus mic); speaker mute and push-to-talk live in the card.
    expect(card.getByRole("button", { name: "Focus mic" }).query()).toBeNull();
    await card.getByRole("button", { name: "Unmute microphone", exact: true }).click();
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyA);
    await expect
      .element(card.getByRole("button", { name: "Mute microphone (Alt+M)" }))
      .toBeInTheDocument();
    await card.getByRole("button", { name: /Mute voice audio/i }).click();
    expect(useVoiceModeStore.getState().speakerMuted).toBe(true);
    await card.getByRole("button", { name: /Unmute voice audio/i }).click();
    expect(useVoiceModeStore.getState().speakerMuted).toBe(false);
    await act(async () => {
      useVoiceModeStore.getState().updateSettings({ captureMode: "push-to-talk" });
      useVoiceModeStore.getState().setMicMuted(false);
    });
    await expect.element(card.getByRole("button", { name: "Hold to talk" })).toBeInTheDocument();

    // The subtitle under the orbs: live words while the user talks.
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
    const subtitle = () => document.querySelector<HTMLElement>("[data-voice-subtitle]");
    expect(subtitle()?.dataset.voiceSubtitle).toBe("live");
    expect(subtitle()?.textContent).toContain("check the build");
    expect(subtitle()?.textContent).toContain("status now");

    // Whispered thinking: gentle wave on Library's orb, italic caption in its colour, muted.
    await act(async () => {
      useVoiceModeStore.getState().setMicState({ micPhase: "idle", liveTranscript: "" });
      useVoiceModeStore.getState().setSpeakingState({
        speakingThreadKey: keyB,
        speakingKind: "whisper",
        speakingCaption: "Maybe the cache is stale.",
      });
    });
    expect(orbState(keyB)).toBe("whisper");
    expect(subtitle()?.dataset.voiceSubtitle).toBe("whisper");
    expect(subtitle()?.textContent).toBe("Maybe the cache is stale.");
    expect(subtitle()?.querySelector("span")?.classList.contains("italic")).toBe(true);
    expect(subtitle()?.dataset.voiceOrbPalette).toBe(palettes[1]);
    await expect
      .element(page.getByRole("button", { name: "Library voice: Whispering" }))
      .toBeInTheDocument();

    // A real reply: deep colour, full sine, a ticker caption with the sigmoid feather.
    await act(async () => {
      useVoiceModeStore.getState().setSpeakingState({ speakingKind: "reply", speakingLevel: 0.6 });
    });
    expect(orbState(keyB)).toBe("speaking");
    expect(subtitle()?.dataset.voiceSubtitle).toBe("speaking");
    expect(
      subtitle()?.querySelector<HTMLElement>("[data-voice-caption-mask]")?.style.maskImage,
    ).toContain("0.18");
    expect(document.querySelector("[data-voice-whisper]")).toBeNull();

    // Hang up all ends voice mode and the cluster goes away.
    await card.getByRole("button", { name: "Hang up all calls" }).click();
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([]);
    expect(document.querySelector("[data-voice-orbs]")).toBeNull();
  });

  it("drags the orb cluster within the viewport and a double-click on the grip sends it home", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    useVoiceModeStore.getState().setMicMuted(true);
    await using _screen = await render(
      <div>
        <div data-testid="corner" className="fixed top-0 left-0 size-3" />
        <GlobalVoiceDock />
      </div>,
    );
    const cluster = document.querySelector<HTMLElement>("[data-voice-orbs]")!;
    const home = cluster.getBoundingClientRect();
    expect(home.left + home.width / 2).toBeCloseTo(640, -1);
    expect(cluster.dataset.voiceOrbsOffset).toBe("0,0");

    const grip = page.getByRole("button", { name: /Move voice orbs/ });
    await grip.hover();
    await commands.pointerDown();
    await page.getByTestId("corner").hover();
    await commands.pointerUp();

    // Dragged into the top-left corner, but held inside the 8px safe margin.
    await vi.waitFor(() => {
      const rect = cluster.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(7.5);
      expect(rect.top).toBeGreaterThanOrEqual(7.5);
      expect(rect.left).toBeLessThan(40);
      expect(rect.top).toBeLessThan(40);
    });

    // Near the top, opening voice controls puts the card downwards so it stays on screen.
    await page.getByRole("button", { name: "Open voice controls" }).click();
    const card = page.getByRole("region", { name: "Voice card" });
    await expect.element(card).toHaveAttribute("data-placement", "below");
    const cardRect = card.element().getBoundingClientRect();
    expect(cardRect.left).toBeGreaterThanOrEqual(7.5);

    // Reset (shown once moved) and a double-click on the grip both send it home.
    await page.getByRole("button", { name: "Put voice orbs back above the composer" }).click();
    await expect
      .element(page.getByRole("group", { name: "Voice orbs" }))
      .toHaveAttribute("data-voice-orbs-offset", "0,0");
    await grip.hover();
    await commands.pointerDown();
    await page.getByTestId("corner").hover();
    await commands.pointerUp();
    await expect
      .element(page.getByRole("group", { name: "Voice orbs" }))
      .not.toHaveAttribute("data-voice-orbs-offset", "0,0");
    await grip.dblClick();
    await expect
      .element(page.getByRole("group", { name: "Voice orbs" }))
      .toHaveAttribute("data-voice-orbs-offset", "0,0");
    await expect.element(card).toHaveAttribute("data-placement", "above");
  });

  it("clicks a Thread Voice orb to mute and unmute the mic in one click without opening a popover", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    // Mute before render so headless browser does not prompt for a real mic before the click.
    useVoiceModeStore.getState().setMicMuted(true);

    await using _screen = await render(<GlobalVoiceDock />);

    const orbButton = page.getByRole("button", { name: /^Hub voice:/ });
    const card = page.getByRole("region", { name: "Voice card" });
    const glyph = () =>
      document.querySelector<HTMLElement>(`[data-voice-orb-button="${keyA}"] [data-voice-orb]`)!;

    expect(useVoiceModeStore.getState().micMuted).toBe(true);
    expect(glyph().dataset.voiceOrbPalette).toBe("amber");
    expect(glyph().dataset.voiceOrbShape).toBe("hexagon");
    expect(glyph().dataset.orbState).toBe("muted");
    expect(glyph().dataset.orbBadge).toBe("mic-off");
    await expect.element(orbButton).toHaveAttribute("aria-pressed", "true");

    // One click unmutes immediately without opening or pinning the card.
    await orbButton.click();
    expect(useVoiceModeStore.getState().micMuted).toBe(false);
    await expect.element(orbButton).toHaveAttribute("aria-pressed", "false");
    await expect.element(orbButton).toHaveAttribute("data-orb-pinned", "false");
    await expect.element(card).not.toBeInTheDocument();

    // Clicking again mutes immediately and restores the muted look + mic-off badge.
    await orbButton.click();
    expect(useVoiceModeStore.getState().micMuted).toBe(true);
    expect(glyph().dataset.orbState).toBe("muted");
    expect(glyph().dataset.orbBadge).toBe("mic-off");
    await expect.element(orbButton).toHaveAttribute("aria-pressed", "true");
    await expect.element(orbButton).toHaveAttribute("data-orb-pinned", "false");
    await expect.element(card).not.toBeInTheDocument();
  });

  const startOrders = [
    { name: "Garden then Library", first: refA, second: refB },
    { name: "Library then Garden", first: refB, second: refA },
  ] as const;
  const titleOf = (ref: typeof refA) => (ref === refA ? "Garden" : "Library");
  /** True when the orb reports its own call as muted (the button is pressed). */
  const orbMuted = (key: string) => {
    const button = document.querySelector<HTMLElement>(`[data-voice-orb-button="${key}"]`)!;
    return button.getAttribute("aria-pressed") === "true";
  };

  /** True when the orb's fill is grey: no channel stands out, whatever the orb's colour. */
  const orbGrey = (key: string) => {
    const disc = document.querySelector(`[data-voice-orb-button="${key}"] [data-orb-part="disc"]`)!;
    const channels = (getComputedStyle(disc).fill.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const scale = Math.max(...channels) > 1 ? 255 : 1;
    return (Math.max(...channels) - Math.min(...channels)) / scale < 0.06;
  };

  it("hovering an orb shows a small card: the call's name, Mute or Unmute, and Hang up", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    const garden = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Garden" });
    const library = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Library" });
    // Mute before render so headless browser does not prompt for a real mic.
    useVoiceModeStore.getState().setMicMuted(true);
    await using _screen = await render(<GlobalVoiceDock />);

    const card = page.getByRole("region", { name: "Voice card" });
    const cardButtons = () =>
      [...card.element().querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent,
      );
    await page.getByRole("button", { name: /^Garden voice:/ }).hover();
    await expect.element(card).toHaveAttribute("data-voice-card-size", "mini");
    // Garden does not hold the mic, so its button carries no Alt+M hint.
    expect(cardButtons()).toEqual(["Garden", "Unmute microphone", "Hang up Garden"]);

    // Pressing inside the small card acts, and it stays small.
    await card.getByRole("button", { name: "Unmute microphone" }).click();
    await expect.element(card).toHaveAttribute("data-voice-card-size", "mini");
    expect(cardButtons()).toEqual(["Garden", "Mute microphone (Alt+M)", "Hang up Garden"]);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(garden);
    expect(orbMuted(library)).toBe(true);

    // The … button still reaches everything else.
    await commands.resetPointer();
    await page.getByRole("button", { name: "Open voice controls" }).click();
    await expect.element(card).toHaveAttribute("data-voice-card-size", "full");
    await expect
      .element(card.getByRole("button", { name: /Mute voice audio/ }))
      .toBeInTheDocument();
    await expect.element(card.getByRole("button", { name: "Voice mode settings" })).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Hang up Garden" })).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Hang up all calls" })).toBeVisible();
    await page.getByRole("button", { name: "Hide voice controls" }).click();

    // Hang up in Library's small card ends Library only.
    await page.getByRole("button", { name: /^Library voice:/ }).hover();
    await expect.element(card).toMatchTextContent(/Library/);
    await card.getByRole("button", { name: "Hang up Library" }).click();
    await expect.element(card).not.toBeInTheDocument();
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([garden]);
    expect(orbMuted(garden)).toBe(false);
  });

  it("says under the orbs and in the card who has the words after the fast helper", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    const store = () => useVoiceModeStore.getState();
    const handOffAt = new Date("2026-06-01T21:00:00Z").getTime();
    vi.setSystemTime(handOffAt + 2_000);
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    const garden = store().joinThread({ threadRef: refA, title: "Garden lamps" });
    store().setMicMuted(true);
    // Without the fast helper the line stays as it was.
    store().patchSession(garden, { phase: "thinking" });
    await using _screen = await render(<GlobalVoiceDock />);
    const caption = () => document.querySelector("[data-voice-subtitle]")?.textContent?.trim();
    await expect.poll(caption).toBe("Working on it…");

    // A failed fast reply: the failure first for a moment, then who is working.
    await act(async () => {
      store().patchSession(garden, {
        wordsHandled: { to: "thread", fastFailed: true, atMs: handOffAt },
      });
    });
    expect(caption()).toBe("Could not answer · Garden lamps has your words");
    // The note ends at its own time, 2.5 s after the hand-off.
    vi.setSystemTime(handOffAt + 2_600);
    await expect.poll(caption).toBe("Garden lamps is working on it…");
    await page.getByRole("button", { name: "Open voice controls" }).click();
    await expect
      .poll(() => document.querySelector("[data-voice-speaker-line]")?.textContent)
      .toMatch(/^Could not answer · Garden lamps/);
  });

  it("moves a call from its card to the thread on screen and back to Everything, mute kept", async () => {
    using _voiceStore = useCleanVoiceStore();
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Everything" });
    // Muted, so the headless browser never asks for a mic or plays the spoken line.
    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().setSpeakerMuted(true);
    const moved: string[] = [];
    const card = (threadKey: string) => (
      <ThreadVoiceCard
        threadKey={threadKey}
        pinned
        onTogglePin={() => {}}
        onClose={() => {}}
        moveHere={threadKey === keyA ? { threadRef: refB, title: "Garden" } : null}
        backToEverything={threadKey === keyB ? { threadRef: refA, title: "Everything" } : null}
        onMoved={(key) => moved.push(key)}
      />
    );
    await using screen = await render(card(keyA));
    const state = () => useVoiceModeStore.getState();

    expect(page.getByRole("button", { name: "Back to Everything" }).query()).toBeNull();
    await page.getByRole("button", { name: "Move call here" }).click();
    expect(moved).toEqual([keyB]);
    expect(state().sessionOrder).toEqual([keyB]);
    expect(state().micTargetKey).toBe(keyB);
    expect(state().micMuted).toBe(true);
    expect(state().speakerMuted).toBe(true);
    expect(state().sessions[keyB]?.lastCaption).toBe("You’re now talking to Garden.");

    await screen.rerender(card(keyB));
    expect(page.getByRole("button", { name: "Move call here" }).query()).toBeNull();
    await page.getByRole("button", { name: "Back to Everything" }).click();
    expect(moved).toEqual([keyB, keyA]);
    expect(state().sessionOrder).toEqual([keyA]);
    expect(state().micMuted).toBe(true);
    expect(state().sessions[keyA]?.lastCaption).toBe("You’re now talking to Everything.");

    await screen.rerender(card(keyA));
    await page.getByRole("button", { name: "Hang up Everything" }).click();
    expect(state().sessionOrder).toEqual([]);
    expect(state().transferredFrom).toEqual({});
  });

  const secondCallCases = startOrders.flatMap((order) => [
    { ...order, firstMuted: false, firstState: "live" },
    { ...order, firstMuted: true, firstState: "muted" },
  ]);
  it.each(secondCallCases)(
    "starting a second call mutes the $firstState open one, so only the new call hears ($name)",
    async (order) => {
      const firstMuted = order.firstMuted;
      await page.viewport(1280, 800);
      using _voiceStore = useCleanVoiceStore();
      const first = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.first, title: titleOf(order.first) });
      if (firstMuted) useVoiceModeStore.getState().setMicMuted(true);
      await using _screen = await render(<GlobalVoiceDock />);
      expect(orbMuted(first)).toBe(firstMuted);

      let second = "";
      await act(async () => {
        second = useVoiceModeStore
          .getState()
          .joinThread({ threadRef: order.second, title: titleOf(order.second) });
      });

      await vi.waitFor(() => {
        expect(orbMuted(second)).toBe(false);
        expect(orbMuted(first)).toBe(true);
      });
      const firstGlyph = document.querySelector<HTMLElement>(
        `[data-voice-orb-button="${first}"] [data-voice-orb]`,
      )!;
      expect(firstGlyph.dataset.orbState).toBe("muted");
      expect(firstGlyph.dataset.orbBadge).toBe("mic-off");
      expect(useVoiceModeStore.getState().micTargetKey).toBe(second);
      expect(useVoiceModeStore.getState().micMuted).toBe(false);
    },
  );

  it.each(startOrders)(
    "hanging up the call that hears you leaves the other orb muted ($name)",
    async (order) => {
      await page.viewport(1280, 800);
      using _voiceStore = useCleanVoiceStore();
      const first = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.first, title: titleOf(order.first) });
      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: titleOf(order.second) });
      // Mute before render so headless browser does not prompt for a real mic.
      useVoiceModeStore.getState().setMicMuted(true);
      await using _screen = await render(<GlobalVoiceDock />);
      // The second call hears the user; then the user hangs it up.
      await act(async () => {
        useVoiceModeStore.getState().toggleThreadMic(second);
      });
      expect(orbMuted(second)).toBe(false);
      await act(async () => {
        useVoiceModeStore.getState().leaveThread(second);
      });

      await vi.waitFor(() => {
        expect(document.querySelector(`[data-voice-orb-button="${second}"]`)).toBeNull();
        expect(orbMuted(first)).toBe(true);
      });
      const glyph = document.querySelector<HTMLElement>(
        `[data-voice-orb-button="${first}"] [data-voice-orb]`,
      )!;
      expect(glyph.dataset.orbState).toBe("muted");
      expect(glyph.dataset.orbBadge).toBe("mic-off");
      expect(useVoiceModeStore.getState().micMuted).toBe(true);
    },
  );

  it.each(startOrders)(
    "clicking an orb mutes or unmutes that orb's call, not the newest one ($name)",
    async (order) => {
      await page.viewport(1280, 800);
      using _voiceStore = useCleanVoiceStore();
      const first = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.first, title: titleOf(order.first) });
      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: titleOf(order.second) });
      // Mute before render so headless browser does not prompt for a real mic before the clicks.
      useVoiceModeStore.getState().setMicMuted(true);
      await using _screen = await render(<GlobalVoiceDock />);

      const firstOrb = page.getByRole("button", {
        name: new RegExp(`^${titleOf(order.first)} voice:`),
      });
      const secondOrb = page.getByRole("button", {
        name: new RegExp(`^${titleOf(order.second)} voice:`),
      });
      expect(orbMuted(first)).toBe(true);
      expect(orbMuted(second)).toBe(true);

      await vi.waitFor(() => expect([orbGrey(first), orbGrey(second)]).toEqual([true, true]));

      // Click the older call: it alone hears, and only it gets its colour back.
      await firstOrb.click();
      await expect.element(firstOrb).toHaveAttribute("aria-pressed", "false");
      await expect.element(secondOrb).toHaveAttribute("aria-pressed", "true");
      expect(useVoiceModeStore.getState().micTargetKey).toBe(first);
      await vi.waitFor(() => expect([orbGrey(first), orbGrey(second)]).toEqual([false, true]));

      // Click it again: it mutes and turns grey; the newest call stays muted.
      await firstOrb.click();
      await expect.element(firstOrb).toHaveAttribute("aria-pressed", "true");
      await expect.element(secondOrb).toHaveAttribute("aria-pressed", "true");
      await vi.waitFor(() => expect([orbGrey(first), orbGrey(second)]).toEqual([true, true]));

      // Click the newest call: it alone hears.
      await secondOrb.click();
      await expect.element(secondOrb).toHaveAttribute("aria-pressed", "false");
      await expect.element(firstOrb).toHaveAttribute("aria-pressed", "true");
      expect(useVoiceModeStore.getState().micTargetKey).toBe(second);

      // Back to the older call: the mic moves, the newest call goes quiet.
      await firstOrb.click();
      await expect.element(firstOrb).toHaveAttribute("aria-pressed", "false");
      await expect.element(secondOrb).toHaveAttribute("aria-pressed", "true");
      expect(useVoiceModeStore.getState().sessionOrder).toEqual([first, second]);
    },
  );
});

type TimelineEntry = ComponentProps<typeof MessagesTimeline>["timelineEntries"][number];

const CREATED_AT = "2026-12-14T21:12:28.000Z";
/** Two seconds of 16 kHz mono 16-bit silence, as Voice Mode records it. */
const VOICE_WAV_BYTES = 44 + 2 * 32_000;
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";

function voiceMessage(
  id: string,
  text: string,
  clip: { readonly id: string; readonly name: string } | null,
): TimelineEntry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...(clip
        ? {
            attachments: [
              {
                type: "file",
                id: clip.id,
                name: clip.name,
                mimeType: "audio/wav",
                sizeBytes: VOICE_WAV_BYTES,
                previewUrl: SILENT_WAV,
              },
            ],
          }
        : {}),
    },
  } as TimelineEntry;
}

function renderVoiceTimeline(entries: ReadonlyArray<TimelineEntry>) {
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 760px; display: flex; flex-direction: column;";
  return render(
    <MessagesTimeline
      isWorking={false}
      listRef={createRef<LegendListRef | null>()}
      latestRun={null}
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey={`env-local:thread-voice-${Math.random().toString(36).slice(2)}`}
      onOpenThread={() => {}}
      onForkFromRun={async () => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={envId}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      onAnchorSizeChanged={() => {}}
      contentInsetEndAdjustment={0}
      emptyPlaceholderInset={0}
      liveFollowEnabled
      onIsAtEndChange={() => {}}
      timelineEntries={[...entries]}
    />,
    { container },
  );
}

function useCleanTranscripts(): Disposable {
  useVoiceTranscriptStore.getState().resetForTests();
  return { [Symbol.dispose]: () => useVoiceTranscriptStore.getState().resetForTests() };
}

describe("Voice turns in the timeline", () => {
  it("shows a Direct Provider Audio turn as its transcript with the clip tucked away", async () => {
    using _transcripts = useCleanTranscripts();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    useVoiceTranscriptStore.getState().setReadyTranscript(
      {
        messageId: "voice-ready",
        attachmentId: "clip-ready",
        attachmentName: "voice-mxo377rn.wav",
      },
      "Can you check why the nightly build failed?",
    );
    await using screen = await renderVoiceTimeline([
      voiceMessage("voice-ready", DIRECT_AUDIO_CONCISE_PROMPT, {
        id: "clip-ready",
        name: "voice-mxo377rn.wav",
      }),
    ]);

    const bubble = screen.container.querySelector('[data-voice-user-message="ready"]');
    await expect
      .element(page.getByText("Can you check why the nightly build failed?"))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Listen to the attached voice clip");
    expect(screen.container.textContent).not.toContain("voice-mxo377rn");
    expect(bubble).not.toBeNull();
    expect(screen.container.querySelector("audio")).toBeNull();

    // One click on the quiet "Voice · 0:02" toggle brings the recording back.
    const toggle = page.getByRole("button", { name: "Voice · 0:02" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByRole("button", { name: "Play recording" })).toBeVisible();

    // Copy gives the words, never the prompt.
    await page.getByRole("button", { name: "Copy message" }).click();
    expect(writeText).toHaveBeenCalledWith("Can you check why the nightly build failed?");
    writeText.mockRestore();
  });

  it("shows a pending note, offers Transcribe for an old clip, and strips the concise hint", async () => {
    using _transcripts = useCleanTranscripts();
    useVoiceTranscriptStore
      .getState()
      .setPendingTranscript({ messageId: "voice-pending", attachmentId: "clip-pending" });
    await using screen = await renderVoiceTimeline([
      voiceMessage("voice-pending", DIRECT_AUDIO_CONCISE_PROMPT, {
        id: "clip-pending",
        name: "voice-aaaa1111.wav",
      }),
      voiceMessage("voice-old", DIRECT_AUDIO_CONCISE_PROMPT, {
        id: "clip-old",
        name: "voice-bbbb2222.wav",
      }),
      voiceMessage("voice-stt", `Deploy the fix to staging\n\n${CONCISE_VOICE_TEXT_HINT}`, null),
    ]);

    await expect.element(page.getByText("Transcribing voice note…")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Transcribe" })).toBeVisible();
    await expect.element(page.getByText("Deploy the fix to staging")).toBeVisible();
    const text = screen.container.textContent ?? "";
    expect(text).not.toContain("Listen to the attached voice clip");
    expect(text).not.toContain("[Voice call:");
    expect(text).not.toContain("voice-aaaa1111");
    // With no words yet, the copy button has nothing to copy for those two turns.
    expect(page.getByRole("button", { name: "Copy message" }).elements()).toHaveLength(1);
  });

  it("transcribes an old clip on request and shows a gentle note when no speech model is ready", async () => {
    using _transcripts = useCleanTranscripts();
    const clip = {
      type: "file" as const,
      id: "clip-old" as never,
      name: "voice-bbbb2222.wav",
      mimeType: "audio/wav",
      sizeBytes: VOICE_WAV_BYTES,
      previewUrl: SILENT_WAV,
    };
    const answers = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    let calls = 0;
    const seen: string[] = [];
    await using _screen = await render(
      <div className="w-96 rounded-2xl bg-message p-3 text-message-foreground">
        <VoiceUserMessageContent
          messageId="voice-old"
          files={[clip]}
          environmentId={envId}
          drivers={{
            transcribeClip: ({ url }) => {
              seen.push(url);
              return answers[calls++]!.promise;
            },
          }}
        />
      </div>,
    );

    const transcribe = page.getByRole("button", { name: "Transcribe" });
    await transcribe.click();
    await expect.element(page.getByRole("button", { name: "Transcribing…" })).toBeDisabled();
    expect(seen).toEqual([SILENT_WAV]);
    await act(async () => {
      answers[0]!.reject(new Error("No speech-to-text model is ready."));
      await answers[0]!.promise.catch(() => {});
    });
    await expect
      .element(page.getByText("No speech-to-text is ready. Set one up in Settings → Voice."))
      .toBeVisible();

    await page.getByRole("button", { name: "Transcribe" }).click();
    await act(async () => {
      answers[1]!.resolve("Remind me to call the supplier");
      await answers[1]!.promise;
    });
    await expect.element(page.getByText("Remind me to call the supplier")).toBeVisible();
    expect(useVoiceTranscriptStore.getState().byKey["n:voice-bbbb2222.wav"]?.text).toBe(
      "Remind me to call the supplier",
    );
  });

  it("lets Transcribe ask again after the clip's URL lookup failed", async () => {
    using _transcripts = useCleanTranscripts();
    const seen: string[] = [];
    let lookups = 0;
    await using _screen = await render(
      <div className="w-96 rounded-2xl bg-message p-3 text-message-foreground">
        <VoiceUserMessageContent
          messageId="voice-lookup"
          files={[
            {
              type: "file",
              id: "clip-lookup" as never,
              name: "voice-cccc3333.wav",
              mimeType: "audio/wav",
              sizeBytes: VOICE_WAV_BYTES,
            },
          ]}
          environmentId={envId}
          drivers={{
            transcribeClip: async ({ url }) => {
              seen.push(url);
              return "Book the venue for Friday";
            },
            lookupClipUrl: async () => {
              lookups += 1;
              if (lookups === 1) throw new Error("Asset lookup failed");
              return `https://clips.test/voice.wav?try=${lookups}`;
            },
          }}
        />
      </div>,
    );

    await page.getByRole("button", { name: "Transcribe" }).click();
    await expect
      .element(page.getByText("No speech-to-text is ready. Set one up in Settings → Voice."))
      .toBeVisible();
    expect(seen).toEqual([]);

    await page.getByRole("button", { name: "Transcribe" }).click();
    await expect.element(page.getByText("Book the venue for Friday")).toBeVisible();
    expect(seen).toEqual(["https://clips.test/voice.wav?try=2"]);
  });

  it("offers the new pause lengths and the Stitch pauses switch", async () => {
    using _voiceStore = useCleanVoiceStore();
    await using _screen = await render(
      <VoiceSettingsPopover
        environmentId={envId}
        activeThreadKey={null}
        activeThreadTitle={null}
        directAudioSupported={false}
        directAudioLabel={null}
      />,
    );
    await page.getByRole("button", { name: "Voice mode settings" }).click();
    const pause = page.getByRole("combobox", { name: "Pause before send" });
    await expect.element(pause).toHaveTextContent("Normal (1.5s)");
    await pause.click();
    for (const label of ["Fast (1.0s)", "Normal (1.5s)", "Relaxed (2.2s)", "Patient (3.0s)"]) {
      await expect.element(page.getByRole("option", { name: label })).toBeVisible();
    }
    await page.getByRole("option", { name: "Patient (3.0s)" }).click();
    expect(useVoiceModeStore.getState().settings.silenceMs).toBe(3_000);

    await expect
      .element(page.getByText("Combines back-to-back clips when you pause mid-thought"))
      .toBeVisible();
    await page.getByRole("switch", { name: /Stitch pauses/ }).click();
    expect(useVoiceModeStore.getState().settings.stitchPauses).toBe(false);

    const replyLength = page.getByRole("combobox", { name: "Spoken reply length" });
    await expect.element(replyLength).toHaveTextContent("Brief (1–3 sentences)");
    await replyLength.click();
    for (const label of [
      "Brief (1–3 sentences)",
      "Normal (short paragraph)",
      "Off (full replies)",
    ]) {
      await expect.element(page.getByRole("option", { name: label })).toBeVisible();
    }
    await page.getByRole("option", { name: "Normal (short paragraph)" }).click();
    expect(useVoiceModeStore.getState().settings.replyStyle).toBe("normal");
    await page.getByRole("switch", { name: /Spoken acknowledgments/ }).click();
    expect(useVoiceModeStore.getState().settings.spokenAcknowledgments).toBe(false);
  });

  it("shows a Screen captured status pill near the voice orb for 0, 1, and 2 marks and clears cleanly", async () => {
    using _voiceStore = useCleanVoiceStore();
    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Garden Lamps" });
    });
    await using _screen = await render(<GlobalVoiceDock />);

    // Idle: no Screen captured pill shown.
    expect(document.querySelector("[data-screen-sight-captured]")).toBeNull();

    // 0 marks: plain "Screen captured".
    await act(async () => {
      useVoiceModeStore.getState().recordScreenSightCapture({ snapshotId: "snap-0", markCount: 0 });
    });
    const pill0 = page.getByRole("status");
    await expect.element(pill0).toBeVisible();
    await expect.element(pill0).toHaveTextContent("Screen captured");
    expect(
      document
        .querySelector("[data-screen-sight-captured]")
        ?.getAttribute("data-screen-sight-captured"),
    ).toBe("0");

    // 1 mark: singular.
    await act(async () => {
      useVoiceModeStore.getState().recordScreenSightCapture({ snapshotId: "snap-1", markCount: 1 });
    });
    await expect.element(page.getByRole("status")).toHaveTextContent("Screen captured · 1 mark");

    // 2 marks: plural, readable in dark mode too.
    document.documentElement.classList.add("dark");
    try {
      await act(async () => {
        useVoiceModeStore
          .getState()
          .recordScreenSightCapture({ snapshotId: "snap-2", markCount: 2 });
      });
      const pill2 = page.getByRole("status");
      await expect.element(pill2).toBeVisible();
      await expect.element(pill2).toHaveTextContent("Screen captured · 2 marks");
      const box = document.querySelector("[data-screen-sight-captured]")!.getBoundingClientRect();
      expect(box.width).toBeGreaterThan(40);
      expect(box.height).toBeGreaterThan(16);
    } finally {
      document.documentElement.classList.remove("dark");
    }

    // Clearing hides the pill immediately.
    await act(async () => {
      useVoiceModeStore.getState().clearScreenSightCapture();
    });
    expect(document.querySelector("[data-screen-sight-captured]")).toBeNull();
  });
});
