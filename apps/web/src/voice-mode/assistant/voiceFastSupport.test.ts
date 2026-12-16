import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { fastConversationCalls, supportsFastConversation } from "./voiceFastSupport";

const newServer = EnvironmentId.make("new-server");
const oldServer = EnvironmentId.make("old-server");
const config = (capabilities: { voiceFastConversation?: number }) => ({
  environment: { capabilities },
});
const session = (environmentId: EnvironmentId, threadId: string) => ({
  threadRef: { environmentId, threadId: ThreadId.make(threadId) },
  title: threadId,
  muted: false,
});

it("leaves every call on today's path when its server has no fast conversation part", () => {
  expect(supportsFastConversation(undefined)).toBe(false);
  expect(supportsFastConversation(config({}))).toBe(false);
  expect(supportsFastConversation(config({ voiceFastConversation: 2 }))).toBe(false);
  expect(supportsFastConversation(config({ voiceFastConversation: 1 }))).toBe(true);

  const sessions = {
    forecast: session(oldServer, "forecast"),
    catalog: session(newServer, "catalog"),
    notes: session(EnvironmentId.make("disconnected"), "notes"),
  };
  const sessionOrder = ["forecast", "catalog", "notes", "closed"];

  expect(
    fastConversationCalls({
      sessionOrder,
      sessions,
      configs: new Map([[oldServer, config({})]]),
    }),
  ).toEqual([]);
  expect(
    fastConversationCalls({
      sessionOrder,
      sessions,
      configs: new Map([
        [oldServer, config({})],
        [newServer, config({ voiceFastConversation: 1 })],
      ]),
    }).map(({ callId }) => callId),
  ).toEqual(["catalog"]);
});
