// Fork-only: the Voice Orb colours and shapes a user can pick, and the defaults.
// Shape and colour are independent: any palette can wear any shape.

/** Colour family of an orb: a soft fill, a deeper speaking fill, and a dark ink. */
export type VoiceOrbPalette = "amber" | "peach" | "cyan" | "violet" | "mint" | "rose";

/** Soft geometric silhouette of an orb. */
export type VoiceOrbShape = "circle" | "squircle" | "diamond" | "hexagon" | "triangle" | "clover";

/** Per-thread override: either part may be left to the thread default. */
export interface VoiceOrbAppearanceOverride {
  readonly palette?: VoiceOrbPalette;
  readonly shape?: VoiceOrbShape;
}

/** Every palette, in the order the pickers show them. */
export const ORB_PALETTES: ReadonlyArray<VoiceOrbPalette> = [
  "amber",
  "peach",
  "cyan",
  "violet",
  "mint",
  "rose",
];

/** Every shape, in the order the pickers show them. */
export const ORB_SHAPE_KINDS: ReadonlyArray<VoiceOrbShape> = [
  "circle",
  "squircle",
  "diamond",
  "hexagon",
  "triangle",
  "clover",
];

/** Daniel's handcrafted Call Desk orb: an amber hexagon. */
export const DEFAULT_CALL_DESK_ORB_PALETTE: VoiceOrbPalette = "amber";
export const DEFAULT_CALL_DESK_ORB_SHAPE: VoiceOrbShape = "hexagon";

export function isVoiceOrbPalette(value: unknown): value is VoiceOrbPalette {
  return typeof value === "string" && (ORB_PALETTES as ReadonlyArray<string>).includes(value);
}

export function isVoiceOrbShape(value: unknown): value is VoiceOrbShape {
  return typeof value === "string" && (ORB_SHAPE_KINDS as ReadonlyArray<string>).includes(value);
}

/** Keeps only valid per-thread overrides; drops entries that set nothing. */
export function sanitizePerThreadOrb(
  raw: unknown,
): Readonly<Record<string, VoiceOrbAppearanceOverride>> {
  const result: Record<string, VoiceOrbAppearanceOverride> = {};
  if (!raw || typeof raw !== "object") return result;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const palette = isVoiceOrbPalette(entry.palette) ? entry.palette : undefined;
    const shape = isVoiceOrbShape(entry.shape) ? entry.shape : undefined;
    if (!palette && !shape) continue;
    result[key] = { ...(palette ? { palette } : {}), ...(shape ? { shape } : {}) };
  }
  return result;
}
