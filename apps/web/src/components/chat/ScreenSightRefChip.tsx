// Fork-only: compact Screen Sight v2 reference chip (collapsed by default, zero auto-fetch,
// zero FPS clutter) with authenticated on-click 4-keyframe filmstrip and on-demand MP4 scrub.
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  FilmIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  ScanEyeIcon,
} from "lucide-react";
import { createContext, use, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { appScreenSightRefReader } from "../../voice-mode/screenSight/screenSightApp";
import type {
  ScreenSightRefReader,
  ScreenSightV2ManifestKeyframe,
  ScreenSightV2RefManifest,
} from "../../voice-mode/screenSight/screenSightBridge";
import { Button } from "../ui/button";
import {
  classifyScreenSightKeyframeRole,
  formatScreenSightDuration,
  type ParsedScreenSightRef,
} from "./screenSightRef.logic";

/** Allows timeline and Design Area browser tests to provide a deterministic reader without `vi.mock`. */
export const ScreenSightRefReaderContext =
  createContext<ScreenSightRefReader>(appScreenSightRefReader);

interface LoadedKeyframe {
  readonly meta: ScreenSightV2ManifestKeyframe;
  readonly url: string;
}

type PreviewState =
  | { readonly status: "loading" }
  | { readonly status: "offline" }
  | { readonly status: "not_found" }
  | {
      readonly status: "ready";
      readonly manifest: ScreenSightV2RefManifest;
      readonly keyframes: ReadonlyArray<LoadedKeyframe>;
    };

type ClipState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "unavailable"; readonly reason: "not_found" | "offline" };

function defaultSelectedIndex(keyframes: ReadonlyArray<LoadedKeyframe>): number {
  const peakIndex = keyframes.findIndex((kf) => kf.meta.role.toLowerCase() === "peak");
  return peakIndex >= 0 ? peakIndex : 0;
}

function trackBlobUrl(urls: Set<string>, blob: Blob): string {
  const url = URL.createObjectURL(blob);
  urls.add(url);
  return url;
}

function revokeBlobUrl(urls: Set<string>, url: string | null): void {
  if (!url) return;
  if (urls.delete(url)) {
    URL.revokeObjectURL(url);
  }
}

function revokeTrackedBlobUrls(urls: Set<string>): void {
  for (const url of urls) {
    URL.revokeObjectURL(url);
  }
  urls.clear();
}

function useKeyframeRoleLabel() {
  const gt = useGT();
  return (role: string, index: number): string => {
    const kind = classifyScreenSightKeyframeRole(role);
    if (kind === "preroll") return gt`Pre-roll`;
    if (kind === "trigger") return gt`Trigger`;
    if (kind === "peak") return gt`Peak`;
    if (kind === "end") return gt`End`;
    return gt`Frame ${{ number: index + 1 }}`;
  };
}

/**
 * Expanded authenticated preview panel (4-keyframe filmstrip + on-demand MP4 `<video controls>`).
 * Mounts only while expanded; revokes every created object URL on collapse or unmount.
 */
export function ScreenSightRefPreviewPanel(props: {
  readonly parsed: ParsedScreenSightRef;
  readonly reader?: ScreenSightRefReader | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const roleLabelFor = useKeyframeRoleLabel();
  const contextReader = use(ScreenSightRefReaderContext);
  const reader = props.reader ?? contextReader;

  const [reloadNonce, setReloadNonce] = useState(0);
  const [preview, setPreview] = useState<PreviewState>({ status: "loading" });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [clip, setClip] = useState<ClipState>({ status: "idle" });

  const objectUrlsRef = useRef<Set<string>>(new Set());
  const clipUrlRef = useRef<string | null>(null);
  const clipLoadIdRef = useRef(0);
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads authenticated ref manifest and keyframe blobs from the local loopback bridge only while expanded, revoking all object URLs on collapse/unmount
  useEffect(() => {
    mountedRef.current = true;
    const urls = objectUrlsRef.current;
    let cancelled = false;

    const load = async (attempt: number) => {
      if (attempt < 0) return;
      revokeTrackedBlobUrls(urls);
      clipUrlRef.current = null;
      setPreview({ status: "loading" });
      setClip({ status: "idle" });
      setSelectedIndex(0);

      const manifestResult = await reader.getRefManifest(props.parsed.refId);
      if (cancelled || !mountedRef.current) return;

      if (manifestResult.status === "offline") {
        setPreview({ status: "offline" });
        return;
      }
      if (manifestResult.status === "not_found") {
        setPreview({ status: "not_found" });
        return;
      }

      const { manifest } = manifestResult;
      const frameEntries = manifest.keyframes.slice(0, 4);
      const settled = await Promise.all(
        frameEntries.map(async (meta) => {
          const asset = await reader.getRefAssetBlob(props.parsed.refId, meta.filename);
          if (asset.status !== "ok") return null;
          if (cancelled || !mountedRef.current) return null;
          return { meta, url: trackBlobUrl(urls, asset.blob) } satisfies LoadedKeyframe;
        }),
      );
      if (cancelled || !mountedRef.current) {
        revokeTrackedBlobUrls(urls);
        clipUrlRef.current = null;
        return;
      }
      const loaded = settled.filter((item): item is LoadedKeyframe => item !== null);
      setSelectedIndex(defaultSelectedIndex(loaded));
      setPreview({ status: "ready", manifest, keyframes: loaded });
    };

    void load(reloadNonce);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      clipLoadIdRef.current += 1;
      revokeTrackedBlobUrls(urls);
      clipUrlRef.current = null;
    };
  }, [props.parsed.refId, reader, reloadNonce]);

  const loadClip = async () => {
    const loadId = clipLoadIdRef.current + 1;
    clipLoadIdRef.current = loadId;
    if (clipUrlRef.current) {
      revokeBlobUrl(objectUrlsRef.current, clipUrlRef.current);
      clipUrlRef.current = null;
    }
    setClip({ status: "loading" });
    const result = await reader.getRefAssetBlob(props.parsed.refId, "burst.mp4");
    if (!mountedRef.current || clipLoadIdRef.current !== loadId) {
      return;
    }
    if (result.status !== "ok") {
      setClip({ status: "unavailable", reason: result.status });
      return;
    }
    const url = trackBlobUrl(objectUrlsRef.current, result.blob);
    clipUrlRef.current = url;
    setClip({ status: "ready", url });
  };

  const hideClip = () => {
    clipLoadIdRef.current += 1;
    if (clipUrlRef.current) {
      revokeBlobUrl(objectUrlsRef.current, clipUrlRef.current);
      clipUrlRef.current = null;
    }
    setClip({ status: "idle" });
  };

  if (preview.status === "loading") {
    return (
      <div
        data-screen-sight-panel="loading"
        className={cn(
          "flex items-center gap-2 border-t border-border/60 px-2.5 py-2.5 text-xs text-muted-foreground",
          props.className,
        )}
      >
        <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin" />
        <span>{gt`Loading Screen Sight preview…`}</span>
      </div>
    );
  }

  if (preview.status === "not_found") {
    return (
      <div
        data-screen-sight-panel="expired"
        className={cn(
          "border-t border-border/60 px-2.5 py-2 text-xs text-muted-foreground",
          props.className,
        )}
      >
        {gt`This Screen Sight clip is no longer on this PC (kept up to 72 hours).`}
      </div>
    );
  }

  if (preview.status === "offline") {
    return (
      <div
        data-screen-sight-panel="offline"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2.5 py-2 text-xs text-muted-foreground",
          props.className,
        )}
      >
        <span>{gt`Local Screen Sight preview is unavailable while the overlay is off.`}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-screen-sight-retry=""
          onClick={() => setReloadNonce((n) => n + 1)}
        >
          <RefreshCwIcon aria-hidden className="size-3" />
          {gt`Retry`}
        </Button>
      </div>
    );
  }

  const { manifest, keyframes } = preview;
  const activeFrame = keyframes[selectedIndex] ?? keyframes[0] ?? null;
  const durationLabel =
    formatScreenSightDuration(manifest.durationMs) ?? props.parsed.durationLabel;
  const focusLabel = manifest.cursorFocusLabel ?? props.parsed.cursorLabel;
  const clipStatus = manifest.clipMp4?.status ?? "none";

  return (
    <div
      data-screen-sight-panel="ready"
      className={cn(
        "flex flex-col gap-2.5 border-t border-border/60 px-2.5 py-2.5 text-xs",
        props.className,
      )}
    >
      {activeFrame ? (
        <div
          data-screen-sight-active-frame={activeFrame.meta.filename}
          className="overflow-hidden rounded-lg border border-border/75 bg-muted/30"
        >
          <img
            src={activeFrame.url}
            alt={gt`Screen Sight ${{ role: roleLabelFor(activeFrame.meta.role, selectedIndex) }} frame`}
            className="block max-h-60 w-full bg-black/5 object-contain dark:bg-black/30"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-background/80 px-2 py-1 text-2xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {roleLabelFor(activeFrame.meta.role, selectedIndex)}
            </span>
            {focusLabel ? (
              <span className="truncate">{gt`Focused: "${{ label: focusLabel }}"`}</span>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">{gt`No keyframe images are saved for this clip.`}</p>
      )}

      {keyframes.length > 0 ? (
        <div
          role="group"
          aria-label={gt`Screen Sight keyframes`}
          data-screen-sight-filmstrip=""
          className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
        >
          {keyframes.map((frame, index) => {
            const roleLabel = roleLabelFor(frame.meta.role, index);
            const isSelected = index === selectedIndex;
            return (
              <button
                key={frame.meta.filename}
                type="button"
                aria-pressed={isSelected}
                data-screen-sight-frame={frame.meta.filename}
                onClick={() => setSelectedIndex(index)}
                className={cn(
                  "group/kf flex flex-col overflow-hidden rounded-md border text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  isSelected
                    ? "border-primary ring-1 ring-primary/40"
                    : "border-border/70 hover:border-foreground/30",
                )}
              >
                <img
                  src={frame.url}
                  alt={gt`${{ role: roleLabel }} thumbnail`}
                  className="aspect-video w-full bg-muted/40 object-cover"
                />
                <span className="truncate bg-background/80 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground group-hover/kf:text-foreground">
                  {roleLabel}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {clipStatus === "ready" ? (
            clip.status === "ready" ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-screen-sight-hide-clip=""
                onClick={hideClip}
              >
                <FilmIcon aria-hidden className="size-3" />
                {gt`Hide clip`}
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={clip.status === "loading"}
                data-screen-sight-play-clip=""
                onClick={() => void loadClip()}
              >
                {clip.status === "loading" ? (
                  <LoaderCircleIcon aria-hidden className="size-3 animate-spin" />
                ) : (
                  <FilmIcon aria-hidden className="size-3" />
                )}
                {durationLabel ? gt`Play ${{ duration: durationLabel }} clip` : gt`Play clip`}
              </Button>
            )
          ) : clipStatus === "encoding" ? (
            <>
              <span className="text-muted-foreground">{gt`Clip is still preparing…`}</span>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                data-screen-sight-refresh-clip=""
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshCwIcon aria-hidden className="size-3" />
                {gt`Refresh`}
              </Button>
            </>
          ) : null}
          {clip.status === "unavailable" ? (
            <span className="text-muted-foreground" data-screen-sight-clip-unavailable="">
              {clip.reason === "not_found"
                ? gt`Clip file is no longer saved on this PC.`
                : gt`Could not load clip while the overlay is off.`}
            </span>
          ) : null}
        </div>
        {manifest.monitorLabel ? (
          <span className="text-2xs text-muted-foreground">{manifest.monitorLabel}</span>
        ) : null}
      </div>

      {clip.status === "ready" ? (
        <div className="overflow-hidden rounded-lg border border-border/75 bg-black">
          <video
            controls
            playsInline
            preload="metadata"
            src={clip.url}
            aria-label={gt`Screen Sight clip preview`}
            data-screen-sight-video=""
            className="block max-h-64 w-full"
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Compact collapsed-by-default Screen Sight reference chip for user turns in the thread timeline.
 * Never fetches assets until Daniel clicks it, and never renders FPS telemetry or local paths.
 */
export function ScreenSightRefChip(props: {
  readonly parsed: ParsedScreenSightRef;
  readonly reader?: ScreenSightRefReader | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);

  const summaryParts: string[] = [];
  if (props.parsed.durationLabel) summaryParts.push(props.parsed.durationLabel);
  if (props.parsed.keyframeCount !== null) {
    summaryParts.push(
      props.parsed.keyframeCount === 1
        ? gt`1 frame`
        : gt`${{ count: props.parsed.keyframeCount }} frames`,
    );
  }
  const summary = summaryParts.join(" · ");

  return (
    <div
      data-screen-sight-chip={props.parsed.refId}
      className={cn(
        "mt-1.5 overflow-hidden rounded-xl border border-border/75 bg-background/75 text-foreground",
        props.className,
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        data-scroll-anchor-ignore
        data-screen-sight-toggle=""
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
      >
        <ScanEyeIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate" data-thread-find-text="true">
          <span className="font-medium text-foreground">{gt`Screen Sight`}</span>
          {props.parsed.windowTitle ? (
            <>
              <span aria-hidden className="text-muted-foreground">
                {" · "}
              </span>
              <span className="text-foreground/90">{props.parsed.windowTitle}</span>
            </>
          ) : null}
          {summary ? (
            <>
              <span aria-hidden className="text-muted-foreground">
                {" · "}
              </span>
              <span className="text-muted-foreground tabular-nums">{summary}</span>
            </>
          ) : null}
          {props.parsed.cursorLabel ? (
            <>
              <span aria-hidden className="text-muted-foreground">
                {" · "}
              </span>
              <span className="text-muted-foreground">
                {gt`Focused: "${{ label: props.parsed.cursorLabel }}"`}
              </span>
            </>
          ) : null}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-muted-foreground">
          {expanded ? gt`Hide` : gt`Preview`}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
          />
        </span>
      </button>
      {expanded ? <ScreenSightRefPreviewPanel parsed={props.parsed} reader={props.reader} /> : null}
    </div>
  );
}
