import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { DraftId } from "~/composerDraftStore";
import { resolveSidebarDropTarget } from "../Sidebar.logic";
import { everythingSchema, matchesEverything } from "../chat/duetEverything";
import { groupList, pruneGroups, visibleGroups } from "./duetEmptyGroups.logic";

const env = EnvironmentId.make("local");
const group = {
  id: "one",
  name: "Supplier Ops",
  environmentId: env,
  projectId: ProjectId.make("ops"),
  createdAt: "2026-01-01T00:00:00Z",
};
const local = [group];
const enabled = new Set([env]);
describe("local empty groups", () => {
  it("only shows enabled connected groups inside the project scope", () => {
    expect(visibleGroups(local, new Set(), enabled, new Set(["local:ops"]))).toEqual(local);
    expect(visibleGroups(local, new Set(), enabled, new Set(["local:other"]))).toEqual([]);
    expect(visibleGroups(local, new Set(), new Set(), null)).toEqual([]);
  });
  it("hides optimistic outlines but prunes only a confirmed group, permanently", () => {
    expect(visibleGroups(local, new Set(["one"]), enabled, null)).toEqual([]);
    expect(pruneGroups(local, new Set())).toEqual(local);
    const after = pruneGroups([...local, { ...group, id: "two" }], new Set(["one"]));
    expect(visibleGroups(after, new Set(), enabled, null).map((g) => g.id)).toEqual(["two"]);
  });
  it("round trips only valid names and ids", () => {
    expect(Schema.decodeSync(groupList)(local)).toEqual(local);
    expect(Schema.is(groupList)([{ ...group, id: "bad id" }])).toBe(false);
    expect(Schema.is(groupList)([{ ...group, name: "a".repeat(81) }])).toBe(false);
  });
  it("accepts drops onto the last empty heading", () => {
    const key = "group:active:one";
    expect(
      resolveSidebarDropTarget(
        [
          { kind: "marker", marker: "pinned-divider" },
          { kind: "thread", section: "active", key: "moving" },
          { kind: "group", section: "active", key, group: "one" },
        ],
        "moving",
        key,
      ),
    ).toMatchObject({ section: "active", group: "one" });
  });
});

describe("Everything pointer", () => {
  it("keeps the future id of a draft, and only matches in its own environment", () => {
    const ref = scopeThreadRef(env, ThreadId.make("future"));
    const stored = { ...ref, draftId: DraftId.make("draft") };
    const decode = Schema.decodeSync(everythingSchema);
    expect(decode(stored)).toEqual(stored);
    expect(matchesEverything(stored, ref)).toBe(true);
    expect(
      matchesEverything(stored, scopeThreadRef(EnvironmentId.make("remote"), ref.threadId)),
    ).toBe(false);
    expect(decode({ ...ref, autoSettleSetByUs: true })).toEqual({
      ...ref,
      autoSettleSetByUs: true,
    });
    expect(matchesEverything(decode(null), ref)).toBe(false);
    expect(Schema.is(everythingSchema)({ threadId: "id" })).toBe(false);
  });
});
