// Fork-only: local RAM record of what each spoken call turn set off, for the Assistant debugger.
// Bounded ring, cleared on demand, never persisted or uploaded. Details are redacted strings only:
// no tokens, keys, raw audio or blobs.
import { mSource as m, msg } from "gt-react";
import { create } from "zustand";

import type { ScreenSightV2DebugResponse } from "../screenSight/screenSightBridge";
import { useVoiceModeStore, type VoiceModeState } from "../voiceModeStore";

export const ASSISTANT_DEBUG_MAX_TURNS = 50;
export const ASSISTANT_DEBUG_MAX_ACTIVATIONS = 250;
const SUMMARY_MAX_CHARS = 200;
const DETAIL_MAX_CHARS = 2_000;

type AssistantActivationKind =
  | "mic_vad"
  | "stt"
  | "local_nav"
  | "screen_sight"
  | "call_helper"
  | "worker"
  | "readout_gate"
  | "second_look"
  | "tts";

type AssistantActivationType = "Agent" | "Local ML" | "Script" | "Gate";

export type AssistantActivationStatus =
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "corrected"
  | "stalled";

type AssistantTurnMode = "hold-release" | "hands-free";

type AssistantDebugSource = "wired" | "passive";

const ASSISTANT_ACTIVATION_DEFAULT_TYPE: Readonly<
  Record<AssistantActivationKind, AssistantActivationType>
> = {
  mic_vad: "Local ML",
  stt: "Local ML",
  local_nav: "Script",
  screen_sight: "Local ML",
  call_helper: "Agent",
  worker: "Agent",
  readout_gate: "Gate",
  second_look: "Agent",
  tts: "Local ML",
};

const TOOL_KINDS: ReadonlySet<AssistantActivationKind> = new Set<AssistantActivationKind>([
  "local_nav",
  "screen_sight",
  "worker",
]);

interface AssistantActivationStage {
  readonly label: string;
  readonly ms: number;
}

export interface AssistantActivation {
  readonly id: string;
  readonly turnId: string;
  readonly kind: AssistantActivationKind;
  readonly type: AssistantActivationType;
  readonly status: AssistantActivationStatus;
  readonly label: string;
  readonly summary: string;
  readonly startedAtMs: number;
  readonly durationMs: number | null;
  readonly input: string | null;
  readonly output: string | null;
  readonly stages: ReadonlyArray<AssistantActivationStage>;
  readonly source: AssistantDebugSource;
}

export interface AssistantTurnLatency {
  readonly wait1SilenceMs: number | null;
  readonly wait2SttMs: number | null;
  readonly wait3ScreenSightMs: number | null;
  readonly wait4HelperMs: number | null;
  readonly wait5TtsMs: number | null;
  /** Sum of the waits that were measured: the silence before the first sound back. */
  readonly deadAirMs: number;
}

export interface AssistantDebugTurn {
  readonly id: string;
  readonly seq: number;
  readonly startedAtMs: number;
  readonly words: string | null;
  readonly callTitle: string | null;
  readonly mode: AssistantTurnMode;
  readonly latency: AssistantTurnLatency | null;
}

type AssistantDebugDetail = string | Readonly<Record<string, unknown>>;

interface RecordAssistantActivationInput {
  /** Pass the id from an earlier call to update that row (e.g. running → done). */
  readonly id?: string;
  readonly turnId?: string;
  readonly kind: AssistantActivationKind;
  readonly type?: AssistantActivationType;
  readonly status: AssistantActivationStatus;
  readonly label?: string;
  readonly summary?: string;
  readonly startedAtMs?: number;
  readonly durationMs?: number | null;
  readonly input?: AssistantDebugDetail | null;
  readonly output?: AssistantDebugDetail | null;
  readonly stages?: ReadonlyArray<AssistantActivationStage>;
  readonly source?: AssistantDebugSource;
}

interface BeginAssistantTurnInput {
  readonly words?: string | null;
  readonly callTitle?: string | null;
  readonly mode?: AssistantTurnMode;
  readonly startedAtMs?: number;
  readonly source?: AssistantDebugSource;
}

interface RecordTurnLatencyInput {
  readonly turnId?: string;
  readonly mode?: AssistantTurnMode;
  readonly words?: string | null;
  readonly wait1SilenceMs?: number | null;
  readonly wait2SttMs?: number | null;
  readonly wait3ScreenSightMs?: number | null;
  readonly wait4HelperMs?: number | null;
  readonly wait5TtsMs?: number | null;
  readonly source?: AssistantDebugSource;
}

interface AssistantDebugState {
  readonly turns: ReadonlyArray<AssistantDebugTurn>;
  readonly activations: ReadonlyArray<AssistantActivation>;
  readonly currentTurnId: string | null;
  /** Kinds (plus "turn" / "latency") real runtime wiring has reported; the passive bridge skips them. */
  readonly wiredKinds: ReadonlySet<string>;
}

const EMPTY_STATE: AssistantDebugState = {
  turns: [],
  activations: [],
  currentTurnId: null,
  wiredKinds: new Set(),
};

export const useAssistantDebugStore = create<AssistantDebugState>(() => EMPTY_STATE);

let nextTurnSeq = 1;
let nextActivationSeq = 1;

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\bBearer\s+[\w.~+/=-]{8,}/gi,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)\b\s*[:=]\s*\S+/gi,
  /\b(?:sk|pk|rk)-[\w-]{12,}/g,
  /\bgh[pousr]_\w{20,}/g,
  /\bAIza[\w-]{20,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
  /\bdata:[^\s;]+;base64,\S+/gi,
  /[A-Za-z0-9+/]{48,}={0,2}/g,
];
const SECRET_KEY = /token|secret|password|passwd|api[_-]?key|authorization|cookie|credential/i;
const BLOB_KEY = /audio|pcm|wav|blob|buffer|samples/i;

/** Masks anything that looks like a key, token or encoded blob, and caps the length. */
function redactDebugText(text: string, maxChars = DETAIL_MAX_CHARS): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[redacted]");
  return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out;
}

function isBinary(value: unknown): boolean {
  return (
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof Blob !== "undefined" && value instanceof Blob)
  );
}

function scrubDetailValue(key: string, value: unknown): unknown {
  if (isBinary(value)) return "[binary dropped]";
  if (typeof value === "string" && (SECRET_KEY.test(key) || BLOB_KEY.test(key))) {
    return "[redacted]";
  }
  return value;
}

function detailText(detail: AssistantDebugDetail | null | undefined): string | null {
  if (detail === null || detail === undefined) return null;
  if (typeof detail === "string") return detail.trim() ? redactDebugText(detail) : null;
  try {
    return redactDebugText(JSON.stringify(detail, (key, value) => scrubDetailValue(key, value), 2));
  } catch {
    return null;
  }
}

function finiteMs(ms: number | null | undefined): number | null {
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
}

function markWired(state: AssistantDebugState, key: string, source: AssistantDebugSource) {
  if (source !== "wired" || state.wiredKinds.has(key)) return state.wiredKinds;
  return new Set([...state.wiredKinds, key]);
}

function capTurns(state: AssistantDebugState): Pick<AssistantDebugState, "turns" | "activations"> {
  if (state.turns.length <= ASSISTANT_DEBUG_MAX_TURNS) {
    return {
      turns: state.turns,
      activations: state.activations.slice(-ASSISTANT_DEBUG_MAX_ACTIVATIONS),
    };
  }
  const turns = state.turns.slice(-ASSISTANT_DEBUG_MAX_TURNS);
  const kept = new Set(turns.map((turn) => turn.id));
  return {
    turns,
    activations: state.activations
      .filter((activation) => kept.has(activation.turnId))
      .slice(-ASSISTANT_DEBUG_MAX_ACTIVATIONS),
  };
}

/** Opens a new spoken turn; later activations without a turnId attach to it. */
export function beginAssistantTurn(input: BeginAssistantTurnInput = {}): string {
  const id = `turn-${nextTurnSeq}`;
  const turn: AssistantDebugTurn = {
    id,
    seq: nextTurnSeq,
    startedAtMs: input.startedAtMs ?? Date.now(),
    words: input.words?.trim() ? redactDebugText(input.words.trim(), SUMMARY_MAX_CHARS) : null,
    callTitle: input.callTitle ?? null,
    mode: input.mode ?? "hands-free",
    latency: null,
  };
  nextTurnSeq += 1;
  useAssistantDebugStore.setState((state) => ({
    ...capTurns({ ...state, turns: [...state.turns, turn] }),
    currentTurnId: id,
    wiredKinds: markWired(state, "turn", input.source ?? "wired"),
  }));
  return id;
}

function patchTurn(turnId: string, patch: (turn: AssistantDebugTurn) => AssistantDebugTurn) {
  useAssistantDebugStore.setState((state) => ({
    turns: state.turns.map((turn) => (turn.id === turnId ? patch(turn) : turn)),
  }));
}

function setAssistantTurnWords(turnId: string, words: string) {
  if (!words.trim()) return;
  patchTurn(turnId, (turn) => ({
    ...turn,
    words: redactDebugText(words.trim(), SUMMARY_MAX_CHARS),
  }));
}

function resolveTurnId(turnId: string | undefined): string {
  if (turnId && useAssistantDebugStore.getState().turns.some((turn) => turn.id === turnId)) {
    return turnId;
  }
  // An implicit turn does not claim "turn" wiring: the passive bridge may still open turns.
  return (
    useAssistantDebugStore.getState().currentTurnId ?? beginAssistantTurn({ source: "passive" })
  );
}

/** Adds one activation row, or updates the row with the same `id`. Returns the row id. */
export function recordAssistantActivation(input: RecordAssistantActivationInput): string {
  const source = input.source ?? "wired";
  const existing = input.id
    ? useAssistantDebugStore.getState().activations.find((row) => row.id === input.id)
    : undefined;
  if (existing) {
    const updated: AssistantActivation = {
      ...existing,
      status: input.status,
      ...(input.type ? { type: input.type } : {}),
      ...(input.label !== undefined ? { label: redactDebugText(input.label, 80) } : {}),
      ...(input.summary !== undefined
        ? { summary: redactDebugText(input.summary, SUMMARY_MAX_CHARS) }
        : {}),
      ...(input.durationMs !== undefined ? { durationMs: finiteMs(input.durationMs) } : {}),
      ...(input.input !== undefined ? { input: detailText(input.input) } : {}),
      ...(input.output !== undefined ? { output: detailText(input.output) } : {}),
      ...(input.stages ? { stages: sanitizeStages(input.stages) } : {}),
    };
    useAssistantDebugStore.setState((state) => ({
      activations: state.activations.map((row) => (row.id === existing.id ? updated : row)),
      wiredKinds: markWired(state, input.kind, source),
    }));
    return existing.id;
  }
  const id = input.id ?? `act-${nextActivationSeq}`;
  nextActivationSeq += 1;
  const row: AssistantActivation = {
    id,
    turnId: resolveTurnId(input.turnId),
    kind: input.kind,
    type: input.type ?? ASSISTANT_ACTIVATION_DEFAULT_TYPE[input.kind],
    status: input.status,
    label: redactDebugText(input.label ?? input.kind, 80),
    summary: redactDebugText(input.summary ?? "", SUMMARY_MAX_CHARS),
    startedAtMs: input.startedAtMs ?? Date.now(),
    durationMs: finiteMs(input.durationMs),
    input: detailText(input.input),
    output: detailText(input.output),
    stages: sanitizeStages(input.stages ?? []),
    source,
  };
  useAssistantDebugStore.setState((state) => ({
    ...capTurns({ ...state, activations: [...state.activations, row] }),
    wiredKinds: markWired(state, input.kind, source),
  }));
  return id;
}

function sanitizeStages(
  stages: ReadonlyArray<AssistantActivationStage>,
): ReadonlyArray<AssistantActivationStage> {
  return stages.slice(0, 12).flatMap((stage) => {
    const ms = finiteMs(stage.ms);
    return ms === null ? [] : [{ label: redactDebugText(stage.label, 60), ms }];
  });
}

function computeDeadAirMs(
  latency: Omit<AssistantTurnLatency, "deadAirMs"> | AssistantTurnLatency,
): number {
  return (
    (latency.wait1SilenceMs ?? 0) +
    (latency.wait2SttMs ?? 0) +
    (latency.wait3ScreenSightMs ?? 0) +
    (latency.wait4HelperMs ?? 0) +
    (latency.wait5TtsMs ?? 0)
  );
}

const EMPTY_LATENCY: AssistantTurnLatency = {
  wait1SilenceMs: null,
  wait2SttMs: null,
  wait3ScreenSightMs: null,
  wait4HelperMs: null,
  wait5TtsMs: null,
  deadAirMs: 0,
};

/** Merges the given waits into a turn's waterfall; waits left out keep their earlier value. */
export function recordTurnLatency(input: RecordTurnLatencyInput): string {
  const source = input.source ?? "wired";
  const turnId = resolveTurnId(input.turnId);
  const pick = (key: keyof Omit<AssistantTurnLatency, "deadAirMs">, prev: AssistantTurnLatency) =>
    input[key] !== undefined ? finiteMs(input[key]) : prev[key];
  patchTurn(turnId, (turn) => {
    const prev = turn.latency ?? EMPTY_LATENCY;
    const waits = {
      wait1SilenceMs: pick("wait1SilenceMs", prev),
      wait2SttMs: pick("wait2SttMs", prev),
      wait3ScreenSightMs: pick("wait3ScreenSightMs", prev),
      wait4HelperMs: pick("wait4HelperMs", prev),
      wait5TtsMs: pick("wait5TtsMs", prev),
    };
    return {
      ...turn,
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.words?.trim()
        ? { words: redactDebugText(input.words.trim(), SUMMARY_MAX_CHARS) }
        : {}),
      latency: { ...waits, deadAirMs: computeDeadAirMs(waits) },
    };
  });
  useAssistantDebugStore.setState((state) => ({
    wiredKinds: markWired(state, "latency", source),
  }));
  return turnId;
}

export function clearAssistantDebug() {
  useAssistantDebugStore.setState({ turns: [], activations: [], currentTurnId: null });
}

interface AssistantDebugCounters {
  readonly toolsFired: number;
  readonly correctedCount: number;
  readonly stallCount: number;
}

export function assistantDebugCounters(
  activations: ReadonlyArray<AssistantActivation>,
): AssistantDebugCounters {
  let toolsFired = 0;
  let correctedCount = 0;
  let stallCount = 0;
  for (const row of activations) {
    if (TOOL_KINDS.has(row.kind)) toolsFired += 1;
    if (row.status === "corrected") correctedCount += 1;
    if (row.status === "stalled") stallCount += 1;
  }
  return { toolsFired, correctedCount, stallCount };
}

export function resetAssistantDebugForTests() {
  stopAssistantDebugBridge();
  nextTurnSeq = 1;
  nextActivationSeq = 1;
  lastScreenSightTriggerKey = null;
  useAssistantDebugStore.setState({ ...EMPTY_STATE, wiredKinds: new Set() });
}

let lastScreenSightTriggerKey: string | null = null;

/** Feeds a Screen Sight v2 debug poll into the open turn: one row per new trigger, plus Wait #3. */
export function recordScreenSightDebugPoll(snapshot: ScreenSightV2DebugResponse) {
  const { trigger } = snapshot;
  if (trigger.lastTriggerTier === "none" || !trigger.lastUtterance) return;
  if (useVoiceModeStore.getState().sessionOrder.length === 0) return;
  const key = `${trigger.lastUtterance.callId}:${trigger.lastUtterance.generation}:${trigger.lastUtterance.revision}:${trigger.lastTriggerTier}`;
  if (key === lastScreenSightTriggerKey) return;
  lastScreenSightTriggerKey = key;
  if (!passiveAllowed("screen_sight")) return;
  const tier0 = finiteMs(trigger.tier0LatencyMs);
  const jev = finiteMs(trigger.lastJevMs);
  const parts = [
    trigger.lastTriggerTier === "tier1_jev" ? m(msg("Tier 1 JEV")) : m(msg("Tier 0")),
    tier0 !== null ? `${trigger.tier0LatencyMs?.toFixed(1)} ms` : null,
    jev !== null ? m(msg`JEV ${{ ms: jev }} ms`) : null,
    snapshot.state === "burst" ? "burst" : null,
  ].filter(Boolean);
  const rowId = recordAssistantActivation({
    kind: "screen_sight",
    status: "done",
    label: m(msg("Screen Sight trigger")),
    summary: parts.join(" · "),
    durationMs: (tier0 ?? 0) + (jev ?? 0),
    input: trigger.lastTriggerReason,
    output: trigger.lastJevScores,
    stages: [
      ...(tier0 !== null ? [{ label: m(msg("Tier 0 local")), ms: tier0 }] : []),
      ...(jev !== null ? [{ label: m(msg("Tier 1 JEV")), ms: jev }] : []),
    ],
    source: "passive",
  });
  const row = useAssistantDebugStore.getState().activations.find((item) => item.id === rowId);
  if (row && passiveAllowed("latency")) {
    recordTurnLatency({
      turnId: row.turnId,
      wait3ScreenSightMs: (tier0 ?? 0) + (jev ?? 0),
      source: "passive",
    });
  }
}

// The passive bridge reads voiceModeStore transitions only; it never writes to it.
// Real runtime wiring (recordAssistantActivation / recordTurnLatency with source "wired") replaces
// each passive kind it reports. Until then Wait #4 here also holds TTS synth time.

interface BridgeTurn {
  readonly turnId: string;
  readonly mode: AssistantTurnMode;
  micRowId: string | null;
  speechStartMs: number;
  speechEndMs: number | null;
  sttRowId: string | null;
  sttStartMs: number | null;
  sttEndMs: number | null;
  ttsRowId: string | null;
  ttsStartMs: number | null;
  replied: boolean;
}

let bridgeUnsubscribe: (() => void) | null = null;

function passiveAllowed(key: string): boolean {
  return !useAssistantDebugStore.getState().wiredKinds.has(key);
}

function callTitleOf(state: VoiceModeState): string | null {
  const key = state.micTargetKey ?? state.sessionOrder[0] ?? null;
  return key ? (state.sessions[key]?.title ?? null) : null;
}

/** Starts the read-only voiceModeStore listener. Idempotent; returns a stop function. */
export function startAssistantDebugBridge(now: () => number = Date.now): () => void {
  if (bridgeUnsubscribe) return stopAssistantDebugBridge;
  let turn: BridgeTurn | null = null;
  let pttReleasedAt: number | null = null;

  const finishLatency = (bridge: BridgeTurn, firstSoundMs: number | null) => {
    if (!passiveAllowed("latency")) return;
    const sttEnd = bridge.sttEndMs;
    const screenMs =
      useAssistantDebugStore.getState().turns.find((row) => row.id === bridge.turnId)?.latency
        ?.wait3ScreenSightMs ?? 0;
    recordTurnLatency({
      turnId: bridge.turnId,
      mode: bridge.mode,
      wait4HelperMs:
        sttEnd !== null && firstSoundMs !== null
          ? Math.max(0, firstSoundMs - sttEnd - screenMs)
          : null,
      source: "passive",
    });
  };

  const onChange = (state: VoiceModeState, prev: VoiceModeState) => {
    if (state.sessionOrder.length === 0) {
      turn = null;
      return;
    }
    const t = now();
    const pushToTalk = state.settings.captureMode === "push-to-talk";

    if (prev.pttActive && !state.pttActive) pttReleasedAt = t;

    if (state.micPhase === "speech-detected" && prev.micPhase !== "speech-detected") {
      const continuing = turn && !turn.replied && turn.sttStartMs === null;
      if (!continuing) {
        if (turn && !turn.replied) finishLatency(turn, null);
        const mode: AssistantTurnMode = pushToTalk ? "hold-release" : "hands-free";
        const turnId = passiveAllowed("turn")
          ? beginAssistantTurn({
              mode,
              callTitle: callTitleOf(state),
              startedAtMs: t,
              source: "passive",
            })
          : (useAssistantDebugStore.getState().currentTurnId ??
            beginAssistantTurn({ mode, startedAtMs: t, source: "passive" }));
        turn = {
          turnId,
          mode,
          micRowId: passiveAllowed("mic_vad")
            ? recordAssistantActivation({
                turnId,
                kind: "mic_vad",
                status: "running",
                label: pushToTalk ? m(msg("Mic · hold to talk")) : m(msg("Mic · voice detected")),
                summary: pushToTalk
                  ? m(msg("Listening while the key is held"))
                  : m(msg("Listening for a pause")),
                startedAtMs: t,
                source: "passive",
              })
            : null,
          speechStartMs: t,
          speechEndMs: null,
          sttRowId: null,
          sttStartMs: null,
          sttEndMs: null,
          ttsRowId: null,
          ttsStartMs: null,
          replied: false,
        };
        pttReleasedAt = null;
      }
    }
    if (!turn) return;
    const bridge = turn;

    if (state.micPhase === "processing" && prev.micPhase !== "processing") {
      const releaseAt = pushToTalk && pttReleasedAt !== null ? pttReleasedAt : null;
      const silenceMs =
        releaseAt !== null ? t - releaseAt : pushToTalk ? 0 : state.settings.silenceMs;
      bridge.speechEndMs = releaseAt ?? t - silenceMs;
      if (bridge.micRowId) {
        recordAssistantActivation({
          id: bridge.micRowId,
          kind: "mic_vad",
          status: "done",
          summary: pushToTalk
            ? m(msg`Key released · ${{ ms: silenceMs }} ms to send`)
            : m(msg`Pause heard · silence wait ${{ ms: silenceMs }} ms (setting)`),
          durationMs: t - bridge.speechStartMs,
          stages: [
            {
              label: m(msg("Speaking")),
              ms: Math.max(0, bridge.speechEndMs - bridge.speechStartMs),
            },
            {
              label: pushToTalk ? m(msg("Release → send")) : m(msg("Silence wait")),
              ms: silenceMs,
            },
          ],
          source: "passive",
        });
      }
      bridge.sttStartMs = t;
      if (passiveAllowed("stt")) {
        bridge.sttRowId = recordAssistantActivation({
          turnId: bridge.turnId,
          kind: "stt",
          status: "running",
          label: m(msg("Speech to text")),
          summary: m(msg("Turning words into text and sending")),
          startedAtMs: t,
          source: "passive",
        });
      }
      if (passiveAllowed("latency")) {
        recordTurnLatency({
          turnId: bridge.turnId,
          mode: bridge.mode,
          wait1SilenceMs: silenceMs,
          source: "passive",
        });
      }
    }

    if (prev.micPhase === "processing" && state.micPhase !== "processing" && bridge.sttStartMs) {
      bridge.sttEndMs = t;
      const words = state.liveTranscript.trim();
      const failed = Boolean(state.micError) && !prev.micError;
      if (words && passiveAllowed("turn")) setAssistantTurnWords(bridge.turnId, words);
      const session = state.micTargetKey ? state.sessions[state.micTargetKey] : undefined;
      if (bridge.sttRowId) {
        recordAssistantActivation({
          id: bridge.sttRowId,
          kind: "stt",
          status: failed ? "failed" : "done",
          summary: failed
            ? (state.micError ?? m(msg("Send failed")))
            : session?.inputRouteLabel
              ? m(msg`Sent · ${{ route: session.inputRouteLabel }}`)
              : m(msg("Sent")),
          durationMs: t - bridge.sttStartMs,
          output: words || null,
          source: "passive",
        });
      }
      if (passiveAllowed("latency")) {
        recordTurnLatency({
          turnId: bridge.turnId,
          wait2SttMs: t - bridge.sttStartMs,
          source: "passive",
        });
      }
      if (session?.wordsHandled?.to === "helper" && passiveAllowed("call_helper")) {
        recordAssistantActivation({
          turnId: bridge.turnId,
          kind: "call_helper",
          status: "done",
          label: m(msg("Call Helper")),
          summary: session.fastUsage
            ? `${session.fastUsage.model} · ${session.fastUsage.coldTurns > 0 ? m(msg("had a cold start")) : m(msg("warm"))}`
            : m(msg("Answered by the call helper")),
          startedAtMs: t,
          source: "passive",
        });
      }
    }

    if (
      state.screenSightCapture &&
      state.screenSightCapture.id !== prev.screenSightCapture?.id &&
      passiveAllowed("screen_sight")
    ) {
      recordAssistantActivation({
        turnId: bridge.turnId,
        kind: "screen_sight",
        status: "done",
        label: m(msg("Screen Sight")),
        summary: m(
          msg`Screen picture attached · ${{ marks: state.screenSightCapture.markCount }} marks`,
        ),
        startedAtMs: t,
        source: "passive",
      });
    }

    const prevCueIds = new Set(prev.helperActionCues.map((cue) => cue.id));
    for (const cue of state.helperActionCues) {
      if (prevCueIds.has(cue.id) || !passiveAllowed("worker")) continue;
      recordAssistantActivation({
        turnId: bridge.turnId,
        kind: "worker",
        status: cue.kind === "queued" ? "waiting" : "done",
        label:
          cue.kind === "started"
            ? m(msg("Started work"))
            : cue.kind === "sent"
              ? m(msg("Sent work"))
              : m(msg("Queued work")),
        summary: cue.title,
        startedAtMs: t,
        source: "passive",
      });
    }

    if (state.speakingThreadKey && !prev.speakingThreadKey && bridge.sttEndMs !== null) {
      if (!bridge.replied) {
        bridge.replied = true;
        finishLatency(bridge, t);
      }
      bridge.ttsStartMs = t;
      if (passiveAllowed("tts")) {
        bridge.ttsRowId = recordAssistantActivation({
          turnId: bridge.turnId,
          kind: "tts",
          status: "running",
          label:
            state.speakingKind === "whisper" ? m(msg("Voice · whisper")) : m(msg("Voice · reply")),
          summary: state.effectiveTtsLabel ?? m(msg("Speaking")),
          startedAtMs: t,
          output: state.speakingCaption,
          source: "passive",
        });
      }
    }
    if (!state.speakingThreadKey && prev.speakingThreadKey && bridge.ttsRowId) {
      recordAssistantActivation({
        id: bridge.ttsRowId,
        kind: "tts",
        status: "done",
        durationMs: bridge.ttsStartMs !== null ? t - bridge.ttsStartMs : null,
        source: "passive",
      });
      bridge.ttsRowId = null;
    }
  };

  bridgeUnsubscribe = useVoiceModeStore.subscribe(onChange);
  return stopAssistantDebugBridge;
}

function stopAssistantDebugBridge() {
  bridgeUnsubscribe?.();
  bridgeUnsubscribe = null;
}
