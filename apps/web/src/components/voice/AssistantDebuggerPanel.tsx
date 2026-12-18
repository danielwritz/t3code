// Fork-only: Assistant Debugger panel for Screen Sight v2 telemetry.
// Polls GET /api/screen-sight/v2/debug ONLY while open/mounted and cleans up immediately on close.
// All FPS, RAM ring, cursor, trigger, privacy, and paper-trail numbers live here — never on the
// live screen or Voice Orb.
import { useGT } from "gt-react";
import { ActivityIcon, PauseIcon, PlayIcon, RefreshCwIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import {
  controlScreenSight,
  fetchScreenSightDebug,
} from "../../voice-mode/screenSight/screenSightApp";
import type {
  ScreenSightV2ControlAction,
  ScreenSightV2ControlResponse,
  ScreenSightV2DebugResponse,
  ScreenSightV2State,
} from "../../voice-mode/screenSight/screenSightBridge";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export const ASSISTANT_DEBUGGER_POLL_MS = 1_000;

export function formatDebugBytes(bytes: number): string {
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

function stateBadgeVariant(
  state: ScreenSightV2State | null,
): "info" | "warning" | "secondary" | "success" {
  if (state === "burst") return "info";
  if (state === "paused_private") return "warning";
  if (state === "ambient") return "success";
  return "secondary";
}

export interface AssistantDebuggerPanelProps {
  readonly onClose: () => void;
  /** Override for deterministic browser tests (defaults to live bridge). */
  readonly fetchDebug?: () => Promise<ScreenSightV2DebugResponse | null>;
  /** Override for deterministic browser tests (defaults to live bridge). */
  readonly sendControl?: (
    action: ScreenSightV2ControlAction,
  ) => Promise<ScreenSightV2ControlResponse | null>;
  readonly pollIntervalMs?: number;
}

export function AssistantDebuggerPanel(props: AssistantDebuggerPanelProps) {
  const gt = useGT();
  const fetchDebug = props.fetchDebug ?? fetchScreenSightDebug;
  const sendControl = props.sendControl ?? controlScreenSight;
  const pollIntervalMs = props.pollIntervalMs ?? ASSISTANT_DEBUGGER_POLL_MS;
  const localGeminiAllowed = useVoiceModeStore((s) => s.settings.screenSightAllowLocalGemini);

  const [snapshot, setSnapshot] = useState<ScreenSightV2DebugResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "online" | "offline">("loading");
  const [busyAction, setBusyAction] = useState<ScreenSightV2ControlAction | null>(null);
  const mountedRef = useRef(true);
  const pollingRef = useRef(false);

  const pollOnce = useStableCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      const next = await fetchDebug();
      if (!mountedRef.current) return;
      if (next) {
        setSnapshot(next);
        setStatus("online");
      } else {
        setSnapshot(null);
        setStatus("offline");
      }
    } finally {
      pollingRef.current = false;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls /api/screen-sight/v2/debug strictly while the debugger panel is mounted
  useEffect(() => {
    mountedRef.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await pollOnce();
      if (!mountedRef.current) return;
      timer = setTimeout(() => {
        void tick();
      }, pollIntervalMs);
    };
    void tick();
    return () => {
      mountedRef.current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [pollIntervalMs, pollOnce]);

  const handleControl = async (action: ScreenSightV2ControlAction) => {
    setBusyAction(action);
    try {
      await sendControl(action);
      await pollOnce();
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const stateLabel = (state: ScreenSightV2State | null): string => {
    if (state === "ambient") return gt`Ambient`;
    if (state === "burst") return gt`Burst`;
    if (state === "paused_private") return gt`Paused · Private`;
    if (state === "paused_user") return gt`Paused`;
    if (state === "off") return gt`Off`;
    return status === "loading" ? gt`Checking…` : gt`Offline`;
  };

  const jevScores = snapshot ? formatJevScores(snapshot.trigger.lastJevScores) : null;

  return (
    <section
      tabIndex={-1}
      role="region"
      aria-label={gt`Assistant debugger`}
      data-assistant-debugger
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onClose();
        }
      }}
      className="min-h-0 flex-1 overflow-y-auto border-t border-border bg-muted/25 px-3 py-2.5 text-2xs leading-snug focus-visible:outline-hidden"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <ActivityIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="font-semibold text-foreground">{gt`Assistant debugger`}</span>
        <Badge
          size="sm"
          variant={stateBadgeVariant(snapshot?.state ?? null)}
          data-assistant-debugger-state={snapshot?.state ?? status}
        >
          {stateLabel(snapshot?.state ?? null)}
        </Badge>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            data-assistant-debugger-refresh
            aria-label={gt`Refresh Screen Sight telemetry`}
            onClick={() => void pollOnce()}
          >
            <RefreshCwIcon aria-hidden className="size-3" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            data-assistant-debugger-close
            aria-label={gt`Close assistant debugger`}
            onClick={props.onClose}
          >
            <XIcon aria-hidden className="size-3" />
          </Button>
        </span>
      </div>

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
    </section>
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
