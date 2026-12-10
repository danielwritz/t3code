import type { ModelPickerUsage } from "./modelPickerUsageLimits";

export interface ModelPickerUsageDisplay {
  readonly weekly: boolean;
  readonly session: boolean;
  /** T3's "Show usage consumed" setting. Off (the default) counts down: what is left. */
  readonly showUsed: boolean;
}

/** Green from this much left: the allowance is nearly used up, with a little room kept. */
export const GREEN_AT_LEFT = 5;
/** Red from this much left: one more long task may hit the limit. */
export const RED_AT_LEFT = 1;
/** Below this much left, the hover shows one decimal place. */
const DECIMALS_BELOW_LEFT = 10;

/** Theme status colours, named as the theme tokens they map to. */
export type UsageTone = "error" | "success" | null;

/** Getting close to zero is the goal, so only the last few percent take a colour. */
export function leftTone(usedPercent: number): UsageTone {
  const left = 100 - usedPercent;
  if (left <= RED_AT_LEFT) return "error";
  if (left <= GREEN_AT_LEFT) return "success";
  return null;
}

/** How much of a ring or bar is drawn: what is left, or what is used when showUsed is on. */
export function shownPercent(usedPercent: number, display: ModelPickerUsageDisplay): number {
  return display.showUsed ? usedPercent : 100 - usedPercent;
}

/** The whole percent for a glance. Rounds toward the limit, so it never shows more than is left. */
export function glancePercent(usedPercent: number, display: ModelPickerUsageDisplay): string {
  const left = Math.floor(100 - usedPercent);
  return `${display.showUsed ? 100 - left : left}`;
}

/** The hover percent: one decimal place once less than 10% is left, when the provider gives one. */
export function detailPercent(usedPercent: number, display: ModelPickerUsageDisplay): string {
  if (100 - usedPercent >= DECIMALS_BELOW_LEFT) return glancePercent(usedPercent, display);
  return shownPercent(usedPercent, display).toFixed(1).replace(/\.0$/, "");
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

export function railUsageReading(
  usage: ModelPickerUsage,
  display: ModelPickerUsageDisplay,
): RailUsageReading | null {
  const window = (display.weekly ? usage.weekly : null) ?? (display.session ? usage.session : null);
  if (!window) return null;
  const model = display.weekly
    ? usage.models.reduce<ModelPickerUsage["models"][number] | null>(
        (fullest, entry) => (fullest && fullest.usedPercent >= entry.usedPercent ? fullest : entry),
        null,
      )
    : null;
  const tone = leftTone(window.usedPercent);
  return {
    outer: { percent: shownPercent(window.usedPercent, display), tone },
    inner: model
      ? { percent: shownPercent(model.usedPercent, display), tone: leftTone(model.usedPercent) }
      : null,
    label: `${glancePercent(window.usedPercent, display)}%`,
    labelTone: tone,
  };
}
