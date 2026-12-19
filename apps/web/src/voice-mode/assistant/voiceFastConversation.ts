// Fork-only: connects the per-call conversation runtime (#43) to a real model. Each open voice
// call gets its own memory; the model answers in conversation and hands work to the thread.
import type {
  EnvironmentVoiceConverseRequest,
  EnvironmentVoiceConverseResult,
  EnvironmentVoiceConverseSessionRequest,
  OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts";

import type { VoiceCallContextLine, VoiceCallHandoffContext } from "../voiceMessageFormat";
import type { VoiceFastUsage } from "../voiceModeStore";
import type { CallOrigin, VoiceActionReceipt } from "./actionContract";
import {
  createCallHelper,
  type CallHelper,
  type CallHelperActions,
  type CallHelperWorkAction,
  type ThreadSettled,
} from "./callHelper/callHelper";
import { callHelperInstructions } from "./callHelper/callHelperInstructions";
import type { HelperTag } from "./callHelper/callHelperTags";
import type { VoiceCallMemorySnapshot, VoiceExchange } from "./voiceCallMemory";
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
- [handoff] for anything the thread should know or act on, however it is phrased: work, decisions, corrections, plans, preferences, ideas (even unsure or half-finished ones), and any feedback, complaint, observation or puzzled remark about the work, a product or this app. Also any request to stop, cancel or change work (always, even when the call state shows no job), to send something or the conversation to the thread, and anything that needs facts you do not have. The user never has to say "tell the thread". Write nothing after it: the thread's own agent takes over and gets this call's recent lines.
- [status] only when the user asks how this thread's work is going; you will hear the answer. You may add one short line to say while you check.
- [hold] when the user asked you to wait quietly. Write nothing after it.
- [silent] when nothing should be said, for example "stop talking" or a bare "stop".
Answer without a tag only for small talk, greetings and thanks, "say that again", and questions the call state above already answers. On this call a note, a wish or feedback is passed on with [handoff]; the thread keeps it. When unsure, use [handoff]: an extra message costs little, a lost one costs a lot.

What the app does before you hear the words
- Opens a thread on screen: "take me to", "open", "show me" a thread. It matches names that sound close and asks when two fit.
- Moves this call: "move this call to" a thread, "back to Everything".
If such a request still reaches you, use [handoff], so the thread can find it. Never say you cannot do something; use [handoff] instead.`;

/** Said by the helper at every hand-off, so passing words on is never silent. */
export const HANDOFF_LINE = "I'll pass that on.";
/** Past this, a helper reply counts as failed and the words go to the thread at once. */
export const HELPER_REPLY_LIMIT_MS = 8_000;
/** The call helper reads the whole board and may start work, so it gets longer to answer. */
export const CALL_HELPER_REPLY_LIMIT_MS = 12_000;
/** A helper that starts listening this long after the call began missed the call's first lines. */
const HELPER_LATE_MS = 10_000;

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
      role: role === "user" ? ("user" as const) : ("assistant" as const),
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
  /** Wall-clock time the call began. */
  readonly joinedAt?: number;
  /** This call runs the call helper, which starts and steers threads. */
  readonly helper?: boolean;
}

/** The host's thread actions for one call; `settled` hears when a thread it used finishes. */
export type CallHelperHost = (
  call: Pick<FastConversationCall, "callId" | "environmentId" | "threadId" | "title">,
  settled: (threadId: string, outcome: ThreadSettled) => void,
) => CallHelperActions & { readonly close: () => void };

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
  /** Present when this window can run the call helper. */
  readonly callHelper?: CallHelperHost;
  /** The "Second look" setting, read at each helper turn. */
  readonly secondLook?: () => boolean;
  /** Called with the tags and resolved start/send actions Call Helper actually ran in a turn. */
  readonly onHelperActions?: (
    callId: string,
    tags: ReadonlyArray<HelperTag>,
    work: ReadonlyArray<CallHelperWorkAction>,
  ) => void;
}

/** "handoff" and "failed" both send the words to the thread as today. */
export type FastConversationOutcome = "answered" | "handoff" | "failed";

interface OpenCall extends FastConversationCall {
  /** Follows a rename in place, so a turn in flight still finds its own call. */
  title: string;
  /** This call's own model session on the server: never shared, not even with a reopened call. */
  readonly sessionId: string;
  /** Fixed when the call opens: a renamed thread would otherwise cost a cold session start. */
  readonly instructions: string;
  usage: VoiceFastUsage | null;
  outcome: FastConversationOutcome | null;
  /** Wall-clock time this memory began. */
  readonly openedAt: number;
  /** Transcript positions of requests already sent to the thread. */
  readonly sent: Set<number>;
  /** Set when the call helper runs this call. */
  running: { readonly core: CallHelper; readonly close: () => void } | null;
}

const callsWithHelper = new Map<string, CallHelper>();
/** The call's own thread is working for the call helper: its replies come back through it. */
export const helperSpeaksForCall = (callId: string, threadId: string) =>
  callsWithHelper.get(callId)?.owns(threadId) ?? false;
/** The call helper runs this call, so it tells helper news itself. */
export const helperOnCall = (callId: string) => callsWithHelper.has(callId);

/** A whole line and how much of it played, so the note can say what the user heard and missed. */
const heardLine = (entry: VoiceExchange): VoiceCallContextLine => {
  if (entry.role === "user") return { speaker: "user", text: entry.text };
  const speaker = entry.role === "thread" ? ("thread" as const) : ("helper" as const);
  const titleField =
    speaker === "thread" && entry.threadTitle ? { threadTitle: entry.threadTitle } : {};
  if (entry.spokenChars === undefined) return { speaker, text: entry.text, ...titleField };
  return {
    speaker,
    text: entry.text,
    ...titleField,
    heardChars: entry.spokenChars,
    ...(entry.partialUncertain ? { partialUncertain: true } : {}),
    ...(entry.interruptionId === undefined ? {} : { interrupted: true }),
  };
};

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

  const endSession = (call: OpenCall) => {
    if (call.running) {
      call.running.core.close();
      call.running.close();
      if (callsWithHelper.get(call.callId) === call.running.core)
        callsWithHelper.delete(call.callId);
    }
    void deps
      .setSession(call.environmentId, { sessionId: call.sessionId, instructions: null })
      .catch(() => {});
  };

  /** The call helper for a call that opens with it on. */
  const openHelper = (call: OpenCall, host: CallHelperHost) => {
    const current = () => {
      const open = calls.get(call.callId);
      return open?.running?.core === core ? open : null;
    };
    const actions = host(call, (threadId, outcome) =>
      current()?.running?.core.threadSettled(threadId, outcome),
    );
    const core: CallHelper = createCallHelper({
      callThread: { threadId: call.threadId, title: call.title },
      converse: async ({ context, utterance }, signal) => {
        const reply = await askInTime(
          call,
          {
            sessionId: call.sessionId,
            instructions: call.instructions,
            context,
            utterance,
            helper: "call",
          },
          signal,
          CALL_HELPER_REPLY_LIMIT_MS,
        );
        const open = current();
        if (reply.usage && open) {
          open.usage = addUsage(open.usage, reply.usage, reply.warm);
          deps.onUsage?.(call.callId, open.usage);
        }
        // An older server answers without the reply's own text: today's path takes the words.
        if (reply.text === undefined) throw new Error("This server has no call helper.");
        return reply.text;
      },
      actions,
      announce: (text) => runtime.announce(call.callId, text),
      busy: () => runtime.busy(call.callId),
      talk: () =>
        (runtime.memory(call.callId)?.recent ?? []).map((entry) => ({
          who:
            entry.role === "user"
              ? ("user" as const)
              : entry.role === "thread"
                ? ("thread" as const)
                : ("helper" as const),
          text: entry.text,
          atMs: wallClock() - now() + entry.atMs,
          key: entry.atMs,
          ...(entry.role === "thread" && entry.threadTitle
            ? { threadTitle: entry.threadTitle }
            : {}),
          ...(entry.spokenChars === undefined ? {} : { heardChars: entry.spokenChars }),
          ...(entry.partialUncertain ? { partialUncertain: true } : {}),
          ...(entry.interruptionId === undefined || entry.role === "user"
            ? {}
            : { interrupted: true }),
        })),
      now: wallClock,
      clock: (atMs) =>
        new Date(atMs).toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          timeZone,
        }),
      onError: (message) => deps.onError?.(call.callId, message),
      secondLook: () => deps.secondLook?.() === true,
      ...(deps.onHelperActions
        ? { onActions: (tags, work) => deps.onHelperActions?.(call.callId, tags, work) }
        : {}),
    });
    call.running = { core, close: actions.close };
    callsWithHelper.set(call.callId, core);
  };

  /** The model's reply, or a failure once `HELPER_REPLY_LIMIT_MS` passes. */
  const askInTime = (
    call: OpenCall,
    payload: EnvironmentVoiceConverseRequest,
    signal: AbortSignal,
    limitMs = HELPER_REPLY_LIMIT_MS,
  ) => {
    const limit = new AbortController();
    const stop = () => limit.abort();
    signal.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        limit.abort();
        reject(new Error("The fast helper took too long."));
      }, limitMs);
    });
    return Promise.race([deps.converse(call.environmentId, payload, limit.signal), late]).finally(
      () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      },
    );
  };

  const model: VoiceConversationModel = {
    respond: async ({ callId, utterance, memory, signal }) => {
      const call = calls.get(callId);
      if (!call) throw new Error("The call has ended.");
      if (call.running) {
        const { core } = call.running;
        const answer = await core.respond(utterance, signal);
        const open = calls.get(callId);
        if (signal.aborted || open?.running?.core !== core) return { speech: "", intent: null };
        open.outcome = answer.handoff ? "handoff" : "answered";
        if (answer.handoff) return { speech: HANDOFF_LINE, intent: null };
        return { speech: answer.speech, intent: null, hold: answer.hold };
      }
      const scope = scopeOf(call);
      const { context } = composeVoiceTurnContext(
        toVoiceCallSnapshot({ callId, scope, memory, nowMs: now(), toIso, timeZone }),
      );
      let reply: EnvironmentVoiceConverseResult;
      try {
        reply = await askInTime(
          call,
          { sessionId: call.sessionId, instructions: call.instructions, context, utterance },
          signal,
        );
      } catch (error) {
        // A merged utterance or a closed call says nothing; anything else is passed on aloud.
        if (signal.aborted || calls.get(callId) !== call) throw error;
        call.outcome = "failed";
        deps.onError?.(callId, error instanceof Error ? error.message : String(error));
        return { speech: HANDOFF_LINE, intent: null };
      }
      if (reply.usage && calls.get(callId) === call) {
        call.usage = addUsage(call.usage, reply.usage, reply.warm);
        deps.onUsage?.(callId, call.usage);
      }
      if (reply.action === "handoff") {
        call.outcome = "handoff";
        // The server drops any words after [handoff]; the user still hears that it went on.
        return { speech: HANDOFF_LINE, intent: null };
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
        const helperChanged =
          (next?.helper === true && deps.callHelper !== undefined) !== (open.running !== null);
        if (
          !next ||
          next.environmentId !== open.environmentId ||
          next.threadId !== open.threadId ||
          helperChanged
        ) {
          calls.delete(callId);
          runtime.closeCall(callId);
          endSession(open);
        }
      }
      for (const call of input.calls) {
        const open = calls.get(call.callId);
        if (open) {
          open.title = call.title;
        } else {
          const helper = call.helper === true && deps.callHelper !== undefined;
          const opened: OpenCall = {
            callId: call.callId,
            sessionId: deps.newId(),
            instructions: helper
              ? callHelperInstructions(call.title)
              : fastConversationInstructions(
                  scopeOf({ threadId: call.threadId, title: call.title }),
                ),
            environmentId: call.environmentId,
            threadId: call.threadId,
            title: call.title,
            ...(call.joinedAt === undefined ? {} : { joinedAt: call.joinedAt }),
            usage: null,
            outcome: null,
            openedAt: wallClock(),
            sent: new Set(),
            running: null,
          };
          calls.set(call.callId, opened);
          void deps
            .setSession(opened.environmentId, {
              sessionId: opened.sessionId,
              instructions: opened.instructions,
              ...(helper ? { helper: "call" as const } : {}),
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
          if (helper && deps.callHelper) openHelper(opened, deps.callHelper);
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

    recordThreadSpeech(
      callId: string,
      input: {
        readonly text: string;
        readonly interrupted: boolean;
        readonly threadTitle?: string | undefined;
        readonly playedChars?: number | undefined;
      },
    ): void {
      runtime.recordThreadSpeech(callId, input);
    },

    /**
     * Everything the user heard on the call before `request`, both sides, oldest first. Requests
     * an earlier hand-off sent are kept and marked, so the thread sees the whole recent talk.
     */
    takeHandoffContext(callId: string, request: string): VoiceCallHandoffContext {
      const call = calls.get(callId);
      const transcript = runtime.memory(callId)?.transcript;
      if (!call || !transcript) return { lines: [], helperSince: null };
      const words = request.trim();
      const at = transcript.findLastIndex((entry) => entry.role === "user");
      const isRequest = at >= 0 && words !== "" && transcript[at]!.text.trim().endsWith(words);
      const lines = (isRequest ? transcript.slice(0, at) : transcript).flatMap(
        (entry, index): VoiceCallContextLine[] => {
          const line = heardLine(entry);
          return [call.sent.has(index) ? { ...line, sent: true } : line];
        },
      );
      if (isRequest) call.sent.add(at);
      const late = call.joinedAt !== undefined && call.openedAt - call.joinedAt > HELPER_LATE_MS;
      return late ? { lines, helperSince: call.openedAt } : { lines };
    },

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
