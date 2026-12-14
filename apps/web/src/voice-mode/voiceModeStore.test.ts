import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { DEFAULT_VOICE_MODE_SETTINGS, useVoiceModeStore } from "./voiceModeStore";

const envId = "env-local" as EnvironmentId;
const refA = scopeThreadRef(envId, "thread-a" as ThreadId);
const refB = scopeThreadRef(envId, "thread-b" as ThreadId);

describe("useVoiceModeStore", () => {
  beforeEach(() => {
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

  it("waits 1.15s of silence by default and moves the old 0.65s default up", () => {
    expect(DEFAULT_VOICE_MODE_SETTINGS.silenceMs).toBe(1_150);
    useVoiceModeStore.getState().updateSettings({ silenceMs: 650 });
    expect(useVoiceModeStore.getState().settings.silenceMs).toBe(1_150);
    useVoiceModeStore.getState().updateSettings({ silenceMs: 700 });
    expect(useVoiceModeStore.getState().settings.silenceMs).toBe(700);
  });
});
