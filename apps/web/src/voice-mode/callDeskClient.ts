// Fork-only: the Call Desk phone call. Talks to the local Call Desk server (board, tools, history)
// and straight to ElevenLabs over a signed WebSocket. Lives outside React so a call survives
// thread switches.
import { encodeSpeechPcm16 } from "@t3tools/shared/speech";
import { msg } from "gt-react";
import { create } from "zustand";

import { m } from "../i18n/messages";
import { randomUUID } from "../lib/utils";
import { openCallDeskAudio, type CallDeskAudio, type CallDeskAudioInput } from "./callDeskAudio";
import { useVoiceModeStore } from "./voiceModeStore";
import { NEUTRAL_VOICE_TONE, createVoiceToneTracker, quantizeVoiceTone } from "./voiceTone";

export type CallDeskPhase = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error";
export type CallDeskServerStatus = "unknown" | "online" | "offline";

export interface CallDeskCard {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly at: string;
  readonly threadId: string | null;
}

export interface CallDeskLine {
  readonly id: string;
  readonly kind: "user" | "agent" | "tool" | "alert" | "break";
  readonly text: string;
  readonly isError?: boolean;
}

export interface CallDeskState {
  readonly drawerOpen: boolean;
  readonly serverStatus: CallDeskServerStatus;
  readonly callPhase: CallDeskPhase;
  readonly micMuted: boolean;
  readonly speakerMuted: boolean;
  readonly announceFinished: boolean;
  readonly micLevel: number;
  readonly speakerLevel: number;
  /** 0 deep … 1 bright: the caller's voice tone, for the orb's bars. */
  readonly micTone: number;
  /** 0 deep … 1 bright: the desk's voice tone, for the orb's wave. */
  readonly speakerTone: number;
  readonly startedAt: number | null;
  readonly voiceEngine: "local" | "elevenlabs" | null;
  readonly engineState: string | null;
  readonly callCostUsd: number | null;
  readonly creditsRemaining: number | null;
  readonly creditsLimit: number | null;
  readonly watcherOk: boolean;
  readonly watcherText: string;
  readonly board: {
    readonly waiting: ReadonlyArray<CallDeskCard>;
    readonly done: ReadonlyArray<CallDeskCard>;
  };
  readonly transcript: ReadonlyArray<CallDeskLine>;
  readonly error: string | null;
}

interface CallDeskAlert {
  readonly eventId: string;
  readonly lane: "now" | "later";
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly test?: boolean;
}

export interface CallDeskSocket {
  readonly send: (data: string) => void;
  readonly close: () => void;
  readonly bufferedAmount: () => number;
}

export interface CallDeskDrivers {
  readonly baseUrl: string;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly openSocket: (input: {
    readonly url: string;
    readonly onOpen: () => void;
    readonly onMessage: (data: string) => void;
    readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  }) => CallDeskSocket;
  readonly openEvents: (input: {
    readonly url: string;
    readonly onEvent: (name: "hub" | "alert", data: string) => void;
    readonly onError: () => void;
  }) => { readonly close: () => void };
  readonly openAudio: (input: CallDeskAudioInput) => Promise<CallDeskAudio>;
}

export const CALL_DESK_START_COMMAND =
  "node D:/t3code-trial/home/projects/everything-hub/call/server.mjs";

/** Measured on live calls by the Call Desk server's own page. */
const CREDITS_PER_MINUTE = 230;
/** Speak an update only after this much quiet from both sides. */
const QUIET_MS = 2_500;
/** Still no gap: hand the update over as a background note instead. */
const ALERT_WAIT_MS = 30_000;
const THINKING_MS = 10_000;
const CONNECT_TIMEOUT_MS = 15_000;
const CONFIG_REFRESH_MS = 60_000;
/** ElevenLabs settles credits a moment after a call. */
const CREDITS_SETTLE_MS = 4_000;
const TICK_MS = 100;
const TYPING_SIGNAL_MS = 3_000;
const MAX_UNSENT_BYTES = 256_000;
const MAX_LINES = 300;
const ANNOUNCE_KEY = "t3code:call-desk:announce-finished:v1";

const DEFAULT_DRIVERS: CallDeskDrivers = {
  baseUrl: "http://127.0.0.1:8879",
  fetch: (url, init) => globalThis.fetch(url, init),
  openSocket: ({ url, onOpen, onMessage, onClose }) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", onOpen);
    socket.addEventListener("message", (event) => onMessage(String(event.data)));
    socket.addEventListener("close", onClose);
    return {
      send: (data) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data);
      },
      close: () => socket.close(1000),
      bufferedAmount: () => socket.bufferedAmount,
    };
  },
  openEvents: ({ url, onEvent, onError }) => {
    const source = new EventSource(url);
    for (const name of ["hub", "alert"] as const) {
      source.addEventListener(name, (event) => onEvent(name, String(event.data)));
    }
    source.addEventListener("error", onError);
    return { close: () => source.close() };
  },
  openAudio: openCallDeskAudio,
};

let drivers = DEFAULT_DRIVERS;

function readAnnounceFinished(): boolean {
  try {
    return globalThis.localStorage?.getItem(ANNOUNCE_KEY) === "1";
  } catch {
    return false;
  }
}

function initialState(): CallDeskState {
  return {
    drawerOpen: false,
    serverStatus: "unknown",
    callPhase: "idle",
    micMuted: false,
    speakerMuted: false,
    announceFinished: readAnnounceFinished(),
    micLevel: 0,
    speakerLevel: 0,
    micTone: NEUTRAL_VOICE_TONE,
    speakerTone: NEUTRAL_VOICE_TONE,
    startedAt: null,
    voiceEngine: null,
    engineState: null,
    callCostUsd: null,
    creditsRemaining: null,
    creditsLimit: null,
    watcherOk: true,
    watcherText: "",
    board: { waiting: [], done: [] },
    transcript: [],
    error: null,
  };
}

export const useCallDeskStore = create<CallDeskState>(initialState);

function patch(next: Partial<CallDeskState>): void {
  const current = useCallDeskStore.getState();
  const changed = Object.entries(next).some(
    ([key, value]) => current[key as keyof CallDeskState] !== value,
  );
  if (changed) useCallDeskStore.setState(next);
}

export function isCallLive(phase: CallDeskPhase): boolean {
  return phase !== "idle" && phase !== "error";
}

export function creditMinutes(credits: number): number {
  return Math.floor(credits / CREDITS_PER_MINUTE);
}

export function formatCallCost(costUsd: number): string {
  return `$${Math.max(0, costUsd).toFixed(3)}`;
}

// Server requests

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await drivers.fetch(`${drivers.baseUrl}${path}`, init);
  } catch {
    patch({ serverStatus: "offline" });
    throw new Error(m(msg("The Call Desk server isn't running on port 8879.")));
  }
  const body = (await response.json().catch(() => ({}))) as T & { readonly error?: string };
  if (!response.ok) {
    throw new Error(
      body.error || m(msg`The Call Desk server answered ${{ status: response.status }}.`),
    );
  }
  return body;
}

function post<T>(path: string, body: object = {}, init?: RequestInit): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-call-desk": "1" },
    body: JSON.stringify(body),
    ...init,
  });
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface HubSnapshot {
  readonly board: CallDeskState["board"];
  readonly watcher: { readonly ok: boolean; readonly text: string };
}

function applyHub({ board, watcher }: HubSnapshot): void {
  patch({ board, watcherOk: watcher.ok, watcherText: watcher.text, serverStatus: "online" });
}

async function refreshConfig(): Promise<void> {
  try {
    const config = await request<
      HubSnapshot & {
        readonly voice?: string | null;
        readonly engine?: { readonly state?: string | null } | null;
        readonly credits?: { readonly remaining?: number; readonly limit?: number } | null;
      }
    >("/api/config");
    applyHub(config);
    patch({
      voiceEngine: config.voice === "local" ? "local" : config.credits ? "elevenlabs" : null,
      engineState: typeof config.engine?.state === "string" ? config.engine.state : null,
      creditsRemaining: config.credits?.remaining ?? null,
      creditsLimit: config.credits?.limit ?? null,
    });
  } catch {
    // An unreachable server already shows as offline; any other failure keeps the last board.
  }
}

// Live Hub events, connected only while the drawer is open or a call is on

let events: { readonly close: () => void } | null = null;
let configTimer: ReturnType<typeof setInterval> | undefined;

function connectEvents(): void {
  const opened = drivers.openEvents({
    url: `${drivers.baseUrl}/api/events`,
    onEvent: (name, data) => {
      if (events !== opened) return;
      if (name === "hub") applyHub(JSON.parse(data) as HubSnapshot);
      else receiveAlert(JSON.parse(data) as CallDeskAlert);
    },
    onError: () => {
      if (events === opened) patch({ serverStatus: "offline" });
    },
  });
  events = opened;
  void refreshConfig();
  configTimer = setInterval(() => void refreshConfig(), CONFIG_REFRESH_MS);
}

function disconnectEvents(): void {
  clearInterval(configTimer);
  events?.close();
  events = null;
}

useCallDeskStore.subscribe(({ drawerOpen, callPhase }) => {
  const wanted = drawerOpen || callPhase !== "idle";
  if (wanted && !events) connectEvents();
  else if (!wanted && events) disconnectEvents();
});

// Transcript

function addLine(kind: CallDeskLine["kind"], text: string): string {
  const id = randomUUID();
  useCallDeskStore.setState(({ transcript }) => ({
    transcript: [...transcript, { id, kind, text }].slice(-MAX_LINES),
  }));
  return id;
}

function editLine(id: string, change: Partial<CallDeskLine>): void {
  useCallDeskStore.setState(({ transcript }) => ({
    transcript: transcript.map((line) => (line.id === id ? { ...line, ...change } : line)),
  }));
}

// The call

interface HistoryTurn {
  readonly id: string;
  readonly role: "user" | "agent" | "tool" | "alert";
  readonly text: string;
  readonly tool?: string;
}

interface ActiveCall {
  callId: string | null;
  socket: CallDeskSocket | null;
  audio: CallDeskAudio | null;
  ready: boolean;
  runningTools: number;
  thinkingUntil: number;
  callerHeardAt: number;
  deskHeardAt: number;
  alerts: Array<CallDeskAlert & { readonly receivedAt: number }>;
  userUtterances: ReadonlyArray<string>;
  /** Audio events below this id belong to a reply that was interrupted. */
  cutBelow: number;
  audioEventId: number;
  lastReply: { readonly turn: HistoryTurn; readonly lineId: string } | null;
  /** The greeting, saved only once the caller says something. */
  unsavedGreeting: HistoryTurn | null;
  callerSpoke: boolean;
  typingSentAt: number;
  connectTimer: ReturnType<typeof setTimeout> | undefined;
  ticker: ReturnType<typeof setInterval> | undefined;
  readonly releaseVoiceModeMic: () => void;
}

let call: ActiveCall | null = null;

/**
 * Keeps one microphone live at a time. Voice Mode is muted for the call and gets its mic back
 * afterwards; if the user unmutes Voice Mode during the call, the call's mic gives way.
 */
function holdVoiceModeMic(): () => void {
  const wasMuted = useVoiceModeStore.getState().micMuted;
  useVoiceModeStore.getState().setMicMuted(true);
  const unsubscribe = useVoiceModeStore.subscribe((voice) => {
    if (!voice.micMuted && voice.micTargetKey !== null) setMicMuted(true);
  });
  return () => {
    unsubscribe();
    if (!wasMuted) useVoiceModeStore.getState().setMicMuted(false);
  };
}

function setMicMuted(micMuted: boolean): void {
  if (!call) return;
  call.audio?.setMicMuted(micMuted);
  patch({ micMuted, micLevel: 0 });
  if (!micMuted) useVoiceModeStore.getState().setMicMuted(true);
}

function send(target: ActiveCall, message: object): void {
  target.socket?.send(JSON.stringify(message));
}

function saveTurn(target: ActiveCall, turn: HistoryTurn): void {
  if (call !== target) return;
  post("/api/history", { callId: target.callId, ...turn }, { keepalive: true }).catch(() => {
    // Memory is best effort; the call goes on.
  });
}

function syncPhase(target: ActiveCall): void {
  if (call !== target || !target.ready) return;
  const callPhase = target.audio?.isPlaying()
    ? "speaking"
    : target.runningTools > 0 || Date.now() < target.thinkingUntil
      ? "thinking"
      : "listening";
  patch({ callPhase });
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1_024) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 1_024));
  }
  return btoa(binary);
}

export function formatCallDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export async function startCall(): Promise<void> {
  if (call) return;
  const current: ActiveCall = {
    callId: null,
    socket: null,
    audio: null,
    ready: false,
    runningTools: 0,
    thinkingUntil: 0,
    callerHeardAt: 0,
    deskHeardAt: 0,
    alerts: [],
    userUtterances: [],
    cutBelow: 0,
    audioEventId: 0,
    lastReply: null,
    unsavedGreeting: null,
    callerSpoke: false,
    typingSentAt: 0,
    connectTimer: undefined,
    ticker: undefined,
    releaseVoiceModeMic: holdVoiceModeMic(),
  };
  call = current;
  patch({ callPhase: "connecting", error: null, callCostUsd: null });
  const micTone = createVoiceToneTracker((tone) => patch({ micTone: tone }));

  const [audio, session] = await Promise.allSettled([
    drivers.openAudio({
      onChunk: (pcm) => {
        if (call !== current || !current.ready || !current.socket) return;
        if (current.socket.bufferedAmount() > MAX_UNSENT_BYTES) return;
        send(current, { user_audio_chunk: encodeBase64(encodeSpeechPcm16(pcm)) });
      },
      onMicLevel: (level) => {
        if (call !== current || useCallDeskStore.getState().micMuted) return;
        patch({ micLevel: Math.round(level * 50) / 50 });
      },
      onMicTone: (reading) => {
        if (call !== current || useCallDeskStore.getState().micMuted) return;
        micTone.push(reading);
      },
      onMicLost: () => {
        if (call !== current) return;
        patch({ error: m(msg("The microphone was unplugged. Hang up and start again.")) });
      },
    }),
    post<{
      readonly signedUrl: string;
      readonly callId: string;
      readonly dynamicVariables: Readonly<Record<string, string>>;
    }>("/api/session"),
  ]);

  if (audio.status === "fulfilled") current.audio = audio.value;
  // Hung up while connecting.
  if (call !== current) {
    current.audio?.close();
    return;
  }
  if (session.status === "rejected") {
    endCall(errorText(session.reason));
    return;
  }
  if (audio.status === "rejected") {
    endCall(errorText(audio.reason));
    return;
  }

  current.audio?.setMicMuted(useCallDeskStore.getState().micMuted);
  current.callId = session.value.callId;
  current.connectTimer = setTimeout(
    () => endCall(m(msg("Voice engine did not answer. Try again."))),
    CONNECT_TIMEOUT_MS,
  );
  current.socket = drivers.openSocket({
    url: session.value.signedUrl,
    onOpen: () => {
      const acknowledgments = useVoiceModeStore.getState().settings.spokenAcknowledgments;
      send(current, {
        type: "conversation_initiation_client_data",
        dynamic_variables: session.value.dynamicVariables,
        ...(acknowledgments ? {} : { acknowledgments: false }),
      });
    },
    onMessage: (data) => {
      if (call !== current) return;
      receive(current, JSON.parse(data) as ServerMessage);
      syncPhase(current);
    },
    onClose: ({ code, reason }) => {
      if (call !== current) return;
      const clean = code === 1000 && current.ready;
      endCall(
        clean
          ? null
          : m(msg`The call dropped (${{ reason: reason || String(code) }}). Start a new call.`),
      );
    },
  });
}

/** Ends the current call. A `failure` message leaves the `error` phase up until it is dismissed. */
function endCall(failure: string | null): void {
  const ended = call;
  if (!ended) return;
  call = null;
  clearTimeout(ended.connectTimer);
  clearInterval(ended.ticker);
  ended.audio?.close();
  ended.socket?.close();
  ended.releaseVoiceModeMic();

  const { startedAt } = useCallDeskStore.getState();
  if (startedAt !== null) {
    const duration = formatCallDuration(Date.now() - startedAt);
    addLine("break", m(msg`Call ended after ${{ duration }}`));
    setTimeout(() => {
      if (events) void refreshConfig();
    }, CREDITS_SETTLE_MS);
  }
  patch({
    callPhase: failure === null ? "idle" : "error",
    error: failure,
    startedAt: null,
    callCostUsd: null,
    micMuted: false,
    speakerMuted: false,
    micLevel: 0,
    speakerLevel: 0,
    micTone: NEUTRAL_VOICE_TONE,
    speakerTone: NEUTRAL_VOICE_TONE,
  });
}

interface ToolCall {
  readonly tool_name: string;
  readonly tool_call_id: string;
  readonly parameters?: Readonly<Record<string, unknown>> | null;
}

type ServerMessage =
  | {
      readonly type: "conversation_initiation_metadata";
      readonly conversation_initiation_metadata_event?: {
        readonly agent_output_audio_format?: string;
      };
    }
  | { readonly type: "ping"; readonly ping_event: { readonly event_id: number } }
  | {
      readonly type: "audio";
      readonly audio_event?: { readonly audio_base_64?: string; readonly event_id?: number };
    }
  | { readonly type: "interruption"; readonly interruption_event?: { readonly event_id?: number } }
  | { readonly type: "vad_score"; readonly vad_score_event?: { readonly vad_score?: number } }
  | {
      readonly type: "user_transcript";
      readonly user_transcription_event?: { readonly user_transcript?: string };
    }
  | {
      readonly type: "agent_response";
      readonly agent_response_event?: { readonly agent_response?: string };
    }
  | {
      readonly type: "agent_response_correction";
      readonly agent_response_correction_event?: { readonly corrected_agent_response?: string };
    }
  | { readonly type: "client_tool_call"; readonly client_tool_call: ToolCall }
  | {
      readonly type: "usage";
      readonly usage_event?: { readonly cost_usd?: number; readonly seconds?: number };
    }
  | {
      readonly type: "client_error";
      readonly message?: string;
      readonly client_error_event?: { readonly message?: string };
    };

function receive(current: ActiveCall, message: ServerMessage): void {
  switch (message.type) {
    case "conversation_initiation_metadata": {
      const format = message.conversation_initiation_metadata_event?.agent_output_audio_format;
      current.audio?.setOutputRate(Number(/^pcm_(\d+)$/.exec(format ?? "")?.[1]) || 16_000);
      clearTimeout(current.connectTimer);
      current.ready = true;
      current.ticker = setInterval(() => tick(current), TICK_MS);
      patch({
        startedAt: Date.now(),
        ...(useCallDeskStore.getState().voiceEngine === "local" ? { callCostUsd: 0 } : {}),
      });
      addLine("break", m(msg("Call started")));
      return;
    }
    case "ping":
      send(current, { type: "pong", event_id: message.ping_event.event_id });
      return;
    case "audio": {
      const { audio_base_64: audio, event_id: eventId } = message.audio_event ?? {};
      if (!audio || (eventId ?? Number.POSITIVE_INFINITY) < current.cutBelow) return;
      current.audioEventId = eventId ?? 0;
      current.thinkingUntil = 0;
      current.audio?.play(audio);
      return;
    }
    case "interruption":
      current.cutBelow = message.interruption_event?.event_id ?? current.cutBelow;
      current.audio?.flush();
      return;
    case "vad_score":
      if ((message.vad_score_event?.vad_score ?? 0) > 0.5) current.callerHeardAt = Date.now();
      return;
    case "user_transcript": {
      const text = message.user_transcription_event?.user_transcript?.trim();
      if (!text || text === "..." || text.startsWith("[Hub watcher live update")) return;
      callerSaid(current, text);
      return;
    }
    case "agent_response": {
      const text = message.agent_response_event?.agent_response?.trim();
      if (!text) return;
      const turn: HistoryTurn = { id: randomUUID(), role: "agent", text };
      current.lastReply = { turn, lineId: addLine("agent", text) };
      if (current.callerSpoke) saveTurn(current, turn);
      else current.unsavedGreeting = turn;
      return;
    }
    case "agent_response_correction": {
      const text = message.agent_response_correction_event?.corrected_agent_response?.trim();
      if (!current.lastReply || !text) return;
      editLine(current.lastReply.lineId, { text });
      const corrected = { ...current.lastReply.turn, text };
      if (current.unsavedGreeting?.id === corrected.id) current.unsavedGreeting = corrected;
      else saveTurn(current, corrected);
      return;
    }
    case "client_tool_call":
      void runTool(current, message.client_tool_call);
      return;
    case "usage": {
      const cost = message.usage_event?.cost_usd;
      if (typeof cost === "number" && Number.isFinite(cost)) {
        patch({ callCostUsd: cost });
      }
      return;
    }
    case "client_error": {
      const detail = message.client_error_event?.message ?? message.message ?? "";
      patch({ error: m(msg`Voice engine reported a problem: ${{ detail }}`) });
      return;
    }
  }
}

function callerSaid(current: ActiveCall, text: string): void {
  current.callerSpoke = true;
  if (current.unsavedGreeting) saveTurn(current, current.unsavedGreeting);
  current.unsavedGreeting = null;
  current.userUtterances = [...current.userUtterances, text].slice(-8);
  addLine("user", text);
  saveTurn(current, { id: randomUUID(), role: "user", text });
  current.thinkingUntil = Date.now() + THINKING_MS;
}

// Tools

function toolBusyLabel(name: string): string {
  switch (name) {
    case "get_hub_status":
      return m(msg("Checking the Hub board…"));
    case "list_threads":
      return m(msg("Looking through threads…"));
    case "read_thread":
      return m(msg("Reading the thread…"));
    case "send_to_hub":
    case "send_to_thread":
      return m(msg("Sending your message…"));
    case "open_thread_in_t3":
      return m(msg("Opening the thread…"));
    case "organize_thread":
      return m(msg("Asking the hub…"));
    default:
      return m(msg`Running ${{ name }}…`);
  }
}

function toolDoneLabel(
  name: string,
  args: Readonly<Record<string, unknown>>,
  result: Readonly<Record<string, unknown>>,
): string {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const title = text(result.title) || text(result.to) || m(msg("a thread"));
  const message = text(args.message);
  const search = text(args.search);
  switch (name) {
    case "get_hub_status":
      return m(msg("Checked the Hub board"));
    case "list_threads":
      return search ? m(msg`Looked for “${{ search }}” threads`) : m(msg("Looked through threads"));
    case "read_thread":
      return m(msg`Read “${{ title }}”`);
    case "send_to_hub":
      return m(msg`Sent to Everything Hub: ${{ message }}`);
    case "send_to_thread":
      return m(msg`Sent to “${{ title }}”: ${{ message }}`);
    case "open_thread_in_t3":
      return m(msg`Opened “${{ title }}”`);
    case "organize_thread": {
      const action = text(result.action) || text(args.action) || m(msg("update"));
      return m(msg`Asked the hub to ${{ action }} “${{ title }}”`);
    }
    default:
      return name;
  }
}

/** Opens a thread inside this T3 window. Returns false when the window cannot (no environment). */
export type CallDeskThreadOpener = (threadId: string) => boolean;

let threadOpener: CallDeskThreadOpener | null = null;

/** Set by the mounted drawer, so `open_thread_in_t3` navigates in-app instead of via the OS. */
export function registerThreadOpener(open: CallDeskThreadOpener): () => void {
  threadOpener = open;
  return () => {
    if (threadOpener === open) threadOpener = null;
  };
}

function cardTitle(threadId: string): string | null {
  const { waiting, done } = useCallDeskStore.getState().board;
  return [...waiting, ...done].find((card) => card.threadId === threadId)?.title ?? null;
}

/** `open_thread_in_t3` stays in this window when it can; otherwise the server opens a deep link. */
function openInApp(
  name: string,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | null {
  const threadId = args.thread_id;
  if (name !== "open_thread_in_t3" || typeof threadId !== "string" || threadId === "") return null;
  if (!threadOpener?.(threadId)) return null;
  return { opened: true, title: cardTitle(threadId) ?? m(msg("the thread")) };
}

async function runTool(current: ActiveCall, tool: ToolCall): Promise<void> {
  const { tool_name: name, tool_call_id: toolCallId } = tool;
  const args = tool.parameters ?? {};
  const lineId = addLine("tool", toolBusyLabel(name));
  const needsTranscript =
    name === "send_to_hub" || name === "send_to_thread" || name === "organize_thread";
  const transcript = needsTranscript ? current.userUtterances.slice(-4) : [];
  current.runningTools++;
  let reply: { readonly result: string; readonly is_error: boolean };
  try {
    const result =
      openInApp(name, args) ??
      (
        await post<{ readonly result?: Readonly<Record<string, unknown>> }>(
          "/api/tool",
          // The server runs each `callId` only once, so this is the tool call's id, not the phone call's.
          { name, args, callId: toolCallId, ...(transcript.length > 0 ? { transcript } : {}) },
        )
      ).result ??
      {};
    if (call !== current) return;
    const label = toolDoneLabel(name, args, result);
    editLine(lineId, { text: label });
    saveTurn(current, { id: toolCallId, role: "tool", tool: name, text: label });
    reply = { result: JSON.stringify(result), is_error: false };
  } catch (error) {
    if (call !== current) return;
    const reason = errorText(error);
    editLine(lineId, { text: m(msg`That did not work: ${{ reason }}`), isError: true });
    reply = { result: reason, is_error: true };
  } finally {
    current.runningTools--;
  }
  if (call !== current) return;
  current.thinkingUntil = Date.now() + THINKING_MS;
  send(current, { type: "client_tool_result", tool_call_id: toolCallId, ...reply });
  syncPhase(current);
}

// Proactive Hub updates

function receiveAlert(alert: CallDeskAlert): void {
  const wantsFinished = useCallDeskStore.getState().announceFinished || alert.test === true;
  if (alert.lane === "later" && !(alert.kind === "finished" && wantsFinished)) return;
  if (call?.ready) {
    call.alerts.push({ ...alert, receivedAt: Date.now() });
  } else if (alert.test) {
    addLine("alert", m(msg("The test alert arrived. Start a call to hear it spoken.")));
  }
}

const ALERT_KINDS: Readonly<Record<string, string>> = {
  waiting: "Waiting on Daniel",
  needs_input: "Has a question for Daniel",
  finished: "Finished",
  problem: "Problem",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent
  error: "Failed",
  stuck: "Stopped by a usage limit",
};

/** Read by the voice agent and saved to its memory, so it stays English like its prompt. */
function alertText(alert: CallDeskAlert): string {
  return `${ALERT_KINDS[alert.kind] ?? "Update"}: "${alert.title}". ${alert.summary}`.trim();
}

function deliverAlerts(current: ActiveCall): void {
  const oldest = current.alerts[0];
  if (!oldest) return;
  const now = Date.now();
  const quiet =
    !current.audio?.isPlaying() &&
    current.runningTools === 0 &&
    now > current.thinkingUntil &&
    now - current.deskHeardAt > QUIET_MS &&
    now - current.callerHeardAt > QUIET_MS;
  if (!quiet && now - oldest.receivedAt <= ALERT_WAIT_MS) return;

  const batch = current.alerts;
  current.alerts = [];
  const text = batch.map(alertText).join("\n");
  if (quiet) {
    send(current, {
      type: "user_message",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- prompt for the voice agent
      text: `[Hub watcher live update: briefly tell Daniel in 1–2 spoken sentences]: ${text}`,
    });
    current.thinkingUntil = now + THINKING_MS;
  } else {
    send(current, {
      type: "contextual_update",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- prompt for the voice agent
      text: `Hub watcher update. Mention it to Daniel at the next natural pause: ${text}`,
    });
  }
  for (const alert of batch) {
    addLine("alert", alertText(alert));
    if (alert.test) continue;
    saveTurn(current, { id: alert.eventId.slice(-80), role: "alert", text: alertText(alert) });
  }
}

function tick(current: ActiveCall): void {
  const playing = current.audio?.isPlaying() ?? false;
  if (playing) current.deskHeardAt = Date.now();
  deliverAlerts(current);
  const speakerLevel = playing ? Math.round((current.audio?.outputLevel() ?? 0) * 50) / 50 : 0;
  // `outputTone` is refreshed by the `outputLevel` read just above.
  const speakerTone = playing
    ? quantizeVoiceTone(current.audio?.outputTone() ?? NEUTRAL_VOICE_TONE)
    : useCallDeskStore.getState().speakerTone;
  patch({ speakerLevel, speakerTone });
  syncPhase(current);
}

// Actions

export function setDrawerOpen(drawerOpen: boolean): void {
  const dismissesError = !drawerOpen && useCallDeskStore.getState().callPhase === "error";
  patch({ drawerOpen, ...(dismissesError ? { callPhase: "idle", error: null } : {}) });
}

export function hangUp(): void {
  endCall(null);
}

/** Clears the shown problem. A live call goes on; a failed one returns to idle. */
export function dismissCallError(): void {
  patch({ error: null, ...(call ? {} : { callPhase: "idle" }) });
}

export function toggleMicMuted(): void {
  setMicMuted(!useCallDeskStore.getState().micMuted);
}

export function toggleSpeakerMuted(): void {
  if (!call?.audio) return;
  const speakerMuted = !useCallDeskStore.getState().speakerMuted;
  call.audio.setSpeakerMuted(speakerMuted);
  patch({ speakerMuted });
}

export function setAnnounceFinished(announceFinished: boolean): void {
  patch({ announceFinished });
  try {
    globalThis.localStorage?.setItem(ANNOUNCE_KEY, announceFinished ? "1" : "0");
  } catch {
    // Private browsing keeps the choice for this window only.
  }
}

/** A typed note interrupts like talking over the desk: queued and still-arriving audio is dropped. */
export function sendTypedNote(note: string): boolean {
  const text = note.trim();
  if (!text || !call?.ready) return false;
  call.audio?.flush();
  call.cutBelow = call.audioEventId + 1;
  send(call, { type: "user_message", text });
  callerSaid(call, text);
  syncPhase(call);
  return true;
}

/** Tells the voice agent to hold its turn while a note is being typed. */
export function noteTyping(): void {
  if (!call?.ready || Date.now() - call.typingSentAt < TYPING_SIGNAL_MS) return;
  call.typingSentAt = Date.now();
  send(call, { type: "user_activity" });
}

function reportFailure(work: Promise<unknown>): void {
  work.catch((error: unknown) => patch({ error: errorText(error) }));
}

export function sendTestAlert(): void {
  reportFailure(post("/api/test-alert"));
}

/** Opens a card through the server's own T3 link, for when no primary environment is known. */
export function openThreadThroughServer(threadId: string): void {
  reportFailure(post("/api/open-thread", { threadId }));
}

export function retryServer(): void {
  patch({ serverStatus: "unknown" });
  disconnectEvents();
  connectEvents();
}

/** Swaps the outside world for fakes. Disposing hangs up and restores everything. */
export function installCallDeskDrivers(overrides: Partial<CallDeskDrivers>): Disposable {
  const reset = () => {
    endCall(null);
    threadOpener = null;
    useCallDeskStore.setState(initialState());
  };
  reset();
  drivers = { ...DEFAULT_DRIVERS, ...overrides };
  return {
    [Symbol.dispose]() {
      reset();
      drivers = DEFAULT_DRIVERS;
    },
  };
}
