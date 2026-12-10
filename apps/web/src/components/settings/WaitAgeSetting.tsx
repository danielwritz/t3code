// Fork-only settings row: Active and Pinned rows show how long they have waited on you, and their
// hover card shows the time in each phase. T3's settings files only hold one-line hook points
// into this file.
import { DEFAULT_UNIFIED_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** The default "Restore defaults" in the General panel puts back. */
export const WAIT_AGE_DEFAULTS = {
  sidebarActiveWaitAge: DEFAULT_UNIFIED_SETTINGS.sidebarActiveWaitAge,
} satisfies Pick<ClientSettings, "sidebarActiveWaitAge">;

/** The name "Restore defaults" lists when the setting differs from its default. */
export function waitAgeChangedLabels(
  settings: Pick<ClientSettings, "sidebarActiveWaitAge">,
  gt: ReturnType<typeof useGT>,
): string[] {
  return settings.sidebarActiveWaitAge !== DEFAULT_UNIFIED_SETTINGS.sidebarActiveWaitAge
    ? [gt`Wait age on waiting threads`]
    : [];
}

/** The row under "Working section" in the General panel. */
export function WaitAgeSettingsRow() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const searchable = useSearchableSetting()("active-wait-age");
  return (
    <SettingsRow
      {...searchable}
      description={gt`Show how long each Active or Pinned thread has waited on you, next to its status. Hover a thread for its last run and the current wait.`}
      resetAction={
        settings.sidebarActiveWaitAge !== DEFAULT_UNIFIED_SETTINGS.sidebarActiveWaitAge ? (
          <SettingResetButton
            ariaLabel={gt`Reset wait age on waiting threads to default`}
            onClick={() => updateSettings(WAIT_AGE_DEFAULTS)}
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.sidebarActiveWaitAge}
          onCheckedChange={(checked) => updateSettings({ sidebarActiveWaitAge: Boolean(checked) })}
          aria-label={searchable.title}
        />
      }
    />
  );
}
