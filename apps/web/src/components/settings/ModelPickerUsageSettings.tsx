// Fork-only settings rows for the plan usage rings in the model picker. T3's settings files only
// hold one-line hook points into this file, so new T3 releases merge in without conflicts.
import { DEFAULT_UNIFIED_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type ModelPickerUsageSetting =
  | "modelPickerUsageWeekly"
  | "modelPickerUsageSession"
  | "modelPickerUsageSpare";

/** The defaults "Restore defaults" in the Appearance panel puts back. */
export const USAGE_RING_DEFAULTS = {
  modelPickerUsageWeekly: DEFAULT_UNIFIED_SETTINGS.modelPickerUsageWeekly,
  modelPickerUsageSession: DEFAULT_UNIFIED_SETTINGS.modelPickerUsageSession,
  modelPickerUsageSpare: DEFAULT_UNIFIED_SETTINGS.modelPickerUsageSpare,
} satisfies Pick<ClientSettings, ModelPickerUsageSetting>;

/** The names "Restore defaults" lists for the usage settings that differ from their default. */
export function usageRingChangedLabels(
  settings: Pick<ClientSettings, ModelPickerUsageSetting>,
  gt: ReturnType<typeof useGT>,
): string[] {
  return [
    ...(settings.modelPickerUsageWeekly !== DEFAULT_UNIFIED_SETTINGS.modelPickerUsageWeekly
      ? [gt`Weekly usage in model picker`]
      : []),
    ...(settings.modelPickerUsageSession !== DEFAULT_UNIFIED_SETTINGS.modelPickerUsageSession
      ? [gt`5-hour usage in model picker`]
      : []),
    ...(settings.modelPickerUsageSpare !== DEFAULT_UNIFIED_SETTINGS.modelPickerUsageSpare
      ? [gt`Spare usage in model picker`]
      : []),
  ];
}

function ModelPickerUsageRow(props: {
  id: "model-picker-usage-weekly" | "model-picker-usage-session" | "model-picker-usage-spare";
  setting: ModelPickerUsageSetting;
  resetLabel: string;
  description: string;
}) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const searchable = useSearchableSetting()(props.id);
  return (
    <SettingsRow
      {...searchable}
      description={props.description}
      resetAction={
        settings[props.setting] !== DEFAULT_UNIFIED_SETTINGS[props.setting] ? (
          <SettingResetButton
            ariaLabel={props.resetLabel}
            onClick={() =>
              updateSettings({ [props.setting]: DEFAULT_UNIFIED_SETTINGS[props.setting] })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings[props.setting]}
          onCheckedChange={(checked) => updateSettings({ [props.setting]: Boolean(checked) })}
          aria-label={searchable.title}
        />
      }
    />
  );
}

/** The three usage rows of the Appearance panel, after "Effort display". */
export function ModelPickerUsageSettingsRows() {
  const gt = useGT();
  return (
    <>
      <ModelPickerUsageRow
        id="model-picker-usage-weekly"
        setting="modelPickerUsageWeekly"
        resetLabel={gt`Reset weekly usage to default`}
        description={gt`Show how much of each account's weekly limit is used.`}
      />
      <ModelPickerUsageRow
        id="model-picker-usage-session"
        setting="modelPickerUsageSession"
        resetLabel={gt`Reset 5-hour usage to default`}
        description={gt`Show each account's 5-hour window and when it resets.`}
      />
      <ModelPickerUsageRow
        id="model-picker-usage-spare"
        setting="modelPickerUsageSpare"
        resetLabel={gt`Reset spare usage to default`}
        description={gt`Show the weekly limit left over at the current pace. Green has room; red runs out before the reset.`}
      />
    </>
  );
}
