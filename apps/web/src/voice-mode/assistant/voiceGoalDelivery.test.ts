import { EnvironmentId, RunId, ThreadId, type VoiceGoalReceipt } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { createVoiceGoalDelivery, type StoreOnce } from "./voiceGoalDelivery";

const origin = {
  environmentId: EnvironmentId.make("test"),
  anchorThreadId: ThreadId.make("anchor"),
  callId: "call",
  scope: "local",
  groupId: null,
} as const;
const receipt: VoiceGoalReceipt = {
  requestId: "work",
  origin,
  threadId: ThreadId.make("worker"),
  runId: RunId.make("run"),
  state: "complete",
  nativeStatus: "complete",
  link: null,
  deliveryId: "delivery",
};

function fixture() {
  const inbox = new Set<string>();
  const store: StoreOnce = async (result) => {
    if (!result.deliveryId) throw new Error("Missing delivery");
    if (inbox.has(result.deliveryId)) return "duplicate";
    inbox.add(result.deliveryId);
    return "stored";
  };
  const events: string[] = [];
  const port = {
    current: () => true,
    read: vi.fn(async (): Promise<VoiceGoalReceipt | null> => receipt),
    pending: vi.fn(async () => [receipt.requestId]),
    launch: vi.fn(async () => receipt),
    acknowledge: vi.fn(async () => true),
    watch: vi.fn(() => () => {}),
    reconnect: () => () => {},
    close: () => {},
  };
  const open = () => createVoiceGoalDelivery(origin, port, store, (kind) => events.push(kind));
  return { port, inbox, open, events };
}

it("replays an unacknowledged result after restart without a second inbox notification", async () => {
  const { port, inbox, open, events } = fixture();
  port.acknowledge.mockResolvedValueOnce(false);
  const first = open();
  await first.resume();
  first.close();
  const next = open();
  await next.resume();
  expect(port.acknowledge).toHaveBeenCalledTimes(2);
  expect(port.acknowledge).toHaveBeenLastCalledWith("work", "delivery");
  expect(inbox.size).toBe(1);
  expect(events.filter((kind) => kind === "result-ready")).toHaveLength(1);
  expect(port.launch).not.toHaveBeenCalled();
  next.close();
});

it("resumes only a journaled request without inventing or forwarding an objective", async () => {
  const { port, open } = fixture();
  port.read.mockResolvedValueOnce({
    ...receipt,
    runId: null,
    deliveryId: null,
    state: "accepted",
    nativeStatus: null,
  });
  const api = open();
  await api.resume();
  expect(port.launch).toHaveBeenCalledWith("work", null);
  api.close();
});

it("closes the gap between a running receipt and subscribing to its worker", async () => {
  const { port, open, events } = fixture();
  port.launch.mockResolvedValueOnce({
    ...receipt,
    state: "running",
    nativeStatus: "active",
    deliveryId: null,
  });
  const api = open();
  await api.launch("work", "Check the sample");
  await api.read("work");
  expect(port.watch).toHaveBeenCalledTimes(1);
  expect(events).toEqual(["receipt", "state-changed", "result-ready"]);
  api.close();
});

it("ignores foreign results, closed calls and a late response from an old session", async () => {
  const { port, open, inbox } = fixture();
  const api = open();
  port.read.mockResolvedValueOnce({ ...receipt, origin: { ...origin, callId: "other" } });
  expect(await api.read("work")).toBeNull();
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<VoiceGoalReceipt>();
  port.read.mockImplementationOnce(() => {
    started.resolve();
    return reply.promise;
  });
  const pending = api.read("work");
  await started.promise;
  api.close();
  reply.resolve(receipt);
  expect(await pending).toBeNull();
  const changed = open();
  port.read.mockImplementationOnce(async () => {
    port.current = () => false;
    return receipt;
  });
  expect(await changed.read("work")).toBeNull();
  expect(inbox.size).toBe(0);
  expect(port.acknowledge).not.toHaveBeenCalled();
  changed.close();
});

it("delivers results that finish in reverse order once each, also when one is read again", async () => {
  const { port, open, inbox, events } = fixture();
  const result = (requestId: string) => ({
    ...receipt,
    requestId,
    threadId: ThreadId.make(`worker-${requestId}`),
    deliveryId: `delivery-${requestId}`,
  });
  const first = Promise.withResolvers<VoiceGoalReceipt>();
  const second = Promise.withResolvers<VoiceGoalReceipt>();
  port.launch.mockImplementationOnce(() => first.promise);
  port.launch.mockImplementationOnce(() => second.promise);
  port.acknowledge.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const api = open();
  const a = api.launch("a", "First objective");
  const b = api.launch("b", "Second objective");
  second.resolve(result("b"));
  expect((await b)?.requestId).toBe("b");
  first.resolve(result("a"));
  expect((await a)?.requestId).toBe("a");
  // The lost acknowledgement leaves "a" pending, so a reconnect reads it again.
  port.read.mockResolvedValueOnce(result("a"));
  await api.read("a");
  expect([...inbox].toSorted()).toEqual(["delivery-a", "delivery-b"]);
  expect(events.filter((kind) => kind === "result-ready")).toHaveLength(2);
  expect(port.acknowledge.mock.calls).toEqual([
    ["b", "delivery-b"],
    ["a", "delivery-a"],
    ["a", "delivery-a"],
  ]);
  api.close();
});
