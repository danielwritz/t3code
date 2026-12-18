import { commands, page } from "vite-plus/test/browser";

export type BeforeAfterSide = "before" | "after";

export type SpotTarget = string | Element | (() => Element | null);

export interface MeasuredSpot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface BeforeAfterFrame {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly scale: number;
  readonly scroll: { readonly x: number; readonly y: number };
  readonly fullPage: false;
  readonly area: null;
}

export interface BeforeAfterShotMetadata {
  readonly image: string;
  readonly side: BeforeAfterSide;
  readonly viewport: string;
  readonly scale: number;
  readonly frame: BeforeAfterFrame;
  readonly spots: Record<string, MeasuredSpot>;
  readonly visibleText: string;
}

export interface CaptureBeforeAfterShotOptions {
  /** Base name without extension (e.g. "desktop" -> __screenshots__/desktop.png + desktop.json). */
  readonly name: string;
  readonly side: BeforeAfterSide;
  /** Map from spec spot key to CSS selector, Element, or resolver function. */
  readonly spots: Readonly<Record<string, SpotTarget>>;
  /** Optional viewport resize before measuring and capturing. */
  readonly viewport?: { readonly width: number; readonly height: number } | undefined;
  /** Output folder relative to apps/web root. Defaults to "__screenshots__" so Boat collects both files. */
  readonly dir?: string | undefined;
}

export interface CaptureBeforeAfterShotResult {
  readonly pngPath: string;
  readonly jsonPath: string;
  readonly metadata: BeforeAfterShotMetadata;
}

const SAFE_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_DIR_RE = /^(?:src|__screenshots__|test)(?:\/[a-zA-Z0-9_-]+)*$/;
const NON_TEXT_TAGS = /^(BUTTON|INPUT|TEXTAREA|SELECT|IMG|SVG|CANVAS|VIDEO|IFRAME)$/i;
const NON_TEXT_ROLES = /^(button|textbox|checkbox|radio|switch|combobox|tab|img)$/;

function isTransparent(color: string | null): boolean {
  return !color || color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);
}

/** Tight text bounds for plain labels/headings so arrows land on the words, not blank row width. */
function tightTextRect(element: Element, elementRect: DOMRect): DOMRect | null {
  if (NON_TEXT_TAGS.test(element.tagName)) return null;
  if (NON_TEXT_ROLES.test(element.getAttribute("role") ?? "")) return null;
  const style = getComputedStyle(element);
  const hasBorder = (["Top", "Right", "Bottom", "Left"] as const).some(
    (edge) => parseFloat(style[`border${edge}Width`]) > 0,
  );
  if (
    !isTransparent(style.backgroundColor) ||
    style.backgroundImage !== "none" ||
    hasBorder ||
    style.boxShadow !== "none"
  ) {
    return null;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  const textRect = range.getBoundingClientRect();
  if (
    !(textRect.width > 0 && textRect.height > 0) ||
    textRect.width * textRect.height > 0.8 * elementRect.width * elementRect.height
  ) {
    return null;
  }
  return textRect;
}

function resolveElement(key: string, target: SpotTarget): Element {
  const element =
    typeof target === "string"
      ? document.querySelector(target)
      : typeof target === "function"
        ? target()
        : target;
  if (!element) {
    throw new Error(
      `beforeAfterProof: spot "${key}" not found${typeof target === "string" ? ` (${target})` : ""}`,
    );
  }
  return element;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Measure named DOM spots in picture pixels (`getBoundingClientRect() * devicePixelRatio`). */
export function measureBeforeAfterSpots(
  spots: Readonly<Record<string, SpotTarget>>,
  scale = window.devicePixelRatio || 1,
): Record<string, MeasuredSpot> {
  const entries = Object.entries(spots);
  if (entries.length === 0) {
    throw new Error("beforeAfterProof: at least one spot is required");
  }
  const maxW = window.innerWidth * scale;
  const maxH = window.innerHeight * scale;
  const out: Record<string, MeasuredSpot> = {};
  for (const [key, target] of entries) {
    const element = resolveElement(key, target);
    const elementRect = element.getBoundingClientRect();
    if (!(elementRect.width > 0 && elementRect.height > 0)) {
      throw new Error(`beforeAfterProof: spot "${key}" has zero size (hidden or empty)`);
    }
    const rect = tightTextRect(element, elementRect) ?? elementRect;
    const box: MeasuredSpot = {
      x: round2(rect.left * scale),
      y: round2(rect.top * scale),
      w: round2(rect.width * scale),
      h: round2(rect.height * scale),
    };
    if (box.x < -0.5 || box.y < -0.5 || box.x + box.w > maxW + 0.5 || box.y + box.h > maxH + 0.5) {
      throw new Error(
        `beforeAfterProof: spot "${key}" (${box.x},${box.y} ${box.w}x${box.h}) is outside the ${Math.round(maxW)}x${Math.round(maxH)} viewport`,
      );
    }
    out[key] = {
      x: Math.max(0, box.x),
      y: Math.max(0, box.y),
      w: box.w,
      h: box.h,
    };
  }
  return out;
}

function readVisibleText(): string {
  const text = document.body?.innerText ?? "";
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 16_000);
}

/**
 * Capture one whole unmarked PNG plus its measured-spot JSON sidecar for the `before-after` viewer.
 * Both files default to `__screenshots__/` so Boat proof jobs collect them cleanly.
 */
export async function captureBeforeAfterShot(
  options: CaptureBeforeAfterShotOptions,
): Promise<CaptureBeforeAfterShotResult> {
  const { name, side, spots, viewport, dir = "__screenshots__" } = options;
  if (!SAFE_NAME_RE.test(name) || name === "manifest") {
    throw new Error(
      `beforeAfterProof: invalid shot name "${name}" (use letters, digits, _ or -, no extension, not "manifest")`,
    );
  }
  if (!SAFE_DIR_RE.test(dir)) {
    throw new Error(
      `beforeAfterProof: output dir "${dir}" must be under __screenshots__, src, or test`,
    );
  }
  if (viewport) {
    await page.viewport(viewport.width, viewport.height);
  }
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const scale = window.devicePixelRatio || 1;
  const measuredBefore = measureBeforeAfterSpots(spots, scale);
  const pngPath = `${dir}/${name}.png`;
  const jsonPath = `${dir}/${name}.json`;

  await page.screenshot({ path: pngPath });

  const measuredAfter = measureBeforeAfterSpots(spots, scale);
  for (const [key, beforeBox] of Object.entries(measuredBefore)) {
    const afterBox = measuredAfter[key];
    if (
      !afterBox ||
      Math.max(
        Math.abs(beforeBox.x - afterBox.x),
        Math.abs(beforeBox.y - afterBox.y),
        Math.abs(beforeBox.w - afterBox.w),
        Math.abs(beforeBox.h - afterBox.h),
      ) > 2
    ) {
      throw new Error(`beforeAfterProof: spot "${key}" moved while taking ${pngPath}`);
    }
  }

  const metadata: BeforeAfterShotMetadata = {
    image: `${name}.png`,
    side,
    viewport: `${width}x${height}`,
    scale,
    frame: {
      viewport: { width, height },
      scale,
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      fullPage: false,
      area: null,
    },
    spots: measuredBefore,
    visibleText: readVisibleText(),
  };

  await commands.writeFile(jsonPath, `${JSON.stringify(metadata, null, 2)}\n`);
  return { pngPath, jsonPath, metadata };
}
