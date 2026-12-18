import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CALL_HELPER_MAX_THREADS,
  createCallHelper,
  readThreadReply,
  type CallHelperActions,
} from "./callHelper";
import type { TalkLine } from "./callHelperWords";

/** A call on "Garden plan" whose helper replies come from `script`, by turn. */
function setup(
  script: Array<string | Error>,
  talk: TalkLine[] = [],
  listed = [
    { threadId: "garden", title: "Garden plan" },
    { threadId: "kites", title: "Kite club", state: "idle" },
  ],
) {
  const followed: string[] = [];
  const contexts: string[] = [];
  const started: Array<{ title: string; text: string }> = [];
  const sent: Array<Parameters<CallHelperActions["send"]>[0]> = [];
  const opened: string[] = [];
  const said: string[] = [];
  let threads = 0;
  const start = vi.fn<CallHelperActions["start"]>(async (input) => {
    started.push(input);
    return `thread-${++threads}`;
  });
  const send = vi.fn<CallHelperActions["send"]>(async (input) => {
    sent.push(input);
  });
  const helper = createCallHelper({
    callThread: { threadId: "garden", title: "Garden plan" },
    converse: async ({ context }) => {
      contexts.push(context);
      const next = script.shift();
      if (next === undefined || next instanceof Error) throw next ?? new Error("no reply");
      return next;
    },
    actions: {
      start,
      send,
      open: (threadId) => opened.push(threadId),
      threads: () => listed,
      latestReply: () => null,
      follow: (threadId) => followed.push(threadId),
    },
    announce: (text) => said.push(text),
    busy: () => false,
    talk: () => talk,
    now: () => vi.getMockedSystemTime()?.getTime() ?? 0,
    clock: () => "9:15 AM",
  });
  const say = (words: string) => helper.respond(words, new AbortController().signal);
  return { helper, say, contexts, started, sent, start, send, opened, said, followed };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-02T14:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("call helper", () => {
  it("starts five jobs at once, each with only its own part", async () => {
    const call = setup([
      '{work new "bird book"} {work new "tide table"} {work new "bus times"} {work new "sun hat"} {work new "picnic rug"} On it.',
    ]);
    const reply = await call.say("A bird book, the tides, the bus, a sun hat and a picnic rug");
    await vi.runAllTicks();
    expect(reply).toEqual({ speech: "On it.", hold: false, handoff: false });
    expect(call.started.map((s) => s.title)).toEqual([
      "Bird book",
      "Tide table",
      "Bus times",
      "Sun hat",
      "Picnic rug",
    ]);
    expect(call.started[1]?.text).toContain('Your part: "tide table"');
  });

  it("fills every free thread, says when work waits, and a stop frees a thread at once", async () => {
    const tags = Array.from(
      { length: CALL_HELPER_MAX_THREADS + 2 },
      (_, i) => `{work new "job ${i + 1}"}`,
    );
    const call = setup([
      `${tags.join(" ")} Started them.`,
      "{stop R7} Dropped it.",
      "{stop R1} Dropped it.",
    ]);
    const reply = await call.say("Eight small jobs, please");
    await vi.runAllTicks();
    expect(call.started).toHaveLength(CALL_HELPER_MAX_THREADS);
    expect(reply.speech).toMatch(/wait for a free thread\.$/);
    expect((await call.say("Forget the seventh one")).speech).toBe("Dropped it before it started.");
    expect(call.sent).toEqual([]);
    expect((await call.say("Forget the first one")).speech).toBe("I told it to stop.");
    await vi.runAllTicks();
    expect(call.sent).toEqual([
      {
        threadId: "thread-1",
        stop: true,
        text: 'The user cancelled this on the call: "job 1". Drop only that and go on with your other work.',
      },
    ]);
    expect(call.started).toHaveLength(CALL_HELPER_MAX_THREADS + 1);
    expect(call.started.at(-1)?.title).toBe("Job 8");
  });

  it("sends a job to a listed thread and opens a thread only when asked to see it", async () => {
    const call = setup([
      '{work in "Kite club" "Sunday wind"} {open "Kite club"} Asked the kite club.',
      '{open "Kite club"} Here it is.',
    ]);
    const first = await call.say("Ask the kite club about Sunday's wind");
    await vi.runAllTicks();
    expect(call.sent).toHaveLength(1);
    expect(call.sent[0]?.threadId).toBe("kites");
    expect(call.opened).toEqual([]);
    expect(first.speech).toBe('I stayed here. Say "open Kite club" to see it.');
    await call.say("Show me the kite club");
    expect(call.opened).toEqual(["kites"]);
  });

  it("hands the words to the call's thread when the helper fails or cannot be read", async () => {
    const failed = setup([new Error("late")]);
    expect(await failed.say("Plan the shed")).toMatchObject({ handoff: true });
    const unreadable = setup(['work new "shed" is what I would do']);
    expect(await unreadable.say("Plan the shed")).toMatchObject({ handoff: true });
    expect(failed.started).toEqual([]);
  });

  it("keeps handed-off words on the board as working, so a later remark does not redo them", async () => {
    const call = setup([new Error("late"), "Still here."]);
    expect(await call.say("Plan the shed roof")).toMatchObject({ handoff: true });
    expect(await call.say("Are you still there?")).toMatchObject({ speech: "Still here." });
    expect(call.contexts[1]).toMatch(/R1 "shed roof" \| working/);
    expect(call.started).toEqual([]);
    expect(call.followed).toEqual(["garden"]);
    // The call thread's own reply is read out as today, and not told again by the helper.
    expect(call.helper.owns("garden")).toBe(false);
    call.helper.threadSettled("garden", { kind: "done", text: "Spoken: The roof needs felt." });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.helper.requests()[0]).toMatchObject({ state: "done" });
    expect(call.said).toEqual([]);
  });

  it("sends a stop note for handed-off words while the call thread waits for approval", async () => {
    const call = setup([new Error("late"), "{stop R1} Dropped the shed roof."]);
    await call.say("Plan the shed roof");
    call.helper.threadSettled("garden", { kind: "approval", text: "" });
    expect((await call.say("Forget the shed roof")).speech).toBe("I told it to stop.");
    expect(call.sent).toEqual([expect.objectContaining({ threadId: "garden", stop: true })]);
  });

  it("sends a quick stop once the new thread exists, without claiming success early", async () => {
    const call = setup([
      '{work new "porch lamp"} On it.',
      "{stop R1} Stopped.",
      "{stop R1} Dropped it.",
    ]);
    const opening = Promise.withResolvers<string>();
    call.start.mockReturnValueOnce(opening.promise);
    await call.say("Plan the porch lamp");
    const reply = call.say("Forget that");
    await vi.advanceTimersByTimeAsync(0);
    expect(call.sent).toEqual([]);
    opening.resolve("lamp");
    expect((await reply).speech).toBe("I told it to stop.");
    await call.say("Forget that");
    expect(call.sent).toEqual([expect.objectContaining({ threadId: "lamp", stop: true })]);
  });

  it("leaves finished work alone when another request uses the same thread", async () => {
    const call = setup([
      '{work in "Kite club" "wind"} On it.',
      '{work in "Kite club" "rain"} On it.',
      "{stop R1} Dropped it.",
    ]);
    await call.say("Check the wind");
    call.helper.threadSettled("kites", { kind: "done", text: "Spoken: Light wind." });
    await call.say("Check the rain");
    expect((await call.say("Forget the wind")).speech).toBe("That request already ended.");
    expect(call.sent).toHaveLength(2);
    expect(call.helper.requests()[1]?.state).toBe("working");
  });

  it("confirms two stops once and acknowledges work started in the same breath", async () => {
    const call = setup([
      '{work new "fence"} {work new "shed"} On it.',
      '{stop R1} {stop R2} {work new "lamps"} Dropped both. Starting the lamps.',
    ]);
    await call.say("Plan the fence and shed");
    const reply = await call.say("Forget the fence and shed, and plan the lamps");
    expect(call.sent.map((s) => s.threadId)).toEqual(["thread-1", "thread-2"]);
    expect(call.started.at(-1)?.title).toBe("Lamps");
    expect(reply.speech).toBe("I told it to stop. On it.");
  });

  it("reports a rejected stop through failure news without saying it was sent", async () => {
    const call = setup([
      '{work new "porch lamp"} On it.',
      "{stop R1} Dropped it.",
      new Error("late"),
    ]);
    await call.say("Plan the porch lamp");
    call.send.mockRejectedValueOnce(new Error("offline"));
    expect(await call.say("Forget that")).toMatchObject({ speech: "", handoff: false });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.said).toEqual(["I couldn't reach the thread to tell it to stop."]);
  });

  it("hands off when the second try after a false claim is empty, unknown or cut off", async () => {
    for (const again of ["", "{handoff}", '{work in "Kite club"']) {
      const call = setup(["Started the shed plan.", again]);
      expect(await call.say("Plan the shed")).toMatchObject({ handoff: true });
      expect(call.started).toEqual([]);
    }
  });

  it("knows the call thread by its id after it is renamed", async () => {
    const call = setup(
      ['{work in "Garden plan, spring" "soil test"} On it.'],
      [],
      [{ threadId: "garden", title: "Garden plan, spring" }],
    );
    await call.say("Add a soil test to the garden plan");
    expect(call.helper.requests()[0]).toMatchObject({ main: true, threadId: "garden" });
  });

  it("hands off an empty, unknown or cut-off reply, but not a known quiet tag", async () => {
    for (const reply of ["", "{handoff}", '{work in "Kite club"']) {
      expect(await setup([reply]).say("Plan the shed")).toMatchObject({ handoff: true });
    }
    expect(await setup(["{quiet}"]).say("And the")).toMatchObject({ handoff: false });
  });

  it("hands a refusal of local work to the call's thread instead of speaking it", async () => {
    for (const [words, refusal] of [
      [
        "I copied the packing list, can you take it from my clipboard?",
        "I can't see what you copied from this call. Paste it into the message box and send it.",
      ],
      ["Look at my screen and tell me what the warning says", "I'm not able to see your screen."],
      ["Open the recipe file on my desktop", "I don't have access to your files from here."],
      [
        "Why is that button grey?",
        "{ask} I can't see your screen from this call. Which button is it?",
      ],
    ] as const) {
      const call = setup([refusal]);
      expect(await call.say(words)).toEqual({ speech: "", hold: false, handoff: true });
      expect(call.followed).toEqual(["garden"]);
      expect(call.helper.requests()[0]).toMatchObject({ main: true, state: "working", words });
    }
    const tagged = setup(['{work new "copy clipboard list"} On it.']);
    const reply = await tagged.say("Copy the list out of my clipboard");
    await vi.runAllTicks();
    expect(reply).toEqual({ speech: "On it.", hold: false, handoff: false });
    expect(tagged.started.map((s) => s.title)).toEqual(["Copy clipboard list"]);
    const asked = setup(["{ask} I can't tell which file you mean, the recipe or the list?"]);
    expect(await asked.say("Open that file")).toMatchObject({ handoff: false });
  });

  it("gives a different job its own thread, not a busy thread this call started", async () => {
    const listed = [{ threadId: "garden", title: "Garden plan" }];
    const call = setup(
      [
        '{work new "fence plan"} On it.',
        '{work in "Fence plan" "bus times"} On it.',
        "{told R1} The fence plan is ready.",
        '{work in "Fence plan" "fence paint"} On it.',
      ],
      [],
      listed,
    );
    await call.say("Plan the new fence");
    await vi.runAllTicks();
    listed.push({ threadId: "thread-1", title: "Fence plan" });
    await call.say("When is the last bus tonight?");
    await vi.runAllTicks();
    expect(call.contexts[1]).toContain('"Fence plan": started on this call, for: fence plan');
    expect(call.started.map((s) => s.title)).toEqual(["Fence plan", "Bus times"]);
    expect(call.sent).toEqual([]);
    // Once its own job is done, more work may go back to it.
    call.helper.threadSettled("thread-1", {
      kind: "done",
      text: "Spoken: The fence plan is ready.",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    await call.say("Ask the fence thread about paint colours too");
    await vi.runAllTicks();
    expect(call.sent.map((s) => s.threadId)).toEqual(["thread-1"]);
  });

  it("sends more words to a busy thread this call started when the user names it", async () => {
    const listed = [{ threadId: "garden", title: "Garden plan" }];
    const call = setup(
      [
        '{work new "fence plan"} On it.',
        '{work in "Fence plan" "gate price"} Asked the fence plan.',
      ],
      [],
      listed,
    );
    await call.say("Plan the new fence");
    await vi.runAllTicks();
    listed.push({ threadId: "thread-1", title: "Fence plan" });
    await call.say("Tell the fence thread to also price the gate");
    await vi.runAllTicks();
    expect(call.started.map((s) => s.title)).toEqual(["Fence plan"]);
    expect(call.sent.map((s) => s.threadId)).toEqual(["thread-1"]);
  });

  it("tells a result once, in its own words, at a quiet moment", async () => {
    const call = setup([
      '{work new "tide table"} On it.',
      "{told R1} Low tide is at 6:12 tomorrow.",
      "Low tide is at 6:12 tomorrow.",
    ]);
    await call.say("Find the tide table");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-1", {
      kind: "done",
      text: "Details above.\nSpoken: Low tide is at 6:12 tomorrow.",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.said).toEqual(["Low tide is at 6:12 tomorrow."]);
    expect(call.contexts.at(-1)).toContain(
      'R1 "tide table" in "Tide table": done: "Low tide is at 6:12 tomorrow."',
    );
    expect(call.helper.requests()[0]).toMatchObject({ told: "yes", state: "done" });
    // A bare reaction whose reply only repeats it says nothing and sends nothing.
    expect(await call.say("Useful.")).toEqual({ speech: "", hold: false, handoff: false });
  });

  it("says the thread's own line when the helper changes a number", async () => {
    const call = setup(['{work new "tide table"} On it.', "{told R1} Low tide is at 7:30."]);
    await call.say("Find the tide table");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-1", { kind: "done", text: "Spoken: Low tide is at 6:12." });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.said).toEqual(["Tide table: done."]);
  });

  it("asks a thread's question, and sends the short answer only to the thread that asked", async () => {
    const call = setup([
      '{work new "fence paint"} {work new "shed roof"} On it.',
      "{ask R1} The fence paint asks: green or blue?",
      '{work same R1 "green"} {work same R2} Green it is.',
    ]);
    await call.say("Paint the fence and fix the shed roof");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-1", { kind: "done", text: "Question: Green or blue?" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.said).toEqual(["The fence paint asks: green or blue?"]);
    const reply = await call.say("Green.");
    await vi.runAllTicks();
    expect(call.sent.map((s) => s.threadId)).toEqual(["thread-1"]);
    expect(call.sent[0]?.text).toBe('Your question was: "Green or blue?" The answer: green');
    expect(reply.speech).toBe("Green it is.");
  });

  it("an answer sent to the thread that asked is never also handed to the call thread", async () => {
    const call = setup([
      '{work new "fence paint"} On it.',
      "{ask R1} The fence paint asks: green or blue?",
      '{answer R1 "green"} The user picked green.',
    ]);
    await call.say("Paint the fence");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-1", { kind: "done", text: "Question: Green or blue?" });
    await vi.advanceTimersByTimeAsync(3_000);
    const reply = await call.say("Green.");
    await vi.runAllTicks();
    expect(reply.handoff).toBe(false);
    expect(call.sent.map((x) => x.threadId)).toEqual(["thread-1"]);
  });

  it("sends a short answer to every part when the user says it is for all of them", async () => {
    const call = setup([
      '{work new "lamps"} On it.',
      '{work new "porch lamp" under R1} {work new "path lamp" under R1} Two lamp threads started.',
      "{ask R2} The porch lamp asks: warm or cool light?",
      '{work same R2 "warm"} {work same R3} Warm for both.',
    ]);
    await call.say("Sort the garden lamps");
    await call.say("One thread for the porch and one for the path");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-2", { kind: "done", text: "Question: Warm or cool light?" });
    await vi.advanceTimersByTimeAsync(3_000);
    await call.say("Warm, same for all");
    await vi.runAllTicks();
    const sentTo = call.sent.map((s) => s.threadId);
    expect(sentTo).toEqual(["thread-2", "thread-3"]);
    expect(call.sent[1]?.text).toContain("The answer is for your request too.");
  });

  it("keeps the promise of a next step: names first, then a thread for each", async () => {
    const call = setup([
      '{work new "kite shop names"} Names first, then one thread each.',
      '{told R1} {work new "Windy Days" under R1} {work new "Blue Tail" under R1} Two shops: Windy Days and Blue Tail.',
    ]);
    await call.say("Find two kite shops, then a thread for each");
    await vi.runAllTicks();
    call.helper.threadSettled("thread-1", {
      kind: "done",
      text: "Spoken: Windy Days and Blue Tail.",
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(call.contexts.at(-1)).toContain(
      'When you sent this you told the user: "Names first, then one thread each."',
    );
    expect(call.started.map((s) => s.title)).toEqual([
      "Kite shop names",
      "Windy Days",
      "Blue Tail",
    ]);
    expect(call.said).toEqual([
      "Two shops: Windy Days and Blue Tail. A thread for each has started.",
    ]);
  });

  it("asks again when the voice claims work it did not start, then says what is true", async () => {
    const call = setup(["Started the shed plan.", "Started the shed plan."]);
    const reply = await call.say("Plan the shed");
    expect(reply.speech).toBe("I have not started that yet. Say it again if you want it.");
    expect(call.started).toEqual([]);
  });

  it("holds an unfinished thought, and says nothing for a bare reaction", async () => {
    const call = setup(["{quiet}", '{work new "lamp overlap"} On it.', "Glad it helps."]);
    expect(await call.say("Obviously, if we get the other")).toEqual({
      speech: "",
      hold: false,
      handoff: false,
    });
    expect(call.started).toEqual([]);
    await call.say("of the lamps working, that would overlap a lot");
    expect(call.started).toHaveLength(1);
    expect(await call.say("Useful")).toMatchObject({ speech: "Glad it helps.", handoff: false });
    expect(call.started).toHaveLength(1);
  });

  it("shows the helper what the user did not hear of a cut-off line", async () => {
    const call = setup(
      ["Sure."],
      [{ who: "helper", text: "The fence is green. The shed is done.", atMs: 1, heardChars: 19 }],
    );
    await call.say("Wait");
    expect(call.contexts[0]).toContain(
      'The fence is green. [CUT OFF. The user did not hear the rest: "The shed is done."]',
    );
    expect(call.contexts[0]).toContain('They did NOT hear: "The shed is done."');
  });

  it("reads a thread's reply: its question, its spoken line, or its last words", () => {
    expect(readThreadReply({ kind: "done", text: "x\nQuestion: Which day?" })).toEqual({
      state: "question",
      line: "Which day?",
    });
    expect(readThreadReply({ kind: "done", text: "Plan below.\nIt rains at noon." })).toEqual({
      state: "done",
      line: "It rains at noon.",
    });
    expect(readThreadReply({ kind: "approval", text: "" }).state).toBe("question");
    expect(readThreadReply({ kind: "done", text: "" }).state).toBe("failed");
  });
});
