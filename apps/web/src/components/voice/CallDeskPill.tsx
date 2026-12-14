// Fork-only: the pill that keeps a live Call Desk call in sight while the drawer is closed, and
// the small call controls it shares with the drawer.
import { useGT } from "gt-react";
import { Maximize2Icon, MicIcon, MicOffIcon, PhoneOffIcon, XIcon } from "lucide-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "~/lib/utils";
import {
  dismissCallError,
  formatCallDuration,
  hangUp,
  setDrawerOpen,
  toggleMicMuted,
  useCallDeskStore,
} from "../../voice-mode/callDeskClient";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { VoiceWaveform } from "../chat/VoiceInputPill";
import { Button } from "../ui/button";

export function CallWaveform() {
  const level = useCallDeskStore((s) => (s.callPhase === "speaking" ? s.speakerLevel : s.micLevel));
  return <VoiceWaveform level={level} />;
}

export function CallTimer({ startedAt }: { readonly startedAt: number }) {
  const now = useNowSecond();
  return <span className="tabular-nums">{formatCallDuration(now - startedAt)}</span>;
}

export function CallMicButton() {
  const gt = useGT();
  const muted = useCallDeskStore((s) => s.micMuted);
  return (
    <Button
      type="button"
      size="icon-xs"
      variant={muted ? "destructive" : "ghost"}
      aria-label={muted ? gt`Unmute call microphone` : gt`Mute call microphone`}
      aria-pressed={muted}
      onClick={toggleMicMuted}
    >
      {muted ? <MicOffIcon /> : <MicIcon />}
    </Button>
  );
}

export function CallDeskPill() {
  const gt = useGT();
  const failed = useCallDeskStore((s) => s.callPhase === "error");
  const error = useCallDeskStore((s) => s.error);
  const startedAt = useCallDeskStore((s) => s.startedAt);
  const voiceDockShown = useVoiceModeStore((s) => s.sessionOrder.length > 0);
  return (
    <div
      role="region"
      aria-label={gt`Call Desk call`}
      data-call-desk="pill"
      className={cn(
        "fixed z-110 flex max-w-[calc(100vw-1rem)] items-center gap-1.5 rounded-full bg-popover/95 px-2.5 py-1.5 text-xs shadow-lg ring-1 ring-border backdrop-blur-md max-sm:right-2 [-webkit-app-region:no-drag]",
        // Voice Mode's own dock keeps its corner.
        voiceDockShown ? "right-82 bottom-4 max-sm:bottom-72" : "right-4 bottom-4 max-sm:bottom-32",
      )}
    >
      {failed ? (
        <span className="line-clamp-2 text-destructive">{error}</span>
      ) : (
        <>
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
          <span className="font-medium whitespace-nowrap text-foreground">
            {startedAt === null ? (
              gt`Connecting`
            ) : (
              <>
                {gt`Call live`} · <CallTimer startedAt={startedAt} />
              </>
            )}
          </span>
          <div className="w-10">
            <CallWaveform />
          </div>
          <CallMicButton />
        </>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Expand Call Desk`}
        onClick={() => setDrawerOpen(true)}
      >
        <Maximize2Icon />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-destructive"
        aria-label={failed ? gt`Dismiss` : gt`Hang up`}
        onClick={failed ? dismissCallError : hangUp}
      >
        {failed ? <XIcon /> : <PhoneOffIcon />}
      </Button>
    </div>
  );
}
