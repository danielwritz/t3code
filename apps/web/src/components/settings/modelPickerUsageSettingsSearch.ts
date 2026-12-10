// Fork-only search entries for the model picker usage rows. settingsSearch.ts spreads them in
// after "Effort display", where the rows sit in the Appearance panel. This file imports no
// values from settingsSearch.ts, so the two modules load in either order.
import { msg } from "gt-react";
import type { SettingsSearchItem } from "./settingsSearch";

export const MODEL_PICKER_USAGE_SEARCH_ITEMS = [
  {
    id: "model-picker-usage-weekly",
    title: msg("Weekly usage in model picker"),
    to: "/settings/appearance",
    searchTerms: [msg("usage limits quota plan percent account provider model menu")],
  },
  {
    id: "model-picker-usage-session",
    title: msg("5-hour usage in model picker"),
    to: "/settings/appearance",
    searchTerms: [msg("usage limits session five hour window reset quota model menu")],
  },
  {
    id: "model-picker-usage-spare",
    title: msg("Spare usage in model picker"),
    to: "/settings/appearance",
    searchTerms: [msg("usage limits pace spare left over run out quota model menu")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
