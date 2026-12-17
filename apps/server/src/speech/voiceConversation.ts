import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  type EnvironmentVoiceConverseRequest,
  type EnvironmentVoiceConverseResult,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ModelSelection,
  ProviderDriverKind,
  resolveTextGenerationSelectionEnabled,
  type ServerProvider,
  type ServerSettings as ServerSettingsShape,
  TextGenerationError,
  type VoiceConverseHelper,
} from "@t3tools/contracts";
import type { VoiceSession } from "@t3tools/provider-core/server/textGeneration";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { SpeechOperationError } from "./SpeechService.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
/** A session's history grows every turn; a fresh one replaces it after this many turns. */
export const VOICE_SESSION_MAX_TURNS = 12;
/** A browser that vanishes never says goodbye; its session ends after this long unused. */
export const VOICE_SESSION_IDLE = Duration.minutes(3);
const MAX_SESSIONS = 4;
/** The call helper starts and steers work, so it runs a stronger model than the fast one. */
export const VOICE_CALL_HELPER_MODEL = "claude-sonnet-5-5";

/**
 * Calls answer on Claude's fast text model (Haiku), or Sonnet for the call helper, when Claude
 * can answer, else on cleanup's model.
 */
export function voiceConversationModelSelection(
  settings: ServerSettingsShape,
  providers: ReadonlyArray<ServerProvider>,
  helper?: VoiceConverseHelper,
): ModelSelection {
  const cleanup = resolveSpeechPostProcessingModelSelection(settings, providers);
  const model =
    helper === "call" ? VOICE_CALL_HELPER_MODEL : DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[CLAUDE];
  if (!model) return cleanup;
  const cleanupDriver =
    settings.providerInstances[cleanup.instanceId]?.driver ??
    providers.find((provider) => provider.instanceId === cleanup.instanceId)?.driver;
  // Cleanup's own Claude instance keeps its sign-in; only the model changes.
  if (cleanupDriver === CLAUDE) return { instanceId: cleanup.instanceId, model };
  const instanceId = defaultInstanceIdForDriver(CLAUDE);
  const claude = providers.find((provider) => provider.instanceId === instanceId);
  return claude?.enabled &&
    isProviderAvailable(claude) &&
    isProviderTextGenerationCapable(claude) &&
    resolveTextGenerationSelectionEnabled(settings, null, instanceId)
    ? { instanceId, model }
    : cleanup;
}

const KNOWN_TAGS = new Set(["handoff", "status", "hold", "silent"]);
const CLOSED_TAG = /\[\s*([a-z][a-z _-]{0,15})\s*\]/gi;
const OPEN_TAG = /\[\s*([a-z][a-z_-]{0,15})(?![a-z_-])/gi;
const tagName = (word: string) => word.toLowerCase().replace(/[\s_-]/g, "");

/**
 * Reads the model's plain-text reply. A known tag acts wherever it stands, in any case or
 * spacing, and is never spoken. Handing off sends the user's words to the thread as today, so
 * anything unclear does that: a reply cut off inside a bracket, or one with nothing to say.
 */
export function parseVoiceReply(
  text: string,
): Pick<EnvironmentVoiceConverseResult, "speech" | "action" | "hold"> {
  const tags = new Set<string>();
  const note = (_match: string, word: string) => {
    if (KNOWN_TAGS.has(tagName(word))) tags.add(tagName(word));
    return " ";
  };
  const closed = text.replace(CLOSED_TAG, note);
  const cutOff = /\[[^\]]*$/.test(closed);
  const words = closed.replace(OPEN_TAG, note).replace(/[[\]]/g, " ").replace(/\s+/g, " ").trim();
  const handoff = tags.has("handoff") || cutOff || (tags.size === 0 && words === "");
  const action = handoff ? "handoff" : tags.has("status") ? "status" : "none";
  const quiet = handoff || tags.has("silent") || tags.has("hold");
  return { speech: quiet ? "" : words, action, hold: !handoff && tags.has("hold") };
}

/** What one turn sends: the call state, then the words in their own block, never as instructions. */
export const voiceTurnMessage = (
  input: Pick<EnvironmentVoiceConverseRequest, "context" | "utterance">,
) => `${input.context}\n\n<utterance>\n${input.utterance}\n</utterance>`;

interface OpenSession {
  readonly key: string;
  readonly modelSelection: ModelSelection;
  readonly scope: Scope.Closeable;
  readonly session: VoiceSession;
  turns: number;
  lastUsedMs: number;
}

/** One turn of a voice call's fast conversation, on one warm model session per call. */
export class VoiceConversation extends Context.Service<
  VoiceConversation,
  {
    readonly converse: (
      input: EnvironmentVoiceConverseRequest,
    ) => Effect.Effect<EnvironmentVoiceConverseResult, SpeechOperationError>;
    /** Instructions open the session early; null closes it. */
    readonly session: (input: {
      readonly sessionId: string;
      readonly instructions: string | null;
      readonly helper?: VoiceConverseHelper;
    }) => Effect.Effect<void, SpeechOperationError>;
  }
>()("t3/speech/voiceConversation") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const layerScope = yield* Effect.scope;
  const sessions = new Map<string, OpenSession>();
  const lock = yield* Semaphore.make(1);
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

  const closeSession = (sessionId: string, open: OpenSession) =>
    Effect.suspend(() => {
      if (sessions.get(sessionId) === open) sessions.delete(sessionId);
      return Scope.close(open.scope, Exit.void);
    });

  const modelFor = Effect.fn("VoiceConversation.modelFor")(function* (
    helper: VoiceConverseHelper | undefined,
  ) {
    const settings = yield* settingsService.getSettings;
    const providers = yield* providerRegistry.getProviders;
    return voiceConversationModelSelection(settings, providers, helper);
  });

  /** The call's session for these instructions, opening one when there is none. */
  const sessionFor = (
    sessionId: string,
    instructions: string,
    helper: VoiceConverseHelper | undefined,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const modelSelection = yield* modelFor(helper);
        const key = `${modelSelection.instanceId}/${modelSelection.model}\n${instructions}`;
        const existing = sessions.get(sessionId);
        if (existing?.key === key) return { open: existing, warm: true };
        if (existing) yield* closeSession(sessionId, existing);
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = [...sessions].toSorted(([, a], [, b]) => a.lastUsedMs - b.lastUsedMs)[0];
          if (oldest) yield* closeSession(oldest[0], oldest[1]);
        }
        const scope = yield* Scope.fork(layerScope);
        const generate = textGeneration.openVoiceSession;
        const session = yield* (
          generate
            ? generate({ instructions, modelSelection, scope })
            : Effect.fail(
                new TextGenerationError({
                  operation: "openVoiceSession",
                  detail: "This server cannot answer in a voice call.",
                }),
              )
        ).pipe(Effect.tapError(() => Scope.close(scope, Exit.void)));
        const open: OpenSession = {
          key,
          modelSelection,
          scope,
          session,
          turns: 0,
          lastUsedMs: yield* nowMs,
        };
        sessions.set(sessionId, open);
        return { open, warm: false };
      }),
    );

  const reply = Effect.fn("VoiceConversation.reply")(function* (
    sessionId: string,
    instructions: string,
    message: string,
    helper: VoiceConverseHelper | undefined,
  ) {
    const first = yield* sessionFor(sessionId, instructions, helper);
    const answered = yield* first.open.session.reply(message).pipe(
      Effect.map((answer) => ({ ...first, answer })),
      // A warm session that died since its last turn gets one fresh start, visible as not warm.
      Effect.catch((error) =>
        first.warm
          ? closeSession(sessionId, first.open).pipe(
              Effect.andThen(sessionFor(sessionId, instructions, helper)),
              Effect.flatMap((fresh) =>
                fresh.open.session
                  .reply(message)
                  .pipe(Effect.map((answer) => ({ ...fresh, answer }))),
              ),
            )
          : closeSession(sessionId, first.open).pipe(Effect.andThen(Effect.fail(error))),
      ),
    );
    const { open } = answered;
    open.turns += 1;
    open.lastUsedMs = yield* nowMs;
    if (open.turns >= VOICE_SESSION_MAX_TURNS) {
      // Replaced in the background, so the next turn still finds a warm session.
      yield* closeSession(sessionId, open).pipe(
        Effect.andThen(sessionFor(sessionId, instructions, helper)),
        Effect.ignore,
        Effect.forkIn(layerScope),
      );
    }
    return answered;
  });

  yield* Effect.gen(function* () {
    const cutoff = (yield* nowMs) - Duration.toMillis(VOICE_SESSION_IDLE);
    for (const [sessionId, open] of sessions) {
      if (open.lastUsedMs < cutoff) yield* closeSession(sessionId, open);
    }
  }).pipe(Effect.repeat(Schedule.spaced(Duration.seconds(30))), Effect.forkScoped);

  return VoiceConversation.of({
    converse: Effect.fn("VoiceConversation.converse")(
      function* (input) {
        const startedAt = yield* nowMs;
        const { open, warm, answer } = yield* reply(
          input.sessionId,
          input.instructions,
          voiceTurnMessage(input),
          input.helper,
        );
        const durationMs = (yield* nowMs) - startedAt;
        // The client reads the call helper's tags, so a later rule change needs no new server.
        const read =
          input.helper === "call"
            ? { speech: "", action: "none" as const, hold: false, text: answer.text }
            : parseVoiceReply(answer.text);
        return {
          ...read,
          usage: answer.usage
            ? { ...answer.usage, model: open.modelSelection.model, durationMs }
            : null,
          warm,
        };
      },
      Effect.mapError((cause) => new SpeechOperationError({ operation: "converse", cause })),
    ),
    session: Effect.fn("VoiceConversation.session")(
      function* ({ sessionId, instructions, helper }) {
        if (instructions !== null) {
          yield* sessionFor(sessionId, instructions, helper);
          return;
        }
        const open = sessions.get(sessionId);
        if (open) yield* closeSession(sessionId, open);
      },
      Effect.mapError((cause) => new SpeechOperationError({ operation: "converse", cause })),
    ),
  });
});

export const layer = Layer.effect(VoiceConversation, make);
