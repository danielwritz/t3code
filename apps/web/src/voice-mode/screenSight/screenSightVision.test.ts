import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { useVoiceModeStore } from "../voiceModeStore";
import {
  noteScreenSightUtterance,
  syncScreenSightSession,
  withScreenSightConverse,
} from "./screenSightApp";
import { createScreenSightBridge } from "./screenSightBridge";
import { screenSightImages } from "./screenSightVision";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(5_000);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function preview(
  options: {
    callId?: string;
    status?: number;
    state?: string;
    stale?: boolean;
    oldBurst?: boolean;
    slow?: boolean;
    size?: number;
    pauseAfter?: boolean;
  } = {},
) {
  const assets: string[] = [];
  const refId = "ss_porch";
  const callId = options.callId ?? "porch";
  const fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/handshake")) {
      return Response.json({ ok: true, token: "porch-lamp-garden-fence", protocolVersion: 2 });
    }
    if (path.endsWith("/session")) {
      return Response.json({
        ok: true,
        protocolVersion: 2,
        active: true,
        state: "ambient",
        callId,
      });
    }
    if (path.endsWith("/commit-ref")) {
      return Response.json({
        ok: true,
        allowed: true,
        hasRef: true,
        helperLine: "Porch Lamp",
        refId,
        ref: {
          refId,
          createdAtIso: new Date(5_000).toISOString(),
          callId,
          utterance: { generation: options.stale ? 1 : 2, revision: 4 },
          triggerTier: "tier0_local",
          keyframes: ["preroll", "peak", "trigger", "end"].map((role, i) => ({
            role,
            filename: `kf_0${i + 1}_${role}.jpg`,
          })),
        },
      });
    }
    if (path.endsWith("/debug")) {
      return Response.json({
        ok: true,
        callId,
        protocolVersion: 2,
        trigger: { lastUtterance: { callId, generation: options.oldBurst ? 1 : 2, revision: 3 } },
        state:
          options.pauseAfter && assets.length ? "paused_private" : (options.state ?? "ambient"),
      });
    }
    assets.push(path);
    if (!new Headers(init?.headers).has("Authorization")) throw new Error("missing auth");
    if (options.slow) return new Promise<Response>(() => {});
    if (options.status === 0) throw new Error("offline");
    return new Response("Porch Lamp", {
      status: options.status ?? 200,
      headers: { "content-type": "image/jpeg" },
    });
  }) as typeof globalThis.fetch;
  vi.stubGlobal("fetch", fetch);
  const bridge = createScreenSightBridge({ fetch });
  const result = await bridge.commitRef({
    mode: "helper_preview",
    callId,
    generation: 2,
    revision: 4,
    refId: null,
    finalTranscript: "Porch Lamp",
    includeKeyframesBase64: false,
    maxKeyframes: 0,
  });
  const bitmap = { width: 1920, height: 1080, close: vi.fn() };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: vi.fn((done: BlobCallback, type: string) =>
      done(new Blob([new Uint8Array(options.size ?? 4)], { type })),
    ),
  };
  vi.stubGlobal("createImageBitmap", async () => bitmap);
  vi.stubGlobal("document", { createElement: () => canvas });
  const read = (enabled = true) =>
    screenSightImages({
      bridge,
      burst: result!.burst!,
      turn: { callId, generation: 2, revision: 4 },
      enabled: () => enabled,
      signal: new AbortController().signal,
      started: 0,
    });
  return { assets, read, canvas, bitmap, result };
}

it("reads only authenticated trigger and peak assets and re-encodes small JPEGs", async () => {
  const environmentId = EnvironmentId.make("porch");
  const store = useVoiceModeStore.getState();
  const callId = store.joinThread({
    threadRef: scopeThreadRef(environmentId, ThreadId.make("garden")),
    title: "Garden Fence",
  });
  const { assets, canvas, bitmap } = await preview({ callId });
  await syncScreenSightSession({
    active: true,
    callId,
    activeCallCount: 1,
    threadTitle: "Garden Fence",
  });
  noteScreenSightUtterance({ callId, generation: 2, revision: 4 });
  const ask = (supported: boolean) =>
    withScreenSightConverse(
      async (_, payload) => payload,
      () => supported,
    )(
      environmentId,
      {
        helper: "call",
        sessionId: "porch",
        instructions: "",
        context: "",
        utterance: "Porch Lamp",
      },
      new AbortController().signal,
    );
  expect((await ask(true)).images).toBeUndefined();
  store.updateSettings({ screenSightCallHelper: true });
  expect((await ask(false)).images).toBeUndefined();
  expect(assets).toEqual([]);
  const { images, context } = await ask(true);
  expect(context).toContain("Porch Lamp");
  expect(images?.map((frame) => frame.label)).toEqual(["trigger", "peak"]);
  expect(assets).toEqual([
    "/api/screen-sight/v2/ref/ss_porch/asset/kf_03_trigger.jpg",
    "/api/screen-sight/v2/ref/ss_porch/asset/kf_02_peak.jpg",
  ]);
  expect(canvas).toMatchObject({ width: 768, height: 432 });
  expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.7);
  expect(bitmap.close).toHaveBeenCalledTimes(2);
  store.resetAllForTests();
});

it("skips disabled, stale, paused, denied, offline and oversized frames", async () => {
  const off = await preview();
  expect(await off.read(false)).toEqual([]);
  expect(off.assets).toEqual([]);
  expect((await preview({ stale: true })).result?.burst).toBeUndefined();
  const old = await preview({ oldBurst: true });
  expect(await old.read()).toEqual([]);
  expect(old.assets).toEqual([]);
  for (const state of ["paused_private", "paused_user", "off"]) {
    const paused = await preview({ state });
    expect(await paused.read()).toEqual([]);
    expect(paused.assets).toEqual([]);
  }
  for (const failure of [{ status: 403 }, { status: 0 }, { size: 120_001 }, { pauseAfter: true }]) {
    expect(await (await preview(failure)).read()).toEqual([]);
  }
});

it("abandons the whole read by 250 ms even if fetch ignores abort", async () => {
  const { read } = await preview({ slow: true });
  const pending = read();
  await vi.advanceTimersByTimeAsync(250);
  expect(await pending).toEqual([]);
});
