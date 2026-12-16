// oxlint-disable effecttsgo/node-builtin-import -- The reader is a Node script; it reads a temporary profile folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { findParts, writeReports } from "./callReportCommand";
import { createCallStore, type CallFolder } from "./callStore";
import { createCapture, type TracePoint } from "./capture";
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
      expect(report).toContain("| not recorded: system voice |");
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
