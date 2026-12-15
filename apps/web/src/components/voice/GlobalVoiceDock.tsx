// Fork-only: the floating Voice Orbs, mounted at the root `_chat` layout.
// One draggable cluster above the composer (high enough that its subtitle clears it) holds the Call Desk orb and one orb per Thread Voice
// session. A single-line subtitle under the orbs shows what is being said; hovering an orb raises
// its frosted card, and clicking a live orb mutes or unmutes the microphone.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { EllipsisIcon, GripVerticalIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { cn } from "~/lib/utils";
import { useThreadShell } from "../../state/entities";
import {
  isCallLive,
  setDrawerOpen,
  toggleMicMuted as toggleCallDeskMicMuted,
  useCallDeskStore,
} from "../../voice-mode/callDeskClient";
import { VoiceModeRuntime } from "../../voice-mode/VoiceModeRuntime";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { CallDeskCard, useCallDeskStatusLabel } from "./CallDeskCard";
import { CallDeskThreadOpener } from "./CallDeskPanels";
import { useThreadVoiceStatusLabel } from "./ThreadVoiceCallButton";
import { VoiceOrbGlyph } from "./VoiceOrbGlyph";
import { ORB_CARD_WIDTH, ThreadVoiceCard, VoiceOrbPopover } from "./VoiceOrbPopover";
import {
  CALL_DESK_ORB_KEY,
  ORB_NEUTRAL_TONE,
  ORB_TALKING_LEVEL,
  assignThreadOrbAppearance,
  callDeskOrbView,
  clampDragDelta,
  edgeClampedLeft,
  rollingTail,
  threadOrbView,
  type VoiceOrbAppearance,
} from "./voiceOrbModel";

const HOVER_OPEN_MS = 220;
const HOVER_GRACE_MS = 220;
const PAUSE_HOLD_MS = 1_100;
const SUBTITLE_WIDTH = "min(28rem, calc(100vw - 2rem))";
/** Room kept under the orb row for the subtitle when clamping a drag. */
const SUBTITLE_ROOM_PX = 30;
/** Room kept right of the orb row for the controls, join and reset buttons. */
const TRAILING_ROOM_PX = 100;

export function GlobalVoiceDock(props: { readonly hidden?: boolean }) {
  return (
    <>
      <VoiceModeRuntime {...(props.hidden !== undefined ? { paused: props.hidden } : {})} />
      <CallDeskThreadOpener />
      {props.hidden ? null : <VoiceOrbCluster />}
    </>
  );
}

interface DragStart {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly origin: { readonly x: number; readonly y: number };
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

function VoiceOrbCluster() {
  const gt = useGT();
  const { shownTarget } = useShownThreadRouteTarget();
  const shownThreadRef = shownTarget?.kind === "server" ? shownTarget.threadRef : null;
  const shownShell = useThreadShell(shownThreadRef);
  const shownThreadKey = shownThreadRef ? scopedThreadKey(shownThreadRef) : null;

  const sessionOrder = useVoiceModeStore((s) => s.sessionOrder);
  const micTargetKey = useVoiceModeStore((s) => s.micTargetKey);
  const perThreadVoice = useVoiceModeStore((s) => s.settings.perThreadVoice);
  const callDeskPalette = useVoiceModeStore((s) => s.settings.callDeskOrbPalette);
  const callDeskShape = useVoiceModeStore((s) => s.settings.callDeskOrbShape);
  const threadOrbPalette = useVoiceModeStore((s) => s.settings.threadOrbPalette);
  const threadOrbShape = useVoiceModeStore((s) => s.settings.threadOrbShape);
  const perThreadOrb = useVoiceModeStore((s) => s.settings.perThreadOrb);
  const joinThread = useVoiceModeStore((s) => s.joinThread);
  const drawerOpen = useCallDeskStore((s) => s.drawerOpen);
  const callPhase = useCallDeskStore((s) => s.callPhase);

  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [threadPin, setThreadPin] = useState<string | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [placement, setPlacement] = useState<"above" | "below">("above");
  const [cardMaxPx, setCardMaxPx] = useState<number | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragStart = useRef<DragStart | null>(null);
  const clusterRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window resize listener and hover timer held while mounted; a resize could strand a dragged cluster off screen
  useEffect(() => {
    const goHome = () => {
      setOffset({ x: 0, y: 0 });
      setPlacement("above");
      setCardMaxPx(null);
    };
    window.addEventListener("resize", goHome);
    return () => {
      window.removeEventListener("resize", goHome);
      clearTimeout(hoverTimer.current);
    };
  }, []);

  const callDeskShown = drawerOpen || callPhase !== "idle";
  const orbKeys = [...(callDeskShown ? [CALL_DESK_ORB_KEY] : []), ...sessionOrder];
  if (orbKeys.length === 0) return null;

  const appearances = assignThreadOrbAppearance(
    sessionOrder.map((key) => ({ key, seed: perThreadVoice[key]?.voiceId ?? key })),
    {
      callDesk: { palette: callDeskPalette, shape: callDeskShape },
      palette: threadOrbPalette,
      shape: threadOrbShape,
      overrides: perThreadOrb,
    },
  );
  const pinnedKey = drawerOpen
    ? CALL_DESK_ORB_KEY
    : threadPin !== null && sessionOrder.includes(threadPin)
      ? threadPin
      : null;
  const shownKey = hoverKey !== null && orbKeys.includes(hoverKey) ? hoverKey : pinnedKey;
  const canAddShownThread =
    shownThreadRef !== null && shownThreadKey !== null && !sessionOrder.includes(shownThreadKey);

  const defaultCardKey =
    micTargetKey !== null && sessionOrder.includes(micTargetKey) ? micTargetKey : orbKeys[0]!;

  const hoverIn = (key: string) => {
    clearTimeout(hoverTimer.current);
    if (hoverKey !== null) {
      setHoverKey(key);
      return;
    }
    hoverTimer.current = setTimeout(() => setHoverKey(key), HOVER_OPEN_MS);
  };
  const hoverOut = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHoverKey(null), HOVER_GRACE_MS);
  };
  const pin = (key: string) => {
    if (key === CALL_DESK_ORB_KEY) {
      setThreadPin(null);
      setDrawerOpen(true);
      return;
    }
    setThreadPin(key);
    if (drawerOpen && callPhase !== "error") setDrawerOpen(false);
  };
  const unpin = (key: string) => {
    if (key === CALL_DESK_ORB_KEY) setDrawerOpen(false);
    else if (threadPin === key) setThreadPin(null);
  };
  const close = (key: string) => {
    clearTimeout(hoverTimer.current);
    setHoverKey(null);
    unpin(key);
  };
  const toggleOrb = (key: string) => {
    if (pinnedKey === key) close(key);
    else pin(key);
  };
  const handleOrbClick = (key: string) => {
    clearTimeout(hoverTimer.current);
    if (key === CALL_DESK_ORB_KEY) {
      if (isCallLive(callPhase)) {
        toggleCallDeskMicMuted();
        if (pinnedKey !== CALL_DESK_ORB_KEY) setHoverKey(null);
        return;
      }
      toggleOrb(CALL_DESK_ORB_KEY);
      return;
    }
    useVoiceModeStore.getState().toggleMicMuted();
    if (pinnedKey !== key) setHoverKey(null);
  };

  const onGripDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !clusterRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = clusterRef.current.getBoundingClientRect();
    dragStart.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      origin: offset,
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right + TRAILING_ROOM_PX,
        bottom: rect.bottom + SUBTITLE_ROOM_PX,
      },
    };
  };
  const onGripMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = dragStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const { dx, dy } = clampDragDelta({
      rect: start.rect,
      dx: event.clientX - start.x,
      dy: event.clientY - start.y,
      viewport,
    });
    const top = start.rect.top + dy;
    const bottom = start.rect.bottom + dy;
    const below = top < viewport.height * 0.45;
    setOffset({ x: start.origin.x + dx, y: start.origin.y + dy });
    setPlacement(below ? "below" : "above");
    setCardMaxPx(Math.max(160, Math.round(below ? viewport.height - bottom - 16 : top - 16)));
  };
  const onGripUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragStart.current?.pointerId !== event.pointerId) return;
    dragStart.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const goHome = () => {
    setOffset({ x: 0, y: 0 });
    setPlacement("above");
    setCardMaxPx(null);
  };
  const moved = offset.x !== 0 || offset.y !== 0;

  return (
    <div
      ref={clusterRef}
      role="group"
      aria-label={gt`Voice orbs`}
      data-voice-orbs
      data-voice-orbs-offset={`${Math.round(offset.x)},${Math.round(offset.y)}`}
      style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
      className="group/orbs fixed bottom-40 left-1/2 z-110 -translate-x-1/2 [-webkit-app-region:no-drag]"
    >
      {shownKey !== null ? (
        <VoiceOrbPopover
          key={shownKey}
          orbKey={shownKey}
          label={shownKey === CALL_DESK_ORB_KEY ? gt`Call Desk` : gt`Voice card`}
          placement={placement}
          left={edgeClampedLeft(ORB_CARD_WIDTH, offset.x)}
          maxHeightPx={cardMaxPx}
          onPointerEnter={() => clearTimeout(hoverTimer.current)}
          onPointerLeave={hoverOut}
          onPress={() => {
            if (pinnedKey !== shownKey) pin(shownKey);
          }}
        >
          {shownKey === CALL_DESK_ORB_KEY ? (
            <CallDeskCard
              pinned={pinnedKey === CALL_DESK_ORB_KEY}
              onTogglePin={() =>
                pinnedKey === CALL_DESK_ORB_KEY ? unpin(CALL_DESK_ORB_KEY) : pin(CALL_DESK_ORB_KEY)
              }
              onClose={() => close(CALL_DESK_ORB_KEY)}
            />
          ) : (
            <ThreadVoiceCard
              threadKey={shownKey}
              pinned={pinnedKey === shownKey}
              onTogglePin={() => (pinnedKey === shownKey ? unpin(shownKey) : pin(shownKey))}
              onClose={() => close(shownKey)}
            />
          )}
        </VoiceOrbPopover>
      ) : null}

      <div className="flex items-center gap-0.5 rounded-full bg-background/55 py-0.5 pr-1 pl-0.5 backdrop-blur-sm">
        <button
          type="button"
          data-voice-orbs-grip
          aria-label={gt`Move voice orbs (double-click to reset)`}
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
          onDoubleClick={goHome}
          className="inline-flex h-8 w-4 cursor-grab touch-none items-center justify-center rounded-full text-muted-foreground opacity-40 transition-opacity group-hover/orbs:opacity-90 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVerticalIcon aria-hidden className="size-3.5" />
        </button>

        {/* Generous gaps so the mouth tails that reach past each shape never crowd the next orb. */}
        <div data-voice-orbs-row className="flex items-center gap-7 max-sm:gap-4">
          {callDeskShown ? (
            <CallDeskOrb
              crowded={orbKeys.length > 1}
              expanded={shownKey === CALL_DESK_ORB_KEY}
              pinned={pinnedKey === CALL_DESK_ORB_KEY}
              onHoverIn={() => hoverIn(CALL_DESK_ORB_KEY)}
              onHoverOut={hoverOut}
              onClick={() => handleOrbClick(CALL_DESK_ORB_KEY)}
            />
          ) : null}
          {sessionOrder.map((key) => (
            <ThreadOrb
              key={key}
              threadKey={key}
              appearance={appearances[key] ?? { palette: "cyan", shape: "squircle" }}
              crowded={orbKeys.length > 1}
              expanded={shownKey === key}
              pinned={pinnedKey === key}
              onHoverIn={() => hoverIn(key)}
              onHoverOut={hoverOut}
              onClick={() => handleOrbClick(key)}
            />
          ))}
        </div>
      </div>

      {/* Outside the row so they never change its width: the orbs stay centred while dragging. */}
      <div className="absolute top-1/2 left-full ml-1 flex -translate-y-1/2 items-center gap-1">
        <button
          type="button"
          data-voice-orbs-controls
          aria-expanded={pinnedKey !== null}
          aria-label={pinnedKey !== null ? gt`Hide voice controls` : gt`Open voice controls`}
          onClick={() => (pinnedKey !== null ? close(pinnedKey) : pin(defaultCardKey))}
          className={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 ring-1 ring-border ring-inset transition-opacity group-hover/orbs:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-sm:opacity-70",
            pinnedKey !== null && "opacity-100 bg-accent/60 text-foreground",
          )}
        >
          <EllipsisIcon aria-hidden className="size-3.5" />
        </button>

        {canAddShownThread && shownThreadRef ? (
          <button
            type="button"
            data-voice-orbs-add
            aria-label={gt`Join voice on this thread`}
            onClick={() =>
              joinThread({
                threadRef: shownThreadRef,
                title: shownShell?.title ?? gt`Untitled thread`,
                focusMic: true,
              })
            }
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 ring-1 ring-border ring-inset transition-opacity group-hover/orbs:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-sm:opacity-70"
          >
            <PlusIcon aria-hidden className="size-3.5" />
          </button>
        ) : null}

        {moved ? (
          <button
            type="button"
            data-voice-orbs-reset
            aria-label={gt`Put voice orbs back above the composer`}
            onClick={goHome}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity group-hover/orbs:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:opacity-70"
          >
            <RotateCcwIcon aria-hidden className="size-3" />
          </button>
        ) : null}
      </div>

      <VoiceSubtitle left={edgeClampedLeft(SUBTITLE_WIDTH, offset.x)} />
    </div>
  );
}

interface OrbButtonProps {
  /** Another orb is on screen, so the one holding the mic gets a ring. */
  readonly crowded: boolean;
  readonly expanded: boolean;
  readonly pinned: boolean;
  readonly onHoverIn: () => void;
  readonly onHoverOut: () => void;
  readonly onClick: () => void;
}

function OrbButton(
  props: OrbButtonProps & {
    readonly orbKey: string;
    readonly label: string;
    readonly micMuted?: boolean | undefined;
    readonly children: ReactNode;
  },
) {
  return (
    <button
      type="button"
      data-voice-orb-button={props.orbKey}
      data-call-desk={props.orbKey === CALL_DESK_ORB_KEY ? "orb" : undefined}
      data-orb-pinned={props.pinned ? "true" : "false"}
      data-orb-mic-muted={props.micMuted ? "true" : undefined}
      aria-label={props.label}
      aria-expanded={props.expanded}
      aria-pressed={props.micMuted}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") props.onHoverIn();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") props.onHoverOut();
      }}
      onClick={props.onClick}
      className="relative inline-flex cursor-pointer items-center justify-center rounded-full transition-transform duration-200 hover:scale-105 active:scale-95 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
    >
      {props.children}
    </button>
  );
}

/** True while `value` is true and for `holdMs` after it last was. */
function useHeldTrue(value: boolean, holdMs: number): boolean {
  const [held, setHeld] = useState(false);
  const [previous, setPrevious] = useState(value);
  if (previous !== value) {
    setPrevious(value);
    if (!value) setHeld(true);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that ends the pause hold after the user stops talking
  useEffect(() => {
    if (!held || value) return;
    const timer = setTimeout(() => setHeld(false), holdMs);
    return () => clearTimeout(timer);
  }, [held, value, holdMs]);
  return value || held;
}

function CallDeskOrb(props: OrbButtonProps) {
  const gt = useGT();
  const phase = useCallDeskStore((s) => s.callPhase);
  const micMuted = useCallDeskStore((s) => s.micMuted);
  const speakerMuted = useCallDeskStore((s) => s.speakerMuted);
  const micLevel = useCallDeskStore((s) => s.micLevel);
  const speakerLevel = useCallDeskStore((s) => s.speakerLevel);
  const micTone = useCallDeskStore((s) => s.micTone);
  const speakerTone = useCallDeskStore((s) => s.speakerTone);
  const offline = useCallDeskStore((s) => s.serverStatus === "offline");
  const hasError = useCallDeskStore((s) => s.error !== null);
  const palette = useVoiceModeStore((s) => s.settings.callDeskOrbPalette);
  const shape = useVoiceModeStore((s) => s.settings.callDeskOrbShape);
  const status = useCallDeskStatusLabel();
  const talking = phase === "listening" && !micMuted && micLevel >= ORB_TALKING_LEVEL;
  const talkedRecently = useHeldTrue(talking, PAUSE_HOLD_MS);
  const view = callDeskOrbView({
    phase,
    micMuted,
    speakerMuted,
    micLevel,
    talkedRecently,
    offline,
    hasError,
  });
  return (
    <OrbButton
      {...props}
      orbKey={CALL_DESK_ORB_KEY}
      micMuted={isCallLive(phase) ? micMuted : undefined}
      label={gt`Call Desk: ${{ status }}`}
    >
      <VoiceOrbGlyph
        palette={palette}
        shape={shape}
        state={view.state}
        badge={view.badge}
        level={phase === "speaking" ? speakerLevel : micLevel}
        tone={phase === "speaking" ? speakerTone : micTone}
        highlighted={props.crowded && isCallLive(phase) && !micMuted}
      />
    </OrbButton>
  );
}

function ThreadOrb(
  props: OrbButtonProps & { readonly threadKey: string; readonly appearance: VoiceOrbAppearance },
) {
  const gt = useGT();
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const micTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const micPhase = useVoiceModeStore((s) => s.micPhase);
  const micLevel = useVoiceModeStore((s) => s.micLevel);
  const micError = useVoiceModeStore((s) => s.micError);
  const speaking = useVoiceModeStore((s) => s.speakingThreadKey === props.threadKey);
  const whisper = useVoiceModeStore((s) => s.speakingKind === "whisper");
  const speakingLevel = useVoiceModeStore((s) => s.speakingLevel);
  const speakingTone = useVoiceModeStore((s) => s.speakingTone);
  const micTone = useVoiceModeStore((s) => s.micTone);
  const status = useThreadVoiceStatusLabel(props.threadKey);
  if (!session) return null;
  const view = threadOrbView({
    speaking,
    whisper,
    threadMuted: session.muted,
    speakerMuted,
    micTarget,
    micMuted,
    micPhase,
    pttActive,
    micLevel,
    phase: session.phase,
    hasError: Boolean(session.lastError || (micTarget && !micMuted && micError)),
  });
  return (
    <OrbButton
      {...props}
      orbKey={props.threadKey}
      micMuted={micMuted}
      label={gt`${{ title: session.title }} voice: ${{ status }}`}
    >
      <VoiceOrbGlyph
        palette={props.appearance.palette}
        shape={props.appearance.shape}
        state={view.state}
        badge={view.badge}
        level={speaking ? speakingLevel : micTarget ? micLevel : 0}
        tone={speaking ? speakingTone : micTarget ? micTone : ORB_NEUTRAL_TONE}
        highlighted={props.crowded && micTarget && !micMuted}
      />
    </OrbButton>
  );
}

type SubtitleKind = "speaking" | "whisper" | "live" | "status" | "error";

function useVoiceSubtitle(): {
  readonly kind: SubtitleKind;
  readonly text: string;
  readonly tentative?: string;
} | null {
  const gt = useGT();
  const speakingThreadKey = useVoiceModeStore((s) => s.speakingThreadKey);
  const speakingKind = useVoiceModeStore((s) => s.speakingKind);
  const speakingCaption = useVoiceModeStore((s) => s.speakingCaption);
  const micPhase = useVoiceModeStore((s) => s.micPhase);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const micError = useVoiceModeStore((s) => s.micError);
  const liveTranscript = useVoiceModeStore((s) => s.liveTranscript);
  const liveTranscriptTentative = useVoiceModeStore((s) => s.liveTranscriptTentative);
  const hasSessions = useVoiceModeStore((s) => s.sessionOrder.length > 0);
  const stitchPending = useVoiceModeStore((s) => s.stitchPending);
  const threadWorking = useVoiceModeStore((s) =>
    s.sessionOrder.some((key) => s.sessions[key]?.phase === "thinking")
      ? "thinking"
      : s.sessionOrder.some((key) => s.sessions[key]?.phase === "sending")
        ? "sending"
        : null,
  );
  const threadError = useVoiceModeStore(
    (s) =>
      s.sessionOrder.map((key) => s.sessions[key]?.lastError).find((error) => Boolean(error)) ??
      null,
  );
  const deskPhase = useCallDeskStore((s) => s.callPhase);
  const deskError = useCallDeskStore((s) => s.error);
  const deskLast = useCallDeskStore((s) => s.transcript.at(-1) ?? null);
  const deskLastAgent = useCallDeskStore(
    (s) => s.transcript.findLast((line) => line.kind === "agent")?.text ?? null,
  );

  // A real spoken reply wins over a whisper of the agent's thinking.
  const threadCaption = speakingThreadKey !== null && speakingCaption ? speakingCaption : null;
  if (threadCaption && speakingKind !== "whisper") {
    return { kind: "speaking", text: rollingTail(threadCaption) };
  }
  if (deskPhase === "speaking" && deskLastAgent) {
    return { kind: "speaking", text: rollingTail(deskLastAgent) };
  }
  if (threadCaption) return { kind: "whisper", text: rollingTail(threadCaption) };
  const liveWords = Boolean(liveTranscript.trim() || liveTranscriptTentative.trim());
  if (
    hasSessions &&
    liveWords &&
    (micPhase === "speech-detected" || micPhase === "processing" || pttActive || stitchPending)
  ) {
    return {
      kind: "live",
      text: rollingTail(liveTranscript, 110),
      tentative: rollingTail(liveTranscriptTentative, 60),
    };
  }
  // A pause mid-thought: the clip waits a moment in case the user keeps talking.
  if (hasSessions && stitchPending) return { kind: "status", text: gt`Holding pause…` };
  if (deskPhase === "connecting") return { kind: "status", text: gt`Connecting…` };
  if (deskPhase === "thinking") {
    const toolBusy =
      deskLast?.kind === "tool" && deskLast.text.endsWith("…") ? deskLast.text : null;
    return { kind: "status", text: toolBusy ?? gt`Working on it…` };
  }
  if (hasSessions && micPhase === "processing") return { kind: "status", text: gt`Sending…` };
  if (threadWorking === "sending") return { kind: "status", text: gt`Sending…` };
  if (threadWorking === "thinking") return { kind: "status", text: gt`Working on it…` };
  const error = (hasSessions ? micError : null) || threadError || deskError;
  if (error) return { kind: "error", text: rollingTail(error, 90) };
  return null;
}

/** The single line under the orbs: rolling, edge-faded speech, or a quiet status. */
function VoiceSubtitle(props: { readonly left: string }) {
  const subtitle = useVoiceSubtitle();
  if (!subtitle) return null;
  const rolling =
    subtitle.kind === "speaking" || subtitle.kind === "whisper" || subtitle.kind === "live";
  return (
    <p
      data-voice-subtitle={subtitle.kind}
      data-voice-whisper={subtitle.kind === "whisper" ? "true" : undefined}
      data-voice-live-transcript={subtitle.kind === "live" ? "true" : undefined}
      style={{ left: props.left }}
      className={cn(
        "pointer-events-none absolute top-full mt-1 flex w-[min(28rem,calc(100vw-2rem))] flex-row-reverse overflow-hidden text-sm leading-6",
        rolling &&
          "[mask-image:linear-gradient(90deg,transparent,black_12%,black_88%,transparent)]",
      )}
    >
      <span
        className={cn(
          "mx-auto shrink-0 rounded-full bg-background/55 px-3 whitespace-nowrap backdrop-blur-sm",
          subtitle.kind === "speaking" && "text-foreground",
          subtitle.kind === "whisper" && "text-muted-foreground italic",
          subtitle.kind === "live" && "text-foreground",
          subtitle.kind === "status" && "text-muted-foreground",
          subtitle.kind === "error" && "text-destructive",
        )}
      >
        {subtitle.text}
        {subtitle.tentative ? (
          <>
            {subtitle.text ? " " : null}
            <span className="text-muted-foreground italic">{subtitle.tentative}</span>
          </>
        ) : null}
      </span>
    </p>
  );
}
