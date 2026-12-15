// Fork-only: measures T3's composer stack so the Voice Orbs can sit just above it, centred on the chat pane.
// T3 already marks the parts we need (`data-chat-composer-stack`, `data-chat-column`, `data-scroll-to-end`),
// so this reads the DOM instead of adding hook points to T3's files.
import { useSyncExternalStore } from "react";

import { observeResize } from "~/lib/observeResize";

import type { OrbAnchor } from "./voiceOrbPlacement";

const STACK_SELECTOR = '[data-chat-composer-stack="true"]';
/** Things T3 floats just above the stack without growing it. */
const FLOATING_ABOVE_SELECTORS = ["[data-chat-composer-dictation-pill]", "[data-scroll-to-end]"];

function measure(): OrbAnchor | null {
  const stack = document.querySelector<HTMLElement>(STACK_SELECTOR);
  if (!stack) return null;
  const stackRect = stack.getBoundingClientRect();
  if (stackRect.width === 0 && stackRect.height === 0) return null;
  const column = stack.closest<HTMLElement>("[data-chat-column]");
  let stackTop = stackRect.top;
  for (const selector of FLOATING_ABOVE_SELECTORS) {
    const floating = (column ?? document).querySelector<HTMLElement>(selector);
    if (!floating) continue;
    const rect = floating.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom <= stackRect.top + 1)
      stackTop = Math.min(stackTop, rect.top);
  }
  const header = column?.querySelector<HTMLElement>("[data-chat-header]");
  const paneTop =
    header?.getBoundingClientRect().bottom ?? column?.getBoundingClientRect().top ?? 0;
  return {
    stackTop: Math.round(stackTop),
    stackLeft: Math.round(stackRect.left),
    stackRight: Math.round(stackRect.right),
    paneTop: Math.round(paneTop),
  };
}

function isElement(element: Element | null | undefined): element is Element {
  return element != null;
}

function sameAnchor(a: OrbAnchor | null, b: OrbAnchor | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.stackTop === b.stackTop &&
    a.stackLeft === b.stackLeft &&
    a.stackRight === b.stackRight &&
    a.paneTop === b.paneTop
  );
}

let current: OrbAnchor | null = null;
let subscribers = 0;

function remember(next: OrbAnchor | null): boolean {
  if (sameAnchor(current, next)) return false;
  current = next;
  return true;
}

function getSnapshot(): OrbAnchor | null {
  // Before the first subscription, read the DOM once so the orbs open in place instead of gliding there.
  if (subscribers === 0) remember(measure());
  return current;
}

function getDisabledSnapshot(): null {
  return null;
}

function subscribeDisabled(): () => void {
  return () => {};
}

/**
 * Watches only what moves the stack: its size, the area and column around it, the window, and the
 * direct children that hold the dictation pill and scroll-to-end button, so streamed text costs nothing.
 * With no stack mounted (outside a thread) it watches the document for one to appear.
 */
function subscribe(onChange: () => void): () => void {
  subscribers += 1;
  let frame = 0;
  let watched: readonly Element[] = [];
  let stopResize = () => {};
  const children = new MutationObserver(schedule);
  let discovery: MutationObserver | null = null;

  const watch = () => {
    const stack = document.querySelector(STACK_SELECTOR);
    const area = stack?.closest("[data-chat-composer-overlay]")?.parentElement ?? null;
    const column = stack?.closest("[data-chat-column]") ?? null;
    const hosts = area ? Array.from(area.children) : [];
    const next = [stack, area, column, ...hosts].filter(isElement);
    if (next.length === watched.length && next.every((element, i) => element === watched[i])) {
      return;
    }
    watched = next;
    stopResize();
    children.disconnect();
    stopResize = stack
      ? observeResize([stack, area, column].filter(isElement), schedule)
      : () => {};
    if (stack) {
      children.observe(stack, { childList: true });
      if (area) children.observe(area, { childList: true });
      for (const host of hosts) children.observe(host, { childList: true });
    }
    if (stack && discovery) {
      discovery.disconnect();
      discovery = null;
    } else if (!stack && !discovery) {
      discovery = new MutationObserver(schedule);
      discovery.observe(document.body, { childList: true, subtree: true });
    }
  };
  const run = () => {
    frame = 0;
    watch();
    if (remember(measure())) onChange();
  };
  function schedule() {
    if (frame === 0) frame = requestAnimationFrame(run);
  }

  window.addEventListener("resize", schedule);
  run();
  return () => {
    subscribers -= 1;
    cancelAnimationFrame(frame);
    stopResize();
    children.disconnect();
    discovery?.disconnect();
    window.removeEventListener("resize", schedule);
  };
}

/** The composer stack's position, kept current while `enabled`, re-measured at most once a frame. */
export function useVoiceOrbAnchor(enabled: boolean): OrbAnchor | null {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeDisabled,
    enabled ? getSnapshot : getDisabledSnapshot,
  );
}
