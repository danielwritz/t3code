// Fork-only (#43): the fast helper speaks in its own voice, so the ear can tell it from the thread.
import type { SpeechSynthesisCatalog } from "@t3tools/contracts";

import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES, isKokoroVoiceId } from "./localKokoroTts";
import type { ResolvedTtsBackend } from "./voiceNarrationQueue";

/** Preferred order only; a voice is used when the provider's own list has it. */
const PREFERRED_HELPER_VOICES = {
  // ElevenLabs premade Sarah, Alice and George; the thread's default is Eric.
  elevenlabs: ["EXAVITQu4vr4xnSDxMaL", "Xb7hH8MSUJpSbSDYk0k2", "JBFqnCBsd6RMkjVDRZzb"],
  kokoro: ["af_heart", "bf_emma", "am_michael"],
} as const;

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

/**
 * The thread's backend with the helper's voice, taken from the provider's own list. With no list,
 * or no other voice in it, the helper keeps the thread's voice and only the screen tells them apart.
 */
export function fastHelperBackend(
  thread: ResolvedTtsBackend,
  chosen: string,
  sources: HelperVoiceSources,
): ResolvedTtsBackend {
  const withVoice = (voice: string | null) => (voice ? { ...thread, voice } : thread);

  if (takesKokoroVoices(thread)) {
    return withVoice(
      pickDistinctVoice({
        available: KOKORO_VOICES.map((voice) => voice.id),
        avoid: [spokenVoice(thread, sources) || DEFAULT_KOKORO_VOICE],
        preferred: PREFERRED_HELPER_VOICES.kokoro,
        ...(isKokoroVoiceId(chosen) ? { chosen } : {}),
      }),
    );
  }
  if (thread.provider === "elevenlabs" || thread.provider === "local") {
    const available = catalogVoices(sources.catalogs[thread.provider], thread.model);
    if (!available) return thread;
    return withVoice(
      pickDistinctVoice({
        available,
        avoid: [spokenVoice(thread, sources)],
        ...(thread.provider === "elevenlabs"
          ? { preferred: PREFERRED_HELPER_VOICES.elevenlabs }
          : {}),
        chosen,
      }),
    );
  }
  const voices = sources.systemVoices();
  const threadVoice =
    voices.find((v) => v.voiceURI === thread.voice || v.name === thread.voice) ??
    voices.find((v) => v.default) ??
    voices[0];
  if (!threadVoice) return thread;
  const language = threadVoice.lang.slice(0, 2).toLowerCase();
  return withVoice(
    pickDistinctVoice({
      available: voices
        .filter((v) => v.lang.slice(0, 2).toLowerCase() === language)
        .map((v) => v.voiceURI),
      avoid: [threadVoice.voiceURI],
      chosen,
    }),
  );
}
