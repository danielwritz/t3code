import "~/index.css";

import { RegistryProvider } from "@effect/atom-react";
import {
  type ConnectionCatalogEntry,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  CALL_DESK_START_COMMAND,
  installCallDeskDrivers,
  type CallDeskDrivers,
} from "../../voice-mode/callDeskClient";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { GlobalVoiceDock } from "./GlobalVoiceDock";
import { SidebarVoiceBadge } from "./SidebarVoiceBadge";
import { ThreadVoiceCallButton } from "./ThreadVoiceCallButton";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
import { readBarHalfHeights, readWavePeak } from "./voiceOrbModel";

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
  });

  it("shows each Thread Voice session as its own coloured orb with a hover card that pins on click", async () => {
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

    // A click pins Hub's card: hovering Vanguard shows it for a moment, then Hub's card returns.
    await orbA.click();
    await expect.element(orbA).toHaveAttribute("data-orb-pinned", "true");
    await orbB.hover();
    await expect.element(card).toMatchTextContent(/Astra direct audio/);
    await commands.resetPointer();
    await expect.element(card).toMatchTextContent(/Hub/);
    await expect.element(card).not.toMatchTextContent(/Astra direct audio/);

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

    // Near the top, the card opens downwards so it stays on screen.
    await page.getByRole("button", { name: /^Hub voice:/ }).click();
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
});

/** A Call Desk server that is down until `online` is set, with a phone line the test drives. */
function fakeCallDesk() {
  const server = { online: false };
  const speaker = { playing: false, level: 0 };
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
      setMicMuted: () => {},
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
    // The header button pins the peach Call Desk orb's card, with an amber mark while offline.
    const orb = document.querySelector<HTMLElement>('[data-call-desk="orb"]');
    expect(orb?.dataset.orbPinned).toBe("true");
    expect(orb?.querySelector("[data-voice-orb]")?.getAttribute("data-voice-orb-palette")).toBe(
      "peach",
    );
    expect(orb?.querySelector("[data-voice-orb]")?.getAttribute("data-orb-badge")).toBe(
      "needs-input",
    );

    desk.server.online = true;
    await card.getByRole("button", { name: "Retry" }).click();
    await expect.element(card.getByText("Ready", { exact: true })).toBeVisible();
    await expect.element(card.getByText("~22 min")).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Start call" })).toBeEnabled();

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
    await act(async () => {
      useVoiceModeStore.getState().leaveAll();
    });

    // On a phone the card covers the thread, so opening a board card unpins it.
    await page.viewport(390, 800);
    await deskOrb.click();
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

    await deskOrb.click();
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
