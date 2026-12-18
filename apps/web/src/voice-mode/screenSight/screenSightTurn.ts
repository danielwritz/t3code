// Fork-only: Screen sight's rules for one turn. A picture of the user's marked window goes only to
// a Claude thread, with one text note about the marks. The fast call helper only ever gets a text
// line. Everything here takes its bridge, target and clock as inputs, so tests use made-up windows.
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
  type UploadChatImageAttachment,
} from "@t3tools/contracts";

import {
  SCREEN_SIGHT_MAX_IMAGE_BYTES,
  SCREEN_SIGHT_STATUS_TIMEOUT_MS,
  type ScreenSightBridge,
  type ScreenSightDestination,
  type ScreenSightMark,
  type ScreenSightSnapshot,
  type ScreenSightStatus,
} from "./screenSightBridge";

/** Same list the overlay refuses: a model name alone never makes a thread Claude. */
const NOT_CLAUDE = [
  "antigravity",
  "gemini",
  "codex",
  "jev",
  "openai",
  "openrouter",
  "xai",
  "cursor",
  "opencode",
];

/** Where a turn would go, and whether a screen picture may go with it. */
export function screenSightDestination(
  modelSelection: Pick<ModelSelection, "instanceId" | "model"> | null | undefined,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">> | undefined,
): { readonly destination: ScreenSightDestination | null; readonly claude: boolean } {
  if (!modelSelection) return { destination: null, claude: false };
  const provider = providers?.find((entry) => entry.instanceId === modelSelection.instanceId);
  const destination: ScreenSightDestination = {
    driverKind: provider ? String(provider.driver) : "",
    providerInstanceId: String(modelSelection.instanceId),
    modelId: modelSelection.model,
  };
  const names = [destination.driverKind, destination.providerInstanceId, destination.modelId].map(
    (name) => name.toLowerCase(),
  );
  const blocked = names.some((name) => NOT_CLAUDE.some((word) => name.includes(word)));
  return { destination, claude: !blocked && destination.driverKind === "claudeAgent" };
}

const SCREEN_ASK =
  /\b(?:look(?:ing)? at (?:this|that|it|my screen|the screen|my window|what i'?m (?:looking at|pointing at|showing you))|take (?:a |another )?(?:screen ?shot|screen ?grab|snapshot|picture of (?:my|the|this) (?:screen|window))|screen ?shot (?:this|that|it)|see (?:my|the) screen|(?:can|could) you see (?:this|that|my screen|what i'?m pointing at)|grab (?:this|that|(?:the|my) screen)|capture (?:the|my) screen|(?:grab|capture) my (?:drawings?|annotations?|marks?))\b/i;
const NOT_AN_ASK =
  /\b(?:don'?t|do not|no need to|never|i'?ll|i will|i'?m going to|let me|we'?ll)\s+(?:\w+\s+){0,2}(?:look|take|screen ?shot|see|grab|capture)\b/i;

/** The user asked T3 to look at their screen: "look at this", "take a screenshot". */
export function asksToSeeScreen(words: string): boolean {
  return SCREEN_ASK.test(words) && !NOT_AN_ASK.test(words);
}

const plainName = (value: string, max: number) =>
  value
    .replace(/[\r\n\t"[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const MARK_NAMES: Readonly<Record<string, string>> = {
  circle: "red circle",
  highlight: "yellow highlight",
  pin: "pin",
};

function describeMark(mark: ScreenSightMark): string {
  const name = MARK_NAMES[mark.kind] ?? plainName(mark.kind, 24);
  const at = mark.x !== null && mark.y !== null ? ` at (${mark.x}, ${mark.y})` : "";
  const box = mark.bbox
    ? `, box ${mark.bbox[0]},${mark.bbox[1]} to ${mark.bbox[2]},${mark.bbox[3]}`
    : "";
  const label = mark.text ? `, labelled "${plainName(mark.text, 80)}"` : "";
  return `${name}${at}${box}${label}`;
}

const MAX_MARKS_IN_NOTE = 8;

/** The text that goes with the picture: which window, the marks, how old it is. */
export function screenSightNote(snapshot: ScreenSightSnapshot, nowMs: number): string {
  const title = plainName(snapshot.windowTitle, 120) || "untitled window";
  const where = snapshot.monitorLabel ? ` on the ${plainName(snapshot.monitorLabel, 40)}` : "";
  const size = snapshot.width && snapshot.height ? `, ${snapshot.width}×${snapshot.height} px` : "";
  const ageSeconds = Math.max(0, (nowMs - snapshot.tsMs) / 1000);
  const shown = snapshot.marks.slice(0, MAX_MARKS_IN_NOTE).map(describeMark);
  const more = snapshot.marks.length - shown.length;
  const marks = shown.length
    ? `${snapshot.marks.length} mark${snapshot.marks.length === 1 ? "" : "s"}: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}. Mark spots are picture pixels.`
    : "No marks.";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
  return `[Screen sight: the attached picture is the user's window "${title}"${where}${size}. ${marks} Taken ${ageSeconds.toFixed(1)} s before this message.]`;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** The picture as an image attachment through T3's usual inline-image path; null when too big. */
export function snapshotAttachment(
  snapshot: ScreenSightSnapshot,
): UploadChatImageAttachment | null {
  const b64 = snapshot.imageBase64;
  const extension = EXTENSIONS[snapshot.mediaType];
  if (!extension || !b64 || b64.length % 4 !== 0) return null;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const sizeBytes = (b64.length / 4) * 3 - padding;
  // The overlay's 7 MB cap sits under the send-turn image cap (10 MB); keep to the lower one.
  const cap = Math.min(SCREEN_SIGHT_MAX_IMAGE_BYTES, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
  if (sizeBytes <= 0 || sizeBytes > cap) return null;
  const id = snapshot.snapshotId.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 40) || "snapshot";
  return {
    type: "image",
    name: `screen-sight-${id}.${extension}`,
    mimeType: snapshot.mediaType,
    sizeBytes,
    dataUrl: `data:${snapshot.mediaType};base64,${b64}`,
  };
}

/** Spoken when the picture would have gone to a thread that is not Claude. */
export const SCREEN_SIGHT_NOT_CLAUDE_LINE =
  "No picture went to that thread. Screen sight only sends pictures to Claude threads, so ask in a Claude thread.";

const SENT_TO_CLAUDE =
  "It goes with the next job you send to a Claude thread. You never see the picture.";

/** The fast helper's one text line about the screen, or null. Never the picture. */
export function screenSightHelperLine(input: {
  readonly status: ScreenSightStatus | null;
  readonly asked: boolean;
}): string | null {
  const { status, asked } = input;
  if (!status) return null;
  if (asked && !status.screenSightOn) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing English
    return "[Screen sight is off on the screen marker. If the user wants their screen seen, tell them to press Alt+Shift+M or tap the right-edge tab.]";
  }
  if (asked) {
    return `[Screen sight: the user asks you to look at their screen. A picture of their window is taken when you send the job. ${SENT_TO_CLAUDE}]`;
  }
  if (status.pendingCount > 0) {
    const ready = status.helperLine
      ? plainName(status.helperLine, 200)
      : `Screen snapshot ready: ${status.pendingCount} waiting`;
    return `[${ready.replace(/^\[|\]$/g, "")}. ${SENT_TO_CLAUDE}]`;
  }
  return null;
}

export interface ScreenSightTurn {
  readonly environmentId: EnvironmentId;
  readonly input: StartThreadTurnInput;
}

/** Reported once when a window picture is attached to a Claude turn, for the visible pill. */
export interface ScreenSightCaptureEvent {
  readonly snapshotId: string;
  readonly markCount: number;
}

export interface ScreenSightTurnDeps {
  /** The "Screen sight" voice setting. Off means no bridge call at all. */
  readonly enabled: () => boolean;
  readonly bridge: Pick<ScreenSightBridge, "status" | "pull" | "voiceSnap" | "reachable">;
  readonly target: (turn: ScreenSightTurn) => ReturnType<typeof screenSightDestination>;
  readonly now: () => number;
}

/** A spoken ask counts for this long: the helper sends its job a few seconds later. */
const ASK_WINDOW_MS = 30_000;
/** A second job from the same breath never takes a second picture. */
const SAME_BREATH_MS = 8_000;

function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

export function createScreenSightTurns(deps: ScreenSightTurnDeps) {
  let askedAtMs: number | null = null;
  let pictureAtMs: number | null = null;
  let lastCapturedSnapshotId: string | null = null;
  /** One turn at a time, so the first Claude job in a breath is the one that gets the picture. */
  let queue: Promise<unknown> = Promise.resolve();

  const within = (atMs: number | null, windowMs: number) =>
    atMs !== null && deps.now() - atMs <= windowMs;

  const noteAsk = (words: string) => {
    if (asksToSeeScreen(words)) askedAtMs = deps.now();
  };

  /** Did the user ask for a look? `take` uses the ask up, so it captures once. */
  const asked = (text: string, take: boolean) => {
    const hit =
      within(askedAtMs, ASK_WINDOW_MS) ||
      (!within(pictureAtMs, SAME_BREATH_MS) && asksToSeeScreen(text));
    if (hit && take) askedAtMs = null;
    return hit;
  };

  const attach = async <T extends ScreenSightTurn>(
    turn: T,
    notice: (text: string) => void,
    onCaptured: (event: ScreenSightCaptureEvent) => void,
  ): Promise<T> => {
    const { destination, claude } = deps.target(turn);
    const text = turn.input.message.text;
    if (!claude || !destination) {
      const wanted = asked(text, false);
      // Never holds the turn up: only tells the user when the marker is there and has something.
      void deps.bridge.status().then(
        (status) => {
          if (status && (wanted || status.pendingCount > 0)) notice(SCREEN_SIGHT_NOT_CLAUDE_LINE);
        },
        () => {},
      );
      return turn;
    }
    const snap = asked(text, true);
    const picture = snap
      ? await deps.bridge.voiceSnap(destination)
      : await deps.bridge.pull(destination);
    if (snap && picture?.captured === false && picture.reason) notice(picture.reason);
    const snapshot = picture?.snapshot;
    if (!snapshot) return turn;
    const attachment = snapshotAttachment(snapshot);
    if (!attachment) return turn;
    const attachments = [...turn.input.message.attachments, attachment];
    // The turn already at its attachment limits: send it as it was, never a refused turn.
    if (getProviderAttachmentLimitError(attachments)) return turn;
    pictureAtMs = deps.now();
    const repeated =
      snapshot.snapshotId !== "snapshot" && snapshot.snapshotId === lastCapturedSnapshotId;
    if (!repeated) {
      lastCapturedSnapshotId = snapshot.snapshotId;
      try {
        onCaptured({ snapshotId: snapshot.snapshotId, markCount: snapshot.marks.length });
      } catch {
        // UI feedback must never delay or drop an attached turn.
      }
    }
    return {
      ...turn,
      input: {
        ...turn.input,
        message: {
          ...turn.input.message,
          text: `${text}\n\n${screenSightNote(snapshot, deps.now())}`,
          attachments,
        },
      },
    };
  };

  return {
    noteAsk,
    /**
     * The turn with the user's window picture added when Screen sight is on, the target is
     * Claude and the marker has one. Any failure returns the turn exactly as it was.
     */
    withPicture<T extends ScreenSightTurn>(
      turn: T,
      notice: (text: string) => void = () => {},
      onCaptured: (event: ScreenSightCaptureEvent) => void = () => {},
    ): Promise<T> {
      if (!deps.enabled()) return Promise.resolve(turn);
      const run = queue.then(() => attach(turn, notice, onCaptured));
      queue = run.catch(() => undefined);
      return run.catch(() => turn);
    },
    /**
     * The fast helper's text line for this utterance. It waits at most 100 ms on a marker that
     * answered before; otherwise it wakes the marker in the background and returns null at once.
     */
    async helperLine(utterance: string): Promise<string | null> {
      if (!deps.enabled()) return null;
      noteAsk(utterance);
      if (deps.bridge.reachable() !== true) {
        void deps.bridge.status().catch(() => null);
        return null;
      }
      const status = await withTimeout(
        deps.bridge.status().catch(() => null),
        SCREEN_SIGHT_STATUS_TIMEOUT_MS,
      );
      return screenSightHelperLine({ status, asked: asksToSeeScreen(utterance) });
    },
  };
}
