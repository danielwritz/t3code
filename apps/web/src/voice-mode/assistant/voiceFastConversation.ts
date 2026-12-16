// Fork-only: connects the per-call conversation runtime (#43) to a real model. Each open voice
// call gets its own memory; the model answers in conversation and hands work to the thread.
import type {
  EnvironmentVoiceConverseRequest,
  EnvironmentVoiceConverseResult,
  EnvironmentVoiceConverseSessionRequest,
  OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts";

import type { VoiceFastUsage } from "../voiceModeStore";
import type { CallOrigin, VoiceActionReceipt } from "./actionContract";
import type { VoiceCallMemorySnapshot } from "./voiceCallMemory";
import {
  createVoiceCallRuntime,
  type VoiceConversationModel,
  type VoiceSpeakerPort,
  type VoiceTimingEvent,
} from "./voiceCallRuntime";
import { voiceInstructionText, type VoiceCallScope } from "./voiceInstructions";
import {
  composeVoiceTurnContext,
  resultDeliveryKey,
  type VoiceCallSnapshot,
} from "./voiceInstructionsContext";
import { isSilentReply } from "./voiceInstructionsPolicy";
import { createVoiceStatusPort } from "./voiceStatusPort";

/** Model-facing, so plain and short. The server reads the tags; they are never spoken. */
const REPLY_FORMAT = `Reply format
Reply with the words to say aloud, as plain sentences. Start with one tag only when it applies:
- [handoff] when the request needs real work: reading or changing files, running anything, sending messages, starting tasks or goals, stopping, cancelling or changing work, or facts you do not have. A request to stop or cancel work always gets [handoff], even when the call state shows no job: the thread's own agent knows what is running. Write nothing after it; the thread's own agent takes over.
- [status] only when the user asks how this thread's work is going; you will hear the answer. You may add one short line to say while you check.
- [hold] when the user asked you to wait quietly. Write nothing after it.
- [silent] when nothing should be said, for example "stop talking" or a bare "stop".`;

export function fastConversationInstructions(scope: VoiceCallScope): string {
  return `${voiceInstructionText(scope)}\n\n${REPLY_FORMAT}`;
}

const STATUS_LINES: Readonly<Record<OrchestrationV2ShellThreadStatus, string>> = {
  idle: "is not working on anything right now",
  preparing: "is about to start",
  queued: "is about to start",
  starting: "is about to start",
  running: "is working right now",
  waiting: "is waiting before it can go on",
  completed: "has finished its last work",
  interrupted: "was stopped",
  cancelled: "was stopped",
  rolled_back: "was stopped",
  failed: "stopped because of an error",
};

/** What the call says after a status check. */
function statusLine(receipt: VoiceActionReceipt, title: string): string {
  const line = STATUS_LINES[receipt.summary as OrchestrationV2ShellThreadStatus];
  if (receipt.state === "complete" && line) return `${title} ${line}.`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- spoken in English, like the call runtime's other lines
  return `I could not check on ${title} just now. Ask me again, or open the thread to see it.`;
}

/** The #43 → #44 mapping: one call's memory as the context composer's snapshot. */
export function toVoiceCallSnapshot(input: {
  readonly callId: string;
  readonly scope: VoiceCallScope;
  readonly memory: VoiceCallMemorySnapshot;
  readonly nowMs: number;
  readonly toIso: (atMs: number) => string;
  readonly timeZone: string;
  readonly screen?: VoiceCallSnapshot["screen"];
}): VoiceCallSnapshot {
  const { callId, memory, toIso } = input;
  return {
    sessionKind: "voice-call",
    callId,
    scope: input.scope,
    now: toIso(input.nowMs),
    timeZone: input.timeZone,
    screen: input.screen ?? { threadId: null, title: null },
    subject: memory.subject,
    recap: memory.recap,
    exchanges: memory.recent.map(({ role, text, atMs, spokenChars }) => ({
      role,
      text,
      at: toIso(atMs),
      ...(spokenChars === undefined ? {} : { spokenChars }),
    })),
    unresolvedReferences: memory.unresolvedReferences,
    jobs: memory.jobs.map((job) => ({
      requestId: job.requestId,
      label: job.label,
      sourceTitle:
        input.scope.kind === "thread" && job.threadId === input.scope.threadId
          ? input.scope.threadTitle
          : job.threadId,
      ownerCallId: callId,
      state: job.state,
      receipt: null,
      updatedAt: toIso(job.updatedAtMs),
      ...(job.summary === undefined ? {} : { resultText: job.summary }),
    })),
    events: [],
    // The runtime itself announces results; played ones must never be announced again.
    spokenResultKeys: memory.jobs
      .filter((job) => job.delivery === "played")
      .map((job) => resultDeliveryKey(job)),
    pendingConfirmations: [],
    otherCalls: [],
    acknowledgementPlayed: false,
  };
}

export interface FastConversationCall {
  readonly callId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

type StatusLookup = Parameters<typeof createVoiceStatusPort>[1];

export interface FastConversationDeps {
  readonly converse: (
    environmentId: string,
    payload: EnvironmentVoiceConverseRequest,
    signal: AbortSignal,
  ) => Promise<EnvironmentVoiceConverseResult>;
  /** Starts a call's model early and ends it with the call; failures only cost speed. */
  readonly setSession: (
    environmentId: string,
    payload: EnvironmentVoiceConverseSessionRequest,
  ) => Promise<void>;
  /** Bound once per call, when it opens. */
  readonly bindStatus: (environmentId: string) => StatusLookup;
  readonly speaker: VoiceSpeakerPort;
  readonly newId: () => string;
  readonly now?: () => number;
  readonly wallClock?: () => number;
  readonly timeZone?: string;
  readonly onUsage?: (callId: string, usage: VoiceFastUsage) => void;
  readonly onFirstPhrase?: (callId: string) => void;
  readonly onError?: (callId: string, message: string) => void;
  readonly onTiming?: (event: VoiceTimingEvent) => void;
}

/** "handoff" and "failed" both send the words to the thread as today. */
export type FastConversationOutcome = "answered" | "handoff" | "failed";

interface OpenCall extends FastConversationCall {
  /** This call's own model session on the server: never shared, not even with a reopened call. */
  readonly sessionId: string;
  /** Fixed when the call opens: a renamed thread would otherwise cost a cold session start. */
  readonly instructions: string;
  usage: VoiceFastUsage | null;
  outcome: FastConversationOutcome | null;
}

const addUsage = (
  previous: VoiceFastUsage | null,
  usage: NonNullable<EnvironmentVoiceConverseResult["usage"]>,
  warm: boolean,
): VoiceFastUsage => ({
  model: usage.model,
  turns: (previous?.turns ?? 0) + 1,
  coldTurns: (previous?.coldTurns ?? 0) + (warm ? 0 : 1),
  inputTokens:
    (previous?.inputTokens ?? 0) +
    usage.inputTokens +
    usage.cacheReadTokens +
    usage.cacheCreationTokens,
  outputTokens: (previous?.outputTokens ?? 0) + usage.outputTokens,
  costUsd:
    usage.costUsd === null || (previous !== null && previous.costUsd === null)
      ? null
      : (previous?.costUsd ?? 0) + usage.costUsd,
});

/**
 * One per window, because there is one mic. A call opens with its voice session and closes with
 * it; nothing is shared or cloned between calls.
 */
export function createFastConversation(deps: FastConversationDeps) {
  const calls = new Map<string, OpenCall>();
  let micCallId: string | null = null;
  const wallClock = deps.wallClock ?? Date.now;
  const now = deps.now ?? (() => performance.now());
  const toIso = (atMs: number) => new Date(wallClock() - now() + atMs).toISOString();
  const timeZone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scopeOf = (call: Pick<OpenCall, "threadId" | "title">): VoiceCallScope => ({
    kind: "thread",
    threadId: call.threadId,
    threadTitle: call.title,
    groupId: null,
  });

  const endSession = (call: OpenCall) =>
    void deps
      .setSession(call.environmentId, { sessionId: call.sessionId, instructions: null })
      .catch(() => {});

  const model: VoiceConversationModel = {
    respond: async ({ callId, utterance, memory, signal }) => {
      const call = calls.get(callId);
      if (!call) throw new Error("The call has ended.");
      const scope = scopeOf(call);
      const { context } = composeVoiceTurnContext(
        toVoiceCallSnapshot({ callId, scope, memory, nowMs: now(), toIso, timeZone }),
      );
      const reply = await deps.converse(
        call.environmentId,
        {
          sessionId: call.sessionId,
          instructions: call.instructions,
          context,
          utterance,
        },
        signal,
      );
      if (reply.usage && calls.get(callId) === call) {
        call.usage = addUsage(call.usage, reply.usage, reply.warm);
        deps.onUsage?.(callId, call.usage);
      }
      if (reply.action === "handoff") {
        call.outcome = "handoff";
        return { speech: "", intent: null };
      }
      call.outcome = "answered";
      return {
        speech: isSilentReply(reply.speech) ? "" : reply.speech,
        // Only this call's own thread: the model never names a target.
        intent:
          reply.action === "status"
            ? { action: { kind: "status", threadId: call.threadId }, reference: "named" }
            : null,
        hold: reply.hold,
      };
    },
  };

  const runtime = createVoiceCallRuntime({
    createPort: (origin: CallOrigin) =>
      createVoiceStatusPort(origin, deps.bindStatus(origin.environmentId)),
    model,
    speaker: deps.speaker,
    newId: deps.newId,
    nameThread: (callId, threadId) => {
      const call = calls.get(callId);
      return call?.threadId === threadId ? call.title : "that thread";
    },
    describeReceipt: (receipt) =>
      statusLine(receipt, calls.get(receipt.callId)?.title ?? "that thread"),
    now,
    hooks: {
      onFirstPhrase: (callId) => deps.onFirstPhrase?.(callId),
      onError: (callId, message) => {
        const call = calls.get(callId);
        if (call && call.outcome === null) call.outcome = "failed";
        deps.onError?.(callId, message);
      },
      ...(deps.onTiming ? { onTiming: deps.onTiming } : {}),
    },
  });

  return {
    /** Opens and closes calls to match the voice sessions, and follows the mic and mutes. */
    sync(input: {
      readonly calls: ReadonlyArray<FastConversationCall & { readonly muted: boolean }>;
      readonly micCallId: string | null;
    }): void {
      const wanted = new Map(input.calls.map((call) => [call.callId, call]));
      for (const [callId, open] of calls) {
        const next = wanted.get(callId);
        if (!next || next.environmentId !== open.environmentId || next.threadId !== open.threadId) {
          calls.delete(callId);
          runtime.closeCall(callId);
          endSession(open);
        }
      }
      for (const call of input.calls) {
        const open = calls.get(call.callId);
        if (open) {
          if (open.title !== call.title) calls.set(call.callId, { ...open, title: call.title });
        } else {
          const opened: OpenCall = {
            callId: call.callId,
            sessionId: deps.newId(),
            instructions: fastConversationInstructions(
              scopeOf({ threadId: call.threadId, title: call.title }),
            ),
            environmentId: call.environmentId,
            threadId: call.threadId,
            title: call.title,
            usage: null,
            outcome: null,
          };
          calls.set(call.callId, opened);
          void deps
            .setSession(opened.environmentId, {
              sessionId: opened.sessionId,
              instructions: opened.instructions,
            })
            .catch(() => {});
          const origin: CallOrigin = {
            callId: call.callId,
            environmentId: call.environmentId,
            anchorThreadId: call.threadId,
            groupId: null,
            scope: "local",
          };
          runtime.openCall(origin);
        }
        runtime.setCallMuted(call.callId, call.muted);
      }
      micCallId = input.micCallId;
      runtime.rebindMic(micCallId);
      runtime.setFocusedCall(micCallId);
    },

    /**
     * One finished utterance for `callId`. Settles once the reply is handed to the speaker.
     * "handoff" means the thread gets the words as today: work, a failure or no such call.
     */
    async converse(callId: string, transcript: string): Promise<FastConversationOutcome> {
      const call = calls.get(callId);
      if (!call || !transcript.trim()) return "handoff";
      call.outcome = null;
      // The words were spoken to this call, even if the mic has moved on since.
      runtime.rebindMic(callId);
      const token = runtime.beginCapture();
      runtime.rebindMic(micCallId);
      if (!token) return "handoff";
      await runtime.finalizeCapture(token, transcript);
      return calls.get(callId) === call ? (call.outcome ?? "failed") : "handoff";
    },

    memory: (callId: string) => runtime.memory(callId),

    /** Whether `callId` is answered here; other calls take today's path untouched. */
    has: (callId: string) => calls.has(callId),

    dispose(): void {
      for (const call of calls.values()) endSession(call);
      calls.clear();
      runtime.dispose();
    },
  };
}

export type FastConversation = ReturnType<typeof createFastConversation>;
