import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { CallDeskSpeaker, type CallDeskAudioInput } from "./callDeskAudio";
import {
  hangUp,
  installCallDeskDrivers,
  registerThreadOpener,
  sendTypedNote,
  setDrawerOpen,
  startCall,
  toggleMicMuted,
  useCallDeskStore,
  type CallDeskDrivers,
} from "./callDeskClient";
import { useVoiceModeStore } from "./voiceModeStore";

const BASE_URL = "http://call-desk.test";
const hub = {
  board: {
    waiting: [{ id: "w1", title: "Icons", note: "Pick one", at: "9:15 PM", threadId: "thread-a" }],
    done: [],
  },
  watcher: { ok: true, text: "The Hub watcher is running." },
};

function setup(options: { readonly offline?: boolean } = {}) {
  vi.useFakeTimers({ now: 1_000_000 });
  useVoiceModeStore.getState().resetAllForTests();
  const requests: Array<{ path: string; headers: unknown; body: Record<string, unknown> }> = [];
  const sent: Array<Record<string, unknown>> = [];
  const played: string[] = [];
  const audio = { playing: false, micMuted: false, flushes: 0, closed: false };
  const eventStreams: Array<{
    closed: boolean;
    emit: (name: "hub" | "alert", data: object) => void;
  }> = [];
  const replies: Record<string, () => Response | Promise<Response>> = {
    "/api/config": () =>
      Response.json({ ...hub, credits: { remaining: 5_060, limit: 10_000 }, memory: [] }),
    "/api/session": () =>
      Response.json({
        signedUrl: "wss://voice.test/signed",
        callId: "phone-call-1",
        dynamicVariables: { opening_line: "Hey Daniel" },
      }),
    "/api/tool": () => Response.json({ ok: true, result: { sent: true, to: "Everything hub" } }),
    "/api/history": () => Response.json({ saved: true }),
  };
  let socket: Parameters<CallDeskDrivers["openSocket"]>[0] | null = null;
  let mic: CallDeskAudioInput | null = null;
  let socketClosed = false;

  const installed = installCallDeskDrivers({
    baseUrl: BASE_URL,
    fetch: async (url, init) => {
      if (options.offline) throw new TypeError("Failed to fetch");
      const path = url.slice(BASE_URL.length);
      requests.push({
        path,
        headers: init?.headers,
        body: init?.body ? JSON.parse(String(init.body)) : {},
      });
      return replies[path]!();
    },
    openSocket: (input) => {
      socket = input;
      return {
        send: (data) => sent.push(JSON.parse(data)),
        close: () => {
          socketClosed = true;
        },
        bufferedAmount: () => 0,
      };
    },
    openEvents: ({ onEvent }) => {
      const stream = {
        closed: false,
        emit: (name: "hub" | "alert", data: object) => onEvent(name, JSON.stringify(data)),
      };
      eventStreams.push(stream);
      return {
        close: () => {
          stream.closed = true;
        },
      };
    },
    openAudio: async (input) => {
      mic = input;
      return {
        play: (base64) => {
          played.push(base64);
          audio.playing = true;
        },
        flush: () => {
          audio.flushes++;
          audio.playing = false;
        },
        setOutputRate: () => {},
        setMicMuted: (muted) => {
          audio.micMuted = muted;
        },
        setSpeakerMuted: () => {},
        isPlaying: () => audio.playing,
        outputLevel: () => 0.5,
        outputTone: () => 0.8,
        close: () => {
          audio.closed = true;
        },
      };
    },
  });

  return {
    requests,
    sent,
    played,
    audio,
    eventStreams,
    replies,
    requestsTo: (path: string) => requests.filter((request) => request.path === path),
    socketUrl: () => socket?.url,
    isSocketClosed: () => socketClosed,
    speakIntoMic: (pcm: Float32Array) => mic!.onChunk(pcm),
    receive: (message: object) => socket!.onMessage(JSON.stringify(message)),
    drop: (code: number, reason = "") => socket!.onClose({ code, reason }),
    async connect() {
      await startCall();
      socket!.onOpen();
      this.receive({
        type: "conversation_initiation_metadata",
        conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_24000" },
      });
    },
    hearUser(text: string) {
      this.receive({
        type: "user_transcript",
        user_transcription_event: { user_transcript: text },
      });
    },
    [Symbol.dispose]() {
      installed[Symbol.dispose]();
      useVoiceModeStore.getState().resetAllForTests();
      vi.useRealTimers();
    },
  };
}

const state = () => useCallDeskStore.getState();
const lines = () => state().transcript.map(({ kind, text }) => `${kind}: ${text}`);

describe("Call Desk client", () => {
  it("opens the signed socket with the server's variables, answers pings and streams the mic", async () => {
    using desk = setup();
    await desk.connect();

    expect(desk.requestsTo("/api/session")[0]?.headers).toMatchObject({ "x-call-desk": "1" });
    expect(desk.socketUrl()).toBe("wss://voice.test/signed");
    expect(desk.sent).toEqual([
      {
        type: "conversation_initiation_client_data",
        dynamic_variables: { opening_line: "Hey Daniel" },
      },
    ]);
    expect(state().callPhase).toBe("listening");

    desk.receive({ type: "ping", ping_event: { event_id: 7 } });
    expect(desk.sent.at(-1)).toEqual({ type: "pong", event_id: 7 });

    desk.speakIntoMic(new Float32Array([0, -1]));
    expect(desk.sent.at(-1)).toEqual({ user_audio_chunk: btoa("\x00\x00\x00\x80") });

    hangUp();
    expect(state().callPhase).toBe("idle");
    expect(desk.audio.closed).toBe(true);
    expect(desk.isSocketClosed()).toBe(true);
  });

  it("flushes playback on an interruption and drops audio still arriving for the cut reply", async () => {
    using desk = setup();
    await desk.connect();
    const audio = (id: number, data: string) =>
      desk.receive({ type: "audio", audio_event: { event_id: id, audio_base_64: data } });

    audio(3, "first");
    expect(state().callPhase).toBe("speaking");
    desk.receive({ type: "interruption", interruption_event: { event_id: 4 } });
    expect(desk.audio.flushes).toBe(1);
    expect(state().callPhase).toBe("listening");

    audio(3, "stale");
    audio(4, "fresh");
    expect(desk.played).toEqual(["first", "fresh"]);

    // A typed note interrupts the same way.
    expect(sendTypedNote("  look at this  ")).toBe(true);
    audio(4, "stale too");
    expect(desk.played).toEqual(["first", "fresh"]);
    expect(desk.sent.at(-1)).toEqual({ type: "user_message", text: "look at this" });
  });

  it("runs a message tool with the caller's last exact words and returns the result", async () => {
    using desk = setup();
    await desk.connect();
    for (const text of [
      "one",
      "two",
      "...",
      "[Hub watcher live update: x",
      "three",
      "four",
      "five",
    ])
      desk.hearUser(text);

    const call = (id: string, name: string) =>
      desk.receive({
        type: "client_tool_call",
        client_tool_call: { tool_name: name, tool_call_id: id, parameters: { message: "Ship it" } },
      });
    call("tool-1", "send_to_hub");
    await vi.waitFor(() =>
      expect(desk.sent.at(-1)).toEqual({
        type: "client_tool_result",
        tool_call_id: "tool-1",
        result: JSON.stringify({ sent: true, to: "Everything hub" }),
        is_error: false,
      }),
    );
    // The server runs each callId once, so reusing the phone call's id would drop later messages.
    expect(desk.requestsTo("/api/tool")[0]?.body).toEqual({
      name: "send_to_hub",
      args: { message: "Ship it" },
      callId: "tool-1",
      transcript: ["two", "three", "four", "five"],
    });

    desk.replies["/api/tool"] = () => Response.json({ error: "T3 is closed" }, { status: 502 });
    call("tool-2", "send_to_thread");
    await vi.waitFor(() =>
      expect(desk.sent.at(-1)).toEqual({
        type: "client_tool_result",
        tool_call_id: "tool-2",
        result: "T3 is closed",
        is_error: true,
      }),
    );
    expect(state().transcript.at(-1)).toMatchObject({ kind: "tool", isError: true });
  });

  it("opens a thread in this window when it can, and asks the server otherwise", async () => {
    using desk = setup();
    await desk.connect();
    const opened: string[] = [];
    const unregister = registerThreadOpener((threadId) => {
      opened.push(threadId);
      return true;
    });
    const open = (id: string, threadId: string) =>
      desk.receive({
        type: "client_tool_call",
        client_tool_call: {
          tool_name: "open_thread_in_t3",
          tool_call_id: id,
          parameters: { thread_id: threadId },
        },
      });

    open("tool-open-1", "thread-a");
    await vi.waitFor(() =>
      expect(desk.sent.at(-1)).toEqual({
        type: "client_tool_result",
        tool_call_id: "tool-open-1",
        result: JSON.stringify({ opened: true, title: "Icons" }),
        is_error: false,
      }),
    );
    expect(opened).toEqual(["thread-a"]);
    expect(desk.requestsTo("/api/tool")).toEqual([]);
    expect(state().transcript.at(-1)).toMatchObject({ kind: "tool", text: "Opened “Icons”" });

    unregister();
    desk.replies["/api/tool"] = () =>
      Response.json({ ok: true, result: { opened: true, title: "Icons" } });
    open("tool-open-2", "thread-a");
    await vi.waitFor(() =>
      expect(desk.sent.at(-1)).toEqual({
        type: "client_tool_result",
        tool_call_id: "tool-open-2",
        result: JSON.stringify({ opened: true, title: "Icons" }),
        is_error: false,
      }),
    );
    expect(desk.requestsTo("/api/tool")).toHaveLength(1);
    expect(opened).toEqual(["thread-a"]);
  });

  it("sends Daniel's recent transcript lines with organize_thread so settle and archive pass the guard", async () => {
    using desk = setup();
    await desk.connect();
    desk.hearUser("This thread is settled. You should settle it.");
    desk.hearUser("Yeah.");
    desk.replies["/api/tool"] = () =>
      Response.json({ ok: true, result: { action: "settle", title: "Icons" } });

    desk.receive({
      type: "client_tool_call",
      client_tool_call: {
        tool_name: "organize_thread",
        tool_call_id: "tool-org-1",
        parameters: { thread_id: "thread-a", action: "settle" },
      },
    });

    await vi.waitFor(() =>
      expect(desk.sent.at(-1)).toEqual({
        type: "client_tool_result",
        tool_call_id: "tool-org-1",
        result: JSON.stringify({ action: "settle", title: "Icons" }),
        is_error: false,
      }),
    );
    expect(desk.requestsTo("/api/tool")[0]?.body).toEqual({
      name: "organize_thread",
      args: { thread_id: "thread-a", action: "settle" },
      callId: "tool-org-1",
      transcript: ["This thread is settled. You should settle it.", "Yeah."],
    });
    expect(state().transcript.at(-1)).toMatchObject({
      kind: "tool",
      text: "Asked the hub to settle “Icons”",
    });
  });

  it("ignores a late tool response after hangUp so nothing leaks to /api/history", async () => {
    using desk = setup();
    await desk.connect();
    let resolveTool!: (response: Response) => void;
    desk.replies["/api/tool"] = () =>
      new Promise<Response>((resolve) => {
        resolveTool = resolve;
      });

    desk.receive({
      type: "client_tool_call",
      client_tool_call: {
        tool_name: "open_thread_in_t3",
        tool_call_id: "tool-late-1",
        parameters: { thread_id: "thread-a" },
      },
    });
    await vi.waitFor(() => expect(desk.requestsTo("/api/tool")).toHaveLength(1));
    const historyBefore = desk.requestsTo("/api/history").length;
    hangUp();
    resolveTool(Response.json({ ok: true, result: { opened: true, title: "Icons" } }));
    await Promise.resolve();
    await Promise.resolve();
    expect(desk.requestsTo("/api/history")).toHaveLength(historyBefore);
  });

  it("connects to the local ws:// voice server, tracks usage cost, and sends acknowledgments: false when off", async () => {
    using desk = setup();
    desk.replies["/api/config"] = () =>
      Response.json({
        board: hub.board,
        watcher: hub.watcher,
        voice: "local",
        engine: { state: "ready" },
      });
    desk.replies["/api/session"] = () =>
      Response.json({
        signedUrl: "ws://127.0.0.1:8880/?session=local-1",
        callId: "local-call-1",
        dynamicVariables: {},
      });
    useVoiceModeStore.getState().updateSettings({ spokenAcknowledgments: false });
    setDrawerOpen(true);
    await vi.waitFor(() => expect(state().voiceEngine).toBe("local"));
    await desk.connect();
    expect(desk.socketUrl()).toBe("ws://127.0.0.1:8880/?session=local-1");
    expect(desk.sent[0]).toEqual({
      type: "conversation_initiation_client_data",
      dynamic_variables: {},
      acknowledgments: false,
    });
    expect(state().callPhase).toBe("listening");
    expect(state().creditsRemaining).toBeNull();
    expect(state().callCostUsd).toBe(0);

    desk.receive({ type: "usage", usage_event: { cost_usd: 0.0042, seconds: 120 } });
    expect(state().callCostUsd).toBe(0.0042);

    hangUp();
    expect(state().callCostUsd).toBeNull();
  });

  it("saves the greeting only once the caller speaks, and replaces a cut-off reply in place", async () => {
    using desk = setup();
    await desk.connect();
    const saved = () => desk.requestsTo("/api/history").map(({ body }) => body);
    desk.receive({
      type: "agent_response",
      agent_response_event: { agent_response: "Hey Daniel, what's up?" },
    });
    desk.receive({
      type: "agent_response_correction",
      agent_response_correction_event: { corrected_agent_response: "Hey Daniel" },
    });
    expect(saved()).toEqual([]);

    desk.hearUser("Check the board");
    expect(saved()).toMatchObject([
      { callId: "phone-call-1", role: "agent", text: "Hey Daniel" },
      { callId: "phone-call-1", role: "user", text: "Check the board" },
    ]);
    expect(lines()).toEqual(["break: Call started", "agent: Hey Daniel", "user: Check the board"]);
  });

  it("holds a Hub alert until both sides are quiet, then falls back to a background note", async () => {
    using desk = setup();
    await desk.connect();
    const alert = (eventId: string) =>
      desk.eventStreams[0]!.emit("alert", {
        eventId,
        lane: "now",
        kind: "waiting",
        title: "Icons",
        summary: "Pick one.",
      });
    const spoken = (type: string) => desk.sent.filter((message) => message.type === type);

    desk.receive({ type: "vad_score", vad_score_event: { vad_score: 0.9 } });
    alert("a1");
    vi.advanceTimersByTime(2_000);
    expect(spoken("user_message")).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(spoken("user_message")).toHaveLength(1);
    expect(spoken("user_message")[0]?.text).toContain('"Icons". Pick one.');

    // The desk never stops talking, so the next one goes in without interrupting it.
    desk.audio.playing = true;
    alert("a2");
    vi.advanceTimersByTime(29_000);
    expect(spoken("contextual_update")).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(spoken("contextual_update")).toHaveLength(1);
    expect(spoken("user_message")).toHaveLength(1);
  });

  it("never leaves two microphones live, and gives Voice Mode its mic back afterwards", async () => {
    using desk = setup();
    const voice = useVoiceModeStore.getState;
    const threadRef = scopeThreadRef("env" as EnvironmentId, "thread-a" as ThreadId);
    voice().joinThread({ threadRef, title: "Icons" });

    const connecting = desk.connect();
    expect(voice().micMuted).toBe(true);
    await connecting;

    voice().setMicMuted(false);
    expect(state().micMuted).toBe(true);
    expect(desk.audio.micMuted).toBe(true);
    toggleMicMuted();
    expect(desk.audio.micMuted).toBe(false);
    expect(voice().micMuted).toBe(true);

    hangUp();
    expect(voice().micMuted).toBe(false);
  });

  it("keeps the event stream only while the drawer is open or a call is on", async () => {
    using desk = setup();
    expect(desk.eventStreams).toEqual([]);
    setDrawerOpen(true);
    desk.eventStreams[0]!.emit("hub", hub);
    expect(state()).toMatchObject({ serverStatus: "online", board: hub.board });

    await desk.connect();
    setDrawerOpen(false);
    expect(desk.eventStreams.map(({ closed }) => closed)).toEqual([false]);
    hangUp();
    expect(desk.eventStreams.map(({ closed }) => closed)).toEqual([true]);
  });

  it("reports an unreachable server without keeping the microphone", async () => {
    using desk = setup({ offline: true });
    await startCall();
    expect(state()).toMatchObject({ serverStatus: "offline", callPhase: "error" });
    expect(desk.audio.closed).toBe(true);
    expect(desk.socketUrl()).toBeUndefined();
    expect(useVoiceModeStore.getState().micMuted).toBe(false);
  });

  it("releases the microphone when the call drops", async () => {
    using desk = setup();
    await desk.connect();
    desk.drop(1006);
    expect(state()).toMatchObject({ callPhase: "error", startedAt: null });
    expect(state().error).toContain("1006");
    expect(desk.audio.closed).toBe(true);
  });

  it("closes the microphone when the user hangs up while the call is still connecting", async () => {
    using desk = setup();
    const connecting = startCall();
    hangUp();
    await connecting;
    expect(desk.audio.closed).toBe(true);
    expect(desk.socketUrl()).toBeUndefined();
    expect(state().callPhase).toBe("idle");
  });
});

describe("CallDeskSpeaker", () => {
  it("schedules chunks back to back and stops them all on flush", () => {
    const sources: Array<{ startedAt: number; stopped: boolean }> = [];
    const context = {
      currentTime: 1,
      destination: {},
      createAnalyser: () => ({ connect: () => {}, fftSize: 0 }),
      createBuffer: (_channels: number, length: number, rate: number) => ({
        duration: length / rate,
        getChannelData: () => new Float32Array(length),
        copyToChannel: () => {},
      }),
      createBufferSource: () => {
        const source = { startedAt: -1, stopped: false };
        sources.push(source);
        return {
          connect: () => {},
          disconnect: () => {},
          addEventListener: () => {},
          start: (at: number) => {
            source.startedAt = at;
          },
          stop: () => {
            source.stopped = true;
          },
        };
      },
    };
    const speaker = new CallDeskSpeaker(
      context as unknown as ConstructorParameters<typeof CallDeskSpeaker>[0],
    );
    speaker.outputRate = 10;
    const halfSecond = btoa("\0".repeat(10));
    speaker.play(halfSecond);
    speaker.play(halfSecond);
    expect(sources).toHaveLength(2);
    expect(sources[1]!.startedAt - sources[0]!.startedAt).toBeCloseTo(0.5);
    expect(speaker.isPlaying()).toBe(true);

    speaker.flush();
    expect(sources.every(({ stopped }) => stopped)).toBe(true);
    expect(speaker.isPlaying()).toBe(false);
  });
});
