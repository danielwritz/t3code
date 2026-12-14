// Fork-only: the animated Voice Orb. A soft disc with a "mouth" across its centre:
// a flat line when idle, live bars while the user talks, dots in a pause, and a flowing sine
// while the agent speaks. Frames are drawn with requestAnimationFrame straight into the SVG,
// so a live level never re-renders React.
import { MicOffIcon, VolumeXIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import {
  ORB_BAR_COUNT,
  ORB_CANVAS,
  barTargets,
  buildBarsPath,
  buildWavePath,
  orbMouthKind,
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
  amplitude: number;
  phase: number;
  barsMix: number;
  last: number;
}

const SPRING = 340;
const DAMPING = 2 * Math.sqrt(SPRING) * 0.72;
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
  readonly badge?: VoiceOrbBadge;
  /** Ring that marks the orb that has the mic. */
  readonly highlighted?: boolean;
  readonly className?: string;
}) {
  const { state, palette, level = 0, badge = null, highlighted = false, className } = props;
  const id = useId().replace(/[^\w-]/g, "");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const barsRef = useRef<SVGPathElement>(null);
  const waveRef = useRef<SVGPathElement>(null);
  const simRef = useRef<OrbSim | null>(null);
  const liveRef = useRef({ state, level });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the latest level to the animation loop without restarting it
  useLayoutEffect(() => {
    liveRef.current = { state, level };
  });

  // Layout effect: the first frame lands before paint, so a state change never flashes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requestAnimationFrame loop that draws the SVG mouth while mounted
  useLayoutEffect(() => {
    if (reducedMotion) return;
    const bars = barsRef.current;
    const wave = waveRef.current;
    if (!bars || !wave) return;
    const sim: OrbSim = (simRef.current ??= {
      half: barTargets(state, 0, 0),
      velocity: Array.from({ length: ORB_BAR_COUNT }, () => 0),
      amplitude: 0,
      phase: 0,
      barsMix: barsShown(state) ? 1 : 0,
      last: performance.now(),
    });
    sim.last = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - sim.last) / 1000));
      sim.last = now;
      const t = now / 1000;
      const live = liveRef.current;
      const targets = barTargets(live.state, live.level, t);
      let moving = false;
      for (let index = 0; index < ORB_BAR_COUNT; index++) {
        const offset = sim.half[index]! - targets[index]!;
        const accel = -SPRING * offset - DAMPING * sim.velocity[index]!;
        sim.velocity[index]! += accel * dt;
        sim.half[index] = Math.max(0.01, sim.half[index]! + sim.velocity[index]! * dt);
        if (Math.abs(offset) > SETTLED || Math.abs(sim.velocity[index]!) > SETTLED) moving = true;
      }
      const ease = 1 - Math.exp(-dt * 9);
      const ampTarget = waveAmplitude(live.state, live.level, t);
      sim.amplitude += (ampTarget - sim.amplitude) * ease;
      sim.phase = (sim.phase + waveSpeed(live.state) * dt) % (Math.PI * 2000);
      const mixTarget = barsShown(live.state) ? 1 : 0;
      sim.barsMix += (mixTarget - sim.barsMix) * (1 - Math.exp(-dt * 12));
      if (Math.abs(ampTarget - sim.amplitude) > SETTLED) moving = true;
      if (Math.abs(mixTarget - sim.barsMix) > 0.01) moving = true;

      bars.setAttribute("d", buildBarsPath(sim.half));
      bars.setAttribute("opacity", sim.barsMix.toFixed(3));
      wave.setAttribute("d", buildWavePath(sim.amplitude, sim.phase));
      wave.setAttribute("opacity", (1 - sim.barsMix).toFixed(3));

      const kind = orbMouthKind(live.state);
      const animated = kind === "bars" || kind === "wave";
      frame = animated || moving ? requestAnimationFrame(draw) : 0;
    };
    draw(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [state, reducedMotion]);

  const geometry = staticOrbGeometry(state);
  const showBars = barsShown(state);
  const { width, height, cx, cy, radius } = ORB_CANVAS;

  return (
    <span
      data-voice-orb
      data-voice-orb-palette={palette}
      data-voice-orb-state={state}
      data-orb-state={state}
      data-orb-mouth={orbMouthKind(state)}
      data-orb-badge={badge ?? undefined}
      className={cn(
        "relative inline-flex h-12 w-15.5 shrink-0 items-center justify-center max-sm:h-10.5 max-sm:w-13.5",
        className,
      )}
    >
      {highlighted ? (
        <span
          aria-hidden
          data-orb-highlight
          className="absolute top-px left-1/2 size-11.5 -translate-x-1/2 rounded-full ring-2 ring-foreground/30 max-sm:size-10"
        />
      ) : null}
      <svg
        aria-hidden
        viewBox={`0 0 ${width} ${height}`}
        className="relative size-full overflow-visible"
        fill="none"
      >
        <defs>
          <clipPath id={`${id}-in`}>
            <circle cx={cx} cy={cy} r={radius} />
          </clipPath>
          <mask
            id={`${id}-out`}
            maskUnits="userSpaceOnUse"
            x={-4}
            y={-4}
            width={width + 8}
            height={height + 8}
          >
            <rect x={-4} y={-4} width={width + 8} height={height + 8} data-orb-part="mask-keep" />
            <circle cx={cx} cy={cy} r={radius} data-orb-part="mask-cut" />
          </mask>
          <path
            ref={barsRef}
            id={`${id}-bars`}
            data-orb-path="bars"
            d={geometry.bars}
            opacity={showBars ? 1 : 0}
            strokeWidth={2.3}
            strokeLinecap="round"
          />
          <path
            ref={waveRef}
            id={`${id}-wave`}
            data-orb-path="wave"
            d={geometry.wave}
            opacity={showBars ? 0 : 1}
            strokeWidth={state === "whisper" ? 1.8 : 2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </defs>
        <circle data-orb-part="glow" cx={cx} cy={cy} r={radius} />
        <circle data-orb-part="disc" cx={cx} cy={cy} r={radius} />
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
