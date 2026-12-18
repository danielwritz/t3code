// Fork-only: Screen sight wired to the real app: the voice setting, the thread's provider, the
// local screen-marker bridge, and one short spoken line on the call when a picture cannot go.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentVoiceConverseRequest } from "@t3tools/contracts";

import { readThreadShell } from "../../state/entities";
import { readEnvironmentProviders } from "../../state/environments";
import { useVoiceModeStore } from "../voiceModeStore";
import { voiceNarrationQueue } from "../voiceNarrationQueue";
import { createScreenSightBridge } from "./screenSightBridge";
import {
  createScreenSightTurns,
  screenSightDestination,
  type ScreenSightTurn,
} from "./screenSightTurn";

const turns = createScreenSightTurns({
  enabled: () => useVoiceModeStore.getState().settings.screenSight,
  bridge: createScreenSightBridge(),
  target: ({ environmentId, input }) =>
    screenSightDestination(
      input.modelSelection ??
        readThreadShell(scopeThreadRef(environmentId, input.threadId))?.modelSelection,
      readEnvironmentProviders(environmentId),
    ),
  now: () => Date.now(),
});

/** One short line on the call that sent the turn, or on the call for that thread. */
function speakOnCall(callId: string | undefined, turn: ScreenSightTurn, text: string) {
  const { sessions } = useVoiceModeStore.getState();
  const key =
    (callId && sessions[callId] ? callId : undefined) ??
    Object.keys(sessions).find((k) => {
      const ref = sessions[k]?.threadRef;
      return ref?.environmentId === turn.environmentId && ref.threadId === turn.input.threadId;
    });
  const session = key ? sessions[key] : undefined;
  if (!key || !session) return;
  voiceNarrationQueue.enqueue({
    threadKey: key,
    threadTitle: session.title,
    environmentId: session.threadRef.environmentId,
    text,
    priority: "high",
    announceSpeaker: false,
    speaker: "window",
  });
}

/** A voice turn with the user's window picture added when it may go. Never throws. */
export function withScreenSight<T extends ScreenSightTurn>(
  turn: T,
  callId?: string,
  skip = false,
): Promise<T> {
  if (skip) return Promise.resolve(turn);
  return turns.withPicture(
    turn,
    (text) => speakOnCall(callId, turn, text),
    (captured) => useVoiceModeStore.getState().recordScreenSightCapture(captured),
  );
}

/** Voice dispatch's `startTurn`, with Screen sight in front of it. */
export function withScreenSightStartTurn<T extends ScreenSightTurn, R>(
  startTurn: (input: T, fallbackMessage: string) => Promise<R>,
) {
  return async (input: T, fallbackMessage: string): Promise<R> =>
    startTurn(await withScreenSight(input), fallbackMessage);
}

const CONTEXT_LIMIT = 20_000;

/** The fast helper's model call, with one text line about the screen when there is one. */
export function withScreenSightConverse<R>(
  converse: (
    environmentId: string,
    payload: EnvironmentVoiceConverseRequest,
    signal: AbortSignal,
  ) => Promise<R>,
) {
  return async (
    environmentId: string,
    payload: EnvironmentVoiceConverseRequest,
    signal: AbortSignal,
  ): Promise<R> => {
    if (payload.helper !== "call") {
      turns.noteAsk(payload.utterance);
      return converse(environmentId, payload, signal);
    }
    const line = await turns.helperLine(payload.utterance);
    const fits = line !== null && payload.context.length + line.length + 2 <= CONTEXT_LIMIT;
    return converse(
      environmentId,
      fits ? { ...payload, context: `${payload.context}\n\n${line}` } : payload,
      signal,
    );
  };
}
