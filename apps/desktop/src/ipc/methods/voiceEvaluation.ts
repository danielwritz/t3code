// oxlint-disable effecttsgo/node-builtin-import -- Windows journal needs statfs, no-create appends and file identity checks.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import * as Channels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

const MAX_FILE = 32 * 1024 * 1024;
const MAX_FILES = 24;
const RESERVE = 256 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function privateVoiceDirectory(
  env: Pick<
    DesktopEnvironment["Service"],
    "isPackaged" | "isDevelopment" | "platform" | "homeDirectory"
  >,
  enabled: string,
  local: string,
) {
  if (!env.isPackaged || env.isDevelopment || env.platform !== "win32" || enabled !== "1") return;
  if (!/^[a-z]:\\/i.test(env.homeDirectory) || !/^[a-z]:\\/i.test(local)) return;
  const expected = NodePath.win32.join(env.homeDirectory, "AppData", "Local");
  if (NodePath.win32.relative(expected, local)) return;
  return NodePath.win32.join(expected, "T3Code-PrivateVoice");
}

const directory = Effect.fn("desktop.voiceEvaluation.directory")(function* () {
  const env = yield* DesktopEnvironment;
  const enabled = yield* Config.String("T3CODE_PRIVATE_VOICE_EVALUATION").pipe(
    Config.withDefault(""),
  );
  const local = yield* Config.String("LOCALAPPDATA").pipe(Config.withDefault(""));
  return privateVoiceDirectory(env, enabled, local);
});

async function ready(root: string) {
  const info = await NodeFSP.lstat(root);
  if (!info.isDirectory() || NodePath.relative(root, await NodeFSP.realpath(root))) return false;
  const space = await NodeFSP.statfs(root);
  return space.bavail * space.bsize >= RESERVE + 512 * 1024;
}

/**
 * Creates the recorder folder the first time the gate opens, so a configured machine needs no
 * hand steps. Only the folder itself is made (never its parents), so it inherits the user-only
 * permissions of the local profile folder. An existing file, link or junction there is refused.
 */
export async function prepareDirectory(root: string, checkSpace = ready) {
  try {
    await NodeFSP.mkdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
  }
  return checkSpace(root).catch(() => false);
}

type Identity = {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
};
interface Slot {
  readonly file: string;
  readonly marker: string;
  readonly identity?: Identity;
}

function matches(before: Identity, after: Identity) {
  return (
    before.ino === after.ino &&
    before.dev === after.dev &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs
  );
}

async function owned(handle: NodeFSP.FileHandle, slot: Slot) {
  if (!slot.identity) return false;
  const info = await handle.stat({ bigint: true });
  if (!info.isFile() || info.nlink !== 1n || !matches(slot.identity, info)) return false;
  const prefix = Buffer.alloc(512);
  const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
  const text = prefix.toString("utf8", 0, bytesRead);
  const end = text.indexOf(',"rows":[{');
  if (!text.startsWith(slot.marker) || end < 0) return false;
  try {
    const header = JSON.parse(text.slice(slot.marker.length, end));
    return (
      typeof header?.id === "string" &&
      UUID.test(header.id) &&
      header.format === "pcm16le" &&
      Number.isSafeInteger(header.segment) &&
      header.segment >= 0
    );
  } catch {
    return false;
  }
}

async function selectSlot(root: string, busy: Set<string>) {
  let oldest: Slot | undefined;
  for (let index = 0; index < MAX_FILES; index++) {
    const file = NodePath.join(root, "voice-v2-" + index + ".ndjson");
    if (busy.has(file)) continue;
    const marker = '{"owner":"t3code-private-voice-v2/' + index + '","header":';
    const identity = await NodeFSP.lstat(file, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    if (!identity) return { file, marker } satisfies Slot;
    if (!identity.isFile() || identity.nlink !== 1n || identity.size > BigInt(MAX_FILE)) continue;
    if (oldest?.identity && oldest.identity.mtimeNs <= identity.mtimeNs) continue;
    const slot = { file, marker, identity };
    const handle = await NodeFSP.open(file, "r");
    try {
      if (await owned(handle, slot)) oldest = slot;
    } finally {
      await handle.close();
    }
  }
  return oldest;
}

export function createJournalWriter(checkSpace = ready) {
  const active = new Map<string, { next: number; slot: Slot; lastWrite: number }>();
  let tail = Promise.resolve(true);
  let queued = 0;
  const append = async (root: string, line: string) => {
    try {
      if (Buffer.byteLength(line) > 512 * 1024 || !(await checkSpace(root))) return false;
      const batch = JSON.parse(line) as {
        header: { id: string; segment: number; format: string; complete: boolean };
        rows: { seq: number }[];
      };
      const { id, segment, format, complete } = batch.header;
      const { rows } = batch;
      if (
        typeof id !== "string" ||
        !UUID.test(id) ||
        typeof complete !== "boolean" ||
        format !== "pcm16le" ||
        !Number.isSafeInteger(segment) ||
        segment < 0 ||
        !Array.isArray(rows) ||
        !rows.length ||
        rows.length > 32
      )
        return false;
      const key = id + "/" + segment;
      // A torn-down renderer may never send its final batch.
      for (const [other, entry] of active) {
        if (!other.startsWith(id + "/") && performance.now() - entry.lastWrite > 5 * 60_000) {
          active.delete(other);
        }
      }
      const previous = active.get(key);
      const next = previous?.next ?? 0;
      if (rows.some((row, i) => row.seq !== next + i) || next + rows.length > 24_000) return false;
      const slot: Slot | undefined =
        previous?.slot ??
        (await selectSlot(root, new Set(Array.from(active.values(), (entry) => entry.slot.file))));
      if (!slot) return false;
      const payload =
        (previous
          ? line
          : slot.marker + JSON.stringify(batch.header) + ',"rows":' + JSON.stringify(rows) + "}") +
        "\n";
      const size = Buffer.byteLength(payload);
      const offset = previous ? Number(slot.identity!.size) : 0;
      if (size > 512 * 1024 || offset + size > MAX_FILE) return false;
      if (slot.identity) {
        const info = await NodeFSP.lstat(slot.file, { bigint: true });
        if (!info.isFile() || !matches(slot.identity, info)) return false;
      }
      const handle = await NodeFSP.open(slot.file, slot.identity ? "r+" : "wx");
      let written: Identity;
      try {
        if (slot.identity && !(await owned(handle, slot))) return false;
        if (!previous && slot.identity) await handle.truncate(0);
        const result = await handle.write(payload, offset, "utf8");
        if (result.bytesWritten !== size) return false;
        await handle.datasync();
        written = await handle.stat({ bigint: true });
        if (written.size !== BigInt(offset + size)) return false;
      } finally {
        await handle.close();
      }
      // Windows can defer the new modification time until the last writer closes.
      const identity = await NodeFSP.lstat(slot.file, { bigint: true });
      if (
        !identity.isFile() ||
        identity.nlink !== 1n ||
        written.ino !== identity.ino ||
        written.dev !== identity.dev ||
        written.size !== identity.size
      )
        return false;
      if (complete) active.delete(key);
      else
        active.set(key, {
          next: next + rows.length,
          slot: { ...slot, identity },
          lastWrite: performance.now(),
        });
      return true;
    } catch {
      return false;
    }
  };
  return (root: string, line: unknown) => {
    if (
      queued >= 2 ||
      typeof line !== "string" ||
      line.length > 512 * 1024 ||
      /[\r\n]/.test(line)
    ) {
      return Promise.resolve(false);
    }
    queued++;
    tail = tail
      .then(() => append(root, line))
      .finally(() => {
        queued--;
      });
    return tail;
  };
}

const write = createJournalWriter();
export const voiceEvaluationEnabled = makeIpcMethod({
  channel: Channels.VOICE_EVALUATION_ENABLED,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.voiceEvaluation.enabled")(function* () {
    const root = yield* directory();
    return !!root && (yield* Effect.promise(() => prepareDirectory(root)));
  }),
});

export const appendVoiceEvaluation = makeIpcMethod({
  channel: Channels.APPEND_VOICE_EVALUATION,
  // Don't put private text in a schema decoding error.
  payload: Schema.Unknown,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.voiceEvaluation.append")(function* (line: unknown) {
    const root = yield* directory();
    return !!root && (yield* Effect.promise(() => write(root, line)));
  }),
});
