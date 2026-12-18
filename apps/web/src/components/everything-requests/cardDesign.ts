import type { MouseEvent } from "react";

/** Where a card's design area is: open beside the panel, or closed. */
export interface DesignHandle {
  /** The card's title while its area is open. */
  readonly open: HTMLElement | null;
  readonly onOpen: (from: HTMLElement) => void;
  readonly onClose: () => void;
}

export const INTERACTIVE =
  "button, a, input, textarea, select, label, [role=button], [contenteditable]";

/** A click on a card's text opens it big; its buttons, fields and links keep their own jobs. */
export function opensFromBody(event: MouseEvent<HTMLElement>, skip = INTERACTIVE) {
  const target = event.target as Element;
  if (event.defaultPrevented) return false;
  if (!event.currentTarget.contains(target) || target.closest(skip)) return false;
  return !target.ownerDocument.getSelection()?.toString();
}
