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
import { page } from "vite-plus/test/browser";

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

/** A Call Desk server that is down until `online` is set, with a phone line the test drives. */
function fakeCallDesk() {
  const server = { online: false };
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
      isPlaying: () => false,
      outputLevel: () => 0,
      close: () => {},
    }),
  });
  return {
    server,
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

describe("Call Desk drawer", () => {
  it("opens from the header, explains an offline server, and recovers on Retry", async () => {
    using _voiceStore = useCleanVoiceStore();
    using desk = fakeCallDesk();
    await using _screen = await render(<DeskWindow primaryEnvironmentId={envId} />);
    const drawer = page.getByRole("region", { name: "Call Desk", exact: true });
    await expect.element(drawer).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Call Desk", exact: true }).click();
    await expect.element(drawer.getByText("Offline", { exact: true })).toBeVisible();
    await expect.element(drawer.getByText(CALL_DESK_START_COMMAND)).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "Start call" })).toBeDisabled();

    desk.server.online = true;
    await drawer.getByRole("button", { name: "Retry" }).click();
    await expect.element(drawer.getByText("Ready", { exact: true })).toBeVisible();
    await expect.element(drawer.getByText("~22 min")).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "Start call" })).toBeEnabled();

    await drawer.getByRole("button", { name: "Close Call Desk" }).click();
    await expect.element(drawer).not.toBeInTheDocument();
    expect(document.querySelector("[data-call-desk]")).toBeNull();
  });

  it("shows the live call and Hub board, opens a card's thread, and stays on the line minimized", async () => {
    await page.viewport(1280, 800);
    using _voiceStore = useCleanVoiceStore();
    using desk = fakeCallDesk();
    desk.server.online = true;
    await using screen = await render(<DeskWindow primaryEnvironmentId={envId} />);
    await page.getByRole("button", { name: "Call Desk", exact: true }).click();
    const drawer = page.getByRole("region", { name: "Call Desk", exact: true });
    await drawer.getByRole("button", { name: "Start call" }).click();
    await vi.waitFor(() => expect(desk.isDialed()).toBe(true));
    await desk.receive({
      type: "conversation_initiation_metadata",
      conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_16000" },
    });
    await expect.element(drawer.getByText("Listening", { exact: true })).toBeVisible();

    await desk.receive({
      type: "user_transcript",
      user_transcription_event: { user_transcript: "What is waiting on me?" },
    });
    await desk.receive({
      type: "agent_response",
      agent_response_event: { agent_response: "Just the icons." },
    });
    const transcript = drawer.getByRole("log", { name: "Call transcript" });
    await expect.element(transcript).toMatchTextContent("What is waiting on me?");
    await expect.element(transcript).toMatchTextContent("Just the icons.");

    await drawer.getByRole("textbox", { name: "Note for the call" }).fill("Use the blue one");
    await drawer.getByRole("button", { name: "Send" }).click();
    await expect.element(transcript).toMatchTextContent("Use the blue one");
    expect(desk.sent).toContainEqual({ type: "user_message", text: "Use the blue one" });

    await drawer.getByRole("button", { name: "Done 1" }).click();
    await expect.element(drawer.getByText("Build fixed")).toBeVisible();
    await drawer.getByRole("button", { name: "Waiting 1" }).click();
    await drawer.getByRole("button", { name: /Icons/ }).click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/env-local/thread-alpha"),
    );
    expect(desk.requests).not.toContain("/api/open-thread");

    // Browsing away keeps the call; minimizing leaves the pill, and hanging up clears it.
    await drawer.getByRole("button", { name: "Minimize Call Desk" }).click();
    const pill = page.getByRole("region", { name: "Call Desk call" });
    await expect.element(pill).toMatchTextContent(/Call live · \d+:\d\d/);
    await expect.element(drawer).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Call Desk (on a call)" }))
      .toHaveAttribute("data-call-desk-button", "live");

    // On a phone the drawer covers the thread, so opening a card minimizes it.
    await page.viewport(390, 800);
    await pill.getByRole("button", { name: "Expand Call Desk" }).click();
    await expect.element(transcript).toMatchTextContent("Just the icons.");
    await drawer.getByRole("button", { name: /Icons/ }).click();
    await expect.element(drawer).not.toBeInTheDocument();
    await pill.getByRole("button", { name: "Hang up" }).click();
    await expect.element(pill).not.toBeInTheDocument();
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
