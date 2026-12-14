// Fork-only: pure model for the floating Voice Orbs: palettes, states, and mouth geometry.
// Kept free of React so the shapes the orb draws can be unit-tested frame by frame.
import type { CallDeskPhase } from "../../voice-mode/callDeskClient";
import type { VoiceMicPhase, VoiceThreadPhase } from "../../voice-mode/voiceModeStore";

/** What an orb's "mouth" is doing right now. */
export type VoiceOrbState =
  | "idle"
  | "user-speaking"
  | "user-pause"
  | "speaking"
  | "whisper"
  | "working"
  | "muted";

/** Small status mark in the orb's corner, only when something needs a look. */
export type VoiceOrbBadge = "mic-off" | "speaker-off" | "needs-input" | "error" | null;

/** Call Desk keeps warm peach; Thread Voice slots rotate through the rest. */
export type VoiceOrbPalette = "peach" | "cyan" | "violet" | "amber" | "mint" | "rose";

export const THREAD_ORB_PALETTES: ReadonlyArray<VoiceOrbPalette> = [
  "cyan",
  "violet",
  "amber",
  "mint",
  "rose",
];

export const CALL_DESK_ORB_KEY = "call-desk";

/** SVG canvas: a 46px disc inside a 62×48 box, so the mouth reaches just past the disc. */
export const ORB_CANVAS = { width: 62, height: 48, cx: 31, cy: 24, radius: 23 } as const;

export const ORB_BAR_COUNT = 13;
const BAR_SPACING = 4.3;
const BAR_DOT = 0.01;
const BAR_MAX_HALF = 15;
const WAVE_START = 3;
const WAVE_END = ORB_CANVAS.width - 3;
const WAVE_STEPS = 48;

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Picks a palette for each Thread Voice orb from its voice (or thread) so a voice keeps its colour,
 * then steps past colours already taken so orbs on screen never share one.
 */
export function assignThreadOrbPalettes(
  seeds: ReadonlyArray<{ readonly key: string; readonly seed: string }>,
): Readonly<Record<string, VoiceOrbPalette>> {
  const taken = new Set<VoiceOrbPalette>();
  const result: Record<string, VoiceOrbPalette> = {};
  for (const { key, seed } of seeds) {
    const start = hashString(seed) % THREAD_ORB_PALETTES.length;
    let pick = THREAD_ORB_PALETTES[start]!;
    for (let step = 0; step < THREAD_ORB_PALETTES.length; step++) {
      const candidate = THREAD_ORB_PALETTES[(start + step) % THREAD_ORB_PALETTES.length]!;
      if (!taken.has(candidate)) {
        pick = candidate;
        break;
      }
    }
    taken.add(pick);
    result[key] = pick;
  }
  return result;
}

/** Bars show while the user talks; dots while they pause; a single stroke otherwise. */
export function orbMouthKind(state: VoiceOrbState): "bars" | "dots" | "wave" | "line" {
  switch (state) {
    case "user-speaking":
      return "bars";
    case "user-pause":
      return "dots";
    case "speaking":
    case "whisper":
      return "wave";
    default:
      return "line";
  }
}

/** Mic level at which a listening orb shows bars instead of pause dots. */
export const ORB_TALKING_LEVEL = 0.06;

/** Bell-shaped weight for bar `index`: tallest in the middle, smallest at the edges. */
export function barEnvelope(index: number): number {
  const middle = (ORB_BAR_COUNT - 1) / 2;
  const distance = Math.abs(index - middle) / middle;
  return 0.18 + 0.82 * Math.cos((distance * Math.PI) / 2) ** 1.6;
}

/** Target half-height of each bar for a mic level; `t` (seconds) adds a little life. */
export function barTargets(state: VoiceOrbState, level: number, t: number): number[] {
  const heights: number[] = [];
  const clamped = Math.max(0, Math.min(1, level));
  for (let index = 0; index < ORB_BAR_COUNT; index++) {
    if (state !== "user-speaking") {
      heights.push(BAR_DOT);
      continue;
    }
    const jitter = 0.78 + 0.22 * Math.sin(t * 9.1 + index * 1.7) * Math.sin(t * 5.3 + index * 0.9);
    const drive = 0.35 + 0.65 * Math.sqrt(clamped);
    heights.push(Math.max(BAR_DOT, barEnvelope(index) * drive * jitter * BAR_MAX_HALF));
  }
  return heights;
}

/** All bars as one path of vertical strokes; round caps turn a zero-height bar into a dot. */
export function buildBarsPath(halfHeights: ReadonlyArray<number>): string {
  const span = (ORB_BAR_COUNT - 1) * BAR_SPACING;
  const left = ORB_CANVAS.cx - span / 2;
  const { cy } = ORB_CANVAS;
  return halfHeights
    .map((half, index) => {
      const x = (left + index * BAR_SPACING).toFixed(2);
      const h = Math.max(BAR_DOT, half);
      return `M${x} ${(cy - h).toFixed(2)}L${x} ${(cy + h).toFixed(2)}`;
    })
    .join("");
}

/**
 * A flowing sine across the orb. The ends stay flat on the centre line like the reference frames;
 * the middle carries 3–4 humps whose height is `amplitude` (px).
 */
export function buildWavePath(amplitude: number, phase: number, cycles = 3.5): string {
  const { cy } = ORB_CANVAS;
  const points: string[] = [];
  for (let step = 0; step <= WAVE_STEPS; step++) {
    const u = step / WAVE_STEPS;
    const x = WAVE_START + (WAVE_END - WAVE_START) * u;
    // Window keeps the first and last ~12% flat, then eases into the humps.
    const inner = Math.max(0, Math.min(1, (u - 0.12) / 0.76));
    const window = Math.sin(Math.PI * inner) ** 0.9;
    const y = cy + amplitude * window * Math.sin(inner * cycles * 2 * Math.PI - phase);
    points.push(`${step === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return points.join("");
}

/** Wave amplitude (px) for a state and output level. */
export function waveAmplitude(state: VoiceOrbState, level: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, level));
  if (state === "speaking") {
    // Synthetic or quiet levels still keep an organic, speech-like envelope.
    const breath = 0.82 + 0.18 * Math.sin(t * 2.3) * Math.sin(t * 3.7 + 1);
    return (5.5 + 9 * Math.sqrt(clamped)) * breath;
  }
  if (state === "whisper")
    return (2.2 + 2.2 * Math.sqrt(clamped)) * (0.85 + 0.15 * Math.sin(t * 1.4));
  return 0;
}

/** How fast the wave flows (radians per second). Whispers drift; speech rolls. */
export function waveSpeed(state: VoiceOrbState): number {
  return state === "whisper" ? 3.2 : 7.5;
}

/** First-frame geometry, also used whole under `prefers-reduced-motion`. */
export function staticOrbGeometry(state: VoiceOrbState): {
  readonly bars: string;
  readonly wave: string;
} {
  const sampleLevel = state === "user-speaking" ? 0.55 : state === "speaking" ? 0.6 : 0.3;
  return {
    bars: buildBarsPath(barTargets(state, sampleLevel, 0.4)),
    wave: buildWavePath(waveAmplitude(state, sampleLevel, 0.4), 0.9),
  };
}

/** Parses the y-range a bars path covers per bar; used by tests to read the mouth back. */
export function readBarHalfHeights(path: string): number[] {
  const halves: number[] = [];
  for (const match of path.matchAll(/M[\d.]+ ([\d.]+)L[\d.]+ ([\d.]+)/g)) {
    halves.push((Number(match[2]) - Number(match[1])) / 2);
  }
  return halves;
}

/** Peak distance of a wave path from the centre line, in px. */
export function readWavePeak(path: string): number {
  let peak = 0;
  for (const match of path.matchAll(/[ML][\d.]+ ([\d.-]+)/g)) {
    peak = Math.max(peak, Math.abs(Number(match[1]) - ORB_CANVAS.cy));
  }
  return peak;
}

/**
 * Keeps a floating element `widthCss` wide fully on screen while it stays centred under the cluster,
 * which sits at `50vw + offsetX`. Returns a CSS `left` for an element placed inside the cluster.
 */
export function edgeClampedLeft(widthCss: string, offsetX: number): string {
  const center = `50vw + ${offsetX}px`;
  return `calc(clamp(0.5rem, calc(${center} - ${widthCss} / 2), calc(100vw - ${widthCss} - 0.5rem)) - (${center}) + 50%)`;
}

/** Clamps a drag so a rectangle never leaves the viewport's safe margin. */
export function clampDragDelta(input: {
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly dx: number;
  readonly dy: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly margin?: number;
}): { readonly dx: number; readonly dy: number } {
  const margin = input.margin ?? 8;
  const { rect, viewport } = input;
  const minDx = margin - rect.left;
  const maxDx = viewport.width - margin - rect.right;
  const minDy = margin - rect.top;
  const maxDy = viewport.height - margin - rect.bottom;
  const clamp = (value: number, min: number, max: number) =>
    min > max ? (min + max) / 2 : Math.max(min, Math.min(max, value));
  return { dx: clamp(input.dx, minDx, maxDx), dy: clamp(input.dy, minDy, maxDy) };
}

/** Last ~`max` characters of a caption, cut at a word, so the subtitle rolls instead of wrapping. */
export function rollingTail(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const tail = clean.slice(-max);
  const space = tail.indexOf(" ");
  return space > 0 && space < 24 ? tail.slice(space + 1) : tail;
}

/** Thread Voice orb: what its mouth shows and which corner mark it needs. */
export function threadOrbView(input: {
  readonly speaking: boolean;
  readonly whisper: boolean;
  readonly threadMuted: boolean;
  readonly speakerMuted: boolean;
  readonly micTarget: boolean;
  readonly micMuted: boolean;
  readonly micPhase: VoiceMicPhase;
  readonly pttActive: boolean;
  readonly micLevel: number;
  readonly phase: VoiceThreadPhase;
  readonly hasError: boolean;
}): { readonly state: VoiceOrbState; readonly badge: VoiceOrbBadge } {
  const muted = input.threadMuted || input.speakerMuted;
  const micOff = input.micTarget && input.micMuted;
  const badge: VoiceOrbBadge =
    input.hasError || input.phase === "error"
      ? "error"
      : input.phase === "needs-input"
        ? "needs-input"
        : muted
          ? "speaker-off"
          : micOff
            ? "mic-off"
            : null;
  if (input.speaking) return { state: input.whisper ? "whisper" : "speaking", badge };
  if (muted) return { state: "muted", badge };
  const hearing =
    input.micTarget &&
    !input.micMuted &&
    (input.micPhase === "speech-detected" || input.pttActive || input.phase === "capturing");
  if (hearing) {
    return { state: input.micLevel >= ORB_TALKING_LEVEL ? "user-speaking" : "user-pause", badge };
  }
  const working =
    input.phase === "sending" ||
    input.phase === "thinking" ||
    (input.micTarget && (input.micPhase === "processing" || input.micPhase === "starting"));
  if (working) return { state: "working", badge };
  if (micOff) return { state: "muted", badge };
  return { state: "idle", badge };
}

/** Call Desk orb: the phone call's phase mapped onto the same mouths. */
export function callDeskOrbView(input: {
  readonly phase: CallDeskPhase;
  readonly micMuted: boolean;
  readonly speakerMuted: boolean;
  readonly micLevel: number;
  readonly talkedRecently: boolean;
  readonly offline: boolean;
  readonly hasError: boolean;
}): { readonly state: VoiceOrbState; readonly badge: VoiceOrbBadge } {
  const live = input.phase !== "idle" && input.phase !== "error";
  const badge: VoiceOrbBadge =
    input.phase === "error" || (input.hasError && live)
      ? "error"
      : input.offline
        ? "needs-input"
        : live && input.speakerMuted
          ? "speaker-off"
          : live && input.micMuted
            ? "mic-off"
            : null;
  switch (input.phase) {
    case "connecting":
    case "thinking":
      return { state: "working", badge };
    case "speaking":
      return { state: "speaking", badge };
    case "listening":
      if (input.micMuted) return { state: "muted", badge };
      if (input.micLevel >= ORB_TALKING_LEVEL) return { state: "user-speaking", badge };
      return { state: input.talkedRecently ? "user-pause" : "idle", badge };
    default:
      return { state: "idle", badge };
  }
}
