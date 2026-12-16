// Fork-only: the speaking orb's caption in the saved style. Centred under the speaking orb (or
// after the controls in the small row), sigmoid-feathered at both ends, tinted in the speaker's
// colour, and moved as one continuous ticker.
import { useEffect, useLayoutEffect, useRef } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import {
  VOICE_CAPTION_EXPORT,
  captionKeptLength,
  captionMaskImage,
  captionPlacement,
  tickerRightTarget,
  tickerStep,
} from "./voiceCaptionStyle";
import type { VoiceOrbPalette } from "./voiceOrbModel";
import { VoiceSpeakerDot } from "./VoiceSpeakerDot";

const MASK_IMAGE = captionMaskImage();
/** Room for the speaker's name, so a named caption keeps the same room for words. */
const SPEAKER_TAG_PX = 128;

interface TickerMotion {
  /** Where the track's right edge sits now, px from the caption's left edge. */
  right: number | null;
  target: number;
  width: number;
  speaker: string | null;
  text: string;
  frame: number;
  lastMs: number;
}

/** Width of the track's text after its first `kept` characters, px. */
function addedWidth(track: HTMLElement, kept: number): number {
  const text = track.firstChild;
  if (!(text instanceof Text) || kept >= text.length) return 0;
  const range = document.createRange();
  range.setStart(text, kept);
  range.setEnd(text, text.length);
  return range.getBoundingClientRect().width;
}

export function VoiceSpeakerCaption(props: {
  readonly kind: "speaking" | "whisper";
  readonly text: string;
  readonly speakerKey: string | null;
  readonly palette: VoiceOrbPalette;
  /** In the small row's flow, shrinking to the room left, instead of hanging under the orbs. */
  readonly inline: boolean;
  /** On a call with the fast helper: who is speaking, fixed while the words roll. */
  readonly speaker?: { readonly helper: boolean; readonly name: string } | null;
}) {
  const maxWidthPx = VOICE_CAPTION_EXPORT.maxWidthPx + (props.speaker ? SPEAKER_TAG_PX : 0);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const boxRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const maskRef = useRef<HTMLDivElement>(null);
  const motion = useRef<TickerMotion>({
    right: null,
    target: 0,
    width: 0,
    speaker: null,
    text: "",
    frame: 0,
    lastMs: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the speaking orb's on-screen position and the text width, which only exist in layout; runs after every render because a cluster drag re-renders this
  useLayoutEffect(() => {
    const box = boxRef.current;
    const track = trackRef.current;
    const mask = maskRef.current;
    if (!box || !track || !mask) return;
    const m = motion.current;
    const apply = () => {
      if (m.right !== null)
        track.style.transform = `translateX(${(m.right - m.width).toFixed(2)}px)`;
    };
    const tick = (nowMs: number) => {
      const dt = Math.max(0, Math.min(64, nowMs - m.lastMs));
      m.lastMs = nowMs;
      m.right = tickerStep(m.right ?? m.target, m.target, dt);
      apply();
      m.frame = Math.abs(m.target - m.right) > 0.25 ? requestAnimationFrame(tick) : 0;
    };

    const cluster = box.closest<HTMLElement>("[data-voice-orbs]");
    const orb =
      props.speakerKey !== null && !props.inline
        ? cluster?.querySelector<HTMLElement>(
            `[data-voice-orb-button="${CSS.escape(props.speakerKey)}"]`,
          )
        : null;
    const anchor = props.inline ? null : (orb ?? cluster)?.getBoundingClientRect();
    if (props.inline) {
      // The same element may have been placed under the orbs before the row went small.
      box.style.left = "";
      box.style.width = `${maxWidthPx}px`;
    } else if (cluster && anchor) {
      const { left, width } = captionPlacement({
        orbCenterX: anchor.left + anchor.width / 2,
        clusterLeft: cluster.getBoundingClientRect().left,
        viewportWidth: window.innerWidth,
        maxWidthPx,
      });
      box.style.left = `${left}px`;
      box.style.width = `${width}px`;
    }
    // The words roll in the room the speaker's name leaves.
    m.width = mask.getBoundingClientRect().width;

    const textPx = track.offsetWidth;
    m.target = tickerRightTarget({ widthPx: m.width, textPx });
    const prevText = m.text;
    m.text = props.text;
    const kept =
      prevText === props.text ? props.text.length : captionKeptLength(prevText, props.text);
    if (reducedMotion) {
      cancelAnimationFrame(m.frame);
      m.frame = 0;
      m.right = m.target;
    } else if (m.right === null || m.speaker !== props.speakerKey || kept < 0) {
      // Playback sends whole sentences. Mirror the end inset to start on the first word.
      m.right = m.width + textPx - m.target;
    } else {
      m.right += addedWidth(track, kept);
    }
    m.speaker = props.speakerKey;
    apply();
    if (m.frame === 0 && Math.abs(m.target - m.right) > 0.25) {
      m.lastMs = performance.now();
      m.frame = requestAnimationFrame(tick);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops a running ticker frame when the caption goes away
  useEffect(() => {
    const m = motion.current;
    return () => {
      cancelAnimationFrame(m.frame);
      m.frame = 0;
    };
  }, []);

  return (
    <div
      ref={boxRef}
      data-voice-subtitle={props.kind}
      data-voice-caption
      data-voice-orb-palette={props.palette}
      data-voice-whisper={props.kind === "whisper" ? "true" : undefined}
      data-voice-caption-inline={props.inline ? "true" : undefined}
      style={{ width: maxWidthPx }}
      className={cn(
        "pointer-events-none",
        props.inline ? "ml-1 min-w-0 shrink" : "absolute top-full left-0",
      )}
    >
      {/* CAPTION_BOX_PX tall either way: a 22px line plus padding, centred on the small row. */}
      <div className="flex items-center">
        {props.speaker ? (
          <span
            data-voice-caption-speaker={props.speaker.helper ? "helper" : "thread"}
            className={cn(
              "flex max-w-32 min-w-0 shrink items-center gap-1.5 pr-1 text-sm",
              props.inline ? "" : "pb-1.5",
            )}
          >
            <VoiceSpeakerDot helper={props.speaker.helper} />
            <span className="truncate font-medium text-foreground">{props.speaker.name}</span>
          </span>
        ) : null}
        <div
          ref={maskRef}
          data-voice-caption-mask
          style={{ maskImage: MASK_IMAGE, WebkitMaskImage: MASK_IMAGE }}
          className={cn(
            "flex min-w-20 flex-1 justify-end overflow-hidden",
            props.inline ? "py-2.75" : "pt-2 pb-3.5",
          )}
        >
          <span
            ref={trackRef}
            className={cn(
              "shrink-0 whitespace-nowrap will-change-transform",
              props.kind === "whisper" && "italic",
            )}
          >
            {props.text}
          </span>
        </div>
      </div>
    </div>
  );
}
