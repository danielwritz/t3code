import {
  EnvironmentId,
  ThreadId,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import type { DuetTask } from "../chat/duetTasksPanel.logic";
import { waitingCardForTask } from "../everything-requests/everythingRequests.logic";
import { workflowDecisionCards } from "../everything-requests/workflowDecisionCards.logic";
import { TaskInspector } from "./DuetTasksPage";

const env = EnvironmentId.make("local");
const ownerRef = { environmentId: env, threadId: ThreadId.make("everything") };

const makeTask = (id: string, title: string, mark: DuetTask["mark"]): DuetTask => {
  const ref = { environmentId: env, threadId: ThreadId.make(id) };
  return {
    key: `${env}\u0000${id}`,
    threadId: ref.threadId,
    remote: undefined,
    title,
    state: mark === "needs" ? "needs_input" : "working",
    mark,
    line: null,
    canSettle: false,
    canReopen: false,
    stop: null,
    failed: false,
    preview: null,
    context: {
      ref,
      owner: ownerRef,
      ownerTitle: "Everything",
      remote: false,
      at: "2026-12-18T12:00:00.000Z",
      trail: [],
      job: `${env}\u0000${id}`,
    },
  };
};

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

function TasksSplitHarness() {
  const waitingTask = makeTask("thread-porch", "Porch light order", "needs");
  const workingTask = makeTask("thread-fence", "Paint the garden fence", "working");
  const tasks = [waitingTask, workingTask];
  const decisions = workflowDecisionCards(env, {
    runs: [makeRun("porch-1", "Porch light order")],
    questions: [
      makeQuestion("porch-1", {
        title: "Order the brass porch light?",
        kind: "one-way",
        choices: ["Place order", "Hold"],
        links: [{ label: "Fixture page", url: "https://example.com/porch-light" }],
        data: {
          body: "Ships Monday for $85.",
          kind: "one-way",
          clickOnly: true,
          ownerThreadId: "thread-porch",
          ownerThreadTitle: "Porch light order",
        },
      }),
    ],
  });
  const needs = { cards: [], workflowDecisions: decisions };
  const [selected, setSelected] = useState<DuetTask>(workingTask);
  const waitingCard = selected.context ? waitingCardForTask(selected.context.ref, needs) : null;

  return (
    <div className="flex h-[700px] w-[1000px]">
      <aside className="flex w-72 flex-col gap-2 border-e border-border p-3">
        {tasks.map((task) => (
          <button key={task.key} type="button" onClick={() => setSelected(task)}>
            {task.title}
          </button>
        ))}
      </aside>
      <main className="flex min-h-0 flex-1 flex-col">
        <TaskInspector
          key={selected.key}
          task={selected}
          items={tasks}
          waitingCard={waitingCard}
          select={setSelected}
          close={() => setSelected(workingTask)}
        />
      </main>
    </div>
  );
}

describe("DuetTasksPage waiting task Design Area (#196)", () => {
  it("opens inline Design Area for a waiting decision task and keeps the thread pane for a non-card task", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <TasksSplitHarness />
      </AppAtomRegistryProvider>,
    );

    // Non-card task starts in its thread pane (no Design Area).
    expect(screen.container.querySelector("[data-design-area]")).toBeNull();

    // Clicking the waiting task opens the inline Design Area with its links, stakes body, and one-way line.
    await screen.getByRole("button", { name: "Porch light order" }).click();
    const area = page.getByRole("dialog", { name: "Order the brass porch light?" });
    await expect.element(area).toBeVisible();
    await expect
      .element(area.getByRole("link", { name: "Fixture page" }))
      .toHaveAttribute("href", "https://example.com/porch-light");
    await expect.element(area.getByText("Ships Monday for $85.")).toBeVisible();
    await expect.element(area.getByRole("note")).toBeVisible();
    await expect.element(area.getByRole("button", { name: "Choose Place order" })).toBeDisabled();

    // Switching back to the non-card task closes Design Area and shows the thread pane again.
    await screen.getByRole("button", { name: "Paint the garden fence" }).click();
    expect(screen.container.querySelector("[data-design-area]")).toBeNull();
  });
});
