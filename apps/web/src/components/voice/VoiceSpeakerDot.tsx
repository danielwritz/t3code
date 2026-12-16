// Fork-only (#43): the one mark for who is speaking on a call, the same on the card and the caption.
import { cn } from "~/lib/utils";

/** Blue for the call's fast helper, green for the thread. */
export function VoiceSpeakerDot(props: { readonly helper: boolean; readonly className?: string }) {
  return (
    <span
      aria-hidden
      data-voice-speaker-dot={props.helper ? "helper" : "thread"}
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        props.helper ? "bg-info" : "bg-success",
        props.className,
      )}
    />
  );
}
