import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useVoiceModeStore } from "../voiceModeStore";
import {
  ASSISTANT_DEBUG_MAX_ACTIVATIONS,
  ASSISTANT_DEBUG_MAX_TURNS,
  assistantDebugCounters,
  beginAssistantTurn,
  clearAssistantDebug,
  recordAssistantActivation,
  recordTurnLatency,
  resetAssistantDebugForTests,
  startAssistantDebugBridge,
  useAssistantDebugStore,
} from "./assistantDebugStore";

const memory = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  },
});

const debug = () => useAssistantDebugStore.getState();
const voice = () => useVoiceModeStore.getState();
const porchRef = scopeThreadRef("env-garden" as EnvironmentId, "thread-porch" as ThreadId);

describe("assistantDebugStore", () => {
  beforeEach(() => {
    resetAssistantDebugForTests();
    voice().resetAllForTests();
  });

  it("keeps the last 50 turns and 250 activations, dropping rows of dropped turns", () => {
    for (let i = 0; i < ASSISTANT_DEBUG_MAX_TURNS + 10; i += 1) {
      beginAssistantTurn({ words: `Porch lamp ${i}` });
      recordAssistantActivation({ kind: "stt", status: "done" });
    }
    expect(debug().turns).toHaveLength(ASSISTANT_DEBUG_MAX_TURNS);
    expect(debug().turns[0]!.words).toBe("Porch lamp 10");
    const kept = new Set(debug().turns.map((turn) => turn.id));
    expect(debug().activations.every((row) => kept.has(row.turnId))).toBe(true);

    for (let i = 0; i < ASSISTANT_DEBUG_MAX_ACTIVATIONS + 20; i += 1) {
      recordAssistantActivation({ kind: "worker", status: "done" });
    }
    expect(debug().activations).toHaveLength(ASSISTANT_DEBUG_MAX_ACTIVATIONS);

    clearAssistantDebug();
    expect(debug().turns).toHaveLength(0);
    expect(debug().activations).toHaveLength(0);
    expect(debug().currentTurnId).toBeNull();
  });

  it("groups rows under the open turn, updates by id, and counts tools, corrections and stalls", () => {
    const fence = beginAssistantTurn({ words: "Paint the garden fence" });
    const helper = recordAssistantActivation({ kind: "call_helper", status: "running" });
    recordAssistantActivation({ id: helper, kind: "call_helper", status: "done", durationMs: 840 });
    recordAssistantActivation({ kind: "worker", status: "done", summary: "Paint Shop" });
    recordAssistantActivation({ kind: "second_look", status: "corrected" });
    const shop = beginAssistantTurn({ words: "Ask the paint shop" });
    recordAssistantActivation({ kind: "tts", status: "stalled" });
    recordAssistantActivation({ kind: "local_nav", status: "done", turnId: fence });

    const rows = debug().activations;
    expect(rows.find((row) => row.id === helper)).toMatchObject({
      status: "done",
      durationMs: 840,
      type: "Agent",
      turnId: fence,
    });
    expect(rows.filter((row) => row.turnId === shop).map((row) => row.kind)).toEqual(["tts"]);
    expect(assistantDebugCounters(rows)).toEqual({
      toolsFired: 2,
      correctedCount: 1,
      stallCount: 1,
    });
    expect(assistantDebugCounters([])).toEqual({ toolsFired: 0, correctedCount: 0, stallCount: 0 });
  });

  it("merges waits into the waterfall and sums only measured waits as dead air", () => {
    const turn = beginAssistantTurn({ mode: "hold-release" });
    recordTurnLatency({ turnId: turn, wait1SilenceMs: 120, wait2SttMs: 310 });
    recordTurnLatency({ turnId: turn, wait4HelperMs: 900.4, wait5TtsMs: Number.NaN });
    expect(debug().turns[0]!.latency).toEqual({
      wait1SilenceMs: 120,
      wait2SttMs: 310,
      wait3ScreenSightMs: null,
      wait4HelperMs: 900,
      wait5TtsMs: null,
      deadAirMs: 1_330,
    });
    expect(debug().turns[0]!.mode).toBe("hold-release");
  });

  it("never keeps tokens, keys or audio in summaries or details", () => {
    // Fake look-alike secrets are joined at runtime so no literal sits in the source.
    const bearer = ["Bearer", "porchlamp".repeat(3)].join(" ");
    const skKey = ["sk", "gardenfence".repeat(2)].join("-");
    const clip = "QmFzZTY0".repeat(8);
    beginAssistantTurn({ words: "Porch lamp" });
    recordAssistantActivation({
      kind: "call_helper",
      status: "done",
      summary: `${bearer} used`,
      input: `key ${skKey} and token: xyz`,
      output: {
        reply: "Lamp on at dusk",
        accessToken: "porch-paint-value",
        audio: clip,
        pcm: new Uint8Array([1, 2, 3]),
        outputTokens: 42,
      },
    });
    const row = debug().activations[0]!;
    const all = JSON.stringify(row);
    expect(all).not.toContain("porchlamp");
    expect(all).not.toContain("gardenfence");
    expect(all).not.toContain("porch-paint-value");
    expect(all).not.toContain("QmFzZTY0");
    expect(all).not.toContain("xyz");
    expect(row.output).toContain("Lamp on at dusk");
    expect(row.output).toContain('"outputTokens": 42');
    expect(row.output).toContain("[binary dropped]");
    // Plain words that only mention a key stay readable.
    recordAssistantActivation({ kind: "stt", status: "done", output: "Find the garden key" });
    expect(debug().activations[1]!.output).toBe("Find the garden key");
  });

  describe("passive voice bridge", () => {
    it("turns one spoken turn into mic, STT and TTS rows plus a waterfall", () => {
      let clock = 10_000;
      const stop = startAssistantDebugBridge(() => clock);
      voice().joinThread({ threadRef: porchRef, title: "Porch Lamp" });
      const callKey = voice().sessionOrder[0]!;

      voice().setMicState({ micPhase: "speech-detected" });
      clock += 2_000;
      voice().setMicState({ micPhase: "processing" });
      clock += 400;
      voice().setMicState({ micPhase: "listening", liveTranscript: "Turn on the porch lamp" });
      clock += 1_100;
      voice().setSpeakingState({ speakingThreadKey: callKey, effectiveTtsLabel: "Kokoro" });
      clock += 900;
      voice().setSpeakingState({ speakingThreadKey: null });
      stop();

      const [turn] = debug().turns;
      expect(turn).toMatchObject({
        words: "Turn on the porch lamp",
        callTitle: "Porch Lamp",
        mode: "hands-free",
      });
      expect(turn!.latency).toMatchObject({
        wait1SilenceMs: voice().settings.silenceMs,
        wait2SttMs: 400,
        wait4HelperMs: 1_100,
      });
      expect(debug().activations.map((row) => [row.kind, row.status, row.durationMs])).toEqual([
        ["mic_vad", "done", 2_000],
        ["stt", "done", 400],
        ["tts", "done", 900],
      ]);
    });

    it("records nothing without a call, and skips kinds that real wiring already reports", () => {
      const stop = startAssistantDebugBridge(() => 1);
      voice().setMicState({ micPhase: "speech-detected" });
      voice().setMicState({ micPhase: "processing" });
      expect(debug().turns).toHaveLength(0);

      voice().setMicState({ micPhase: "idle" });
      recordAssistantActivation({ kind: "mic_vad", status: "done" });
      clearAssistantDebug();
      voice().joinThread({ threadRef: porchRef, title: "Porch Lamp" });
      voice().setMicState({ micPhase: "speech-detected" });
      voice().setMicState({ micPhase: "processing" });
      stop();
      expect(debug().activations.map((row) => row.kind)).toEqual(["stt"]);
    });
  });
});
