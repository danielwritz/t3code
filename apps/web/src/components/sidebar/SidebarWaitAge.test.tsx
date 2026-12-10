import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { mFallback } from "gt-react";
import {
  SidebarWaitAge,
  SidebarWaitAgePhase,
  WaitAgeLabel,
  WaitPhaseBreakdown,
} from "./SidebarWaitAge";
import type { WaitAgeInput } from "./waitAge.logic";

const MINUTE = 60_000;

const doneInput: WaitAgeInput = {
  thread: {
    environmentId: "environment-1" as WaitAgeInput["thread"]["environmentId"],
    latestRun: {
      runId: "run-1" as never,
      status: "completed",
      requestedAt: null,
      startedAt: "2026-12-10T14:42:00.000Z",
      completedAt: "2026-12-10T15:00:00.000Z",
      assistantMessageId: null,
    },
    runtime: null,
    updatedAt: "2026-12-10T15:00:00.000Z",
    pendingUserInputAt: null,
  },
  status: "ready",
  isUnread: true,
  wokeAt: null,
  variantAction: "settle",
  pendingSync: false,
};

describe("wait age with the setting off (its default)", () => {
  it("adds nothing to a row", () => {
    expect(renderToStaticMarkup(<SidebarWaitAge of={doneInput} />)).toBe("");
    expect(renderToStaticMarkup(<SidebarWaitAgePhase of={doneInput} />)).toBe("");
  });

  it("leaves T3's own time label exactly as it was", () => {
    const t3Label = <span className="text-xs">5m</span>;
    expect(renderToStaticMarkup(<SidebarWaitAge of={doneInput} fallback={t3Label} />)).toBe(
      renderToStaticMarkup(t3Label),
    );
  });
});

describe("WaitAgeLabel", () => {
  it.each([
    [3 * MINUTE, "3m", "text-secondary-label"],
    [24 * MINUTE, "24m", "text-warning-foreground/85"],
    [85 * MINUTE, "1h 25m", "text-error-foreground/85"],
  ])("shows %i ms as %s in %s", (waitMs, text, className) => {
    const html = renderToStaticMarkup(<WaitAgeLabel waitMs={waitMs} resolve={mFallback} />);
    expect(html).toContain(`>${text}<`);
    expect(html).toContain(className);
    expect(html).toContain("tabular-nums");
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i);
  });
});

describe("WaitPhaseBreakdown", () => {
  it("shows the last run, the wait and a bar of their shares when both are known", () => {
    const html = renderToStaticMarkup(
      <WaitPhaseBreakdown
        phase="done"
        waitMs={85 * MINUTE}
        lastRunMs={18 * MINUTE}
        resolve={mFallback}
      />,
    );
    expect(html).toContain("Time in phase");
    expect(html).toContain("Last run");
    expect(html).toContain(">18m<");
    expect(html).toContain("Sitting in Done");
    expect(html).toContain(">1h 25m<");
    expect(html).toContain("bg-success");
    expect(html).toContain("bg-error");
    expect(html).toContain("rounded-full bg-muted");
    expect(html).not.toMatch(/median|7d/i);
  });

  it("omits Last run and the bar when the run's duration is not known", () => {
    const html = renderToStaticMarkup(
      <WaitPhaseBreakdown phase="input" waitMs={6 * MINUTE} lastRunMs={null} resolve={mFallback} />,
    );
    expect(html).toContain("Waiting on input");
    expect(html).toContain(">6m<");
    expect(html).not.toContain("Last run");
    expect(html).not.toContain("bg-muted");
  });

  it("names each phase plainly", () => {
    const label = (phase: Parameters<typeof WaitPhaseBreakdown>[0]["phase"]) =>
      renderToStaticMarkup(
        <WaitPhaseBreakdown phase={phase} waitMs={MINUTE} lastRunMs={null} resolve={mFallback} />,
      );
    expect(label("woke")).toContain("Since woke");
    expect(label("approval")).toContain("Waiting on approval");
    expect(label("idle")).toContain("Idle since last run");
    expect(label("failed")).toContain("Since the run failed");
  });
});
