// Fork-only setting: a grouped thread waits in the Working section while it runs. It lives here,
// not in settings.ts, so T3's busy settings file only carries one spread line per schema.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fields spread into `ClientSettingsSchema`. */
export const clientSettingsFields = {
  sidebarWorkingShelfGrouped: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
};

/** Fields spread into `ClientSettingsPatch`. */
export const clientSettingsPatchFields = {
  sidebarWorkingShelfGrouped: Schema.optionalKey(Schema.Boolean),
};
