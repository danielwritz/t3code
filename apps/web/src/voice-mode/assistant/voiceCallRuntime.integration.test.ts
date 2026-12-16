import { describe, expect, it } from "vite-plus/test";

import type { CallOrigin, VoiceActionReceipt, VoiceActionRequest } from "./actionContract";
import type { VoiceCallMemorySnapshot } from "./voiceCallMemory";
import {
  createVoiceCallRuntime,
  type VoiceConversationModel,
  type VoiceModelReply,
} from "./voiceCallRuntime";
import type { VoiceCallScope } from "./voiceInstructions";
import { toVoiceCallSnapshot } from "./voiceFastConversation";
import { composeVoiceTurnContext, type VoiceCallSnapshot } from "./voiceInstructionsContext";
import { createVoiceStatusPort } from "./voiceStatusPort";

const BASE_MS = Date.parse("2026-12-15T21:14:00.000Z");
const iso = (atMs: number) => new Date(BASE_MS + atMs).toISOString();

const origins: Record<string, CallOrigin> = {
  everything: {
    callId: "everything",
    environmentId: "env-1",
    anchorThreadId: "everything",
    groupId: null,
    scope: "everything",
  },
  catalog: {
    callId: "catalog",
    environmentId: "env-1",
    anchorThreadId: "catalog",
    groupId: "library",
    scope: "local",
  },
};

const scopes: Record<string, VoiceCallScope> = {
  everything: { kind: "everything" },
  catalog: {
    kind: "thread",
    threadId: "catalog",
    threadTitle: "Library catalog",
    groupId: "library",
  },
};

function toSnapshot(
  callId: string,
  memory: VoiceCallMemorySnapshot,
  nowMs: number,
): VoiceCallSnapshot {
  return toVoiceCallSnapshot({
    callId,
    scope: scopes[callId] ?? { kind: "everything" },
    memory,
    nowMs,
    toIso: iso,
    timeZone: "America/New_York",
  });
}

describe("call runtime with the #42 status port and the #44 context composer", () => {
  it("answers a new topic while a read is delayed and delivers its result once, to its own call", async () => {
    let clock = 0;
    const read = Promise.withResolvers<void>();
    const received = Promise.withResolvers<void>();
    const lookups: VoiceActionRequest[] = [];
    const redeliver: Array<() => void> = [];
    const spoken: Array<readonly [string, string]> = [];
    const badges: Array<readonly [string, number]> = [];
    const contexts: Array<readonly [string, string]> = [];
    let ids = 0;

    const model: VoiceConversationModel = {
      respond: ({ callId, utterance, memory }) => {
        contexts.push([callId, composeVoiceTurnContext(toSnapshot(callId, memory, clock)).context]);
        const threadId = /status of ([\w-]+)/i.exec(utterance)?.[1];
        const reply: VoiceModelReply = threadId
          ? {
              speech: `Checking ${threadId}.`,
              intent: { action: { kind: "status", threadId }, reference: "named" },
            }
          : { speech: `Noted: ${utterance}`, intent: null };
        return Promise.resolve(reply);
      },
    };

    const runtime = createVoiceCallRuntime({
      createPort: (callOrigin) => {
        const port = createVoiceStatusPort(callOrigin, async (request) => {
          lookups.push(request);
          await read.promise;
          const { requestId, origin: bound, action } = request;
          return { requestId, origin: bound, threadId: action.threadId, status: "running" };
        });
        // Tees each delivery so the test can replay the same terminal receipt.
        return {
          ...port,
          subscribe: (listener: (receipt: VoiceActionReceipt) => void) =>
            port.subscribe((receipt) => {
              redeliver.push(() => listener(receipt));
              listener(receipt);
            }),
        };
      },
      model,
      speaker: {
        speak: (callId, text) => {
          spoken.push([callId, text]);
          return Promise.resolve();
        },
        stop: () => {},
      },
      newId: () => `id-${++ids}`,
      now: () => ++clock,
      hooks: {
        onBadge: (callId, count) => badges.push([callId, count]),
        onTiming: ({ kind }) => {
          if (kind === "receipt") received.resolve();
        },
      },
    });
    runtime.openCall(origins.everything!);
    runtime.openCall(origins.catalog!);
    const say = async (text: string) => {
      const token = runtime.beginCapture();
      if (!token) throw new Error("mic refused");
      await runtime.finalizeCapture(token, text);
    };
    const settle = () =>
      Promise.resolve()
        .then(() => undefined)
        .then(() => undefined);

    await say("status of forecast");
    await say("what is on the reading list");
    expect(spoken).toEqual([
      ["everything", "Checking forecast."],
      ["everything", "Noted: what is on the reading list"],
    ]);

    runtime.rebindMic("catalog");
    runtime.setFocusedCall("catalog");
    await say("which shelf holds the atlas");
    const catalogContext = contexts.at(-1);
    expect(catalogContext?.[0]).toBe("catalog");
    expect(catalogContext?.[1]).not.toMatch(/forecast|reading list/i);

    read.resolve();
    await received.promise;
    expect(lookups.map(({ origin: bound }) => bound.callId)).toEqual(["everything"]);
    expect(badges).toEqual([["everything", 1]]);
    expect(spoken.filter(([callId]) => callId === "catalog")).toEqual([
      ["catalog", "Noted: which shelf holds the atlas"],
    ]);

    runtime.setFocusedCall("everything");
    for (const again of redeliver) again();
    await settle();
    runtime.setFocusedCall("catalog");
    runtime.setFocusedCall("everything");
    expect(spoken.filter(([, text]) => text.startsWith("status of forecast"))).toEqual([
      ["everything", "status of forecast: running."],
    ]);
    expect(runtime.memory("catalog")?.jobs).toEqual([]);

    runtime.rebindMic("everything");
    await say("anything else");
    const everythingContext = contexts.at(-1)?.[1] ?? "";
    expect(everythingContext).toMatch(/status of forecast/);
    expect(everythingContext).not.toMatch(/Ready to announce/);
  });
});
