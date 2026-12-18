import { describe, expect, it } from "vite-plus/test";

import { type JobWords, workClaims } from "./callHelperWords";

const job = (state: string, startedAtMs = 1_000): JobWords => ({
  id: "R1",
  short: "Paint shop",
  topic: "paint shop note",
  thread: "Paint shop",
  main: false,
  state,
  startedAtMs,
});
const claims = (speech: string, jobs: JobWords[], words?: string) =>
  workClaims(speech, { jobs, atMs: 60_000, ...(words === undefined ? {} : { words }) });
/** A done job whose topic holds everyday words ("send", "note", "thread"). */
const wordy = { ...job("done"), topic: "send the note to the paint shop thread" };

describe("workClaims", () => {
  it("takes a past-tense line about a done job as true", () => {
    expect(
      claims("Yes, I sent it straight to the Paint shop thread. Both parts went through.", [
        job("done"),
      ]),
    ).toEqual([]);
  });

  it("still takes a past-tense line about a running job as true", () => {
    expect(claims("Sent it to the Paint shop.", [job("working")])).toEqual([]);
  });

  it("takes a failed or cancelled job as true only when the line says so", () => {
    expect(claims("Sent it to Paint shop, but it failed.", [job("failed")])).toEqual([]);
    expect(claims("Sent it to Paint shop, then it was cancelled.", [job("cancelled")])).toEqual([]);
    expect(claims("Sent it to Paint shop.", [job("failed")])).toEqual(["Sent it to Paint shop."]);
    expect(claims("Sent it to Paint shop.", [job("cancelled")])).toEqual([
      "Sent it to Paint shop.",
    ]);
  });

  it("still catches a promise about a done job", () => {
    expect(claims("I'll send it to Paint shop.", [job("done")])).toEqual([
      "I'll send it to Paint shop.",
    ]);
  });

  it("still catches a new action said in the past tense about a done job", () => {
    expect(claims("Sent the Paint shop note again.", [job("done")])).toEqual([
      "Sent the Paint shop note again.",
    ]);
    expect(claims("I just sent it to Paint shop.", [job("done")])).toEqual([
      "I just sent it to Paint shop.",
    ]);
  });

  it("still catches a past-tense line about a job nobody started", () => {
    expect(claims("Sent it to Garden lamps.", [job("done")])).toEqual(["Sent it to Garden lamps."]);
    expect(claims("Sent it to Paint shop.", [job("done", 90_000)])).toEqual([
      "Sent it to Paint shop.",
    ]);
  });

  it("never lets a done job excuse a line about other work", () => {
    for (const line of [
      "Sent it to the Design thread.",
      "Sent the second part to Paint shop.",
      "I started that in the Garden lamps thread.",
      "Passed your note to Design.",
    ])
      expect(claims(line, [wordy])).toEqual([line]);
  });

  it("lets a done job excuse a line only when the user asks about work, not for new work", () => {
    expect(claims("Sent it to Paint shop.", [wordy], "Did it go to the paint shop?")).toEqual([]);
    expect(claims("Sent it to Paint shop.", [wordy], "What's done so far")).toEqual([]);
    expect(claims("Sent it to Paint shop.", [wordy], "Send the paint shop a new note")).toEqual([
      "Sent it to Paint shop.",
    ]);
    expect(claims("Sent it to Paint shop.", [wordy], "Tell paint shop the colour")).toEqual([
      "Sent it to Paint shop.",
    ]);
  });
});
