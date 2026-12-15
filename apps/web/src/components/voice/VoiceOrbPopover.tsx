// Fork-only: the frosted card that rises from a Voice Orb on hover (or stays when pinned),
// plus the Thread Voice card it shows for a thread's orb.
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CrosshairIcon,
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
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { voiceNarrationQueue } from "../../voice-mode/voiceNarrationQueue";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useThreadVoiceStatusLabel } from "./ThreadVoiceCallButton";
import { VoiceSettingsPopover } from "./VoiceSettingsPopover";

/** Width every orb card shares; also used to keep the card on screen. */
export const ORB_CARD_WIDTH = "min(23rem, calc(100vw - 1rem))";

export function VoiceOrbPopover(props: {
  readonly orbKey: string;
  readonly label: string;
  readonly placement: "above" | "below";
  readonly left: string;
  readonly maxHeightPx: number | null;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  /** Any press inside a hovered card pins it, so typing or a nested menu never drops it. */
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section
      role="region"
      aria-label={props.label}
      data-voice-orb-popover={props.orbKey}
      data-placement={props.placement}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") props.onPointerEnter();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") props.onPointerLeave();
      }}
      onPointerDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-orb-card-action]"))
          return;
        props.onPress();
      }}
      style={{
        left: props.left,
        ...(props.maxHeightPx === null ? {} : { maxHeight: `${props.maxHeightPx}px` }),
      }}
      className={cn(
        "absolute z-10 flex max-h-[min(36rem,calc(100dvh-16rem))] w-[min(23rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-2xl bg-popover/95 text-popover-foreground shadow-xl ring-1 ring-border backdrop-blur-md",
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
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const sessionCount = useVoiceModeStore((s) => s.sessionOrder.length);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const captureMode = useVoiceModeStore((s) => s.settings.captureMode);
  const micPhase = useVoiceModeStore((s) => s.micPhase);
  const micError = useVoiceModeStore((s) => s.micError);
  const liveTranscript = useVoiceModeStore((s) => s.liveTranscript);
  const liveTranscriptTentative = useVoiceModeStore((s) => s.liveTranscriptTentative);
  const speakingHere = useVoiceModeStore((s) => s.speakingThreadKey === props.threadKey);
  const speakingKind = useVoiceModeStore((s) => s.speakingKind);
  const speakingCaption = useVoiceModeStore((s) => s.speakingCaption);
  const effectiveTtsLabel = useVoiceModeStore((s) => s.effectiveTtsLabel);
  const statusLabel = useThreadVoiceStatusLabel(props.threadKey);
  const toggleThreadMic = useVoiceModeStore((s) => s.toggleThreadMic);
  const toggleSpeakerMuted = useVoiceModeStore((s) => s.toggleSpeakerMuted);
  const setPttActive = useVoiceModeStore((s) => s.setPttActive);
  const setMicTarget = useVoiceModeStore((s) => s.setMicTarget);
  const leaveThread = useVoiceModeStore((s) => s.leaveThread);
  const leaveAll = useVoiceModeStore((s) => s.leaveAll);
  if (!session) return null;

  const whispering = speakingHere && speakingKind === "whisper";
  const liveWords = isMicTarget && Boolean(liveTranscript.trim() || liveTranscriptTentative.trim());
  const capturing = isMicTarget && (micPhase === "speech-detected" || pttActive);
  const errorText = (isMicTarget ? micError : null) || session.lastError;
  // This call's own mic: only the mic target hears the user.
  const micOff = !isMicTarget || micMuted;

  return (
    <>
      <OrbCardHeader
        title={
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
        }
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
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="xs-pill"
              variant={micOff ? "destructive" : "secondary"}
              data-voice-mic-mute
              aria-pressed={micOff}
              aria-label={micOff ? gt`Unmute microphone (Alt+M)` : gt`Mute microphone (Alt+M)`}
              onClick={() => toggleThreadMic(props.threadKey)}
            />
          }
          label={micOff ? gt`Unmute mic (Alt+M)` : gt`Mute mic (Alt+M)`}
        >
          {micOff ? (
            <MicOffIcon aria-hidden className="size-3.5" />
          ) : (
            <MicIcon aria-hidden className="size-3.5" />
          )}
          <span>{micOff ? gt`Mic off` : gt`Mic`}</span>
        </SharedTooltipTrigger>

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

        {sessionCount > 1 && !isMicTarget ? (
          <Button
            type="button"
            size="xs-pill"
            variant="outline"
            data-voice-focus-mic
            onClick={() => setMicTarget(props.threadKey)}
          >
            <CrosshairIcon aria-hidden className="size-3.5" />
            {gt`Focus mic`}
          </Button>
        ) : null}

        {captureMode === "push-to-talk" && !micMuted && isMicTarget ? (
          <Button
            type="button"
            size="xs-pill"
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
        ) : null}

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

        <span className="ml-auto flex min-w-0 items-center gap-0.5">
          {effectiveTtsLabel ? (
            <span className="mr-1 max-w-20 truncate text-3xs text-muted-foreground max-sm:hidden">
              {effectiveTtsLabel}
            </span>
          ) : null}
          <VoiceSettingsPopover
            environmentId={session.threadRef.environmentId}
            activeThreadKey={session.threadKey}
            activeThreadTitle={session.title}
            directAudioSupported={session.directAudioSupported}
            directAudioLabel={session.inputRouteLabel}
          />
          <Button
            type="button"
            size="xs-pill"
            variant="ghost-destructive"
            data-voice-leave
            aria-label={gt`Leave voice on ${{ title: session.title }}`}
            onClick={() => leaveThread(props.threadKey)}
          >
            <PhoneOffIcon aria-hidden className="size-3.5" />
            {gt`Leave`}
          </Button>
          {sessionCount > 1 ? (
            <Button
              type="button"
              size="xs-pill"
              variant="ghost-destructive"
              data-voice-leave-all
              aria-label={gt`End voice mode`}
              onClick={() => {
                voiceNarrationQueue.stopAll();
                leaveAll();
              }}
            >
              {gt`Leave all`}
            </Button>
          ) : null}
        </span>
      </div>
    </>
  );
}
