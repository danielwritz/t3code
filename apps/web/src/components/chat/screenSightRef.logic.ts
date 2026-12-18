// Fork-only: pure parser for Phase 4 `[Screen Sight ref ss_...]` blocks so the thread timeline
// and Design Area can render compact reference chips without exposing raw paths or FPS telemetry.
import { isSafeScreenSightRefId } from "../../voice-mode/screenSight/screenSightBridge";

export interface ParsedScreenSightRef {
  readonly refId: string;
  readonly windowTitle: string | null;
  readonly monitorLabel: string | null;
  readonly durationLabel: string | null;
  readonly keyframeCount: number | null;
  readonly hasClipHint: boolean;
  readonly cursorLabel: string | null;
}

export interface ExtractedScreenSightRefs {
  /** The user's message with `[Screen Sight ref ...]` metadata blocks cleanly removed. */
  readonly cleanText: string;
  readonly refs: ReadonlyArray<ParsedScreenSightRef>;
}

const REF_BLOCK_RE = /\[Screen\s+Sight\s+ref\s+(ss_[A-Za-z0-9_-]{4,64})(?:\s*\|\s*([^\]]*))?\]/gi;
const STRICT_BARE_REF_RE = /\b(ss_\d{8}_\d{6}_[a-z0-9]{4,12})\b/g;
const WINDOW_SEGMENT_RE = /^(?:Window:\s*)?"([^"\r\n]+)"(?:\s*\(([^)\r\n]+)\))?/i;
const DIMENSIONS_RE = /^\d+\s*[x×]\s*\d+(?:\s*px)?$/i;
const DURATION_RE = /\b(\d+(?:\.\d+)?)\s*s\b/i;
const KEYFRAME_COUNT_RE = /\b(\d+)\s*keyframes?\b/i;
const CURSOR_OVER_RE = /\bover\s+(?:(?:UIA\s+)?[A-Za-z]+\s+)?"([^"\r\n]+)"/i;

interface Span {
  readonly start: number;
  readonly end: number;
}

/** Finds fenced code blocks and inline code spans so code discussions are never stripped. */
function codeExclusionSpans(text: string): ReadonlyArray<Span> {
  const spans: Span[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let fence: { marker: string; start: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineEnd = offset + line.length;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1]!.startsWith(fence.marker) && fenceMatch[2]!.trim() === "") {
        spans.push({ start: fence.start, end: lineEnd });
        fence = null;
      }
    } else if (fenceMatch) {
      fence = { marker: fenceMatch[1]!, start: offset };
    } else {
      // Scan inline backtick spans on non-fenced lines.
      let pos = 0;
      while (pos < line.length) {
        const tickStart = line.indexOf("`", pos);
        if (tickStart === -1) break;
        let ticks = 1;
        while (line[tickStart + ticks] === "`") ticks += 1;
        const delimiter = "`".repeat(ticks);
        const closeIndex = line.indexOf(delimiter, tickStart + ticks);
        if (closeIndex === -1) break;
        spans.push({ start: offset + tickStart, end: offset + closeIndex + ticks });
        pos = closeIndex + ticks;
      }
    }
    offset = lineEnd + 1;
  }

  if (fence) {
    spans.push({ start: fence.start, end: text.length });
  }
  return spans;
}

function insideSpans(index: number, spans: ReadonlyArray<Span>): boolean {
  return spans.some((span) => index >= span.start && index < span.end);
}

function parseMonitorLabel(rawParens: string | undefined): string | null {
  if (!rawParens) return null;
  for (const part of rawParens.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || DIMENSIONS_RE.test(trimmed)) continue;
    return trimmed.slice(0, 60);
  }
  return null;
}

function parseSegments(refId: string, body: string): ParsedScreenSightRef {
  let windowTitle: string | null = null;
  let monitorLabel: string | null = null;
  let durationLabel: string | null = null;
  let keyframeCount: number | null = null;
  let hasClipHint = false;
  let cursorLabel: string | null = null;

  for (const rawSegment of body.split("|")) {
    const segment = rawSegment.trim();
    if (!segment) continue;

    // Never expose raw local paths or internal trigger metadata in UI chips.
    if (/^Clip\s+MP4:/i.test(segment)) {
      hasClipHint = true;
      continue;
    }
    if (/^(?:Manifest|Trigger|Keyframes|Pass\s+ref\b)/i.test(segment)) {
      continue;
    }

    if (windowTitle === null) {
      const win = WINDOW_SEGMENT_RE.exec(segment);
      if (win) {
        windowTitle = win[1]!.trim().slice(0, 120) || null;
        monitorLabel = parseMonitorLabel(win[2]);
        continue;
      }
    }

    if (/^Cursor\b/i.test(segment)) {
      const over = CURSOR_OVER_RE.exec(segment);
      if (over) {
        cursorLabel = over[1]!.trim().slice(0, 80) || null;
      }
      continue;
    }

    // Clip / duration / keyframe summary (intentionally ignores any FPS numbers).
    const beforePreroll = segment.replace(/\(\s*pre-?roll[^)]*\)/gi, " ");
    if (durationLabel === null) {
      const dur = DURATION_RE.exec(beforePreroll);
      if (dur) {
        durationLabel = `${dur[1]!}s`;
      }
    }
    if (keyframeCount === null) {
      const kf = KEYFRAME_COUNT_RE.exec(segment);
      if (kf) {
        const parsed = Number(kf[1]);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 12) {
          keyframeCount = parsed;
        }
      }
    }
    if (/\b(?:clip|mp4)\b/i.test(segment)) {
      hasClipHint = true;
    }
  }

  return {
    refId,
    windowTitle,
    monitorLabel,
    durationLabel,
    keyframeCount,
    hasClipHint,
    cursorLabel,
  };
}

/**
 * Extracts valid `[Screen Sight ref ss_...]` blocks outside code fences/spans while preserving
 * the rest of the message text verbatim.
 */
export function extractScreenSightRefs(text: string): ExtractedScreenSightRefs {
  if (!text || !/screen\s+sight\s+ref\s+ss_/i.test(text)) {
    return { cleanText: text, refs: [] };
  }

  const excluded = codeExclusionSpans(text);
  const refs: ParsedScreenSightRef[] = [];
  const seenRefIds = new Set<string>();
  const removals: Span[] = [];

  REF_BLOCK_RE.lastIndex = 0;
  for (const match of text.matchAll(REF_BLOCK_RE)) {
    const index = match.index ?? -1;
    if (index < 0 || insideSpans(index, excluded)) continue;
    const refId = match[1]!;
    if (!isSafeScreenSightRefId(refId)) continue;
    removals.push({ start: index, end: index + match[0].length });
    if (!seenRefIds.has(refId)) {
      seenRefIds.add(refId);
      refs.push(parseSegments(refId, match[2] ?? ""));
    }
  }

  if (removals.length === 0) {
    return { cleanText: text, refs: [] };
  }

  let cursor = 0;
  const parts: string[] = [];
  for (const span of removals) {
    parts.push(text.slice(cursor, span.start));
    cursor = span.end;
  }
  parts.push(text.slice(cursor));

  const cleanText = parts
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { cleanText, refs };
}

/**
 * Finds the newest Screen Sight ref across a list of texts (oldest-first), preferring full
 * `[Screen Sight ref ss_...]` blocks and falling back to strict timestamped `ss_...` tokens.
 */
export function findScreenSightRefInTexts(
  texts: ReadonlyArray<string>,
): ParsedScreenSightRef | null {
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const candidate = texts[i];
    if (!candidate) continue;
    const extracted = extractScreenSightRefs(candidate);
    if (extracted.refs.length > 0) {
      return extracted.refs.at(-1) ?? null;
    }
  }

  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const candidate = texts[i];
    if (!candidate || !candidate.includes("ss_")) continue;
    const excluded = codeExclusionSpans(candidate);
    STRICT_BARE_REF_RE.lastIndex = 0;
    let lastMatch: string | null = null;
    for (const match of candidate.matchAll(STRICT_BARE_REF_RE)) {
      const index = match.index ?? -1;
      if (index < 0 || insideSpans(index, excluded)) continue;
      if (isSafeScreenSightRefId(match[1]!)) {
        lastMatch = match[1]!;
      }
    }
    if (lastMatch !== null) {
      return {
        refId: lastMatch,
        windowTitle: null,
        monitorLabel: null,
        durationLabel: null,
        keyframeCount: null,
        hasClipHint: false,
        cursorLabel: null,
      };
    }
  }

  return null;
}

export function formatScreenSightDuration(durationMs: number | null): string | null {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return `${Math.max(0.1, durationMs / 1000).toFixed(1)}s`;
}

export type ScreenSightKeyframeRole = "preroll" | "trigger" | "peak" | "end" | "custom";

export function classifyScreenSightKeyframeRole(role: string): ScreenSightKeyframeRole {
  const key = role.trim().toLowerCase();
  if (key === "preroll" || key === "trigger" || key === "peak" || key === "end") return key;
  return "custom";
}
