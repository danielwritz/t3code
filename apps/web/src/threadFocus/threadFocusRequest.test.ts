import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { BRIEF_VOICE_TEXT_HINT, DIRECT_AUDIO_BRIEF_PROMPT } from "../voice-mode/voiceMessageFormat";
import {
  asksToBeTaken,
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

  it("never moves for Call Helper work requests, second looks, or split wrappers", () => {
    const reply = `Updated: ${link("porch-lamp")}`;
    const callHelperBrief = [
      '[Voice call request R1: "check shed"]',
      'This request came from a voice call on the thread "Porch Lamp". Several threads work for this call at once. Do only this request.',
      'Your part: "check shed". If the user\'s words below hold other jobs too, they go to other threads: do not do them or report on them.',
      "",
      'The user\'s words: "check the shed and take me to Porch Lamp"',
    ].join("\n");
    const secondLook = [
      "[Second look: a check from T3 Code's call helper on this thread's live voice call]",
      'Heard at 3:00 PM, exactly as transcribed: "take me to Garden Fence"',
    ].join("\n");
    const splitFollowUp =
      'Check the trim and take me to Paint Shop\n(Only the part about "paint trim" is for you. The rest goes to other threads: do not do it or report on it.)';

    expect(decide(items(callHelperBrief, reply))).toBe("none");
    expect(decide(items(secondLook, reply))).toBe("none");
    expect(decide(items(splitFollowUp, reply))).toBe("none");
  });

  it("moves for direct navigation asks, including after leading system headers", () => {
    const reply = `Here: ${link("garden-fence")}`;
    for (const prompt of [
      "take me to Porch Lamp",
      "please go to Garden Fence",
      "open the Paint Shop thread",
      '[Screen Sight ref ss_1 | "Porch"]\nTake me to Porch Lamp',
      "[Voice call: brief]\nPlease switch to Garden Fence",
    ]) {
      expect(decide(items(prompt, reply)), prompt).toBe("move");
    }
  });
});

describe("asksToBeTaken", () => {
  it("matches direct user navigation asks", () => {
    for (const phrase of [
      "take me to Porch Lamp",
      "bring me to Garden Fence",
      "move me to Paint Shop",
      "switch me to Porch Lamp",
      "Find the Garden Fence thread and take me there",
      "Check the shed and take me to Porch Lamp",
      "Just take me to Porch Lamp",
      "No, take me to Garden Fence",
      "Hey helper, take me to Porch Lamp",
      "Um, take me to Porch Lamp",
      "I want you to take me to Porch Lamp",
      "go to Porch Lamp",
      "switch to Garden Fence",
      "jump over to Paint Shop",
      "can you go to Porch Lamp?",
      "please switch to Garden Fence",
      "open the Porch Lamp thread",
      "pull up the Garden Fence thread",
    ]) {
      expect(asksToBeTaken(phrase), phrase).toBe(true);
    }
  });

  it("rejects third-person, conditional, negative, quoted, code, and system-header mentions", () => {
    for (const phrase of [
      "they go to other threads",
      "if I go to the thread, which I can't",
      "when I go to the settings",
      "when we switch to Garden Fence",
      "I can't go to that thread",
      "don't go to Porch Lamp",
      "don't take me there",
      "Please don't take me to Garden Fence",
      "never take me to Porch Lamp",
      "Check the shed and don't take me to Porch Lamp",
      "Check the shed and go to settings",
      "words go to the main thread",
      "requests go to other threads",
      "should go to Porch Lamp",
      "it goes to Porch Lamp",
      "> take me to Porch Lamp",
      "```\ngo to Porch Lamp\n```",
      '[Screen Sight ref ss_1 | "take me to Porch Lamp"]\nCheck the Porch Lamp wiring',
      "[Voice call: go to Porch Lamp]\nHow is Paint Shop looking?",
    ]) {
      expect(asksToBeTaken(phrase), phrase).toBe(false);
    }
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
