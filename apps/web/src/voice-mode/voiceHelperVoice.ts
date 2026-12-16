// Fork-only: each call, and the fast helper on it, speaks in a voice of its own.
import type { SpeechSynthesisCatalog } from "@t3tools/contracts";

import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "./localKokoroTts";
import type { ResolvedTtsBackend } from "./voiceNarrationQueue";

/** Preferred order only; a voice is used when the provider's own list has it. */
const PREFERRED_HELPER_VOICES = {
  // ElevenLabs premade Sarah, Alice and George; the thread's default is Eric.
  elevenlabs: ["EXAVITQu4vr4xnSDxMaL", "Xb7hH8MSUJpSbSDYk0k2", "JBFqnCBsd6RMkjVDRZzb"],
  kokoro: ["af_heart", "bf_emma", "am_michael"],
} as const;

/**
 * ElevenLabs' ready-made voices. The app's list does not say which voices are cloned, so automatic
 * picks use only these, when the account has them; a voice picked by hand can be any.
 */
const STANDARD_ELEVENLABS_VOICES: ReadonlySet<string> = new Set(
  Object.values({
    aria: "9BWtsMINqrJLrRacOk9x",
    roger: "CwhRBWXzGAHq8TQ4Fs17",
    sarah: "EXAVITQu4vr4xnSDxMaL",
    laura: "FGY2WhTYpPnrIDTdsKH5",
    charlie: "IKne3meq5aSn9XLyUdCD",
    george: "JBFqnCBsd6RMkjVDRZzb",
    callum: "N2lVS1w4EtoT3dr4eOWO",
    river: "SAz9YHcvj6GT2YYXdXww",
    liam: "TX3LPaxmHKxFdv7VOQHJ",
    charlotte: "XB0fDUnXU5powFXDhCwa",
    alice: "Xb7hH8MSUJpSbSDYk0k2",
    matilda: "XrExE9yKIg1WjnnlVkGX",
    will: "bIHbv24MWmeRgasZH58o",
    jessica: "cgSgspJ2msm6clMCkdW9",
    eric: "cjVigY5qzO86Huf0OWal",
    chris: "iP95p4xoKVk53GoZ742B",
    brian: "nPczCjzI2devNBz1zQrb",
    lily: "pFZP5JQG7iQjIQuC4Bku",
    bill: "pqHfZKP75CvOlQylNhV4",
  }),
);

/**
 * A voice from `available` that is none of `avoid`: the chosen one, then the preferred ones in
 * order, then the list's own order. Null when every available voice is avoided.
 */
export function pickDistinctVoice(input: {
  readonly available: ReadonlyArray<string>;
  readonly avoid: ReadonlyArray<string>;
  readonly preferred?: ReadonlyArray<string>;
  readonly chosen?: string;
}): string | null {
  const usable = (voice: string | undefined): voice is string =>
    !!voice && input.available.includes(voice) && !input.avoid.includes(voice);
  return (
    [input.chosen, ...(input.preferred ?? []), ...input.available].find((voice) => usable(voice)) ??
    null
  );
}

export interface SystemVoiceInfo {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly default: boolean;
}

export interface HelperVoiceSources {
  readonly catalogs: Partial<Record<"local" | "elevenlabs", SpeechSynthesisCatalog>>;
  readonly systemVoices: () => ReadonlyArray<SystemVoiceInfo>;
}

const takesKokoroVoices = (backend: ResolvedTtsBackend) =>
  backend.provider === "local-kokoro" ||
  (backend.provider === "local" && (!backend.model || backend.model.includes("kokoro")));

/** The voices this engine offers for the backend's model, or null when the app has no list. */
function catalogVoices(
  catalog: SpeechSynthesisCatalog | undefined,
  model: string,
): ReadonlyArray<string> | null {
  if (!catalog) return null;
  const entry =
    catalog.models.find((candidate) => candidate.id === model) ??
    catalog.models.find((candidate) => candidate.id === catalog.defaultModel);
  return entry ? entry.voices : null;
}

// T3's own voice server plays a model's first voice when none is named; Kokoro's is Heart.
const LOCAL_KOKORO_FIRST_VOICE = "af_heart";

/** The voice the thread really speaks in. */
function spokenVoice(thread: ResolvedTtsBackend, sources: HelperVoiceSources): string {
  if (thread.voice || thread.provider !== "local") return thread.voice;
  return (
    catalogVoices(sources.catalogs.local, thread.model)?.[0] ??
    (takesKokoroVoices(thread) ? LOCAL_KOKORO_FIRST_VOICE : "")
  );
}

/** The voices the backend's engine offers, and the one it would use now. Null with no list. */
function voiceChoices(
  backend: ResolvedTtsBackend,
  sources: HelperVoiceSources,
): {
  readonly engine: string;
  /** What an automatic pick may use. */
  readonly available: ReadonlyArray<string>;
  /** Everything the engine offers, for a voice picked by hand. */
  readonly all: ReadonlyArray<string>;
  readonly current: string;
} | null {
  if (takesKokoroVoices(backend)) {
    return {
      engine: "kokoro",
      available: KOKORO_VOICES.map((voice) => voice.id),
      all: KOKORO_VOICES.map((voice) => voice.id),
      current: spokenVoice(backend, sources) || DEFAULT_KOKORO_VOICE,
    };
  }
  if (backend.provider === "elevenlabs" || backend.provider === "local") {
    const all = catalogVoices(sources.catalogs[backend.provider], backend.model);
    if (!all) return null;
    return {
      engine: `${backend.provider}:${backend.model}`,
      available:
        backend.provider === "elevenlabs"
          ? all.filter((voice) => STANDARD_ELEVENLABS_VOICES.has(voice))
          : all,
      all,
      current: spokenVoice(backend, sources),
    };
  }
  const voices = sources.systemVoices();
  const current =
    voices.find((v) => v.voiceURI === backend.voice || v.name === backend.voice) ??
    voices.find((v) => v.default) ??
    voices[0];
  if (!current) return null;
  const language = current.lang.slice(0, 2).toLowerCase();
  const available = voices
    .filter((v) => v.lang.slice(0, 2).toLowerCase() === language)
    .map((v) => v.voiceURI);
  return { engine: `system:${language}`, available, all: available, current: current.voiceURI };
}

/**
 * The thread's backend with the helper's voice, taken from the provider's own list. With no list,
 * or no other voice in it, the helper keeps the thread's voice and only the screen tells them apart.
 */
export function fastHelperBackend(
  thread: ResolvedTtsBackend,
  chosen: string,
  sources: HelperVoiceSources,
): ResolvedTtsBackend {
  const choices = voiceChoices(thread, sources);
  if (!choices) return thread;
  if (chosen && chosen !== choices.current && choices.all.includes(chosen)) {
    return { ...thread, voice: chosen };
  }
  const voice = pickDistinctVoice({
    available: choices.available,
    avoid: [choices.current],
    preferred:
      choices.engine === "kokoro"
        ? PREFERRED_HELPER_VOICES.kokoro
        : thread.provider === "elevenlabs"
          ? PREFERRED_HELPER_VOICES.elevenlabs
          : [],
  });
  return voice ? { ...thread, voice } : thread;
}

/** A call's automatic voice, tied to the engine it came from. */
export interface CallVoice {
  readonly engine: string;
  readonly id: string;
}

/**
 * The thread's backend with the call's own automatic voice: the one it already has on this engine,
 * else the next voice in the provider's list from the call's place in line that no other open call
 * uses. With fewer than two voices to choose from, the call speaks as before.
 */
export function callVoiceBackend(
  thread: ResolvedTtsBackend,
  call: { readonly seq: number; readonly voice?: CallVoice; readonly avoid: ReadonlyArray<string> },
  sources: HelperVoiceSources,
): { readonly backend: ResolvedTtsBackend; readonly voice: CallVoice | null } {
  const choices = voiceChoices(thread, sources);
  if (!choices || choices.available.length < 2) return { backend: thread, voice: null };
  const kept =
    call.voice?.engine === choices.engine && choices.available.includes(call.voice.id)
      ? call.voice.id
      : null;
  const from = call.seq % choices.available.length;
  const inLine = [...choices.available.slice(from), ...choices.available.slice(0, from)];
  const id = kept ?? pickDistinctVoice({ available: inLine, avoid: call.avoid }) ?? inLine[0]!;
  return { backend: { ...thread, voice: id }, voice: { engine: choices.engine, id } };
}
