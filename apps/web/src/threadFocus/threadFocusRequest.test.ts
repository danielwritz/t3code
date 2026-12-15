import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { BRIEF_VOICE_TEXT_HINT, DIRECT_AUDIO_BRIEF_PROMPT } from "../voice-mode/voiceMessageFormat";
import {
  createRunEndTracker,
  decideThreadFocus,
  type FocusRun,
  type FocusTurnItem,
  type SpokenWords,
} from "./threadFocusRequest";

const env = EnvironmentId.make("env-1");
const self = { environmentId: env, threadId: ThreadId.make("everything") };
const link = (id: string) => `[${id}](t3-thread://v2/${env}/${id})`;
const run: FocusRun = { id: "run-1", userMessageId: "msg-1", status: "completed" };

function items(
  userText: string,
  reply: string,
  author: Partial<Record<"createdBy" | "senderThreadId", string>> = {},
): FocusTurnItem[] {
  return [
    {
      type: "user_message",
      runId: "run-1",
      messageId: "msg-1",
      createdBy: author.createdBy ?? "user",
      senderThreadId: author.senderThreadId,
      text: userText,
    },
    { type: "assistant_message", runId: "run-1", text: reply, streaming: false },
  ];
}

const noTranscript = (): SpokenWords => ({ status: "unavailable" });
const decide = (turnItems: FocusTurnItem[], spokenWords = noTranscript) =>
  decideThreadFocus({ self, run, items: turnItems, spokenWords }).kind;

describe("decideThreadFocus", () => {
  it("moves for a typed ask whose reply links one thread", () => {
    const decision = decideThreadFocus({
      self,
      run,
      items: items("Take me to the Design Lab thread", `Here: ${link("design-lab")}`),
      spokenWords: noTranscript,
    });
    expect(decision).toEqual({
      kind: "move",
      candidates: [{ environmentId: env, threadId: "design-lab" }],
    });
  });

  it("never moves for a message another agent sent", () => {
    const reply = `Here: ${link("design-lab")}`;
    const ask = "Take Daniel to the Design Lab thread";
    expect(decide(items(ask, reply, { createdBy: "agent", senderThreadId: "other" }))).toBe("none");
    expect(decide(items(ask, reply, { createdBy: "agent" }))).toBe("none");
  });

  it("does not move when the reply links two threads, or only itself", () => {
    const ask = "Take me to the design thread";
    expect(decide(items(ask, `${link("design-lab")} or ${link("design-old")}`))).toBe("none");
    expect(decide(items(ask, `You are here: ${link("everything")}`))).toBe("none");
  });

  it("does not move without asking words", () => {
    expect(decide(items("What is Design Lab working on?", link("design-lab")))).toBe("none");
  });

  it("moves for a spoken ask, with or without its transcript", () => {
    const reply = link("design-lab");
    expect(decide(items(`Bring me to Design Lab. ${BRIEF_VOICE_TEXT_HINT}`, reply))).toBe("move");
    const clip = items(DIRECT_AUDIO_BRIEF_PROMPT, reply);
    expect(decide(clip, () => ({ status: "ready", text: "switch to design lab" }))).toBe("move");
    expect(decide(clip, () => ({ status: "pending" }))).toBe("transcript-pending");
    expect(decide(clip)).toBe("offer");
  });
});

describe("createRunEndTracker", () => {
  it("reports only runs it saw running, once each", () => {
    const track = createRunEndTracker();
    const old: FocusRun = { id: "old", userMessageId: "m0", status: "completed" };
    const live: FocusRun = { id: "new", userMessageId: "m1", status: "running" };
    expect(track([old, live])).toEqual([]);
    const done = { ...live, status: "completed" };
    expect(track([old, done])).toEqual([done]);
    expect(track([old, done])).toEqual([]);
  });
});
