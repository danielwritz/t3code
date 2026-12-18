import { EnvironmentId, type WorkflowQuestion, type WorkflowRun } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ASK_BACK_CANCEL_REASON,
  cardHeading,
  clearsOnAskBack,
  formatAskBackMessage,
  reviseChoiceForNotes,
  workflowDecisionCards,
} from "./workflowDecisionCards.logic";

const env = EnvironmentId.make("local");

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

const makeQuestion = (
  runId: string,
  askedAt: string,
  request: Schema.Json,
  name = "decision",
): WorkflowQuestion => ({
  runId,
  name,
  request,
  askedAt,
  thread: null,
});

describe("workflowDecisionCards", () => {
  it("parses picks with 2x PNG local picture previews and owner thread refs, oldest first", () => {
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("r2", "Later"), makeRun("r1", "Lamp pick")],
      questions: [
        makeQuestion("r2", "2026-12-17T20:05:00.000Z", {
          title: "Pick font",
          kind: "pick",
          choices: ["Lexend", "Inter"],
          data: {
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-font",
            ownerThreadTitle: "Design lead",
            choiceMeta: [
              { value: "Lexend", recommended: true },
              { value: "Inter", recommended: false },
            ],
          },
        }),
        makeQuestion("r1", "2026-12-17T20:01:00.000Z", {
          title: "Pick hero look",
          kind: "pick",
          choices: ["Warm lamp", "Cool lamp"],
          data: {
            kind: "pick",
            clickOnly: false,
            ownerThreadId: "thread-hero",
            ownerThreadTitle: "Storefront lead",
            topicKey: "hero-lamp",
            choiceMeta: [
              { value: "Warm lamp", preview: "D:/shots/warm@2x.png", recommended: true },
              { value: "Cool lamp", preview: "![Cool](D:/shots/cool@2x.png)", recommended: false },
            ],
          },
        }),
      ],
    });

    expect(groups.active.map((card) => card.runId)).toEqual(["r1", "r2"]);
    expect(groups.batched).toEqual([]);
    const hero = groups.active[0]!;
    expect(hero.ownerThread).toEqual({ environmentId: env, threadId: "thread-hero" });
    expect(hero.ownerTitle).toBe("Storefront lead");
    expect(hero.topicKey).toBe("hero-lamp");
    expect(hero.choices[0]!.recommended).toBe(true);
    expect(hero.looks).toHaveLength(2);
    expect(hero.looks?.[0]?.suggested).toBe(true);
    expect(hero.looks?.[0]?.source._tag).toBe("WorkspaceFile");
    expect(hero.looks?.[1]?.alt).toBe("Cool");
  });

  it("enforces anti-reflex stripping on one-way / clickOnly cards and records rejected attempts", () => {
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("r-ow", "Publish release")],
      questions: [
        makeQuestion("r-ow", "2026-12-17T20:10:00.000Z", {
          title: "Publish Checkout Rules to live merchants?",
          kind: "one-way",
          choices: ["Publish live", "Hold"],
          data: {
            kind: "one-way",
            clickOnly: true,
            choiceMeta: [
              { value: "Publish live", preview: "D:/shots/after@2x.png", recommended: true },
              { value: "Hold", preview: "D:/shots/before@2x.png", recommended: false },
            ],
            rejectedAttempts: [
              { at: "2026-12-17T20:11:00.000Z", by: "worker", choice: "Publish live" },
            ],
          },
        }),
      ],
    });

    const card = groups.active[0]!;
    expect(card.clickOnly).toBe(true);
    expect(card.choices.every((c) => c.recommended === false)).toBe(true);
    expect(card.looks?.every((l) => l.suggested === false)).toBe(true);
    expect(card.rejectedAttempts).toBe(1);
  });

  it("splits quiet-hours and voice-call batched cards from urgent / active cards", () => {
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("r-quiet", "Quiet"), makeRun("r-call", "Call"), makeRun("r-urgent", "Urgent")],
      questions: [
        makeQuestion("r-quiet", "2026-12-18T03:00:00.000Z", {
          title: "Overnight color tweak",
          kind: "pick",
          choices: ["A", "B"],
          data: {
            kind: "pick",
            batching: {
              quietHours: true,
              duringVoiceCall: false,
              urgent: false,
              queuedUntil: "2026-12-18T13:00:00.000Z",
            },
          },
        }),
        makeQuestion("r-call", "2026-12-17T21:15:00.000Z", {
          title: "Mid-call icon pick",
          kind: "pick",
          choices: ["A", "B"],
          data: {
            kind: "pick",
            batching: { quietHours: false, duringVoiceCall: true, urgent: false },
          },
        }),
        makeQuestion("r-urgent", "2026-12-18T03:05:00.000Z", {
          title: "Live outage rollback",
          kind: "one-way",
          choices: ["Rollback", "Stay"],
          data: {
            kind: "one-way",
            clickOnly: true,
            batching: { quietHours: true, duringVoiceCall: true, urgent: true },
          },
        }),
      ],
    });

    expect(groups.active.map((c) => c.runId)).toEqual(["r-urgent"]);
    expect(groups.batched.map((c) => c.runId)).toEqual(["r-call", "r-quiet"]);
  });

  it("finds a revise choice when present for picture notes", () => {
    expect(
      reviseChoiceForNotes([
        {
          value: "Option A",
          description: null,
          requireReason: false,
          preview: null,
          recommended: false,
        },
        {
          value: "Revise with notes",
          description: null,
          requireReason: true,
          preview: null,
          recommended: false,
        },
      ])?.value,
    ).toBe("Revise with notes");
    expect(
      reviseChoiceForNotes([
        {
          value: "Option A",
          description: null,
          requireReason: false,
          preview: null,
          recommended: false,
        },
        {
          value: "Option B",
          description: null,
          requireReason: false,
          preview: null,
          recommended: false,
        },
      ]),
    ).toBeNull();
  });
});

describe("cardHeading", () => {
  const heading = (ownerTitle: string | null, title: string) => cardHeading({ ownerTitle, title });

  it("shows the text once when the titles match apart from case, spaces and punctuation", () => {
    expect(heading("Paint shop: color pick", "Paint shop, color pick")).toEqual({
      owner: null,
      title: "Paint shop, color pick",
    });
    expect(heading("Paint shop · color-pick", "paint shop color pick")).toEqual({
      owner: null,
      title: "Paint shop · color-pick",
    });
  });

  it("shows the longer text once when one title starts with the other", () => {
    expect(heading("Paint shop: color pick", "Paint shop, color pick for the front door")).toEqual({
      owner: null,
      title: "Paint shop, color pick for the front door",
    });
    expect(heading("Garden lamps: path and porch", "Garden lamps")).toEqual({
      owner: null,
      title: "Garden lamps: path and porch",
    });
  });

  it("keeps both when they differ, and the title alone without an owner", () => {
    expect(heading("Paint shop", "Which blue for the front door?")).toEqual({
      owner: "Paint shop",
      title: "Which blue for the front door?",
    });
    // Sharing a first word is not a repeat.
    expect(heading("Paint shop", "Paint drying times")).toEqual({
      owner: "Paint shop",
      title: "Paint drying times",
    });
    expect(heading("Paint", "Painting the porch")).toEqual({
      owner: "Paint",
      title: "Painting the porch",
    });
    expect(heading(null, "Which blue?")).toEqual({ owner: null, title: "Which blue?" });
  });
});

describe("workflowDecisionCards links", () => {
  it("keeps web and local file links while dropping unsafe schemes", () => {
    const groups = workflowDecisionCards(env, {
      runs: [makeRun("r-links", "Review")],
      questions: [
        makeQuestion("r-links", "2026-12-18T12:00:00.000Z", {
          title: "Check the garden review",
          kind: "pick",
          choices: ["Approve", "Revise"],
          links: [
            { label: "Listing", url: "https://example.com/listing" },
            { label: "Review sheet", url: "file:///D:/garden/review.html" },
            { label: "Bad link", url: "javascript:alert(1)" },
          ],
          data: { kind: "pick" },
        }),
      ],
    });
    expect(groups.active[0]!.links).toEqual([
      { label: "Listing", url: "https://example.com/listing" },
      { label: "Review sheet", url: "file:///D:/garden/review.html" },
    ]);
  });
});

describe("Ask back helpers", () => {
  it("only auto-cancels standalone decision-card workflows", () => {
    expect(ASK_BACK_CANCEL_REASON).toBe("Asked back in thread");
    expect(clearsOnAskBack({ workflow: "decision-card" })).toBe(true);
    expect(clearsOnAskBack({ workflow: "nightly-deploy" })).toBe(false);
    expect(clearsOnAskBack({ workflow: "release-pipeline" })).toBe(false);
    expect(clearsOnAskBack({ workflow: "" })).toBe(false);
  });

  it("tells the thread when the card was cleared and keeps open-card wording otherwise", () => {
    expect(formatAskBackMessage("Pick a paint color", "Any satin finish?", true)).toBe(
      'Question about the card "Pick a paint color" (not an answer; card cleared from Needs you, open a fresh card if a decision is still needed):\n\nAny satin finish?',
    );
    expect(formatAskBackMessage("Pick a paint color", "Any satin finish?", false)).toBe(
      'Question about the open card "Pick a paint color" (not an answer to it):\n\nAny satin finish?',
    );
  });
});
