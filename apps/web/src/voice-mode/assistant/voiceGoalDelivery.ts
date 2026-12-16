import type { ThreadId, VoiceGoalReceipt } from "@t3tools/contracts";

import type { CallOrigin } from "./actionContract";
import { sameOrigin } from "./voiceStatusPort";

interface Transport {
  current(): boolean;
  launch(requestId: string, objective: string | null): Promise<VoiceGoalReceipt | null>;
  read(requestId: string): Promise<VoiceGoalReceipt | null>;
  pending(): Promise<readonly string[]>;
  acknowledge(requestId: string, deliveryId: string): Promise<boolean>;
  watch(id: ThreadId, changed: () => void): () => void;
  reconnect(changed: () => void): () => void;
  close(): void;
}

export type StoreOnce = (receipt: VoiceGoalReceipt) => Promise<"stored" | "duplicate">;
export type ObserveGoal = (
  kind: "receipt" | "result-ready" | "state-changed",
  receipt: VoiceGoalReceipt,
) => void;

// Host only. A model never sees the launch, replay or acknowledgement methods.
export function createVoiceGoalDelivery(
  binding: CallOrigin,
  port: Transport,
  storeOnce: StoreOnce,
  observe?: ObserveGoal,
) {
  const origin = Object.freeze({ ...binding });
  const watches = new Map<string, () => void>();
  const tails = new Map<string, Promise<VoiceGoalReceipt | null>>();
  const states = new Map<string, VoiceGoalReceipt["state"]>();
  let closed = false;
  const live = () => !closed && port.current();

  function enqueue(
    requestId: string,
    operation: () => Promise<VoiceGoalReceipt | null>,
  ): Promise<VoiceGoalReceipt | null> {
    const previous = tails.get(requestId) ?? Promise.resolve(null);
    const task = previous
      .then(async () => {
        if (!live()) return null;
        const receipt = await operation();
        if (
          !live() ||
          !receipt ||
          receipt.requestId !== requestId ||
          !sameOrigin(origin, receipt.origin)
        )
          return null;

        const previousState = states.get(requestId);
        states.set(requestId, receipt.state);
        if (previousState === undefined) observe?.("receipt", receipt);
        else if (previousState !== receipt.state) observe?.("state-changed", receipt);
        if (!live()) return null;
        if (["complete", "failed", "cancelled"].includes(receipt.state)) {
          watches.get(requestId)?.();
          watches.delete(requestId);
          if (receipt.deliveryId) {
            const outcome = await storeOnce(receipt);
            if (!live()) return null;
            if (outcome === "stored") observe?.("result-ready", receipt);
            if (live()) await port.acknowledge(requestId, receipt.deliveryId);
          }
        } else if (receipt.runId && !watches.has(requestId)) {
          const refresh = () => void read(requestId);
          watches.set(requestId, port.watch(receipt.threadId, refresh));
          // Close the gap between the launch response and subscribing to the local shell.
          refresh();
        }
        return live() ? receipt : null;
      })
      .catch(() => null);
    tails.set(requestId, task);
    void task.then(() => {
      if (tails.get(requestId) === task) tails.delete(requestId);
    });
    return task;
  }

  function read(requestId: string) {
    return enqueue(requestId, () => port.read(requestId));
  }

  async function resume() {
    if (!live()) return;
    const ids = await port.pending().catch(() => []);
    await Promise.all(
      ids.map(async (id) => {
        const current = await read(id);
        if (current?.state === "accepted" && current.runId === null) {
          await enqueue(id, () => port.launch(id, null));
        }
      }),
    );
  }

  const detach = port.reconnect(() => void resume());
  return {
    launch: (id: string, objective: string) => enqueue(id, () => port.launch(id, objective)),
    read,
    resume,
    close() {
      if (closed) return;
      closed = true;
      detach();
      for (const unsubscribe of watches.values()) unsubscribe();
      watches.clear();
      states.clear();
      port.close();
    },
  };
}
