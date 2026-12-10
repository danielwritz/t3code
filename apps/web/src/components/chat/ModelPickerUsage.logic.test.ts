import type { ModelPickerUsage } from "./modelPickerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { detailPercent, glancePercent, railUsageReading } from "./ModelPickerUsage.logic";

const resetsAt = "2026-09-07T00:00:00.000Z";
const window = (usedPercent: number) => ({ usedPercent, resetsAt });
const fable = (usedPercent: number) => ({
  ...window(usedPercent),
  name: "Fable",
  modelIds: undefined,
});
const claude2: ModelPickerUsage = {
  weekly: window(39),
  session: window(7),
  models: [fable(57)],
};
const countDown = { weekly: true, session: false, showUsed: false };
const countUp = { ...countDown, showUsed: true };

describe("railUsageReading", () => {
  it("counts down: rings and label show what is left", () => {
    expect(railUsageReading(claude2, countDown)).toEqual({
      outer: { percent: 61, tone: null },
      inner: { percent: 43, tone: null },
      label: "61%",
      labelTone: null,
    });
  });

  it("counts up with T3's Show usage consumed setting on", () => {
    expect(railUsageReading(claude2, countUp)).toEqual({
      outer: { percent: 39, tone: null },
      inner: { percent: 57, tone: null },
      label: "39%",
      labelTone: null,
    });
  });

  it("turns green when the label shows 5% and red when it shows 1%", () => {
    const readings = [94, 94.6, 98, 98.9, 99, 100].map((used) => {
      const reading = railUsageReading({ ...claude2, weekly: window(used) }, countDown);
      return `${reading?.label} ${reading?.labelTone}`;
    });
    expect(readings).toEqual([
      "6% null",
      "5% success",
      "2% success",
      "1% error",
      "1% error",
      "0% error",
    ]);
  });

  it("takes the fullest model-only weekly when an account has several", () => {
    const reading = railUsageReading(
      { ...claude2, models: [fable(20), { ...fable(70), name: "Other" }] },
      countDown,
    );
    expect(reading?.inner?.percent).toBe(30);
  });

  it("shows the 5-hour window when weekly is off, without an inner ring", () => {
    expect(railUsageReading(claude2, { ...countDown, weekly: false, session: true })).toEqual({
      outer: { percent: 93, tone: null },
      inner: null,
      label: "93%",
      labelTone: null,
    });
  });

  it("shows nothing when both windows are off", () => {
    expect(railUsageReading(claude2, { ...countDown, weekly: false })).toBeNull();
  });
});

describe("percent text", () => {
  it("rounds the glance toward the limit, so it never shows more than is left", () => {
    expect(glancePercent(95.6, countDown)).toBe("4");
    expect(glancePercent(95.6, countUp)).toBe("96");
  });

  it("ignores float noise from Claude's usage endpoint", () => {
    expect(glancePercent(29.000000000000004, countDown)).toBe("71");
    expect(glancePercent(28.999999999999996, countDown)).toBe("71");
  });

  it("adds one decimal on hover once less than 10% is left, only when there is one", () => {
    expect(detailPercent(95.6, countDown)).toBe("4.4");
    expect(detailPercent(96, countDown)).toBe("4");
    expect(detailPercent(95.6, countUp)).toBe("95.6");
    expect(detailPercent(61.4, countDown)).toBe("38");
    // A real Antigravity reading, the one provider that reports fractions.
    expect(detailPercent(95.165503025054932, countDown)).toBe("4.8");
  });

  it("never shows more on hover than the label shows", () => {
    expect(glancePercent(90.04, countDown)).toBe("9");
    expect(detailPercent(90.04, countDown)).toBe("9.9");
    expect(detailPercent(90.04, countUp)).toBe("90.1");
  });
});
