import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createCallHelper, type CallHelperWorkAction } from "./assistant/callHelper/callHelper";
import type { HelperTag } from "./assistant/callHelper/callHelperTags";
import { recordHelperActionCues } from "./assistant/voiceFastConversationHost";
import {
  HELPER_ACTION_CUE_HOLD_MS,
  HELPER_ACTION_CUE_MS,
  useVoiceModeStore,
} from "./voiceModeStore";

const envId = "env-local" as EnvironmentId;
const callRefA = scopeThreadRef(envId, "thread-call-a" as ThreadId);
const callRefB = scopeThreadRef(envId, "thread-call-b" as ThreadId);
const kiteRef = scopeThreadRef(envId, "thread-kite" as ThreadId);
const gardenRef = scopeThreadRef(envId, "thread-garden" as ThreadId);
const lampsRef = scopeThreadRef(envId, "thread-lamps" as ThreadId);

describe("Call Helper orb action cues", () => {
  beforeEach(() => {
    useVoiceModeStore.getState().resetAllForTests();
  });

  it("dedupes active cues, caps at 2, fades then auto-clears, attaches threadRef, and clears on call end", () => {
    vi.useFakeTimers();
    try {
      const store = () => useVoiceModeStore.getState();
      const keyA = store().joinThread({ threadRef: callRefA, title: "Everything" });
      const keyB = store().joinThread({ threadRef: callRefB, title: "Paint shop" });

      // Blank title is ignored.
      expect(store().recordHelperActionCue({ kind: "started", title: "   " })).toBeNull();
      expect(store().helperActionCues).toEqual([]);

      // Started cue without threadRef yet, then threadRef attaches once created.
      const id1 = store().recordHelperActionCue({
        kind: "started",
        title: "Fix the kite page",
        callKey: keyA,
      });
      expect(id1).not.toBeNull();
      store().attachHelperActionCueThread(id1!, kiteRef);
      expect(store().helperActionCues[0]?.threadRef).toEqual(kiteRef);

      // Duplicate active cue refreshes in place without adding a second pill.
      vi.advanceTimersByTime(2_000);
      const dupId = store().recordHelperActionCue({
        kind: "started",
        title: "Fix the kite page",
        callKey: keyA,
      });
      expect(dupId).toBe(id1);
      expect(store().helperActionCues).toHaveLength(1);

      // Different kind on the same thread is not deduped.
      store().recordHelperActionCue({
        kind: "sent",
        title: "Fix the kite page",
        threadRef: kiteRef,
        callKey: keyA,
      });
      expect(store().helperActionCues.map((c) => `${c.kind}:${c.title}`)).toEqual([
        "started:Fix the kite page",
        "sent:Fix the kite page",
      ]);

      // Third distinct cue evicts the oldest so at most 2 stay visible.
      store().recordHelperActionCue({
        kind: "sent",
        title: "Garden fence",
        threadRef: gardenRef,
        callKey: keyB,
      });
      expect(store().helperActionCues.map((c) => `${c.kind}:${c.title}`)).toEqual([
        "sent:Fix the kite page",
        "sent:Garden fence",
      ]);

      // Leaving call A clears only call A's cues while call B stays open.
      store().leaveThread(keyA);
      expect(store().helperActionCues.map((c) => c.title)).toEqual(["Garden fence"]);

      // Hold period keeps fading=false, then enters fading, then removes at total lifetime.
      vi.advanceTimersByTime(HELPER_ACTION_CUE_HOLD_MS - 1);
      expect(store().helperActionCues[0]?.fading).toBe(false);
      vi.advanceTimersByTime(1);
      expect(store().helperActionCues[0]?.fading).toBe(true);
      vi.advanceTimersByTime(HELPER_ACTION_CUE_MS - HELPER_ACTION_CUE_HOLD_MS);
      expect(store().helperActionCues).toEqual([]);

      // Leaving the last active call clears remaining cues immediately.
      store().recordHelperActionCue({
        kind: "sent",
        title: "Porch lamps",
        threadRef: lampsRef,
      });
      expect(store().helperActionCues).toHaveLength(1);
      store().leaveThread(keyB);
      expect(store().helperActionCues).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits confirmed work actions with resolved titles and omits non-work or rejected turns", async () => {
    const logged: Array<{
      readonly tags: ReadonlyArray<HelperTag>;
      readonly work: ReadonlyArray<CallHelperWorkAction>;
    }> = [];
    let nextNewId = 0;
    const pendingStarts: Array<() => void> = [];
    const replies: string[] = [];
    const helper = createCallHelper({
      callThread: { threadId: "t-call", title: "Everything" },
      converse: async () => replies.shift() ?? "",
      actions: {
        start: () =>
          new Promise<string>((resolve) => {
            const id = `t-new-${++nextNewId}`;
            pendingStarts.push(() => resolve(id));
          }),
        send: async () => {},
        open: () => {},
        threads: () => [
          { threadId: "t-call", title: "Everything" },
          { threadId: "t-garden", title: "Garden fence", state: "finished its last work" },
          { threadId: "t-other-1", title: "Lamp", project: "Shop A" },
          { threadId: "t-other-2", title: "Lamp", project: "Shop B" },
        ],
        latestReply: () => null,
      },
      announce: () => {},
      busy: () => false,
      talk: () => [],
      now: () => 1_000,
      clock: () => "3:30 PM",
      onActions: (tags, work) => logged.push({ tags, work }),
    });

    // Positive 1: work-new reports started with capitalized title and threadIdReady promise.
    replies.push('{work new "fix the kite page"} Starting that now.');
    await helper.respond("start a thread to fix the kite page", new AbortController().signal);
    expect(logged.at(-1)?.work).toMatchObject([
      { kind: "started", title: "Fix the kite page", threadId: null },
    ]);
    pendingStarts.shift()?.();
    expect(await logged.at(-1)?.work[0]?.threadIdReady).toBe("t-new-1");

    // Positive 2: work-in existing thread reports sent with canonical title and threadId.
    replies.push('{work in "garden fence" "retry the paint check"} Sent to Garden fence.');
    await helper.respond("tell the garden fence thread to retry", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([
      { kind: "sent", title: "Garden fence", threadId: "t-garden" },
    ]);

    // Positive 3: work-same resolves R2 to its thread title rather than "R2".
    replies.push('{work same R2 "use matte white"} Sent that update.');
    await helper.respond("tell them to use matte white", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([
      { kind: "sent", title: "Garden fence", threadId: "t-garden" },
    ]);

    // Negative 1: open and stop never emit started/sent cues.
    replies.push('{open "Garden fence"} Opening Garden fence.');
    await helper.respond("open Garden fence", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([]);

    replies.push("{stop R2} Stopping it.");
    await helper.respond("stop the garden fence job", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([]);

    // Negative 2: unclear work-in target is rejected and emits no work cue.
    replies.push('{work in "Lamp" "check bulbs"} Sent to Lamp.');
    await helper.respond("tell Lamp to check bulbs", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([]);

    // Negative 3: promise-guard rejection (spoken claim with no tags) emits no work cue.
    replies.push("I started checking the porch lamps.", "I have not started that yet.");
    await helper.respond("check the porch lamps", new AbortController().signal);
    expect(logged.at(-1)?.work).toEqual([]);

    helper.close();
  });

  it("wires confirmed work actions to voiceModeStore and upgrades Started cues once threadId resolves", async () => {
    const store = () => useVoiceModeStore.getState();
    const callKey = store().joinThread({ threadRef: callRefA, title: "Everything" });

    let resolveId!: (id: string) => void;
    const ready = new Promise<string>((resolve) => {
      resolveId = resolve;
    });

    recordHelperActionCues(callKey, [
      { kind: "started", title: "Fix the kite page", threadId: null, threadIdReady: ready },
      { kind: "sent", title: "Garden fence", threadId: "thread-garden" },
    ]);

    expect(store().helperActionCues.map((c) => [c.kind, c.title, c.threadRef])).toEqual([
      ["started", "Fix the kite page", undefined],
      ["sent", "Garden fence", gardenRef],
    ]);

    resolveId("thread-kite");
    await Promise.resolve();
    await Promise.resolve();

    expect(store().helperActionCues[0]?.threadRef).toEqual(kiteRef);

    // Actions for an already-ended call are ignored.
    store().leaveThread(callKey);
    recordHelperActionCues(callKey, [
      { kind: "sent", title: "Porch lamps", threadId: "thread-lamps" },
    ]);
    expect(store().helperActionCues).toEqual([]);
  });
});
