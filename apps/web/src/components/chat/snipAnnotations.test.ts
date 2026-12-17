import { describe, expect, it } from "vite-plus/test";

import {
  SNIP_ANNOTATIONS_ITXT_KEYWORD,
  SNIP_ANNOTATIONS_SCHEMA,
  SNIP_ANNOTATIONS_TEXT_KEYWORD,
  extractFormattedSnipAnnotationsFromFiles,
  extractSnipAnnotationsFromPngBytes,
  formatSnipAnnotationsBlock,
  isSnipAnnotationsJson,
  parseSnipAnnotationsJson,
} from "./snipAnnotations";

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  // Zero CRC is sufficient for chunk parser tests; IHDR/IEND framing is preserved.
  return out;
}

function concatBytes(parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeITxtPayload(keyword: string, utf8Text: string): Uint8Array {
  const kw = new TextEncoder().encode(keyword);
  const text = new TextEncoder().encode(utf8Text);
  const out = new Uint8Array(kw.length + 5 + text.length);
  out.set(kw, 0);
  // kw + \0 + compFlag(0) + compMethod(0) + lang(\0) + translated(\0) + utf8Text
  out.set(text, kw.length + 5);
  return out;
}

function makeTextPayload(keyword: string, latin1Text: string): Uint8Array {
  const out = new Uint8Array(keyword.length + 1 + latin1Text.length);
  for (let i = 0; i < keyword.length; i += 1) out[i] = keyword.charCodeAt(i);
  out[keyword.length] = 0;
  for (let i = 0; i < latin1Text.length; i += 1)
    out[keyword.length + 1 + i] = latin1Text.charCodeAt(i);
  return out;
}

function makeSyntheticPng(chunks: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> {
  const ihdr = makeChunk("IHDR", new Uint8Array(13));
  const iend = makeChunk("IEND", new Uint8Array(0));
  return concatBytes([PNG_SIG, ihdr, ...chunks, iend]);
}

describe("snipAnnotations", () => {
  const samplePayload = {
    schema: SNIP_ANNOTATIONS_SCHEMA,
    image: { width: 1224, height: 792 },
    annotations: [
      { id: 1, x: 268, y: 392, text: "Make this thumbnail bigger — résumé ✓" },
      { id: 2, x: 760, y: 560, text: "Keep effort level visible" },
    ],
  };

  it("extracts UTF-8 annotations from an embedded PNG iTXt chunk", () => {
    const png = makeSyntheticPng([
      makeChunk(
        "iTXt",
        makeITxtPayload(SNIP_ANNOTATIONS_ITXT_KEYWORD, JSON.stringify(samplePayload)),
      ),
    ]);

    expect(extractSnipAnnotationsFromPngBytes(png)).toEqual(samplePayload);
  });

  it("falls back to PNG tEXt chunk when iTXt is absent", () => {
    const asciiPayload = {
      schema: SNIP_ANNOTATIONS_SCHEMA,
      image: { width: 800, height: 600 },
      annotations: [{ id: 1, x: 100, y: 200, text: "Adjust button spacing" }],
    };
    const png = makeSyntheticPng([
      makeChunk(
        "tEXt",
        makeTextPayload(SNIP_ANNOTATIONS_TEXT_KEYWORD, JSON.stringify(asciiPayload)),
      ),
    ]);

    expect(extractSnipAnnotationsFromPngBytes(png)).toEqual(asciiPayload);
  });

  it("returns null for normal PNGs without annotation chunks and malformed data", () => {
    const plainPng = makeSyntheticPng([
      makeChunk("tEXt", makeTextPayload("Software", "Snipping Tool")),
    ]);
    expect(extractSnipAnnotationsFromPngBytes(plainPng)).toBeNull();
    expect(extractSnipAnnotationsFromPngBytes(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(extractSnipAnnotationsFromPngBytes(PNG_SIG)).toBeNull();
  });

  it("rejects wrong schema or empty annotations", () => {
    expect(
      parseSnipAnnotationsJson(
        JSON.stringify({
          schema: "other/v1",
          image: { width: 10, height: 10 },
          annotations: [{ id: 1, x: 1, y: 1, text: "hi" }],
        }),
      ),
    ).toBeNull();
    expect(
      parseSnipAnnotationsJson(
        JSON.stringify({
          schema: SNIP_ANNOTATIONS_SCHEMA,
          image: { width: 10, height: 10 },
          annotations: [],
        }),
      ),
    ).toBeNull();
  });

  it("detects valid snip annotation plain-text JSON without matching ordinary text", () => {
    expect(isSnipAnnotationsJson(JSON.stringify(samplePayload))).toBe(true);
    expect(isSnipAnnotationsJson("hello world")).toBe(false);
    expect(isSnipAnnotationsJson('{"foo":"bar"}')).toBe(false);
  });

  it("formats a fenced JSON block and extracts from File lists with plain-text fallback", async () => {
    const png = makeSyntheticPng([
      makeChunk(
        "iTXt",
        makeITxtPayload(SNIP_ANNOTATIONS_ITXT_KEYWORD, JSON.stringify(samplePayload)),
      ),
    ]);
    const file = new File([png], "image.png", { type: "image/png" });
    const formatted = await extractFormattedSnipAnnotationsFromFiles(
      [file],
      JSON.stringify(samplePayload),
    );

    expect(formatted).toBe(formatSnipAnnotationsBlock(samplePayload));
    expect(formatted).toContain("```json");
    expect(formatted).toContain('"width": 1224');
    expect(formatted).toContain('"x": 268');
    expect(formatted).toContain("Make this thumbnail bigger — résumé ✓");

    // Plain PNG with valid fallback JSON still formats cleanly
    const plainPng = makeSyntheticPng([]);
    const plainFile = new File([plainPng], "plain.png", { type: "image/png" });
    const fallbackFormatted = await extractFormattedSnipAnnotationsFromFiles(
      [plainFile],
      JSON.stringify(samplePayload),
    );
    expect(fallbackFormatted).toBe(formatSnipAnnotationsBlock(samplePayload));

    // Plain PNG with ordinary text produces null
    expect(
      await extractFormattedSnipAnnotationsFromFiles([plainFile], "just a caption"),
    ).toBeNull();
  });
});
