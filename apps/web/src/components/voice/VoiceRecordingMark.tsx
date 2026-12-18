// Fork-only: the mark a recorded call shows. Recording runs only while a mark is on screen
// (evaluation.ts): the red dot on the recorded call's orb, or a lone dot bottom-left when no orb shows.
import { useGT } from "gt-react";
import { create } from "zustand";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { evaluationIndicator, useEvaluationStatus } from "../../voice-mode/recording/evaluation";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";

export type RecordingStatus = ReturnType<typeof useEvaluationStatus.getState>["status"];

interface Mark {
  readonly badge: boolean;
  /** Wholly inside the window and not hidden or faded: only then may an orb badge be the mark. */
  shown: boolean;
}
const marks = new Map<HTMLElement, Mark>();
let reported: HTMLElement | null = null;
let observer: IntersectionObserver | undefined;
/** Orb badges fully on screen; with none, the lone dot shows. */
export const useShownBadges = create<{ count: number }>(() => ({ count: 0 }));

function latest(test: (mark: Mark) => boolean) {
  let found: HTMLElement | null = null;
  for (const [element, mark] of marks) if (test(mark)) found = element;
  return found;
}

/** A badge on screen first, else the dot; a badge off screen only until the dot has mounted. */
function report() {
  useShownBadges.setState({ count: [...marks.values()].filter((m) => m.badge && m.shown).length });
  const next = latest((m) => m.badge && m.shown) ?? latest((m) => !m.badge) ?? latest(() => true);
  if (next) {
    if (next !== reported) {
      reported = next;
      evaluationIndicator(next);
    }
    return;
  }
  // A mark that moves (orb to dot, one orb to another) is removed before its new place mounts in the
  // same commit: only a mark still gone after the commit ends the recording.
  queueMicrotask(() => {
    if (marks.size) report();
    else if (reported) {
      reported = null;
      evaluationIndicator(null);
    }
  });
}

function watch(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) {
    const mark = marks.get(entry.target as HTMLElement);
    if (!mark) continue;
    mark.shown =
      entry.isIntersecting &&
      entry.intersectionRatio >= 0.99 &&
      entry.target.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }
  report();
}

function registerMark(element: HTMLElement, badge: boolean) {
  marks.set(element, { badge, shown: false });
  if (badge) {
    observer ??= new IntersectionObserver(watch, { threshold: [0, 0.99, 1] });
    observer.observe(element);
  }
  report();
  return () => {
    observer?.unobserve(element);
    marks.delete(element);
    report();
  };
}

// Stable callbacks: a new ref function each render would remount the mark on every render.
const badgeRef = (element: HTMLElement) => registerMark(element, true);
const dotRef = (element: HTMLElement) => registerMark(element, false);

/** The call that carries the mark: the one with the mic, else the first. */
export function useRecordedCall(): {
  readonly key: string;
  readonly status: RecordingStatus;
} | null {
  const status = useEvaluationStatus((s) => s.status);
  const key = useVoiceModeStore((s) =>
    s.micTargetKey !== null && s.sessionOrder.includes(s.micTargetKey)
      ? s.micTargetKey
      : (s.sessionOrder[0] ?? null),
  );
  return status === "off" || key === null ? null : { key, status };
}

function useMarkTitle() {
  const gt = useGT();
  return gt`Recording this call on this PC`;
}

const dotClass = (status: RecordingStatus) =>
  status === "active"
    ? "bg-destructive ring-2 ring-background"
    : "border-2 border-muted-foreground bg-background ring-1 ring-background";

/** The small dot on the recorded call's orb edge. */
export function RecordingBadge(props: { readonly status: RecordingStatus }) {
  const title = useMarkTitle();
  return (
    <SharedTooltipTrigger
      label={title}
      render={
        <span
          ref={badgeRef}
          role="img"
          aria-label={title}
          data-voice-recording-mark={props.status}
          data-voice-recording-badge
          className={cn(
            "absolute top-0.5 right-1.5 size-2.5 rounded-full max-sm:right-1",
            dotClass(props.status),
          )}
        />
      }
    />
  );
}

/** The lone dot, bottom-left, when no orb is on screen (a dialog or page hides the dock). */
export function RecordingDot(props: { readonly status: RecordingStatus }) {
  return (
    <span
      ref={dotRef}
      aria-hidden
      data-voice-recording-mark={props.status}
      data-voice-recording-dot
      className={cn(
        "pointer-events-none fixed bottom-3 left-3 z-[70] size-2.5 rounded-full",
        dotClass(props.status),
      )}
    />
  );
}

/** The recording words, shared by the screen-reader status and the orb card. */
export function useRecordingWords(status: RecordingStatus) {
  const gt = useGT();
  return status === "active"
    ? gt`Recording on this PC`
    : status === "failed"
      ? gt`Recording stopped. The call report says why.`
      : gt`Recording paused`;
}

/** One small line in the expanded orb card of the recorded call. */
export function RecordingCardLine(props: { readonly threadKey: string }) {
  const recorded = useRecordedCall();
  const status = recorded?.key === props.threadKey ? recorded.status : null;
  const words = useRecordingWords(status ?? "off");
  if (status === null) return null;
  return (
    <p
      data-voice-recording-line={status}
      className={cn(
        "flex items-center gap-1.5 px-4 pb-1.5 text-xs",
        status === "failed" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dotClass(status))} />
      {words}
    </p>
  );
}
