import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import { partitionThreadList } from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const group = { id: "group-1", name: "Launch" };
const [running, waiting] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null, group }));

function partition(workingShelfGrouped: boolean | undefined) {
  const result = partitionThreadList({
    threads: [running!, waiting!],
    environmentId: null,
    now: NOW,
    workingShelfEnabled: true,
    isWorking: (thread) => thread.id === running!.id,
    ...(workingShelfGrouped === undefined ? {} : { workingShelfGrouped }),
  });
  return {
    active: result.activeThreads.map((thread) => thread.id),
    working: result.workingThreads.map((thread) => thread.id),
  };
}

describe("grouped threads and the Working section", () => {
  it("keeps a running grouped thread in its group unless the setting is on", () => {
    const stays = { active: [running!.id, waiting!.id].toSorted(), working: [] };
    for (const setting of [undefined, false]) {
      const result = partition(setting);
      expect({ ...result, active: result.active.toSorted() }).toEqual(stays);
    }
  });

  it("moves only the running grouped thread to Working when the setting is on", () => {
    expect(partition(true)).toEqual({ active: [waiting!.id], working: [running!.id] });
  });
});
