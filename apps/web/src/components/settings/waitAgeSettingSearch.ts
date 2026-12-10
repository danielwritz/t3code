// Fork-only search entry for the wait-age row. settingsSearch.ts spreads it in after the grouped
// threads row. This file imports no values from settingsSearch.ts, so the two modules load in
// either order.
import { msg } from "gt-react";
import type { SettingsSearchItem } from "./settingsSearch";

export const WAIT_AGE_SEARCH_ITEMS = [
  {
    id: "active-wait-age",
    title: msg("Wait age on waiting threads"),
    to: "/settings/general",
    searchTerms: [msg("waiting idle done age time in phase how long sidebar active pinned")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
