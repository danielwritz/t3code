import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { VoiceEvaluationStatus } from "../../components/voice/GlobalVoiceDock";
import { useVoiceModeStore } from "../voiceModeStore";
import { CallRecordingSetting } from "./CallRecordingSetting";
import { attachEvaluationMic, useEvaluationStatus } from "./evaluation";
import { RECORDING_FOLDER } from "./callStore";
import { appendRecording, clearRecordings, recordingUsage } from "./recordingStore";

const VOICE_SETTINGS_KEY = "t3code:voice-mode-settings:v1";
const ID = "0f0e0d0c-0b0a-4908-8706-050403020100";
const garden = scopeThreadRef("env-local" as EnvironmentId, "thread-garden" as ThreadId);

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
    // The dock keeps the mark in the same place in the tree, as GlobalVoiceDock does.
    const app = (dialogOpen: boolean) => (
      <>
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

    await screen.rerender(app(true));
    const mark = page.getByRole("status", { includeHidden: true });
    const close = page.getByRole("button", { name: "Close" });
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await expect.element(close).toBeVisible();
      await expect.element(mark).toHaveTextContent("Recording this call on this PC · Garden plan");
      const a = mark.element().getBoundingClientRect();
      const b = close.element().getBoundingClientRect();
      const overlaps = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      expect(overlaps).toBe(false);
      await page.screenshot({ path: `__screenshots__/voice-call-recording-dialog-${width}.png` });
    }
    expect(status()).toBe("active");
    // The same recording went on: opening the dialog made no second one.
    expect(await recordingUsage()).toMatchObject({ calls: 1 });
  });
});
