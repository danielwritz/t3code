import type { ModelPickerUsage } from "./modelPickerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { railUsageReading } from "./ModelPickerUsage.logic";

const resetsAt = "2026-09-07T00:00:00.000Z";
const window = (usedPercent: number, spare: number | null = null) => ({
  usedPercent,
  resetsAt,
  spare,
});
const fable = (usedPercent: number, spare: number | null = null) => ({
  ...window(usedPercent, spare),
  name: "Fable",
  modelIds: undefined,
});
const claude2: ModelPickerUsage = {
  weekly: window(39, 10),
  session: window(7, 76),
  models: [fable(57, -8)],
};
const weeklyOnly = { weekly: true, session: false, spare: false, showUsed: false };

describe("railUsageReading", () => {
  it("counts down: rings and label show what is left", () => {
    expect(railUsageReading(claude2, weeklyOnly)).toEqual({
      outer: { percent: 61, tone: null },
      inner: { percent: 43, tone: null },
      label: "61%",
      labelTone: null,
    });
  });

  it("counts up with T3's Show usage consumed setting on", () => {
    expect(railUsageReading(claude2, { ...weeklyOnly, showUsed: true })).toEqual({
      outer: { percent: 39, tone: null },
      inner: { percent: 57, tone: null },
      label: "39%",
      labelTone: null,
    });
  });

  it("colours each ring and the label by its own pace, and keeps the percent", () => {
    expect(railUsageReading(claude2, { ...weeklyOnly, spare: true })).toEqual({
      outer: { percent: 61, tone: "success" },
      inner: { percent: 43, tone: "error" },
      label: "61%",
      labelTone: "success",
    });
  });

  it("warns from 80% used and errors from 90% when spare is off", () => {
    const reading = railUsageReading(
      { ...claude2, weekly: window(85), models: [fable(95)] },
      weeklyOnly,
    );
    expect(reading?.outer?.tone).toBe("warning");
    expect(reading?.labelTone).toBe("warning");
    expect(reading?.inner?.tone).toBe("error");
  });

  it("takes the fullest model-only weekly when an account has several", () => {
    const reading = railUsageReading(
      { ...claude2, models: [fable(20), { ...fable(70), name: "Other" }] },
      weeklyOnly,
    );
    expect(reading?.inner?.percent).toBe(30);
  });

  it("has no inner ring without a model-only weekly or with weekly off", () => {
    expect(railUsageReading({ ...claude2, models: [] }, weeklyOnly)?.inner).toBeNull();
    const sessionOnly = railUsageReading(claude2, { ...weeklyOnly, weekly: false, session: true });
    expect(sessionOnly).toEqual({
      outer: { percent: 93, tone: null },
      inner: null,
      label: "93%",
      labelTone: null,
    });
  });

  it("takes spare from the window the ring shows", () => {
    expect(
      railUsageReading(claude2, { ...weeklyOnly, weekly: false, session: true, spare: true }),
    ).toEqual({
      outer: { percent: 93, tone: "success" },
      inner: null,
      label: "93%",
      labelTone: "success",
    });
  });

  it("shows nothing when every usage setting is off", () => {
    expect(railUsageReading(claude2, { ...weeklyOnly, weekly: false })).toBeNull();
  });
});
