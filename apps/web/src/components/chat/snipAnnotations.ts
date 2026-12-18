export const SNIP_ANNOTATIONS_SCHEMA = "t3-snip-annotations/v1" as const;
export const SNIP_ANNOTATIONS_ITXT_KEYWORD = "t3-annotations-itxt";
export const SNIP_ANNOTATIONS_TEXT_KEYWORD = "t3-annotations";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_METADATA_BYTES = 25 * 1024 * 1024;
/** Longest JSON text accepted for a notes payload, in UTF-16 code units. */
const MAX_SNIP_ANNOTATIONS_JSON_CHARS = 512_000;
/** A UTF-16 code unit takes at most 3 UTF-8 bytes, so more bytes than this always exceed the char cap. */
const MAX_SNIP_ANNOTATIONS_UTF8_BYTES = MAX_SNIP_ANNOTATIONS_JSON_CHARS * 3;

export const SNIP_NOTES_LABEL = "Notes from the pasted picture:";

export function snipNotesLabel(pictureNumber?: number): string {
  return pictureNumber === undefined
    ? SNIP_NOTES_LABEL
    : // oxlint-disable-next-line t3code/no-untranslated-copy -- message text for the agent, kept in English like the JSON keys
      `Notes from pasted picture ${pictureNumber}:`;
}

export interface SnipAnnotation {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

export interface SnipAnnotationsPayload {
  readonly schema: typeof SNIP_ANNOTATIONS_SCHEMA;
  readonly image: {
    readonly width: number;
    readonly height: number;
  };
  readonly annotations: ReadonlyArray<SnipAnnotation>;
}

function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function readLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function hasNullTerminatedKeyword(data: Uint8Array, keyword: string): boolean {
  if (data.length <= keyword.length) return false;
  for (let i = 0; i < keyword.length; i += 1) {
    if (data[i] !== keyword.charCodeAt(i)) return false;
  }
  return data[keyword.length] === 0;
}

function indexOfByte(data: Uint8Array, value: number, fromIndex: number): number {
  for (let i = fromIndex; i < data.length; i += 1) {
    if (data[i] === value) return i;
  }
  return -1;
}

export function parseSnipAnnotationsJson(raw: string): SnipAnnotationsPayload | null {
  if (!raw || raw.length > MAX_SNIP_ANNOTATIONS_JSON_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== SNIP_ANNOTATIONS_SCHEMA) return null;

  const image = obj.image as Record<string, unknown> | undefined;
  if (
    !image ||
    typeof image !== "object" ||
    typeof image.width !== "number" ||
    typeof image.height !== "number" ||
    !Number.isFinite(image.width) ||
    !Number.isFinite(image.height) ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    return null;
  }

  if (!Array.isArray(obj.annotations) || obj.annotations.length === 0) return null;

  const annotations: SnipAnnotation[] = [];
  for (let i = 0; i < obj.annotations.length; i += 1) {
    const entry = obj.annotations[i] as Record<string, unknown> | null | undefined;
    if (!entry || typeof entry !== "object") return null;
    if (
      typeof entry.x !== "number" ||
      typeof entry.y !== "number" ||
      !Number.isFinite(entry.x) ||
      !Number.isFinite(entry.y) ||
      typeof entry.text !== "string"
    ) {
      return null;
    }
    const id =
      typeof entry.id === "number" && Number.isFinite(entry.id) && entry.id > 0
        ? Math.round(entry.id)
        : i + 1;
    annotations.push({
      id,
      x: Math.round(entry.x),
      y: Math.round(entry.y),
      text: entry.text,
    });
  }

  return {
    schema: SNIP_ANNOTATIONS_SCHEMA,
    image: {
      width: Math.round(image.width),
      height: Math.round(image.height),
    },
    annotations,
  };
}

export function isSnipAnnotationsJson(plainText: string): boolean {
  const trimmed = plainText.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes(SNIP_ANNOTATIONS_SCHEMA)) {
    return false;
  }
  return parseSnipAnnotationsJson(trimmed) !== null;
}

export function extractSnipAnnotationsFromPngBytes(
  bytes: Uint8Array,
): SnipAnnotationsPayload | null {
  if (!isPngSignature(bytes)) return null;

  let fallbackText: string | null = null;
  let pos = PNG_SIGNATURE.length;

  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    if (pos + 12 + length > bytes.length) break;

    const chunkType = readAscii(bytes, pos + 4, 4);
    const data = bytes.subarray(pos + 8, pos + 8 + length);

    if (chunkType === "iTXt" && hasNullTerminatedKeyword(data, SNIP_ANNOTATIONS_ITXT_KEYWORD)) {
      let idx = SNIP_ANNOTATIONS_ITXT_KEYWORD.length + 1;
      if (idx + 2 <= data.length && data[idx] === 0 && data[idx + 1] === 0) {
        idx += 2;
        const langEnd = indexOfByte(data, 0, idx);
        if (langEnd >= 0) {
          const transEnd = indexOfByte(data, 0, langEnd + 1);
          if (transEnd >= 0 && data.length - (transEnd + 1) <= MAX_SNIP_ANNOTATIONS_UTF8_BYTES) {
            const utf8 = new TextDecoder("utf-8").decode(data.subarray(transEnd + 1));
            const payload = parseSnipAnnotationsJson(utf8);
            if (payload) return payload;
          }
        }
      }
    } else if (
      chunkType === "tEXt" &&
      hasNullTerminatedKeyword(data, SNIP_ANNOTATIONS_TEXT_KEYWORD)
    ) {
      const idx = SNIP_ANNOTATIONS_TEXT_KEYWORD.length + 1;
      // Latin-1 is one char per byte: an oversized chunk is refused before it is decoded.
      if (data.length - idx <= MAX_SNIP_ANNOTATIONS_JSON_CHARS) {
        fallbackText = readLatin1(data.subarray(idx));
      }
    } else if (chunkType === "IEND") {
      break;
    }

    pos += 12 + length;
  }

  return fallbackText ? parseSnipAnnotationsJson(fallbackText) : null;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    run = char === "`" ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
}

export function formatSnipAnnotationsBlock(
  payload: SnipAnnotationsPayload,
  label: string = SNIP_NOTES_LABEL,
): string {
  const output = {
    image: payload.image,
    annotations: payload.annotations,
  };
  const json = JSON.stringify(output, null, 2);
  // A fence longer than any backtick run in the notes cannot be closed by a note.
  const fence = "`".repeat(Math.max(3, longestBacktickRun(json) + 1));
  return `${label}\n${fence}json\n${json}\n${fence}`;
}

function isLikelyPngFile(file: Pick<File, "type" | "name">): boolean {
  return file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
}

function isLikelyImageFile(file: Pick<File, "type" | "name">): boolean {
  return file.type.startsWith("image/") || isLikelyPngFile(file);
}

type SnipSourceFile = Pick<File, "type" | "name" | "size" | "arrayBuffer"> &
  Partial<Pick<File, "slice">>;

async function hasPngSignature(file: SnipSourceFile): Promise<boolean> {
  // Notes sit just before IEND, so a real PNG is read whole; anything else stops after 8 bytes.
  if (typeof file.slice !== "function") return true;
  const head = new Uint8Array(await file.slice(0, PNG_SIGNATURE.length).arrayBuffer());
  return isPngSignature(head);
}

export async function extractSnipAnnotationsFromFile(
  file: SnipSourceFile,
): Promise<SnipAnnotationsPayload | null> {
  if (!isLikelyPngFile(file) || file.size <= 0 || file.size > MAX_PNG_METADATA_BYTES) {
    return null;
  }
  try {
    if (!(await hasPngSignature(file))) return null;
    const buffer = await file.arrayBuffer();
    return extractSnipAnnotationsFromPngBytes(new Uint8Array(buffer));
  } catch {
    return null;
  }
}

export async function extractFormattedSnipAnnotationsFromFiles(
  files: ReadonlyArray<SnipSourceFile>,
  fallbackPlainText?: string,
): Promise<string | null> {
  const found: Array<{ readonly pictureNumber: number; readonly payload: SnipAnnotationsPayload }> =
    [];
  let pictureNumber = 0;
  for (const file of files) {
    if (!isLikelyImageFile(file)) continue;
    pictureNumber += 1;
    const payload = await extractSnipAnnotationsFromFile(file);
    if (payload) found.push({ pictureNumber, payload });
  }
  if (found.length > 0) {
    // Several pictures in one paste: number each block by the picture's place in the paste.
    const numbered = pictureNumber > 1;
    return found
      .map((entry) =>
        formatSnipAnnotationsBlock(
          entry.payload,
          snipNotesLabel(numbered ? entry.pictureNumber : undefined),
        ),
      )
      .join("\n\n");
  }
  if (fallbackPlainText) {
    const parsed = parseSnipAnnotationsJson(fallbackPlainText.trim());
    if (parsed) {
      return formatSnipAnnotationsBlock(parsed);
    }
  }
  return null;
}

/**
 * Notes for a paste whose attachment step staged `stagedCount` files. When the composer
 * refused every file (attachment limit, a question that takes no attachments), the notes
 * would arrive without their picture, so none are added.
 */
export async function snipNotesForStagedPaste(
  stagedCount: number,
  files: ReadonlyArray<SnipSourceFile>,
  fallbackPlainText?: string,
): Promise<string | null> {
  if (stagedCount <= 0) return null;
  return extractFormattedSnipAnnotationsFromFiles(files, fallbackPlainText);
}
