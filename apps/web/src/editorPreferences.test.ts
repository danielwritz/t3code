import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { assert, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  allowed: new Set<string>(),
  run: vi.fn(),
  getPreference: vi.fn(),
  setPreference: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));
vi.mock("./state/shell", () => ({ shellEnvironment: { openInEditor: "openInEditor" } }));
vi.mock("./state/use-atom-command", () => ({ useAtomCommand: () => state.run }));
vi.mock("./state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.allowed.has(environmentId),
}));
vi.mock("./hooks/useLocalStorage", () => ({
  getLocalStorageItem: state.getPreference,
  setLocalStorageItem: state.setPreference,
  useLocalStorage: vi.fn(),
}));

import { openCardFileLink } from "./components/design-area/designArea.logic";
import { useOpenInPreferredEditor } from "./editorPreferences";

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");

beforeEach(() => {
  state.allowed.clear();
  state.run.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.getPreference.mockReset().mockReturnValue(null);
  state.setPreference.mockReset();
});

it("does not use another environment's grant or change preferences when denied", async () => {
  state.allowed.add(primary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  const result = await open("/work/readme.md");
  assert(result._tag === "Failure");
  const error = Cause.squash(result.cause);
  expect(error).toBeInstanceOf(EnvironmentAuthorizationError);
  expect(error).toMatchObject({ requiredScope: AuthOrchestrationOperateScope });
  expect(state.run).not.toHaveBeenCalled();
  expect(state.getPreference).not.toHaveBeenCalled();
  expect(state.setPreference).not.toHaveBeenCalled();
});

it.each([
  ["file:///work/read%20me.md", "/work/read me.md", {}],
  ["file:///work/report.txt:12#L5C3", "/work/report.txt:12", { line: 5, column: 3 }],
])(
  "sends a plain exact path for %s to compatible and older servers",
  async (uri, cwd, position) => {
    state.allowed.add(secondary);
    const open = useOpenInPreferredEditor(secondary, ["vscode"]);
    await open(uri);
    expect(state.run).toHaveBeenCalledExactlyOnceWith({
      environmentId: secondary,
      input: { cwd, position, editor: "vscode" },
    });
  },
);

it("keeps a numeric colon suffix in an exact plain path", async () => {
  state.allowed.add(secondary);
  const open = useOpenInPreferredEditor(secondary, ["vscode"]);
  await open("/work/report.txt:12", { exactPath: true });
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId: secondary,
    input: { cwd: "/work/report.txt:12", position: {}, editor: "vscode" },
  });
});

it("opens a saved Devin preference", async () => {
  state.allowed.add(secondary);
  state.getPreference.mockReturnValue("devin");
  const open = useOpenInPreferredEditor(secondary, ["devin", "vscode", "file-manager"]);
  expect(await open("/work")).toMatchObject({ _tag: "Success", value: "devin" });
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId: secondary,
    input: { cwd: "/work", editor: "devin" },
  });
});

it("always reveals files instead of launching them when File Manager is preferred", async () => {
  state.allowed.add(secondary);
  state.getPreference.mockReturnValue("file-manager");
  const open = useOpenInPreferredEditor(secondary, ["vscode", "file-manager"]);

  expect(await open("D:/garden/setup.exe")).toMatchObject({
    _tag: "Success",
    value: "file-manager",
  });
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: secondary,
    input: { cwd: "D:/garden/setup.exe", editor: "file-manager", reveal: true },
  });

  expect(await open("file:///D:/garden/run.bat")).toMatchObject({
    _tag: "Success",
    value: "file-manager",
  });
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: secondary,
    input: { cwd: "D:/garden/run.bat", position: {}, editor: "file-manager", reveal: true },
  });

  const outcome = await openCardFileLink("D:/garden/installer.exe", {
    httpBaseUrl: "http://127.0.0.1:5752",
    thread: null,
    createAssetUrl: async () => ({ _tag: "Failure", cause: new Error("disallowed") }),
    openInBrowser: async () => undefined,
    openInEditor: async (path) => (await open(path))._tag === "Success",
  });
  expect(outcome).toBe("editor");
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: secondary,
    input: { cwd: "D:/garden/installer.exe", editor: "file-manager", reveal: true },
  });
});

it("keeps folder opens and non-file-manager editors without reveal", async () => {
  state.allowed.add(secondary);
  state.getPreference.mockReturnValue("file-manager");
  const openFolder = useOpenInPreferredEditor(secondary, ["file-manager"]);
  await openFolder("D:/garden/logs", { isDirectory: true });
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: secondary,
    input: { cwd: "D:/garden/logs", editor: "file-manager" },
  });

  state.getPreference.mockReturnValue("vscode");
  const openCode = useOpenInPreferredEditor(secondary, ["vscode", "file-manager"]);
  await openCode("D:/garden/setup.exe");
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: secondary,
    input: { cwd: "D:/garden/setup.exe", editor: "vscode" },
  });
});
