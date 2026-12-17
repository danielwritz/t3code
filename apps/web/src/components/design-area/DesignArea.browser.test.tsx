import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { QuestionDesign } from "./DesignArea";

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

function Opener({ onPick, onNext }: ReturnType<typeof setup>) {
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
          questions={[question]}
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
          entries={[]}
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
