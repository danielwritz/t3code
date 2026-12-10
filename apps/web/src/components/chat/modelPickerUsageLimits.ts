// Fork-only: the plan usage numbers the model picker shows. They live here, not in T3's
// packages/shared/src/usageLimits.ts, so new T3 releases merge in without conflicts.
import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { elapsedShare, limitsNotice, resetMillis } from "@t3tools/shared/usageLimits";

export interface ModelPickerUsageWindow {
  readonly usedPercent: number;
  readonly resetsAt: string | undefined;
  /** Percent of the window elapsed minus percent used; positive means under an even pace. */
  readonly spare: number | null;
}

/** A weekly allowance that only some models spend, on top of the account's (Claude's Fable). */
export interface ModelPickerModelUsage extends ModelPickerUsageWindow {
  readonly name: string;
  readonly modelIds: ReadonlyArray<string> | undefined;
}

export interface ModelPickerUsage {
  readonly weekly: ModelPickerUsageWindow | null;
  readonly session: ModelPickerUsageWindow | null;
  readonly models: ReadonlyArray<ModelPickerModelUsage>;
}

const MODEL_SCOPED_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

function isAccountWideWindow(window: ServerProviderUsageWindow): boolean {
  return (
    window.modelIds === undefined &&
    window.providerIds === undefined &&
    !window.id.startsWith(MODEL_SCOPED_PREFIX)
  );
}

function isModelWeekly(window: ServerProviderUsageWindow): boolean {
  return (
    window.kind === "weekly" &&
    window.providerIds === undefined &&
    (window.modelIds !== undefined || window.id.startsWith(MODEL_SCOPED_PREFIX))
  );
}

/** The model-only weekly that `model` spends, if any; matches Claude's `windowLimitsModel`. */
export function modelPickerUsageFor(
  usage: ModelPickerUsage,
  model: string,
): ModelPickerModelUsage | null {
  return (
    usage.models.find((entry) =>
      entry.modelIds
        ? entry.modelIds.includes(model)
        : scopeToken(model).includes(scopeToken(entry.name)),
    ) ?? null
  );
}

function modelPickerUsageWindow(
  window: ServerProviderUsageWindow | undefined,
  now: number,
): ModelPickerUsageWindow | null {
  if (!window) return null;
  const resetsAt = resetMillis(window);
  if (resetsAt !== null && resetsAt <= now) {
    return { usedPercent: 0, resetsAt: undefined, spare: null };
  }
  const usedPercent = Math.round(Math.max(0, Math.min(100, window.usedPercent)));
  const elapsed = elapsedShare(window, now);
  return {
    usedPercent,
    resetsAt: window.resetsAt,
    spare: elapsed === null ? null : Math.round(elapsed * 100 - usedPercent),
  };
}

/** One account's weekly and session numbers for the model picker; null when limits are unreadable. */
export function modelPickerUsage(
  limits: ServerProviderUsageLimits | undefined,
  now: number,
): ModelPickerUsage | null {
  if (!limits || limitsNotice(limits) !== null) return null;
  const accountWide = limits.windows.filter(isAccountWideWindow);
  return {
    weekly: modelPickerUsageWindow(
      accountWide.find((window) => window.kind === "weekly"),
      now,
    ),
    session: modelPickerUsageWindow(
      accountWide.find((window) => window.kind === "session"),
      now,
    ),
    models: limits.windows.filter(isModelWeekly).flatMap((window) => {
      const reading = modelPickerUsageWindow(window, now);
      // Claude labels these `Weekly · <model>`.
      const name = window.label.replace(/^Weekly · /, "");
      return reading ? [{ ...reading, name, modelIds: window.modelIds }] : [];
    }),
  };
}
