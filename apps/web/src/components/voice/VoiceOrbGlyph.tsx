// Fork-only: the animated Voice Orb: a soft shape in the voice's own geometry with a "mouth" (line,
// live bars, pause dots, or the voice's wave) that boils through 8 hand-drawn pencil frames.
// Frames are drawn straight into the SVG, so a live level never re-renders React.
import { MicOffIcon, VolumeXIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import {
  ORB_BAR_COUNT,
  ORB_CANVAS,
  ORB_NEUTRAL_TONE,
  ORB_SHAPES,
  barTargets,
  buildBarsPath,
  buildWavePath,
  msToNextBoilTick,
  orbBoilFrame,
  orbMouthKind,
  orbShapePaths,
  staticOrbGeometry,
  waveAmplitude,
  waveSpeed,
  type VoiceOrbBadge,
  type VoiceOrbPalette,
  type VoiceOrbState,
} from "./voiceOrbModel";
import "./voiceOrbs.css";

interface OrbSim {
  readonly half: number[];
  readonly velocity: number[];
  readonly targets: number[];
  amplitude: number;
  phase: number;
  barsMix: number;
  tone: number;
  last: number;
}

// Stiff springs so the bars snap to each syllable.
const SPRING = 360;
const DAMPING = 2 * Math.sqrt(SPRING) * 0.7;
const SETTLED = 0.02;

function barsShown(state: VoiceOrbState): boolean {
  const kind = orbMouthKind(state);
  return kind === "bars" || kind === "dots";
}

export function VoiceOrbGlyph(props: {
  readonly state: VoiceOrbState;
  readonly palette: VoiceOrbPalette;
  /** 0–1: mic level while listening, output level while speaking. */
  readonly level?: number;
  /** 0 deep … 1 bright: the live voice's tone, which tightens or stretches the mouth. */
  readonly tone?: number;
  readonly badge?: VoiceOrbBadge;
  /** Ring, in the orb's own shape, that marks the orb that has the mic. */
  readonly highlighted?: boolean;
  readonly className?: string;
}) {
  const {
    state,
    palette,
    level = 0,
    tone = ORB_NEUTRAL_TONE,
    badge = null,
    highlighted = false,
    className,
  } = props;
  const id = useId().replace(/[^\w-]/g, "");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const barsRef = useRef<SVGPathElement>(null);
  const waveRef = useRef<SVGPathElement>(null);
  const simRef = useRef<OrbSim | null>(null);
  const liveRef = useRef({ state, level, tone });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the latest level and tone to the animation loop without restarting it
  useLayoutEffect(() => {
    liveRef.current = { state, level, tone };
  });

  // Layout effect: the first frame lands before paint, so a state change never flashes.
  // Bars and waves draw every animation frame; a settled line or row of dots sleeps until the
  // next pencil-boil tick (8 fps), so a resting orb costs eight small DOM writes a second.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animation loop that draws the SVG mouth while mounted
  useLayoutEffect(() => {
    if (reducedMotion) return;
    const bars = barsRef.current;
    const wave = waveRef.current;
    if (!bars || !wave) return;
    const sim: OrbSim = (simRef.current ??= {
      half: barTargets(state, 0, 0),
      velocity: Array.from({ length: ORB_BAR_COUNT }, () => 0),
      targets: [],
      amplitude: 0,
      phase: 0,
      barsMix: barsShown(state) ? 1 : 0,
      tone: ORB_NEUTRAL_TONE,
      last: performance.now(),
    });
    sim.last = performance.now();
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = (now: number) => {
      frame = 0;
      timer = undefined;
      const dt = Math.min(0.05, Math.max(0, (now - sim.last) / 1000));
      sim.last = now;
      const t = now / 1000;
      const live = liveRef.current;
      // Tone eases in so a jump between readings never snaps the wave's spacing.
      sim.tone += (live.tone - sim.tone) * (1 - Math.exp(-dt * 6));
      const targets = barTargets(live.state, live.level, t, sim.tone, sim.targets);
      let moving = false;
      for (let index = 0; index < ORB_BAR_COUNT; index++) {
        const offset = sim.half[index]! - targets[index]!;
        const accel = -SPRING * offset - DAMPING * sim.velocity[index]!;
        sim.velocity[index]! += accel * dt;
        sim.half[index] = Math.max(0.01, sim.half[index]! + sim.velocity[index]! * dt);
        if (Math.abs(offset) > SETTLED || Math.abs(sim.velocity[index]!) > SETTLED) moving = true;
      }
      const ease = 1 - Math.exp(-dt * 10);
      const ampTarget = waveAmplitude(live.state, live.level, t);
      sim.amplitude += (ampTarget - sim.amplitude) * ease;
      sim.phase = (sim.phase + waveSpeed(live.state, sim.tone) * dt) % (Math.PI * 2000);
      const mixTarget = barsShown(live.state) ? 1 : 0;
      sim.barsMix += (mixTarget - sim.barsMix) * (1 - Math.exp(-dt * 12));
      if (Math.abs(ampTarget - sim.amplitude) > SETTLED) moving = true;
      if (Math.abs(mixTarget - sim.barsMix) > 0.01) moving = true;

      const boilFrame = orbBoilFrame(now, palette);
      bars.setAttribute(
        "d",
        buildBarsPath(sim.half, { frame: boilFrame, stretch: live.state === "user-speaking" }),
      );
      bars.setAttribute("opacity", sim.barsMix.toFixed(3));
      wave.setAttribute(
        "d",
        buildWavePath({
          amplitude: sim.amplitude,
          phase: sim.phase,
          palette,
          tone: sim.tone,
          frame: boilFrame,
          state: live.state,
        }),
      );
      wave.setAttribute("opacity", (1 - sim.barsMix).toFixed(3));

      const kind = orbMouthKind(live.state);
      if (kind === "bars" || kind === "wave" || moving) {
        frame = requestAnimationFrame(draw);
        return;
      }
      // Settled line or dots: sleep until the next boil frame, then redraw once.
      timer = setTimeout(
        () => {
          timer = undefined;
          frame = requestAnimationFrame(draw);
        },
        msToNextBoilTick(performance.now()) + 1,
      );
    };
    draw(performance.now());
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [state, palette, reducedMotion]);

  const geometry = staticOrbGeometry(state, palette, tone);
  const shape = orbShapePaths(palette);
  const showBars = barsShown(state);
  const { width, height } = ORB_CANVAS;

  return (
    <span
      data-voice-orb
      data-voice-orb-palette={palette}
      data-voice-orb-shape={ORB_SHAPES[palette]}
      data-voice-orb-state={state}
      data-orb-state={state}
      data-orb-mouth={orbMouthKind(state)}
      data-orb-badge={badge ?? undefined}
      className={cn(
        "relative inline-flex h-12 w-15.5 shrink-0 items-center justify-center max-sm:h-10.5 max-sm:w-13.5",
        className,
      )}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${width} ${height}`}
        className="relative size-full overflow-visible"
        fill="none"
      >
        <defs>
          <clipPath id={`${id}-in`}>
            <path d={shape.body} />
          </clipPath>
          <mask
            id={`${id}-out`}
            maskUnits="userSpaceOnUse"
            x={-8}
            y={-8}
            width={width + 16}
            height={height + 16}
          >
            <rect x={-8} y={-8} width={width + 16} height={height + 16} data-orb-part="mask-keep" />
            <path d={shape.body} data-orb-part="mask-cut" />
          </mask>
          <path
            ref={barsRef}
            id={`${id}-bars`}
            data-orb-path="bars"
            d={geometry.bars}
            opacity={showBars ? 1 : 0}
            strokeWidth={state === "whisper" ? 1.85 : 2.35}
            strokeLinecap="round"
          />
          <path
            ref={waveRef}
            id={`${id}-wave`}
            data-orb-path="wave"
            d={geometry.wave}
            opacity={showBars ? 0 : 1}
            strokeWidth={state === "whisper" ? 1.85 : 2.35}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </defs>
        {highlighted ? (
          <path data-orb-highlight data-orb-part="ring" d={shape.ring} strokeWidth={2} />
        ) : null}
        <path data-orb-part="glow" d={shape.body} />
        <path data-orb-part="disc" d={shape.body} />
        <g data-orb-part="mouth">
          <g data-orb-part="ink-in" clipPath={`url(#${id}-in)`}>
            <use href={`#${id}-bars`} />
            <use href={`#${id}-wave`} />
          </g>
          <g data-orb-part="ink-out" mask={`url(#${id}-out)`}>
            <use href={`#${id}-bars`} />
            <use href={`#${id}-wave`} />
          </g>
        </g>
      </svg>
      {badge ? <OrbBadge badge={badge} /> : null}
    </span>
  );
}

function OrbBadge({ badge }: { readonly badge: NonNullable<VoiceOrbBadge> }) {
  if (badge === "needs-input" || badge === "error") {
    return (
      <span
        aria-hidden
        className={cn(
          "absolute right-2 bottom-1 size-2.5 rounded-full ring-2 ring-background max-sm:right-1.5",
          badge === "error" ? "bg-destructive" : "bg-warning",
        )}
      />
    );
  }
  const Icon = badge === "mic-off" ? MicOffIcon : VolumeXIcon;
  return (
    <span
      aria-hidden
      className="absolute right-1.5 bottom-0 inline-flex size-4 items-center justify-center rounded-full bg-popover text-muted-foreground ring-1 ring-border max-sm:right-1"
    >
      <Icon className="size-2.5" />
    </span>
  );
}
