import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { environmentPresentations } from "../../state/presentation";
import { useVoiceModeStore } from "../../voice-mode/voiceModeStore";
import { VoiceSettingsPopover } from "./VoiceSettingsPopover";

const environmentId = EnvironmentId.make("porch");
const settingsKey = "t3code:voice-mode-settings:v1";

function settings(vision: boolean) {
  const config = {
    environment: {
      capabilities: {
        voiceFastConversation: 1,
        voiceCallHelper: 1,
        ...(vision ? { voiceCallHelperVision: 1 } : {}),
      },
    },
  } as ServerConfig;
  const registry = AtomRegistry.make({
    initialValues: [
      // Keep live discovery from replacing the synthetic capability map during this test.
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map() }),
        { skipInitialRun: true },
      ),
      Atom.initialValue(
        environmentPresentations.serverConfigsAtom,
        new Map([[environmentId, config]]),
      ),
    ],
  });
  registry.mount(environmentPresentations.serverConfigsAtom);
  return (
    <RegistryContext value={registry}>
      <div className="fixed inset-x-0 bottom-5 flex justify-center">
        <VoiceSettingsPopover
          environmentId={environmentId}
          activeThreadKey={null}
          activeThreadTitle={null}
          directAudioSupported={false}
          directAudioLabel={null}
        />
      </div>
    </RegistryContext>
  );
}

it("offers a separate opt-in only on a capable server with Screen sight on", async () => {
  localStorage.removeItem(settingsKey);
  useVoiceModeStore.getState().resetAllForTests();
  try {
    await using screen = await render(settings(false));
    const trigger = page.getByRole("button", { name: "Voice mode settings" });
    const share = page.getByRole("switch", { name: /Share frames with Call Helper/ });
    await trigger.click();
    await expect.element(page.getByText("Screen sight", { exact: true })).toBeVisible();
    await expect.element(share).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.rerender(settings(true));
    await trigger.click();
    await expect.element(share).toHaveAttribute("aria-checked", "false");
    await expect
      .element(page.getByText(/Claude at Anthropic only. Never to Codex, OpenAI or JEV/))
      .toBeVisible();
    await share.click();
    expect(useVoiceModeStore.getState().settings.screenSightCallHelper).toBe(true);
    await page.getByRole("switch", { name: /^Screen sight/ }).click();
    await expect.element(share).not.toBeInTheDocument();
    await expect.element(page.getByText("Allow Gemini threads")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
  } finally {
    localStorage.removeItem(settingsKey);
    useVoiceModeStore.getState().resetAllForTests();
  }
});
