// Fork-only: shape and colour pickers for the Voice Orbs, shared by Settings → Voice, the thread
// voice settings popover, and the Call Desk card. Colours come from voiceOrbs.css data attributes,
// so no raw colour classes live here.
import { useGT } from "gt-react";
import { ShuffleIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  ORB_PALETTES,
  ORB_SHAPE_KINDS,
  buildShapePath,
  type VoiceOrbPalette,
  type VoiceOrbShape,
} from "./voiceOrbModel";
import "./voiceOrbs.css";

const AUTO = "auto";

export function useOrbShapeLabels(): Readonly<Record<VoiceOrbShape, string>> {
  const gt = useGT();
  return {
    circle: gt`Circle`,
    squircle: gt`Squircle`,
    diamond: gt`Diamond`,
    hexagon: gt`Hexagon`,
    triangle: gt`Triangle`,
    clover: gt`Clover`,
  };
}

export function useOrbPaletteLabels(): Readonly<Record<VoiceOrbPalette, string>> {
  const gt = useGT();
  return {
    amber: gt`Amber`,
    peach: gt`Peach`,
    cyan: gt`Cyan`,
    violet: gt`Violet`,
    mint: gt`Mint`,
    rose: gt`Rose`,
  };
}

/** A small orb silhouette: filled in `palette` when given, else traced in the text colour. */
export function OrbShapeIcon(props: {
  readonly shape: VoiceOrbShape;
  readonly palette?: VoiceOrbPalette | null;
  readonly className?: string;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      data-orb-swatch={props.palette ? "fill" : "plain"}
      data-voice-orb-palette={props.palette ?? undefined}
      data-orb-swatch-shape={props.shape}
      className={cn("size-4 shrink-0 overflow-visible", props.className)}
    >
      <path d={buildShapePath(props.shape, 10, 10, 7.6)} strokeWidth={1.4} />
    </svg>
  );
}

/** Picks one of the six shapes, or "Auto" when `allowAuto`. */
export function OrbShapePicker(props: {
  readonly value: VoiceOrbShape | typeof AUTO;
  readonly onChange: (value: VoiceOrbShape | typeof AUTO) => void;
  readonly label: string;
  /** Tints the icons in this colour, so the pick previews in place. */
  readonly palette?: VoiceOrbPalette | null;
  readonly allowAuto?: boolean;
  /** Icons only, for tight cards; names stay in the accessible label and tooltip. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const labels = useOrbShapeLabels();
  return (
    <ToggleGroup
      aria-label={props.label}
      data-orb-shape-picker
      value={[props.value]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === AUTO || ORB_SHAPE_KINDS.includes(value as VoiceOrbShape)) {
          props.onChange(value as VoiceOrbShape | typeof AUTO);
        }
      }}
      className="flex-wrap"
    >
      {props.allowAuto ? (
        <ToggleGroupItem value={AUTO} aria-label={gt`Auto shape`} title={gt`Auto`}>
          <ShuffleIcon aria-hidden className="size-3.5" />
          {props.compact ? null : gt`Auto`}
        </ToggleGroupItem>
      ) : null}
      {ORB_SHAPE_KINDS.map((shape) => (
        <ToggleGroupItem
          key={shape}
          value={shape}
          aria-label={labels[shape]}
          title={labels[shape]}
          data-orb-shape-option={shape}
        >
          <OrbShapeIcon shape={shape} palette={props.palette ?? null} />
          {props.compact ? null : labels[shape]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Picks one of the six colours, or "Auto" when `allowAuto`. */
export function OrbPalettePicker(props: {
  readonly value: VoiceOrbPalette | typeof AUTO;
  readonly onChange: (value: VoiceOrbPalette | typeof AUTO) => void;
  readonly label: string;
  /** Draws each swatch in this shape, so the pick previews in place. */
  readonly shape?: VoiceOrbShape | null;
  readonly allowAuto?: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const labels = useOrbPaletteLabels();
  return (
    <ToggleGroup
      aria-label={props.label}
      data-orb-palette-picker
      value={[props.value]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === AUTO || ORB_PALETTES.includes(value as VoiceOrbPalette)) {
          props.onChange(value as VoiceOrbPalette | typeof AUTO);
        }
      }}
      className="flex-wrap"
    >
      {props.allowAuto ? (
        <ToggleGroupItem value={AUTO} aria-label={gt`Auto colour`} title={gt`Auto`}>
          <ShuffleIcon aria-hidden className="size-3.5" />
          {props.compact ? null : gt`Auto`}
        </ToggleGroupItem>
      ) : null}
      {ORB_PALETTES.map((palette) => (
        <ToggleGroupItem
          key={palette}
          value={palette}
          aria-label={labels[palette]}
          title={labels[palette]}
          data-orb-palette-option={palette}
        >
          <OrbShapeIcon shape={props.shape ?? "circle"} palette={palette} />
          {props.compact ? null : labels[palette]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
