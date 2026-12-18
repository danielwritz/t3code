// Fork-only: client for the local screen-marker overlay's loopback bridge (127.0.0.1:5792), which
// only answers T3 desktop's origin. When it is absent, refuses or is slow, every call returns null:
// no error, no retry loop. The session token lives in this closure only: never logged or stored.

export const SCREEN_SIGHT_BASE_URL = "http://127.0.0.1:5792";

const HANDSHAKE_TIMEOUT_MS = 100;
/** Shared total cap for status / fast-helper checks (handshake + status + 401 retry). */
export const SCREEN_SIGHT_STATUS_TIMEOUT_MS = 100;
/** Shared total cap to pull an already-captured picture over loopback. */
export const SCREEN_SIGHT_PULL_TIMEOUT_MS = 500;
/** Shared total cap for a voice snap (UI-thread marshal + password guard + PrintWindow + PNG). */
export const SCREEN_SIGHT_SNAP_TIMEOUT_MS = 1_200;
/** Pictures older than this are stale: the user has moved on. */
export const SCREEN_SIGHT_MAX_AGE_MS = 15_000;
/** The overlay keeps its pictures under 7 MB; anything larger is dropped here too. */
export const SCREEN_SIGHT_MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(SCREEN_SIGHT_MAX_IMAGE_BYTES / 3) * 4;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Who would get the picture. The overlay refuses anything but Claude, and so does T3. */
export interface ScreenSightDestination {
  readonly driverKind: string;
  readonly providerInstanceId: string;
  readonly modelId: string;
}

export interface ScreenSightMark {
  readonly kind: string;
  readonly x: number | null;
  readonly y: number | null;
  readonly bbox: readonly [number, number, number, number] | null;
  readonly text: string;
}

export interface ScreenSightSnapshot {
  readonly snapshotId: string;
  readonly trigger: string;
  readonly tsMs: number;
  readonly windowTitle: string;
  readonly monitorLabel: string | null;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
  readonly marks: ReadonlyArray<ScreenSightMark>;
  readonly imageBase64: string;
}

export interface ScreenSightStatus {
  readonly screenSightOn: boolean;
  readonly pendingCount: number;
  /** One text line about the newest waiting picture, or null. Never the picture itself. */
  readonly helperLine: string | null;
}

export interface ScreenSightPicture {
  readonly helperLine: string | null;
  readonly snapshot: ScreenSightSnapshot | null;
  /** Voice snaps only: false when the overlay took no picture, with its reason. */
  readonly captured?: boolean;
  readonly reason?: string | null;
}

export interface ScreenSightBridge {
  readonly status: () => Promise<ScreenSightStatus | null>;
  /** Takes the newest waiting picture for `destination`; the overlay marks it used. */
  readonly pull: (destination: ScreenSightDestination) => Promise<ScreenSightPicture | null>;
  /** Asks the overlay to capture the user's window now, for `destination`. */
  readonly voiceSnap: (destination: ScreenSightDestination) => Promise<ScreenSightPicture | null>;
  /** True after the overlay last answered, false after it last failed, null before any try. */
  readonly reachable: () => boolean | null;
}

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function readMark(raw: unknown): ScreenSightMark | null {
  if (!raw || typeof raw !== "object") return null;
  const mark = raw as Record<string, unknown>;
  const box = Array.isArray(mark.bbox) ? mark.bbox.map(num) : [];
  return {
    kind: text(mark.kind, 24) || "mark",
    x: num(mark.x),
    y: num(mark.y),
    bbox:
      box.length === 4 && box.every((n) => n !== null)
        ? (box as unknown as readonly [number, number, number, number])
        : null,
    text: text(mark.text, 200),
  };
}

/** A picture the overlay sent, checked; null when it is missing, malformed or too large. */
export function readSnapshot(raw: unknown): ScreenSightSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const snap = raw as Record<string, unknown>;
  const mediaType = text(snap.mediaType, 40).toLowerCase();
  const imageBase64 = typeof snap.imageBase64 === "string" ? snap.imageBase64 : "";
  if (!IMAGE_TYPES.has(mediaType)) return null;
  if (!imageBase64 || imageBase64.length > MAX_BASE64_CHARS) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) return null;
  const marks = Array.isArray(snap.marks) ? snap.marks : [];
  return {
    snapshotId: text(snap.snapshotId, 80) || "snapshot",
    trigger: text(snap.trigger, 40),
    tsMs: num(snap.tsMs) ?? 0,
    windowTitle: text(snap.windowTitle, 300),
    monitorLabel: text(snap.monitorLabel, 80) || null,
    width: num(snap.width) ?? 0,
    height: num(snap.height) ?? 0,
    mediaType,
    marks: marks.flatMap((m) => readMark(m) ?? []).slice(0, 20),
    imageBase64,
  };
}

function readPicture(body: unknown): ScreenSightPicture | null {
  if (!body || typeof body !== "object") return null;
  const data = body as Record<string, unknown>;
  if (data.allowed !== true) return null;
  return {
    helperLine: text(data.helperLine, 300) || null,
    snapshot: readSnapshot(data.snapshot),
    ...(typeof data.captured === "boolean" ? { captured: data.captured } : {}),
    ...(typeof data.reason === "string" ? { reason: text(data.reason, 200) } : {}),
  };
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(null);
      },
    );
  });
}

export function createScreenSightBridge(options?: {
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
}): ScreenSightBridge {
  const baseUrl = options?.baseUrl ?? SCREEN_SIGHT_BASE_URL;
  let token: string | null = null;
  let handshaking: Promise<string | null> | null = null;
  let reachable: boolean | null = null;

  /** One request bounded by `signal`; null on any network failure or timeout. */
  const request = async (
    path: string,
    init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
    signal: AbortSignal,
  ): Promise<Response | null> => {
    if (signal.aborted) {
      reachable = false;
      return null;
    }
    const doFetch = options?.fetch ?? globalThis.fetch;
    try {
      const response = await doFetch(`${baseUrl}${path}`, {
        ...init,
        signal,
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      reachable = true;
      return response;
    } catch {
      reachable = false;
      return null;
    }
  };

  const handshake = (): Promise<string | null> => {
    handshaking ??= (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), HANDSHAKE_TIMEOUT_MS);
      try {
        const response = await request(
          "/api/screen-mark/handshake",
          { method: "POST", headers: { "X-T3-Screen-Sight": "1" } },
          controller.signal,
        );
        if (!response?.ok) return null;
        const body = (await raceAbort(response.json(), controller.signal)) as {
          ok?: unknown;
          token?: unknown;
        } | null;
        const next = body?.ok === true && typeof body.token === "string" ? body.token : null;
        token = next && next.length >= 16 && next.length <= 512 ? next : null;
        return token;
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      handshaking = null;
    });
    return handshaking;
  };

  /** A call with the token: one shared deadline covers handshake, 401 retry and JSON read. */
  const authorized = async (
    path: string,
    method: "GET" | "POST",
    body: unknown,
    timeoutMs: number,
  ): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const send = (bearer: string) =>
        request(
          path,
          {
            method,
            headers: {
              Authorization: `Bearer ${bearer}`,
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          controller.signal,
        );
      const first = token ?? (await raceAbort(handshake(), controller.signal));
      if (!first || controller.signal.aborted) {
        if (controller.signal.aborted) reachable = false;
        return null;
      }
      let response = await send(first);
      if (response?.status === 401 && !controller.signal.aborted) {
        token = null;
        const again = await raceAbort(handshake(), controller.signal);
        if (!again || controller.signal.aborted) {
          if (controller.signal.aborted) reachable = false;
          return null;
        }
        response = await send(again);
        if (response?.status === 401) token = null;
      }
      if (!response?.ok || controller.signal.aborted) {
        if (controller.signal.aborted) reachable = false;
        return null;
      }
      const data = await raceAbort(response.json(), controller.signal);
      if (controller.signal.aborted) reachable = false;
      return data;
    } finally {
      clearTimeout(timer);
    }
  };

  const destinationBody = (destination: ScreenSightDestination) => ({
    driverKind: destination.driverKind,
    providerInstanceId: destination.providerInstanceId,
    modelId: destination.modelId,
    maxAgeMs: SCREEN_SIGHT_MAX_AGE_MS,
  });

  return {
    async status() {
      const body = (await authorized(
        "/api/screen-mark/status",
        "GET",
        undefined,
        SCREEN_SIGHT_STATUS_TIMEOUT_MS,
      )) as Record<string, unknown> | null;
      if (!body || body.ok !== true) return null;
      return {
        screenSightOn: body.screenSightOn === true,
        pendingCount: Math.max(0, Math.floor(num(body.pendingCount) ?? 0)),
        helperLine: text(body.helperLine, 300) || null,
      };
    },
    async pull(destination) {
      return readPicture(
        await authorized(
          "/api/screen-mark/pull",
          "POST",
          destinationBody(destination),
          SCREEN_SIGHT_PULL_TIMEOUT_MS,
        ),
      );
    },
    async voiceSnap(destination) {
      return readPicture(
        await authorized(
          "/api/screen-mark/voice-snap",
          "POST",
          destinationBody(destination),
          SCREEN_SIGHT_SNAP_TIMEOUT_MS,
        ),
      );
    },
    reachable: () => reachable,
  };
}
