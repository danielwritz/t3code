import { describe, expect, it } from "vite-plus/test";

import { VoiceCallMemory } from "./voiceCallMemory";

describe("VoiceCallMemory thread narration", () => {
  it("merges consecutive sentences from the same thread without evicting earlier user/helper turns", () => {
    const memory = new VoiceCallMemory();
    memory.record({ role: "user", text: "How is the porch lamp?", atMs: 1 });
    memory.record({ role: "assistant", text: "Checking now.", atMs: 2 });
    memory.record({ role: "user", text: "Also check the shed.", atMs: 3 });
    memory.record({ role: "assistant", text: "On it.", atMs: 4 });
    memory.record({ role: "user", text: "And the paint shop?", atMs: 5 });

    const sentences = [
      "The porch lamp is wired.",
      "The garden shed roof is sealed.",
      "The paint shop opens at noon.",
      "Primer is on the bench.",
      "All three checks passed.",
    ];
    for (const [index, text] of sentences.entries()) {
      memory.recordThreadLine({
        text,
        threadTitle: "Garden plan",
        atMs: 10 + index,
        interrupted: false,
      });
    }

    const snap = memory.snapshot();
    expect(snap.recent).toHaveLength(6);
    expect(snap.recent[0]?.text).toBe("How is the porch lamp?");
    expect(snap.recent[5]).toEqual({
      role: "thread",
      threadTitle: "Garden plan",
      text: sentences.join(" "),
      atMs: 14,
    });
  });

  it("tracks exact heard vs unheard split when sentence 2 is interrupted with known playedChars", () => {
    const memory = new VoiceCallMemory();
    memory.recordThreadLine({
      text: "The porch lamp is wired.",
      threadTitle: "Garden plan",
      atMs: 10,
      interrupted: false,
    });
    memory.recordThreadLine({
      text: "Next I will check the garden shed.",
      threadTitle: "Garden plan",
      atMs: 20,
      interrupted: true,
      playedChars: 11,
      interruptionId: "cut-1",
    });

    const entry = memory.snapshot().recent[0];
    expect(entry).toEqual({
      role: "thread",
      threadTitle: "Garden plan",
      text: "The porch lamp is wired. Next I will check the garden shed.",
      atMs: 20,
      spokenChars: "The porch lamp is wired.".length + 1 + 11,
      interruptionId: "cut-1",
    });
    expect(entry?.text.slice(0, entry.spokenChars)).toBe("The porch lamp is wired. Next I will");
    expect(entry?.text.slice(entry.spokenChars).trim()).toBe("check the garden shed.");
  });

  it("preserves sentence 1 as heard and marks sentence 2 uncertain when sentence 2 is cut off without playedChars", () => {
    const memory = new VoiceCallMemory();
    memory.recordThreadLine({
      text: "The porch lamp is wired.",
      threadTitle: "Garden plan",
      atMs: 10,
      interrupted: false,
    });
    memory.recordThreadLine({
      text: "Next I will check the garden shed.",
      threadTitle: "Garden plan",
      atMs: 20,
      interrupted: true,
      playedChars: undefined,
      interruptionId: "cut-2",
    });

    const entry = memory.snapshot().recent[0];
    expect(entry).toEqual({
      role: "thread",
      threadTitle: "Garden plan",
      text: "The porch lamp is wired. Next I will check the garden shed.",
      atMs: 20,
      spokenChars: "The porch lamp is wired.".length,
      partialUncertain: true,
      interruptionId: "cut-2",
    });
  });

  it("does not merge thread lines from different thread titles or after an already-interrupted line", () => {
    const memory = new VoiceCallMemory();
    memory.recordThreadLine({
      text: "Porch lamp is wired.",
      threadTitle: "Porch lamp",
      atMs: 10,
      interrupted: false,
    });
    memory.recordThreadLine({
      text: "Paint shop opens at noon.",
      threadTitle: "Paint shop",
      atMs: 20,
      interrupted: false,
    });
    memory.recordThreadLine({
      text: "Primer is ready.",
      threadTitle: "Paint shop",
      atMs: 30,
      interrupted: true,
      playedChars: 6,
      interruptionId: "cut-3",
    });
    memory.recordThreadLine({
      text: "Brushes are clean.",
      threadTitle: "Paint shop",
      atMs: 40,
      interrupted: false,
    });

    const recent = memory.snapshot().recent;
    expect(recent).toHaveLength(3);
    expect(recent[0]).toMatchObject({ threadTitle: "Porch lamp", text: "Porch lamp is wired." });
    expect(recent[1]).toMatchObject({
      threadTitle: "Paint shop",
      text: "Paint shop opens at noon. Primer is ready.",
      interruptionId: "cut-3",
    });
    expect(recent[2]).toMatchObject({ threadTitle: "Paint shop", text: "Brushes are clean." });
  });
});
