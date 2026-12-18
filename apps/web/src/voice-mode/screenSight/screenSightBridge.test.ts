import { describe, expect, it, vi } from "vite-plus/test";

import {
  SCREEN_SIGHT_BASE_URL,
  SCREEN_SIGHT_MAX_IMAGE_BYTES,
  SCREEN_SIGHT_PULL_TIMEOUT_MS,
  SCREEN_SIGHT_SNAP_TIMEOUT_MS,
  SCREEN_SIGHT_STATUS_TIMEOUT_MS,
  createScreenSightBridge,
  readSnapshot,
} from "./screenSightBridge";

// Made-up token and windows only: no real overlay, screen or secret is ever used here.
const TOKEN = "garden-lamp-test-token-0001";
const CLAUDE = {
  driverKind: "claudeAgent",
  providerInstanceId: "claudeAgent",
  modelId: "claude-opus-5-5",
};

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function recordingFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const path = (call: Call) => call.url.replace(SCREEN_SIGHT_BASE_URL, "");
const header = (call: Call, name: string) => new Headers(call.init?.headers).get(name);

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  snapshotId: "snap-1",
  trigger: "mark",
  tsMs: 1_000,
  windowTitle: "Garden Lamps — Porch Timer",
  monitorLabel: "left screen",
  width: 1280,
  height: 720,
  mediaType: "image/jpeg",
  marks: [{ id: 1, kind: "circle", x: 170, y: 350, bbox: [56, 320, 286, 386], text: "" }],
  imageBase64: "AAAA",
  ...overrides,
});

/** A bridge that answers the handshake and then `routes`. */
function workingBridge(routes: (call: Call) => Response) {
  return recordingFetch((call) =>
    path(call) === "/api/screen-mark/handshake"
      ? json({ ok: true, token: TOKEN, port: 5792, screenSightOn: true })
      : routes(call),
  );
}

describe("screen sight bridge", () => {
  it("stays silent when the overlay is not running", async () => {
    const { calls, fetch } = recordingFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const bridge = createScreenSightBridge({ fetch });
    await expect(bridge.status()).resolves.toBeNull();
    await expect(bridge.pull(CLAUDE)).resolves.toBeNull();
    await expect(bridge.voiceSnap(CLAUDE)).resolves.toBeNull();
    expect(bridge.reachable()).toBe(false);
    // One handshake try per call, never a retry loop.
    expect(calls.map(path)).toEqual([
      "/api/screen-mark/handshake",
      "/api/screen-mark/handshake",
      "/api/screen-mark/handshake",
    ]);
  });

  it("gives up after a short timeout when the overlay hangs", async () => {
    vi.useFakeTimers();
    try {
      const fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout")));
        })) as typeof globalThis.fetch;
      const pending = createScreenSightBridge({ fetch }).status();
      await vi.advanceTimersByTimeAsync(SCREEN_SIGHT_STATUS_TIMEOUT_MS);
      await expect(pending).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps status (handshake + 401 retry combined) at 100 ms on a slow marker", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      let finishHandshake: () => void = () => {};
      let finishFirstStatus: () => void = () => {};
      const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const route = String(input).replace(SCREEN_SIGHT_BASE_URL, "");
        calls.push(route);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout")), {
            once: true,
          });
          if (route === "/api/screen-mark/handshake" && calls.length === 1) {
            finishHandshake = () =>
              resolve(json({ ok: true, token: TOKEN, port: 5792, screenSightOn: true }));
          } else if (route === "/api/screen-mark/status" && calls.length === 2) {
            finishFirstStatus = () => resolve(json({ error: "unauthorized" }, 401));
          }
        });
      }) as typeof globalThis.fetch;
      const bridge = createScreenSightBridge({ fetch });
      let settled = false;
      const pending = bridge.status().then((result) => {
        settled = true;
        return result;
      });
      // 40 ms in handshake + 40 ms in 401 status leaves only 20 ms for retry; shared 100 ms cap aborts it.
      await vi.advanceTimersByTimeAsync(40);
      finishHandshake();
      await vi.advanceTimersByTimeAsync(40);
      finishFirstStatus();
      await vi.advanceTimersByTimeAsync(SCREEN_SIGHT_STATUS_TIMEOUT_MS - 80 - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeNull();
      expect(bridge.reachable()).toBe(false);
      // Never reached the second status request before the 100 ms total budget expired.
      expect(calls).toEqual([
        "/api/screen-mark/handshake",
        "/api/screen-mark/status",
        "/api/screen-mark/handshake",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps pull at 500 ms and voiceSnap at 1200 ms when the marker stalls", async () => {
    vi.useFakeTimers();
    try {
      const hangingFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const route = String(input).replace(SCREEN_SIGHT_BASE_URL, "");
        if (route === "/api/screen-mark/handshake") {
          return Promise.resolve(json({ ok: true, token: TOKEN, port: 5792, screenSightOn: true }));
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout")), {
            once: true,
          });
        });
      }) as typeof globalThis.fetch;

      const bridge = createScreenSightBridge({ fetch: hangingFetch });

      let pullDone = false;
      const pullPending = bridge.pull(CLAUDE).then((res) => {
        pullDone = true;
        return res;
      });
      await vi.advanceTimersByTimeAsync(SCREEN_SIGHT_PULL_TIMEOUT_MS - 1);
      expect(pullDone).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pullPending).resolves.toBeNull();
      expect(bridge.reachable()).toBe(false);

      let snapDone = false;
      const snapPending = bridge.voiceSnap(CLAUDE).then((res) => {
        snapDone = true;
        return res;
      });
      await vi.advanceTimersByTimeAsync(SCREEN_SIGHT_SNAP_TIMEOUT_MS - 1);
      expect(snapDone).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(snapPending).resolves.toBeNull();
      expect(bridge.reachable()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handshakes once, then sends the token as a Bearer header", async () => {
    const { calls, fetch } = workingBridge(() =>
      json({ ok: true, screenSightOn: true, drawMode: false, pendingCount: 1, helperLine: null }),
    );
    const bridge = createScreenSightBridge({ fetch });
    await expect(bridge.status()).resolves.toEqual({
      screenSightOn: true,
      pendingCount: 1,
      helperLine: null,
    });
    await bridge.status();
    expect(calls.map(path)).toEqual([
      "/api/screen-mark/handshake",
      "/api/screen-mark/status",
      "/api/screen-mark/status",
    ]);
    expect(header(calls[0]!, "X-T3-Screen-Sight")).toBe("1");
    expect(header(calls[0]!, "Authorization")).toBeNull();
    expect(header(calls[1]!, "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]!.init?.credentials).toBe("omit");
  });

  it("handshakes once more after a 401, then gives up", async () => {
    const { calls, fetch } = workingBridge(() => json({ error: "unauthorized" }, 401));
    const bridge = createScreenSightBridge({ fetch });
    await expect(bridge.status()).resolves.toBeNull();
    expect(calls.map(path)).toEqual([
      "/api/screen-mark/handshake",
      "/api/screen-mark/status",
      "/api/screen-mark/handshake",
      "/api/screen-mark/status",
    ]);
  });

  it("uses a fresh token when the old one expired", async () => {
    let expired = true;
    const { calls, fetch } = workingBridge(() => {
      if (expired) {
        expired = false;
        return json({ error: "unauthorized" }, 401);
      }
      return json({ ok: true, screenSightOn: true, pendingCount: 0, helperLine: null });
    });
    await expect(createScreenSightBridge({ fetch }).status()).resolves.toMatchObject({
      screenSightOn: true,
    });
    expect(calls).toHaveLength(4);
  });

  it("returns nothing when the handshake is refused", async () => {
    const { calls, fetch } = recordingFetch(() => json({ error: "origin" }, 403));
    await expect(createScreenSightBridge({ fetch }).pull(CLAUDE)).resolves.toBeNull();
    expect(calls.map(path)).toEqual(["/api/screen-mark/handshake"]);
  });

  it("returns nothing when the bridge refuses the destination", async () => {
    const { fetch } = workingBridge(() => json({ allowed: false, snapshot: null }, 403));
    await expect(createScreenSightBridge({ fetch }).pull(CLAUDE)).resolves.toBeNull();
  });

  it("pulls a picture for a Claude destination", async () => {
    const { calls, fetch } = workingBridge(() =>
      json({ allowed: true, helperLine: "[Screen snapshot ready]", snapshot: snapshot() }),
    );
    const picture = await createScreenSightBridge({ fetch }).pull(CLAUDE);
    expect(picture?.snapshot?.windowTitle).toBe("Garden Lamps — Porch Timer");
    expect(picture?.snapshot?.marks[0]).toEqual({
      kind: "circle",
      x: 170,
      y: 350,
      bbox: [56, 320, 286, 386],
      text: "",
    });
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ ...CLAUDE, maxAgeMs: 15_000 });
  });

  it("asks for a voice snap on its own route", async () => {
    const { calls, fetch } = workingBridge(() =>
      json({ allowed: true, captured: false, reason: "Screen sight is OFF.", snapshot: null }),
    );
    const picture = await createScreenSightBridge({ fetch }).voiceSnap(CLAUDE);
    expect(path(calls[1]!)).toBe("/api/screen-mark/voice-snap");
    expect(picture).toEqual({
      helperLine: null,
      snapshot: null,
      captured: false,
      reason: "Screen sight is OFF.",
    });
  });
});

describe("readSnapshot", () => {
  it("keeps a picture up to 7 MB and drops a larger one", () => {
    const at = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);
    expect(
      readSnapshot(snapshot({ imageBase64: at(SCREEN_SIGHT_MAX_IMAGE_BYTES) })),
    ).not.toBeNull();
    expect(
      readSnapshot(snapshot({ imageBase64: at(SCREEN_SIGHT_MAX_IMAGE_BYTES + 3) })),
    ).toBeNull();
  });

  it("drops pictures that are not plain images", () => {
    expect(readSnapshot(snapshot({ mediaType: "image/svg+xml" }))).toBeNull();
    expect(readSnapshot(snapshot({ mediaType: "text/html" }))).toBeNull();
    expect(readSnapshot(snapshot({ imageBase64: "not base64!" }))).toBeNull();
    expect(readSnapshot(snapshot({ imageBase64: "" }))).toBeNull();
    expect(readSnapshot(null)).toBeNull();
  });
});
