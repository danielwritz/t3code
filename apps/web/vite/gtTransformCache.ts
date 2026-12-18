// oxlint-disable effecttsgo/node-builtin-import -- Vite's build plugin runs outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/;
const MAX_CACHE_ENTRIES = 6000;
const PRUNE_TARGET_ENTRIES = 4000;

interface GtCacheOptions {
  readonly cacheDir: string | undefined;
  readonly webDir: string;
  readonly buildSourcemap: boolean | "hidden";
}

/**
 * Content-hash disk cache for `@generaltranslation/compiler` when `T3CODE_GT_CACHE_DIR` is set.
 * Keys on gt.config.json, compiler version, buildSourcemap, NODE_ENV, relative path, and source.
 */
export function withGtTransformCache<T>(raw: T, options: GtCacheOptions): T {
  const dir = options.cacheDir?.trim();
  if (!dir) return raw;
  const plugin = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
  if (!plugin || typeof plugin !== "object" || !("transform" in plugin)) return raw;
  // Bail out if chunk-translation hooks are active (those accumulate per-file state across transform calls).
  if ("generateBundle" in plugin || "renderChunk" in plugin) return raw;

  const transformHook = plugin.transform;
  const origTransform =
    typeof transformHook === "function"
      ? (transformHook as (this: unknown, code: string, id: string) => unknown)
      : transformHook &&
          typeof transformHook === "object" &&
          typeof (transformHook as { handler?: unknown }).handler === "function"
        ? (transformHook as { handler: (this: unknown, code: string, id: string) => unknown })
            .handler
        : null;
  if (!origTransform) return raw;

  let cfgHash: string;
  try {
    NodeFS.mkdirSync(dir, { recursive: true });
    const req = NodeModule.createRequire(NodePath.resolve(options.webDir, "package.json"));
    const compilerPkg = req("@generaltranslation/compiler/package.json") as { version?: string };
    cfgHash = NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.resolve(options.webDir, "gt.config.json")))
      .update("\0")
      .update(String(compilerPkg.version ?? ""))
      .update("\0")
      .update(String(options.buildSourcemap))
      .update("\0")
      .update(String(process.env.NODE_ENV ?? ""))
      .digest("hex")
      .slice(0, 16);
  } catch {
    // If cache initialization fails (read-only dir, missing config), fall back to uncached plugin.
    return raw;
  }

  const rootPrefix = `${NodePath.resolve(options.webDir, "../..")}${NodePath.sep}`;

  const wrappedHandler = function (this: unknown, code: string, id: string) {
    if (id.includes("node_modules") || !SOURCE_FILE_RE.test(id)) return null;
    const rel = id.startsWith(rootPrefix) ? id.slice(rootPrefix.length) : id;
    const key = NodeCrypto.createHash("sha256")
      .update(cfgHash)
      .update("\0")
      .update(rel)
      .update("\0")
      .update(code)
      .digest("hex");
    const file = NodePath.join(dir, `${key}.json`);
    try {
      const hit = NodeFS.readFileSync(file, "utf8");
      return hit === "null" ? null : (JSON.parse(hit) as unknown);
    } catch {
      // Cache miss or unreadable entry — compute normally.
    }
    const res = origTransform.call(this, code, id);
    const persist = (val: unknown) => {
      try {
        const tmp = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
        NodeFS.writeFileSync(tmp, val == null ? "null" : JSON.stringify(val));
        NodeFS.renameSync(tmp, file);
      } catch {
        // Best-effort cache write; build output is unaffected.
      }
      return val;
    };
    return res && typeof (res as Promise<unknown>).then === "function"
      ? (res as Promise<unknown>).then(persist)
      : persist(res);
  };

  if (typeof transformHook === "function") {
    plugin.transform = wrappedHandler;
  } else {
    plugin.transform = {
      ...(transformHook as Record<string, unknown>),
      filter: { id: { include: [SOURCE_FILE_RE], exclude: [/node_modules/] } },
      handler: wrappedHandler,
    };
  }

  const origBuildEnd = typeof plugin.buildEnd === "function" ? plugin.buildEnd : null;
  plugin.buildEnd = function (this: unknown, ...args: unknown[]) {
    try {
      const names = NodeFS.readdirSync(dir).filter((name) => name.endsWith(".json"));
      if (names.length > MAX_CACHE_ENTRIES) {
        const byAge = names
          .map((name) => {
            const full = NodePath.join(dir, name);
            return { full, mtimeMs: NodeFS.statSync(full).mtimeMs };
          })
          .toSorted((a, b) => a.mtimeMs - b.mtimeMs);
        for (const entry of byAge.slice(0, names.length - PRUNE_TARGET_ENTRIES)) {
          NodeFS.rmSync(entry.full, { force: true });
        }
      }
    } catch {
      // Best-effort pruning.
    }
    return origBuildEnd ? origBuildEnd.apply(this, args) : undefined;
  };

  return raw;
}
