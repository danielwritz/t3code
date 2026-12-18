import { EnvironmentId, type WorkflowQuestion, type WorkflowRun } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  WorkflowBatchedDecisions,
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
