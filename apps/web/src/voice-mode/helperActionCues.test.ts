import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CALL_HELPER_MAX_THREADS,
  createCallHelper,
  type CallHelperWorkAction,
} from "./assistant/callHelper/callHelper";
import type { HelperTag } from "./assistant/callHelper/callHelperTags";
import { recordHelperActionCues } from "./assistant/voiceFastConversationHost";
import { placeOrbCues } from "../components/voice/GlobalVoiceDock";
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

  it("emits Queued when all 6 slots are busy, links once dequeued, and clears failed starts at once", async () => {
    const store = () => useVoiceModeStore.getState();
    const callKey = store().joinThread({ threadRef: callRefA, title: "Everything" });
    const logged: Array<ReadonlyArray<CallHelperWorkAction>> = [];
    const pending: Array<{
      readonly title: string;
      readonly resolve: (id: string) => void;
      readonly reject: (err: Error) => void;
    }> = [];
    const replies: string[] = [];

    const helper = createCallHelper({
      callThread: { threadId: "t-call", title: "Everything" },
      converse: async () => replies.shift() ?? "",
      actions: {
        start: ({ title }) =>
          new Promise<string>((resolve, reject) => {
            pending.push({ title, resolve, reject });
          }),
        send: async () => {},
        open: () => {},
        threads: () => [
          { threadId: "t-call", title: "Everything" },
          { threadId: "t-garden", title: "Garden fence", state: "finished its last work" },
        ],
        latestReply: () => null,
      },
      announce: () => {},
      busy: () => false,
      talk: () => [],
      now: () => 1_000,
      clock: () => "3:55 PM",
      onActions: (_tags, work) => {
        logged.push(work);
        recordHelperActionCues(callKey, work);
      },
    });

    // Fill all 6 active slots.
    for (let i = 1; i <= CALL_HELPER_MAX_THREADS; i += 1) {
      replies.push(`{work new "job ${i}"} Starting job ${i}.`);
      await helper.respond(`start job ${i}`, new AbortController().signal);
      pending.at(-1)?.resolve(`t-slot-${i}`);
    }
    await Promise.resolve();
    store().clearHelperActionCue();

    // 7th job queues behind the 6 busy slots: cue says Queued (not Started), no link yet.
    replies.push('{work new "paint the gate"} Queued behind running work.');
    await helper.respond("start painting the gate", new AbortController().signal);
    expect(logged.at(-1)).toMatchObject([
      { kind: "queued", title: "Paint the gate", threadId: null },
    ]);
    expect(store().helperActionCues[0]).toMatchObject({
      kind: "queued",
      title: "Paint the gate",
    });
    expect(store().helperActionCues[0]?.threadRef).toBeUndefined();

    // Existing thread while full also queues as Queued (not Sent to), keeping its known threadId.
    replies.push('{work in "Garden fence" "tighten latch"} Queued for Garden fence.');
    await helper.respond("tell Garden fence to tighten the latch", new AbortController().signal);
    expect(logged.at(-1)).toEqual([
      { kind: "queued", title: "Garden fence", threadId: "t-garden" },
    ]);

    // Free slot 1: Paint the gate dequeues, starts, and attaches its link once id arrives.
    helper.threadSettled("t-slot-1", { kind: "done", text: "Spoken: Slot 1 done." });
    const dequeued = pending.find((p) => p.title === "Paint the gate");
    expect(dequeued).toBeDefined();
    dequeued?.resolve("t-gate");
    await Promise.resolve();
    await Promise.resolve();
    expect(store().helperActionCues[0]?.threadRef).toEqual(
      scopeThreadRef(envId, "t-gate" as ThreadId),
    );

    // Free another slot and test a failing start: its Started cue clears immediately on rejection.
    store().clearHelperActionCue();
    helper.threadSettled("t-slot-2", { kind: "done", text: "Spoken: Slot 2 done." });
    helper.threadSettled("t-slot-3", { kind: "done", text: "Spoken: Slot 3 done." });
    replies.push('{work new "fix broken porch"} Starting now.');
    await helper.respond("start fixing the broken porch", new AbortController().signal);
    expect(store().helperActionCues.map((c) => `${c.kind}:${c.title}`)).toEqual([
      "started:Fix broken porch",
    ]);
    pending.find((p) => p.title === "Fix broken porch")?.reject(new Error("RPC offline"));
    await Promise.resolve();
    await Promise.resolve();
    expect(store().helperActionCues).toEqual([]);

    helper.close();
  });

  it("places header-level cues beside the orb when there is 180 px of room and falls back below on narrow screens", () => {
    expect(placeOrbCues({ placement: "above", leftRoomPx: 500, rightRoomPx: 500 })).toEqual({
      side: "above",
    });
    expect(placeOrbCues({ placement: "below", leftRoomPx: 540, rightRoomPx: 420 })).toEqual({
      side: "left",
      maxWidthPx: 352,
    });
    expect(placeOrbCues({ placement: "below", leftRoomPx: 40, rightRoomPx: 500 })).toEqual({
      side: "right",
      maxWidthPx: 352,
    });
    expect(placeOrbCues({ placement: "below", leftRoomPx: 210, rightRoomPx: 80 })).toEqual({
      side: "left",
      maxWidthPx: 210,
    });
    // Narrow 390 px fallback: neither side reaches 180 px.
    expect(placeOrbCues({ placement: "below", leftRoomPx: 140, rightRoomPx: 60 })).toEqual({
      side: "below",
    });
  });
});
