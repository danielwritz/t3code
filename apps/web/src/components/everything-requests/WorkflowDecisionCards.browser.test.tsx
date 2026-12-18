import {
  EnvironmentId,
  type ScopedThreadRef,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  WorkflowBatchedDecisions,
  WorkflowDecisionCardList,
  type WorkflowAnswerPayload,
  type WorkflowAskBackHandler,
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
  startedAt: "2026-12-17T20:00:00.000Z",
  updatedAt: "2026-12-17T20:00:00.000Z",
  endedAt: null,
});

const makeQuestion = (runId: string, request: Schema.Json): WorkflowQuestion => ({
  runId,
  name: "decision",
  request,
  askedAt: "2026-12-17T20:01:00.000Z",
  thread: null,
});

describe("WorkflowDecisionCards", () => {
  it("submits a normal pick with recommended badge and optional note via answer handler", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("pick-1", "Font choice")],
      questions: [
        makeQuestion("pick-1", {
          title: "Pick report heading font",
          kind: "pick",
          choices: ["Lexend", "Inter"],
          choiceDetails: [{ value: "Lexend", description: "High-legibility display font" }],
          data: {
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-design",
            ownerThreadTitle: "Design lead",
            choiceMeta: [
              { value: "Lexend", recommended: true },
              { value: "Inter", recommended: false },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
      />,
    );
    await expect.element(screen.getByText("Recommended")).toBeVisible();
    await screen.getByLabelText("Note for Pick report heading font").fill("Reads great");
    await screen.getByRole("button", { name: /Lexend/ }).click();

    expect(submitted).toEqual([
      { runId: "pick-1", name: "decision", choice: "Lexend", reason: "Reads great" },
    ]);
  });

  it("enforces anti-reflex 2-step confirmation on one-way clickOnly cards and never shows Recommended", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("ow-1", "Release deploy")],
      questions: [
        makeQuestion("ow-1", {
          title: "Publish Checkout Rules to live merchants?",
          kind: "one-way",
          choices: ["Publish live", "Hold"],
          data: {
            kind: "one-way",
            clickOnly: true,
            choiceMeta: [
              { value: "Publish live", recommended: true },
              { value: "Hold", recommended: false },
            ],
            rejectedAttempts: [
              { at: "2026-12-17T20:02:00.000Z", by: "worker", choice: "Publish live" },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
      />,
    );
    await expect.element(screen.getByText("One-way action · click to confirm in T3")).toBeVisible();
    await expect
      .element(screen.getByText("Blocked 1 unauthorized agent answer attempt."))
      .toBeVisible();
    await expect.element(screen.getByText("Recommended")).not.toBeInTheDocument();

    // First click arms confirmation only — does NOT submit!
    await screen.getByRole("button", { name: "Publish live" }).click();
    expect(submitted).toEqual([]);
    await expect.element(screen.getByText("Confirm Publish live?")).toBeVisible();

    // Second explicit Confirm click submits via handler
    await screen.getByRole("button", { name: "Confirm" }).click();
    expect(submitted).toEqual([{ runId: "ow-1", name: "decision", choice: "Publish live" }]);
  });

  it("renders 2x PNG picture picks through PickALook and submits from the big view", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("pic-1", "Lamp look")],
      questions: [
        makeQuestion("pic-1", {
          title: "Which lamp look fits best?",
          kind: "pick",
          choices: ["Warm brass", "Forest green"],
          data: {
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-lamp",
            ownerThreadTitle: "Listing lead",
            choiceMeta: [
              { value: "Warm brass", preview: lampSvg("#c9a227"), recommended: true },
              { value: "Forest green", preview: lampSvg("#3f7d4e"), recommended: false },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
      />,
    );
    await expect.element(screen.getByRole("img", { name: "Warm brass" })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Forest green" })).toBeVisible();

    await screen.getByRole("button", { name: "See Forest green big" }).click();
    const dialog = page.getByRole("dialog", { name: "Which lamp look fits best?" });
    await dialog.getByRole("button", { name: "Choose Forest green" }).click();

    expect(submitted).toEqual([{ runId: "pic-1", name: "decision", choice: "Forest green" }]);
  });

  it("requires explicit Confirm on a one-way picture card and never auto-submits notes", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("ow-pic-1", "Checkout release")],
      questions: [
        makeQuestion("ow-pic-1", {
          title: "Publish Checkout Rules update?",
          kind: "one-way",
          choices: ["Publish live", "Change copy"],
          data: {
            kind: "one-way",
            clickOnly: true,
            ownerThreadId: "thread-release",
            ownerThreadTitle: "Release lane",
            choiceMeta: [
              { value: "Publish live", preview: lampSvg("#3f7d4e"), recommended: true },
              { value: "Change copy", preview: lampSvg("#c9a227"), recommended: false },
            ],
          },
        }),
      ],
    });

    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
      />,
    );
    await expect.element(screen.getByText("One-way action · click to confirm in T3")).toBeVisible();
    await expect.element(screen.getByText("Suggested")).not.toBeInTheDocument();

    // Notes on a one-way picture card only fill the note box — never auto-submit "Change copy".
    await screen.getByRole("button", { name: "See Publish live big" }).click();
    const firstDialog = page.getByRole("dialog", { name: "Publish Checkout Rules update?" });
    await userEvent.keyboard("n");
    await userEvent.type(
      firstDialog.getByRole("textbox", { name: "Note 1 on Publish live" }),
      "Checked spacing{Enter}",
    );
    await firstDialog.getByRole("button", { name: "Send 1 note for another round" }).click();
    await expect.element(firstDialog).not.toBeInTheDocument();
    expect(submitted).toEqual([]);
    await expect
      .element(screen.getByLabelText("Note for Publish Checkout Rules update?"))
      .toHaveValue(
        "Notes only. This is not a choice. Make another round and ask again.\n" +
          "Publish live, 50% across, 50% down: Checked spacing",
      );

    // Choose in big view arms the Confirm bar instead of submitting immediately.
    await screen.getByRole("button", { name: "See Publish live big" }).click();
    const secondDialog = page.getByRole("dialog", { name: "Publish Checkout Rules update?" });
    await secondDialog.getByRole("button", { name: "Choose Publish live" }).click();
    await expect.element(secondDialog).not.toBeInTheDocument();
    expect(submitted).toEqual([]);
    await expect.element(screen.getByText("Confirm Publish live?")).toBeVisible();

    // Only clicking Confirm submits the one-way choice.
    await screen.getByRole("button", { name: "Confirm" }).click();
    expect(submitted).toEqual([
      {
        runId: "ow-pic-1",
        name: "decision",
        choice: "Publish live",
        reason:
          "Notes only. This is not a choice. Make another round and ask again.\n" +
          "Publish live, 50% across, 50% down: Checked spacing",
      },
    ]);
  });

  it("keeps quiet-hours / voice-call batched cards collapsed under Saved for later until expanded", async () => {
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("batch-1", "Night tweak")],
      questions: [
        makeQuestion("batch-1", {
          title: "Batch test card",
          kind: "pick",
          choices: ["Keep", "Skip"],
          data: {
            kind: "pick",
            batching: { quietHours: true, duringVoiceCall: false, urgent: false },
          },
        }),
      ],
    });

    await using screen = await render(
      <WorkflowBatchedDecisions cards={groups.batched} onAnswer={async () => null} />,
    );
    const toggle = screen.getByRole("button", { name: /Saved for later/ });
    await expect.element(toggle).toBeVisible();
    await expect.element(screen.getByText(/Batch test card/)).not.toBeInTheDocument();

    await toggle.click();
    await expect.element(screen.getByText(/Batch test card/)).toBeVisible();
  });
});

const paintCard = (input: { readonly clickOnly: boolean; readonly owner: boolean }) =>
  workflowDecisionCards(env, {
    runs: [makeRun("paint-1", "Garden shed")],
    questions: [
      makeQuestion("paint-1", {
        title: "Pick a paint color",
        kind: input.clickOnly ? "one-way" : "pick",
        choices: ["Sage green", "Barn red"],
        data: {
          kind: input.clickOnly ? "one-way" : "pick",
          clickOnly: input.clickOnly,
          ...(input.owner ? { ownerThreadId: "thread-shed", ownerThreadTitle: "Shed lead" } : {}),
        },
      }),
    ],
  });

const askBackRecorder = (failure: string | null = null) => {
  const asked: Array<{ owner: ScopedThreadRef; text: string }> = [];
  const onAskBack: WorkflowAskBackHandler = async (owner, text) => {
    asked.push({ owner, text });
    return failure;
  };
  return { asked, onAskBack };
};

const cheaperQuestion =
  'Question about the open card "Pick a paint color" (not an answer to it):\n\n' +
  "Is there a cheaper paint?";

describe("WorkflowDecisionCards Ask back", () => {
  it("sends the note to the owner thread without answering the card", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const { asked, onAskBack } = askBackRecorder();
    const groups = paintCard({ clickOnly: false, owner: true });
    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
        onAskBack={onAskBack}
      />,
    );
    const askBack = screen.getByRole("button", { name: "Ask back" });
    const note = screen.getByLabelText("Note for Pick a paint color");
    await expect.element(askBack).toBeDisabled();
    await note.fill("   ");
    await expect.element(askBack).toBeDisabled();

    await note.fill("Is there a cheaper paint?");
    await askBack.click();

    expect(asked).toEqual([
      { owner: { environmentId: env, threadId: "thread-shed" }, text: cheaperQuestion },
    ]);
    expect(submitted).toEqual([]);
    await expect.element(screen.getByText("Sent to Shed lead")).toBeVisible();
    await expect.element(note).toHaveValue("");
    await expect.element(screen.getByRole("button", { name: "Sage green" })).toBeEnabled();
    await expect.element(screen.getByRole("button", { name: "Barn red" })).toBeEnabled();
  });

  it("sends on Enter, but not on Shift+Enter or with an empty note", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const { asked, onAskBack } = askBackRecorder();
    const groups = paintCard({ clickOnly: false, owner: true });
    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
        onAskBack={onAskBack}
      />,
    );
    const note = screen.getByLabelText("Note for Pick a paint color");
    await userEvent.type(note, "{Enter}");
    expect(asked).toEqual([]);

    await userEvent.type(note, "Is there{Shift>}{Enter}{/Shift}a cheaper paint?");
    expect(asked).toEqual([]);
    await expect.element(note).toHaveValue("Is there\na cheaper paint?");

    await note.fill("Is there a cheaper paint?");
    await userEvent.type(note, "{Enter}");
    expect(asked).toEqual([
      { owner: { environmentId: env, threadId: "thread-shed" }, text: cheaperQuestion },
    ]);
    expect(submitted).toEqual([]);
  });

  it("never arms or confirms a choice on a one-way card", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const { asked, onAskBack } = askBackRecorder();
    const groups = paintCard({ clickOnly: true, owner: true });
    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
        onAskBack={onAskBack}
      />,
    );
    const note = screen.getByLabelText("Note for Pick a paint color");
    await note.fill("Is there a cheaper paint?");
    await screen.getByRole("button", { name: "Ask back" }).click();
    expect(asked).toHaveLength(1);
    expect(submitted).toEqual([]);
    await expect.element(screen.getByText("Confirm Sage green?")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Confirm Barn red?")).not.toBeInTheDocument();

    // An armed choice stays armed and unconfirmed through a question.
    await screen.getByRole("button", { name: "Barn red" }).click();
    await note.fill("Does red fade in the sun?");
    await userEvent.type(note, "{Enter}");
    expect(asked).toHaveLength(2);
    expect(submitted).toEqual([]);
    await expect.element(screen.getByText("Confirm Barn red?")).toBeVisible();
  });

  it("keeps the note and shows the error when the send fails", async () => {
    const { asked, onAskBack } = askBackRecorder("The shed thread is offline.");
    const groups = paintCard({ clickOnly: false, owner: true });
    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async () => null}
        onAskBack={onAskBack}
      />,
    );
    const note = screen.getByLabelText("Note for Pick a paint color");
    await note.fill("Is there a cheaper paint?");
    await screen.getByRole("button", { name: "Ask back" }).click();
    expect(asked).toHaveLength(1);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The shed thread is offline.");
    await expect.element(note).toHaveValue("Is there a cheaper paint?");
    await expect.element(screen.getByText(/Sent to/)).not.toBeInTheDocument();
  });

  it("offers no Ask back without an owner thread and Enter sends nothing", async () => {
    const submitted: WorkflowAnswerPayload[] = [];
    const { asked, onAskBack } = askBackRecorder();
    const groups = paintCard({ clickOnly: false, owner: false });
    await using screen = await render(
      <WorkflowDecisionCardList
        cards={groups.active}
        onAnswer={async (input) => {
          submitted.push(input);
          return null;
        }}
        onAskBack={onAskBack}
      />,
    );
    const note = screen.getByLabelText("Note for Pick a paint color");
    await expect
      .element(note)
      .toHaveAttribute("placeholder", "Optional note · goes with your choice");
    await expect.element(screen.getByRole("button", { name: "Ask back" })).not.toBeInTheDocument();
    await userEvent.type(note, "Is there a cheaper paint?{Enter}");
    expect(asked).toEqual([]);
    expect(submitted).toEqual([]);
  });
});
