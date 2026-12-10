// Fork-only search entry for the grouped-threads row. settingsSearch.ts spreads it in after
// "Working section". This file imports no values from settingsSearch.ts, so the two modules load
// in either order.
import { msg } from "gt-react";
import type { SettingsSearchItem } from "./settingsSearch";

export const GROUPED_WORKING_SEARCH_ITEMS = [
  {
    id: "working-shelf-grouped",
    title: msg("Grouped threads in Working section"),
    to: "/settings/general",
    searchTerms: [msg("thread groups hide fold running monitoring threads sidebar shelf")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
