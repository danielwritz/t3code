// Fork-only: where the Voice Orbs sit. Pure maths over rectangles the dock measures from T3's chat pane.
import { CAPTION_BOX_PX } from "./voiceCaptionStyle";

/** What the dock measured from the chat pane, in viewport pixels. */
export interface OrbAnchor {
  /** Top of everything stacked on the composer: question box, approval cards, banners, scroll-to-end. */
  readonly stackTop: number;
  /** Left and right edges of the composer stack, which T3 centres in the chat pane. */
  readonly stackLeft: number;
  readonly stackRight: number;
  /** Top of the chat pane's free area (under its header). */
  readonly paneTop: number;
}

export type OrbPlacement =
  | {
      /** Centred over the composer stack, subtitle under the orbs. */
      readonly mode: "above";
      readonly centerX: number;
      /** CSS `bottom` of the cluster box (the orb row), from the viewport's bottom edge. */
      readonly bottom: number;
    }
  | {
      /** No room above the stack: a small row on the stack's top-left edge. */
      readonly mode: "compact";
      readonly left: number;
      readonly bottom: number;
    };

/** Gap between the subtitle line and the top of the composer stack. */
export const ORB_STACK_GAP_PX = 8;
/** Room under the orb row for the speaker caption, the tallest line that hangs there. */
export const ORB_SUBTITLE_ROOM_PX = CAPTION_BOX_PX;
/** Free timeline the orbs leave above themselves before they give up and shrink. */
const ORB_MIN_TIMELINE_PX = 96;
/** Below this pane width the full cluster covers most of the timeline, so the small row is used. */
const ORB_COMPACT_BELOW_WIDTH_PX = 480;
/** Inset of the small row from the stack's left edge, past the composer's rounded corner. */
export const ORB_COMPACT_INSET_PX = 12;

export function placeOrbs(input: {
  readonly anchor: OrbAnchor;
  readonly viewportHeight: number;
  /** Height of the full orb row. */
  readonly rowHeight: number;
}): OrbPlacement {
  const { anchor, viewportHeight, rowHeight } = input;
  const bottom = viewportHeight - anchor.stackTop + ORB_STACK_GAP_PX;
  const needed = rowHeight + ORB_SUBTITLE_ROOM_PX + ORB_STACK_GAP_PX + ORB_MIN_TIMELINE_PX;
  const roomy =
    anchor.stackTop - anchor.paneTop >= needed &&
    anchor.stackRight - anchor.stackLeft >= ORB_COMPACT_BELOW_WIDTH_PX;
  if (roomy) {
    return {
      mode: "above",
      centerX: Math.round((anchor.stackLeft + anchor.stackRight) / 2),
      bottom: Math.round(bottom + ORB_SUBTITLE_ROOM_PX),
    };
  }
  return {
    mode: "compact",
    left: Math.round(anchor.stackLeft + ORB_COMPACT_INSET_PX),
    bottom: Math.round(bottom),
  };
}

/** The spot the orbs had before the dock could measure a composer (e.g. outside a thread). */
export function fallbackOrbPlacement(viewport: {
  readonly width: number;
  readonly height: number;
}): OrbPlacement {
  return { mode: "above", centerX: Math.round(viewport.width / 2), bottom: 160 };
}

/**
 * Keeps a floating element `widthCss` wide fully on screen while it stays centred on the cluster, whose
 * on-screen left edge is the CSS length `clusterLeftCss` (`50%` there is half the cluster's width).
 * Returns a CSS `left` for an element inside the cluster.
 */
export function edgeClampedLeftAt(widthCss: string, clusterLeftCss: string): string {
  const left = `(${clusterLeftCss})`;
  return `calc(clamp(0.5rem, calc(${left} + 50% - ${widthCss} / 2), calc(100vw - ${widthCss} - 0.5rem)) - ${left})`;
}
