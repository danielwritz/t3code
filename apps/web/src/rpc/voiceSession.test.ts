import { AuthSessionId, EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { voiceSessionId } from "./voiceSession";

it("keeps voice RPCs disabled on 6275 and foreign environments before any session lookup", () => {
  const id = EnvironmentId.make("here");
  const read = vi.fn(() => AuthSessionId.make("live"));
  const supported = { environmentId: id, capabilities: { voiceGoalReceipts: 1 } };
  expect(voiceSessionId(id, undefined, read)).toBeUndefined();
  expect(voiceSessionId(id, { environmentId: id, capabilities: {} }, read)).toBeUndefined();
  expect(
    voiceSessionId(id, { ...supported, environmentId: EnvironmentId.make("there") }, read),
  ).toBeUndefined();
  expect(
    voiceSessionId(id, { ...supported, capabilities: { voiceGoalReceipts: 2 } }, read),
  ).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(voiceSessionId(id, supported, read)).toBe("live");
});
