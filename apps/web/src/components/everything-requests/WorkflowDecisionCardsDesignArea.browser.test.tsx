import { EnvironmentId, type WorkflowQuestion, type WorkflowRun } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import {
  WorkflowCardInlineDesignAreaView,
  WorkflowDecisionCardList,
  type WorkflowAnswerPayload,
} from "./WorkflowDecisionCards";
import { workflowDecisionCards } from "./workflowDecisionCards.logic";

const env = EnvironmentId.make("local");
const lampSvg = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f4f0e8"/><circle cx="160" cy="85" r="42" fill="${color}"/><rect x="150" y="128" width="20" height="52" fill="#444"/></svg>`,
  )}`;

const makeRun = (runId: string, title: string): WorkflowRun => ({
  runId,
  workflow: "decision-card",
  version: 1,
  title,
  status: "waiting",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:00.000Z",
  endedAt: null,
});

const makeQuestion = (runId: string, request: Schema.Json): WorkflowQuestion => ({
  runId,
  name: "decision",
  request,
  askedAt: "2026-12-18T12:01:00.000Z",
  thread: null,
});

describe("WorkflowDecisionCards Design Area context (#196)", () => {
  it("passes card links, body above pictures, and one-way reason into Design Area while keeping clickOnly locked", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("gate-1", "Garden gate")],
      questions: [
        makeQuestion("gate-1", {
          title: "Order the new cedar garden gate?",
          kind: "one-way",
          choices: ["Place order", "Hold"],
          links: [
            { label: "Gate listing", url: "https://example.com/cedar-gate" },
            { label: "Review page", url: "file:///D:/garden/gate-review.html" },
          ],
          data: {
            body: "Total is $240 with delivery on Friday. Cannot cancel after checkout.",
            kind: "one-way",
            clickOnly: true,
            ownerThreadId: "thread-gate",
            ownerThreadTitle: "Garden gate lead",
            choiceMeta: [
              { value: "Place order", preview: lampSvg("#3f7d4e"), recommended: true },
              { value: "Hold", preview: lampSvg("#c9a227"), recommended: false },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <WorkflowDecisionCardList
          cards={groups.active}
          onAnswer={async (input) => {
            submitted.push(input);
            return null;
          }}
        />
      </AppAtomRegistryProvider>,
    );

    await screen.getByRole("button", { name: "Order the new cedar garden gate?" }).click();
    const area = page.getByRole("dialog", { name: "Order the new cedar garden gate?" });

    await expect
      .element(area.getByRole("link", { name: "Gate listing" }))
      .toHaveAttribute("href", "https://example.com/cedar-gate");
    await expect
      .element(area.getByRole("link", { name: "Review page" }))
      .toHaveAttribute("href", "file:///D:/garden/gate-review.html");
    await expect
      .element(
        area.getByText("Total is $240 with delivery on Friday. Cannot cancel after checkout."),
      )
      .toBeVisible();
    await expect
      .element(area.getByRole("note"))
      .toHaveTextContent(
        "One-way action: buttons stay locked here. Pick your choice on the card in Tasks, then click Confirm.",
      );
    await expect.element(area.getByRole("button", { name: "Choose Place order" })).toBeDisabled();
    await expect.element(area.getByRole("button", { name: "Choose Hold" })).toBeDisabled();
    await expect.element(area.getByText("Suggested")).not.toBeInTheDocument();

    await userEvent.keyboard("1");
    expect(submitted).toEqual([]);
  });

  it("shows no links and no one-way line on a pick card without links", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("shed-1", "Garden shed")],
      questions: [
        makeQuestion("shed-1", {
          title: "Pick roof trim for the garden shed",
          kind: "pick",
          choices: ["Slate", "Cedar"],
          data: {
            body: "Both trims cost the same and ship next Tuesday.",
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-shed",
            ownerThreadTitle: "Shed build",
            choiceMeta: [
              { value: "Slate", recommended: true },
              { value: "Cedar", recommended: false },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <WorkflowDecisionCardList
          cards={groups.active}
          onAnswer={async (input) => {
            submitted.push(input);
            return null;
          }}
        />
      </AppAtomRegistryProvider>,
    );

    await screen.getByRole("button", { name: "Pick roof trim for the garden shed" }).click();
    const area = page.getByRole("dialog", { name: "Pick roof trim for the garden shed" });

    await expect
      .element(area.getByText("Both trims cost the same and ship next Tuesday."))
      .toBeVisible();
    expect(area.element().querySelector("[data-design-card-links]")).toBeNull();
    expect(area.element().querySelector("[data-design-one-way]")).toBeNull();
    await area.getByRole("button", { name: "Choose Cedar" }).click();
    expect(submitted).toEqual([{ runId: "shed-1", name: "decision", choice: "Cedar" }]);
  });

  it("keeps inline /tasks one-way Design Area locked against key 1 and clicks, and reveals the card via Show card", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("gate-inline", "Garden gate")],
      questions: [
        makeQuestion("gate-inline", {
          title: "Order the new cedar garden gate?",
          kind: "one-way",
          choices: ["Place order", "Hold"],
          data: {
            body: "Total is $240 with delivery on Friday. Cannot cancel after checkout.",
            kind: "one-way",
            clickOnly: true,
            ownerThreadId: "thread-gate",
            ownerThreadTitle: "Garden gate lead",
            choiceMeta: [
              { value: "Place order", recommended: true },
              { value: "Hold", recommended: false },
            ],
          },
        }),
      ],
    });
    const card = groups.active[0]!;

    await using screen = await render(
      <AppAtomRegistryProvider>
        <div className="flex h-[700px] flex-col">
          <WorkflowCardInlineDesignAreaView
            card={card}
            onClose={() => {}}
            canAnswer
            onAnswer={async (input) => {
              submitted.push(input);
              return null;
            }}
          />
        </div>
      </AppAtomRegistryProvider>,
    );

    const area = screen.container.querySelector<HTMLElement>("[data-design-area]")!;
    expect(area).not.toBeNull();
    await expect
      .element(screen.getByRole("note"))
      .toHaveTextContent(
        "One-way action: buttons stay locked here. Open the card to pick and confirm.",
      );
    await expect.element(screen.getByText("Suggested")).not.toBeInTheDocument();

    const firstChoice = screen.getByRole("button", { name: "Choose Place order" });
    const secondChoice = screen.getByRole("button", { name: "Choose Hold" });
    await expect.element(firstChoice).toBeDisabled();
    await expect.element(secondChoice).toBeDisabled();

    // Clicking disabled buttons and pressing key 1 after focusing the area must submit nothing.
    (firstChoice.element() as HTMLButtonElement).click();
    (secondChoice.element() as HTMLButtonElement).click();
    area.focus();
    await userEvent.keyboard("1");
    expect(submitted).toEqual([]);

    // Show card reveals the existing card controls with Choose + Confirm and no pre-select.
    await screen.getByRole("button", { name: "Show card" }).click();
    await expect.element(screen.getByText("Recommended")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Place order" }).click();
    await expect.element(screen.getByText("Confirm Place order?")).toBeVisible();
    expect(submitted).toEqual([]);

    // Back to Design Area returns to the locked view cleanly.
    await screen.getByRole("button", { name: "Back to Design Area" }).click();
    await expect.element(screen.getByRole("button", { name: "Choose Place order" })).toBeDisabled();
    await userEvent.keyboard("1");
    expect(submitted).toEqual([]);

    // Confirming from the revealed card submits once.
    await screen.getByRole("button", { name: "Show card" }).click();
    await screen.getByRole("button", { name: "Place order" }).click();
    await screen.getByRole("button", { name: "Confirm" }).click();
    expect(submitted).toEqual([{ runId: "gate-inline", name: "decision", choice: "Place order" }]);
  });

  it("shows no one-way bar or Show card button for a normal inline /tasks pick card", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("shed-inline", "Garden shed")],
      questions: [
        makeQuestion("shed-inline", {
          title: "Pick roof trim for the garden shed",
          kind: "pick",
          choices: ["Slate", "Cedar"],
          data: {
            body: "Both trims cost the same and ship next Tuesday.",
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-shed",
            ownerThreadTitle: "Shed build",
          },
        }),
      ],
    });

    await using screen = await render(
      <AppAtomRegistryProvider>
        <div className="flex h-[700px] flex-col">
          <WorkflowCardInlineDesignAreaView
            card={groups.active[0]!}
            onClose={() => {}}
            canAnswer
            onAnswer={async (input) => {
              submitted.push(input);
              return null;
            }}
          />
        </div>
      </AppAtomRegistryProvider>,
    );

    expect(screen.container.querySelector("[data-design-one-way]")).toBeNull();
    expect(screen.container.querySelector("[data-design-show-card]")).toBeNull();
    await screen.getByRole("button", { name: "Choose Cedar" }).click();
    expect(submitted).toEqual([{ runId: "shed-inline", name: "decision", choice: "Cedar" }]);
  });

  it("collapses an open pick card in Tasks while keeping sibling cards and one-way confirm controls reachable", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [
        makeRun("lamp-plan", "Porch Lamp Growth Plan"),
        makeRun("fence-pick", "Garden fence"),
        makeRun("gate-pay", "Cedar gate order"),
      ],
      questions: [
        makeQuestion("lamp-plan", {
          title: "Pick porch lamp growth plan",
          kind: "pick",
          choices: ["Warm brass", "Forest green"],
          data: {
            body: "Full comparison of porch lamp finishes and delivery dates.",
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-lamps",
            ownerThreadTitle: "Porch lamps",
          },
        }),
        makeQuestion("fence-pick", {
          title: "Pick garden fence stain",
          kind: "pick",
          choices: ["Cedar", "Walnut"],
          data: {
            body: "Both stains hold up through winter rain.",
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-fence",
            ownerThreadTitle: "Garden fence",
          },
        }),
        makeQuestion("gate-pay", {
          title: "Place cedar gate order?",
          kind: "one-way",
          choices: ["Place order", "Hold"],
          data: {
            body: "Charges $240 immediately on confirmation.",
            kind: "one-way",
            clickOnly: true,
            ownerThreadId: "thread-gate",
            ownerThreadTitle: "Gate order",
          },
        }),
      ],
    });

    function SidebarHarness() {
      const [open, setOpen] = useState<{ key: string; from: HTMLElement } | null>(null);
      return (
        <div className="fixed inset-0 flex">
          <div className="flex-1" />
          <aside data-right-panel-surface-content className="w-[380px] shrink-0 overflow-auto p-2">
            <WorkflowDecisionCardList
              cards={groups.active}
              design={(key) => ({
                open: open?.key === key ? open.from : null,
                onOpen: (from) => setOpen({ key, from }),
                onClose: () => setOpen(null),
              })}
              onAnswer={async (input) => {
                submitted.push(input);
                return null;
              }}
            />
          </aside>
        </div>
      );
    }

    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarHarness />
      </AppAtomRegistryProvider>,
    );

    const lampSection = screen.container.querySelector<HTMLElement>(
      '[data-workflow-decision-card="lamp-plan"]',
    )!;
    const fenceSection = screen.container.querySelector<HTMLElement>(
      '[data-workflow-decision-card="fence-pick"]',
    )!;
    const gateSection = screen.container.querySelector<HTMLElement>(
      '[data-workflow-decision-card="gate-pay"]',
    )!;

    // Opening the pick card collapses its sidebar duplicate into a compact active row.
    const lampTitle = screen.getByRole("button", { name: "Pick porch lamp growth plan" });
    await lampTitle.click();
    await expect
      .element(page.getByRole("dialog", { name: "Pick porch lamp growth plan" }))
      .toBeVisible();
    expect(lampSection.getAttribute("data-design-collapsed")).toBe("true");
    expect(lampSection.textContent).toContain("Reviewing in Design Area");
    expect(lampSection.textContent).not.toContain("Full comparison of porch lamp finishes");

    // Sibling Needs you card remains expanded and clickable.
    expect(fenceSection.getAttribute("data-design-collapsed")).toBe("false");
    expect(fenceSection.textContent).toContain("Both stains hold up through winter rain.");

    // Show card temporarily expands the sidebar card; Close collapses Design Area and restores focus.
    await screen.getByRole("button", { name: "Show card" }).click();
    expect(lampSection.getAttribute("data-design-collapsed")).toBe("false");
    expect(lampSection.textContent).toContain("Full comparison of porch lamp finishes");
    await screen.getByRole("button", { name: "Close" }).click();
    await expect
      .element(page.getByRole("dialog", { name: "Pick porch lamp growth plan" }))
      .not.toBeInTheDocument();
    await expect.element(lampTitle).toHaveFocus();

    // Negative case: opening a one-way clickOnly card keeps its confirm controls visible in Tasks.
    await screen.getByRole("button", { name: "Place cedar gate order?" }).click();
    await expect
      .element(page.getByRole("dialog", { name: "Place cedar gate order?" }))
      .toBeVisible();
    expect(gateSection.getAttribute("data-design-collapsed")).toBe("false");
    expect(gateSection.textContent).toContain("Reviewing in Design Area");
    await screen.getByRole("button", { name: "Place order" }).click();
    await expect.element(screen.getByText("Confirm Place order?")).toBeVisible();
    await screen.getByRole("button", { name: "Confirm" }).click();
    expect(submitted).toEqual([{ runId: "gate-pay", name: "decision", choice: "Place order" }]);
  });
});
