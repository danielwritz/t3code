import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  lookupVoiceTranscript,
  useVoiceTranscriptStore,
  VOICE_TRANSCRIPT_LIMIT,
  VOICE_TRANSCRIPT_STORAGE_KEY,
} from "./voiceTranscriptStore";

/** Unit tests run without a DOM: a small in-memory localStorage stands in for the browser's. */
const memory = new Map<string, string>();
let quotaFull = false;
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (quotaFull) throw new DOMException("full", "QuotaExceededError");
      memory.set(key, value);
    },
    removeItem: (key: string) => void memory.delete(key),
  },
});

const store = () => useVoiceTranscriptStore.getState();

describe("voiceTranscriptStore", () => {
  beforeEach(() => {
    quotaFull = false;
    store().resetForTests();
  });

  it("finds one clip by its message id, attachment id or file name", () => {
    store().setPendingTranscript({ messageId: "m1", attachmentId: "a1", attachmentName: "v.wav" });
    expect(lookupVoiceTranscript(store(), { messageId: "m1" })?.status).toBe("pending");

    store().setReadyTranscript({ attachmentId: "a1" }, "  Deploy the fix  ");
    for (const keys of [{ messageId: "m1" }, { attachmentId: "a1" }, { attachmentName: "v.wav" }]) {
      expect(lookupVoiceTranscript(store(), keys)).toMatchObject({
        status: "ready",
        text: "Deploy the fix",
      });
    }
    expect(lookupVoiceTranscript(store(), { messageId: "other" })).toBeUndefined();

    // Empty words are no transcript.
    store().setReadyTranscript({ messageId: "m2" }, "   ");
    expect(lookupVoiceTranscript(store(), { messageId: "m2" })?.status).toBe("unavailable");
  });

  it("keeps transcripts across reloads, keeps the newest 500, and turns stale pending into unavailable", async () => {
    store().setReadyTranscript({ messageId: "kept" }, "Hello");
    store().setPendingTranscript({ messageId: "stuck" });
    vi.resetModules();
    const fresh = await import("./voiceTranscriptStore");
    const reloaded = fresh.useVoiceTranscriptStore.getState();
    expect(fresh.lookupVoiceTranscript(reloaded, { messageId: "kept" })?.text).toBe("Hello");
    expect(fresh.lookupVoiceTranscript(reloaded, { messageId: "stuck" })?.status).toBe(
      "unavailable",
    );

    for (let i = 0; i < VOICE_TRANSCRIPT_LIMIT + 5; i++) {
      store().setReadyTranscript({ messageId: `m${i}` }, `words ${i}`);
    }
    const saved = JSON.parse(memory.get(VOICE_TRANSCRIPT_STORAGE_KEY) ?? "[]");
    expect(saved).toHaveLength(VOICE_TRANSCRIPT_LIMIT);
    expect(lookupVoiceTranscript(store(), { messageId: "m0" })).toBeUndefined();
    expect(lookupVoiceTranscript(store(), { messageId: "m504" })?.text).toBe("words 504");
  });

  it("still works when storage is full or holds junk", async () => {
    quotaFull = true;
    store().setReadyTranscript({ messageId: "m1" }, "Still here");
    expect(lookupVoiceTranscript(store(), { messageId: "m1" })?.text).toBe("Still here");

    memory.set(VOICE_TRANSCRIPT_STORAGE_KEY, "{not json");
    vi.resetModules();
    const fresh = await import("./voiceTranscriptStore");
    expect(fresh.useVoiceTranscriptStore.getState().byKey).toEqual({});
  });
});
