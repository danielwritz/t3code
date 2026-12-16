import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

// A stock server refuses a newer core migration. Keep the two databases independent.
export const make = Effect.fn("VoiceGoalJournal.make")(function* (dbPath: string) {
  const scope = yield* Effect.scope;
  const filename = dbPath === ":memory:" ? dbPath : `${dbPath}.voice-goals.sqlite`;
  return yield* Effect.cached(
    Effect.gen(function* () {
      const context = yield* Layer.buildWithScope(NodeSqliteClient.layer({ filename }), scope);
      const sql = Context.get(context, SqlClient.SqlClient);
      const [version] = yield* sql<{ readonly user_version: number }>`PRAGMA user_version`;
      if (Number(version?.user_version) === 1) return sql;
      if (Number(version?.user_version) !== 0) {
        return yield* Effect.fail("Unsupported voice journal version");
      }
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            CREATE TABLE voice_goal_receipts (
              request_id TEXT PRIMARY KEY,
              owner_id TEXT NOT NULL,
              call_id TEXT NOT NULL,
              intent_json TEXT NOT NULL,
              thread_id TEXT NOT NULL UNIQUE,
              run_id TEXT,
              state TEXT NOT NULL DEFAULT 'accepted'
                CHECK (state IN ('accepted','running','waiting','complete','failed','cancelled')),
              acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0,1))
            ) WITHOUT ROWID
          `;
          yield* sql`
            CREATE INDEX voice_goal_pending ON voice_goal_receipts (owner_id, call_id)
            WHERE acknowledged = 0
          `;
          yield* sql`PRAGMA user_version = 1`;
        }),
      );
      return sql;
    }).pipe(Effect.uninterruptible),
  );
});
