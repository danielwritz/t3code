import { describe, expect, it } from "vite-plus/test";

import { modelPickerUsage, modelPickerUsageFor } from "./modelPickerUsageLimits";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

describe("model picker usage", () => {
  const checkedAt = "2026-09-03T11:00:00.000Z";
  const weekly = {
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 30,
    windowDurationMins: 7 * 24 * 60,
    resetsAt: "2026-09-07T00:00:00.000Z",
  } as const;

  it("reads the account-wide weekly and session windows", () => {
    const usage = modelPickerUsage(
      {
        checkedAt,
        windows: [
          window,
          weekly,
          { ...weekly, id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 80 },
        ],
      },
      now,
    );
    expect(usage).toEqual({
      weekly: { usedPercent: 30, resetsAt: weekly.resetsAt },
      session: { usedPercent: 40, resetsAt: window.resetsAt },
      models: [
        {
          name: "Fable",
          modelIds: undefined,
          usedPercent: 80,
          resetsAt: weekly.resetsAt,
        },
      ],
    });
  });

  it("gives a model the weekly allowance that covers only that model", () => {
    const usage = modelPickerUsage(
      {
        checkedAt,
        windows: [
          weekly,
          { ...weekly, id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 80 },
          { ...weekly, id: "pro_pool", label: "Pro pool", usedPercent: 10, modelIds: ["pro-1"] },
        ],
      },
      now,
    )!;
    expect(modelPickerUsageFor(usage, "claude-fable-5-2")?.name).toBe("Fable");
    expect(modelPickerUsageFor(usage, "claude-opus-5-5")).toBeNull();
    expect(modelPickerUsageFor(usage, "pro-1")?.usedPercent).toBe(10);
    expect(modelPickerUsageFor(usage, "pro-2")).toBeNull();
  });

  it("keeps the decimals the provider gives", () => {
    const usage = modelPickerUsage({ checkedAt, windows: [{ ...weekly, usedPercent: 95.6 }] }, now);
    expect(usage?.weekly?.usedPercent).toBe(95.6);
    expect(usage?.session).toBeNull();
  });

  it("takes Codex windows by kind, whatever their slot ids", () => {
    const usage = modelPickerUsage(
      {
        checkedAt,
        windows: [
          { ...weekly, id: "secondary", usedPercent: 12 },
          { ...window, id: "primary", usedPercent: 3 },
        ],
      },
      now,
    );
    expect(usage?.weekly?.usedPercent).toBe(12);
    expect(usage?.session?.usedPercent).toBe(3);
  });

  it("restarts a window whose reset time has passed", () => {
    const usage = modelPickerUsage(
      { checkedAt, windows: [{ ...window, resetsAt: "2026-09-03T11:30:00.000Z" }] },
      now,
    );
    expect(usage?.session).toEqual({ usedPercent: 0, resetsAt: undefined });
  });

  it("shows nothing for accounts without readable limits", () => {
    expect(modelPickerUsage(undefined, now)).toBeNull();
    expect(modelPickerUsage({ checkedAt, windows: [] }, now)).toBeNull();
    expect(
      modelPickerUsage(
        { checkedAt, windows: [weekly], unavailable: { reason: "probeFailed" } },
        now,
      ),
    ).toBeNull();
  });
});
