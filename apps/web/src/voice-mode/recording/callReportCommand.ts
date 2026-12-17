// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- a plain Node command a local agent runs on the PC, outside any Effect runtime.
// One report per recorded call (#47), read only from `File System` folders of the desktop profile
// and only from files that start with the recorder's marker. Writes only into --out; prints counts
// and paths, never words. Run: node apps/web/src/voice-mode/recording/callReportCommand.ts --out <folder>
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { RECORDING_MARKER } from "./callStore.ts";
import { playbackWav, readJournal } from "./journal.ts";
import { buildCallReport, type RecordingPart } from "./report.ts";

const MAX_PART_BYTES = 64 * 1024 * 1024;

export function defaultProfile(env = process.env, platform = process.platform) {
  if (platform === "win32") return NodePath.win32.join(env.APPDATA ?? "", "t3code-v2");
  if (platform === "darwin")
    return NodePath.join(NodeOS.homedir(), "Library", "Application Support", "t3code-v2");
  const config = env.XDG_CONFIG_HOME ?? NodePath.join(NodeOS.homedir(), ".config");
  return NodePath.join(config, "t3code-v2");
}

function folders(root: string, depth: number, found: string[]) {
  if (depth < 0) return;
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = NodePath.join(root, entry.name);
    if (entry.name === "File System") found.push(path);
    else folders(path, depth - 1, found);
  }
}

function files(root: string, depth: number, found: string[]) {
  if (depth < 0) return;
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = NodePath.join(root, entry.name);
    if (entry.isDirectory()) files(path, depth - 1, found);
    else if (entry.isFile()) found.push(path);
  }
}

/** Every saved part under the profile's `File System` folders, and how many could not be read. */
export function findParts(profile: string) {
  const roots: string[] = [];
  folders(profile, 4, roots);
  const candidates: string[] = [];
  for (const root of roots) files(root, 8, candidates);
  const parts: { file: string; part: RecordingPart }[] = [];
  const unreadable: string[] = [];
  const marker = Buffer.from(RECORDING_MARKER, "utf8");
  for (const file of candidates) {
    let bytes: Buffer;
    try {
      const fd = NodeFS.openSync(file, "r");
      try {
        const head = Buffer.alloc(marker.length);
        NodeFS.readSync(fd, head, 0, head.length, 0);
        if (!head.equals(marker)) continue;
        const size = NodeFS.fstatSync(fd).size;
        if (size > MAX_PART_BYTES) continue;
        bytes = Buffer.alloc(size);
        NodeFS.readSync(fd, bytes, 0, size, 0);
      } finally {
        NodeFS.closeSync(fd);
      }
    } catch {
      unreadable.push(file);
      continue;
    }
    const journal = readJournal(bytes);
    if (journal) parts.push({ file, part: journal });
  }
  return { roots, parts, unreadable };
}

const stamp = (time: number) =>
  new Date(time).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

/** Groups the parts by recording and writes one Markdown report each into `out`. */
export function writeReports(
  found: ReturnType<typeof findParts>,
  out: string,
  options: { readonly audio?: boolean } = {},
) {
  const recordings = new Map<string, Map<number, RecordingPart>>();
  for (const { part } of found.parts) {
    const segments = recordings.get(part.header.id) ?? new Map<number, RecordingPart>();
    const segment = part.header.segment ?? 0;
    const other = segments.get(segment);
    if (!other || other.rows.length < part.rows.length) segments.set(segment, part);
    recordings.set(part.header.id, segments);
  }
  NodeFS.mkdirSync(out, { recursive: true });
  const written: {
    readonly file: string;
    readonly turns: number;
    readonly problems: number;
    readonly gaps: number;
    readonly audio: readonly string[];
  }[] = [];
  for (const segments of recordings.values()) {
    const parts = [...segments.values()];
    const report = buildCallReport(parts, { unreadable: found.unreadable.length });
    const base = `voice-call-${stamp(report.startedAt)}-${report.id.slice(0, 8)}`;
    const file = NodePath.join(out, base + ".md");
    NodeFS.writeFileSync(file, report.markdown, "utf8");
    const audio: string[] = [];
    if (options.audio) {
      for (const part of parts) {
        const wav = NodePath.join(out, `${base}-part${(part.header.segment ?? 0) + 1}.wav`);
        NodeFS.writeFileSync(wav, Buffer.from(playbackWav(part.header.durationMs, part.rows)));
        audio.push(wav);
      }
    }
    written.push({
      file,
      turns: report.turns,
      problems: report.problems,
      gaps: report.gaps,
      audio,
    });
  }
  return written;
}

function main(argv: readonly string[]) {
  const flag = (name: string) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const out = flag("--out");
  if (!out) {
    console.error(
      "Usage: node apps/web/src/voice-mode/recording/callReportCommand.ts --out <folder> [--profile <folder>] [--audio]",
    );
    return 2;
  }
  const profile = NodePath.resolve(flag("--profile") ?? defaultProfile());
  const target = NodePath.resolve(out);
  const inside = NodePath.relative(profile, target);
  if (!inside || (!inside.startsWith("..") && !NodePath.isAbsolute(inside))) {
    console.error("--out must be outside the T3 profile folder.");
    return 2;
  }
  const found = findParts(profile);
  const written = writeReports(found, target, { audio: argv.includes("--audio") });
  console.log(
    JSON.stringify({
      profile,
      fileSystemFolders: found.roots.length,
      parts: found.parts.length,
      recordings: written.length,
      unreadable: found.unreadable,
    }),
  );
  for (const report of written) console.log(JSON.stringify(report));
  return 0;
}

if (NodePath.resolve(process.argv[1] ?? "") === NodeURL.fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
