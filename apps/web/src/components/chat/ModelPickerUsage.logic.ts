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

/**
 * Percent left, with float noise removed: Claude's usage endpoint sends 28.999999999999996 for a
 * whole 29, which would otherwise floor one percent too low.
 */
function leftOf(usedPercent: number): number {
  return Math.round((100 - usedPercent) * 1e6) / 1e6;
}

/**
 * Getting close to zero is the goal, so only the last few percent take a colour. It follows the
 * whole number the glance shows, so a "5%" label is always green.
 */
export function leftTone(usedPercent: number): UsageTone {
  const left = Math.floor(leftOf(usedPercent));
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
  const left = Math.floor(leftOf(usedPercent));
  return `${display.showUsed ? 100 - left : left}`;
}

/**
 * The hover percent: one decimal place once less than 10% is left. Only Antigravity reports
 * fractions; Claude and Codex report whole percents, so theirs stay whole (checked 2026-12-10).
 */
export function detailPercent(usedPercent: number, display: ModelPickerUsageDisplay): string {
  // Rounds toward the limit like the glance, so the hover never shows more than the label.
  const left = Math.floor(leftOf(usedPercent) * 10) / 10;
  if (left >= DECIMALS_BELOW_LEFT) return glancePercent(usedPercent, display);
  return (display.showUsed ? 100 - left : left).toFixed(1).replace(/\.0$/, "");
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
