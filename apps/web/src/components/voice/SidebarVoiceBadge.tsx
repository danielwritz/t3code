// Fork-only: quiet live voice indicator shown on sidebar thread rows with Voice Mode active.
// Renders null and subscribes to nothing heavy when the thread is not in Voice Mode.
import { useGT } from "gt-react";
import { AudioLinesIcon, VolumeXIcon } from "lucide-react";
import { memo, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { VoiceEqualizerGlyph } from "./VoiceEqualizerGlyph";

export const SidebarVoiceBadge = memo(function SidebarVoiceBadge(props: {
  readonly threadKey: string;
}) {
  const gt = useGT();
  const session = useVoiceModeStore((s) => s.sessions[props.threadKey]);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === props.threadKey);
  const isSpeaking = useVoiceModeStore((s) => s.speakingThreadKey === props.threadKey);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const toggleThreadMuted = useVoiceModeStore((s) => s.toggleThreadMuted);

  if (!session) return null;

  const muted = session.muted || speakerMuted;
  const state = isSpeaking ? "speaking" : muted ? "muted" : isMicTarget ? "listening" : "watching";
  const label = isSpeaking
    ? gt`Voice speaking · click to mute this thread`
    : muted
      ? gt`Voice muted · click to unmute this thread`
      : isMicTarget
        ? gt`Voice call active (mic here) · click to mute`
        : gt`Voice watching in background · click to mute`;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    toggleThreadMuted(props.threadKey);
  };

  return (
    <SharedTooltipTrigger
      side="top"
      render={
        <button
          type="button"
          data-sidebar-voice-badge={state}
          aria-label={label}
          aria-pressed={muted}
          onClick={handleClick}
          onPointerDown={(event) => event.stopPropagation()}
          className={cn(
            "inline-flex h-4 shrink-0 cursor-pointer items-center justify-center rounded-full px-1 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isSpeaking && "bg-success/18 text-success-foreground",
            !isSpeaking && !muted && isMicTarget && "bg-success/14 text-success-foreground",
            !isSpeaking && !muted && !isMicTarget && "bg-info/14 text-info-foreground",
            muted && "bg-muted text-muted-foreground",
          )}
        />
      }
      label={label}
    >
      {isSpeaking ? (
        <VoiceEqualizerGlyph active />
      ) : muted ? (
        <VolumeXIcon aria-hidden className="size-3" />
      ) : (
        <AudioLinesIcon aria-hidden className="size-3" />
      )}
    </SharedTooltipTrigger>
  );
});
