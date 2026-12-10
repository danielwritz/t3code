// Fork-only settings for the plan usage rings in the model picker. They live here, not in
// settings.ts, so T3's busy settings file only carries one spread line per schema.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fields spread into `ClientSettingsSchema`. */
export const clientSettingsFields = {
  modelPickerUsageWeekly: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  modelPickerUsageSession: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  modelPickerUsageSpare: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
};

/** Fields spread into `ClientSettingsPatch`. */
export const clientSettingsPatchFields = {
  modelPickerUsageWeekly: Schema.optionalKey(Schema.Boolean),
  modelPickerUsageSession: Schema.optionalKey(Schema.Boolean),
  modelPickerUsageSpare: Schema.optionalKey(Schema.Boolean),
};
