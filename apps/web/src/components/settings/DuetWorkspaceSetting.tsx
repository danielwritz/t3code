import { DEFAULT_UNIFIED_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** The default "Restore defaults" in the General panel puts back. */
export const DUET_WORKSPACE_DEFAULTS = {
  duetWorkspaceEnabled: DEFAULT_UNIFIED_SETTINGS.duetWorkspaceEnabled,
} satisfies Pick<ClientSettings, "duetWorkspaceEnabled">;

/** The name "Restore defaults" lists when the setting differs from its default. */
export function duetWorkspaceChangedLabels(
  settings: Pick<ClientSettings, "duetWorkspaceEnabled">,
  gt: ReturnType<typeof useGT>,
): string[] {
  return settings.duetWorkspaceEnabled !== DEFAULT_UNIFIED_SETTINGS.duetWorkspaceEnabled
    ? [gt`Tasks sidebar and Everything mode`]
    : [];
}

export function DuetWorkspaceSettingsRow() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const searchable = useSearchableSetting()("duet-workspace");
  return (
    <SettingsRow
      {...searchable}
      description={gt`Show Everything, the Tasks view, the right Tasks sidebar, and New group controls in the sidebar.`}
      resetAction={
        settings.duetWorkspaceEnabled !== DEFAULT_UNIFIED_SETTINGS.duetWorkspaceEnabled ? (
          <SettingResetButton
            ariaLabel={gt`Reset Tasks sidebar and Everything mode to default`}
            onClick={() => updateSettings(DUET_WORKSPACE_DEFAULTS)}
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.duetWorkspaceEnabled}
          onCheckedChange={(checked) => updateSettings({ duetWorkspaceEnabled: Boolean(checked) })}
          aria-label={searchable.title}
        />
      }
    />
  );
}
