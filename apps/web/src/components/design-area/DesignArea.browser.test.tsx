import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { QuestionDesign } from "./DesignArea";
import type { TurnEntry } from "./designArea.logic";

const thread = { environmentId: EnvironmentId.make("garden"), threadId: ThreadId.make("lamps") };
const QUESTION = "Which lamp suits the garden path?";

const question = {
  id: "lamp",
  header: "Lamp",
  question: QUESTION,
  multiSelect: false,
  options: [
    { label: "Brass (Recommended)", description: "A warm light by the gate." },
    { label: "Green", description: "Blends with the hedge." },
    { label: "Blue", description: "Cool light for the bench." },
  ],
};

// The layout choice is saved on this device, so each test starts from the default.
function setup() {
  window.localStorage.removeItem("t3code:design-area-layout:v1");
  return { onPick: vi.fn(), onNext: vi.fn() };
}

type Asked = Parameters<typeof QuestionDesign>[0]["questions"][number];

function Opener({
  onPick,
  onNext,
  asked = question,
  entries = [],
}: ReturnType<typeof setup> & { asked?: Asked; entries?: TurnEntry[] }) {
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const [typed, setTyped] = useState("");
  return (
    <>
      <button type="button" onClick={(event) => setFrom(event.currentTarget)}>
        Garden lamps
      </button>
      {from ? (
        <QuestionDesign
          thread={thread}
          from={from}
          onClose={() => setFrom(null)}
          asker="Garden path"
          requestId={RuntimeRequestId.make("lamps")}
          questions={[asked]}
          index={0}
          selected={[]}
          typed={typed}
          canAdvance={typed.trim() !== ""}
          isLast
          disabled={false}
          error={null}
          onPick={onPick}
          onNext={onNext}
          onBack={() => undefined}
          onType={setTyped}
          onSendNotes={() => undefined}
          entries={entries}
          loading={false}
        />
      ) : null}
    </>
  );
}

it("opens a plain-text question big, with every option's words, without answering", async () => {
  const props = setup();
  await using screen = await render(<Opener {...props} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  const area = page.getByRole("dialog", { name: QUESTION });
  await expect.element(area.getByRole("button", { name: "Choose Brass" })).toBeVisible();
  await expect.element(area.getByText("Suggested", { exact: true })).toBeVisible();
  await expect.element(area.getByText("Blends with the hedge.", { exact: true })).toBeVisible();
  expect(props.onPick).not.toHaveBeenCalled();
});

it("answers once when an option is double-clicked", async () => {
  const props = setup();
  await using screen = await render(<Opener {...props} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  await userEvent.dblClick(page.getByRole("button", { name: "Choose Green" }));
  expect(props.onPick).toHaveBeenCalledTimes(1);
  expect(props.onPick).toHaveBeenCalledWith("Green");
});

it("closes on Escape and gives focus back to the card", async () => {
  const props = setup();
  await using screen = await render(<Opener {...props} />);
  const opener = screen.getByRole("button", { name: "Garden lamps" });
  await opener.click();
  await expect.element(page.getByRole("dialog", { name: QUESTION })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: QUESTION })).not.toBeInTheDocument();
  await expect.element(opener).toHaveFocus();
  expect(props.onPick).not.toHaveBeenCalled();
});

it("keeps a half-written answer across layouts and remembers the layout", async () => {
  const props = setup();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  await using screen = await render(<Opener {...props} />);
  const opener = screen.getByRole("button", { name: "Garden lamps" });
  await opener.click();
  await userEvent.type(page.getByRole("textbox", { name: "Change something" }), "Warmer light");
  await page.getByRole("button", { name: "One big" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Change something" }))
    .toHaveValue("Warmer light");
  await userEvent.keyboard("{Escape}");
  await opener.click();
  await expect
    .element(page.getByRole("button", { name: "One big" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(props.onNext).not.toHaveBeenCalled();
});

it("picks with a number key, but not while typing", async () => {
  const props = setup();
  await using screen = await render(<Opener {...props} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  const field = page.getByRole("textbox", { name: "Change something" });
  await userEvent.type(field, "3");
  await expect.element(field).toHaveValue("3");
  expect(props.onPick).not.toHaveBeenCalled();
  (page.getByRole("button", { name: "Choose Blue" }).element() as HTMLElement).focus();
  await userEvent.keyboard("2");
  expect(props.onPick).toHaveBeenCalledTimes(1);
  expect(props.onPick).toHaveBeenCalledWith("Green");
});

it("keeps the number keys after a click on plain text", async () => {
  const props = setup();
  const behind = vi.fn();
  document.addEventListener("keydown", behind);
  using _listener = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", behind),
  };
  await using screen = await render(<Opener {...props} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  await page.getByRole("heading", { name: QUESTION }).click();
  await userEvent.keyboard("2");
  expect(props.onPick.mock.calls).toEqual([["Green"]]);
  expect(behind.mock.calls.map(([event]) => event.defaultPrevented)).toEqual([true]);
});

it("shows one column of tall buttons at 390 px, without the layout choice", async () => {
  const props = setup();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(390, 844);
  await using screen = await render(<Opener {...props} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  const choose = page.getByRole("button", { name: "Choose Brass" });
  await expect.element(choose).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Board" })).not.toBeInTheDocument();
  expect(choose.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  const green = page.getByRole("button", { name: "Choose Green" }).element();
  expect(green.getBoundingClientRect().top).toBeGreaterThan(
    choose.element().getBoundingClientRect().bottom,
  );
});

it("shows each option's own draft beside what came before", async () => {
  const props = setup();
  const asked = {
    ...question,
    question: "Which reply goes to the library?",
    options: [
      { label: "Yes", description: "Until nine.", preview: "The lamps stay on until nine." },
      { label: "No", description: "Not now.", preview: "The lamps go off at eight." },
    ],
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  const text = "The library wrote:\n\n> Can the reading lamps stay on?";
  await using screen = await render(
    <Opener {...props} asked={asked} entries={[{ kind: "text", text }]} />,
  );
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  await page.getByRole("button", { name: "One big" }).click();

  await expect.element(page.getByText("Can the reading lamps stay on?")).toBeVisible();
  await expect.element(page.getByText("The lamps stay on until nine.")).toBeVisible();
  await page.getByRole("button", { name: "No", exact: true }).click();
  await expect.element(page.getByText("The lamps go off at eight.")).toBeVisible();
  await expect.element(page.getByText("Can the reading lamps stay on?")).toBeVisible();
  await expect.element(page.getByText("They wrote")).not.toBeInTheDocument();
  expect(props.onPick).not.toHaveBeenCalled();
});

it("shows the next or previous option in One big with Left and Right, without answering", async () => {
  const props = setup();
  const asked = {
    ...question,
    options: question.options.map((option) => ({
      ...option,
      preview: `The ${option.label.split(" ")[0]} lamp by the path.`,
    })),
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  await using screen = await render(<Opener {...props} asked={asked} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  // A mouse click on a layout leaves the arrows to the pictures.
  await page.getByRole("button", { name: "One big" }).click();
  const pressed = (name: string) =>
    expect
      .element(page.getByRole("button", { name, exact: true }))
      .toHaveAttribute("aria-pressed", "true");

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByText("The Green lamp by the path.")).toBeVisible();
  await pressed("Green");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await pressed("Blue");
  await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await userEvent.click(page.getByRole("textbox", { name: "Change something" }));
  await userEvent.keyboard("{ArrowRight}");
  await pressed("Blue");
  expect(props.onPick).not.toHaveBeenCalled();
});

const LAYOUT_KEY = "t3code:design-area-layout:v1";
const gardenPage: TurnEntry = {
  kind: "page",
  page: { attachmentId: "garden-page", title: "Lamps by the path", height: 400 },
};
const pageArea = page.getByRole("region", { name: "Lamps by the path" });

it("opens a question with only a page on that page, even with Board used last", async () => {
  const props = setup();
  const keys = vi.fn();
  document.addEventListener("keydown", keys);
  using _listener = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", keys),
  };
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify("board"));
  // Words of their own, so One big would have items for Left and Right to step through.
  const asked = {
    ...question,
    options: question.options.map((option) => ({ ...option, preview: `${option.label} light.` })),
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  const next = { ...question, id: "bench", question: "Which bench goes by the pond?" };
  await using screen = await render(<Opener {...props} asked={asked} entries={[gardenPage]} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();

  await expect.element(pageArea).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Page", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByRole("button", { name: "Board" })).not.toBeInTheDocument();
  await expect.element(page.getByText("Nothing else was shown")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Choose Brass" })).toBeVisible();
  expect(window.localStorage.getItem(LAYOUT_KEY)).toBe(JSON.stringify("board"));
  // Left and Right belong to One big only.
  await userEvent.keyboard("{ArrowRight}");
  expect(keys.mock.calls.map(([event]) => [event.key, event.defaultPrevented])).toEqual([
    ["ArrowRight", false],
  ]);
  await expect.element(pageArea).toBeVisible();

  // The next question has no page, so it opens on the layout used last, as before.
  await screen.rerender(<Opener {...props} asked={next} />);
  await expect
    .element(page.getByRole("button", { name: "Board" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(page.getByRole("button", { name: "Page", exact: true }))
    .not.toBeInTheDocument();
  expect(props.onPick).not.toHaveBeenCalled();
});

it("keeps a hand-picked layout for that question only, and reaches the page by keys", async () => {
  const props = setup();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  const next = { ...question, id: "bench", question: "Which bench goes by the pond?" };
  await using screen = await render(<Opener {...props} entries={[gardenPage]} />);
  await screen.getByRole("button", { name: "Garden lamps" }).click();
  const pageToggle = page.getByRole("button", { name: "Page", exact: true });
  await expect.element(pageToggle).toHaveAttribute("aria-pressed", "true");

  (pageToggle.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("button", { name: "Side by side" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("button", { name: "Side by side" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(pageArea).not.toBeInTheDocument();
  expect(window.localStorage.getItem(LAYOUT_KEY)).toBe(JSON.stringify("side"));

  // Without text before the question, the page stays one click away.
  await page.getByRole("button", { name: "Open page" }).click();
  await expect.element(pageArea).toBeVisible();
  await page.getByRole("button", { name: "One big" }).click();
  await expect.element(page.getByText("Nothing else was shown")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Open page" })).toBeVisible();

  await screen.rerender(<Opener {...props} asked={next} entries={[gardenPage]} />);
  await expect.element(pageArea).toBeVisible();
  await expect.element(pageToggle).toHaveAttribute("aria-pressed", "true");
  expect(props.onPick).not.toHaveBeenCalled();
});
