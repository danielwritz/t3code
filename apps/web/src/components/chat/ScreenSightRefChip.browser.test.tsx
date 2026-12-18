import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import type {
  ScreenSightRefReader,
  ScreenSightV2RefManifest,
} from "../../voice-mode/screenSight/screenSightBridge";
import { ScreenSightRefChip, ScreenSightRefReaderContext } from "./ScreenSightRefChip";
import { extractScreenSightRefs } from "./screenSightRef.logic";
import { UserMessageRow } from "./TimelineUserMessageRow";
import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineRow,
  type TimelineRowActivityState,
  type TimelineRowSharedState,
} from "./timelineRowContext";

const SAMPLE_NOTE =
  'Clean up this card.\n\n[Screen Sight ref ss_20261218_163512_a3f1 | Window: "Garden Lamps — Porch Timer" (Left screen, 1280x720) | Trigger: tier0_local | Clip: 2.4s clip, 4 keyframes (pre-roll 1.5s) | Cursor focus: (412, 628) over "Save Schedule" | Manifest: /local/manifest.json | Clip MP4: /local/burst.mp4]';

const SAMPLE_PARSED = extractScreenSightRefs(SAMPLE_NOTE).refs[0]!;

const SAMPLE_MANIFEST: ScreenSightV2RefManifest = {
  refId: "ss_20261218_163512_a3f1",
  createdAtIso: "2026-12-18T21:35:12.400Z",
  expiresAtIso: "2026-12-21T21:35:12.400Z",
  windowTitle: "Garden Lamps — Porch Timer",
  monitorLabel: "Left screen",
  durationMs: 2400,
  cursorFocusLabel: "Save Schedule",
  cursorFocusType: "Button",
  keyframes: [
    { role: "preroll", tRelMs: -1000, filename: "kf_01_preroll.jpg", cursorXY: [320, 480] },
    { role: "trigger", tRelMs: 0, filename: "kf_02_trigger.jpg", cursorXY: [390, 560] },
    { role: "peak", tRelMs: 600, filename: "kf_03_peak.jpg", cursorXY: [412, 628] },
    { role: "end", tRelMs: 1400, filename: "kf_04_end.jpg", cursorXY: [418, 630] },
  ],
  contactSheet: "contact_2x2.jpg",
  clipMp4: { file: "burst.mp4", status: "ready", bytes: 48_000 },
};

async function makeTinyJpegBlob(color: string): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 36;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 36);
  return await new Promise<Blob>((resolve) =>
    canvas.toBlob(
      (blob) => resolve(blob ?? new Blob([new Uint8Array([1])], { type: "image/jpeg" })),
      "image/jpeg",
    ),
  );
}

it("stays collapsed with zero fetches, then opens 4-keyframe filmstrip + MP4 scrub and revokes every object URL on collapse", async () => {
  const blobs: Record<string, Blob> = {
    "kf_01_preroll.jpg": await makeTinyJpegBlob("#1e293b"),
    "kf_02_trigger.jpg": await makeTinyJpegBlob("#0f766e"),
    "kf_03_peak.jpg": await makeTinyJpegBlob("#0d9488"),
    "kf_04_end.jpg": await makeTinyJpegBlob("#334155"),
    "burst.mp4": new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], {
      type: "video/mp4",
    }),
  };
  const getRefManifest = vi.fn<ScreenSightRefReader["getRefManifest"]>(async () => ({
    status: "ok",
    manifest: SAMPLE_MANIFEST,
  }));
  const getRefAssetBlob = vi.fn<ScreenSightRefReader["getRefAssetBlob"]>(async (_refId, file) => {
    const blob = blobs[file];
    return blob
      ? { status: "ok", blob, contentType: blob.type || "application/octet-stream" }
      : { status: "not_found" };
  });

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const origCreate = URL.createObjectURL.bind(URL);
  const origRevoke = URL.revokeObjectURL.bind(URL);
  const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
    const url = origCreate(obj);
    createdUrls.push(url);
    return url;
  });
  const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revokedUrls.push(url);
    origRevoke(url);
  });
  using _spies = {
    [Symbol.dispose]: () => {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    },
  };

  await using screen = await render(
    <ScreenSightRefChip parsed={SAMPLE_PARSED} reader={{ getRefManifest, getRefAssetBlob }} />,
  );

  // Collapsed by default: shows summary, zero FPS clutter, zero network fetches.
  const toggle = screen.getByRole("button", { name: /Screen Sight/i });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  const collapsedText = toggle.element().textContent ?? "";
  expect(collapsedText).toContain("Garden Lamps — Porch Timer");
  expect(collapsedText).toContain("2.4s · 4 frames");
  expect(collapsedText).toContain('Focused: "Save Schedule"');
  expect(collapsedText).not.toMatch(/\bfps\b/i);
  expect(getRefManifest).not.toHaveBeenCalled();
  expect(getRefAssetBlob).not.toHaveBeenCalled();

  // Click expands and loads manifest + 4 keyframes (NOT burst.mp4 yet).
  await toggle.click();
  await expect.element(page.getByRole("group", { name: "Screen Sight keyframes" })).toBeVisible();
  expect(getRefManifest).toHaveBeenCalledTimes(1);
  expect(getRefAssetBlob).toHaveBeenCalledTimes(4);
  expect(getRefAssetBlob.mock.calls.map((c) => c[1])).not.toContain("burst.mp4");

  // Defaults to peak frame, switches cleanly when clicking Pre-roll thumbnail.
  const activeFrame = () => document.querySelector("[data-screen-sight-active-frame]");
  expect(activeFrame()?.getAttribute("data-screen-sight-active-frame")).toBe("kf_03_peak.jpg");
  await screen.getByRole("button", { name: /Pre-roll/i }).click();
  expect(activeFrame()?.getAttribute("data-screen-sight-active-frame")).toBe("kf_01_preroll.jpg");

  // On-demand MP4 scrub loads burst.mp4 into <video controls>.
  await screen.getByRole("button", { name: "Play 2.4s clip" }).click();
  await expect.element(page.getByLabelText("Screen Sight clip preview")).toBeVisible();
  expect(getRefAssetBlob).toHaveBeenCalledWith("ss_20261218_163512_a3f1", "burst.mp4");
  expect(createdUrls).toHaveLength(5);

  // Collapsing revokes every single created object URL (4 keyframes + 1 MP4).
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(new Set(revokedUrls)).toEqual(new Set(createdUrls));
});

it("shows calm non-blocking fallbacks when expired (404) or overlay is offline with Retry", async () => {
  let calls = 0;
  const reader: ScreenSightRefReader = {
    getRefManifest: async () => {
      calls += 1;
      return calls === 1 ? { status: "offline" } : { status: "not_found" };
    },
    getRefAssetBlob: async () => ({ status: "offline" }),
  };

  await using screen = await render(<ScreenSightRefChip parsed={SAMPLE_PARSED} reader={reader} />);
  await screen.getByRole("button", { name: /Screen Sight/i }).click();
  await expect.element(page.getByText(/unavailable while the overlay is off/i)).toBeVisible();

  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(page.getByText(/kept up to 72 hours/i)).toBeVisible();
});

it("replaces the raw [Screen Sight ref ...] block in a timeline UserMessageRow while keeping user text verbatim", async () => {
  const envId = EnvironmentId.make("garden");
  const threadId = ThreadId.make("lamps");
  const shared: TimelineRowSharedState = {
    pendingApprovals: new Map(),
    respondingRequestIds: [],
    canOperateThread: false,
    onRespondToApproval: undefined,
    citationRequest: null,
    onReplyToResponse: undefined,
    listRef: createRef(),
    timestampFormat: "locale",
    routeThreadKey: "garden:lamps",
    threadRef: { environmentId: envId, threadId },
    markdownCwd: undefined,
    resolvedTheme: "light",
    workspaceRoot: undefined,
    skills: [],
    runs: [],
    activeThreadEnvironmentId: envId,
    onRevertToTurnCount: () => {},
    onUseArtifactTemplate: () => {},
    onSendAppMessage: undefined,
    onAppFullscreenChange: () => {},
    onRunShellCommand: undefined,
    findActive: false,
    onImageExpand: () => {},
    onOpenToolDiff: undefined,
    renderHtmlRender: undefined,
    turnItemSource: undefined,
    onOpenThread: () => {},
    workflowOpening: null,
    onForkFromRun: undefined,
    onToggleTurnFold: () => {},
    onToggleAttemptFold: () => {},
    onFileOpen: () => {},
    onFileDownload: () => {},
    openPullRequest: () => {},
    onToggleWorkGroup: () => {},
    onToggleWorkEntry: () => {},
    onCancelWorktreeSetup: null,
    retryableWorkspacePreparationRunIds: new Set(),
    onRetryWorkspacePreparation: null,
    onWorktreeSetupWorkLocally: null,
    onOpenWorktreeSetupTerminal: null,
    workGroupViewState: { scrollPositions: new Map(), expandedEntries: new Set() },
  };
  const activity: TimelineRowActivityState = {
    isWorking: false,
    isCompacting: false,
    isRevertingCheckpoint: false,
    awaitingUser: false,
    isPreparingWorktree: false,
    providerStartingLabel: null,
    providerStarting: null,
    latestRunId: null,
    backgroundWorktreeSetup: null,
    liveAnswerPreview: null,
  };
  const row: Extract<TimelineRow, { kind: "message" }> = {
    kind: "message",
    id: "row-1",
    createdAt: "2026-12-18T21:35:12.400Z",
    message: {
      id: MessageId.make("msg-1"),
      role: "user",
      text: SAMPLE_NOTE,
      runId: null,
      createdAt: "2026-12-18T21:35:12.400Z",
      updatedAt: "2026-12-18T21:35:12.400Z",
      streaming: false,
    },
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  };
  const reader: ScreenSightRefReader = {
    getRefManifest: async () => ({ status: "ok", manifest: SAMPLE_MANIFEST }),
    getRefAssetBlob: async () => ({
      status: "ok",
      blob: await makeTinyJpegBlob("#0f766e"),
      contentType: "image/jpeg",
    }),
  };

  await using screen = await render(
    <AppAtomRegistryProvider>
      <ScreenSightRefReaderContext value={reader}>
        <TimelineRowCtx value={shared}>
          <TimelineRowActivityCtx value={activity}>
            <UserMessageRow row={row} />
          </TimelineRowActivityCtx>
        </TimelineRowCtx>
      </ScreenSightRefReaderContext>
    </AppAtomRegistryProvider>,
  );

  await expect.element(screen.getByText("Clean up this card.")).toBeVisible();
  const bubbleText = document.querySelector("[data-user-message-bubble]")?.textContent ?? "";
  expect(bubbleText).not.toContain("[Screen Sight ref");
  expect(bubbleText).not.toContain("manifest.json");
  await screen.getByRole("button", { name: /Screen Sight/i }).click();
  await expect.element(page.getByRole("group", { name: "Screen Sight keyframes" })).toBeVisible();
});
