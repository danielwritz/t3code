import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

/**
 * Settings this fork adds. The released desktop app saves client settings through its own bundled
 * schema, which drops keys it doesn't know, so a custom frontend keeps its own copy of them.
 */
const ForkClientSettings = Schema.Struct({
  sidebarWorkingShelfGrouped: ClientSettingsSchema.fields.sidebarWorkingShelfGrouped,
  modelPickerUsageWeekly: ClientSettingsSchema.fields.modelPickerUsageWeekly,
  modelPickerUsageSession: ClientSettingsSchema.fields.modelPickerUsageSession,
  modelPickerUsageSpare: ClientSettingsSchema.fields.modelPickerUsageSpare,
});

const STORAGE_KEY = "t3code:fork-client-settings:v1";

export function writeForkClientSettings(settings: ClientSettings): void {
  setLocalStorageItem(
    STORAGE_KEY,
    {
      sidebarWorkingShelfGrouped: settings.sidebarWorkingShelfGrouped,
      modelPickerUsageWeekly: settings.modelPickerUsageWeekly,
      modelPickerUsageSession: settings.modelPickerUsageSession,
      modelPickerUsageSpare: settings.modelPickerUsageSpare,
    },
    ForkClientSettings,
  );
}

export function withForkClientSettings(settings: ClientSettings | null): ClientSettings | null {
  if (!settings) return null;
  try {
    return { ...settings, ...getLocalStorageItem(STORAGE_KEY, ForkClientSettings) };
  } catch (error) {
    // Failing here would block every other setting from loading.
    console.warn("[fork settings] using defaults; the saved copy is unreadable", error);
    return settings;
  }
}
