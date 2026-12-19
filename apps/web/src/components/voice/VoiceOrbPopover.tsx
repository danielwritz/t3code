// Fork-only: the frosted card that rises from a Voice Orb. Hover shows a small card (name, Mute, Hang up);
// the … button pins the full Thread Voice card with speaker, settings and Hang up all.
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowRightLeftIcon,
  CornerUpLeftIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  PinIcon,
  PinOffIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { moveVoiceCall, type VoiceCallTarget } from "../../voice-mode/voiceCallIntents";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { voiceNarrationQueue } from "../../voice-mode/voiceNarrationQueue";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useThreadVoiceStatusLabel } from "./ThreadVoiceCallButton";
import { RecordingCardLine } from "./VoiceRecordingMark";
import { AssistantDebuggerPanel } from "./AssistantDebuggerPanel";
import {
  assistantDebuggerPopoutSupported,
  openAssistantDebuggerWindow,
  setAssistantDebuggerInline,
  useAssistantDebuggerStore,
} from "./assistantDebuggerWindow";
import { VoiceSettingsPopover } from "./VoiceSettingsPopover";
import { VoiceSpeakerDot } from "./VoiceSpeakerDot";
import type {
  ScreenSightV2ControlAction,
  ScreenSightV2ControlResponse,
  ScreenSightV2DebugResponse,
} from "../../voice-mode/screenSight/screenSightBridge";

/** Card widths; also used to keep the card on screen. */
export const ORB_CARD_WIDTH = "min(23rem, calc(100vw - 1rem))";
export const ORB_MINI_CARD_WIDTH = "min(15rem, calc(100vw - 1rem))";

export function VoiceOrbPopover(props: {
  readonly orbKey: string;
  readonly label: string;
  readonly placement: "above" | "below";
  readonly left: string;
  readonly maxHeightPx: number | null;
  readonly mini: boolean;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  /** Any press inside a hovered full card pins it, so typing or a nested menu never drops it. */
  readonly onPress?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section
      role="region"
      aria-label={props.label}
      data-voice-orb-popover={props.orbKey}
      data-placement={props.placement}
      data-voice-card-size={props.mini ? "mini" : "full"}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") props.onPointerEnter();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") props.onPointerLeave();
      }}
      onPointerDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-orb-card-action]"))
          return;
        props.onPress?.();
      }}
      style={{
        left: props.left,
        width: props.mini ? ORB_MINI_CARD_WIDTH : ORB_CARD_WIDTH,
        ...(props.maxHeightPx === null ? {} : { maxHeight: `${props.maxHeightPx}px` }),
      }}
      className={cn(
        "absolute z-10 flex max-h-[min(36rem,calc(100dvh-16rem))] flex-col overflow-hidden rounded-2xl bg-popover/95 text-popover-foreground shadow-xl ring-1 ring-border backdrop-blur-md",
        props.placement === "above" ? "bottom-full mb-2" : "top-full mt-10",
      )}
    >
      {props.children}
    </section>
  );
}

function OrbCardHeader(props: {
  readonly title: ReactNode;
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <header className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2">
      <div className="flex min-w-0 shrink items-center">{props.title}</div>
      {props.children}
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              data-orb-card-action="pin"
              aria-pressed={props.pinned}
              aria-label={props.pinned ? gt`Unpin card` : gt`Pin card open`}
              onClick={props.onTogglePin}
            />
          }
          label={props.pinned ? gt`Unpin` : gt`Pin open`}
        >
          {props.pinned ? <PinOffIcon /> : <PinIcon />}
        </SharedTooltipTrigger>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          data-orb-card-action="close"
          aria-label={props.closeLabel}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </span>
    </header>
  );
}

export function ThreadVoiceCard(props: {
  readonly threadKey: string;
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
  readonly onClose: () => void;
  /** The thread on screen, when it has no call: this call can move there. */
  readonly moveHere: VoiceCallTarget | null;
  /** The Everything thread, when it has no call. */
  readonly backToEverything: VoiceCallTarget | null;
  readonly onMoved: (threadKey: string) => void;
  readonly screenSightControl?: (
    action: ScreenSightV2ControlAction,
  ) => Promise<ScreenSightV2ControlResponse | null>;
  readonly screenSightDebug?: () => Promise<ScreenSightV2DebugResponse | null>;
}) {
  const gt = useGT();
  const debuggerInline = useAssistantDebuggerStore((s) => s.inline);
  const debuggerWindowed = useAssistantDebuggerStore((s) => s.popout !== null);
  const debuggerTriggerRef = useRef<HTMLButtonElement>(null);
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const sessionCount = useVoiceModeStore((s) => s.sessionOrder.length);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const micPhase = useVoiceModeStore((s) => s.micPhase);
  const micError = useVoiceModeStore((s) => s.micError);
  const liveTranscript = useVoiceModeStore((s) => s.liveTranscript);
  const liveTranscriptTentative = useVoiceModeStore((s) => s.liveTranscriptTentative);
  const speakingHere = useVoiceModeStore((s) => s.speakingThreadKey === props.threadKey);
  const speakingKind = useVoiceModeStore((s) => s.speakingKind);
  const speakingCaption = useVoiceModeStore((s) => s.speakingCaption);
  const effectiveTtsLabel = useVoiceModeStore((s) => s.effectiveTtsLabel);
  const statusLabel = useThreadVoiceStatusLabel(props.threadKey);
  const toggleSpeakerMuted = useVoiceModeStore((s) => s.toggleSpeakerMuted);
  const leaveAll = useVoiceModeStore((s) => s.leaveAll);
  if (!session) return null;

  const { moveHere, backToEverything } = props;
  const moveTo = (target: VoiceCallTarget) => {
    const movedKey = moveVoiceCall(props.threadKey, target);
    if (movedKey) props.onMoved(movedKey);
  };
  const whispering = speakingHere && speakingKind === "whisper";
  const liveWords = isMicTarget && Boolean(liveTranscript.trim() || liveTranscriptTentative.trim());
  const capturing = isMicTarget && (micPhase === "speech-detected" || pttActive);
  const errorText = (isMicTarget ? micError : null) || session.lastError;
  const popOutDebugger = () => openAssistantDebuggerWindow(gt`Assistant debugger`);
  // Its own window first, so it stays out of the way; inside the card when no window can open.
  const pressDebugger = () => {
    if (debuggerWindowed) void popOutDebugger();
    else if (debuggerInline) setAssistantDebuggerInline(false);
    else if (!assistantDebuggerPopoutSupported()) setAssistantDebuggerInline(true);
    else {
      void popOutDebugger().then((opened) => {
        if (!opened) setAssistantDebuggerInline(true);
      });
    }
  };

  return (
    <>
      <OrbCardHeader
        title={<CallTitleButton threadKey={props.threadKey} />}
        pinned={props.pinned}
        onTogglePin={props.onTogglePin}
        closeLabel={gt`Close voice card`}
        onClose={props.onClose}
      >
        <Badge
          data-voice-status
          variant={errorText ? "error" : session.phase === "needs-input" ? "warning" : "success"}
          className="shrink-0"
        >
          {statusLabel}
        </Badge>
        {session.inputRouteLabel ? (
          <Badge variant="outline" className="max-w-28 shrink-0">
            <span className="truncate">{session.inputRouteLabel}</span>
          </Badge>
        ) : null}
      </OrbCardHeader>
      <RecordingCardLine threadKey={props.threadKey} />

      <div className="px-4 pb-2 text-xs leading-snug">
        {speakingHere && speakingCaption ? (
          <p
            data-voice-caption
            data-voice-whisper={whispering ? "true" : undefined}
            className={cn(
              "line-clamp-3",
              whispering ? "italic text-muted-foreground" : "text-foreground",
            )}
          >
            {speakingCaption}
          </p>
        ) : capturing || liveWords ? (
          <p data-voice-caption data-voice-live-transcript className="line-clamp-3 text-foreground">
            {liveWords ? (
              <>
                {liveTranscript}
                {liveTranscript && liveTranscriptTentative ? " " : null}
                <span className="italic text-muted-foreground">{liveTranscriptTentative}</span>
              </>
            ) : (
              <span className="text-muted-foreground">{gt`Listening…`}</span>
            )}
          </p>
        ) : errorText ? (
          <p data-voice-caption className="line-clamp-3 text-destructive">
            {errorText}
          </p>
        ) : session.lastCaption ? (
          <p data-voice-caption className="line-clamp-2 text-muted-foreground">
            {session.lastCaption}
          </p>
        ) : (
          <p className="text-muted-foreground">
            {isMicTarget
              ? gt`Talk any time. It sends when you pause.`
              : gt`Watching. Replies are read aloud.`}
          </p>
        )}
        <SpeakerLine threadKey={props.threadKey} />
        {session.fastUsage ? (
          <p data-voice-fast-usage className="mt-1 text-muted-foreground tabular-nums">
            {session.fastUsage.costUsd === null
              ? gt`Fast replies: ${{ turns: session.fastUsage.turns }} · ${{ tokens: formatTokens(session.fastUsage.inputTokens + session.fastUsage.outputTokens) }} tokens`
              : gt`Fast replies: ${{ turns: session.fastUsage.turns }} · ${{ tokens: formatTokens(session.fastUsage.inputTokens + session.fastUsage.outputTokens) }} tokens · about ${{ cost: formatUsd(session.fastUsage.costUsd) }} at API prices`}
          </p>
        ) : null}
        {session.fastUsage && session.fastUsage.coldTurns > 0 ? (
          <p data-voice-fast-cold className="text-muted-foreground tabular-nums">
            {gt`Slower replies while the model started: ${{ count: session.fastUsage.coldTurns }}`}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2">
        <MicToggleButton threadKey={props.threadKey} size="xs-pill" />

        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant={speakerMuted ? "destructive" : "ghost"}
              data-voice-speaker-mute
              aria-pressed={speakerMuted}
              aria-label={
                speakerMuted
                  ? gt`Unmute voice audio (Alt+Shift+M)`
                  : gt`Mute voice audio (Alt+Shift+M)`
              }
              onClick={toggleSpeakerMuted}
            />
          }
          label={speakerMuted ? gt`Unmute voice output` : gt`Mute voice output`}
        >
          {speakerMuted ? (
            <VolumeXIcon aria-hidden className="size-3.5" />
          ) : (
            <Volume2Icon aria-hidden className="size-3.5" />
          )}
        </SharedTooltipTrigger>

        <PushToTalkButton threadKey={props.threadKey} size="xs-pill" />

        {speakingHere ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                data-voice-stop-speaking
                aria-label={gt`Stop speaking (Esc)`}
                onClick={() => voiceNarrationQueue.stopAll()}
              />
            }
            label={gt`Stop speaking (Esc)`}
          >
            <SquareIcon aria-hidden className="size-3 fill-current" />
          </SharedTooltipTrigger>
        ) : null}

        {moveHere ? (
          <Button
            type="button"
            size="xs-pill"
            variant="outline"
            data-voice-move-here
            onClick={() => moveTo(moveHere)}
          >
            <ArrowRightLeftIcon aria-hidden className="size-3.5" />
            {gt`Move call here`}
          </Button>
        ) : null}

        {backToEverything ? (
          <Button
            type="button"
            size="xs-pill"
            variant="outline"
            data-voice-back-to-everything
            onClick={() => moveTo(backToEverything)}
          >
            <CornerUpLeftIcon aria-hidden className="size-3.5" />
            {gt`Back to Everything`}
          </Button>
        ) : null}

        <span className="ml-auto flex min-w-0 items-center gap-0.5">
          {effectiveTtsLabel ? (
            <span className="mr-1 max-w-20 truncate text-3xs text-muted-foreground max-sm:hidden">
              {effectiveTtsLabel}
            </span>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                ref={debuggerTriggerRef}
                type="button"
                size="icon-xs"
                variant={debuggerInline || debuggerWindowed ? "secondary" : "ghost"}
                data-assistant-debugger-trigger={
                  debuggerWindowed ? "window" : debuggerInline ? "inline" : "closed"
                }
                aria-expanded={debuggerInline}
                aria-label={gt`Assistant debugger`}
                onClick={pressDebugger}
              />
            }
            label={gt`Assistant debugger`}
          >
            <ActivityIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
          <VoiceSettingsPopover
            environmentId={session.threadRef.environmentId}
            activeThreadKey={session.threadKey}
            activeThreadTitle={session.title}
            directAudioSupported={session.directAudioSupported}
            directAudioLabel={session.inputRouteLabel}
          />
          <HangUpButton
            threadKey={props.threadKey}
            title={session.title}
            size="xs-pill"
            variant="ghost-destructive"
          />
          {sessionCount > 1 ? (
            <Button
              type="button"
              size="xs-pill"
              variant="ghost-destructive"
              data-voice-leave-all
              aria-label={gt`Hang up all calls`}
              onClick={() => {
                voiceNarrationQueue.stopAll();
                leaveAll();
              }}
            >
              {gt`Hang up all`}
            </Button>
          ) : null}
        </span>
      </div>
      {debuggerInline && !debuggerWindowed ? (
        <AssistantDebuggerPanel
          onClose={() => {
            setAssistantDebuggerInline(false);
            debuggerTriggerRef.current?.focus();
          }}
          {...(assistantDebuggerPopoutSupported() ? { onPopOut: () => void popOutDebugger() } : {})}
          {...(props.screenSightDebug ? { fetchDebug: props.screenSightDebug } : {})}
          {...(props.screenSightControl ? { sendControl: props.screenSightControl } : {})}
        />
      ) : null}
    </>
  );
}

/** The small card a hovered orb raises: the call's name, Mute or Unmute, and Hang up. */
export function ThreadVoiceMiniCard(props: { readonly threadKey: string }) {
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const micError = useVoiceModeStore((s) => s.micError);
  if (!session) return null;
  const errorText = (isMicTarget ? micError : null) || session.lastError;
  return (
    <div className="flex flex-col gap-2 p-3">
      <CallTitleButton threadKey={props.threadKey} />
      {errorText ? (
        <p data-voice-caption className="line-clamp-3 text-xs leading-snug text-destructive">
          {errorText}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <MicToggleButton threadKey={props.threadKey} size="sm" />
        <HangUpButton
          threadKey={props.threadKey}
          title={session.title}
          size="sm"
          variant="destructive-outline"
        />
      </div>
      <PushToTalkButton threadKey={props.threadKey} size="sm" />
    </div>
  );
}

/**
 * One line naming who has the user's words: the fast helper or the thread, by its title, while it
 * thinks and speaks, and whether the words stayed in the call or were passed on.
 */
function SpeakerLine(props: { readonly threadKey: string }) {
  const gt = useGT();
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const speakingHere = useVoiceModeStore(
    (s) => s.speakingThreadKey === props.threadKey && s.speakingKind === "reply",
  );
  const helperSpeaking = useVoiceModeStore((s) => s.speakingHelper);
  const handled = session?.wordsHandled;
  if (!session || !handled) return null;
  const busy = session.phase === "sending" || session.phase === "thinking";
  const failed = handled.to === "thread" && handled.fastFailed;

  let line: {
    readonly helper: boolean;
    readonly doing: string;
    readonly before?: string;
    readonly after?: string;
  };
  if (speakingHere && helperSpeaking) {
    line = { helper: true, doing: gt`is speaking` };
  } else if (speakingHere) {
    line = { helper: false, doing: gt`is speaking` };
  } else if (handled.to === "helper") {
    if (!busy) return null;
    line = { helper: true, doing: gt`is thinking…` };
  } else if (handled.to === "call") {
    line = { helper: true, doing: gt`answered`, after: gt`stayed in the call` };
  } else if (failed) {
    // The failure leads, so a narrow card cuts the least useful words.
    line = {
      helper: false,
      before: gt`Could not answer`,
      doing: busy ? gt`is thinking…` : gt`has your words`,
    };
  } else {
    line = {
      helper: false,
      doing: busy ? gt`is thinking…` : gt`has your words`,
      after: gt`passed on`,
    };
  }

  return (
    <p
      data-voice-speaker-line
      data-voice-speaker={line.helper ? "helper" : "thread"}
      data-voice-words-handled={handled.to}
      className="mt-1 flex min-w-0 items-center gap-1.5 text-muted-foreground"
    >
      <VoiceSpeakerDot helper={line.helper} />
      <span className="truncate">
        {line.before ? `${line.before} · ` : null}
        <span className="font-medium text-foreground">
          {line.helper ? gt`Fast helper` : session.title}
        </span>{" "}
        {line.doing}
        {line.after ? ` · ${line.after}` : null}
      </span>
    </p>
  );
}

function CallTitleButton(props: { readonly threadKey: string }) {
  const navigate = useNavigate();
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  if (!session) return null;
  return (
    <button
      type="button"
      data-voice-card-title
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(session.threadRef),
        })
      }
      className="min-w-0 cursor-pointer truncate text-left text-sm font-semibold hover:underline focus-visible:underline focus-visible:outline-hidden"
    >
      {session.title}
    </button>
  );
}

/** This call's own mic. Unmuting a call that does not hold the mic moves the mic to it. */
function MicToggleButton(props: { readonly threadKey: string; readonly size: "sm" | "xs-pill" }) {
  const gt = useGT();
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const toggleThreadMic = useVoiceModeStore((s) => s.toggleThreadMic);
  const micOff = !isMicTarget || micMuted;
  // Alt+M acts on the call that holds the mic, so only that call shows it.
  const label = isMicTarget
    ? micOff
      ? gt`Unmute microphone (Alt+M)`
      : gt`Mute microphone (Alt+M)`
    : gt`Unmute microphone`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size={props.size}
          variant="secondary"
          data-voice-mic-mute
          aria-pressed={micOff}
          aria-label={label}
          onClick={() => toggleThreadMic(props.threadKey)}
        />
      }
      label={
        isMicTarget ? (micOff ? gt`Unmute mic (Alt+M)` : gt`Mute mic (Alt+M)`) : gt`Unmute mic`
      }
    >
      {micOff ? (
        <MicOffIcon aria-hidden className="size-3.5 text-destructive" />
      ) : (
        <MicIcon aria-hidden className="size-3.5" />
      )}
      <span>{micOff ? gt`Unmute` : gt`Mute`}</span>
    </SharedTooltipTrigger>
  );
}

function HangUpButton(props: {
  readonly threadKey: string;
  readonly title: string;
  readonly size: "sm" | "xs-pill";
  readonly variant: "destructive-outline" | "ghost-destructive";
}) {
  const gt = useGT();
  const leaveThread = useVoiceModeStore((s) => s.leaveThread);
  return (
    <Button
      type="button"
      size={props.size}
      variant={props.variant}
      data-voice-leave
      aria-label={gt`Hang up ${{ title: props.title }}`}
      onClick={() => leaveThread(props.threadKey)}
    >
      <PhoneOffIcon aria-hidden className="size-3.5" />
      {gt`Hang up`}
    </Button>
  );
}

function PushToTalkButton(props: { readonly threadKey: string; readonly size: "sm" | "xs-pill" }) {
  const gt = useGT();
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const captureMode = useVoiceModeStore((s) => s.settings.captureMode);
  const setPttActive = useVoiceModeStore((s) => s.setPttActive);
  if (captureMode !== "push-to-talk" || micMuted || !isMicTarget) return null;
  return (
    <Button
      type="button"
      size={props.size}
      variant={pttActive ? "default" : "outline"}
      data-voice-ptt
      onPointerDown={() => setPttActive(true)}
      onPointerUp={() => setPttActive(false)}
      onPointerLeave={() => {
        if (pttActive) setPttActive(false);
      }}
      onPointerCancel={() => setPttActive(false)}
      className="select-none"
    >
      {pttActive ? gt`Release to send` : gt`Hold to talk`}
    </Button>
  );
}

const formatTokens = (count: number) =>
  count >= 1_000 ? `${(count / 1_000).toFixed(1)}k` : String(count);

const formatUsd = (usd: number) => (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);
