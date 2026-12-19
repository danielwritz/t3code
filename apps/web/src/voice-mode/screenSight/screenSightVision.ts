import type { EnvironmentVoiceConverseRequest } from "@t3tools/contracts";

import {
  SCREEN_SIGHT_V2_HELPER_PREVIEW_TIMEOUT_MS,
  type ScreenSightBridge,
  type ScreenSightV2RefManifest,
} from "./screenSightBridge";
import type { ScreenSightUtteranceRef } from "./screenSightTurn";

type Images = NonNullable<EnvironmentVoiceConverseRequest["images"]>;
type Reader = Pick<ScreenSightBridge, "isV2" | "getRefAssetBlob" | "debug">;

async function resize(
  blob: Blob,
  label: string,
  signal: AbortSignal,
): Promise<Images[number] | null> {
  const bitmap = await createImageBitmap(blob);
  try {
    if (signal.aborted) return null;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.7),
    );
    if (
      !jpeg ||
      jpeg.type !== "image/jpeg" ||
      !jpeg.size ||
      jpeg.size > 120_000 ||
      signal.aborted
    ) {
      return null;
    }
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return { mimeType: "image/jpeg", label, dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

/** Spend only the remainder of the existing preview budget. No retries or cached frames. */
export async function screenSightImages(input: {
  bridge: Reader;
  burst: ScreenSightV2RefManifest;
  turn: ScreenSightUtteranceRef;
  enabled: () => boolean;
  signal: AbortSignal;
  started: number;
}): Promise<Images> {
  const { bridge, burst, turn, enabled, signal, started } = input;
  const deadline = started + SCREEN_SIGHT_V2_HELPER_PREVIEW_TIMEOUT_MS;
  const controller = new AbortController();
  const current = () =>
    !signal.aborted &&
    !controller.signal.aborted &&
    performance.now() < deadline &&
    enabled() &&
    bridge.isV2();
  const active = async () => {
    if (!current()) return false;
    const status = await bridge.debug();
    return (
      current() &&
      status?.callId === turn.callId &&
      status.trigger.lastUtterance?.callId === turn.callId &&
      status.trigger.lastUtterance.generation === turn.generation &&
      !status.pausedReason &&
      (status.state === "ambient" || status.state === "burst")
    );
  };
  const read = async (): Promise<Images> => {
    const frames = ["trigger", "peak"].flatMap((role) =>
      burst.keyframes.filter((frame) => frame.role === role).slice(0, 1),
    );
    if (!frames.length || !(await active())) return [];
    const images = await Promise.all(
      frames.map(async ({ filename, role }) => {
        const asset = await bridge.getRefAssetBlob(burst.refId, filename, controller.signal);
        if (asset.status !== "ok" || asset.contentType !== "image/jpeg" || !current()) {
          controller.abort();
          return null;
        }
        return resize(asset.blob, role, controller.signal);
      }),
    );
    // The caller may have focused a private field, switched calls or opted out during decode.
    return (await active()) ? images.filter((image) => image !== null) : [];
  };
  const abort = () => controller.abort();
  const timer = setTimeout(abort, Math.max(0, deadline - performance.now()));
  signal.addEventListener("abort", abort, { once: true });
  try {
    const stopped = new Promise<Images>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve([]), { once: true });
    });
    return await Promise.race([read(), stopped]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
