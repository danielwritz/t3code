import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import { buildComposerPromptHistoryEntries } from "../components/chat/composerPromptHistory";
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

  it("never stacks a second note, and drops a stale one once the call is over", () => {
    const noted = `Check the build\n\n${BRIEF_VOICE_TEXT_HINT}`;
    useVoiceModeStore.getState().joinThread({ threadRef, title: "Everything" });
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, noted)).toBe(noted);
    expect(
      withLiveCallNote(
        threadRef.environmentId,
        threadRef.threadId,
        `${noted}\n\n${CONCISE_VOICE_TEXT_HINT}`,
      ),
    ).toBe(noted);

    useVoiceModeStore.getState().leaveAll();
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, noted)).toBe(
      "Check the build",
    );
  });

  it("recalls what the user typed, and resending adds the note only while a call is live", () => {
    const history = buildComposerPromptHistoryEntries([
      { id: "m1", role: "user", text: `Check the build\n\n${BRIEF_VOICE_TEXT_HINT}` },
      {
        id: "m2",
        role: "user",
        text: `${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}\n\n${BRIEF_VOICE_TEXT_HINT}`,
      },
      { id: "m3", role: "user", text: `Ship it\n\n${CONCISE_VOICE_TEXT_HINT}` },
    ]);
    // The attachment-only message has no typed words to recall.
    expect(history.map((entry) => entry.prompt)).toEqual(["Check the build", "Ship it"]);

    useVoiceModeStore.getState().joinThread({ threadRef, title: "Everything" });
    const recalled = history[0]!.prompt;
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, recalled)).toBe(
      `Check the build\n\n${BRIEF_VOICE_TEXT_HINT}`,
    );

    useVoiceModeStore.getState().leaveAll();
    expect(withLiveCallNote(threadRef.environmentId, threadRef.threadId, recalled)).toBe(
      "Check the build",
    );
  });
});
