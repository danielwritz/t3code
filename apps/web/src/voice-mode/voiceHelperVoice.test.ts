import type { SpeechSynthesisCatalog } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  callVoiceBackend,
  fastHelperBackend,
  pickDistinctVoice,
  type HelperVoiceSources,
  type SystemVoiceInfo,
} from "./voiceHelperVoice";
import type { ResolvedTtsBackend } from "./voiceNarrationQueue";

const ERIC = "cjVigY5qzO86Huf0OWal";
const SARAH = "EXAVITQu4vr4xnSDxMaL";
const ALICE = "Xb7hH8MSUJpSbSDYk0k2";
// An invented cloned voice on the account: never an automatic pick.
const GARDEN_CLONE = "gardenCloneVoice000001";

const backend = (provider: ResolvedTtsBackend["provider"], voice: string, model = "") =>
  ({ provider, prepared: null, model, voice, speed: 1, language: "auto", label: "x" }) as const;

const catalog = (voices: ReadonlyArray<string>): SpeechSynthesisCatalog => ({
  defaultModel: "eleven_v4_turbo",
  apiKeyProvider: null,
  supportsModelSelection: true,
  supportsVoiceSelection: true,
  speedAppliedByProvider: true,
  models: [{ id: "eleven_v4_turbo", name: "v4 Turbo", voices: [...voices] }],
});

const systemVoice = (voiceURI: string, lang: string, isDefault = false): SystemVoiceInfo => ({
  voiceURI,
  name: voiceURI,
  lang,
  default: isDefault,
});

const sources = (input: Partial<HelperVoiceSources> = {}): HelperVoiceSources => ({
  catalogs: {},
  systemVoices: () => [],
  ...input,
});

describe("picking a voice that differs", () => {
  it("prefers the chosen, then the preferred order, then the list, never an avoided one", () => {
    const available = ["lamp", "fern", "willow"];
    expect(pickDistinctVoice({ available, avoid: ["lamp"] })).toBe("fern");
    expect(pickDistinctVoice({ available, avoid: ["lamp"], preferred: ["willow"] })).toBe("willow");
    expect(pickDistinctVoice({ available, avoid: [], preferred: ["moss"], chosen: "lamp" })).toBe(
      "lamp",
    );
    expect(pickDistinctVoice({ available, avoid: ["fern"], chosen: "fern" })).toBe("lamp");
    expect(pickDistinctVoice({ available: ["lamp"], avoid: ["lamp"] })).toBeNull();
  });
});

describe("the fast helper's own voice", () => {
  it("takes ElevenLabs voices from the account's list, Sarah first when it is there", () => {
    const thread = backend("elevenlabs", ERIC, "eleven_v4_turbo");
    const withList = (voices: ReadonlyArray<string>) =>
      fastHelperBackend(thread, "", sources({ catalogs: { elevenlabs: catalog(voices) } })).voice;
    expect(withList([ERIC, ALICE, SARAH])).toBe(SARAH);
    expect(withList([ERIC, GARDEN_CLONE])).toBe(ERIC);
    expect(withList([GARDEN_CLONE, ERIC, SARAH])).toBe(SARAH);
    expect(withList([ERIC])).toBe(ERIC);
    expect(fastHelperBackend(thread, "", sources()).voice).toBe(ERIC);
  });

  it("never uses the thread's Kokoro voice", () => {
    expect(fastHelperBackend(backend("local-kokoro", "am_eric"), "", sources()).voice).toBe(
      "af_heart",
    );
    expect(fastHelperBackend(backend("local-kokoro", "af_heart"), "", sources()).voice).toBe(
      "bf_emma",
    );
    // T3's local voice with none named plays Kokoro's first voice, Heart.
    expect(fastHelperBackend(backend("local", ""), "", sources()).voice).toBe("bf_emma");
    expect(
      fastHelperBackend(backend("local-kokoro", "am_eric"), "bm_george", sources()).voice,
    ).toBe("bm_george");
  });

  it("never uses the first voice a local model plays when the thread names none", () => {
    const lamps: SpeechSynthesisCatalog = {
      ...catalog([]),
      defaultModel: "lamp-model",
      models: [{ id: "lamp-model", name: "Lamp", voices: ["lamp", "fern"] }],
    };
    expect(
      fastHelperBackend(
        backend("local", "", "lamp-model"),
        "",
        sources({ catalogs: { local: lamps } }),
      ).voice,
    ).toBe("fern");
  });

  it("uses a chosen voice only when the engine has it and it is not the thread's", () => {
    const thread = backend("elevenlabs", ERIC, "eleven_v4_turbo");
    const list = sources({ catalogs: { elevenlabs: catalog([ERIC, SARAH, ALICE]) } });
    expect(fastHelperBackend(thread, ALICE, list).voice).toBe(ALICE);
    expect(fastHelperBackend(thread, ERIC, list).voice).toBe(SARAH);
    expect(fastHelperBackend(thread, "af_bella", list).voice).toBe(SARAH);
    // A cloned voice the user picks by hand still works.
    const withClone = sources({ catalogs: { elevenlabs: catalog([ERIC, GARDEN_CLONE, SARAH]) } });
    expect(fastHelperBackend(thread, GARDEN_CLONE, withClone).voice).toBe(GARDEN_CLONE);
  });

  it("picks another system voice in the same language, or keeps the only one", () => {
    const voices = [
      systemVoice("Lamp", "en-US", true),
      systemVoice("Fern", "fr-FR"),
      systemVoice("Willow", "en-GB"),
    ];
    const one = [systemVoice("Lamp", "en-US", true)];
    expect(
      fastHelperBackend(backend("system", ""), "", sources({ systemVoices: () => voices })).voice,
    ).toBe("Willow");
    expect(
      fastHelperBackend(backend("system", ""), "", sources({ systemVoices: () => one })).voice,
    ).toBe("");
  });

  it("changes nothing but the voice", () => {
    const thread = backend("elevenlabs", ERIC, "eleven_v4_turbo");
    const list = sources({ catalogs: { elevenlabs: catalog([ERIC, SARAH]) } });
    expect(fastHelperBackend(thread, "", list)).toEqual({ ...thread, voice: SARAH });
  });
});

describe("each call's own voice", () => {
  const thread = backend("elevenlabs", ERIC, "eleven_v4_turbo");
  const list = sources({
    catalogs: { elevenlabs: catalog([ERIC, GARDEN_CLONE, SARAH, ALICE]) },
  });

  it("takes the next voice in the list for each new call, past voices other calls use", () => {
    const voiceFor = (seq: number, avoid: ReadonlyArray<string> = []) =>
      callVoiceBackend(thread, { seq, avoid }, list).voice?.id;
    // Only ready-made voices: the cloned one is never in line.
    expect([0, 1, 2, 3, 4].map((seq) => voiceFor(seq))).toEqual([ERIC, SARAH, ALICE, ERIC, SARAH]);
    expect(voiceFor(1, [SARAH])).toBe(ALICE);
    // With every voice in use, calls share rather than go silent.
    expect(voiceFor(1, [ERIC, SARAH, ALICE])).toBe(SARAH);
  });

  it("keeps the default voice when fewer than two ready-made voices are left", () => {
    const one = sources({ catalogs: { elevenlabs: catalog([ERIC, GARDEN_CLONE]) } });
    expect(callVoiceBackend(thread, { seq: 1, avoid: [] }, one)).toEqual({
      backend: thread,
      voice: null,
    });
  });

  it("keeps its voice for the whole call, and picks again only on another engine", () => {
    const kept = { engine: "elevenlabs:eleven_v4_turbo", id: ALICE };
    expect(callVoiceBackend(thread, { seq: 0, voice: kept, avoid: [ALICE] }, list).voice).toEqual(
      kept,
    );
    const kokoro = callVoiceBackend(
      backend("local-kokoro", ""),
      { seq: 1, voice: kept, avoid: [] },
      list,
    );
    expect(kokoro.voice).toEqual({ engine: "kokoro", id: "af_heart" });
  });

  it("speaks as before with no voice list", () => {
    expect(callVoiceBackend(thread, { seq: 3, avoid: [] }, sources())).toEqual({
      backend: thread,
      voice: null,
    });
  });
});
