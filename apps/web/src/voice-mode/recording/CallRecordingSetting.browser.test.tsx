import "~/index.css";

import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { VoiceEvaluationStatus, VoiceOrbCluster } from "../../components/voice/GlobalVoiceDock";
import { useVoiceModeStore } from "../voiceModeStore";
import { CallRecordingSetting } from "./CallRecordingSetting";
import { attachEvaluationMic, useEvaluationStatus } from "./evaluation";
import { RECORDING_FOLDER } from "./callStore";
import { appendRecording, clearRecordings, recordingUsage } from "./recordingStore";

const VOICE_SETTINGS_KEY = "t3code:voice-mode-settings:v1";
const ID = "0f0e0d0c-0b0a-4908-8706-050403020100";
const garden = scopeThreadRef("env-local" as EnvironmentId, "thread-garden" as ThreadId);
const library = scopeThreadRef("env-local" as EnvironmentId, "thread-library" as ThreadId);

/** One saved batch of a made-up call, written through the real worker into real OPFS. */
const savedBatch = (id: string, startedAt: number) =>
  JSON.stringify({
    header: {
      id,
      startedAt,
      segment: 0,
      format: "pcm16le",
      durationMs: 100,
      bytes: 128,
      complete: true,
    },
    rows: [{ seq: 0, atMs: 0, call: 1, kind: "event", event: "start" }],
  });
/** Fixed times on either side of the 14 days: the worker reads the real clock. */
const YEAR_2096 = 4_000_000_000_000;
const YEAR_2025 = 1_765_000_000_000;
const batch = savedBatch(ID, YEAR_2096);

/** The saved files themselves: reading the size through the store would apply its limits. */
async function savedFiles() {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(RECORDING_FOLDER, { create: true });
  const names: string[] = [];
  for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys())
    names.push(name);
  return names;
}

async function cleanState(): Promise<AsyncDisposable> {
  const reset = async () => {
    window.localStorage.removeItem(VOICE_SETTINGS_KEY);
    useVoiceModeStore.getState().resetAllForTests();
    useEvaluationStatus.setState({ status: "off" });
    await clearRecordings();
  };
  await reset();
  return { [Symbol.asyncDispose]: reset };
}

/** The desktop app's preload gives its own window this bridge; browsers and remote tabs lack it. */
const desktopWindow = () => stubGlobal("desktopBridge", {});

/** A live mic as the call's capture reports it; no real microphone is opened. */
function liveMic(): Disposable {
  const context = Object.assign(new EventTarget(), {
    state: "running",
    currentTime: 1,
    sampleRate: 48_000,
  });
  const track = Object.assign(new EventTarget(), {
    readyState: "live",
    enabled: true,
    muted: false,
  });
  const detach = attachEvaluationMic(
    context as unknown as AudioContext,
    track as unknown as MediaStreamTrack,
  );
  return { [Symbol.dispose]: detach };
}

const status = () => useEvaluationStatus.getState().status;
const badge = () => document.querySelector<HTMLElement>("[data-voice-recording-badge]");
const dot = () => document.querySelector<HTMLElement>("[data-voice-recording-dot]");
const orbBadge = (title: string) =>
  page
    .getByRole("button", { name: new RegExp(`^${title} voice:`) })
    .element()
    .querySelector<HTMLElement>("[data-voice-recording-badge]");

/** On screen as the user sees it: not hidden or faded, and wholly inside the window. */
function shown(element: HTMLElement | null) {
  if (!element?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.left >= 0 &&
    box.top >= 0 &&
    box.right <= window.innerWidth &&
    box.bottom <= window.innerHeight
  );
}

/** A header control where the old pill sat (top-14 right-3). */
const header = (
  <header className="fixed top-12 right-0 left-0 flex justify-end bg-background px-3 py-1">
    <button type="button">Stop run</button>
  </header>
);

describe("call recording setting", () => {
  it("turns on only by the user's own press and deletes on a second press", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    using fetchSpy = vi.spyOn(window, "fetch");
    using beaconSpy = vi.spyOn(navigator, "sendBeacon");
    expect(await appendRecording(batch)).toBe(true);

    await using _screen = await render(<CallRecordingSetting />);
    const toggle = page.getByRole("switch", { name: /Record calls on this PC/ });
    // A script's click is not the user's consent.
    toggle.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(useVoiceModeStore.getState().settings.recordCalls).toBe(false);
    await toggle.click();
    expect(useVoiceModeStore.getState().settings.recordCalls).toBe(true);
    await expect.element(page.getByText(/^1 call saved/)).toBeVisible();

    const remove = page.getByRole("button", { name: "Delete all recordings" });
    await remove.click();
    // One press only asks: the saved call is still there.
    await expect.element(page.getByRole("button", { name: "Delete 1 call?" })).toBeVisible();
    expect(await recordingUsage()).toMatchObject({ calls: 1 });
    await page.getByRole("button", { name: "Delete 1 call?" }).click();
    await expect.element(page.getByText(/^0 calls saved/)).toBeVisible();
    expect(await recordingUsage()).toEqual({ calls: 0, bytes: 0 });

    await toggle.click();
    expect(useVoiceModeStore.getState().settings.recordCalls).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beaconSpy).not.toHaveBeenCalled();
  });

  it("records a call nobody clicked, hidden or unfocused, withholds muted sound, stops when off", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    // Joined from code, as a hotkey or an assistant would: no click at all.
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    await using _screen = await render(<VoiceEvaluationStatus />);
    using _mic = liveMic();
    const mark = page.getByRole("status");
    await expect.element(mark).toHaveTextContent("Recording this call on this PC · Garden plan");
    await vi.waitFor(async () => expect(await recordingUsage()).toMatchObject({ calls: 1 }));

    using _hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    using _unfocused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("blur"));
    expect(status()).toBe("active");

    useVoiceModeStore.getState().setMicMuted(true);
    expect(status()).toBe("withheld");
    await expect.element(mark).toHaveTextContent("Recording paused");
    useVoiceModeStore.getState().setMicMuted(false);
    expect(status()).toBe("active");
    // Still the same recording: hiding, focus and mute never split it.
    expect(await recordingUsage()).toMatchObject({ calls: 1 });

    useVoiceModeStore.getState().updateSettings({ recordCalls: false });
    expect(status()).toBe("off");
    await expect.element(mark).not.toBeInTheDocument();
  });

  it("removes an expired call after launch with the switch off and no new call", async () => {
    await using _state = await cleanState();
    const old = savedBatch("1f1e1d1c-1b1a-4918-8716-151413121110", YEAR_2025);
    expect(await appendRecording(batch)).toBe(true);
    expect(await appendRecording(old)).toBe(true);
    expect(await savedFiles()).toHaveLength(2);

    using _desktop = desktopWindow();
    expect(useVoiceModeStore.getState().settings.recordCalls).toBe(false);
    await using _screen = await render(<VoiceEvaluationStatus />);
    await vi.waitFor(async () => expect(await savedFiles()).toHaveLength(1));
    expect((await savedFiles())[0]).toContain(ID);
    expect(status()).toBe("off");
  });

  it("never records outside the desktop app's own window", async () => {
    await using _state = await cleanState();
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    using _mic = liveMic();
    await using _screen = await render(
      <>
        <VoiceEvaluationStatus />
        <CallRecordingSetting />
      </>,
    );
    expect(status()).toBe("off");
    const toggle = page.getByRole("switch", { name: /Record calls on this PC/ });
    await expect.element(toggle).toBeDisabled();
    await expect.element(toggle).not.toBeChecked();
    await expect.element(page.getByText("Only in the T3 Code desktop app.")).toBeVisible();
  });

  it("shows the setting and the mark at desktop and phone widths", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    expect(await appendRecording(batch)).toBe(true);
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    await using _screen = await render(
      <>
        <VoiceOrbCluster />
        <VoiceEvaluationStatus />
        <div className="m-4 mt-24 w-80 max-w-[calc(100vw-2rem)] rounded-lg border bg-popover p-3 text-xs">
          <CallRecordingSetting />
        </div>
      </>,
    );
    using _mic = liveMic();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Recording this call on this PC · Garden plan");
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await expect.element(page.getByText(/calls? saved/)).toBeVisible();
      await page.screenshot({ path: `__screenshots__/voice-call-recording-${width}.png` });
    }
  });

  it("keeps recording while a dialog hides the dock, its mark clear of the close button", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    // As GlobalVoiceDock does: the orbs go while a dialog is open, the status stays in place.
    const app = (dialogOpen: boolean) => (
      <>
        {dialogOpen ? null : <VoiceOrbCluster />}
        <VoiceEvaluationStatus overDialog={dialogOpen} />
        <Dialog open={dialogOpen}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Settings</DialogTitle>
            </DialogHeader>
          </DialogPopup>
        </Dialog>
      </>
    );
    await using screen = await render(app(false));
    using _mic = liveMic();
    await vi.waitFor(async () => expect(await recordingUsage()).toMatchObject({ calls: 1 }));

    await vi.waitFor(() => expect(shown(badge())).toBe(true));
    await vi.waitFor(() => expect(dot()).toBeNull());

    await screen.rerender(app(true));
    // Only the dot: no words on screen, the words stay for screen readers.
    expect(badge()).toBeNull();
    expect(dot()?.textContent).toBe("");
    const words = page.getByRole("status", { includeHidden: true });
    const close = page.getByRole("button", { name: "Close" });
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await expect.element(close).toBeVisible();
      await expect.element(words).toHaveTextContent("Recording this call on this PC · Garden plan");
      expect(shown(dot())).toBe(true);
      const a = dot()!.getBoundingClientRect();
      const b = close.element().getBoundingClientRect();
      const overlaps = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      expect(overlaps).toBe(false);
      await page.screenshot({ path: `__screenshots__/voice-call-recording-dialog-${width}.png` });
    }
    expect(status()).toBe("active");

    // Closing it hands the mark back to the orb, still the same recording.
    await screen.rerender(app(false));
    await vi.waitFor(() => expect(shown(badge())).toBe(true));
    await vi.waitFor(() => expect(dot()).toBeNull());
    expect(status()).toBe("active");
    // The same recording went on: opening and closing the dialog made no second one.
    expect(await recordingUsage()).toMatchObject({ calls: 1 });
  });

  it("marks the recorded orb, clear of the header, and keeps recording as the mark moves", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    await using _screen = await render(
      <>
        {header}
        <VoiceOrbCluster />
        <VoiceEvaluationStatus />
      </>,
    );
    using _mic = liveMic();
    await vi.waitFor(async () => expect(await recordingUsage()).toMatchObject({ calls: 1 }));
    await vi.waitFor(() => expect(shown(orbBadge("Garden plan"))).toBe(true));
    await vi.waitFor(() => expect(dot()).toBeNull());
    expect(badge()!.dataset.voiceRecordingMark).toBe("active");
    expect(badge()!.getAttribute("aria-label")).toBe("Recording this call on this PC");
    // The words stay for screen readers, but nothing on screen sits over the header control.
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Recording this call on this PC · Garden plan");
    const stop = page.getByRole("button", { name: "Stop run" }).element().getBoundingClientRect();
    const hit = document.elementFromPoint(stop.left + stop.width / 2, stop.top + stop.height / 2);
    expect(hit?.textContent).toBe("Stop run");
    for (const mark of document.querySelectorAll("[data-voice-recording-mark]")) {
      const box = mark.getBoundingClientRect();
      expect(box.top > stop.bottom || box.bottom < stop.top).toBe(true);
    }

    // The card of the recorded call says so in its header.
    await page.getByRole("button", { name: "Open voice controls" }).click();
    const card = page.getByRole("region", { name: "Voice card" });
    await expect.element(card).toMatchTextContent(/Recording on this PC/);

    // Not a stop: a second call, the mic moving to it, a new orb shape.
    useVoiceModeStore
      .getState()
      .joinThread({ threadRef: library, title: "Library", focusMic: false });
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-voice-recording-badge]")).toHaveLength(1),
    );
    expect(orbBadge("Library")).toBeNull();
    useVoiceModeStore.getState().setMicTarget(scopedThreadKey(library));
    await vi.waitFor(() => expect(shown(orbBadge("Library"))).toBe(true));
    expect(orbBadge("Garden plan")).toBeNull();
    useVoiceModeStore.getState().updateSettings({ threadOrbShape: "hexagon" });
    await vi.waitFor(() => expect(shown(orbBadge("Library"))).toBe(true));
    expect(status()).toBe("active");
    expect(await recordingUsage()).toMatchObject({ calls: 1 });
  });

  it("hands the mark to the dot when the orb leaves the screen, and stops only with no mark", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    const app = (orbs: boolean, status: boolean) => (
      <>
        {orbs ? <VoiceOrbCluster /> : null}
        {status ? <VoiceEvaluationStatus /> : null}
      </>
    );
    await using screen = await render(app(true, true));
    using _mic = liveMic();
    await vi.waitFor(async () => expect(await recordingUsage()).toMatchObject({ calls: 1 }));
    await vi.waitFor(() => expect(dot()).toBeNull());

    // Dragged or pushed off screen, the orb badge no longer counts: the dot shows instead.
    const orbs = document.querySelector<HTMLElement>("[data-voice-orbs]")!;
    orbs.style.transform = "translate(-5000px, 0)";
    await vi.waitFor(() => expect(shown(dot())).toBe(true));
    expect(shown(badge())).toBe(false);
    orbs.style.transform = "";
    await vi.waitFor(() => expect(dot()).toBeNull());
    expect(status()).toBe("active");
    expect(await recordingUsage()).toMatchObject({ calls: 1 });

    // No orb and no status: no mark at all, so the recording ends.
    await screen.rerender(app(false, false));
    await vi.waitFor(() => expect(status()).not.toBe("active"));
    expect(badge()).toBeNull();
    expect(dot()).toBeNull();
    // A mark back on screen starts a new recording, never a silent one.
    await screen.rerender(app(true, true));
    await vi.waitFor(() => expect(status()).toBe("active"));
    await vi.waitFor(async () => expect(await recordingUsage()).toMatchObject({ calls: 2 }));
  });

  it("shows paused and failed on the orb badge and in the card", async () => {
    await using _state = await cleanState();
    using _desktop = desktopWindow();
    useVoiceModeStore.getState().updateSettings({ recordCalls: true });
    useVoiceModeStore.getState().joinThread({ threadRef: garden, title: "Garden plan" });
    await using _screen = await render(
      <>
        <VoiceOrbCluster />
        <VoiceEvaluationStatus />
      </>,
    );
    using _mic = liveMic();
    await vi.waitFor(() => expect(shown(badge())).toBe(true));
    await page.getByRole("button", { name: "Open voice controls" }).click();
    const line = () => document.querySelector<HTMLElement>("[data-voice-recording-line]");

    useVoiceModeStore.getState().setMicMuted(true);
    expect(status()).toBe("withheld");
    await vi.waitFor(() => expect(badge()?.dataset.voiceRecordingMark).toBe("withheld"));
    expect(badge()!.className).toContain("border-muted-foreground");
    expect(badge()!.className).not.toContain("bg-destructive");
    expect(line()?.textContent).toBe("Recording paused");
    expect(shown(badge())).toBe(true);

    useEvaluationStatus.setState({ status: "failed" });
    await vi.waitFor(() => expect(badge()?.dataset.voiceRecordingMark).toBe("failed"));
    expect(badge()!.className).not.toContain("bg-destructive");
    expect(line()?.textContent).toBe("Recording stopped. The call report says why.");
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Recording stopped. The call report says why.");
  });
});
