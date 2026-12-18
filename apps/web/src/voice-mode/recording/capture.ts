import type { VoiceModeState, VoiceThreadSession } from "../voiceModeStore";
import type { TraceIds } from "./types";
import type { PlaybackReference, PlaybackScope } from "./playbackReference";
import { DETAIL_LIMIT, type createTimeline } from "./timeline";

type Timeline = ReturnType<typeof createTimeline>;
type Gate = Pick<VoiceModeState, "micTargetKey" | "micMuted" | "pttActive" | "speakerMuted"> & {
  readonly sessions: Readonly<Record<string, Pick<VoiceThreadSession, "joinedAt" | "muted">>>;
  readonly settings: Pick<VoiceModeState["settings"], "captureMode">;
};

export type TracePoint =
  | "speech"
  | "speech-end"
  | "cancel"
  | "held"
  | "joined"
  | "queued"
  | "dispatch"
  | "sent"
  | "failed"
  | "transcript-gap"
  | "first-output"
  | "synthesis"
  | "navigation"
  | "transfer"
  | "receipt"
  | "result"
  | "speech-cancel"
  | "handoff"
  | "helper-rules"
  | "helper-input"
  | "helper-reply"
  | "helper-action"
  | "helper-error"
  | "typed"
  | "window-action"
  | "slow-start"
  | "slow-words"
  | "slow-tool"
  | "slow-error"
  | "slow-finish"
  | `rt-${string}`;

export type Speaker = "helper" | "window" | "thread";
export type VoiceStage = "queued" | "play" | "done" | "stopped" | "failed";

/** Events that belong to the turn being sent: the helper's input, reply and the hand-off. */
const inDispatch = (event: TracePoint) =>
  event === "handoff" ||
  event === "window-action" ||
  event.startsWith("helper-") ||
  event.startsWith("rt-");

export function createCapture(timeline: Timeline, now = () => performance.now()) {
  const calls = new Map<string, { call: number; joinedAt: number }>();
  let nextCall = 0;
  let nextTurn = 0;
  let nextWork = 0;
  const workIds = new WeakMap<object, number>();
  const screens = new Map<string, number>();
  let current = 0;
  let inputOpen = false;
  let outputOpen = false;
  let inputFrom = Infinity;
  let outputFrom = Infinity;
  let accepted = new WeakSet<Float32Array>();
  let outputSeen = false;
  let ambiguous = false;
  let activeKey: string | null = null;
  let lastMode = "";
  let release: WeakSet<Float32Array> | undefined;
  // One turn id from the first voiced sound to the last spoken reply, across the helper, the
  // hand-off and the thread's slow path. Unknown links stay unset: the report shows a gap.
  const turnOf = new WeakMap<object, number>();
  let openTurn = 0;
  let dispatch: { key: string; turn: number } | null = null;
  const handoffTurns = new Map<string, number>();
  const requestTurns = new Map<string, number>();
  let playing: TraceIds = {};

  function turnFor(key: string, event: TracePoint, token?: object, request?: string) {
    if (event === "speech") return (openTurn = ++nextTurn);
    if (event === "speech-end") {
      const turn = openTurn || ++nextTurn;
      openTurn = 0;
      if (token) turnOf.set(token, turn);
      return turn;
    }
    if (event === "speech-cancel") {
      const turn = openTurn;
      openTurn = 0;
      return turn || undefined;
    }
    const known = token ? turnOf.get(token) : undefined;
    if (known) return known;
    if (event.startsWith("slow-")) return handoffTurns.get(key);
    if (!inDispatch(event)) return undefined;
    if (request && requestTurns.has(request)) return requestTurns.get(request);
    return dispatch?.key === key && dispatch.turn ? dispatch.turn : undefined;
  }

  function update(state: Gate, visibleAndLive: boolean, sourceTime: number) {
    for (const [key, entry] of calls) {
      if (state.sessions[key]?.joinedAt !== entry.joinedAt) {
        timeline.event(entry.call, "leave");
        calls.delete(key);
      }
    }
    const key = state.micTargetKey;
    const call = (key && calls.get(key)?.call) || 0;
    const focused = call !== current;
    if (focused) {
      current = call;
      activeKey = call ? key : null;
      timeline.event(call, "focus");
    }
    const permitted = Boolean(
      key &&
      call &&
      visibleAndLive &&
      state.micMuted === false &&
      state.sessions[key]?.muted === false,
    );
    const mode = state.settings.captureMode;
    const input =
      permitted && (mode === "hands-free" || (mode === "push-to-talk" && state.pttActive === true));
    const output =
      permitted &&
      (mode === "hands-free" || mode === "push-to-talk") &&
      state.speakerMuted === false;
    if (focused || input !== inputOpen || mode !== lastMode) {
      release =
        !focused && inputOpen && permitted && mode === "push-to-talk" && lastMode === mode && !input
          ? accepted
          : undefined;
      inputOpen = input;
      accepted = new WeakSet();
      // Skip the crossing prefix plus the resampler's 63-sample filter history.
      inputFrom = input ? sourceTime + 0.012 : Infinity;
      lastMode = mode;
      timeline.event(call, input ? mode : permitted ? "ptt-gap" : "input-gap");
    }
    if (focused || output !== outputOpen) {
      outputOpen = output;
      outputFrom = output ? now() : Infinity;
      outputSeen = false;
      timeline.event(call, output ? "output-enabled" : "output-gap");
    }
    if (!permitted) release = undefined;
    return { remaining: calls.size, input, output, focused };
  }

  return {
    add(key: string, joinedAt: number) {
      if (calls.get(key)?.joinedAt === joinedAt) return;
      calls.set(key, { call: ++nextCall, joinedAt });
      timeline.event(nextCall, "join");
    },
    update,
    canContinue(state: Gate, focused: boolean) {
      if (focused) return true;
      return (
        inputOpen &&
        activeKey !== null &&
        activeKey === state.micTargetKey &&
        state.settings.captureMode === "hands-free" &&
        state.micMuted === false &&
        state.sessions[activeKey]?.muted === false &&
        calls.get(activeKey)?.joinedAt === state.sessions[activeKey]?.joinedAt
      );
    },
    allowsOutput(scope: PlaybackScope) {
      return (
        outputOpen &&
        scope.threadKey === activeKey &&
        calls.get(scope.threadKey)?.joinedAt === scope.joinedAt
      );
    },
    mic(startTime: number, atMs: number, pcm: Float32Array, utteranceKey: string | null) {
      if (!inputOpen) return;
      if (utteranceKey !== null && utteranceKey !== activeKey) {
        if (!ambiguous) timeline.event(current, "utterance-gap");
        ambiguous = true;
        return;
      }
      ambiguous = false;
      const skip = Math.max(0, Math.ceil((inputFrom - startTime) * 16_000));
      if (!Number.isFinite(skip) || skip >= pcm.length) return;
      if (skip) {
        timeline.audio(current, "mic", atMs + skip / 16, pcm.subarray(skip));
      } else if (timeline.audio(current, "mic", atMs, pcm)) accepted.add(pcm);
    },
    output(frame: PlaybackReference) {
      if (
        !outputOpen ||
        frame.threadKey !== activeKey ||
        frame.atMs < outputFrom ||
        frame.joinedAt !== calls.get(frame.threadKey)?.joinedAt
      )
        return;
      if (frame.kind === "gap") {
        timeline.event(current, "gap-" + frame.reason, undefined, playing);
        outputSeen = false;
      } else if (frame.kind === "end") {
        timeline.event(current, frame.interrupted ? "cutoff" : "ended", undefined, playing);
        outputSeen = false;
      } else if (frame.local && timeline.audio(current, "assistant", frame.atMs, frame.pcm)) {
        if (!outputSeen) timeline.event(current, "digital-output", undefined, playing);
        outputSeen = true;
      }
    },
    trace(key: string, event: TracePoint, token?: object, text?: string, request?: string) {
      if (key !== activeKey || !(inputOpen || outputOpen)) {
        // Another call's send: nothing it does may land on this call's turn.
        if (event === "dispatch") dispatch = null;
        return;
      }
      if (token && !workIds.has(token)) workIds.set(token, ++nextWork);
      const turn = turnFor(key, event, token, request);
      if (event === "dispatch") dispatch = { key, turn: turn ?? 0 };
      if ((event === "sent" || event === "cancel" || event === "failed") && dispatch?.key === key)
        dispatch = null;
      if (event === "handoff" && turn) handoffTurns.set(key, turn);
      if (event === "rt-action-submitted" && request && turn) requestTurns.set(request, turn);
      timeline.event(
        current,
        event,
        text,
        {
          ...(turn ? { turn } : {}),
          ...(token ? { work: workIds.get(token)! } : {}),
        },
        DETAIL_LIMIT,
      );
    },
    /** The call whose words are being sent right now, if it is the recorded one. */
    dispatchKey: () => dispatch?.key ?? null,
    /** A clip made of earlier clips keeps the first one's turn; the others are marked joined. */
    link(merged: object, parts: readonly object[]) {
      const turns = parts.flatMap((part) => turnOf.get(part) ?? []);
      if (!turns.length) return;
      turnOf.set(merged, turns[0]!);
      if (!activeKey || !(inputOpen || outputOpen)) return;
      for (const other of turns.slice(1)) {
        if (other !== turns[0]) {
          timeline.event(current, "turn-joined", String(other), { turn: turns[0]! });
        }
      }
    },
    voice(key: string, stage: VoiceStage, entry: object, speaker: Speaker, text?: string) {
      if (key !== activeKey || !(inputOpen || outputOpen)) return;
      if (stage === "queued" && !turnOf.has(entry)) {
        // The helper and the window speak while the turn is being sent; the thread replies later.
        const turn =
          speaker === "thread"
            ? (handoffTurns.get(key) ?? 0)
            : dispatch?.key === key
              ? dispatch.turn
              : 0;
        if (turn) turnOf.set(entry, turn);
      }
      if (!workIds.has(entry)) workIds.set(entry, ++nextWork);
      const turn = turnOf.get(entry);
      const ids: TraceIds = { ...(turn ? { turn } : {}), work: workIds.get(entry)! };
      if (stage === "play") playing = ids;
      else if (playing.work === ids.work) playing = {};
      timeline.event(current, "voice-" + stage, text, ids, DETAIL_LIMIT);
    },
    screen(key: string | null) {
      if (!activeKey || !(inputOpen || outputOpen)) return;
      if (key && !screens.has(key)) screens.set(key, screens.size + 1);
      timeline.event(current, "navigation", undefined, { screen: key ? screens.get(key)! : 0 });
    },
    transcript(key: string, initial: readonly Float32Array[]) {
      if (
        !inputOpen ||
        key !== activeKey ||
        !initial.length ||
        !initial.every((pcm) => accepted.has(pcm))
      ) {
        if (inputOpen && key === activeKey) timeline.event(current, "transcript-gap");
        return;
      }
      const gate = accepted;
      const turn = openTurn || (openTurn = ++nextTurn);
      timeline.event(current, "turn", undefined, { turn });
      return (kind: "partial" | "final", text: string) => {
        if (
          ((gate === accepted && inputOpen) || (kind === "final" && gate === release)) &&
          text.trim()
        ) {
          timeline.event(current, kind, text, { turn });
        }
      };
    },
  };
}
