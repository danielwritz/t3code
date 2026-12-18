import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { fastConversationCalls, supportsFastConversation } from "./voiceFastSupport";

const newServer = EnvironmentId.make("new-server");
const oldServer = EnvironmentId.make("old-server");
const config = (capabilities: { voiceFastConversation?: number; voiceCallHelper?: number }) => ({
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

it("uses the call helper only when the setting is on and the call's server has it", () => {
  const sessions = {
    forecast: session(oldServer, "forecast"),
    catalog: session(newServer, "catalog"),
  };
  const configs = new Map([
    [oldServer, config({ voiceFastConversation: 1 })],
    [newServer, config({ voiceFastConversation: 1, voiceCallHelper: 1 })],
  ]);
  const helpers = (callHelper?: boolean) =>
    fastConversationCalls({
      sessionOrder: ["forecast", "catalog"],
      sessions,
      configs,
      ...(callHelper === undefined ? {} : { callHelper }),
    }).map(({ callId, helper }) => [callId, helper]);

  expect(helpers(true)).toEqual([
    ["forecast", false],
    ["catalog", true],
  ]);
  expect(helpers(false)).toEqual([
    ["forecast", false],
    ["catalog", false],
  ]);
  expect(helpers()).toEqual([
    ["forecast", false],
    ["catalog", false],
  ]);
});
