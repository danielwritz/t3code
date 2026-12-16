import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2ThreadShell,
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
} from "../../testkit/PersistenceFixtures.ts";
import type { CommandReceiptV2 } from "./CommandReceiptStore.ts";
import { goalMessage, verifiedGoalStatus } from "./VoiceGoal.ts";

const intent = {
  senderThreadId: ThreadId.make("anchor"),
  messageId: MessageId.make("first"),
  objective: "Check the sample",
  driver: ProviderDriverKind.make("codex"),
};

it("prepares only the exact objective and rejects control words and unsupported providers", () => {
  expect(goalMessage(intent)).toEqual({
    messageId: intent.messageId,
    senderThreadId: intent.senderThreadId,
    text: "/goal Check the sample",
    attachments: [],
  });
  for (const objective of ["", "pause", "EDIT", "resume", "clear", "has padding "]) {
    expect(goalMessage({ ...intent, objective })).toBeNull();
  }
  expect(goalMessage({ ...intent, driver: ProviderDriverKind.make("claudeAgent") })).toBeNull();
});

it("requires the same accepted launch, first run and active native goal on every read", () => {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
  const threadId = ThreadId.make("clean");
  const providerThreadId = ProviderThreadId.make("provider");
  const thread = makeThread(threadId, now, {
    createdBy: "agent",
    creationSource: "server",
    activeProviderThreadId: providerThreadId,
  });
  const job = {
    ...intent,
    commandId: CommandId.make("launch"),
    projectId: thread.projectId,
    providerInstanceId: thread.providerInstanceId,
    threadId,
    runId: RunId.make("first-run"),
  };
  const receipt: CommandReceiptV2 = {
    commandId: job.commandId,
    threadId,
    commandType: "thread.create",
    acceptedAt: now,
    resultSequence: 1,
    status: "accepted",
    error: null,
  };
  const run = makeRun(threadId, job.runId, now, {
    providerThreadId,
    userMessageId: job.messageId,
    status: "running",
  });
  const message = makeMessage(threadId, job.messageId, now, {
    role: "user",
    createdBy: "agent",
    creationSource: "server",
    senderThreadId: job.senderThreadId,
    text: "/goal Check the sample",
    runId: job.runId,
  });
  const goal = { objective: job.objective, status: "active" } as const;
  const provider = makeProviderThread(threadId, providerThreadId, now, {
    nativeThreadRef: { driver: job.driver, nativeId: "native", strength: "strong" },
    goal,
  });
  const projection = { thread, runs: [run], messages: [message], providerThreads: [provider] };
  const shell: OrchestrationV2ThreadShell = {
    ...thread,
    latestRunId: run.id,
    activeRunId: run.id,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: now,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    goal,
  };
  expect(verifiedGoalStatus(job, receipt, shell, projection)).toBe("active");
  expect(verifiedGoalStatus(job, { ...receipt, status: "rejected" }, shell, projection)).toBeNull();
  expect(
    verifiedGoalStatus(job, receipt, { ...shell, id: job.senderThreadId }, projection),
  ).toBeNull();
  for (const changed of [
    { ...projection, thread: { ...thread, createdBy: "user" as const } },
    { ...projection, messages: [{ ...message, createdBy: "user" as const }] },
    { ...projection, messages: [{ ...message, creationSource: "web" as const }] },
    { ...projection, providerThreads: [{ ...provider, nativeThreadRef: null }] },
    { ...projection, messages: [{ ...message, text: message.text + " and report back" }] },
    { ...projection, runs: [{ ...run, status: "failed" as const }] },
    { ...projection, providerThreads: [{ ...provider, goal: null }] },
    { ...projection, providerThreads: [{ ...provider, goal: { ...goal, objective: "changed" } }] },
  ]) {
    expect(verifiedGoalStatus(job, receipt, shell, changed)).toBeNull();
  }
  for (const status of ["paused", "complete"] as const) {
    const next = { ...goal, status };
    const updated = { ...projection, providerThreads: [{ ...provider, goal: next }] };
    expect(verifiedGoalStatus(job, receipt, { ...shell, goal: next }, updated)).toBe(
      status === "complete" ? "complete" : null,
    );
  }
});
