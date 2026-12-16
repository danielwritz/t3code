import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { moveVoiceCall, moveVoiceCallBySpeech, type SpokenMoveDeps } from "./voiceCallIntents";
import { useVoiceModeStore } from "./voiceModeStore";

const envId = "env-local" as EnvironmentId;
const thread = (id: string, title: string) => ({
  threadRef: scopeThreadRef(envId, id as ThreadId),
  title,
});
const notes = thread("thread-notes", "Notes");
const hub = thread("thread-hub", "Everything");
const garden = thread("thread-garden", "Garden");
const gardenLamps = thread("thread-garden-lamps", "Garden lamps");
const kitchenLamps = thread("thread-kitchen-lamps", "Kitchen lamps on a timer");
const hallLamps = thread("thread-hall-lamps", "Hall lamps on a timer");
const library = thread("thread-library", "Library");
const key = (target: { readonly threadRef: ScopedThreadRef }) => scopedThreadKey(target.threadRef);

function setup(everything: typeof hub | null = hub) {
  useVoiceModeStore.getState().resetAllForTests();
  const announce = vi.fn<SpokenMoveDeps["announce"]>();
  const deps: SpokenMoveDeps = {
    threads: () => [notes, hub, garden, gardenLamps, kitchenLamps, hallLamps, library],
    everything: () => everything,
    screenThread: () => library,
    announce,
  };
  const fromKey = useVoiceModeStore.getState().joinThread(notes);
  return { announce, deps, fromKey, store: () => useVoiceModeStore.getState() };
}

describe("moveVoiceCall", () => {
  it("moves the call, says so once on the moved call, and never moves onto itself", () => {
    const { announce, fromKey, store } = setup();
    expect(moveVoiceCall(fromKey, garden, announce)).toBe(key(garden));
    expect(store().sessionOrder).toEqual([key(garden)]);
    expect(store().micTargetKey).toBe(key(garden));
    expect(announce).toHaveBeenCalledExactlyOnceWith(key(garden), "You’re now talking to Garden.");

    expect(moveVoiceCall(fromKey, library, announce)).toBeNull();
    expect(moveVoiceCall(key(garden), garden, announce)).toBeNull();
    expect(store().sessionOrder).toEqual([key(garden)]);
    expect(announce).toHaveBeenCalledOnce();
  });

  it("gives the mic to a target that already has its own call, keeping both calls", () => {
    const { announce, fromKey, store } = setup();
    store().joinThread({ ...library, focusMic: false });
    store().setMicMuted(true);
    expect(moveVoiceCall(fromKey, library, announce)).toBe(key(library));
    expect(store().sessionOrder).toEqual([fromKey, key(library)]);
    expect(store().micTargetKey).toBe(key(library));
    expect(store().micMuted).toBe(true);
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      key(library),
      "You’re now talking to Library.",
    );
  });
});

describe("moveVoiceCallBySpeech", () => {
  it.each([
    { words: "Move this call to the garden thread.", movedTo: garden },
    { words: "Move this call to Garden lamps, please", movedTo: gardenLamps },
    { words: "Move this call to kitchen lamps", movedTo: kitchenLamps },
    { words: "Back to Everything.", movedTo: hub },
    { words: "Okay, take me back to everything please", movedTo: hub },
    { words: "Move this call to Everything", movedTo: hub },
    { words: "Transfer my call over here", movedTo: library },
    { words: "Move the one call to this chat", movedTo: library },
    { words: "Replace the current call with a call to the library", movedTo: library },
  ])("moves the call for '$words'", ({ words, movedTo }) => {
    const { announce, deps, fromKey, store } = setup();
    expect(moveVoiceCallBySpeech(fromKey, words, deps)).toBe(true);
    expect(store().sessionOrder).toEqual([key(movedTo)]);
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      key(movedTo),
      `You’re now talking to ${movedTo.title}.`,
    );
  });

  it.each([
    "Move this call to the weather thread",
    "Move this call to notes",
    "Move the call to the timer",
    "Do we have a way to move this call yet?",
    "Don't move this call to Garden",
    "Move this call to Garden later",
    "The garden needs water",
    "Go back to everything we said about the lamps",
    "Resume everything",
    "Put the labels back to everything",
  ])("leaves '%s' to the thread and keeps the call", (words) => {
    const { announce, deps, fromKey, store } = setup();
    expect(moveVoiceCallBySpeech(fromKey, words, deps)).toBe(false);
    expect(store().sessionOrder).toEqual([fromKey]);
    expect(announce).not.toHaveBeenCalled();
  });

  it("never guesses between threads that share the name, and asks for the full name", () => {
    const { announce, deps, fromKey, store } = setup();
    expect(moveVoiceCallBySpeech(fromKey, "Move this call to lamps on a timer", deps)).toBe(true);
    expect(store().sessionOrder).toEqual([fromKey]);
    expect(store().transferredFrom).toEqual({});
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      fromKey,
      "More than one thread matches lamps on a timer. Say its full name.",
    );
  });

  it("leaves 'back to Everything' to the thread when no Everything thread is set", () => {
    const { announce, deps, fromKey, store } = setup(null);
    expect(moveVoiceCallBySpeech(fromKey, "Back to Everything", deps)).toBe(false);
    expect(store().sessionOrder).toEqual([fromKey]);
    expect(announce).not.toHaveBeenCalled();
  });

  it("does nothing for words spoken to a call that already moved away", () => {
    const { announce, deps, fromKey, store } = setup();
    moveVoiceCall(fromKey, garden, announce);
    announce.mockClear();
    expect(moveVoiceCallBySpeech(fromKey, "Move this call to Library", deps)).toBe(false);
    expect(store().sessionOrder).toEqual([key(garden)]);
    expect(announce).not.toHaveBeenCalled();
  });
});
