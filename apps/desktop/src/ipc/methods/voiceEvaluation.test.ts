// oxlint-disable effecttsgo/node-builtin-import -- Synthetic private journal in a disposable directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createJournalWriter, prepareDirectory, privateVoiceDirectory } from "./voiceEvaluation.ts";

const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";
const line = (id: string, seq: number, complete = false, segment = 0) =>
  JSON.stringify({
    header: {
      id,
      startedAt: 123,
      segment,
      format: "pcm16le",
      durationMs: 100,
      bytes: 128,
      complete,
    },
    rows: [{ seq, kind: "event", event: "join", atMs: 0, call: 1 }],
  });
const slot = (root: string, number: number) =>
  NodePath.join(root, "voice-v2-" + number + ".ndjson");
const read = async (file: string) =>
  (await NodeFSP.readFile(file, "utf8"))
    .trimEnd()
    .split("\n")
    .map((row) => JSON.parse(row));

describe("private voice journal", () => {
  it("requires a packaged, privately enabled Windows install with a local profile", () => {
    const env = {
      isPackaged: true,
      isDevelopment: false,
      platform: "win32",
      homeDirectory: "C:\\Users\\fixture",
    } as const;
    const local = env.homeDirectory + "\\AppData\\Local";
    expect(privateVoiceDirectory(env, "", local)).toBeUndefined();
    expect(privateVoiceDirectory({ ...env, isDevelopment: true }, "1", local)).toBeUndefined();
    expect(privateVoiceDirectory(env, "1", local + "\\..\\Roaming")).toBeUndefined();
    expect(privateVoiceDirectory(env, "1", local)).toBe(local + "\\T3Code-PrivateVoice");
  });

  it("keeps overlapping finalization separate and refuses low space, traversal and resurrection", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-evaluation-"),
    );
    const root = dir.path;
    let space = true;
    const write = createJournalWriter(async () => space);
    expect(await write(root, line("../elsewhere", 0))).toBe(false);
    expect(await write(root, line(first, 0))).toBe(true);
    expect(await write(root, line(first, 2))).toBe(false);
    expect(
      await Promise.all([write(root, line(first, 1, true)), write(root, line(second, 0))]),
    ).toEqual([true, true]);
    expect(await read(slot(root, 0))).toMatchObject([
      JSON.parse(line(first, 0)),
      JSON.parse(line(first, 1, true)),
    ]);
    expect(await write(root, line(first, 2))).toBe(false);
    space = false;
    expect(await write(root, line(second, 1))).toBe(false);
    space = true;
    const partial = slot(root, 1);
    expect(await read(partial)).toMatchObject([JSON.parse(line(second, 0))]);
    expect(await createJournalWriter(async () => true)(root, line(second, 1))).toBe(false);
    await NodeFSP.unlink(partial);
    expect(await write(root, line(second, 1))).toBe(false);
    expect(await NodeFSP.readdir(root)).toEqual(["voice-v2-0.ndjson"]);
  });
  it("recycles only owned slots and keeps unrelated, linked and malformed files intact", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-evaluation-"),
    );
    const root = dir.path;
    const write = createJournalWriter(async () => true);
    await NodeFSP.writeFile(slot(root, 0), "unrelated");
    await NodeFSP.writeFile(
      slot(root, 1),
      '{"owner":"t3code-private-voice-v2/1","header":{},"rows":[{}]}',
    );
    expect(await write(root, line(first, 0, true))).toBe(true);
    const linked = NodePath.join(root, "do-not-touch");
    await NodeFSP.link(slot(root, 2), linked);
    const original = await NodeFSP.readFile(linked, "utf8");
    for (let segment = 1; segment <= 21; segment++) {
      expect(await write(root, line(first, 0, true, segment))).toBe(true);
    }
    await NodeFSP.utimes(slot(root, 3), 1, 1);
    expect(await write(root, line(first, 0, true, 22))).toBe(true);
    expect(await read(slot(root, 3))).toMatchObject([{ header: { id: first, segment: 22 } }]);
    expect(await NodeFSP.readdir(root)).toHaveLength(25);
    expect(await NodeFSP.readFile(slot(root, 0), "utf8")).toBe("unrelated");
    expect(await NodeFSP.readFile(slot(root, 1), "utf8")).toContain('"header":{}');
    expect(await NodeFSP.readFile(linked, "utf8")).toBe(original);
  });
});

describe("private voice folder", () => {
  it("creates the folder when the gate opens and keeps an existing one", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-evaluation-"),
    );
    const root = NodePath.join(dir.path, "T3Code-PrivateVoice");
    expect(await prepareDirectory(root, async () => true)).toBe(true);
    expect((await NodeFSP.lstat(root)).isDirectory()).toBe(true);
    await NodeFSP.writeFile(NodePath.join(root, "voice-v2-0.ndjson"), "kept");
    expect(await prepareDirectory(root, async () => true)).toBe(true);
    expect(await NodeFSP.readFile(NodePath.join(root, "voice-v2-0.ndjson"), "utf8")).toBe("kept");
  });

  it("never creates missing parents and refuses a file or link in its place", async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-evaluation-"),
    );
    const nested = NodePath.join(dir.path, "missing", "T3Code-PrivateVoice");
    expect(await prepareDirectory(nested)).toBe(false);
    await expect(NodeFSP.lstat(NodePath.join(dir.path, "missing"))).rejects.toThrow();

    const file = NodePath.join(dir.path, "as-file");
    await NodeFSP.writeFile(file, "");
    expect(await prepareDirectory(file)).toBe(false);

    const target = NodePath.join(dir.path, "elsewhere");
    await NodeFSP.mkdir(target);
    const link = NodePath.join(dir.path, "as-link");
    await NodeFSP.symlink(target, link, "dir");
    expect(await prepareDirectory(link)).toBe(false);
  });
});
