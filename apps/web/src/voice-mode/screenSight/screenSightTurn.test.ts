import {
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ThreadId,
  UploadChatImageAttachment,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  SCREEN_SIGHT_MAX_IMAGE_BYTES,
  SCREEN_SIGHT_STATUS_TIMEOUT_MS,
  type ScreenSightBridge,
  type ScreenSightDestination,
  type ScreenSightPicture,
  type ScreenSightSnapshot,
  type ScreenSightStatus,
} from "./screenSightBridge";
import {
  SCREEN_SIGHT_NOT_CLAUDE_LINE,
  asksToSeeScreen,
  createScreenSightTurns,
  screenSightDestination,
  screenSightHelperLine,
  snapshotAttachment,
  type ScreenSightCaptureEvent,
  type ScreenSightTurn,
} from "./screenSightTurn";

// Made-up windows only (garden, lamps, weather, library). No real screen, title or token.
const ENV = EnvironmentId.make("env-garden");
const CLAUDE_THREAD = "thread-lamps";
const CODEX_THREAD = "thread-weather";

const snapshot = (overrides: Partial<ScreenSightSnapshot> = {}): ScreenSightSnapshot => ({
  snapshotId: "snap-1",
  trigger: "mark",
  tsMs: 1_000,
  windowTitle: "Garden Lamps — Porch Timer",
  monitorLabel: "left screen",
  width: 1280,
  height: 720,
  mediaType: "image/jpeg",
  marks: [{ kind: "circle", x: 170, y: 350, bbox: [56, 320, 286, 386], text: "" }],
  imageBase64: "AAAA",
  ...overrides,
});

const turn = (threadId: string, text: string): ScreenSightTurn => ({
  environmentId: ENV,
  input: {
    threadId: ThreadId.make(threadId),
    message: { messageId: MessageId.make(`m-${threadId}`), role: "user", text, attachments: [] },
    runtimeMode: "full-access",
    interactionMode: "default",
  },
});

const claudeTarget = {
  driverKind: "claudeAgent",
  providerInstanceId: "claudeAgent",
  modelId: "claude-opus-5-5",
};
const codexTarget = { driverKind: "codex", providerInstanceId: "codex", modelId: "gpt-5" };

/** A fake overlay: `pending` pictures go out once each, as the real one marks them used. */
function fakeBridge(options: {
  pending?: ScreenSightSnapshot[];
  snap?: ScreenSightSnapshot | null;
  status?: ScreenSightStatus | null;
  reachable?: boolean | null;
  /** Holds each pull until the test lets it go. */
  pullGate?: Promise<void>;
}) {
  const calls: string[] = [];
  const pending = [...(options.pending ?? [])];
  const picture = (s: ScreenSightSnapshot | null | undefined): ScreenSightPicture => ({
    helperLine: null,
    snapshot: s ?? null,
  });
  const bridge: ScreenSightBridge = {
    status: async () => {
      calls.push("status");
      return options.status === undefined
        ? { screenSightOn: true, pendingCount: pending.length, helperLine: null }
        : options.status;
    },
    pull: async (destination: ScreenSightDestination) => {
      calls.push(`pull:${destination.driverKind}`);
      if (options.pullGate) await options.pullGate;
      return picture(pending.shift());
    },
    voiceSnap: async (destination: ScreenSightDestination) => {
      calls.push(`snap:${destination.driverKind}`);
      return picture(options.snap);
    },
    reachable: () => (options.reachable === undefined ? true : options.reachable),
  };
  return { bridge, calls };
}

function setup(bridge: ScreenSightBridge, enabled = true) {
  let nowMs = 2_000;
  const turns = createScreenSightTurns({
    enabled: () => enabled,
    bridge,
    target: (t) => ({
      destination: t.input.threadId === CODEX_THREAD ? codexTarget : claudeTarget,
      claude: t.input.threadId !== CODEX_THREAD,
    }),
    now: () => nowMs,
  });
  return { turns, advance: (ms: number) => (nowMs += ms) };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("Screen sight turns", () => {
  it("attaches a marked picture and a mark note to a Claude turn", async () => {
    const { bridge } = fakeBridge({ pending: [snapshot()] });
    const out = await setup(bridge).turns.withPicture(turn(CLAUDE_THREAD, "Fix the porch timer"));
    expect(out.input.message.attachments).toHaveLength(1);
    expect(out.input.message.attachments[0]).toMatchObject({
      type: "image",
      mimeType: "image/jpeg",
      name: "screen-sight-snap-1.jpg",
      dataUrl: "data:image/jpeg;base64,AAAA",
    });
    expect(out.input.message.text).toContain("Fix the porch timer");
    expect(out.input.message.text).toContain('window "Garden Lamps — Porch Timer"');
    expect(out.input.message.text).toContain("red circle at (170, 350)");
  });

  it("gives a non-Claude turn no picture and tells the user to use a Claude thread", async () => {
    const { bridge, calls } = fakeBridge({ pending: [snapshot()] });
    const notices: string[] = [];
    const original = turn(CODEX_THREAD, "Check the weather page");
    const out = await setup(bridge).turns.withPicture(original, (line) => notices.push(line));
    await flush();
    expect(out).toBe(original);
    expect(calls).toEqual(["status"]);
    expect(notices).toEqual([SCREEN_SIGHT_NOT_CLAUDE_LINE]);
  });

  it("stays quiet on a non-Claude turn when nothing is waiting and nobody asked", async () => {
    const { bridge } = fakeBridge({});
    const notices: string[] = [];
    await setup(bridge).turns.withPicture(turn(CODEX_THREAD, "Read the library list"), (l) =>
      notices.push(l),
    );
    await flush();
    expect(notices).toEqual([]);
  });

  it("makes no bridge call at all when the setting is off", async () => {
    const { bridge, calls } = fakeBridge({ pending: [snapshot()] });
    const { turns } = setup(bridge, false);
    const original = turn(CLAUDE_THREAD, "look at this");
    await expect(turns.withPicture(original)).resolves.toBe(original);
    await expect(turns.helperLine("look at this")).resolves.toBeNull();
    await flush();
    expect(calls).toEqual([]);
  });

  it("sends the turn unchanged when the overlay has nothing or fails", async () => {
    const empty = fakeBridge({});
    const original = turn(CLAUDE_THREAD, "Water the garden");
    await expect(setup(empty.bridge).turns.withPicture(original)).resolves.toBe(original);

    const broken: ScreenSightBridge = {
      ...empty.bridge,
      pull: () => Promise.reject(new Error("overlay gone")),
    };
    await expect(setup(broken).turns.withPicture(original)).resolves.toBe(original);
  });

  it("one picture, one turn: two Claude jobs at once, only the first gets it", async () => {
    let release: () => void = () => {};
    const pullGate = new Promise<void>((r) => (release = r));
    const { bridge, calls } = fakeBridge({ pending: [snapshot()], pullGate });
    const { turns } = setup(bridge);
    const both = Promise.all([
      turns.withPicture(turn("thread-lamps", "Fix the porch timer")),
      turns.withPicture(turn("thread-library", "Sort the shelf list")),
    ]);
    await flush();
    // The second job waits for the first job's pull to finish.
    expect(calls).toEqual(["pull:claudeAgent"]);
    release();
    const [first, second] = await both;
    expect(first.input.message.attachments).toHaveLength(1);
    expect(second.input.message.attachments).toHaveLength(0);
  });

  it("a spoken ask snaps once; a second job in the same breath gets no second snap", async () => {
    const { bridge, calls } = fakeBridge({ snap: snapshot({ trigger: "voice" }) });
    const { turns, advance } = setup(bridge);
    await turns.helperLine("can you look at this for me");
    advance(3_000);
    const [first, second] = await Promise.all([
      turns.withPicture(turn("thread-lamps", "The user says: look at this")),
      turns.withPicture(turn("thread-library", "The user says: look at this")),
    ]);
    expect(first.input.message.attachments).toHaveLength(1);
    expect(second.input.message.attachments).toHaveLength(0);
    expect(calls.filter((c) => c.startsWith("snap"))).toEqual(["snap:claudeAgent"]);
  });

  it("a non-Claude job first leaves the picture for the next Claude job", async () => {
    const { bridge } = fakeBridge({ pending: [snapshot()] });
    const { turns } = setup(bridge);
    const weather = await turns.withPicture(turn(CODEX_THREAD, "Check the weather page"));
    const lamps = await turns.withPicture(turn(CLAUDE_THREAD, "Fix the porch timer"));
    expect(weather.input.message.attachments).toHaveLength(0);
    expect(lamps.input.message.attachments).toHaveLength(1);
  });

  it("never delays speech: the helper line does not take a picture", async () => {
    const { bridge, calls } = fakeBridge({ snap: snapshot() });
    const line = await setup(bridge).turns.helperLine("look at this");
    expect(calls).toEqual(["status"]);
    expect(line).toContain("look at their screen");
  });

  it("never delays speech: an overlay that never answered is not waited on", async () => {
    let answer: (s: ScreenSightStatus | null) => void = () => {};
    const slow: ScreenSightBridge = {
      ...fakeBridge({}).bridge,
      status: () => new Promise((r) => (answer = r)),
      reachable: () => null,
    };
    await expect(setup(slow).turns.helperLine("look at this")).resolves.toBeNull();
    answer(null);
  });

  it("never delays speech: caps helperLine at 100 ms when a reachable marker stalls", async () => {
    vi.useFakeTimers();
    try {
      const slow: ScreenSightBridge = {
        ...fakeBridge({ snap: snapshot({ snapshotId: "snap-after-slow" }) }).bridge,
        status: () => new Promise<ScreenSightStatus | null>(() => {}),
        reachable: () => true,
      };
      const { turns } = setup(slow);
      let settled = false;
      const pending = turns.helperLine("look at this").then((line) => {
        settled = true;
        return line;
      });
      await vi.advanceTimersByTimeAsync(SCREEN_SIGHT_STATUS_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeNull();
      // The spoken ask was still recorded even though status timed out.
      const out = await turns.withPicture(turn(CLAUDE_THREAD, "Fix the porch timer"));
      expect(out.input.message.attachments).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports each attached picture once with its mark count, never on retries or failures", async () => {
    const first = snapshot({ snapshotId: "snap-101", marks: [] });
    const second = snapshot({
      snapshotId: "snap-102",
      marks: [
        { kind: "circle", x: 100, y: 120, bbox: [80, 100, 120, 140], text: "" },
        { kind: "highlight", x: 200, y: 220, bbox: [180, 210, 240, 230], text: "timer" },
      ],
    });
    // Third entry simulates a retry returning the same snapshotId as `second`.
    const { bridge } = fakeBridge({ pending: [first, second, second] });
    const { turns } = setup(bridge);
    const events: ScreenSightCaptureEvent[] = [];

    await turns.withPicture(
      turn(CLAUDE_THREAD, "Check the garden"),
      () => {},
      (e) => events.push(e),
    );
    await turns.withPicture(
      turn(CLAUDE_THREAD, "Check the porch"),
      () => {},
      (e) => events.push(e),
    );
    await turns.withPicture(
      turn(CLAUDE_THREAD, "Retry porch"),
      () => {},
      (e) => events.push(e),
    );
    expect(events).toEqual([
      { snapshotId: "snap-101", markCount: 0 },
      { snapshotId: "snap-102", markCount: 2 },
    ]);

    // Negative cases: non-Claude thread, Screen Sight off, and empty bridge never report a capture.
    const ignored: ScreenSightCaptureEvent[] = [];
    const { bridge: nonClaudeBridge } = fakeBridge({
      pending: [snapshot({ snapshotId: "snap-x" })],
    });
    await setup(nonClaudeBridge).turns.withPicture(
      turn(CODEX_THREAD, "Weather"),
      () => {},
      (e) => ignored.push(e),
    );
    await setup(nonClaudeBridge, false).turns.withPicture(
      turn(CLAUDE_THREAD, "Lamps"),
      () => {},
      (e) => ignored.push(e),
    );
    await setup(fakeBridge({}).bridge).turns.withPicture(
      turn(CLAUDE_THREAD, "Library"),
      () => {},
      (e) => ignored.push(e),
    );
    expect(ignored).toEqual([]);
  });

  it("still attaches the picture if the capture callback throws", async () => {
    const { bridge } = fakeBridge({ pending: [snapshot({ snapshotId: "snap-safe" })] });
    const out = await setup(bridge).turns.withPicture(
      turn(CLAUDE_THREAD, "Check the lamp"),
      () => {},
      () => {
        throw new Error("ui error");
      },
    );
    expect(out.input.message.attachments).toHaveLength(1);
  });
});

describe("Screen sight helper line", () => {
  it("is text only, never picture data", async () => {
    const big = snapshot({ imageBase64: "QUJD".repeat(1000), windowTitle: "Weather Radar" });
    const { bridge } = fakeBridge({
      pending: [big],
      status: {
        screenSightOn: true,
        pendingCount: 1,
        helperLine: '1 mark on "Weather Radar", 0.6 s ago',
      },
    });
    const line = await setup(bridge).turns.helperLine("what's next");
    expect(line).toContain("Weather Radar");
    expect(line).not.toContain("QUJD");
    expect(line).not.toContain("base64");
    expect(line).not.toContain("data:");
  });

  it("says how to turn the marker on when it is off and the user asked", () => {
    expect(
      screenSightHelperLine({
        status: { screenSightOn: false, pendingCount: 0, helperLine: null },
        asked: true,
      }),
    ).toContain("Alt+Shift+M");
    expect(screenSightHelperLine({ status: null, asked: true })).toBeNull();
  });
});

describe("asksToSeeScreen", () => {
  it("hears an ask", () => {
    expect(asksToSeeScreen("look at this")).toBe(true);
    expect(asksToSeeScreen("Can you take a screenshot")).toBe(true);
    expect(asksToSeeScreen("could you see my screen")).toBe(true);
  });

  it("ignores lines that are not an ask", () => {
    expect(asksToSeeScreen("don't look at this yet")).toBe(false);
    expect(asksToSeeScreen("I'll take a screenshot later")).toBe(false);
    expect(asksToSeeScreen("the lamps look fine")).toBe(false);
  });

  it("hears grab and capture asks", () => {
    for (const yes of [
      "grab the screen please",
      "can you grab my screen",
      "grab this for the lamp thread",
      "ok grab that",
      "capture the screen now",
      "please capture my screen",
      "grab my drawing of the garden",
      "capture my drawings",
      "grab my annotations",
      "capture my annotation on the weather map",
      "grab my marks",
      "capture my mark",
    ]) {
      expect(asksToSeeScreen(yes), yes).toBe(true);
    }
  });

  it("ignores grab and capture lines that are not an ask", () => {
    for (const no of [
      "don't grab the screen yet",
      "do not grab this",
      "I'll capture my screen later",
      "I will capture the screen myself",
      "let me grab my drawings first",
      "we'll capture my marks after lunch",
      "grab a coffee",
      "capture the library hours in the notes",
      "the lamp has a grab handle",
    ]) {
      expect(asksToSeeScreen(no), no).toBe(false);
    }
  });
});

describe("screenSightDestination", () => {
  const providers = [
    { instanceId: "claudeAgent", driver: "claudeAgent" },
    { instanceId: "antigravity", driver: "claudeAgent" },
    { instanceId: "codex", driver: "codex" },
  ] as never;

  it("is Claude only for the Claude driver", () => {
    expect(
      screenSightDestination(
        { instanceId: "claudeAgent", model: "claude-opus-5-5" } as never,
        providers,
      ).claude,
    ).toBe(true);
    expect(
      screenSightDestination({ instanceId: "codex", model: "gpt-5" } as never, providers).claude,
    ).toBe(false);
  });

  it("a Claude model name on another provider is not Claude", () => {
    expect(
      screenSightDestination(
        { instanceId: "antigravity", model: "claude-opus-5-5" } as never,
        providers,
      ).claude,
    ).toBe(false);
    expect(screenSightDestination(null, providers)).toEqual({ destination: null, claude: false });
  });
});

describe("snapshotAttachment size", () => {
  const ofBytes = (bytes: number) => "A".repeat((bytes / 3) * 4);
  const decode = Schema.decodeUnknownSync(UploadChatImageAttachment);

  it("keeps under the send-turn image cap", () => {
    expect(SCREEN_SIGHT_MAX_IMAGE_BYTES).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
  });

  it("a full 7 MB picture passes the send-turn attachment check", () => {
    const bytes = 7 * 1024 * 1024 - 1;
    const attachment = snapshotAttachment(snapshot({ imageBase64: ofBytes(bytes - (bytes % 3)) }));
    expect(attachment).not.toBeNull();
    expect(() => decode(attachment)).not.toThrow();
  });

  it("drops a picture over 7 MB", () => {
    const bytes = 7 * 1024 * 1024 + 3;
    expect(snapshotAttachment(snapshot({ imageBase64: ofBytes(bytes - (bytes % 3)) }))).toBeNull();
  });
});
