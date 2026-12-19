// Fork-only: Screen Sight v2 telemetry tab of the Assistant debugger (moved unchanged from the panel).
import { useGT } from "gt-react";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";

import type {
  ScreenSightV2ControlAction,
  ScreenSightV2DebugResponse,
} from "../../voice-mode/screenSight/screenSightBridge";
import { Button } from "../ui/button";

function formatDebugBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1_024) return `${Math.round(bytes)} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  if (bytes < 1_024 * 1_024 * 1_024) return `${(bytes / (1_024 * 1_024)).toFixed(1)} MB`;
  return `${(bytes / (1_024 * 1_024 * 1_024)).toFixed(2)} GB`;
}

function formatBackend(backend: string): string {
  if (backend === "wgc") return "WGC";
  if (backend === "print_window") return "PrintWindow";
  return backend;
}

function formatJevScores(scores: Readonly<Record<string, unknown>> | null): string | null {
  if (!scores) return null;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(scores).slice(0, 4)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      parts.push(`${key}=${value.toFixed(2)}`);
    } else if (typeof value === "string" || typeof value === "boolean") {
      parts.push(`${key}=${String(value)}`);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function AssistantDebuggerScreenSightTab(props: {
  readonly snapshot: ScreenSightV2DebugResponse | null;
  readonly status: "loading" | "online" | "offline";
  readonly busyAction: ScreenSightV2ControlAction | null;
  readonly localGeminiAllowed: boolean;
  readonly onControl: (action: ScreenSightV2ControlAction) => Promise<void>;
}) {
  const gt = useGT();
  const { snapshot, status, busyAction, localGeminiAllowed } = props;
  const handleControl = props.onControl;
  const jevScores = snapshot ? formatJevScores(snapshot.trigger.lastJevScores) : null;

  return (
    <>
      {status === "loading" && !snapshot ? (
        <p data-assistant-debugger-empty className="text-muted-foreground">
          {gt`Checking local Screen Sight v2 bridge…`}
        </p>
      ) : !snapshot ? (
        <p data-assistant-debugger-empty className="text-muted-foreground">
          {gt`Screen Sight v2 offline or running v1 bridge.`}
        </p>
      ) : (
        <div className="grid gap-2.5 tabular-nums">
          {/* Quick pause/resume/stop controls */}
          {snapshot.state !== "off" ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {snapshot.state === "paused_user" ? (
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={busyAction !== null}
                  data-assistant-debugger-control="resume"
                  onClick={() => void handleControl("resume")}
                >
                  <PlayIcon aria-hidden className="size-2.5 fill-current" />
                  {gt`Resume`}
                </Button>
              ) : snapshot.state !== "paused_private" ? (
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={busyAction !== null}
                  data-assistant-debugger-control="pause"
                  onClick={() => void handleControl("pause")}
                >
                  <PauseIcon aria-hidden className="size-2.5" />
                  {gt`Pause`}
                </Button>
              ) : null}
              <Button
                type="button"
                size="micro"
                variant="destructive-outline"
                disabled={busyAction !== null}
                data-assistant-debugger-control="stop"
                onClick={() => void handleControl("stop")}
              >
                <SquareIcon aria-hidden className="size-2.5 fill-current" />
                {gt`Stop & wipe`}
              </Button>
            </div>
          ) : null}

          {/* Capture & RAM ring */}
          <DebugSection title={gt`Capture & RAM ring`}>
            <DebugRow
              label={gt`FPS`}
              value={gt`${{ actual: snapshot.capture.actualFps.toFixed(1) }} / ${{ target: snapshot.capture.targetFps.toFixed(1) }} fps`}
              testId="fps"
            />
            <DebugRow
              label={gt`Backend`}
              value={
                snapshot.capture.lastCaptureMs !== null
                  ? `${formatBackend(snapshot.capture.backend)} · ${snapshot.capture.lastCaptureMs.toFixed(1)} ms`
                  : formatBackend(snapshot.capture.backend)
              }
              testId="backend"
            />
            <DebugRow
              label={gt`Ambient ring`}
              value={`${snapshot.capture.ambientFrames} · ${formatDebugBytes(snapshot.capture.ambientBytes)}`}
              testId="ambient-ring"
            />
            <DebugRow
              label={gt`Burst ring`}
              value={`${snapshot.capture.burstFrames} · ${formatDebugBytes(snapshot.capture.burstBytes)}`}
              testId="burst-ring"
            />
            {snapshot.capture.targetWindowTitle ? (
              <DebugRow
                label={gt`Window`}
                value={
                  snapshot.capture.targetMonitor
                    ? `${snapshot.capture.targetWindowTitle} (${snapshot.capture.targetMonitor})`
                    : snapshot.capture.targetWindowTitle
                }
                wide
                testId="window"
              />
            ) : null}
          </DebugSection>

          {/* Cursor telemetry */}
          <DebugSection title={gt`Cursor`}>
            <DebugRow
              label={gt`Ring`}
              value={`${snapshot.cursor.sampleRateHz} Hz · ${snapshot.cursor.samplesInRing}`}
              testId="cursor-ring"
            />
            <DebugRow
              label={gt`Window XY`}
              value={
                snapshot.cursor.windowXY
                  ? `(${Math.round(snapshot.cursor.windowXY[0])}, ${Math.round(snapshot.cursor.windowXY[1])})`
                  : "-"
              }
              testId="cursor-xy"
            />
            <DebugRow
              label={gt`Dwell / speed`}
              value={`${snapshot.cursor.dwellMs} ms · ${snapshot.cursor.velocityPxS.toFixed(1)} px/s${snapshot.cursor.circling ? " · circling" : ""}`}
              wide
              testId="cursor-motion"
            />
            {snapshot.cursor.uiaHint ? (
              <DebugRow
                label={gt`Focus`}
                value={
                  snapshot.cursor.uiaHint.controlType
                    ? `${snapshot.cursor.uiaHint.controlType}: "${snapshot.cursor.uiaHint.name}"`
                    : snapshot.cursor.uiaHint.name
                }
                wide
                testId="cursor-uia"
              />
            ) : null}
          </DebugSection>

          {/* Trigger */}
          <DebugSection title={gt`Trigger`}>
            <DebugRow
              label={gt`Tier`}
              value={snapshot.trigger.lastTriggerTier}
              testId="trigger-tier"
            />
            <DebugRow
              label={gt`Tier 0 / JEV`}
              value={`${snapshot.trigger.tier0LatencyMs !== null ? `${snapshot.trigger.tier0LatencyMs.toFixed(1)} ms` : "-"} / ${snapshot.trigger.lastJevMs !== null ? `${snapshot.trigger.lastJevMs.toFixed(0)} ms` : "-"}`}
              testId="trigger-latency"
            />
            {snapshot.trigger.lastTriggerReason ? (
              <DebugRow
                label={gt`Reason`}
                value={snapshot.trigger.lastTriggerReason}
                wide
                testId="trigger-reason"
              />
            ) : null}
            {jevScores ? (
              <DebugRow label={gt`JEV scores`} value={jevScores} wide testId="jev-scores" />
            ) : null}
            {snapshot.trigger.lastUtterance ? (
              <DebugRow
                label={gt`Utterance`}
                value={`gen ${snapshot.trigger.lastUtterance.generation} · rev ${snapshot.trigger.lastUtterance.revision}`}
                wide
                testId="utterance"
              />
            ) : null}
          </DebugSection>

          {/* Privacy & guards */}
          <DebugSection title={gt`Privacy & guards`}>
            <DebugRow
              label={gt`JEV API (daemon)`}
              value={snapshot.privacy.allowJevApi ? gt`On` : gt`Off`}
              testId="privacy-jev"
            />
            <DebugRow
              label={gt`Gemini threads`}
              value={
                snapshot.privacy.allowLocalGemini && localGeminiAllowed
                  ? gt`On`
                  : !localGeminiAllowed
                    ? gt`Off (client)`
                    : gt`Off (daemon)`
              }
              testId="privacy-gemini"
            />
            <DebugRow
              label={gt`Password hook`}
              value={snapshot.privacy.winEventHookActive ? gt`Active` : gt`Off`}
              testId="privacy-hook"
            />
            <DebugRow
              label={gt`Blocked`}
              value={String(snapshot.privacy.blockedCount)}
              testId="privacy-blocked"
            />
            {snapshot.pausedReason || snapshot.privacy.lastBlockedBy ? (
              <DebugRow
                label={gt`Last block`}
                value={snapshot.pausedReason ?? snapshot.privacy.lastBlockedBy ?? ""}
                wide
                testId="privacy-reason"
              />
            ) : null}
          </DebugSection>

          {/* Paper trail */}
          <DebugSection title={gt`Paper trail`}>
            <DebugRow
              label={gt`Refs`}
              value={`${snapshot.paperTrail.refCount} · ${snapshot.paperTrail.retentionHours} h`}
              testId="trail-refs"
            />
            <DebugRow
              label={gt`Disk`}
              value={`${formatDebugBytes(snapshot.paperTrail.usedBytes)} / ${formatDebugBytes(snapshot.paperTrail.maxBytes)}`}
              testId="trail-disk"
            />
            {snapshot.recentRefs.length > 0 ? (
              <div className="col-span-2 grid gap-0.5 pt-0.5" data-assistant-debugger-recent-refs>
                {snapshot.recentRefs.slice(0, 3).map((ref) => (
                  <div
                    key={ref.refId}
                    className="flex items-center justify-between gap-2 text-muted-foreground"
                  >
                    <span className="min-w-0 truncate">{ref.windowTitle ?? ref.refId}</span>
                    <span className="shrink-0 font-mono text-3xs">{ref.clipMp4Status ?? "-"}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </DebugSection>
        </div>
      )}
    </>
  );
}

function DebugSection(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-1 border-t border-border/60 pt-1.5">
      <div className="col-span-2 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
        {props.title}
      </div>
      {props.children}
    </div>
  );
}

function DebugRow(props: {
  readonly label: string;
  readonly value: string;
  readonly wide?: boolean;
  readonly testId: string;
}) {
  return (
    <div
      data-assistant-debugger-field={props.testId}
      className={
        props.wide
          ? "col-span-2 flex min-w-0 items-baseline justify-between gap-2"
          : "flex min-w-0 items-baseline justify-between gap-1.5"
      }
    >
      <span className="shrink-0 text-muted-foreground">{props.label}</span>
      <span className="min-w-0 truncate font-medium text-foreground">{props.value}</span>
    </div>
  );
}
