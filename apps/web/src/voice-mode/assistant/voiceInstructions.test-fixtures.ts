// Fork-only: synthetic call state for voice instruction tests and replays. No real people,
// threads or messages: the topics mirror the synthetic voice-acceptance/1 cases.
import type { VoiceCallSnapshot, VoiceJobView } from "./voiceInstructionsContext";

const SYNTHETIC_NOW = "2026-12-15T21:15:00.000Z";
const SYNTHETIC_TIME_ZONE = "America/New_York";

export const SYNTHETIC_CHECKOUT_GOAL: VoiceJobView = {
  requestId: "req-checkout",
  label: "Fix checkout",
  sourceTitle: "Checkout",
  ownerCallId: "everything",
  state: "running",
  receipt: { kind: "goal", runId: "run-checkout", objectiveVerified: true, statusVerified: true },
  updatedAt: "2026-12-15T21:14:00.000Z",
};

export function syntheticEverythingSnapshot(
  overrides: Partial<VoiceCallSnapshot> = {},
): VoiceCallSnapshot {
  return {
    sessionKind: "voice-call",
    callId: "everything",
    scope: { kind: "everything" },
    now: SYNTHETIC_NOW,
    timeZone: SYNTHETIC_TIME_ZONE,
    screen: { threadId: "quote", title: "Supplier quote" },
    subject: { kind: "job", requestId: "req-checkout" },
    recap: "Started a checkout goal. Asked about the supplier quote.",
    exchanges: [
      {
        role: "user",
        text: "Start a goal thread to fix checkout.",
        at: "2026-12-15T21:13:00.000Z",
      },
      { role: "assistant", text: "Starting it now.", at: "2026-12-15T21:13:02.000Z" },
      { role: "user", text: "Did the supplier reply?", at: "2026-12-15T21:13:04.000Z" },
      {
        role: "assistant",
        text: "Yes, they quoted 18 dollars.",
        at: "2026-12-15T21:13:06.000Z",
      },
    ],
    jobs: [SYNTHETIC_CHECKOUT_GOAL],
    events: [],
    spokenResultKeys: [],
    pendingConfirmations: [],
    otherCalls: [],
    acknowledgementPlayed: false,
    ...overrides,
  };
}

export function syntheticQuoteCallSnapshot(
  overrides: Partial<VoiceCallSnapshot> = {},
): VoiceCallSnapshot {
  return {
    ...syntheticEverythingSnapshot(),
    callId: "quote",
    scope: { kind: "thread", threadId: "quote", threadTitle: "Supplier quote", groupId: "supply" },
    subject: { kind: "thread", threadId: "quote", title: "Supplier quote" },
    recap: "",
    exchanges: [{ role: "user", text: "What price did they quote?", at: SYNTHETIC_NOW }],
    otherCalls: [{ callId: "everything", label: "Everything", unreadCount: 1 }],
    ...overrides,
  };
}
