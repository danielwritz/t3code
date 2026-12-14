import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fields spread into `ClientSettingsSchema`. */
export const clientSettingsFields = {
  duetWorkspaceEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
};
