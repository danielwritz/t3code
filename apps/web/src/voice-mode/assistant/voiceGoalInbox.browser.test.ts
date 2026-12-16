import { EnvironmentId, RunId, ThreadId, type VoiceGoalReceipt } from "@t3tools/contracts";
import { SecureRandom } from "effect/crypto";
import { expect, it } from "vite-plus/test";

import { savedVoiceGoalIds, storeVoiceGoalOnce } from "./voiceGoalInbox";

it("commits one delivery across two inbox connections and restores only that call", async () => {
  const environmentId = EnvironmentId.make("synthetic");
  const callId = SecureRandom.uuidV4Unsafe();
  const receipt: VoiceGoalReceipt = {
    requestId: "work",
    origin: {
      environmentId,
      callId,
      anchorThreadId: ThreadId.make("anchor"),
      scope: "local",
      groupId: null,
    },
    threadId: ThreadId.make("worker"),
    runId: RunId.make("run"),
    state: "complete",
    nativeStatus: "complete",
    link: null,
    deliveryId: "delivery",
  };
  const writes = await Promise.all([storeVoiceGoalOnce(receipt), storeVoiceGoalOnce(receipt)]);
  expect(writes.toSorted()).toEqual(["duplicate", "stored"]);
  expect(await savedVoiceGoalIds(environmentId, callId)).toEqual(["work"]);
  expect(await savedVoiceGoalIds(environmentId, callId + "-other")).toEqual([]);
});
