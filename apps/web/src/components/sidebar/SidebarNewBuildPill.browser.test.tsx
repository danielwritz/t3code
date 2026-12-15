import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "../../composerDraftStore";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { render } from "../../../test/render";
import { NewBuildPill } from "./SidebarNewBuildPill";

function voiceCall() {
  useVoiceModeStore.setState({ sessionOrder: ["environment-local:call-thread"] });
  const end = () => useVoiceModeStore.setState({ sessionOrder: [] });
  return { end, [Symbol.dispose]: end };
}

describe("SidebarNewBuildPill", () => {
  it("shows nothing while the running build is current", async () => {
    await using screen = await render(<NewBuildPill ready={false} onReload={vi.fn()} />);
    expect(screen.container.textContent).toBe("");
  });

  it("reloads only when clicked", async () => {
    const reload = vi.fn();
    await using screen = await render(<NewBuildPill ready onReload={reload} />);
    const button = page.getByRole("button", { name: "New version ready. Reload" });
    await expect.element(button).toBeVisible();
    expect(reload).not.toHaveBeenCalled();

    await button.click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).toContain("New version ready.");
  });

  it("waits until a voice call is over, because a reload would end it", async () => {
    using call = voiceCall();
    await using screen = await render(<NewBuildPill ready onReload={vi.fn()} />);
    expect(screen.container.textContent).toBe("");

    call.end();
    await expect
      .element(page.getByRole("button", { name: "New version ready. Reload" }))
      .toBeVisible();
  });

  it("keeps a message typed just before the reload", () => {
    const threadRef = scopeThreadRef(
      EnvironmentId.make("environment-local"),
      ThreadId.make("half-typed"),
    );
    useComposerDraftStore.getState().setPrompt(threadRef, "Check the release no");
    // The page fires beforeunload as it reloads; the draft must not wait for its save timer.
    window.dispatchEvent(new Event("beforeunload"));
    expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain("Check the release no");
  });
});
