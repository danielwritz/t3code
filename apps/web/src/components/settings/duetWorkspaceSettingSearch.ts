import { msg } from "gt-react";
import type { SettingsSearchItem } from "./settingsSearch";

export const DUET_WORKSPACE_SEARCH_ITEMS = [
  {
    id: "duet-workspace",
    title: msg("Tasks sidebar and Everything mode"),
    to: "/settings/general",
    searchTerms: [msg("Duet tasks everything new group threads right sidebar")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
