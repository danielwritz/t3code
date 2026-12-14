// Fork-only: compact 3-bar equalizer glyph used across Voice Mode indicators.
import { cn } from "~/lib/utils";

export function VoiceEqualizerGlyph(props: {
  readonly active?: boolean;
  readonly className?: string;
}) {
  const { active = false, className } = props;
  return (
    <span
      aria-hidden
      data-voice-equalizer={active ? "active" : "idle"}
      className={cn("inline-flex h-3 items-center gap-0.5", className)}
    >
      <span
        className={cn(
          "w-0.5 rounded-full bg-current transition-all duration-150",
          active ? "h-2.5 animate-pulse motion-reduce:animate-none" : "h-1.5 opacity-60",
        )}
      />
      <span
        style={active ? { animationDelay: "120ms" } : undefined}
        className={cn(
          "w-0.5 rounded-full bg-current transition-all duration-150",
          active ? "h-3 animate-pulse motion-reduce:animate-none" : "h-2.5 opacity-75",
        )}
      />
      <span
        style={active ? { animationDelay: "240ms" } : undefined}
        className={cn(
          "w-0.5 rounded-full bg-current transition-all duration-150",
          active ? "h-2 animate-pulse motion-reduce:animate-none" : "h-1.5 opacity-60",
        )}
      />
    </span>
  );
}
