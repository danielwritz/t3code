import { describe, expect, it } from "vite-plus/test";

import {
  SNIP_ANNOTATIONS_ITXT_KEYWORD,
  SNIP_ANNOTATIONS_SCHEMA,
  SNIP_ANNOTATIONS_TEXT_KEYWORD,
  extractFormattedSnipAnnotationsFromFiles,
  extractSnipAnnotationsFromPngBytes,
  SNIP_NOTES_LABEL,
  extractSnipAnnotationsFromFile,
  formatSnipAnnotationsBlock,
  isSnipAnnotationsJson,
  parseSnipAnnotationsJson,
  snipNotesForStagedPaste,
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

  function notesPng(payload: object, name = "image.png"): File {
    const png = makeSyntheticPng([
      makeChunk("iTXt", makeITxtPayload(SNIP_ANNOTATIONS_ITXT_KEYWORD, JSON.stringify(payload))),
    ]);
    return new File([png], name, { type: "image/png" });
  }

  it("labels a single notes block with one plain line above the fence", () => {
    const block = formatSnipAnnotationsBlock(samplePayload);
    const lines = block.split("\n");
    expect(lines[0]).toBe(SNIP_NOTES_LABEL);
    expect(lines[1]).toBe("```json");
    expect(lines.at(-1)).toBe("```");
  });

  it("numbers each block by its picture's place when several pictures are pasted", async () => {
    const second = {
      ...samplePayload,
      annotations: [{ id: 1, x: 5, y: 6, text: "Second picture note" }],
    };
    const plainPng = new File([makeSyntheticPng([])], "plain.png", { type: "image/png" });
    const formatted = await extractFormattedSnipAnnotationsFromFiles([
      notesPng(samplePayload),
      plainPng,
      notesPng(second),
    ]);
    expect(formatted).not.toBeNull();
    expect(formatted).toContain("Notes from pasted picture 1:\n```json");
    expect(formatted).toContain("Notes from pasted picture 3:\n```json");
    expect(formatted).not.toContain("Notes from pasted picture 2:");
    expect(formatted).not.toContain(SNIP_NOTES_LABEL);
  });

  it("keeps the unnumbered label when only one picture is pasted beside a non-image file", async () => {
    const readme = new File(["hello"], "readme.txt", { type: "text/plain" });
    const formatted = await extractFormattedSnipAnnotationsFromFiles([
      readme,
      notesPng(samplePayload),
    ]);
    expect(formatted?.startsWith(`${SNIP_NOTES_LABEL}\n`)).toBe(true);
    expect(formatted).not.toContain("picture 1");
  });

  it("uses a longer fence than any backtick run inside a note", () => {
    const tricky = {
      ...samplePayload,
      annotations: [{ id: 1, x: 1, y: 1, text: "see ```js\nx\n``` and ````" }],
    };
    const block = formatSnipAnnotationsBlock(tricky);
    const lines = block.split("\n");
    expect(lines[1]).toBe("`````json");
    expect(lines.at(-1)).toBe("`````");
    // The note's own backtick runs are all shorter than the fence.
    const body = lines.slice(2, -1).join("\n");
    expect(body).not.toContain("`````");
    expect(JSON.parse(body).annotations[0].text).toBe(tricky.annotations[0]!.text);
  });

  it("keeps the normal three-backtick fence for notes without backticks or with short runs", () => {
    expect(formatSnipAnnotationsBlock(samplePayload).split("\n")[1]).toBe("```json");
    const short = {
      ...samplePayload,
      annotations: [{ id: 1, x: 1, y: 1, text: "use `code` and ``two``" }],
    };
    expect(formatSnipAnnotationsBlock(short).split("\n")[1]).toBe("```json");
  });

  it("refuses an oversized tEXt notes chunk without decoding it", () => {
    const big = new Uint8Array(SNIP_ANNOTATIONS_TEXT_KEYWORD.length + 1 + 512_001);
    for (let i = 0; i < SNIP_ANNOTATIONS_TEXT_KEYWORD.length; i += 1)
      big[i] = SNIP_ANNOTATIONS_TEXT_KEYWORD.charCodeAt(i);
    big.fill(0x20, SNIP_ANNOTATIONS_TEXT_KEYWORD.length + 1);
    const png = makeSyntheticPng([makeChunk("tEXt", big)]);
    const fromCharCode = String.fromCharCode;
    let calls = 0;
    String.fromCharCode = ((...codes: number[]) => {
      calls += 1;
      return fromCharCode(...codes);
    }) as typeof String.fromCharCode;
    try {
      expect(extractSnipAnnotationsFromPngBytes(png)).toBeNull();
    } finally {
      String.fromCharCode = fromCharCode;
    }
    // Only the 4-byte chunk type names are decoded, never the 512,001-byte body.
    expect(calls).toBeLessThan(100);
  });

  it("still reads a tEXt notes chunk right at the size cap and an iTXt chunk past it is refused", () => {
    // tEXt is Latin-1, so this payload stays ASCII.
    const json = JSON.stringify({
      ...samplePayload,
      annotations: [
        { id: 1, x: 1, y: 2, text: "Plain note" },
        { id: 2, x: 3, y: 4, text: "Another note" },
      ],
    });
    const padded = json + " ".repeat(512_000 - json.length);
    const atCap = makeSyntheticPng([
      makeChunk("tEXt", makeTextPayload(SNIP_ANNOTATIONS_TEXT_KEYWORD, padded)),
    ]);
    expect(extractSnipAnnotationsFromPngBytes(atCap)?.annotations).toHaveLength(2);

    const hugeItxt = makeSyntheticPng([
      makeChunk(
        "iTXt",
        makeITxtPayload(SNIP_ANNOTATIONS_ITXT_KEYWORD, json + " ".repeat(512_000 * 3)),
      ),
    ]);
    expect(extractSnipAnnotationsFromPngBytes(hugeItxt)).toBeNull();
  });

  it("reads only the 8-byte header of a .png file that is not a PNG", async () => {
    const reads: number[] = [];
    const bytes = new Uint8Array(4096).fill(0xff);
    const blob = new Blob([bytes]);
    const fake = {
      name: "photo.png",
      type: "image/png",
      size: blob.size,
      arrayBuffer: async () => {
        reads.push(blob.size);
        return blob.arrayBuffer();
      },
      slice: (start?: number, end?: number) => {
        const part = blob.slice(start, end);
        return {
          arrayBuffer: async () => {
            reads.push(part.size);
            return part.arrayBuffer();
          },
        } as Blob;
      },
    };
    expect(await extractSnipAnnotationsFromFile(fake)).toBeNull();
    expect(reads).toEqual([8]);
  });

  it("still reads a real PNG whole after the header check", async () => {
    expect(await extractSnipAnnotationsFromFile(notesPng(samplePayload))).toEqual(samplePayload);
  });

  it("adds no notes when the composer staged none of the pasted files", async () => {
    const files = [notesPng(samplePayload)];
    expect(await snipNotesForStagedPaste(0, files)).toBeNull();
    expect(await snipNotesForStagedPaste(0, files, JSON.stringify(samplePayload))).toBeNull();
    expect(await snipNotesForStagedPaste(1, files)).toBe(formatSnipAnnotationsBlock(samplePayload));
  });

  it("adds nothing for staged pastes that carry no notes", async () => {
    const plainPng = new File([makeSyntheticPng([])], "plain.png", { type: "image/png" });
    expect(await snipNotesForStagedPaste(1, [plainPng])).toBeNull();
    expect(await snipNotesForStagedPaste(1, [plainPng], "just a caption")).toBeNull();
  });
});
