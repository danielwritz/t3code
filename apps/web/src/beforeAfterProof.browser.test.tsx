import "~/index.css";

import { expect, it } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { captureBeforeAfterShot, measureBeforeAfterSpots } from "../test/beforeAfterProof";
import { render } from "../test/render";

function GardenCard({ upgraded }: { upgraded: boolean }) {
  return (
    <main className="fixed inset-0 flex flex-col gap-4 bg-background p-6 text-foreground">
      <h1 data-spot="heading" className="text-lg font-semibold">
        Garden plan
      </h1>
      <p data-spot="summary" className="text-sm text-muted-foreground">
        Plant warm lamps along the south fence.
      </p>
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-spot="action"
          className="rounded-md border border-border bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
        >
          {upgraded ? "Save plan" : "Save"}
        </button>
      </div>
      <div data-spot="hidden" style={{ display: "none" }}>
        Hidden note
      </div>
      <div
        data-spot="offscreen"
        style={{ position: "fixed", left: "3000px", top: "20px", width: "40px", height: "20px" }}
      >
        Offscreen note
      </div>
    </main>
  );
}

it("measures tight text boxes vs whole button boxes and writes PNG + JSON under __screenshots__/", async () => {
  const initial = { width: window.innerWidth, height: window.innerHeight };
  await using _restore = {
    [Symbol.asyncDispose]: () => page.viewport(initial.width, initial.height),
  };
  await using screen = await render(<GardenCard upgraded={true} />);

  const deskName = "before-after-helper-desk-test";
  const mobileName = "before-after-helper-mobile-test";
  try {
    const desk = await captureBeforeAfterShot({
      name: deskName,
      side: "after",
      viewport: { width: 1280, height: 800 },
      spots: {
        heading: "[data-spot=heading]",
        action: "[data-spot=action]",
      },
    });
    expect(desk.pngPath).toBe(`__screenshots__/${deskName}.png`);
    expect(desk.jsonPath).toBe(`__screenshots__/${deskName}.json`);

    const saved = JSON.parse(await commands.readFile(desk.jsonPath)) as typeof desk.metadata;
    expect(saved.image).toBe(`${deskName}.png`);
    expect(saved.side).toBe("after");
    expect(saved.viewport).toBe("1280x800");
    expect(saved.frame.viewport).toEqual({ width: 1280, height: 800 });
    expect(saved.scale).toBe(window.devicePixelRatio || 1);
    expect(saved.visibleText).toContain("Garden plan");
    expect(saved.visibleText).toContain("Save plan");

    // Plain full-width heading measures tightly around its text words, not the whole 1232px row.
    const headingEl = document.querySelector("[data-spot=heading]")!;
    const headingSpot = saved.spots.heading;
    expect(headingSpot).toBeDefined();
    expect(headingSpot!.w).toBeLessThan(
      headingEl.getBoundingClientRect().width * saved.scale * 0.5,
    );
    // Button keeps its whole painted box.
    const actionEl = document.querySelector("[data-spot=action]")!;
    const actionSpot = saved.spots.action;
    expect(actionSpot).toBeDefined();
    expect(actionSpot!.w).toBeCloseTo(actionEl.getBoundingClientRect().width * saved.scale, 1);

    await screen.rerender(<GardenCard upgraded={false} />);
    const mobile = await captureBeforeAfterShot({
      name: mobileName,
      side: "before",
      viewport: { width: 390, height: 844 },
      spots: {
        action: () => document.querySelector("[data-spot=action]"),
      },
    });
    const mobileSaved = JSON.parse(
      await commands.readFile(mobile.jsonPath),
    ) as typeof mobile.metadata;
    expect(mobileSaved.viewport).toBe("390x844");
    expect(mobileSaved.side).toBe("before");
    expect(mobileSaved.spots.action?.w).toBeGreaterThan(0);
  } finally {
    for (const file of [
      `__screenshots__/${deskName}.png`,
      `__screenshots__/${deskName}.json`,
      `__screenshots__/${mobileName}.png`,
      `__screenshots__/${mobileName}.json`,
    ]) {
      await commands.removeFile(file).catch(() => undefined);
    }
  }
});

it("refuses missing, hidden, offscreen spots and unsafe names or directories", async () => {
  await using _screen = await render(<GardenCard upgraded={false} />);
  expect(() => measureBeforeAfterSpots({})).toThrow(/at least one spot/);
  expect(() => measureBeforeAfterSpots({ missing: "[data-spot=does-not-exist]" })).toThrow(
    /not found/,
  );
  expect(() => measureBeforeAfterSpots({ hidden: "[data-spot=hidden]" })).toThrow(/zero size/);
  expect(() => measureBeforeAfterSpots({ offscreen: "[data-spot=offscreen]" })).toThrow(
    /outside the/,
  );
  await expect(
    captureBeforeAfterShot({
      name: "../escape",
      side: "before",
      spots: { action: "[data-spot=action]" },
    }),
  ).rejects.toThrow(/invalid shot name/);
  await expect(
    captureBeforeAfterShot({
      name: "manifest",
      side: "before",
      spots: { action: "[data-spot=action]" },
    }),
  ).rejects.toThrow(/invalid shot name/);
  await expect(
    captureBeforeAfterShot({
      name: "ok-name",
      side: "before",
      dir: "outside-dir",
      spots: { action: "[data-spot=action]" },
    }),
  ).rejects.toThrow(/must be under __screenshots__/);
});
