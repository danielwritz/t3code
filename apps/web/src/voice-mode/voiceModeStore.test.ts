import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_VOICE_MODE_SETTINGS, useVoiceModeStore } from "./voiceModeStore";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-a" as ThreadId);
const refB = scopeThreadRef(envId, "thread-b" as ThreadId);
const STORAGE_KEY = "t3code:voice-mode-settings:v1";

/** Unit tests run without a DOM: a small in-memory localStorage stands in for the browser's. */
const memory = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  },
});

describe("useVoiceModeStore", () => {
  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    useVoiceModeStore.getState().resetAllForTests();
  });

  it("supports multiple concurrent voice threads and cleanly shifts mic target", () => {
    const store = useVoiceModeStore.getState();
    const keyA = store.joinThread({ threadRef: refA, title: "Everything Hub" });
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([keyA]);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyA);
    expect(useVoiceModeStore.getState().sessions[keyA]?.phase).toBe("listening");

    const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Vanguard" });
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([keyA, keyB]);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyB);
    expect(useVoiceModeStore.getState().sessions[keyA]?.phase).toBe("watching");
    expect(useVoiceModeStore.getState().sessions[keyB]?.phase).toBe("listening");

    // Switch mic back to A without leaving B.
    useVoiceModeStore.getState().setMicTarget(keyA);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyA);
    expect(useVoiceModeStore.getState().sessions[keyA]?.phase).toBe("listening");
    expect(useVoiceModeStore.getState().sessions[keyB]?.phase).toBe("watching");

    // Leave A -> mic falls back cleanly to B.
    useVoiceModeStore.getState().leaveThread(keyA);
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([keyB]);
    expect(useVoiceModeStore.getState().micTargetKey).toBe(keyB);
    expect(useVoiceModeStore.getState().sessions[keyB]?.phase).toBe("listening");
  });

  /** True when the call with this key hears the user. */
  const hears = (key: string) => {
    const state = useVoiceModeStore.getState();
    return state.micTargetKey === key && !state.micMuted;
  };
  const startOrders = [
    { name: "A then B", first: refA, second: refB },
    { name: "B then A", first: refB, second: refA },
  ] as const;

  it.each(startOrders)(
    "a second call takes the mic from the open one, even a muted one ($name)",
    (order) => {
      const first = useVoiceModeStore.getState().joinThread({ threadRef: order.first, title: "1" });
      expect(hears(first)).toBe(true);

      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: "2" });
      expect(hears(second)).toBe(true);
      expect(hears(first)).toBe(false);

      // Muting the second call, leaving it, then starting it again: the new call hears.
      useVoiceModeStore.getState().setMicMuted(true);
      expect(hears(second)).toBe(false);
      useVoiceModeStore.getState().leaveThread(second);
      useVoiceModeStore.getState().joinThread({ threadRef: order.second, title: "2" });
      expect(hears(second)).toBe(true);
      expect(hears(first)).toBe(false);
    },
  );

  it.each(startOrders)(
    "an orb's mic switch changes that call only, whichever call is newest ($name)",
    (order) => {
      const first = useVoiceModeStore.getState().joinThread({ threadRef: order.first, title: "1" });
      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: "2" });

      // The older call: one click gives it the mic, the newest call goes quiet.
      useVoiceModeStore.getState().toggleThreadMic(first);
      expect(hears(first)).toBe(true);
      expect(hears(second)).toBe(false);

      // Again: the older call mutes, the newest call stays muted.
      useVoiceModeStore.getState().toggleThreadMic(first);
      expect(hears(first)).toBe(false);
      expect(hears(second)).toBe(false);

      // The newest call: it alone hears, then it alone mutes.
      useVoiceModeStore.getState().toggleThreadMic(second);
      expect(hears(second)).toBe(true);
      expect(hears(first)).toBe(false);
      useVoiceModeStore.getState().toggleThreadMic(second);
      expect(hears(second)).toBe(false);
      expect(hears(first)).toBe(false);
      expect(useVoiceModeStore.getState().sessionOrder).toEqual([first, second]);
    },
  );

  const hangUpCases = startOrders.flatMap((order) => [
    { ...order, mutedFirst: false, before: "a live" },
    { ...order, mutedFirst: true, before: "a muted" },
  ]);
  it.each(hangUpCases)(
    "hanging up the call that hears you leaves $before open call muted ($name)",
    (order) => {
      const first = useVoiceModeStore.getState().joinThread({ threadRef: order.first, title: "1" });
      if (order.mutedFirst) useVoiceModeStore.getState().toggleThreadMic(first);
      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: "2" });
      expect(hears(second)).toBe(true);

      useVoiceModeStore.getState().leaveThread(second);
      expect(useVoiceModeStore.getState().micTargetKey).toBe(first);
      expect(useVoiceModeStore.getState().micMuted).toBe(true);
      expect(hears(first)).toBe(false);

      // One click on the remaining call and it hears again.
      useVoiceModeStore.getState().toggleThreadMic(first);
      expect(hears(first)).toBe(true);
    },
  );

  it.each(startOrders)(
    "hanging up a call without the mic leaves the call that hears you live ($name)",
    (order) => {
      const first = useVoiceModeStore.getState().joinThread({ threadRef: order.first, title: "1" });
      const second = useVoiceModeStore
        .getState()
        .joinThread({ threadRef: order.second, title: "2" });
      useVoiceModeStore.getState().leaveThread(first);
      expect(hears(second)).toBe(true);
    },
  );

  it("handles global mic mute, global speaker mute, and per-thread mute independently", () => {
    const keyA = useVoiceModeStore.getState().joinThread({ threadRef: refA, title: "Hub" });
    const keyB = useVoiceModeStore.getState().joinThread({ threadRef: refB, title: "Game" });

    useVoiceModeStore.getState().toggleMicMuted();
    expect(useVoiceModeStore.getState().micMuted).toBe(true);
    expect(useVoiceModeStore.getState().speakerMuted).toBe(false);

    useVoiceModeStore.getState().toggleThreadMuted(keyA);
    expect(useVoiceModeStore.getState().sessions[keyA]?.muted).toBe(true);
    expect(useVoiceModeStore.getState().sessions[keyB]?.muted).toBe(false);

    useVoiceModeStore.getState().toggleSpeakerMuted();
    expect(useVoiceModeStore.getState().speakerMuted).toBe(true);

    useVoiceModeStore
      .getState()
      .setThreadVoice(keyB, { voiceId: "voice-sarah", voiceName: "Sarah" });
    expect(useVoiceModeStore.getState().settings.perThreadVoice[keyB]?.voiceId).toBe("voice-sarah");

    useVoiceModeStore.getState().leaveAll();
    expect(useVoiceModeStore.getState().sessionOrder).toEqual([]);
    expect(useVoiceModeStore.getState().micTargetKey).toBeNull();
  });

  it("clamps speed and silenceMs settings safely", () => {
    useVoiceModeStore.getState().updateSettings({ ttsSpeed: 5, silenceMs: 50 });
    expect(useVoiceModeStore.getState().settings.ttsSpeed).toBe(1.5);
    expect(useVoiceModeStore.getState().settings.silenceMs).toBe(400);
  });

  it("defaults thread orbs to auto, which dresses the first orb in the amber hexagon", () => {
    expect(DEFAULT_VOICE_MODE_SETTINGS.threadOrbPalette).toBe("auto");
    expect(DEFAULT_VOICE_MODE_SETTINGS.threadOrbShape).toBe("auto");
    expect(DEFAULT_VOICE_MODE_SETTINGS.perThreadOrb).toEqual({});
  });

  it("saves orb colour and shape picks and drops invalid ones", () => {
    const store = () => useVoiceModeStore.getState();
    store().updateSettings({
      threadOrbPalette: "violet",
      threadOrbShape: "clover",
    });
    expect(store().settings).toMatchObject({
      threadOrbPalette: "violet",
      threadOrbShape: "clover",
    });
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(saved.threadOrbShape).toBe("clover");
    expect(saved.threadOrbPalette).toBe("violet");

    // Unknown values fall back to the defaults instead of breaking the orbs.
    store().updateSettings({
      threadOrbPalette: "neon" as never,
      threadOrbShape: 7 as never,
      perThreadOrb: {
        good: { palette: "mint" },
        both: { palette: "rose", shape: "triangle" },
        bad: { palette: "plaid", shape: "star" },
        partly: { palette: "plaid", shape: "diamond" },
        junk: "nope",
      } as never,
    });
    expect(store().settings.threadOrbPalette).toBe("auto");
    expect(store().settings.threadOrbShape).toBe("auto");
    expect(store().settings.perThreadOrb).toEqual({
      good: { palette: "mint" },
      both: { palette: "rose", shape: "triangle" },
      partly: { shape: "diamond" },
    });
  });

  it("sets and clears one thread's own orb look", () => {
    const store = () => useVoiceModeStore.getState();
    store().setThreadOrb("thread-x", { shape: "hexagon" });
    store().setThreadOrb("thread-x", { palette: "cyan" });
    expect(store().settings.perThreadOrb["thread-x"]).toEqual({
      shape: "hexagon",
      palette: "cyan",
    });
    store().setThreadOrb("thread-x", { shape: undefined });
    expect(store().settings.perThreadOrb["thread-x"]).toEqual({ palette: "cyan" });
    store().setThreadOrb("thread-x", null);
    expect(store().settings.perThreadOrb["thread-x"]).toBeUndefined();
  });

  it("loads settings saved before orb looks existed", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ttsSpeed: 1.25, perThreadVoice: { k: { voiceId: "v" } } }),
    );
    vi.resetModules();
    const fresh = await import("./voiceModeStore");
    const settings = fresh.useVoiceModeStore.getState().settings;
    expect(settings.ttsSpeed).toBe(1.25);
    expect(settings.threadOrbPalette).toBe("auto");
    expect(settings.perThreadOrb).toEqual({});
  });

  it("still loads settings saved with the retired Call Desk orb look, and drops those keys", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ttsSpeed: 1.25,
        callDeskOrbPalette: "rose",
        callDeskOrbShape: "clover",
        threadOrbPalette: "mint",
      }),
    );
    vi.resetModules();
    const fresh = await import("./voiceModeStore");
    const settings = fresh.useVoiceModeStore.getState().settings;
    expect(settings.ttsSpeed).toBe(1.25);
    expect(settings.threadOrbPalette).toBe("mint");
    expect(settings).not.toHaveProperty("callDeskOrbPalette");
    expect(settings).not.toHaveProperty("callDeskOrbShape");
  });

  it("waits 1.5s of silence by default and moves both old defaults up", () => {
    expect(DEFAULT_VOICE_MODE_SETTINGS.silenceMs).toBe(1_500);
    const store = () => useVoiceModeStore.getState();
    store().updateSettings({ silenceMs: 650 });
    expect(store().settings.silenceMs).toBe(1_500);
    store().updateSettings({ silenceMs: 1_150 });
    expect(store().settings.silenceMs).toBe(1_500);
    // Any other choice is the user's own and stays, within 0.4s to 4s.
    store().updateSettings({ silenceMs: 700 });
    expect(store().settings.silenceMs).toBe(700);
    store().updateSettings({ silenceMs: 3_000 });
    expect(store().settings.silenceMs).toBe(3_000);
    store().updateSettings({ silenceMs: 9_000 });
    expect(store().settings.silenceMs).toBe(4_000);
  });

  it("moves a saved 1.15s pause up on load and keeps a custom one", async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ silenceMs: 1_150 }));
    vi.resetModules();
    const legacy = await import("./voiceModeStore");
    expect(legacy.useVoiceModeStore.getState().settings.silenceMs).toBe(1_500);

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ silenceMs: 2_200 }));
    vi.resetModules();
    const custom = await import("./voiceModeStore");
    expect(custom.useVoiceModeStore.getState().settings.silenceMs).toBe(2_200);
  });

  it("stitches pauses by default and remembers turning it off", async () => {
    expect(DEFAULT_VOICE_MODE_SETTINGS.stitchPauses).toBe(true);
    useVoiceModeStore.getState().updateSettings({ stitchPauses: false });
    expect(useVoiceModeStore.getState().settings.stitchPauses).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").stitchPauses).toBe(false);
    vi.resetModules();
    const fresh = await import("./voiceModeStore");
    expect(fresh.useVoiceModeStore.getState().settings.stitchPauses).toBe(false);

    // A held clip can be sent now; with nothing held the request does nothing.
    const store = () => useVoiceModeStore.getState();
    store().flushPendingStitch();
    expect(store().stitchFlushRequest).toBe(0);
    store().setStitchPending(true);
    store().flushPendingStitch();
    expect(store().stitchFlushRequest).toBe(1);
  });

  it("defaults spoken reply style to brief, migrates legacy concise off, and persists picks", async () => {
    expect(DEFAULT_VOICE_MODE_SETTINGS.replyStyle).toBe("brief");
    const store = () => useVoiceModeStore.getState();
    store().updateSettings({ replyStyle: "normal" });
    expect(store().settings.replyStyle).toBe("normal");
    expect(store().settings.conciseVoiceHint).toBe(true);
    store().updateSettings({ replyStyle: "off" });
    expect(store().settings.replyStyle).toBe("off");
    expect(store().settings.conciseVoiceHint).toBe(false);

    // Legacy saved settings without `replyStyle` honor `conciseVoiceHint: false` -> "off".
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ conciseVoiceHint: false }));
    vi.resetModules();
    const offLoaded = await import("./voiceModeStore");
    expect(offLoaded.useVoiceModeStore.getState().settings.replyStyle).toBe("off");
    expect(offLoaded.useVoiceModeStore.getState().settings.conciseVoiceHint).toBe(false);

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ conciseVoiceHint: true }));
    vi.resetModules();
    const briefLoaded = await import("./voiceModeStore");
    expect(briefLoaded.useVoiceModeStore.getState().settings.replyStyle).toBe("brief");
  });
});
