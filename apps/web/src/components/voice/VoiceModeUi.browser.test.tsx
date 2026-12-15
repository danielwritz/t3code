import "~/index.css";

import { RegistryProvider } from "@effect/atom-react";
import {
  type ConnectionCatalogEntry,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import {
  CONCISE_VOICE_TEXT_HINT,
  DIRECT_AUDIO_CONCISE_PROMPT,
} from "../../voice-mode/voiceMessageFormat";
import { useVoiceTranscriptStore } from "../../voice-mode/voiceTranscriptStore";
import { environmentCatalog } from "../../connection/catalog";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  CALL_DESK_START_COMMAND,
  installCallDeskDrivers,
  useCallDeskStore,
  type CallDeskDrivers,
} from "../../voice-mode/callDeskClient";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { GlobalVoiceDock } from "./GlobalVoiceDock";
import { SidebarVoiceBadge } from "./SidebarVoiceBadge";
import { ThreadVoiceCallButton } from "./ThreadVoiceCallButton";
import { VoiceOrbAppearanceSettings } from "./VoiceOrbAppearanceSettings";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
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
    // Defaults: Daniel's amber hexagon Call Desk, speaking in the preview.
    expect(preview("call-desk").dataset.voiceOrbPalette).toBe("amber");
    expect(preview("call-desk").dataset.voiceOrbShape).toBe("hexagon");
    expect(preview("call-desk").dataset.orbState).toBe("speaking");
    const deskShape = screen.getByRole("group", { name: "Call Desk shape" });
    const deskColour = screen.getByRole("group", { name: "Call Desk colour" });
    await expect
      .element(deskShape.getByRole("button", { name: "Hexagon" }))
      .toHaveAttribute("aria-pressed", "true");

    // Picking a shape and a colour updates the store and the live orb at once.
    await deskShape.getByRole("button", { name: "Circle" }).click();
    expect(settings().callDeskOrbShape).toBe("circle");
    await vi.waitFor(() => expect(preview("call-desk").dataset.voiceOrbShape).toBe("circle"));
    await deskColour.getByRole("button", { name: "Cyan" }).click();
    expect(settings().callDeskOrbPalette).toBe("cyan");
    await vi.waitFor(() => expect(preview("call-desk").dataset.voiceOrbPalette).toBe("cyan"));
    const saved = JSON.parse(window.localStorage.getItem(VOICE_SETTINGS_KEY)!);
    expect(saved).toMatchObject({ callDeskOrbPalette: "cyan", callDeskOrbShape: "circle" });

    // The preview state toggle switches the Call Desk orb's mouth.
    await screen
      .getByRole("group", { name: "Preview state" })
      .getByRole("button", {
        name: "Listening",
      })
      .click();
    await vi.waitFor(() => expect(preview("call-desk").dataset.orbMouth).toBe("bars"));

    // Auto threads stand apart from the Call Desk; a fixed thread default applies to both samples.
    for (const item of ["preview-thread-1", "preview-thread-2"]) {
      expect(preview(item).dataset.voiceOrbPalette).not.toBe("cyan");
      expect(preview(item).dataset.voiceOrbShape).not.toBe("circle");
    }
    await screen
      .getByRole("group", { name: "Thread voice colour" })
      .getByRole("button", { name: "Violet" })
      .click();
    await screen
      .getByRole("group", { name: "Thread voice shape" })
      .getByRole("button", { name: "Clover" })
      .click();
    expect(settings()).toMatchObject({ threadOrbPalette: "violet", threadOrbShape: "clover" });
    await vi.waitFor(() => {
      for (const item of ["preview-thread-1", "preview-thread-2"]) {
        expect(preview(item).dataset.voiceOrbPalette).toBe("violet");
        expect(preview(item).dataset.voiceOrbShape).toBe("clover");
      }
    });

    // Reset puts Daniel's preset back.
    await screen.getByRole("button", { name: "Reset orbs" }).click();
    expect(settings()).toMatchObject({
      callDeskOrbPalette: "amber",
      callDeskOrbShape: "hexagon",
      threadOrbPalette: "auto",
      threadOrbShape: "auto",
    });

    // Spoken acknowledgments defaults to on and toggles cleanly in Settings → Voice.
    const ackSwitch = screen.getByRole("switch", { name: "Spoken acknowledgments" });
    await expect.element(ackSwitch).toBeChecked();
    await ackSwitch.click();
    expect(settings().spokenAcknowledgments).toBe(false);
  });

  it("shows each Thread Voice session as its own coloured orb with a hover card that pins from its header", async () => {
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

    // One cluster, no old corner dock, one orb per thread in its own colour.
    expect(document.querySelectorAll("[data-voice-orbs]").length).toBe(1);
    expect(document.querySelector("[data-voice-dock]")).toBeNull();
    const orbButtons = [...document.querySelectorAll<HTMLElement>("[data-voice-orb-button]")];
    expect(orbButtons.map((orb) => orb.dataset.voiceOrbButton)).toEqual([keyA, keyB]);
    const palettes = orbButtons.map((orb) =>
      orb.querySelector("[data-voice-orb]")?.getAttribute("data-voice-orb-palette"),
    );
    expect(new Set(palettes).size).toBe(2);
    // Vanguard holds the (muted) mic; Hub is watching.
    const orbState = (key: string) =>
      document
        .querySelector(`[data-voice-orb-button="${key}"] [data-voice-orb]`)
        ?.getAttribute("data-orb-state");
    expect(orbState(keyB)).toBe("muted");
    expect(orbState(keyA)).toBe("idle");

    // Hover raises the card; leaving drops it after a short grace.
    const orbA = page.getByRole("button", { name: /^Hub voice:/ });
    const orbB = page.getByRole("button", { name: /^Vanguard voice:/ });
    const card = page.getByRole("region", { name: "Voice card" });
    await orbA.hover();
    await expect.element(card).toMatchTextContent(/Hub/);
    await expect.element(card).toMatchTextContent(/Watching/);
    await commands.resetPointer();
    await expect.element(card).not.toBeInTheDocument();

    // Hovering Hub and pinning from the card header keeps Hub's card open; hovering Vanguard
    // previews it for a moment, then Hub's card returns.
    await orbA.hover();
    await expect.element(card).toMatchTextContent(/Hub/);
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

    // Focus mic moves the mic to Hub; speaker mute and push-to-talk live in the card.
    await card.getByRole("button", { name: "Focus mic" }).click();
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyA);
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

    // Whispered thinking: gentle wave on Vanguard's orb, italic muted subtitle.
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
    await expect
      .element(page.getByRole("button", { name: "Vanguard voice: Whispering" }))
      .toBeInTheDocument();

    // A real reply: deep colour, full sine, rolling edge-faded subtitle.
    await act(async () => {
      useVoiceModeStore.getState().setSpeakingState({ speakingKind: "reply", speakingLevel: 0.6 });
    });
    expect(orbState(keyB)).toBe("speaking");
    expect(subtitle()?.dataset.voiceSubtitle).toBe("speaking");
    expect(subtitle()?.className).toContain("mask-image");
    expect(document.querySelector("[data-voice-whisper]")).toBeNull();

    // Leave all ends voice mode and the cluster goes away.
    await card.getByRole("button", { name: "End voice mode" }).click();
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([]);
    expect(document.querySelector("[data-voice-orbs]")).toBeNull();
  });

  it("drags the orb cluster within the viewport and a double-click on the grip sends it home", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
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
    // Start muted so headless browser does not prompt for a real mic before the click.
    useVoiceModeStore.getState().setMicMuted(true);
    useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });

    await using _screen = await render(<GlobalVoiceDock />);

    const orbButton = page.getByRole("button", { name: /^Hub voice:/ });
    const card = page.getByRole("region", { name: "Voice card" });
    const glyph = () =>
      document.querySelector<HTMLElement>(`[data-voice-orb-button="${keyA}"] [data-voice-orb]`)!;

    expect(useVoiceModeStore.getState().micMuted).toBe(true);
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
});

/** A Call Desk server that is down until `online` is set, with a phone line the test drives. */
function fakeCallDesk() {
  const server = { online: false };
  const speaker = { playing: false, level: 0 };
  const micMutedHistory: boolean[] = [];
  const requests: string[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let socket: Parameters<CallDeskDrivers["openSocket"]>[0] | null = null;
  const card = { id: "card-1", note: "Pick one.", at: "9:15 PM" };
  const hub = {
    board: {
      waiting: [{ ...card, title: "Icons", threadId: "thread-alpha" }],
      done: [{ ...card, id: "card-2", title: "Build fixed", threadId: "thread-beta" }],
    },
    watcher: { ok: true, text: "The Hub watcher is running." },
  };
  const drivers = installCallDeskDrivers({
    fetch: async (url) => {
      if (!server.online) throw new TypeError("Failed to fetch");
      const path = new URL(url).pathname;
      requests.push(path);
      if (path === "/api/config") {
        return Response.json({ ...hub, credits: { remaining: 5_060, limit: 10_000 }, memory: [] });
      }
      if (path === "/api/session") {
        return Response.json({ signedUrl: "wss://voice.test", callId: "c1", dynamicVariables: {} });
      }
      return Response.json({ ok: true });
    },
    openEvents: ({ onEvent, onError }) => {
      // Like a real EventSource, nothing arrives until the caller holds the stream.
      queueMicrotask(() => (server.online ? onEvent("hub", JSON.stringify(hub)) : onError()));
      return { close: () => {} };
    },
    openSocket: (input) => {
      socket = input;
      return {
        send: (data) => sent.push(JSON.parse(data)),
        close: () => {},
        bufferedAmount: () => 0,
      };
    },
    openAudio: async () => ({
      play: () => {},
      flush: () => {},
      setOutputRate: () => {},
      setMicMuted: (muted: boolean) => {
        micMutedHistory.push(muted);
      },
      setSpeakerMuted: () => {},
      isPlaying: () => speaker.playing,
      outputLevel: () => speaker.level,
      outputTone: () => 0.5,
      close: () => {},
    }),
  });
  return {
    server,
    speaker,
    micMutedHistory,
    requests,
    sent,
    isDialed: () => socket !== null,
    receive: (message: object) => act(() => socket!.onMessage(JSON.stringify(message))),
    [Symbol.dispose]: () => drivers[Symbol.dispose](),
  };
}

/** The header button and dock in a window whose only connection is the given primary. */
function DeskWindow(props: { readonly primaryEnvironmentId: EnvironmentId | null }) {
  const entries = new Map<EnvironmentId, ConnectionCatalogEntry>();
  if (props.primaryEnvironmentId !== null) {
    entries.set(props.primaryEnvironmentId, {
      target: new PrimaryConnectionTarget({
        environmentId: props.primaryEnvironmentId,
        label: "Local",
        httpBaseUrl: "http://localhost:3000",
        wsBaseUrl: "ws://localhost:3000",
      }),
      profile: Option.none(),
      enabled: true,
    });
  }
  return (
    <RegistryProvider
      initialValues={[
        [
          environmentCatalog.catalogAtom,
          AsyncResult.success({ isReady: true, entries }),
          { skipInitialRun: true },
        ],
      ]}
    >
      <HoldPrimaryEnvironment />
      <ThreadVoiceCallButton threadRef={refA} threadTitle="Hub" />
      <GlobalVoiceDock />
    </RegistryProvider>
  );
}

/** The registry drops a seeded value nobody reads, and the board only reads it once opened. */
function HoldPrimaryEnvironment() {
  usePrimaryEnvironmentId();
  return null;
}

describe("Call Desk orb", () => {
  it("opens from the header, explains an offline server, and recovers on Retry", async () => {
    using _voiceStore = useCleanVoiceStore();
    using desk = fakeCallDesk();
    await using _screen = await render(<DeskWindow primaryEnvironmentId={envId} />);
    const card = page.getByRole("region", { name: "Call Desk", exact: true });
    await expect.element(card).not.toBeInTheDocument();
    expect(document.querySelector("[data-voice-orbs]")).toBeNull();

    await page.getByRole("button", { name: "Call Desk", exact: true }).click();
    await expect.element(card.getByText("Offline", { exact: true })).toBeVisible();
    await expect.element(card.getByText(CALL_DESK_START_COMMAND)).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Start call" })).toBeDisabled();
    // The header button pins the amber hexagon Call Desk orb's card, with a mark while offline.
    const orb = document.querySelector<HTMLElement>('[data-call-desk="orb"]');
    expect(orb?.dataset.orbPinned).toBe("true");
    expect(orb?.querySelector("[data-voice-orb]")?.getAttribute("data-voice-orb-palette")).toBe(
      "amber",
    );
    expect(orb?.querySelector("[data-voice-orb]")?.getAttribute("data-voice-orb-shape")).toBe(
      "hexagon",
    );
    expect(orb?.querySelector("[data-voice-orb]")?.getAttribute("data-orb-badge")).toBe(
      "needs-input",
    );

    desk.server.online = true;
    await card.getByRole("button", { name: "Retry" }).click();
    await expect.element(card.getByText("Ready", { exact: true })).toBeVisible();
    await expect.element(card.getByText("~22 min")).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Start call" })).toBeEnabled();

    // The card's look button switches the orb's shape and colour live.
    await card.getByRole("button", { name: "Call Desk orb shape and colour" }).click();
    await card
      .getByRole("group", { name: "Call Desk orb shape" })
      .getByRole("button", { name: "Clover" })
      .click();
    await card
      .getByRole("group", { name: "Call Desk orb colour" })
      .getByRole("button", { name: "Rose" })
      .click();
    const deskGlyph = () =>
      document.querySelector<HTMLElement>('[data-call-desk="orb"] [data-voice-orb]');
    await vi.waitFor(() => {
      expect(deskGlyph()?.dataset.voiceOrbShape).toBe("clover");
      expect(deskGlyph()?.dataset.voiceOrbPalette).toBe("rose");
    });
    expect(useVoiceModeStore.getState().settings).toMatchObject({
      callDeskOrbPalette: "rose",
      callDeskOrbShape: "clover",
    });

    await card.getByRole("button", { name: "Close Call Desk" }).click();
    await expect.element(card).not.toBeInTheDocument();
    expect(document.querySelector("[data-call-desk]")).toBeNull();
  });

  it("shows the live call and Hub board, opens a card's thread, and shares one cluster with Thread Voice", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    using desk = fakeCallDesk();
    desk.server.online = true;
    await using screen = await render(<DeskWindow primaryEnvironmentId={envId} />);
    await page.getByRole("button", { name: "Call Desk", exact: true }).click();
    const card = page.getByRole("region", { name: "Call Desk", exact: true });
    await card.getByRole("button", { name: "Start call" }).click();
    await vi.waitFor(() => expect(desk.isDialed()).toBe(true));
    await desk.receive({
      type: "conversation_initiation_metadata",
      conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_16000" },
    });
    await expect.element(card.getByText("Listening", { exact: true })).toBeVisible();

    await desk.receive({
      type: "user_transcript",
      user_transcription_event: { user_transcript: "What is waiting on me?" },
    });
    await desk.receive({
      type: "agent_response",
      agent_response_event: { agent_response: "Just the icons." },
    });
    const transcript = card.getByRole("log", { name: "Call transcript" });
    await expect.element(transcript).toMatchTextContent("What is waiting on me?");
    await expect.element(transcript).toMatchTextContent("Just the icons.");

    await card.getByRole("textbox", { name: "Note for the call" }).fill("Use the blue one");
    await card.getByRole("button", { name: "Send" }).click();
    await expect.element(transcript).toMatchTextContent("Use the blue one");
    expect(desk.sent).toContainEqual({ type: "user_message", text: "Use the blue one" });

    await card.getByRole("button", { name: "Done 1" }).click();
    await expect.element(card.getByText("Build fixed")).toBeVisible();
    await card.getByRole("button", { name: "Waiting 1" }).click();
    await card.getByRole("button", { name: /Icons/ }).click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/env-local/thread-alpha"),
    );
    expect(desk.requests).not.toContain("/api/open-thread");

    // Minimizing keeps the call on its orb; the header says the call is live.
    await card.getByRole("button", { name: "Minimize Call Desk" }).click();
    await expect.element(card).not.toBeInTheDocument();
    const deskOrb = page.getByRole("button", { name: /^Call Desk: / });
    await expect.element(deskOrb).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Call Desk (call live)" }))
      .toHaveAttribute("data-call-desk-button", "live");

    // While it speaks, the orb deepens into a sine and the subtitle rolls its words.
    desk.speaker.playing = true;
    desk.speaker.level = 0.5;
    await expect
      .element(page.getByRole("button", { name: "Call Desk: Speaking" }))
      .toBeInTheDocument();
    expect(
      document
        .querySelector('[data-call-desk="orb"] [data-voice-orb]')
        ?.getAttribute("data-orb-state"),
    ).toBe("speaking");
    await expect.element(page.getByText("Just the icons.", { exact: true })).toBeInTheDocument();
    expect(
      document.querySelector("[data-voice-subtitle]")?.getAttribute("data-voice-subtitle"),
    ).toBe("speaking");
    desk.speaker.playing = false;
    desk.speaker.level = 0;
    await expect.element(deskOrb).toBeInTheDocument();

    // Thread Voice joins the same cluster, right after the Call Desk orb.
    await act(async () => {
      useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
    });
    expect(document.querySelectorAll("[data-voice-orbs]").length).toBe(1);
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-voice-orb-button]")].map(
        (orb) => orb.dataset.voiceOrbButton,
      ),
    ).toEqual(["call-desk", keyB]);
    // 28px between orbs on desktop; the thread orb never copies the Call Desk's amber hexagon.
    const row = document.querySelector<HTMLElement>("[data-voice-orbs-row]")!;
    expect(getComputedStyle(row).columnGap).toBe("28px");
    const threadGlyph = document.querySelector<HTMLElement>(
      `[data-voice-orb-button="${keyB}"] [data-voice-orb]`,
    )!;
    expect(threadGlyph.dataset.voiceOrbPalette).not.toBe("amber");
    expect(threadGlyph.dataset.voiceOrbShape).not.toBe("hexagon");
    await act(async () => {
      useVoiceModeStore.getState().leaveAll();
    });

    // Once the desk finishes its reply, it returns to Listening; clicking the live orb mutes
    // and unmutes its mic directly without opening the card.
    await desk.receive({
      type: "agent_response",
      agent_response_event: { agent_response: "On it." },
    });
    await expect
      .element(page.getByRole("button", { name: "Call Desk: Listening" }))
      .toBeInTheDocument();
    await deskOrb.click();
    expect(useCallDeskStore.getState().micMuted).toBe(true);
    expect(desk.micMutedHistory.at(-1)).toBe(true);
    expect(
      document
        .querySelector('[data-call-desk="orb"] [data-voice-orb]')
        ?.getAttribute("data-orb-state"),
    ).toBe("muted");
    expect(
      document
        .querySelector('[data-call-desk="orb"] [data-voice-orb]')
        ?.getAttribute("data-orb-badge"),
    ).toBe("mic-off");
    await expect.element(deskOrb).toHaveAttribute("aria-pressed", "true");
    await expect.element(card).not.toBeInTheDocument();
    await deskOrb.click();
    expect(useCallDeskStore.getState().micMuted).toBe(false);
    expect(desk.micMutedHistory.at(-1)).toBe(false);
    await expect.element(deskOrb).toHaveAttribute("aria-pressed", "false");
    await expect.element(card).not.toBeInTheDocument();

    // On a phone the card covers the thread, so the controls button opens it and a board card unpins it.
    await page.viewport(390, 800);
    await page.getByRole("button", { name: "Open voice controls" }).click();
    await expect.element(transcript).toMatchTextContent("Just the icons.");
    await card.getByRole("button", { name: /Icons/ }).click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-call-desk="orb"]')?.getAttribute("data-orb-pinned"),
      ).toBe("false"),
    );
    // (A test mouse still hovers it; a finger would not.)
    await commands.resetPointer();
    await expect.element(card).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Open voice controls" }).click();
    await card.getByRole("button", { name: "Hang up" }).click();
    await expect.element(card.getByRole("button", { name: "Start call" })).toBeVisible();
    await card.getByRole("button", { name: "Close Call Desk" }).click();
    expect(document.querySelector("[data-call-desk]")).toBeNull();
  });

  it("asks the server to open a card's thread when this window has no primary environment", async () => {
    using _voiceStore = useCleanVoiceStore();
    using desk = fakeCallDesk();
    desk.server.online = true;
    await using _screen = await render(<DeskWindow primaryEnvironmentId={null} />);
    await page.getByRole("button", { name: "Call Desk", exact: true }).click();
    await page.getByRole("button", { name: /Icons/ }).click();
    await vi.waitFor(() => expect(desk.requests).toContain("/api/open-thread"));
  });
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
});
