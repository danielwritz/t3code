import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  encodePcmFloat32ToWavBytes,
  resolveThreadAudioCapability,
  VOICE_WAV_SAMPLE_RATE,
} from "./voiceDirectAudio";

function makeModel(input: {
  readonly slug: string;
  readonly name: string;
  readonly supportsAudioInput?: boolean;
}): ServerProvider["models"][number] {
  return {
    slug: input.slug,
    name: input.name,
    isCustom: false,
    ...(input.supportsAudioInput !== undefined
      ? { supportsAudioInput: input.supportsAudioInput }
      : {}),
    capabilities: null,
  };
}

function makeProvider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: "codex" as ServerProvider["instanceId"],
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-14T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("resolveThreadAudioCapability", () => {
  const providers: ReadonlyArray<ServerProvider> = [
    makeProvider({
      instanceId: "codex" as ServerProvider["instanceId"],
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      models: [
        makeModel({ slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", supportsAudioInput: true }),
        makeModel({ slug: "gpt-6.2-sol", name: "GPT-6.2 Sol" }),
      ],
    }),
    makeProvider({
      instanceId: "antigravity" as ServerProvider["instanceId"],
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      models: [
        makeModel({ slug: "gemini-4-neon", name: "Gemini 4 Neon" }),
        makeModel({ slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }),
        makeModel({ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }),
      ],
    }),
    makeProvider({
      instanceId: "claudeAgent" as ServerProvider["instanceId"],
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      models: [makeModel({ slug: "claude-opus-5-5", name: "Claude Opus 5.5" })],
    }),
  ];

  it("detects Codex GPT-6.3 Astra native audio input", () => {
    const cap = resolveThreadAudioCapability({
      modelSelection: { instanceId: "codex", model: "gpt-6.3-astra" } as never,
      providers,
    });
    expect(cap.supported).toBe(true);
    expect(cap.providerLabel).toBe("Astra direct audio");
  });

  it("detects Antigravity Gemini 4 Neon and Hydrogen native audio input", () => {
    const neon = resolveThreadAudioCapability({
      modelSelection: { instanceId: "antigravity", model: "gemini-4-neon" } as never,
      providers,
    });
    expect(neon.supported).toBe(true);
    expect(neon.providerLabel).toBe("Neon direct audio");

    const hydrogen = resolveThreadAudioCapability({
      modelSelection: { instanceId: "antigravity", model: "gemini-4-hydrogen" } as never,
      providers,
    });
    expect(hydrogen.supported).toBe(true);
    expect(hydrogen.providerLabel).toBe("Hydrogen direct audio");
  });

  it("marks Claude models and non-audio Codex models as text-only (STT route)", () => {
    const claude = resolveThreadAudioCapability({
      modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" } as never,
      providers,
    });
    expect(claude.supported).toBe(false);

    const claudeViaAg = resolveThreadAudioCapability({
      modelSelection: { instanceId: "antigravity", model: "claude-opus-5-5" } as never,
      providers,
    });
    expect(claudeViaAg.supported).toBe(false);

    const sol = resolveThreadAudioCapability({
      modelSelection: { instanceId: "codex", model: "gpt-6.2-sol" } as never,
      providers,
    });
    expect(sol.supported).toBe(false);
  });
});

describe("encodePcmFloat32ToWavBytes", () => {
  it("writes a valid 16 kHz mono PCM16 RIFF/WAVE header compatible with CodexAudio", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const bytes = encodePcmFloat32ToWavBytes(samples, VOICE_WAV_SAMPLE_RATE);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    expect(bytes.byteLength).toBe(44 + samples.length * 2);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(bytes.byteLength - 8);
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WAVE");
    expect(String.fromCharCode(...bytes.slice(12, 16))).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(String.fromCharCode(...bytes.slice(36, 40))).toBe("data");
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(16_384);
    expect(view.getInt16(50, true)).toBe(32_767);
    expect(view.getInt16(52, true)).toBe(-32_768);
  });

  it("resamples 48 kHz input cleanly down to 16 kHz WAV", () => {
    const samples48k = new Float32Array(4_800).fill(0.25);
    const bytes = encodePcmFloat32ToWavBytes(samples48k, 48_000);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(bytes.byteLength).toBeGreaterThan(44 + 1_500 * 2);
    expect(bytes.byteLength).toBeLessThan(44 + 1_700 * 2);
  });
});
