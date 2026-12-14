// Fork-only: persistent floating Voice Call Dock mounted at the root `_chat` layout.
// Shows live mic/speaker waveform, active voice thread chips (multiple concurrent calls),
// instant mic mute & speaker mute, barge-in stop, push-to-talk, and inline voice settings.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  Maximize2Icon,
  MicIcon,
  MicOffIcon,
  MinusIcon,
  PhoneOffIcon,
  PlusIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";

import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { cn } from "~/lib/utils";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { VoiceModeRuntime } from "../../voice-mode/VoiceModeRuntime";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { voiceNarrationQueue } from "../../voice-mode/voiceNarrationQueue";
import { VoiceWaveform } from "../chat/VoiceInputPill";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CallDeskDrawer } from "./CallDeskDrawer";
import { VoiceEqualizerGlyph } from "./VoiceEqualizerGlyph";
import { VoiceSettingsPopover } from "./VoiceSettingsPopover";

export function GlobalVoiceDock(props: { readonly hidden?: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { shownTarget } = useShownThreadRouteTarget();
  const shownThreadRef = shownTarget?.kind === "server" ? shownTarget.threadRef : null;
  const shownShell = useThreadShell(shownThreadRef);
  const shownThreadKey = shownThreadRef ? scopedThreadKey(shownThreadRef) : null;

  const sessionOrder = useVoiceModeStore((s) => s.sessionOrder);
  const sessions = useVoiceModeStore((s) => s.sessions);
  const micTargetKey = useVoiceModeStore((s) => s.micTargetKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const pttActive = useVoiceModeStore((s) => s.pttActive);
  const captureMode = useVoiceModeStore((s) => s.settings.captureMode);
  const micPhase = useVoiceModeStore((s) => s.micPhase);
  const micLevel = useVoiceModeStore((s) => s.micLevel);
  const micError = useVoiceModeStore((s) => s.micError);
  const liveTranscript = useVoiceModeStore((s) => s.liveTranscript);
  const liveTranscriptTentative = useVoiceModeStore((s) => s.liveTranscriptTentative);
  const speakingThreadKey = useVoiceModeStore((s) => s.speakingThreadKey);
  const speakingKind = useVoiceModeStore((s) => s.speakingKind);
  const speakingCaption = useVoiceModeStore((s) => s.speakingCaption);
  const speakingLevel = useVoiceModeStore((s) => s.speakingLevel);
  const effectiveTtsLabel = useVoiceModeStore((s) => s.effectiveTtsLabel);
  const dockCollapsed = useVoiceModeStore((s) => s.dockCollapsed);

  const joinThread = useVoiceModeStore((s) => s.joinThread);
  const leaveThread = useVoiceModeStore((s) => s.leaveThread);
  const leaveAll = useVoiceModeStore((s) => s.leaveAll);
  const setMicTarget = useVoiceModeStore((s) => s.setMicTarget);
  const toggleMicMuted = useVoiceModeStore((s) => s.toggleMicMuted);
  const toggleSpeakerMuted = useVoiceModeStore((s) => s.toggleSpeakerMuted);
  const setPttActive = useVoiceModeStore((s) => s.setPttActive);
  const toggleThreadMuted = useVoiceModeStore((s) => s.toggleThreadMuted);
  const setDockCollapsed = useVoiceModeStore((s) => s.setDockCollapsed);

  const activeSessions = sessionOrder
    .map((key) => sessions[key])
    .filter((session): session is NonNullable<typeof session> => session !== undefined);

  const micSession = micTargetKey ? sessions[micTargetKey] : activeSessions[0];
  const isSpeaking = speakingThreadKey !== null;
  const isWhispering = isSpeaking && speakingKind === "whisper";
  const activeLevel = isSpeaking ? speakingLevel : micMuted ? 0 : micLevel;

  const canAddShownThread =
    shownThreadRef !== null && shownThreadKey !== null && !(shownThreadKey in sessions);

  const statusText = isSpeaking
    ? isWhispering
      ? gt`Thinking aloud`
      : gt`Speaking`
    : micPhase === "error"
      ? gt`Mic error`
      : micPhase === "processing"
        ? gt`Sending`
        : micPhase === "speech-detected" || pttActive
          ? gt`Hearing you`
          : micMuted && speakerMuted
            ? gt`All muted`
            : micMuted
              ? gt`Mic muted`
              : speakerMuted
                ? gt`Audio muted`
                : captureMode === "push-to-talk"
                  ? gt`Hold to talk`
                  : gt`Listening`;

  const isLiveCapturing =
    micPhase === "speech-detected" ||
    pttActive ||
    (micPhase === "processing" && Boolean(liveTranscript.trim() || liveTranscriptTentative.trim()));

  const hasLiveWords = Boolean(liveTranscript.trim() || liveTranscriptTentative.trim());

  const caption =
    micError ||
    micSession?.lastError ||
    (isLiveCapturing ? null : speakingCaption || liveTranscript || micSession?.lastCaption || null);

  const isErrorCaption = Boolean(micError || micSession?.lastError);
  const isWhisperCaption = isWhispering && !isErrorCaption && Boolean(speakingCaption);

  return (
    <>
      <VoiceModeRuntime {...(props.hidden !== undefined ? { paused: props.hidden } : {})} />
      <CallDeskDrawer {...(props.hidden !== undefined ? { hidden: props.hidden } : {})} />
      {props.hidden || activeSessions.length === 0 ? null : dockCollapsed ? (
        <div
          data-voice-dock="collapsed"
          role="region"
          aria-label={gt`Voice mode`}
          className="fixed right-4 bottom-4 z-100 flex items-center gap-1.5 rounded-full bg-popover/95 px-2.5 py-1.5 shadow-lg ring-1 ring-border backdrop-blur-md max-sm:right-2 max-sm:bottom-32 [-webkit-app-region:no-drag]"
        >
          <span
            className={cn(
              "inline-flex size-5 items-center justify-center rounded-full",
              isSpeaking
                ? "bg-success/18 text-success-foreground"
                : micMuted
                  ? "bg-destructive/12 text-destructive"
                  : "bg-success/12 text-success-foreground",
            )}
          >
            {isSpeaking ? (
              <VoiceEqualizerGlyph active />
            ) : micMuted ? (
              <MicOffIcon aria-hidden className="size-3" />
            ) : (
              <AudioLinesIcon aria-hidden className="size-3" />
            )}
          </span>
          <span className="text-xs font-medium text-foreground">
            {activeSessions.length > 1
              ? gt`${{ count: activeSessions.length }} voice calls`
              : (micSession?.title ?? gt`Voice`)}
          </span>
          <div className="w-10">
            <VoiceWaveform level={activeLevel} />
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant={micMuted ? "destructive" : "ghost"}
            aria-label={micMuted ? gt`Unmute microphone` : gt`Mute microphone`}
            aria-pressed={micMuted}
            onClick={toggleMicMuted}
          >
            {micMuted ? <MicOffIcon className="size-3.5" /> : <MicIcon className="size-3.5" />}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Expand voice dock`}
            onClick={() => setDockCollapsed(false)}
          >
            <Maximize2Icon className="size-3.5" />
          </Button>
        </div>
      ) : (
        <section
          data-voice-dock="expanded"
          aria-label={gt`Live voice mode`}
          className="fixed right-3 bottom-3 z-100 flex w-[min(18.5rem,calc(100vw-1rem))] flex-col gap-2 rounded-2xl bg-popover/96 p-2.5 shadow-xl ring-1 ring-border backdrop-blur-md max-sm:inset-x-2 max-sm:right-2 max-sm:bottom-32 max-sm:w-auto [-webkit-app-region:no-drag]"
        >
          {/* Multi-thread active calls strip */}
          <div className="flex flex-wrap items-center gap-1" data-voice-thread-chips>
            {activeSessions.map((session) => {
              const targeted = session.threadKey === micTargetKey;
              const speaking = session.threadKey === speakingThreadKey;
              const threadMuted = session.muted || speakerMuted;
              return (
                <div
                  key={session.threadKey}
                  data-voice-thread-chip={session.threadKey}
                  data-voice-targeted={targeted ? "true" : "false"}
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pr-1 pl-2 text-2xs transition-colors ring-1 ring-inset",
                    targeted
                      ? "bg-success/12 text-foreground ring-success/35"
                      : "bg-muted/65 text-muted-foreground ring-border/70 hover:text-foreground",
                  )}
                >
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={() => {
                          setMicTarget(session.threadKey);
                          void navigate({
                            to: "/$environmentId/$threadId",
                            params: buildThreadRouteParams(session.threadRef),
                          });
                        }}
                        className="inline-flex min-w-0 max-w-36 cursor-pointer items-center gap-1 truncate text-left font-medium focus-visible:outline-hidden"
                      />
                    }
                    label={gt`Talk to ${{ title: session.title }}`}
                  >
                    {speaking ? (
                      <VoiceEqualizerGlyph active className="shrink-0 text-success-foreground" />
                    ) : threadMuted ? (
                      <VolumeXIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                    ) : (
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          targeted ? "bg-success" : "bg-info",
                        )}
                      />
                    )}
                    <span className="truncate">{session.title}</span>
                  </SharedTooltipTrigger>
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={
                          session.muted
                            ? gt`Unmute ${{ title: session.title }}`
                            : gt`Mute ${{ title: session.title }}`
                        }
                        aria-pressed={session.muted}
                        onClick={() => toggleThreadMuted(session.threadKey)}
                        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                      />
                    }
                    label={session.muted ? gt`Unmute thread` : gt`Mute thread`}
                  >
                    {session.muted ? (
                      <VolumeXIcon aria-hidden className="size-2.5 text-destructive" />
                    ) : (
                      <Volume2Icon aria-hidden className="size-2.5" />
                    )}
                  </SharedTooltipTrigger>
                  <button
                    type="button"
                    aria-label={gt`Leave voice on ${{ title: session.title }}`}
                    onClick={() => leaveThread(session.threadKey)}
                    className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  >
                    <XIcon aria-hidden className="size-2.5" />
                  </button>
                </div>
              );
            })}

            {canAddShownThread && shownThreadRef ? (
              <Button
                type="button"
                size="xs-pill"
                variant="ghost-muted"
                onClick={() =>
                  joinThread({
                    threadRef: shownThreadRef,
                    title: shownShell?.title ?? gt`Untitled thread`,
                    focusMic: true,
                  })
                }
              >
                <PlusIcon aria-hidden className="size-3" />
                {gt`Add current`}
              </Button>
            ) : null}
          </div>

          {/* Live status + waveform + route badges */}
          <div className="flex items-center gap-2 rounded-xl bg-muted/45 px-2.5 py-1.5">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                isSpeaking
                  ? "bg-success"
                  : micPhase === "error"
                    ? "bg-destructive"
                    : micPhase === "speech-detected" || pttActive
                      ? "animate-pulse bg-success"
                      : micMuted
                        ? "bg-destructive/75"
                        : "bg-success/75",
              )}
            />
            <span className="shrink-0 text-xs font-medium text-foreground" data-voice-status>
              {statusText}
            </span>
            <div className="min-w-0 flex-1">
              <VoiceWaveform level={activeLevel} />
            </div>
            {micSession?.inputRouteLabel ? (
              <Badge variant="outline" size="sm" className="max-w-28 shrink-0">
                <span className="truncate">{micSession.inputRouteLabel}</span>
              </Badge>
            ) : null}
          </div>

          {/* Live real-time transcript while speaking, or spoken caption / error */}
          {!isErrorCaption && isLiveCapturing ? (
            <p
              data-voice-caption
              data-voice-live-transcript
              className="line-clamp-3 px-1 text-xs leading-snug text-foreground"
            >
              {hasLiveWords ? (
                <>
                  {liveTranscript ? <span>{liveTranscript}</span> : null}
                  {liveTranscript && liveTranscriptTentative ? " " : null}
                  {liveTranscriptTentative ? (
                    <span className="italic text-muted-foreground">{liveTranscriptTentative}</span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted-foreground">{gt`Listening…`}</span>
              )}
            </p>
          ) : caption ? (
            <p
              data-voice-caption
              data-voice-whisper={isWhisperCaption ? "true" : undefined}
              className={cn(
                "line-clamp-2 px-1 text-xs leading-snug",
                isErrorCaption ? "text-destructive" : "text-muted-foreground",
                isWhisperCaption && "italic",
              )}
            >
              {caption}
            </p>
          ) : null}

          {/* Controls row */}
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="xs-pill"
                    variant={micMuted ? "destructive" : "secondary"}
                    data-voice-mic-mute
                    aria-pressed={micMuted}
                    aria-label={
                      micMuted ? gt`Unmute microphone (Alt+M)` : gt`Mute microphone (Alt+M)`
                    }
                    onClick={toggleMicMuted}
                  />
                }
                label={micMuted ? gt`Unmute mic (Alt+M)` : gt`Mute mic (Alt+M)`}
              >
                {micMuted ? (
                  <MicOffIcon aria-hidden className="size-3.5" />
                ) : (
                  <MicIcon aria-hidden className="size-3.5" />
                )}
                <span>{micMuted ? gt`Mic off` : gt`Mic`}</span>
              </SharedTooltipTrigger>

              {captureMode === "push-to-talk" && !micMuted ? (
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
                label={
                  speakerMuted
                    ? gt`Unmute voice output (Alt+Shift+M)`
                    : gt`Mute voice output (Alt+Shift+M)`
                }
              >
                {speakerMuted ? (
                  <VolumeXIcon aria-hidden className="size-3.5" />
                ) : (
                  <Volume2Icon aria-hidden className="size-3.5" />
                )}
              </SharedTooltipTrigger>

              {isSpeaking ? (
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
            </div>

            <div className="flex min-w-0 items-center gap-0.5">
              {effectiveTtsLabel ? (
                <span className="mr-1 max-w-24 truncate text-3xs text-muted-foreground max-sm:hidden">
                  {effectiveTtsLabel}
                </span>
              ) : null}
              {micSession ? (
                <VoiceSettingsPopover
                  environmentId={micSession.threadRef.environmentId}
                  activeThreadKey={micSession.threadKey}
                  activeThreadTitle={micSession.title}
                  directAudioSupported={micSession.directAudioSupported}
                  directAudioLabel={micSession.inputRouteLabel}
                />
              ) : null}

              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Minimize voice dock`}
                    onClick={() => setDockCollapsed(true)}
                  />
                }
                label={gt`Minimize`}
              >
                <MinusIcon aria-hidden className="size-3.5" />
              </SharedTooltipTrigger>

              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-destructive"
                    data-voice-leave-all
                    aria-label={gt`End voice mode`}
                    onClick={() => {
                      voiceNarrationQueue.stopAll();
                      leaveAll();
                    }}
                  />
                }
                label={gt`End voice mode`}
              >
                <PhoneOffIcon aria-hidden className="size-3.5" />
              </SharedTooltipTrigger>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
