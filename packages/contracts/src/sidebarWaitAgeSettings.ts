// Fork-only setting: Active and Pinned rows that wait on the user show how long they have waited,
// and their hover card shows the time in each phase. It lives here, not in settings.ts, so T3's
// busy settings file only carries one spread line per schema.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fields spread into `ClientSettingsSchema`. */
export const clientSettingsFields = {
  sidebarActiveWaitAge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
};

/** Fields spread into `ClientSettingsPatch`. */
export const clientSettingsPatchFields = {
  sidebarActiveWaitAge: Schema.optionalKey(Schema.Boolean),
};
