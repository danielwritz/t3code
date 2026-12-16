import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { PickALookChoices } from "./PickALook";
import { questionLooks } from "./pickALook.logic";

const lamp = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#eeeae2"/><circle cx="150" cy="80" r="45" fill="${color}"/><rect x="142" y="125" width="16" height="60" fill="#555"/></svg>`,
  )}`;

const QUESTION = "Which lamp suits the garden path?";
const thread = { environmentId: EnvironmentId.make("garden"), threadId: ThreadId.make("lamps") };

// Saved notes outlive a test, so each test asks its own question.
function setup(request: string) {
  const onChoose = vi.fn();
  const onSendNotes = vi.fn();
  const looks = questionLooks({
    options: [
      { label: "Lamp A (Recommended)", preview: `![Brass lamp](<${lamp("#c9a227")}>)` },
      { label: "Lamp B", preview: `![Green lamp](<${lamp("#3f7d4e")}>)` },
      { label: "Lamp C", preview: `![Blue lamp](<${lamp("#3b5b8c")}>)` },
    ],
  })!;
  const ui = (
    <PickALookChoices
      requestId={RuntimeRequestId.make(request)}
      questionId="lamp"
      looks={looks}
      question={QUESTION}
      thread={thread}
      disabled={false}
      onChoose={onChoose}
      onSendNotes={onSendNotes}
    />
  );
  return { onChoose, onSendNotes, ui };
}

it("shows each option's picture, with the suggested one marked", async () => {
  const { ui } = setup("pictures");
  await using screen = await render(ui);
  await expect
    .element(screen.getByRole("img", { name: "Green lamp" }))
    .toHaveAttribute("src", lamp("#3f7d4e"));
  await expect.element(screen.getByText("Suggested")).toBeVisible();
});

it("opens the big view from a picture without answering; Escape goes back", async () => {
  const { onChoose, ui } = setup("open");
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp B big" }).click();
  const view = page.getByRole("dialog", { name: QUESTION });
  await expect
    .element(view.getByRole("button", { name: "Lamp B", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(view.getByRole("button", { name: "Choose Lamp C" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(view).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "See Lamp B big" })).toHaveFocus();
  expect(onChoose).not.toHaveBeenCalled();
});

it("moves on to a question with fewer looks", async () => {
  const looks = (names: string[]) =>
    questionLooks({
      options: names.map((name) => ({ label: name, preview: `![${name}](<${lamp("#555")}>)` })),
    })!;
  function TwoQuestions() {
    const [next, setNext] = useState(false);
    return (
      <PickALookChoices
        requestId={RuntimeRequestId.make("two-questions")}
        questionId={next ? "bench" : "lamp"}
        looks={looks(next ? ["Oak", "Pine"] : ["Brass", "Green", "Blue"])}
        question={next ? "Which bench?" : QUESTION}
        thread={thread}
        disabled={false}
        onChoose={() => setNext(true)}
        onSendNotes={() => undefined}
      />
    );
  }
  await using screen = await render(<TwoQuestions />);
  await screen.getByRole("button", { name: "See Blue big" }).click();
  await page.getByRole("button", { name: "Choose Blue" }).click();
  await expect.element(screen.getByRole("button", { name: "See Pine big" })).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("answers once when Choose is pressed twice", async () => {
  const { onChoose, ui } = setup("choose");
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp A big" }).click();
  await userEvent.dblClick(page.getByRole("button", { name: "Choose Lamp A" }));
  await expect.element(page.getByRole("dialog", { name: QUESTION })).not.toBeInTheDocument();
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(onChoose).toHaveBeenCalledWith("Lamp A (Recommended)");
});

it("pins a note where the picture is clicked and sends it once, never as a choice", async () => {
  const { onChoose, onSendNotes, ui } = setup("send-notes");
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp B big" }).click();
  const view = page.getByRole("dialog", { name: QUESTION });
  // The 300 by 200 picture shows at its own size, so this point is 50% across and 25% down.
  await view
    .getByRole("region", { name: "Green lamp, zoomable image" })
    .click({ position: { x: 150, y: 50 } });
  await userEvent.type(
    view.getByRole("textbox", { name: "Note 1 on Lamp B" }),
    "Make the name bigger{Enter}",
  );
  await expect.element(view.getByText("Make the name bigger", { exact: true })).toBeVisible();
  await userEvent.dblClick(view.getByRole("button", { name: "Send 1 note for another round" }));
  await expect.element(view).not.toBeInTheDocument();
  expect(onSendNotes).toHaveBeenCalledTimes(1);
  expect(onSendNotes).toHaveBeenCalledWith(
    "Notes only. This is not a choice. Make another round and ask again.\n" +
      "Lamp B, 50% across, 25% down: Make the name bigger",
  );
  expect(onChoose).not.toHaveBeenCalled();
});

it("closes the note on Escape before the view, and keeps the note for later", async () => {
  const { onSendNotes, ui } = setup("escape-note");
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp A big" }).click();
  const view = page.getByRole("dialog", { name: QUESTION });
  await userEvent.keyboard("n");
  await userEvent.type(view.getByRole("textbox", { name: "Note 1 on Lamp A" }), "Warmer light");
  await userEvent.keyboard("{Escape}");
  await expect
    .element(view.getByRole("button", { name: "Note 1: Warmer light. Arrow keys move it." }))
    .toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(view).not.toBeInTheDocument();
  await expect.element(screen.getByLabelText("1 note")).toBeVisible();
  expect(onSendNotes).not.toHaveBeenCalled();
});

it("drops a note left empty when another pin is opened", async () => {
  const { ui } = setup("empty-note");
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp A big" }).click();
  const view = page.getByRole("dialog", { name: QUESTION });
  const picture = view.getByRole("region", { name: "Brass lamp, zoomable image" });
  await picture.click({ position: { x: 60, y: 50 } });
  await picture.click({ position: { x: 240, y: 150 } });
  await userEvent.type(view.getByRole("textbox", { name: "Note 1 on Lamp A" }), "Warmer{Enter}");
  await userEvent.keyboard("n");
  await view.getByRole("button", { name: "Note 1: Warmer. Arrow keys move it." }).click();
  await expect
    .element(view.getByRole("textbox", { name: "Note 1 on Lamp A" }))
    .toHaveValue("Warmer");
  await expect.element(view.getByRole("button", { name: /^Note 2/ })).not.toBeInTheDocument();
});
