// Fork-only: synthetic call state for voice instruction tests and replays. No real people,
// threads or messages: the topics are invented and neutral.
import type { VoiceCallSnapshot, VoiceJobView } from "./voiceInstructionsContext";

const SYNTHETIC_NOW = "2026-12-15T21:15:00.000Z";
const SYNTHETIC_TIME_ZONE = "America/New_York";

export const SYNTHETIC_FORECAST_GOAL: VoiceJobView = {
  requestId: "req-forecast",
  label: "Fix forecast",
  sourceTitle: "Forecast",
  ownerCallId: "everything",
  state: "running",
  receipt: { kind: "goal", runId: "run-forecast", objectiveVerified: true, statusVerified: true },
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
    screen: { threadId: "catalog", title: "Library catalog" },
    subject: { kind: "job", requestId: "req-forecast" },
    recap: "Started a forecast goal. Asked about the library catalog.",
    exchanges: [
      {
        role: "user",
        text: "Start a goal thread to fix forecast.",
        at: "2026-12-15T21:13:00.000Z",
      },
      { role: "assistant", text: "Starting it now.", at: "2026-12-15T21:13:02.000Z" },
      { role: "user", text: "Did the library reply?", at: "2026-12-15T21:13:04.000Z" },
      {
        role: "assistant",
        text: "Yes, they have 18 copies.",
        at: "2026-12-15T21:13:06.000Z",
      },
    ],
    jobs: [SYNTHETIC_FORECAST_GOAL],
    events: [],
    spokenResultKeys: [],
    pendingConfirmations: [],
    otherCalls: [],
    acknowledgementPlayed: false,
    ...overrides,
  };
}

export function syntheticCatalogCallSnapshot(
  overrides: Partial<VoiceCallSnapshot> = {},
): VoiceCallSnapshot {
  return {
    ...syntheticEverythingSnapshot(),
    callId: "catalog",
    scope: {
      kind: "thread",
      threadId: "catalog",
      threadTitle: "Library catalog",
      groupId: "books",
    },
    subject: { kind: "thread", threadId: "catalog", title: "Library catalog" },
    recap: "",
    exchanges: [{ role: "user", text: "How many copies do they have?", at: SYNTHETIC_NOW }],
    otherCalls: [{ callId: "everything", label: "Everything", unreadCount: 1 }],
    ...overrides,
  };
}
