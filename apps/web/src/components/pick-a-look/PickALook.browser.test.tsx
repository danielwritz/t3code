import { EnvironmentId, ThreadId } from "@t3tools/contracts";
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

function setup() {
  const onChoose = vi.fn();
  const looks = questionLooks({
    options: [
      { label: "Lamp A (Recommended)", preview: `![Brass lamp](<${lamp("#c9a227")}>)` },
      { label: "Lamp B", preview: `![Green lamp](<${lamp("#3f7d4e")}>)` },
      { label: "Lamp C", preview: `![Blue lamp](<${lamp("#3b5b8c")}>)` },
    ],
  })!;
  const ui = (
    <PickALookChoices
      questionId="lamp"
      looks={looks}
      question={QUESTION}
      thread={thread}
      disabled={false}
      onChoose={onChoose}
    />
  );
  return { onChoose, ui };
}

it("shows each option's picture, with the suggested one marked", async () => {
  const { ui } = setup();
  await using screen = await render(ui);
  await expect
    .element(screen.getByRole("img", { name: "Green lamp" }))
    .toHaveAttribute("src", lamp("#3f7d4e"));
  await expect.element(screen.getByText("Suggested")).toBeVisible();
});

it("opens the big view from a picture without answering; Escape goes back", async () => {
  const { onChoose, ui } = setup();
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
        questionId={next ? "bench" : "lamp"}
        looks={looks(next ? ["Oak", "Pine"] : ["Brass", "Green", "Blue"])}
        question={next ? "Which bench?" : QUESTION}
        thread={thread}
        disabled={false}
        onChoose={() => setNext(true)}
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
  const { onChoose, ui } = setup();
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "See Lamp A big" }).click();
  await userEvent.dblClick(page.getByRole("button", { name: "Choose Lamp A" }));
  await expect.element(page.getByRole("dialog", { name: QUESTION })).not.toBeInTheDocument();
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(onChoose).toHaveBeenCalledWith("Lamp A (Recommended)");
});
