// Fork-only: the quiet wait age on Active and Pinned rows, and "Time in phase" in the row's hover
// card (Settings > General > "Wait age on waiting threads"). SidebarThreadRow.tsx only holds
// one-line hook points into this file. Off, both render T3's own content and subscribe to no clock.
import { toServerClock } from "@t3tools/client-runtime/clock";
import { msg, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "~/lib/utils";
import {
  formatWaitAge,
  resolveWaitFacts,
  waitMsAt,
  waitTone,
  WAIT_TONE_FILL_CLASS_NAME,
  WAIT_TONE_TEXT_CLASS_NAME,
  type WaitAgeInput,
  type WaitPhase,
} from "./waitAge.logic";

const selectWaitAgeEnabled = (settings: { sidebarActiveWaitAge: boolean }) =>
  settings.sidebarActiveWaitAge;

function useWaitMs(input: WaitAgeInput, sinceMs: number): number | null {
  const nowMinute = useNowMinute();
  return waitMsAt(
    sinceMs,
    toServerClock(input.thread.environmentId, Date.parse(`${nowMinute}:00.000Z`)),
  );
}

/** The age itself: compact, tabular, coloured by T3's own tokens as it grows. */
export function WaitAgeLabel(props: { waitMs: number; resolve: MessageResolver }) {
  const tone = waitTone(props.waitMs);
  return (
    <span
      data-wait-age={tone}
      className={cn("text-xs font-normal tabular-nums", WAIT_TONE_TEXT_CLASS_NAME[tone])}
    >
      {formatWaitAge(props.waitMs, props.resolve)}
    </span>
  );
}

function TickingWaitAge(props: { input: WaitAgeInput; sinceMs: number }) {
  const waitMs = useWaitMs(props.input, props.sinceMs);
  const messages = useMessages();
  return waitMs === null ? null : <WaitAgeLabel waitMs={waitMs} resolve={messages} />;
}

/**
 * The inline age. Renders `fallback` (nothing by default) when the setting is off or the row is
 * not waiting on the user, so with the setting off the row is exactly T3's.
 */
export function SidebarWaitAge(props: { of: WaitAgeInput; fallback?: ReactNode }) {
  const enabled = useClientSettings(selectWaitAgeEnabled);
  const facts = enabled ? resolveWaitFacts(props.of) : null;
  if (facts === null) return props.fallback ?? null;
  return <TickingWaitAge input={props.of} sinceMs={facts.sinceMs} />;
}

function phaseLabel(phase: WaitPhase, resolve: MessageResolver): string {
  switch (phase) {
    case "done":
      return resolve(msg`Sitting in Done`);
    case "idle":
      return resolve(msg`Idle since last run`);
    case "woke":
      return resolve(msg`Since woke`);
    case "input":
      return resolve(msg`Waiting on input`);
    case "approval":
      return resolve(msg`Waiting on approval`);
    case "request":
      return resolve(msg`Waiting on a guest request`);
    case "failed":
      return resolve(msg`Since the run failed`);
    case "limited":
      return resolve(msg`Since the usage limit`);
  }
}

function PhaseRow(props: { dotClassName: string; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", props.dotClassName)} />
      <span className="min-w-0 flex-1 truncate text-foreground/75">{props.label}</span>
      <span className="shrink-0 tabular-nums text-foreground/75">{props.value}</span>
    </div>
  );
}

/** "Time in phase": the last run and the current wait, only from timestamps the thread has. */
export function WaitPhaseBreakdown(props: {
  phase: WaitPhase;
  waitMs: number;
  lastRunMs: number | null;
  resolve: MessageResolver;
}) {
  const { lastRunMs, waitMs, resolve } = props;
  const fill = WAIT_TONE_FILL_CLASS_NAME[waitTone(waitMs)];
  const runShare =
    lastRunMs !== null && lastRunMs > 0 && waitMs > 0 ? lastRunMs / (lastRunMs + waitMs) : null;
  return (
    <div data-wait-phase={props.phase} className="grid gap-1.5 border-t border-border/60 pt-2">
      <div className="font-medium text-foreground/75">{resolve(msg`Time in phase`)}</div>
      {runShare === null ? null : (
        <div
          aria-hidden
          className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
        >
          <span
            className="min-w-0.5 rounded-full bg-success"
            style={{ width: `${runShare * 100}%` }}
          />
          <span className={cn("min-w-0.5 flex-1 rounded-full", fill)} />
        </div>
      )}
      {lastRunMs === null ? null : (
        <PhaseRow
          dotClassName="bg-success"
          label={resolve(msg`Last run`)}
          value={formatWaitAge(lastRunMs, resolve)}
        />
      )}
      <PhaseRow
        dotClassName={fill}
        label={phaseLabel(props.phase, resolve)}
        value={formatWaitAge(waitMs, resolve)}
      />
    </div>
  );
}

function TickingWaitPhase(props: {
  input: WaitAgeInput;
  phase: WaitPhase;
  sinceMs: number;
  lastRunMs: number | null;
}) {
  const waitMs = useWaitMs(props.input, props.sinceMs);
  const messages = useMessages();
  return waitMs === null ? null : (
    <WaitPhaseBreakdown
      phase={props.phase}
      waitMs={waitMs}
      lastRunMs={props.lastRunMs}
      resolve={messages}
    />
  );
}

/** The hover card's "Time in phase" section. Nothing when the setting is off or no row passed one. */
export function SidebarWaitAgePhase(props: { of: WaitAgeInput | undefined }) {
  const enabled = useClientSettings(selectWaitAgeEnabled);
  const facts = enabled && props.of !== undefined ? resolveWaitFacts(props.of) : null;
  if (facts === null || props.of === undefined) return null;
  return (
    <TickingWaitPhase
      input={props.of}
      phase={facts.phase}
      sinceMs={facts.sinceMs}
      lastRunMs={facts.lastRunMs}
    />
  );
}
