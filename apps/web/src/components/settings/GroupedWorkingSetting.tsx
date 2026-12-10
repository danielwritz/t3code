// Fork-only settings row: grouped threads wait in the Working section while they run. T3's
// settings files only hold one-line hook points into this file.
import { DEFAULT_UNIFIED_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** The default "Restore defaults" in the General panel puts back. */
export const GROUPED_WORKING_DEFAULTS = {
  sidebarWorkingShelfGrouped: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfGrouped,
} satisfies Pick<ClientSettings, "sidebarWorkingShelfGrouped">;

/** The name "Restore defaults" lists when the setting differs from its default. */
export function groupedWorkingChangedLabels(
  settings: Pick<ClientSettings, "sidebarWorkingShelfGrouped">,
  gt: ReturnType<typeof useGT>,
): string[] {
  return settings.sidebarWorkingShelfGrouped !== DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfGrouped
    ? [gt`Grouped threads in Working section`]
    : [];
}

/** The row under "Working section" in the General panel. */
export function GroupedWorkingSettingsRow() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const searchable = useSearchableSetting()("working-shelf-grouped");
  return (
    <SettingsRow
      {...searchable}
      description={gt`Move a grouped thread into the Working section while it runs. Its group keeps its place, and the thread returns to it when it finishes or needs you. Needs the Working section.`}
      resetAction={
        settings.sidebarWorkingShelfGrouped !==
        DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfGrouped ? (
          <SettingResetButton
            ariaLabel={gt`Reset grouped threads in Working section to default`}
            onClick={() => updateSettings(GROUPED_WORKING_DEFAULTS)}
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.sidebarWorkingShelfGrouped}
          disabled={!settings.sidebarWorkingShelfEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ sidebarWorkingShelfGrouped: Boolean(checked) })
          }
          aria-label={searchable.title}
        />
      }
    />
  );
}
