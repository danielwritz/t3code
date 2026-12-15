// Fork-only: thread header button that starts/leaves live Voice Mode on a thread
// and shows unmistakable live voice status (speaking, listening, muted, watching), next to the
// button that opens and pins the Call Desk orb's card.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  HeadphonesIcon,
  MicOffIcon,
  PhoneCallIcon,
  VolumeXIcon,
} from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { isCallLive, setDrawerOpen, useCallDeskStore } from "../../voice-mode/callDeskClient";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { VoiceEqualizerGlyph } from "./VoiceEqualizerGlyph";

/** One word for a thread's live voice state, shared by the header button and its orb. */
export function useThreadVoiceStatusLabel(threadKey: string): string {
  const gt = useGT();
  const session = useVoiceModeStore((s) => s.sessions[threadKey]);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === threadKey);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const speakingHere = useVoiceModeStore((s) => s.speakingThreadKey === threadKey);
  const whispering = useVoiceModeStore((s) => s.speakingKind === "whisper");
  if (!session) return gt`Voice`;
  if (speakingHere) return whispering ? gt`Whispering` : gt`Speaking`;
  if (session.muted || speakerMuted) return gt`Muted`;
  switch (session.phase) {
    case "capturing":
      return gt`Hearing you`;
    case "sending":
    case "thinking":
      return gt`Thinking`;
    case "needs-input":
      return gt`Needs input`;
    default:
      if (!isMicTarget) return gt`Watching`;
      return micMuted ? gt`Mic muted` : gt`Listening`;
  }
}

export const ThreadVoiceCallButton = memo(function ThreadVoiceCallButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
}) {
  const gt = useGT();
  const key = scopedThreadKey(props.threadRef);
  const session = useVoiceModeStore((s) => s.sessions[key]);
  const isMicTarget = useVoiceModeStore((s) => s.micTargetKey === key);
  const micMuted = useVoiceModeStore((s) => s.micMuted);
  const speakerMuted = useVoiceModeStore((s) => s.speakerMuted);
  const isSpeaking = useVoiceModeStore((s) => s.speakingThreadKey === key);
  const toggleThread = useVoiceModeStore((s) => s.toggleThread);

  const active = session !== undefined;
  const muted = active && (session.muted || speakerMuted);
  const phase = session?.phase ?? null;
  const statusLabel = useThreadVoiceStatusLabel(key);

  const tooltip = !active
    ? gt`Start live voice mode on this thread`
    : gt`Leave voice mode on this thread`;

  return (
    <span className="inline-flex shrink-0 items-center gap-1 max-sm:mr-3">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            data-voice-call-button={
              active ? (isSpeaking ? "speaking" : muted ? "muted" : "active") : "idle"
            }
            aria-pressed={active}
            aria-label={
              active ? gt`Leave voice mode (${{ status: statusLabel }})` : gt`Start voice mode`
            }
            onClick={() => toggleThread({ threadRef: props.threadRef, title: props.threadTitle })}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-6 [-webkit-app-region:no-drag]",
              !active && "text-muted-foreground hover:bg-accent hover:text-foreground",
              active &&
                !muted &&
                phase !== "needs-input" &&
                "bg-success/12 text-success-foreground ring-1 ring-inset ring-success/30 hover:bg-success/20",
              active &&
                phase === "needs-input" &&
                "bg-warning-surface text-warning-foreground ring-1 ring-inset ring-warning/35 hover:bg-warning/20",
              active &&
                muted &&
                "bg-muted text-muted-foreground ring-1 ring-inset ring-border hover:bg-muted/80",
            )}
          />
        }
        label={tooltip}
      >
        {!active ? (
          <HeadphonesIcon aria-hidden className="size-3.5 shrink-0" />
        ) : isSpeaking ? (
          <VoiceEqualizerGlyph active className="shrink-0" />
        ) : muted ? (
          <VolumeXIcon aria-hidden className="size-3.5 shrink-0" />
        ) : isMicTarget && micMuted ? (
          <MicOffIcon aria-hidden className="size-3.5 shrink-0" />
        ) : (
          <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
            {isMicTarget ? (
              <span
                aria-hidden
                className="absolute inline-flex size-2.5 animate-ping rounded-full bg-success/50 motion-reduce:hidden"
              />
            ) : null}
            <AudioLinesIcon aria-hidden className="relative size-3.5" />
          </span>
        )}
        <span className="max-sm:hidden">{statusLabel}</span>
      </SharedTooltipTrigger>
      <CallDeskButton />
    </span>
  );
});

function CallDeskButton() {
  const gt = useGT();
  const drawerOpen = useCallDeskStore((s) => s.drawerOpen);
  const live = useCallDeskStore((s) => isCallLive(s.callPhase));
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          data-call-desk-button={live ? "live" : "idle"}
          aria-expanded={drawerOpen}
          aria-label={live ? gt`Call Desk (call live)` : gt`Call Desk`}
          onClick={() => setDrawerOpen(!drawerOpen)}
          className={cn(
            "inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-6 [-webkit-app-region:no-drag]",
            live
              ? "bg-success/12 text-success-foreground ring-1 ring-inset ring-success/30 hover:bg-success/20"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        />
      }
      label={live ? gt`Call Desk: a call is live` : gt`Call your threads`}
    >
      <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
        {live ? (
          <span
            aria-hidden
            className="absolute inline-flex size-2.5 animate-ping rounded-full bg-success/50 motion-reduce:hidden"
          />
        ) : null}
        <PhoneCallIcon aria-hidden className="relative size-3.5" />
      </span>
      <span className="max-sm:hidden">{live ? gt`Call live` : gt`Call Desk`}</span>
    </SharedTooltipTrigger>
  );
}
