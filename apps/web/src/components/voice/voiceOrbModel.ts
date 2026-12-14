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

/** SVG canvas: a 46px shape inside a 62×48 box, so the mouth reaches just past the shape. */
export const ORB_CANVAS = { width: 62, height: 48, cx: 31, cy: 24, radius: 23 } as const;

export const ORB_BAR_COUNT = 13;
const BAR_SPACING = 4.3;
const BAR_DOT = 0.01;
const BAR_MAX_HALF = 16;
const WAVE_START = 3;
const WAVE_END = ORB_CANVAS.width - 3;
const WAVE_STEPS = 48;
/** Tallest speaking wave, in px from the centre line. */
const WAVE_MAX_AMP = 15.5;
/** Speaking wave flow, radians per second, before the voice's tone speeds or slows it. */
const WAVE_SPEED = 8.2;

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

/** Tone used when the audio gives no reading: halfway between deep and bright. */
export const ORB_NEUTRAL_TONE = 0.5;

// Shapes

/** Every voice has its own soft geometric silhouette. */
export type VoiceOrbShape = "circle" | "squircle" | "diamond" | "hexagon" | "triangle" | "clover";

export const ORB_SHAPES: Readonly<Record<VoiceOrbPalette, VoiceOrbShape>> = {
  peach: "circle",
  cyan: "squircle",
  violet: "diamond",
  amber: "hexagon",
  mint: "triangle",
  rose: "clover",
};

function point(x: number, y: number): string {
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

/** A closed polygon whose corners are rounded with one quadratic curve each. */
function roundedPolygonPath(
  cx: number,
  cy: number,
  r: number,
  sides: number,
  startAngle: number,
  cornerRatio: number,
): string {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let index = 0; index < sides; index++) {
    const angle = startAngle + (index * Math.PI * 2) / sides;
    xs.push(cx + Math.cos(angle) * r);
    ys.push(cy + Math.sin(angle) * r);
  }
  let d = "";
  for (let index = 0; index < sides; index++) {
    const prev = (index - 1 + sides) % sides;
    const next = (index + 1) % sides;
    const x = xs[index]!;
    const y = ys[index]!;
    const v1x = xs[prev]! - x;
    const v1y = ys[prev]! - y;
    const v2x = xs[next]! - x;
    const v2y = ys[next]! - y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    const cut = Math.min(l1, l2) * cornerRatio;
    d += `${index === 0 ? "M" : "L"}${point(x + (v1x / l1) * cut, y + (v1y / l1) * cut)}`;
    d += `Q${point(x, y)} ${point(x + (v2x / l2) * cut, y + (v2y / l2) * cut)}`;
  }
  return `${d}Z`;
}

/** A closed path traced around the centre from a radius-per-angle function. */
function polarPath(
  steps: number,
  at: (cos: number, sin: number, angle: number) => readonly [number, number],
): string {
  let d = "";
  for (let index = 0; index < steps; index++) {
    const angle = (index / steps) * Math.PI * 2;
    const [x, y] = at(Math.cos(angle), Math.sin(angle), angle);
    d += `${index === 0 ? "M" : "L"}${point(x, y)}`;
  }
  return `${d}Z`;
}

/** Closed SVG path for a shape of "radius" `r` centred on (`cx`, `cy`). */
export function buildShapePath(shape: VoiceOrbShape, cx: number, cy: number, r: number): string {
  switch (shape) {
    case "squircle": {
      // Superellipse, n = 3.4: a square with soft, continuous corners.
      const size = r * 0.94;
      const bend = 2 / 3.4;
      return polarPath(48, (cos, sin) => [
        cx + Math.sign(cos) * Math.abs(cos) ** bend * size,
        cy + Math.sign(sin) * Math.abs(sin) ** bend * size,
      ]);
    }
    case "diamond":
      return roundedPolygonPath(cx, cy, r * 1.12, 4, -Math.PI / 2, 0.28);
    case "hexagon":
      return roundedPolygonPath(cx, cy, r * 1.07, 6, -Math.PI / 6, 0.28);
    case "triangle":
      // Point up, nudged down so it sits optically centred on the mouth line.
      return roundedPolygonPath(cx, cy + r * 0.14, r * 1.18, 3, -Math.PI / 2, 0.34);
    case "clover":
      return polarPath(64, (cos, sin, angle) => {
        const radius = r * (0.87 + 0.15 * Math.cos(4 * angle));
        return [cx + cos * radius, cy + sin * radius];
      });
    case "circle": {
      const rr = r.toFixed(2);
      return `M${point(cx - r, cy)}A${rr} ${rr} 0 1 0 ${point(cx + r, cy)}A${rr} ${rr} 0 1 0 ${point(cx - r, cy)}Z`;
    }
  }
}

const shapeCache = new Map<VoiceOrbPalette, { readonly body: string; readonly ring: string }>();

/** The orb's body (disc, glow, clip and mask) and its mic ring, both in the voice's own shape. */
export function orbShapePaths(palette: VoiceOrbPalette): {
  readonly body: string;
  readonly ring: string;
} {
  let paths = shapeCache.get(palette);
  if (!paths) {
    const { cx, cy, radius } = ORB_CANVAS;
    const shape = ORB_SHAPES[palette];
    paths = {
      body: buildShapePath(shape, cx, cy, radius),
      ring: buildShapePath(shape, cx, cy, radius + 3.2),
    };
    shapeCache.set(palette, paths);
  }
  return paths;
}

// Pencil boil

/** Hand-drawn frames each mouth cycles through, like a pencil line redrawn on every frame. */
export const ORB_BOIL_FRAMES = 8;
export const ORB_BOIL_FPS = 8;
export const ORB_BOIL_TICK_MS = 1000 / ORB_BOIL_FPS;
const BOIL_KNOTS = 11;

/** Per-palette frame offset, so orbs side by side never boil in step. */
const BOIL_SALT: Readonly<Record<VoiceOrbPalette, number>> = {
  peach: 0,
  cyan: 3,
  violet: 6,
  amber: 1,
  mint: 4,
  rose: 7,
};

function hash01(seed: number): number {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

interface BoilFrame {
  /** End-to-end lean of the line, px. */
  readonly tilt: number;
  readonly baseY: number;
  readonly xShift: number;
  /** Wobble at evenly spaced knots along the line, px. */
  readonly knots: ReadonlyArray<number>;
  /** Per-bar (and per-dot) nudge. */
  readonly marks: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dh: number }>;
}

const BOIL_TABLE: ReadonlyArray<BoilFrame> = Array.from(
  { length: ORB_BOIL_FRAMES },
  (_, frame) => ({
    tilt: (hash01(frame * 97 + 3) - 0.5) * 1.15,
    baseY: (hash01(frame * 97 + 11) - 0.5) * 0.9,
    xShift: (hash01(frame * 97 + 19) - 0.5) * 0.8,
    knots: Array.from(
      { length: BOIL_KNOTS },
      (_, knot) => (hash01(frame * 313 + knot * 29 + 7) - 0.5) * 1.65,
    ),
    marks: Array.from({ length: ORB_BAR_COUNT }, (_, index) => ({
      dx: (hash01(frame * 509 + index * 17 + 1) - 0.5) * 1.05,
      dy: (hash01(frame * 509 + index * 17 + 5) - 0.5) * 1.35,
      dh: (hash01(frame * 509 + index * 17 + 9) - 0.5) * 1.15,
    })),
  }),
);

function boilFrame(frame: number): BoilFrame {
  const index = ((Math.floor(frame) % ORB_BOIL_FRAMES) + ORB_BOIL_FRAMES) % ORB_BOIL_FRAMES;
  return BOIL_TABLE[index]!;
}

/** Which of the 8 boil frames an orb shows at `nowMs`, stepping every 125 ms. */
export function orbBoilFrame(nowMs: number, palette: VoiceOrbPalette): number {
  return (Math.floor(nowMs / ORB_BOIL_TICK_MS) + BOIL_SALT[palette]) % ORB_BOIL_FRAMES;
}

/** Milliseconds until the boil steps to its next frame. */
export function msToNextBoilTick(nowMs: number): number {
  return ORB_BOIL_TICK_MS - (nowMs % ORB_BOIL_TICK_MS);
}

/** Hand-drawn offset (px) of a line at `u` (0–1 along it), smoothstepped between knots. */
function boilLineY(frame: BoilFrame, u: number, strength: number): number {
  if (strength <= 0) return 0;
  const scaled = u * (BOIL_KNOTS - 1);
  const i0 = Math.floor(scaled);
  const i1 = Math.min(BOIL_KNOTS - 1, i0 + 1);
  const frac = scaled - i0;
  const ease = frac * frac * (3 - 2 * frac);
  const wobble = frame.knots[i0]! * (1 - ease) + frame.knots[i1]! * ease;
  return (frame.baseY + (u - 0.5) * frame.tilt + wobble) * strength;
}

// Mouths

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

/**
 * Target half-height of each bar for a mic level. `t` (seconds) adds a little life, and a brighter
 * `tone` makes the bars flicker faster. Writes into `out` when given, so a loop allocates nothing.
 */
export function barTargets(
  state: VoiceOrbState,
  level: number,
  t: number,
  tone: number = ORB_NEUTRAL_TONE,
  out: number[] = [],
): number[] {
  const clamped = Math.max(0, Math.min(1, level));
  const drive = 0.28 + 0.72 * Math.sqrt(clamped);
  const flicker = 8.5 + Math.max(0, Math.min(1, tone)) * 4.5;
  for (let index = 0; index < ORB_BAR_COUNT; index++) {
    if (state !== "user-speaking") {
      out[index] = BAR_DOT;
      continue;
    }
    const jitter =
      0.7 + 0.3 * Math.sin(t * flicker + index * 1.7) * Math.sin(t * 5.7 + index * 0.9);
    out[index] = Math.max(BAR_DOT, barEnvelope(index) * drive * jitter * BAR_MAX_HALF);
  }
  out.length = ORB_BAR_COUNT;
  return out;
}

/**
 * All bars as one path of vertical strokes; round caps turn a zero-height bar into a dot.
 * `frame` picks the pencil-boil frame: every bar or dot shifts a little, and live bars (`stretch`)
 * also grow or shrink by a hair. `boil` 0 draws them perfectly straight.
 */
export function buildBarsPath(
  halfHeights: ReadonlyArray<number>,
  options: { readonly frame?: number; readonly boil?: number; readonly stretch?: boolean } = {},
): string {
  const { frame = 0, boil = 1, stretch = false } = options;
  const marks = boilFrame(frame).marks;
  const span = (ORB_BAR_COUNT - 1) * BAR_SPACING;
  const left = ORB_CANVAS.cx - span / 2;
  const { cy } = ORB_CANVAS;
  let d = "";
  for (let index = 0; index < halfHeights.length; index++) {
    const mark = marks[index % marks.length]!;
    const x = (left + index * BAR_SPACING + mark.dx * boil).toFixed(2);
    const y = cy + mark.dy * boil;
    const h = Math.max(BAR_DOT, halfHeights[index]! + (stretch ? mark.dh * boil : 0));
    d += `M${x} ${(y - h).toFixed(2)}L${x} ${(y + h).toFixed(2)}`;
  }
  return d;
}

/**
 * One voice's wave signature at `inner` (0–1 across the mouth), roughly -1..1. Each palette has
 * its own rhythm; `tone` (0 deep … 1 bright) stretches deep voices into wide swells and tightens
 * bright ones into quick ripples.
 */
export function voiceWaveValue(
  palette: VoiceOrbPalette,
  inner: number,
  phase: number,
  tone: number = ORB_NEUTRAL_TONE,
): number {
  const stretch = 0.72 + Math.max(0, Math.min(1, tone)) * 0.62;
  const turn = inner * stretch * Math.PI * 2;
  switch (palette) {
    case "cyan": {
      // Rolling swell.
      const th = turn * 2.2 - phase * 0.85;
      return 0.84 * Math.sin(th) + 0.24 * Math.sin(2 * th + 0.7);
    }
    case "violet": {
      // Nimble ripple under a slow travelling envelope.
      const th = turn * 4.8 - phase * 1.15;
      return Math.sin(th) * (0.7 + 0.3 * Math.cos(inner * 3 * Math.PI - phase * 0.35));
    }
    case "amber": {
      // Warm cadence: alternating tall and short peaks.
      const th = turn * 3 - phase * 0.95;
      return 0.68 * Math.sin(th) + 0.4 * Math.sin(2 * th - 0.55);
    }
    case "mint": {
      // Crisp pulse: flattened, rounded crests.
      const th = turn * 2.75 - phase * 0.92;
      return 0.94 * Math.sin(th) - 0.24 * Math.sin(3 * th);
    }
    case "rose": {
      // Twin flutter: a second, slower peak travels through the first.
      const th = turn * 4.1 - phase * 1.05;
      return 0.74 * Math.sin(th) + 0.32 * Math.sin(1.5 * th - phase * 0.45);
    }
    case "peach": {
      // Harmonic sine.
      const th = turn * 3.4 - phase;
      return 0.9 * Math.sin(th) + 0.14 * Math.sin(2 * th);
    }
  }
}

/** How much the pencil boil moves a line in each state. */
function lineBoil(state: VoiceOrbState): number {
  if (state === "muted") return 0.55;
  if (state === "speaking") return 0.95;
  return 1;
}

/**
 * The mouth as one stroke across the orb: the voice's wave in the middle, easing to its ends, with
 * the pencil boil on top. With `amplitude` 0 it is the hand-drawn resting line.
 */
export function buildWavePath(input: {
  readonly amplitude: number;
  readonly phase: number;
  readonly palette?: VoiceOrbPalette;
  readonly tone?: number;
  readonly frame?: number;
  /** Pencil-boil strength; 0 draws a mathematically clean line. */
  readonly boil?: number;
  readonly state?: VoiceOrbState;
}): string {
  const { amplitude, phase, palette = "peach", tone = ORB_NEUTRAL_TONE, frame = 0 } = input;
  const boil = (input.boil ?? 1) * lineBoil(input.state ?? "speaking");
  const sheet = boilFrame(frame);
  const { cy } = ORB_CANVAS;
  const shift = sheet.xShift * boil;
  const waving = amplitude > 0.05;
  let d = "";
  for (let step = 0; step <= WAVE_STEPS; step++) {
    const u = step / WAVE_STEPS;
    const x = WAVE_START + shift + (WAVE_END - WAVE_START) * u;
    // Window keeps the first and last ~12% calm, then eases into the wave.
    const inner = Math.max(0, Math.min(1, (u - 0.12) / 0.76));
    const window = Math.sin(Math.PI * inner) ** 0.9;
    const wave = waving ? amplitude * window * voiceWaveValue(palette, inner, phase, tone) : 0;
    const y = cy + wave + boilLineY(sheet, u, boil);
    d += `${step === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d;
}

/** Wave amplitude (px) for a state and output level. */
export function waveAmplitude(state: VoiceOrbState, level: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, level));
  if (state === "speaking") {
    // Synthetic or quiet levels still keep an organic, speech-like envelope.
    const breath = 0.78 + 0.22 * Math.sin(t * 2.8) * Math.sin(t * 4.3 + 1);
    return (WAVE_MAX_AMP * 0.32 + WAVE_MAX_AMP * 0.68 * Math.sqrt(clamped)) * breath;
  }
  if (state === "whisper") {
    const sway = 0.85 + 0.15 * Math.sin(t * 1.5);
    return (WAVE_MAX_AMP * 0.16 + WAVE_MAX_AMP * 0.18 * Math.sqrt(clamped)) * sway;
  }
  return 0;
}

/**
 * How fast the wave flows (radians per second). Whispers drift; speech rolls; a deep voice rolls
 * slower and a bright one quicker.
 */
export function waveSpeed(state: VoiceOrbState, tone: number = ORB_NEUTRAL_TONE): number {
  const toneSpeed = 0.78 + Math.max(0, Math.min(1, tone)) * 0.48;
  return (state === "whisper" ? WAVE_SPEED * 0.42 : WAVE_SPEED) * toneSpeed;
}

/** First-frame geometry on boil frame 0, also used whole under `prefers-reduced-motion`. */
export function staticOrbGeometry(
  state: VoiceOrbState,
  palette: VoiceOrbPalette = "peach",
  tone: number = ORB_NEUTRAL_TONE,
): {
  readonly bars: string;
  readonly wave: string;
} {
  const sampleLevel = state === "user-speaking" ? 0.55 : state === "speaking" ? 0.6 : 0.3;
  return {
    bars: buildBarsPath(barTargets(state, sampleLevel, 0.4, tone), {
      frame: 0,
      stretch: state === "user-speaking",
    }),
    wave: buildWavePath({
      amplitude: waveAmplitude(state, sampleLevel, 0.4),
      phase: 0.9,
      palette,
      tone,
      frame: 0,
      state,
    }),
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
