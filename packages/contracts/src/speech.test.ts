import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { EnvironmentSpeechModel, EnvironmentVoiceConverseRequest } from "./speech.ts";

it("bounds optional Call Helper frames on the wire", () => {
  const accepts = Schema.is(EnvironmentVoiceConverseRequest);
  const turn = { sessionId: "porch", instructions: "", context: "", utterance: "Porch Lamp" };
  const frame = { mimeType: "image/jpeg", dataBase64: "/9j/2Q==" };
  expect(accepts(turn)).toBe(true);
  expect(accepts({ ...turn, images: [frame, frame] })).toBe(true);
  for (const images of [
    [frame, frame, frame],
    [{ ...frame, mimeType: "image/svg+xml" }],
    [{ ...frame, dataBase64: "A".repeat(333_337) }],
    [{ ...frame, label: "a".repeat(65) }],
  ]) {
    expect(accepts({ ...turn, images })).toBe(false);
  }
});

const decodeModel = Schema.decodeUnknownSync(EnvironmentSpeechModel);
const encodeModel = Schema.encodeSync(EnvironmentSpeechModel);

it.each([
  { wire: { secondsPer30s: 2.1, cpuSecondsPer30s: 5 }, expected: { cpu: 5, accelerated: 2.1 } },
])("keeps speech benchmark $wire compatible with old and new clients", ({ wire, expected }) => {
  const model = {
    id: "test",
    name: "Test",
    description: "",
    size: 100,
    languages: ["en"],
    accuracy: 0,
    speed: 0,
    benchmark: { accuracy: { en: { grade: "A-", errorPercent: 4 } }, ...wire },
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: false,
    supportsTranslation: false,
    active: true,
    state: "installed",
  };
  const decoded = decodeModel(model);
  expect(decoded.benchmark).toEqual({
    accuracy: model.benchmark.accuracy,
    secondsPer30s: expected,
  });
  const encoded = encodeModel(decoded);
  const legacyBenchmark = Schema.Struct({ secondsPer30s: Schema.NullOr(Schema.Finite) });
  expect(Schema.decodeUnknownSync(legacyBenchmark)(encoded.benchmark)).toEqual({
    secondsPer30s: expected.accelerated,
  });
  expect(decodeModel(encoded)).toEqual(decoded);
  for (const secondsPer30s of ["2.1", { cpu: 5 }, Number.NaN]) {
    expect(() =>
      decodeModel({
        ...model,
        benchmark: { ...model.benchmark, secondsPer30s },
      }),
    ).toThrow();
  }
});
