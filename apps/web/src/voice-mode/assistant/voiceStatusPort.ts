import type { OrchestrationV2ShellThreadStatus } from "@t3tools/contracts";

import type {
  CallOrigin,
  VoiceActionPort,
  VoiceActionReceipt,
  VoiceActionRequest,
} from "./actionContract";

interface StatusResult {
  readonly requestId: string;
  readonly origin: CallOrigin;
  readonly threadId: string;
  readonly status: OrchestrationV2ShellThreadStatus;
}

type Lookup = (request: VoiceActionRequest, signal: AbortSignal) => Promise<StatusResult | null>;

export function sameOrigin(a: CallOrigin, b: CallOrigin) {
  return (
    a.callId === b.callId &&
    a.environmentId === b.environmentId &&
    a.anchorThreadId === b.anchorThreadId &&
    a.groupId === b.groupId &&
    a.scope === b.scope
  );
}

/**
 * The server answers only when the request names the thread's own group. A thread can change group
 * during a call, so the group is read for each lookup; the answer comes back under the call's origin.
 */
export function withCurrentGroup(
  lookup: Lookup,
  groupOf: (threadId: string) => string | null,
): Lookup {
  return async (request, signal) => {
    const origin = { ...request.origin, groupId: groupOf(request.origin.anchorThreadId) };
    const result = await lookup({ ...request, origin }, signal);
    return result !== null && sameOrigin(origin, result.origin)
      ? { ...result, origin: request.origin }
      : null;
  };
}

/** One port per open call. Close on transfer, never on a change of mic owner. */
export function createVoiceStatusPort(
  binding: CallOrigin,
  lookup: Lookup,
  observe?: (
    kind: "receipt" | "result-ready" | "state-changed",
    receipt: VoiceActionReceipt,
  ) => void,
): VoiceActionPort & { close(): void } {
  const origin = Object.freeze({ ...binding });
  const listeners = new Set<(receipt: VoiceActionReceipt) => void>();
  const receipts = new Map<string, VoiceActionReceipt>();
  const lifetime = new AbortController();

  return {
    subscribe(listener) {
      if (!lifetime.signal.aborted) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      listeners.clear();
      lifetime.abort();
      receipts.clear();
    },
    async submit({ requestId, origin: supplied, action }, signal) {
      const id = { requestId, callId: origin.callId };
      if (!sameOrigin(origin, supplied) || action.kind !== "status" || !requestId.trim()) {
        return { ...id, state: "failed" };
      }
      const threadId = action.threadId;
      if (lifetime.signal.aborted || signal.aborted) return { ...id, state: "cancelled" };
      const previous = receipts.get(requestId);
      if (previous) {
        return previous.threadId === threadId ? previous : { ...id, state: "failed" };
      }

      const accepted = Object.freeze({ ...id, threadId, state: "accepted" } as const);
      receipts.set(requestId, accepted);
      const pending = AbortSignal.any([signal, lifetime.signal]);
      const cancel = () => finish("cancelled");
      function finish(state: "cancelled" | "failed" | "complete", summary?: string) {
        pending.removeEventListener("abort", cancel);
        if (lifetime.signal.aborted || receipts.get(requestId) !== accepted) return;
        // A duplicate may learn that the read ended, never replay private content.
        const terminal = Object.freeze({ ...id, threadId, state });
        receipts.set(requestId, terminal);
        if (state === "complete") observe?.("result-ready", terminal);
        observe?.("state-changed", terminal);
        const receipt = summary === undefined ? terminal : Object.freeze({ ...terminal, summary });
        for (const listener of listeners) listener(receipt);
      }
      pending.addEventListener("abort", cancel, { once: true });
      observe?.("receipt", accepted);
      const read = async () => {
        if (pending.aborted) return;
        const result = await lookup(
          { requestId, origin, action: { kind: "status", threadId } },
          pending,
        );
        if (
          result === null ||
          result.requestId !== requestId ||
          result.threadId !== threadId ||
          !sameOrigin(origin, result.origin)
        ) {
          finish("failed");
          return;
        }
        finish("complete", result.status);
      };
      void Promise.resolve()
        .then(read)
        .catch(() => finish("failed"));
      return accepted;
    },
  };
}
