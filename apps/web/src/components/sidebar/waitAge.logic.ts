// Fork-only: how long an Active or Pinned thread has waited on the user, from timestamps the
// thread shell already carries. No new server data and nothing estimated: a phase whose start
// is unknown shows no age. The row and hover card show it through SidebarWaitAge.tsx.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import * as DateTime from "effect/DateTime";
import { mSource as fallbackMessages, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** What the thread waits in. "idle" is a read thread whose last run has ended. */
export type WaitPhase =
  | "approval"
  | "input"
  | "request"
  | "limited"
  | "failed"
  | "woke"
  | "done"
  | "idle";

export type WaitAgeThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "latestRun" | "runtime" | "updatedAt" | "pendingUserInputAt"
> & {
  readonly source?:
    | {
        readonly pendingRuntimeRequest?: {
          readonly kind: string;
          readonly createdAt: DateTime.Utc;
        } | null;
      }
    | undefined;
};

/** What a sidebar row already knows about its thread; built once per row render. */
export interface WaitAgeInput {
  readonly thread: WaitAgeThread;
  readonly status: ThreadListStatus;
  readonly isUnread: boolean;
  /** Set only while the row shows Woke. */
  readonly wokeAt: string | null;
  /** "settle" on Active and Pinned rows, "unsnooze" on Snoozed, "unsettle" on Settled. */
  readonly variantAction: "settle" | "unsettle" | "unsnooze";
  readonly pendingSync: boolean;
}

/** Gathers the row's own values, so the row's hook point stays one line. */
export function waitAgeOf(row: {
  readonly thread: WaitAgeThread;
  readonly status: ThreadListStatus;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
  readonly pendingSync: boolean;
  readonly props: Pick<WaitAgeInput, "wokeAt" | "variantAction">;
}): WaitAgeInput {
  return {
    thread: row.thread,
    status: row.status,
    isUnread: row.isUnread,
    wokeAt: row.isWoke ? row.props.wokeAt : null,
    variantAction: row.props.variantAction,
    pendingSync: row.pendingSync,
  };
}

export interface WaitFacts {
  readonly phase: WaitPhase;
  readonly sinceMs: number;
  /** Last finished run, start to end. Null when the run is open or a timestamp is missing. */
  readonly lastRunMs: number | null;
}

/** States where the agent, the connection or a timer has the turn, not the user. */
const NOT_WAITING_ON_USER: ReadonlySet<ThreadListStatus> = new Set([
  "connecting",
  "reconnecting",
  "offline",
  "preparing",
  "working",
  "waiting",
]);

function parseMs(value: string | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function approvalRequestedMs(thread: WaitAgeThread): number | null {
  const request = thread.source?.pendingRuntimeRequest;
  if (request == null || request.kind === "user_input" || request.kind === "auth_refresh") {
    return null;
  }
  return DateTime.toEpochMillis(request.createdAt);
}

/** The phase a row waits in, mirroring the order of the row's own status label. */
export function resolveWaitPhase(input: WaitAgeInput): WaitPhase | null {
  if (input.pendingSync || input.variantAction !== "settle") return null;
  if (NOT_WAITING_ON_USER.has(input.status)) return null;
  switch (input.status) {
    case "approval":
    case "input":
    case "request":
    case "limited":
    case "failed":
      return input.status;
  }
  if (input.wokeAt !== null) return "woke";
  return input.isUnread ? "done" : "idle";
}

/** The duration of the last finished run, or null when it cannot be told truthfully. */
export function lastRunDurationMs(latestRun: WaitAgeThread["latestRun"]): number | null {
  if (latestRun === null) return null;
  const endedMs = parseMs(latestRun.completedAt);
  const startedMs = parseMs(latestRun.startedAt ?? latestRun.requestedAt);
  if (endedMs === null || startedMs === null) return null;
  const durationMs = endedMs - startedMs;
  return durationMs >= 0 ? durationMs : null;
}

/** When the current wait began, from the thread's own timestamps. Null when it is not known. */
export function resolveWaitFacts(input: WaitAgeInput): WaitFacts | null {
  const phase = resolveWaitPhase(input);
  if (phase === null) return null;
  const { thread } = input;
  const completedMs = parseMs(thread.latestRun?.completedAt);
  const sinceMs =
    phase === "approval"
      ? (approvalRequestedMs(thread) ?? parseMs(thread.updatedAt))
      : phase === "input"
        ? (parseMs(thread.pendingUserInputAt) ?? parseMs(thread.updatedAt))
        : phase === "request"
          ? parseMs(thread.updatedAt)
          : phase === "limited" || phase === "failed"
            ? (completedMs ?? parseMs(thread.runtime?.updatedAt))
            : phase === "woke"
              ? (parseMs(input.wokeAt) ?? completedMs ?? parseMs(thread.updatedAt))
              : // Done and idle date from the run that ended. A thread without one shows nothing.
                completedMs;
  if (sinceMs === null) return null;
  return { phase, sinceMs, lastRunMs: lastRunDurationMs(thread.latestRun) };
}

// The minute clock floors to the minute, so a wait that began this minute can read a little
// below zero. A start further ahead than that is a bad timestamp: show nothing.
const CLOCK_FLOOR_SLACK_MS = 60_000;

/** Milliseconds waited at `nowMs`, or null when the start lies in the future. */
export function waitMsAt(sinceMs: number, nowMs: number): number | null {
  const waitMs = nowMs - sinceMs;
  if (!Number.isFinite(waitMs) || waitMs < -CLOCK_FLOOR_SLACK_MS) return null;
  return Math.max(0, waitMs);
}

const MINUTE_MS = 60_000;

/** `<1m`, `2m`, `14m`, `1h`, `1h 25m`, `2d`. Empty for a negative or unknown duration. */
export function formatWaitAge(waitMs: number, resolve: MessageResolver = fallbackMessages): string {
  if (!Number.isFinite(waitMs) || waitMs < 0) return "";
  const minutes = Math.floor(waitMs / MINUTE_MS);
  if (minutes < 1) return resolve(msg({ context: "wait age: under a minute" })`<1m`);
  if (minutes < 60) return resolve(msg`${{ count: minutes }}m`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0
      ? resolve(msg`${{ hours }}h`)
      : resolve(msg`${{ hours }}h ${{ minutes: rest }}m`);
  }
  return resolve(msg`${{ days: Math.floor(hours / 24) }}d`);
}

export type WaitTone = "quiet" | "warm" | "hot";

/** Under 15 minutes quiet, under an hour warm, an hour or more hot. */
export function waitTone(waitMs: number): WaitTone {
  if (waitMs >= 60 * MINUTE_MS) return "hot";
  if (waitMs >= 15 * MINUTE_MS) return "warm";
  return "quiet";
}

/** T3's own text tokens; no colours of our own. */
export const WAIT_TONE_TEXT_CLASS_NAME: Record<WaitTone, string> = {
  quiet: "text-secondary-label",
  warm: "text-warning-foreground/85",
  hot: "text-error-foreground/85",
};

/** T3's own fill tokens for the current wait's share of the hover bar. */
export const WAIT_TONE_FILL_CLASS_NAME: Record<WaitTone, string> = {
  quiet: "bg-warning",
  warm: "bg-warning",
  hot: "bg-error",
};
