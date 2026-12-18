import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { BrowserSurfaceSlot } from "./BrowserSurfaceSlot";
import { browserSurfaceElementId, useBrowserSurfaceStore } from "./browserSurfaceStore";

it("presents a webview in the right panel sheet above the sheet, and its overlays above the webview", async () => {
  const onFind = vi.fn();
  const onClose = vi.fn();
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      <BrowserSurfaceSlot tabId="sheet-tab" visible className="h-40 w-40">
        <button type="button" className="pointer-events-auto" onClick={onFind}>
          Find in page
        </button>
      </BrowserSurfaceSlot>
    </RightPanelSheet>,
  );
  const sheet = document.querySelector('[data-slot="sheet-viewport"]');
  const sheetZIndex = Number(getComputedStyle(sheet!).zIndex);
  const webviewZIndex = useBrowserSurfaceStore.getState().byTabId["sheet-tab"]?.zIndex ?? 0;

  expect(sheetZIndex).toBe(46);
  expect(webviewZIndex).toBeGreaterThan(sheetZIndex);
  // The sheet aria-hides the webview's fixed layer, so the slot must own it for screen readers.
  expect(sheet!.querySelector("[data-browser-surface-slot]")?.getAttribute("aria-owns")).toBe(
    browserSurfaceElementId("sheet-tab"),
  );

  const find = page.getByRole("button", { name: "Find in page" });
  await expect.element(find).toBeVisible();
  const layer = find.element().closest<HTMLElement>("[data-browser-surface-overlay]");
  expect(Number(layer && getComputedStyle(layer).zIndex)).toBeGreaterThan(webviewZIndex);

  await find.click();
  expect(onFind).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it("lends a tab to a borrowing slot and takes it back when that slot closes", async () => {
  const owner = () => useBrowserSurfaceStore.getState().byTabId["lent-tab"];
  const slots = (borrowing: boolean) => (
    <>
      <BrowserSurfaceSlot tabId="lent-tab" visible className="h-40 w-40" />
      {borrowing ? (
        <div style={{ position: "fixed", left: 300, top: 0 }}>
          <BrowserSurfaceSlot tabId="lent-tab" visible borrow zIndex={51} className="h-20 w-20" />
        </div>
      ) : null}
    </>
  );
  await using screen = await render(slots(false));
  expect(owner()?.rect).toMatchObject({ width: 160 });

  await screen.rerender(slots(true));
  expect(owner()).toMatchObject({ borrowed: true, zIndex: 51, rect: { x: 300, width: 80 } });
  // A resize makes the panel present again, which must not take the tab back while it is lent.
  window.dispatchEvent(new Event("resize"));
  expect(owner()).toMatchObject({ borrowed: true, rect: { x: 300 } });

  await screen.rerender(slots(false));
  expect(owner()).toMatchObject({ borrowed: false, visible: true, rect: { width: 160 } });
});
