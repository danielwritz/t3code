import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { withLiveCallNote } from "./voiceCallTypedNote";
import { BRIEF_VOICE_TEXT_HINT, CONCISE_VOICE_TEXT_HINT } from "./voiceMessageFormat";
import { useVoiceModeStore } from "./voiceModeStore";

const threadRef = {
  environmentId: "env-1" as EnvironmentId,
  threadId: "thread-1" as ThreadId,
};

describe("withLiveCallNote", () => {
  afterEach(() => {
    useVoiceModeStore.getState().leaveAll();
    useVoiceModeStore.getState().updateSettings({ replyStyle: "brief" });
  });

  it("adds the call note only while the thread is on a call and replies are spoken", () => {
    const key = scopedThreadKey(threadRef);
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check the build")).toBe(
      "Check the build",
    );

    useVoiceModeStore.getState().joinThread({ threadRef, title: "Everything" });
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check the build")).toBe(
      `Check the build\n\n${BRIEF_VOICE_TEXT_HINT}`,
    );
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "/compact")).toBe(
      "/compact",
    );

    useVoiceModeStore.getState().setThreadMuted(key, true);
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check")).toBe("Check");
    useVoiceModeStore.getState().setThreadMuted(key, false);

    useVoiceModeStore.getState().updateSettings({ replyStyle: "normal" });
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check")).toBe(
      `Check\n\n${CONCISE_VOICE_TEXT_HINT}`,
    );
    useVoiceModeStore.getState().updateSettings({ replyStyle: "off" });
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check")).toBe("Check");

    useVoiceModeStore.getState().leaveThread(key);
    useVoiceModeStore.getState().updateSettings({ replyStyle: "brief" });
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, "Check")).toBe("Check");
  });
});
