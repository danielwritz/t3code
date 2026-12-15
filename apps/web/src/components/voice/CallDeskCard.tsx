// Fork-only: the Call Desk card that rises from the Call Desk orb: the live phone call,
// its transcript, a note box, and the Hub board.
import { useGT } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  MicIcon,
  MicOffIcon,
  PaletteIcon,
  PhoneCallIcon,
  PhoneOffIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowSecond } from "../../hooks/useNowSecond";
import {
  CALL_DESK_START_COMMAND,
  creditMinutes,
  formatCallCost,
  formatCallDuration,
  hangUp,
  isCallLive,
  noteTyping,
  retryServer,
  sendTestAlert,
  sendTypedNote,
  setAnnounceFinished,
  startCall,
  toggleMicMuted,
  toggleSpeakerMuted,
  useCallDeskStore,
} from "../../voice-mode/callDeskClient";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { CallDeskBoard, CallDeskTranscript } from "./CallDeskPanels";
import { OrbPalettePicker, OrbShapePicker } from "./VoiceOrbPickers";
import { OrbCardHeader } from "./VoiceOrbPopover";

export function useCallDeskStatusLabel(): string {
  const gt = useGT();
  const phase = useCallDeskStore((s) => s.callPhase);
  const micMuted = useCallDeskStore((s) => s.micMuted);
  const offline = useCallDeskStore((s) => s.serverStatus === "offline");
  switch (phase) {
    case "connecting":
      return gt`Connecting`;
    case "speaking":
      return gt`Speaking`;
    case "thinking":
      return gt`Thinking`;
    case "listening":
      return micMuted ? gt`Mic muted` : gt`Listening`;
    case "error":
      return gt`Call failed`;
    default:
      return offline ? gt`Offline` : gt`Ready`;
  }
}

export function CallTimer({ startedAt }: { readonly startedAt: number }) {
  const now = useNowSecond();
  return <span className="tabular-nums">{formatCallDuration(now - startedAt)}</span>;
}

export function CallDeskCard(props: {
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const phase = useCallDeskStore((s) => s.callPhase);
  const offline = useCallDeskStore((s) => s.serverStatus === "offline");
  const credits = useCallDeskStore((s) => s.creditsRemaining);
  const creditsLimit = useCallDeskStore((s) => s.creditsLimit);
  const voiceEngine = useCallDeskStore((s) => s.voiceEngine);
  const engineState = useCallDeskStore((s) => s.engineState);
  const callCostUsd = useCallDeskStore((s) => s.callCostUsd);
  const startedAt = useCallDeskStore((s) => s.startedAt);
  const error = useCallDeskStore((s) => s.error);
  const status = useCallDeskStatusLabel();
  const live = isCallLive(phase);
  const creditsLow = credits !== null && creditsLimit !== null && credits < creditsLimit * 0.1;
  return (
    <>
      <OrbCardHeader
        title={<h2 className="truncate text-sm font-semibold">{gt`Call Desk`}</h2>}
        pinned={props.pinned}
        onTogglePin={props.onTogglePin}
        closeLabel={live ? gt`Minimize Call Desk` : gt`Close Call Desk`}
        onClose={props.onClose}
      >
        <Badge
          data-call-desk-status
          variant={
            live ? "success" : offline ? "warning" : phase === "error" ? "error" : "secondary"
          }
          aria-live="polite"
        >
          {status}
        </Badge>
        {startedAt === null ? null : (
          <span className="text-xs text-muted-foreground">
            <CallTimer startedAt={startedAt} />
          </span>
        )}
        <span className="flex-1" />
        {credits !== null ? (
          <Badge variant={creditsLow ? "warning" : "outline"}>
            {gt`~${{ minutes: creditMinutes(credits) }} min`}
          </Badge>
        ) : callCostUsd !== null ? (
          <Badge variant="outline" data-call-desk-cost>
            {formatCallCost(callCostUsd)}
          </Badge>
        ) : voiceEngine === "local" ? (
          <Badge variant={engineState === "failed" ? "warning" : "outline"} data-call-desk-cost>
            {engineState === "failed"
              ? gt`Engine stopped`
              : engineState && engineState !== "ready"
                ? gt`Starting…`
                : gt`Local voice`}
          </Badge>
        ) : null}
      </OrbCardHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {offline ? <OfflineBanner /> : null}
        {error && !(offline && !live) ? (
          <p role="alert" className="px-4 pb-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <CallControls />
        <CallDeskTranscript />
        {live && phase !== "connecting" ? <NoteForm /> : null}
        <CallDeskBoard />
      </div>
    </>
  );
}

/** Live shape and colour for the Call Desk orb, so a pick shows on the orb mid-call. */
function CallDeskAppearance() {
  const gt = useGT();
  const palette = useVoiceModeStore((s) => s.settings.callDeskOrbPalette);
  const shape = useVoiceModeStore((s) => s.settings.callDeskOrbShape);
  const updateSettings = useVoiceModeStore((s) => s.updateSettings);
  return (
    <div data-call-desk-appearance className="flex shrink-0 flex-col gap-1.5 text-xs">
      <OrbShapePicker
        compact
        label={gt`Call Desk orb shape`}
        value={shape}
        palette={palette}
        onChange={(value) => {
          if (value !== "auto") updateSettings({ callDeskOrbShape: value });
        }}
      />
      <OrbPalettePicker
        compact
        label={gt`Call Desk orb colour`}
        value={palette}
        shape={shape}
        onChange={(value) => {
          if (value !== "auto") updateSettings({ callDeskOrbPalette: value });
        }}
      />
    </div>
  );
}

function OfflineBanner() {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div
      data-call-desk-offline
      className="mx-4 mb-2 flex flex-col gap-2 rounded-lg bg-warning-surface px-3 py-2 text-xs text-warning-foreground"
    >
      <p>{gt`Call Desk server isn't running on port 8879. Start it with this command, then retry.`}</p>
      <code className="font-mono text-2xs break-all">{CALL_DESK_START_COMMAND}</code>
      <div className="flex gap-2">
        <Button type="button" size="xs" variant="outline" onClick={retryServer}>
          {gt`Retry`}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => copyToClipboard(CALL_DESK_START_COMMAND)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {isCopied ? gt`Copied` : gt`Copy command`}
        </Button>
      </div>
    </div>
  );
}

function CallControls() {
  const gt = useGT();
  const phase = useCallDeskStore((s) => s.callPhase);
  const offline = useCallDeskStore((s) => s.serverStatus === "offline");
  const startedAt = useCallDeskStore((s) => s.startedAt);
  const micMuted = useCallDeskStore((s) => s.micMuted);
  const speakerMuted = useCallDeskStore((s) => s.speakerMuted);
  const announceFinished = useCallDeskStore((s) => s.announceFinished);
  const live = isCallLive(phase);
  const [lookOpen, setLookOpen] = useState(false);
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-4 pb-3">
      <div className="flex items-center gap-2">
        {live ? (
          <Button type="button" size="sm" variant="destructive" onClick={hangUp}>
            <PhoneOffIcon />
            {gt`Hang up`}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={offline} onClick={() => void startCall()}>
            <PhoneCallIcon />
            {gt`Start call`}
          </Button>
        )}
        {startedAt === null ? null : (
          <>
            <Button
              type="button"
              size="icon-xs"
              variant={micMuted ? "destructive" : "ghost"}
              aria-label={micMuted ? gt`Unmute call microphone` : gt`Mute call microphone`}
              aria-pressed={micMuted}
              onClick={toggleMicMuted}
            >
              {micMuted ? <MicOffIcon /> : <MicIcon />}
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant={speakerMuted ? "destructive" : "ghost"}
              aria-label={speakerMuted ? gt`Unmute call speaker` : gt`Mute call speaker`}
              aria-pressed={speakerMuted}
              onClick={toggleSpeakerMuted}
            >
              {speakerMuted ? <VolumeXIcon /> : <Volume2Icon />}
            </Button>
          </>
        )}
        {/* Orb look lives here, not in the header, so the title keeps its room on a phone. */}
        <Button
          type="button"
          size="icon-xs"
          variant={lookOpen ? "secondary" : "ghost"}
          className="ml-auto"
          data-call-desk-appearance-toggle
          aria-label={gt`Call Desk orb shape and colour`}
          aria-expanded={lookOpen}
          title={gt`Orb shape & colour`}
          onClick={() => setLookOpen((open) => !open)}
        >
          <PaletteIcon />
        </Button>
      </div>
      {lookOpen ? <CallDeskAppearance /> : null}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <label className="flex cursor-pointer items-center gap-2">
          <Switch size="sm" checked={announceFinished} onCheckedChange={setAnnounceFinished} />
          {gt`Announce finished`}
        </label>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={offline}
          onClick={sendTestAlert}
        >
          {gt`Test alert`}
        </Button>
      </div>
    </div>
  );
}

function NoteForm() {
  const gt = useGT();
  const [note, setNote] = useState("");
  return (
    <form
      className="flex shrink-0 items-center gap-2 px-4 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (sendTypedNote(note)) setNote("");
      }}
    >
      <Input
        size="sm"
        aria-label={gt`Note for the call`}
        placeholder={gt`Type a note or paste a link…`}
        value={note}
        onChange={(event) => {
          setNote(event.target.value);
          noteTyping();
        }}
      />
      <Button type="submit" size="sm" variant="secondary" disabled={note.trim() === ""}>
        {gt`Send`}
      </Button>
    </form>
  );
}
