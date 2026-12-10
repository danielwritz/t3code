import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import type { ModelPickerUsage } from "./modelPickerUsageLimits";

export interface ModelPickerUsageDisplay {
  readonly weekly: boolean;
  readonly session: boolean;
  readonly spare: boolean;
  /** T3's "Show usage consumed" setting. Off (the default) counts down: what is left. */
  readonly showUsed: boolean;
}

/** The percent a ring, bar or number shows: what is left, or what is used when showUsed is on. */
export function shownPercent(usedPercent: number, display: ModelPickerUsageDisplay): number {
  return usageLimitDisplayPercent(100 - usedPercent, display.showUsed);
}

/** Theme status colours, named as the theme tokens they map to. */
export type UsageTone = "error" | "warning" | "success" | null;

export function usedTone(usedPercent: number): UsageTone {
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 80) return "warning";
  return null;
}

export function spareTone(spare: number): "success" | "error" {
  return spare >= 0 ? "success" : "error";
}

export interface RailRing {
  /** How much of the ring is drawn: see shownPercent. */
  readonly percent: number;
  readonly tone: UsageTone;
}

export interface RailUsageReading {
  /** The account: weekly, or the 5-hour window when weekly is off. */
  readonly outer: RailRing | null;
  /** The fullest weekly allowance that only some models spend (Claude's Fable). */
  readonly inner: RailRing | null;
  readonly label: string;
  readonly labelTone: UsageTone;
}

/**
 * The label is always the percent. With spare on, each ring and the label take the colour of their
 * own pace: green lasts until the reset, red runs out before it. Spare is never shown as a number.
 */
export function railUsageReading(
  usage: ModelPickerUsage,
  display: ModelPickerUsageDisplay,
): RailUsageReading | null {
  const window = (display.weekly ? usage.weekly : null) ?? (display.session ? usage.session : null);
  const spare = display.spare && window ? window.spare : null;
  const model = display.weekly
    ? usage.models.reduce<ModelPickerUsage["models"][number] | null>(
        (fullest, entry) => (fullest && fullest.usedPercent >= entry.usedPercent ? fullest : entry),
        null,
      )
    : null;
  const outer = window
    ? {
        percent: shownPercent(window.usedPercent, display),
        tone: spare === null ? usedTone(window.usedPercent) : spareTone(spare),
      }
    : null;
  const inner = model
    ? {
        percent: shownPercent(model.usedPercent, display),
        tone:
          display.spare && model.spare !== null
            ? spareTone(model.spare)
            : usedTone(model.usedPercent),
      }
    : null;
  if (!window) return null;
  return {
    outer,
    inner,
    label: `${shownPercent(window.usedPercent, display)}%`,
    labelTone: spare === null ? usedTone(window.usedPercent) : spareTone(spare),
  };
}
