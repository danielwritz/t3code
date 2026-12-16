import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ChevronLeftIcon, ImageIcon, MinusIcon, PlusIcon } from "lucide-react";
import {
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { ZoomableImage, type ZoomableImageHandle } from "../chat/ZoomableImage";
import { Button } from "../ui/button";
import { usePortalContainer } from "../ui/portal-container";
import type { Look } from "./pickALook.logic";

interface LookProps {
  readonly looks: ReadonlyArray<Look>;
  readonly question: string;
  /** The thread that asked: its machine serves the pictures. */
  readonly thread: ScopedThreadRef;
  readonly disabled: boolean;
  /** Answers the question with one look. Only the big view's Choose button calls it. */
  readonly onChoose: (value: string) => void;
}

/**
 * A question whose options are pictures: a small picture each, and a big view to choose in. The
 * next question starts fresh, so a big view still closing never reads the new question's looks.
 */
export function PickALookChoices(props: LookProps & { readonly questionId: string }) {
  return <Looks key={props.questionId} {...props} />;
}

function Looks(props: LookProps) {
  const gt = useGT();
  const [open, setOpen] = useState<{ index: number; from: HTMLElement } | null>(null);
  return (
    <div className="px-3 pt-1 pb-3" data-pick-a-look>
      <p className="flex items-center gap-1.5 text-muted-foreground">
        <ImageIcon aria-hidden className="size-3.5" />
        <T>Pick a look</T>
      </p>
      <p className="mt-1 mb-2 text-sm font-medium text-foreground">{props.question}</p>
      <ul className="grid grid-cols-3 gap-2">
        {props.looks.map((look, index) => (
          <li key={look.value} className="min-w-0">
            <button
              type="button"
              aria-label={gt`See ${{ name: look.name }} big`}
              className="block w-full cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted/40 outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={(event) => setOpen({ index, from: event.currentTarget })}
            >
              <LookPicture look={look} thread={props.thread} className="aspect-video" />
            </button>
            <LookName look={look} />
          </li>
        ))}
      </ul>
      {open ? (
        <LookBigView
          key={open.index}
          {...props}
          start={open.index}
          from={open.from}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function LookName({ look }: { look: Look }) {
  return (
    <>
      <p className="mt-1 truncate text-xs font-medium text-foreground">{look.name}</p>
      {look.suggested ? (
        <p className="text-2xs text-muted-foreground">
          <T>Suggested</T>
        </p>
      ) : null}
    </>
  );
}

/** A local picture loads through the asking thread's machine, as chat pictures do. */
function LookSrc({
  look,
  thread,
  children,
}: {
  look: Look;
  thread: ScopedThreadRef;
  children: (src: string | null) => ReactNode;
}) {
  return look.source._tag === "Direct" ? (
    children(look.source.uri)
  ) : (
    <HostLookSrc path={look.source.path} thread={thread}>
      {children}
    </HostLookSrc>
  );
}

function HostLookSrc({
  path,
  thread,
  children,
}: {
  path: string;
  thread: ScopedThreadRef;
  children: (src: string | null) => ReactNode;
}) {
  const state = useAssetUrlState(thread.environmentId, {
    _tag: "media-file",
    threadId: thread.threadId,
    path,
  });
  return children(state._tag === "Success" ? state.url : null);
}

function LookPicture({
  look,
  thread,
  className,
}: {
  look: Look;
  thread: ScopedThreadRef;
  className: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <LookSrc look={look} thread={thread}>
      {(src) =>
        src !== null && failed !== src ? (
          <img
            src={src}
            alt={look.alt}
            draggable={false}
            className={cn("block w-full object-contain", className)}
            onError={() => setFailed(src)}
          />
        ) : (
          <span
            role="img"
            aria-label={look.alt}
            className={cn("flex w-full items-center justify-center", className)}
          >
            <ImageIcon aria-hidden className="size-5 text-muted-foreground/60" />
          </span>
        )
      }
    </LookSrc>
  );
}

const PANEL = "[data-right-panel-surface-content]";

/** The chat space beside the Tasks panel as `top,right`; zeros fill the window, as on a phone. */
function chatSpace(from: HTMLElement) {
  const view = from.ownerDocument.defaultView;
  const panel = from.closest(PANEL)?.getBoundingClientRect();
  if (!view || !panel || view.innerWidth < 640 || panel.left < 320) return "0,0";
  return `${Math.round(panel.top)},${Math.round(view.innerWidth - panel.left)}`;
}

function useChatSpace(from: HTMLElement) {
  const space = useSyncExternalStore(
    (onChange) => {
      const view = from.ownerDocument.defaultView;
      const panel = from.closest(PANEL);
      view?.addEventListener("resize", onChange);
      const stop = panel ? observeResize(panel, onChange) : undefined;
      return () => {
        view?.removeEventListener("resize", onChange);
        stop?.();
      };
    },
    () => chatSpace(from),
  );
  const [top, end] = space.split(",").map(Number);
  return { top: top ?? 0, end: end ?? 0 };
}

type Box = { readonly width: number; readonly height: number };

function LookBigView({
  looks,
  question,
  thread,
  disabled,
  onChoose,
  start,
  from,
  onClose,
}: LookProps & { start: number; from: HTMLElement; onClose: () => void }) {
  const gt = useGT();
  const container = usePortalContainer();
  const space = useChatSpace(from);
  const [index, setIndex] = useState(start);
  const [side, setSide] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [box, setBox] = useState<Box | null>(null);
  const [open, setOpen] = useState(true);
  const [chosen, setChosen] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const image = useRef<ZoomableImageHandle>(null);
  const look = looks[index]!;

  const show = (next: number) => {
    setIndex((next + looks.length) % looks.length);
    setSide(false);
    setZoom(1);
  };
  const choose = () => {
    if (chosen || disabled) return;
    setChosen(true);
    onChoose(look.value);
    setOpen(false);
  };
  const measure = (node: HTMLDivElement | null) => {
    if (!node) return;
    return observeResize(node, ([entry]) => {
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (box?.width === width && box.height === height) return;
      setBox({ width, height });
      setZoom(1);
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      if (!image.current?.pan(event.key)) show(index + (event.key === "ArrowLeft" ? -1 : 1));
    } else if (!side && (event.key === "+" || event.key === "=" || event.key === "-")) {
      event.preventDefault();
      image.current?.zoom(event.key === "-" ? "out" : "in");
    }
  };

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Popup
          finalFocus={() => from}
          onKeyDown={onKeyDown}
          data-pick-a-look-view
          className={cn(
            "fixed bottom-0 left-0 z-50 flex flex-col bg-background pb-safe text-foreground outline-none",
            space.top === 0 && "pt-safe",
          )}
          style={{ top: space.top, right: space.end }}
        >
          <div className="flex h-10 shrink-0 items-center justify-between px-4">
            <DialogPrimitive.Close render={<Button variant="ghost-muted" size="sm" />}>
              <ChevronLeftIcon aria-hidden />
              {space.end === 0 ? <T>Tasks</T> : <T>Back to chat</T>}
            </DialogPrimitive.Close>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ImageIcon aria-hidden className="size-3.5" />
              <T>Pick a look</T>
            </span>
          </div>
          <DialogPrimitive.Title className="shrink-0 px-4 pb-3 text-base font-semibold">
            {question}
          </DialogPrimitive.Title>
          <div className="mx-4 flex min-h-0 flex-1 flex-col rounded-lg border border-border bg-muted/30 p-2">
            {side ? (
              <ul className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-3 overflow-auto sm:grid-cols-3">
                {looks.map((each, at) => (
                  <li key={each.value} className="min-w-0">
                    <button
                      type="button"
                      aria-label={gt`See ${{ name: each.name }} alone`}
                      className="block w-full cursor-zoom-in overflow-hidden rounded-md border border-border bg-background outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={() => show(at)}
                    >
                      <LookPicture look={each} thread={thread} className="aspect-video" />
                    </button>
                    <LookName look={each} />
                  </li>
                ))}
              </ul>
            ) : (
              <div
                ref={measure}
                className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
              >
                {box ? (
                  <LookSrc key={look.value} look={look} thread={thread}>
                    {(src) =>
                      src === null || broken === src ? (
                        <span role="img" aria-label={look.alt}>
                          <ImageIcon aria-hidden className="size-8 text-muted-foreground/60" />
                        </span>
                      ) : (
                        <div
                          className="contents"
                          style={{ "--media-width": `${box.width}px` } as CSSProperties}
                        >
                          <ZoomableImage
                            ref={image}
                            src={src}
                            name={look.alt}
                            box={box}
                            onZoomChange={setZoom}
                            onError={() => setBroken(src)}
                          />
                        </div>
                      )
                    }
                  </LookSrc>
                ) : null}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-end gap-2 px-4 pt-3">
            <div
              role="group"
              aria-label={gt`Looks`}
              className="flex min-w-0 max-w-full gap-2 overflow-x-auto"
            >
              {looks.map((each, at) => (
                <button
                  key={each.value}
                  type="button"
                  aria-pressed={!side && at === index}
                  aria-label={each.name}
                  className={cn(
                    "w-20 shrink-0 rounded-md border p-0.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    !side && at === index
                      ? "border-primary"
                      : "border-border hover:border-foreground/30",
                  )}
                  onClick={() => show(at)}
                >
                  <LookPicture look={each} thread={thread} className="aspect-video rounded-sm" />
                  <span className="mt-0.5 block truncate px-0.5 text-center text-2xs font-medium">
                    {each.name}
                  </span>
                </button>
              ))}
            </div>
            <span className="hidden flex-1 sm:block" />
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                aria-pressed={side}
                onClick={() => {
                  setSide(!side);
                  setZoom(1);
                }}
              >
                {side ? <T>One at a time</T> : <T>Side by side</T>}
              </Button>
              {side ? null : (
                <>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={gt`Zoom out`}
                    disabled={zoom <= 1}
                    onClick={() => image.current?.zoom("out")}
                  >
                    <MinusIcon aria-hidden />
                  </Button>
                  <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">
                    <T>
                      <Var>{Math.round(zoom * 100)}</Var>%
                    </T>
                  </span>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={gt`Zoom in`}
                    onClick={() => image.current?.zoom("in")}
                  >
                    <PlusIcon aria-hidden />
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="mt-3 flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3 sm:flex-row">
            <Button disabled={disabled || chosen} onClick={choose}>
              <T>
                Choose <Var>{look.name}</Var>
              </T>
            </Button>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
