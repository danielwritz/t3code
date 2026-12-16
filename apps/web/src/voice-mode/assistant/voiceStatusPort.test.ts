import { describe, expect, it, vi } from "vite-plus/test";

import type { CallOrigin, VoiceActionReceipt, VoiceActionRequest } from "./actionContract";
import { createVoiceStatusPort, withCurrentGroup } from "./voiceStatusPort";

const origin: CallOrigin = {
  callId: "local-call",
  environmentId: "boat",
  anchorThreadId: "anchor",
  scope: "local",
  groupId: "group",
};

function request(requestId: string, threadId = "anchor"): VoiceActionRequest {
  return { requestId, origin, action: { kind: "status", threadId } };
}

function reply(requestId: string, threadId = "anchor") {
  return { requestId, origin, threadId, status: "running" as const };
}

describe("call-bound status lookup", () => {
  it("accepts a slow read, finishes another first and routes each answer once", async () => {
    const slow = Promise.withResolvers<ReturnType<typeof reply>>();
    const lookup = vi.fn((input: VoiceActionRequest) =>
      input.requestId === "first" ? slow.promise : Promise.resolve(reply("second", "sibling")),
    );
    const events: string[] = [];
    const port = createVoiceStatusPort(origin, lookup, (kind, receipt) => {
      events.push(receipt.requestId + ":" + kind);
    });
    const signal = new AbortController().signal;
    const receipts: VoiceActionReceipt[] = [];
    const secondDone = Promise.withResolvers<void>();
    port.subscribe((receipt) => {
      receipts.push(receipt);
      if (receipt.requestId === "second") secondDone.resolve();
    });

    const accepted = await port.submit(request("first"), signal);
    expect(accepted.state).toBe("accepted");
    expect(await port.submit(request("first"), signal)).toEqual(accepted);
    expect((await port.submit(request("first", "other"), signal)).state).toBe("failed");
    await port.submit(request("second", "sibling"), signal);
    await secondDone.promise;
    expect(receipts.map((r) => r.requestId)).toEqual(["second"]);
    slow.resolve(reply("first"));
    await slow.promise;
    expect(receipts).toEqual([
      {
        requestId: "second",
        callId: origin.callId,
        threadId: "sibling",
        state: "complete",
        summary: "running",
      },
      {
        requestId: "first",
        callId: origin.callId,
        threadId: "anchor",
        state: "complete",
        summary: "running",
      },
    ]);
    const replay = await port.submit(request("first"), signal);
    expect(replay.state).toBe("complete");
    expect(replay.summary).toBeUndefined();
    expect(receipts).toHaveLength(2);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      "first:receipt",
      "second:receipt",
      "second:result-ready",
      "second:state-changed",
      "first:result-ready",
      "first:state-changed",
    ]);
  });

  it("rejects changed bindings and discards a reply from another origin or destination", async () => {
    const signal = new AbortController().signal;
    const foreign = { ...origin, environmentId: "elsewhere" };
    const lookup = vi.fn(async (input: VoiceActionRequest) =>
      input.requestId === "wrong-call"
        ? { ...reply("wrong-call"), origin: foreign }
        : reply("wrong-thread", "unrelated"),
    );
    const port = createVoiceStatusPort(origin, lookup);
    const delivered: VoiceActionReceipt[] = [];
    const done = Promise.withResolvers<void>();
    port.subscribe((receipt) => {
      delivered.push(receipt);
      if (delivered.length === 2) done.resolve();
    });
    const denied = await port.submit({ ...request("forged"), origin: foreign }, signal);
    expect(denied.state).toBe("failed");
    expect(lookup).not.toHaveBeenCalled();
    await port.submit(request("wrong-call"), signal);
    await port.submit(request("wrong-thread"), signal);
    await done.promise;
    expect(delivered.map((r) => [r.state, r.summary])).toEqual([
      ["failed", undefined],
      ["failed", undefined],
    ]);
  });

  it("asks with the thread's group as it is now, and answers under the call's own origin", async () => {
    const ungrouped = { ...origin, groupId: null };
    let group: string | null = "garden beds";
    // Like the server: no answer unless the request names the thread's own group.
    const server = vi.fn(async (input: VoiceActionRequest) =>
      input.origin.groupId === group
        ? { ...reply(input.requestId), origin: { ...input.origin } }
        : null,
    );
    const port = createVoiceStatusPort(
      ungrouped,
      withCurrentGroup(server, () => group),
    );
    const states: string[] = [];
    port.subscribe((receipt) => states.push(receipt.state));
    const ask = async (requestId: string) => {
      await port.submit({ ...request(requestId), origin: ungrouped }, new AbortController().signal);
      await vi.waitFor(() => expect(states.length).toBe(server.mock.calls.length));
    };
    await ask("grouped");
    group = null;
    await ask("moved out");
    expect(states).toEqual(["complete", "complete"]);
    expect(server.mock.calls.map(([input]) => input.origin.groupId)).toEqual(["garden beds", null]);
  });

  it("refuses every action but a status read, so a model cannot approve or launch here", async () => {
    const lookup = vi.fn();
    const port = createVoiceStatusPort(origin, lookup);
    for (const kind of ["approve", "launch", "send"]) {
      const forged = { ...request(kind), action: { kind, threadId: "anchor" } };
      const receipt = await port.submit(
        forged as unknown as VoiceActionRequest,
        new AbortController().signal,
      );
      expect(receipt.state).toBe("failed");
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it("suppresses late answers after interruption and close even if the lookup ignores abort", async () => {
    const late = Promise.withResolvers<ReturnType<typeof reply>>();
    const port = createVoiceStatusPort(origin, () => late.promise);
    const delivered: VoiceActionReceipt[] = [];
    port.subscribe((receipt) => delivered.push(receipt));
    const interrupt = new AbortController();
    await port.submit(request("read"), interrupt.signal);
    interrupt.abort();
    await port.submit(request("late"), new AbortController().signal);
    port.close();
    late.resolve(reply("late"));
    await late.promise;
    expect(delivered.map((r) => [r.requestId, r.state])).toEqual([["read", "cancelled"]]);
  });
});
