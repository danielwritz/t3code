// oxlint-disable effecttsgo/node-builtin-import -- The reader is a Node script; it reads a temporary profile folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { findParts, writeReports } from "./callReportCommand";
import { createCallStore, type CallFolder } from "./callStore";
import { createCapture, type TracePoint } from "./capture";
import { buildCallReport } from "./report";
import { createTimeline } from "./timeline";

const state = {
  sessions: { a: { joinedAt: 1, muted: false } },
  micTargetKey: "a",
  micMuted: false,
  speakerMuted: false,
  pttActive: false,
  settings: { captureMode: "hands-free" },
} as const;

const tone = (hz: number) =>
  Float32Array.from({ length: 1_600 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / 16_000));
const json = (value: unknown) => JSON.stringify(value);

function memoryFolder() {
  const files = new Map<string, Uint8Array>();
  const folder: CallFolder = {
    list: async () => Array.from(files, ([name, bytes]) => ({ name, size: bytes.length })),
    async write(name, bytes, at) {
      const old = files.get(name) ?? new Uint8Array(0);
      const next = new Uint8Array(Math.max(old.length, at + bytes.length));
      next.set(old);
      next.set(bytes, at);
      files.set(name, next);
    },
    remove: async (name) => void files.delete(name),
    free: async () => 50 * 1024 ** 3,
  };
  return { folder, files };
}

/** A made-up call on neutral topics: two hand-offs, a helper answer cut off by speech, errors. */
async function recordSyntheticCall(folder: CallFolder) {
  let clock = 0;
  const store = createCallStore(folder, () => 1_765_000_000_000);
  const done = Promise.withResolvers<void>();
  const timeline = createTimeline(
    async (line) => {
      const ok = await store.append(line);
      if (JSON.parse(line).header.complete) done.resolve();
      return ok;
    },
    () => done.reject(new Error("The recording failed")),
    () => clock,
  );
  const capture = createCapture(timeline, () => clock);
  timeline.event(0, "start", json({ build: "synthetic", store: "window" }));
  capture.add("a", 1);
  capture.update(state, true, 0);

  // Lets the timeline hand its batch to the store before the next sound arrives.
  const settle = async () => {
    await Promise.resolve();
    await store.usage();
  };
  const at = (ms: number) => {
    clock = ms;
  };
  const trace = (event: TracePoint, token?: object, text?: string) =>
    capture.trace("a", event, token, text);
  const mic = async (from: number, to: number, hz: number) => {
    const frames: Float32Array[] = [];
    for (let t = from; t < to; t += 100) {
      clock = t + 100;
      const frame = hz ? tone(hz) : new Float32Array(1_600);
      capture.mic(t / 1000, t, frame, null);
      frames.push(frame);
      await settle();
    }
    return frames;
  };
  const play = async (from: number, to: number, hz: number) => {
    for (let t = from; t < to; t += 100) {
      clock = t + 100;
      capture.output({
        threadKey: "a",
        joinedAt: 1,
        local: true,
        atMs: t,
        kind: "pcm",
        sampleRate: 16000,
        pcm: tone(hz),
      });
      await settle();
    }
  };
  const turn = async (from: number, voicedMs: number, hz: number, words: string, barge = false) => {
    const opening = await mic(from, from + 100, hz);
    trace("speech", undefined, barge ? "barge-in" : undefined);
    const observe = capture.transcript("a", opening);
    observe?.("partial", words.split(" ").slice(0, 2).join(" "));
    await mic(from + 100, from + voicedMs, hz);
    await mic(from + voicedMs, from + voicedMs + 1_500, 0);
    observe?.("final", words);
    const utterance = { durationMs: voicedMs + 250, quietMs: 1_500 };
    trace("speech-end", utterance, json(utterance));
    return utterance;
  };
  const rules = "Reply format: [handoff] for work, [status] for progress, [hold], [silent].";

  // Turn 1: handed to the thread, which works, speaks and finishes.
  await mic(100, 1_000, 0);
  const garden = await turn(1_000, 2_000, 220, "plant the tulips by the garden wall");
  at(4_520);
  trace("queued", garden);
  trace("dispatch", garden);
  at(4_540);
  trace("helper-rules", undefined, json({ session: "session-1", rules }));
  trace(
    "helper-input",
    undefined,
    json({
      session: "session-1",
      utterance: "plant the tulips by the garden wall",
      context: "Call state: no jobs yet.",
    }),
  );
  at(5_400);
  trace(
    "helper-reply",
    undefined,
    json({
      action: "handoff",
      hold: false,
      speech: "",
      warm: true,
      model: "helper-model-a",
      modelMs: 780,
      roundTripMs: 860,
    }),
  );
  at(5_420);
  trace(
    "handoff",
    undefined,
    json({
      threadId: "thread-garden",
      route: "local-stt",
      request: "plant the tulips by the garden wall",
      history: null,
      content: "plant the tulips by the garden wall\n\nKeep the spoken reply brief.",
    }),
  );
  at(5_600);
  trace("sent", garden);
  at(6_000);
  trace("slow-start");
  at(7_400);
  trace("slow-tool", undefined, "file_change running");
  at(8_200);
  trace("slow-tool", undefined, "file_change completed");
  at(8_900);
  trace("slow-words", undefined, "The tulip plan now lists the garden wall.");
  const gardenLine = {};
  at(8_950);
  const gardenText = json({ speaker: "thread", kind: "reply", text: "The tulip plan is ready." });
  capture.voice("a", "queued", gardenLine, "thread", gardenText);
  at(9_300);
  trace("synthesis", gardenLine);
  at(9_500);
  capture.voice("a", "play", gardenLine, "thread");
  await play(9_520, 11_000, 330);
  at(11_020);
  capture.output({
    threadKey: "a",
    joinedAt: 1,
    local: true,
    atMs: 11_020,
    kind: "end",
    interrupted: false,
  });
  capture.voice("a", "done", gardenLine, "thread");
  at(11_500);
  trace("slow-finish");

  // Turn 2: the helper answers itself; turn 3 starts over its line and cuts it off.
  await mic(11_500, 12_000, 0);
  const lamps = await turn(12_000, 1_400, 260, "which lamps are on in the library");
  at(15_020);
  trace("queued", lamps);
  trace("dispatch", lamps);
  at(15_040);
  trace(
    "helper-input",
    undefined,
    json({
      session: "session-1",
      utterance: "which lamps are on in the library",
      context: "Call state: one job, finished.",
    }),
  );
  at(15_700);
  trace(
    "helper-reply",
    undefined,
    json({
      action: "none",
      hold: false,
      speech: "The reading lamps are on in the library.",
      warm: true,
      model: "helper-model-a",
      modelMs: 560,
      roundTripMs: 660,
    }),
  );
  const lampLine = {};
  at(15_710);
  const lampText = json({ speaker: "helper", kind: "reply", text: "The reading lamps are on." });
  capture.voice("a", "queued", lampLine, "helper", lampText);
  trace("rt-first-phrase");
  at(15_720);
  trace("sent", lamps);
  at(15_900);
  capture.voice("a", "play", lampLine, "helper");
  await play(15_920, 16_800, 300);

  const opening = await mic(16_800, 16_900, 240);
  trace("speech", undefined, "barge-in");
  at(16_950);
  capture.output({
    threadKey: "a",
    joinedAt: 1,
    local: true,
    atMs: 16_950,
    kind: "end",
    interrupted: true,
  });
  capture.voice("a", "stopped", lampLine, "helper");
  const observe = capture.transcript("a", opening);
  await mic(16_900, 18_500, 240);
  await mic(18_500, 20_000, 0);
  observe?.("final", "add rain gear to the weather list");
  const weather = { durationMs: 1_850, quietMs: 1_500 };
  trace("speech-end", weather, json(weather));

  // Turn 3: the second hand-off, with the call's history; the thread then fails.
  at(20_020);
  trace("queued", weather);
  trace("dispatch", weather);
  at(20_040);
  trace(
    "helper-input",
    undefined,
    json({
      session: "session-1",
      utterance: "add rain gear to the weather list",
      context: "Call state: one job, finished. The helper's last line was cut off.",
    }),
  );
  at(21_800);
  trace(
    "helper-reply",
    undefined,
    json({
      action: "handoff",
      hold: false,
      speech: "",
      warm: true,
      model: "helper-model-a",
      modelMs: 1_600,
      roundTripMs: 1_760,
    }),
  );
  const history =
    "Earlier on this call:\nuser: which lamps are on in the library\nhelper (cut off): The reading lamps";
  at(21_820);
  trace(
    "handoff",
    undefined,
    json({
      threadId: "thread-garden",
      route: "local-stt",
      request: "add rain gear to the weather list",
      history,
      content: `add rain gear to the weather list\n\n${history}\n\nKeep the spoken reply brief.`,
    }),
  );
  at(22_000);
  trace("sent", weather);
  at(22_400);
  trace("slow-start");
  at(23_900);
  trace("slow-error", undefined, "provider: The model service did not answer in time.");
  // The thread's error line is read by the system voice, whose sound cannot be recorded.
  const errorLine = {};
  at(23_950);
  const errorText = json({ speaker: "thread", kind: "reply", text: "The weather list failed." });
  capture.voice("a", "queued", errorLine, "thread", errorText);
  capture.voice("a", "play", errorLine, "thread");
  capture.output({
    threadKey: "a",
    joinedAt: 1,
    local: false,
    atMs: 23_950,
    kind: "gap",
    reason: "system",
  });
  capture.voice("a", "done", errorLine, "thread");
  at(24_000);
  trace("slow-finish");

  // Turn 4: the helper times out and the send fails.
  await mic(24_000, 25_000, 0);
  const hours = await turn(25_000, 1_500, 200, "read me the library hours");
  at(28_020);
  trace("queued", hours);
  trace("dispatch", hours);
  at(28_040);
  trace(
    "helper-input",
    undefined,
    json({
      session: "session-1",
      utterance: "read me the library hours",
      context: "Call state: one job, failed.",
    }),
  );
  at(36_040);
  trace("helper-error", undefined, "The helper did not answer within 8 seconds.");
  at(36_060);
  trace("failed", hours);

  // Turn 5: the window opens a thread itself and says so; no one else gets the words.
  const open = await turn(36_200, 1_000, 230, "open the garden plan");
  at(38_720);
  trace("queued", open);
  trace("dispatch", open);
  at(38_760);
  trace("window-action", undefined, "opened a thread");
  const windowLine = {};
  const windowText = json({ speaker: "window", kind: "reply", text: "Opening Garden plan." });
  capture.voice("a", "queued", windowLine, "window", windowText);
  at(38_780);
  trace("cancel", open);
  at(38_900);
  capture.voice("a", "play", windowLine, "window");
  await play(38_920, 39_400, 280);
  at(39_420);
  capture.output({
    threadKey: "a",
    joinedAt: 1,
    local: true,
    atMs: 39_420,
    kind: "end",
    interrupted: false,
  });
  capture.voice("a", "done", windowLine, "window");

  // Muted: this sound is never kept. Then turn 6 starts and the call ends mid-sentence.
  at(39_500);
  capture.update({ ...state, micMuted: true }, true, 39.5);
  await mic(39_500, 40_500, 500);
  capture.update(state, true, 40.5);
  await mic(40_600, 40_700, 0);
  await mic(40_700, 40_800, 210);
  trace("speech");
  at(41_000);
  timeline.close("stop");
  await done.promise;
}

function snapshot(root: string) {
  const hash = NodeCrypto.createHash("sha256");
  const walk = (dir: string) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = NodePath.join(dir, entry.name);
      hash.update(path);
      if (entry.isDirectory()) walk(path);
      else hash.update(NodeFS.readFileSync(path));
    }
  };
  walk(root);
  return hash.digest("hex");
}

describe("call report", () => {
  it("reports a whole synthetic call that a local reader finds by its marker alone", async () => {
    const { folder, files } = memoryFolder();
    await recordSyntheticCall(folder);
    expect(files.size).toBe(1);

    const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-voice-report-"));
    try {
      const profile = NodePath.join(work, "profile");
      const stored = NodePath.join(profile, "File System", "000", "t", "00");
      NodeFS.mkdirSync(stored, { recursive: true });
      const part = [...files.values()][0]!;
      NodeFS.writeFileSync(NodePath.join(stored, "00000001"), part);
      NodeFS.writeFileSync(NodePath.join(stored, "00000002"), "other site data");
      // A copy outside a File System folder (a cache) is never read.
      NodeFS.mkdirSync(NodePath.join(profile, "Cache"));
      NodeFS.writeFileSync(NodePath.join(profile, "Cache", "data_1"), part);
      const before = snapshot(profile);

      const out = process.env.T3_VOICE_REPORT_PROOF_DIR ?? NodePath.join(work, "out");
      const found = findParts(profile);
      expect(found.parts).toHaveLength(1);
      expect(found.unreadable).toEqual([]);
      const written = writeReports(found, out);
      expect(snapshot(profile)).toBe(before);
      expect(written).toHaveLength(1);
      expect(JSON.stringify(written)).not.toMatch(/tulips|lamps|rain gear|library hours/);
      expect(written[0]).toMatchObject({ turns: 6, gaps: 1 });

      const report = NodeFS.readFileSync(written[0]!.file, "utf8");
      const problems = report.slice(report.indexOf("## Problems"), report.indexOf("## Turns"));
      // Lost words are the worst fault, so they come first.
      expect(problems.split("\n").find((line) => line.startsWith("- "))).toBe(
        "- The user's words never reached anyone in turn 4: the helper failed and the send failed, and no later send of them was recorded.",
      );
      expect(report).toContain("model helper-model-a");
      expect(problems).toContain("in turn 4: helper failed");
      expect(problems).toContain("in turn 4: send failed");
      expect(problems).toContain("in turn 3: thread error");
      expect(problems).not.toContain("no normal end");
      expect(problems).toContain(
        "1 spoken line(s) have no recorded sound: spoken by the system voice, which cannot be recorded.",
      );
      // The system voice records no sound, so turn 3's first sound is its line's play start.
      expect(report).toContain("| 5450 ms (play start) |");
      expect(report).toContain(
        "| 1 | 1 | plant the tulips by the garden wall | handed to thread, helper: handoff | 1500 ms | 6620 ms |",
      );
      expect(report).toContain(
        "| 2 | 1 | which lamps are on in the library | helper: none, cut off by turn 3 |",
      );
      expect(report).toContain(
        "| 4 | 1 | read me the library hours | helper failed, send failed | 1500 ms | - | helper failed (8000 ms) | - |",
      );
      // The window acted itself: its action and its own line are on the turn, as the window's.
      expect(report).toContain(
        "| 5 | 1 | open the garden plan | window opened a thread | 1500 ms | 1820 ms |",
      );
      expect(report).toContain("(window, reply): Opening Garden plan.");
      // Only what the window itself did counts as the app acting.
      expect(report).toContain("0:38.8 · **app acted:** opened a thread");
      expect(report).toContain("0:05.4 · **app acted:** sent the words to a thread");
      expect(report).toContain("| 6 | 1 | (no words) | - | - | - | - | no end of speech |");
      expect(report.match(/Exact message:/g)).toHaveLength(2);
      const lampTurn = report.slice(report.indexOf("### Turn 2"), report.indexOf("### Turn 3"));
      expect(lampTurn).toContain("sound cut off");
      expect(lampTurn).toContain("line stopped (interrupted)");
      expect(report).toContain("← slowest step");
      expect(report).toContain("Mic withheld 1 time(s)");
    } finally {
      NodeFS.rmSync(work, { recursive: true, force: true });
    }
  });
});

type Ids = { readonly turn?: number; readonly work?: number; readonly text?: string };

/** A report from bare marks, in time order: [ms, event, ids and text]. */
function reportOf(marks: ReadonlyArray<readonly [number, string, Ids?]>) {
  const rows = marks.map(([atMs, event, ids], seq) => ({
    kind: "event" as const,
    call: 1,
    seq,
    atMs,
    event,
    ...ids,
  }));
  const header = {
    id: "r1",
    startedAt: 1_765_000_000_000,
    durationMs: 0,
    bytes: 0,
    complete: true,
  };
  return buildCallReport([{ header, rows }]).markdown;
}

/** One spoken turn: voiced to `at + 1000`, closed after a 1.5 s quiet gap. */
const spoke = (turn: number, at: number, words: string, barge = false) =>
  [
    [at, "speech", { turn, ...(barge ? { text: "barge-in" } : {}) }],
    [at + 1_000, "final", { turn, text: words }],
    [at + 2_500, "speech-end", { turn, text: json({ quietMs: 1_500 }) }],
  ] as const;
const line = (at: number, work: number, speaker: string, text: string, turn?: number) =>
  [at, "voice-queued", { work, ...(turn ? { turn } : {}), text: json({ speaker, text }) }] as const;
const helperReply = (at: number, turn: number, extra: object) =>
  [at, "helper-reply", { turn, text: json({ action: "none", speech: "", ...extra }) }] as const;
const experienced = (report: string) =>
  report.slice(report.indexOf("## What the user experienced"), report.indexOf("## Problems"));

describe("call report, as the user lived it", () => {
  it("keeps millisecond stages outside a turn and labels stream progress as estimated", () => {
    const stage = {
      lineId: "vn-1",
      stage: "player_started",
      atMs: 3201,
      priorityLane: "worker_summary",
      queueDepth: 2,
      backend: "elevenlabs",
      fallbackReason: "kokoro_timeout",
    };
    const report = reportOf([
      line(100, 1, "thread", "Garden Fence"),
      [200, "voice-play", { work: 1 }],
      [201, "rt-narration", { work: 1, text: json(stage) }],
      [202, "rt-narration", { work: 1, text: json({ ...stage, queueDepth: -1 }) }],
      [203, "rt-narration", { work: 1, text: "{" }],
      [600, "voice-stopped", { work: 1, text: json({ playedChars: 6 }) }],
      line(610, 2, "helper", "Porch Lamp"),
      [3110, "voice-failed", { work: 2 }],
    ]);
    expect(report).toContain(
      "201 ms · call 1 · line 1 (vn-1) · player_started · elevenlabs · worker_summary · queue 2 · kokoro_timeout",
    );
    expect(report.match(/player_started/g)).toHaveLength(1);
    expect(experienced(report)).toContain("heard about");
    expect(experienced(report)).toContain("failed before it played");
  });

  it("times a system-voice turn from its play start and keeps the other first-sound cases", () => {
    const report = reportOf([
      // Turn 1: system voice, no sound mark; the line starts playing 6.2 s after the last word.
      ...spoke(1, 1_000, "water the fern"),
      line(3_600, 1, "helper", "The fern is watered.", 1),
      [8_200, "voice-play", { turn: 1, work: 1 }],
      [8_200, "gap-system", { turn: 1, work: 1 }],
      [9_000, "voice-done", { turn: 1, work: 1 }],
      // Turn 2: a digital voice: its sound mark wins over the play start.
      ...spoke(2, 10_000, "dim the porch lamps"),
      line(11_600, 2, "helper", "The porch lamps are dim.", 2),
      [12_000, "voice-play", { turn: 2, work: 2 }],
      [12_300, "digital-output", { turn: 2, work: 2 }],
      [13_000, "voice-done", { turn: 2, work: 2 }],
      // Turn 3: no play and no sound: only the gap says why.
      ...spoke(3, 20_000, "close the shed"),
      [23_000, "gap-system", { turn: 3 }],
      // Turn 4: nothing at all.
      ...spoke(4, 30_000, "what is the weather"),
      [33_000, "stop"],
    ]);
    expect(report).toContain("| 1 | 1 | water the fern | - | 1500 ms | 6200 ms (play start) |");
    expect(report).toContain("| 2 | 1 | dim the porch lamps | - | 1500 ms | 1300 ms |");
    expect(report).toContain(
      "| 3 | 1 | close the shed | - | 1500 ms | not recorded: system voice |",
    );
    expect(report).toContain("| 4 | 1 | what is the weather | - | 1500 ms | - |");
    expect(experienced(report)).toContain(
      "0:02.0 · **silence 6.2 s** before the first line played",
    );
    // A 1.3 s wait is not dead air.
    expect(experienced(report)).not.toContain("silence 1.3 s");
  });

  it("shows the Call Helper's tags as what it asked for, and none for small talk", () => {
    const report = reportOf([
      ...spoke(1, 1_000, "start a plan for the garden fence"),
      helperReply(3_600, 1, { tags: [{ kind: "work-new", ref: "garden fence" }] }),
      ...spoke(2, 10_000, "nice weather today"),
      helperReply(12_600, 2, { speech: "It is sunny.", tags: [] }),
      ...spoke(3, 20_000, "wait a moment"),
      helperReply(22_600, 3, { tags: [{ kind: "hold" }] }),
      // Recorded before tags were kept: the server's action, as before.
      ...spoke(4, 30_000, "how is the paint shop"),
      helperReply(32_600, 4, {}),
      [40_000, "stop"],
    ]);
    expect(report).toContain(
      '| 1 | 1 | start a plan for the garden fence | helper asked: started work "garden fence" |',
    );
    expect(report).toContain("| 2 | 1 | nice weather today | - |");
    expect(report).toContain("| 3 | 1 | wait a moment | helper asked: held the reply |");
    expect(report).toContain("| 4 | 1 | how is the paint shop | helper: none |");
    expect(report).toContain("The window read the tags from the model's text: none;");
    const lived = experienced(report);
    // A tag is what the helper asked for; the app may still refuse it.
    expect(lived).toContain('0:03.6 · **helper asked:** started work "garden fence"');
    expect(lived).not.toContain("app acted");
    // Small talk and a hold are not asks for work.
    expect(lived.match(/helper asked/g)).toHaveLength(1);
  });

  it("replays lines outside a turn in time order, with a cut-off line's unheard part", () => {
    const report = reportOf([
      // Unprompted news, played in full: 30 characters in 1.2 s sets the call's pace.
      line(500, 1, "thread", "The bakery opens at nine today"),
      [600, "voice-play", { work: 1 }],
      [1_800, "voice-done", { work: 1 }],
      ...spoke(1, 1_000, "water the fern please"),
      helperReply(3_600, 1, { tags: [{ kind: "work-new", ref: "fern care" }] }),
      line(3_700, 2, "helper", "Fern care is started and running", 1),
      [9_000, "voice-play", { turn: 1, work: 2 }],
      ...spoke(2, 9_300, "stop that", true),
      [9_400, "voice-stopped", { turn: 1, work: 2 }],
      line(12_000, 3, "thread", "Rain is due at noon"),
      [13_000, "stop"],
    ]);
    expect(
      experienced(report)
        .split("\n")
        .filter((row) => row.startsWith("- ")),
    ).toEqual([
      '- 0:00.6 · **heard** (thread, unprompted): "The bakery opens at nine today"',
      '- 0:01.0 · **spoke** (turn 1): "water the fern please"',
      "- 0:02.0 · **silence 7.0 s** before the first line played",
      '- 0:03.6 · **helper asked:** started work "fern care"',
      '- 0:09.0 · **cut off** (helper) after 0.4 s: heard about "Fern care" · **unheard (estimate):** "is started and running"',
      '- 0:09.3 · **spoke** over the assistant (turn 2): "stop that"',
      "- 0:10.3 · **no sound came back** for these words",
      '- 0:12.0 · **not heard** (thread, unprompted, never played): "Rain is due at noon"',
    ]);
  });

  it("prints a stop mark before the play mark as stopped before it played, never negative", () => {
    const report = reportOf([
      ...spoke(1, 1_000, "check the porch lamps"),
      line(3_600, 1, "helper", "The porch lamps are ready.", 1),
      [4_000, "voice-stopped", { turn: 1, work: 1 }],
      [4_200, "voice-play", { turn: 1, work: 1 }],
      [5_000, "stop"],
    ]);
    const lived = experienced(report);
    expect(lived).toContain(
      '- 0:03.6 · **not heard** (helper, stopped before it played): "The porch lamps are ready."',
    );
    expect(lived).not.toContain("after -");
    expect(lived).not.toContain("cut off");
  });

  it("uses confirmed helper actions for app acted and drops discarded first-reply tags", () => {
    const report = reportOf([
      // Turn 1: first reply asked to open Paint shop, re-ask ran porch lamps instead.
      ...spoke(1, 1_000, "plan the porch lamps"),
      helperReply(3_600, 1, { tags: [{ kind: "open", ref: "Paint shop" }] }),
      helperReply(4_200, 1, { tags: [{ kind: "work-new", ref: "porch lamps" }] }),
      [
        4_250,
        "helper-action",
        { turn: 1, text: json({ tags: [{ kind: "work-new", ref: "porch lamps" }] }) },
      ],
      // Turn 2: helper asked for an unasked open, app refused it and ran nothing.
      ...spoke(2, 10_000, "how is the shed"),
      helperReply(12_600, 2, { tags: [{ kind: "open", ref: "Shed" }] }),
      [12_650, "helper-action", { turn: 2, text: json({ tags: [] }) }],
      // Unprompted news turn started work outside any user turn.
      [
        15_000,
        "helper-action",
        { text: json({ tags: [{ kind: "work-new", ref: "rain gauge" }] }) },
      ],
      [16_000, "stop"],
    ]);
    const lived = experienced(report);
    expect(lived).toContain('0:04.3 · **app acted:** started work "porch lamps"');
    expect(lived).toContain('0:15.0 · **app acted:** started work "rain gauge"');
    expect(lived).not.toContain("Paint shop");
    expect(lived).not.toContain("opened Shed");
    expect(lived).not.toContain("helper asked");
    expect(report).toContain(
      '| 1 | 1 | plan the porch lamps | app acted: started work "porch lamps" |',
    );
    expect(report).toContain("| 2 | 1 | how is the shed | - |");
  });

  it("replays typed marks in time order with length only", () => {
    const report = reportOf([
      ...spoke(1, 1_000, "water the fern"),
      [4_500, "typed", { text: json({ at: 1_765_000_004_500, length: 24 }) }],
      [6_000, "stop"],
    ]);
    const lived = experienced(report);
    expect(lived).toContain("- 0:04.5 · **typed** (24 chars, text in thread)");
    expect(report).not.toContain("Typed messages are not recorded.");
  });

  it("splits a cut-off line exactly when playedChars is real, falls back to estimate or not known", () => {
    const report = reportOf([
      // Played in full: 30 chars in 1.2 s sets pace for the fallback case.
      line(500, 1, "thread", "The bakery opens at nine today"),
      [600, "voice-play", { work: 1 }],
      [1_800, "voice-done", { work: 1 }],
      // Cut off with a real count (even when cutoff mark precedes voice-stopped).
      ...spoke(1, 2_000, "check the porch lamps"),
      line(4_600, 2, "helper", "The porch lamps are ready to paint.", 1),
      [5_000, "voice-play", { turn: 1, work: 2 }],
      [5_400, "cutoff", { turn: 1, work: 2 }],
      [5_410, "voice-stopped", { turn: 1, work: 2, text: json({ playedChars: 15 }) }],
      // Cut off with 0 (never treated as nothing heard): falls back to time estimate.
      ...spoke(2, 10_000, "check the fern"),
      line(12_600, 3, "helper", "Fern care is started and running", 2),
      [13_000, "voice-play", { turn: 2, work: 3 }],
      [13_400, "voice-stopped", { turn: 2, work: 3, text: json({ playedChars: 0 }) }],
      [14_000, "stop"],
    ]);
    const lived = experienced(report);
    expect(lived).toContain(
      '- 0:05.0 · **cut off** (helper) after 0.4 s: heard "The porch lamps" · **unheard:** "are ready to paint."',
    );
    expect(lived).toContain(
      '- 0:13.0 · **cut off** (helper) after 0.4 s: heard about "Fern care" · **unheard (estimate):** "is started and running"',
    );

    // No real count and no full line to set pace: says how much heard is not known.
    const noPace = reportOf([
      ...spoke(1, 1_000, "check the shed"),
      line(3_600, 1, "helper", "The shed roof is dry.", 1),
      [4_000, "voice-play", { turn: 1, work: 1 }],
      [4_300, "voice-stopped", { turn: 1, work: 1 }],
      [5_000, "stop"],
    ]);
    expect(experienced(noPace)).toContain(
      '- 0:04.0 · **cut off** (helper) after 0.3 s; how much heard is not known: "The shed roof is dry."',
    );
  });

  it("labels confirmed {later R#} actions in the report", () => {
    const report = reportOf([
      ...spoke(1, 1_000, "skip the porch lamp for now"),
      [3_500, "helper-action", { turn: 1, text: json({ tags: [{ kind: "later", ref: "R1" }] }) }],
      [4_000, "stop"],
    ]);
    expect(experienced(report)).toContain("- 0:03.5 · **app acted:** put R1 aside");
    expect(report).toContain("| 1 | 1 | skip the porch lamp for now | app acted: put R1 aside |");
  });
});
