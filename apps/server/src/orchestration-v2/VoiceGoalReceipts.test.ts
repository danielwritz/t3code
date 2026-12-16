import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AuthClientSession,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderThreadId,
  RunId,
  type ServerProvider,
  ThreadId,
  type VoiceGoalLaunch,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { resolveScope } from "./CallThreadStatus.ts";
import * as CommandReceipts from "./CommandReceiptStore.ts";
import * as Outbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Projections from "./ProjectionStore.ts";
import type { ThreadLaunchInput } from "./ThreadLaunchService.ts";
import * as VoiceGoals from "./VoiceGoalReceipts.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const environmentId = EnvironmentId.make("synthetic");
const anchor = makeThread(ThreadId.make("anchor"), now);
const session: AuthenticatedSession = {
  sessionId: AuthSessionId.make("session"),
  subject: "user",
  method: "browser-session-cookie",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const live: AuthClientSession = {
  ...session,
  client: { deviceType: "desktop" },
  current: true,
  issuedAt: now,
  expiresAt: DateTime.makeUnsafe("2100-01-01T00:00:00Z"),
  lastConnectedAt: null,
  connected: true,
};
const request = {
  requestId: "work",
  expectedSessionId: session.sessionId,
  objective: "Check the sample",
  origin: {
    callId: "call",
    environmentId,
    anchorThreadId: anchor.id,
    groupId: null,
    scope: "local",
  },
} as const satisfies VoiceGoalLaunch;

const provider: ServerProvider = {
  instanceId: anchor.providerInstanceId,
  driver: TEST_PROVIDER_DRIVER,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  models: [
    { slug: anchor.modelSelection.model, name: "Test", isCustom: false, capabilities: null },
  ],
  checkedAt: DateTime.formatIso(now),
  slashCommands: [],
  skills: [],
};

const openCore = (dbPath: string) =>
  Layer.mergeAll(EventSink.layer, CommandReceipts.layer, Outbox.layer).pipe(
    Layer.provideMerge(Layer.merge(EventStore.layer, Projections.layer)),
    Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
  );

const createThread = Effect.fn("test.createThread")(function* (id: ThreadId) {
  const sink = yield* EventSink.EventSinkV2;
  yield* sink.commitCommand({
    commandId: CommandId.make(id),
    threadId: id,
    commandType: "thread.create",
    acceptedAt: now,
    events: [threadCreatedEvent(id, makeThread(id, now))],
    effects: [],
  });
});

type Crash = "before" | "after" | "none";
function fixture(dbPath: string) {
  const launches: ThreadLaunchInput[] = [];
  const state = { revoked: false, enabled: true, crash: "none" as Crash };
  const open = Effect.fn("test.openVoiceGoals")(function* () {
    const store = yield* VoiceGoals.makeState(dbPath);
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* Projections.ProjectionStoreV2;
    const launch = Effect.fn("test.launch")(function* (input: ThreadLaunchInput) {
      const { threadId, commandId, initialMessage } = input;
      if (!threadId || !initialMessage?.messageId) return yield* Effect.die("Missing identity");
      launches.push(input);
      const providerThreadId = ProviderThreadId.make("provider");
      const thread = makeThread(threadId, now, {
        projectId: input.projectId,
        createdBy: input.createdBy,
        creationSource: input.creationSource,
        runtimeMode: input.runtimeMode,
        activeProviderThreadId: providerThreadId,
      });
      const run = makeRun(threadId, RunId.make("run"), now, {
        providerThreadId,
        userMessageId: initialMessage.messageId,
        status: "running",
      });
      const message = makeMessage(threadId, initialMessage.messageId, now, {
        text: initialMessage.text,
        attachments: initialMessage.attachments,
        creationSource: input.creationSource,
        ...(initialMessage.senderThreadId ? { senderThreadId: initialMessage.senderThreadId } : {}),
        runId: run.id,
        role: "user",
        createdBy: input.createdBy,
      });
      const native = makeProviderThread(threadId, providerThreadId, now, {
        nativeThreadRef: { driver: TEST_PROVIDER_DRIVER, nativeId: "native", strength: "strong" },
        goal: { objective: request.objective, status: "complete" },
      });
      yield* sink
        .commitCommand({
          commandId,
          threadId,
          commandType: "thread.create",
          acceptedAt: now,
          events: [
            threadCreatedEvent("created", thread),
            runEvent("run", "run.created", run),
            messageUpdatedEvent("message", message),
            providerThreadUpdatedEvent("provider", native),
          ],
          effects: [
            {
              id: "synthetic-start",
              commandId,
              threadId,
              request: { type: "provider-turn.start", runId: run.id },
            },
          ],
        })
        .pipe(Effect.orDie);
      if (state.crash === "after") return yield* Effect.die("Crash after native commit");
      const projection = yield* projections.getThreadProjection(threadId).pipe(Effect.orDie);
      return { threadId, projection, resumed: false };
    });
    const scope = resolveScope(session, {
      getEnvironmentId: Effect.succeed(environmentId),
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      getActive: () => Effect.succeed(state.revoked ? Option.none() : Option.some(live)),
      getShellSnapshot: (options) => projections.getShellSnapshot(options).pipe(Effect.orDie),
      listShells: () =>
        Effect.succeed([
          {
            id: anchor.projectId,
            title: "Test",
            workspaceRoot: "/project",
            defaultModelSelection: null,
            scripts: [],
            createdAt: DateTime.formatIso(now),
            updatedAt: DateTime.formatIso(now),
          },
        ]),
    });
    return yield* VoiceGoals.bind(session, store, {
      scope,
      launch,
      ready: Effect.void,
      getThreadRecords: (id, fields, filter) =>
        projections.getThreadRecords(id, fields, filter).pipe(Effect.orDie),
      enabled: () => Effect.succeed(true),
      providers: Effect.suspend(() =>
        state.crash === "before"
          ? Effect.die("Crash between journal commit and dispatch")
          : Effect.succeed([{ ...provider, enabled: state.enabled }]),
      ),
    });
  });
  return { open, state, launches };
}

const node = Layer.merge(NodeServices.layer, NodeCrypto.layer);
const freshPath = Effect.gen(function* () {
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  return (yield* Path.Path).join(directory, "statev2.sqlite");
});

it.effect.each(["before", "after"] as const)(
  "recovers a crash %s native commit, queues one effect and leaves the core DB stock-readable",
  (crash) =>
    Effect.gen(function* () {
      const dbPath = yield* freshPath;
      const { open, state, launches } = fixture(dbPath);
      state.crash = crash;
      yield* Effect.gen(function* () {
        yield* createThread(anchor.id);
        const api = yield* open();
        expect(Exit.isFailure(yield* Effect.exit(api.launch(request)))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(openCore(dbPath)));

      state.crash = "none";
      const later = ThreadId.make("unrelated-later-thread");
      const delivery = yield* Effect.gen(function* () {
        const api = yield* open();
        const recovered = yield* api.read(request);
        expect(recovered?.state).toBe(crash === "before" ? "accepted" : "complete");
        expect(yield* api.pending(request)).toEqual([request.requestId]);
        expect(yield* api.launch({ ...request, objective: "Different" })).toBeNull();
        expect(
          yield* api.read({
            ...request,
            origin: { ...request.origin, scope: "everything" },
          }),
        ).toBeNull();
        state.revoked = true;
        expect(yield* api.pending(request)).toEqual([]);
        expect(yield* api.launch(request)).toBeNull();
        state.revoked = false;
        const [one, two] = yield* Effect.all(
          [api.launch({ ...request, objective: null }), api.launch(request)],
          { concurrency: "unbounded" },
        );
        expect(one).toEqual(two);
        expect(one?.nativeStatus).toBe("complete");
        expect(one?.threadId).toBe(recovered?.threadId);
        expect(launches).toHaveLength(1);
        expect(launches[0]?.threadId).not.toBe(anchor.id);
        expect(launches[0]).toMatchObject({
          threadId: one?.threadId,
          runtimeMode: "approval-required",
          createdBy: "agent",
          initialMessage: { text: "/goal Check the sample", attachments: [] },
        });
        if (!one?.deliveryId) return yield* Effect.die("Missing delivery");
        const outbox = yield* Outbox.EffectOutboxV2;
        expect(yield* outbox.listByCommandId(CommandId.make(one.threadId))).toHaveLength(1);
        yield* createThread(later);
        return one.deliveryId;
      }).pipe(Effect.scoped, Effect.provide(openCore(dbPath)));

      // Open the same file through the unchanged stock layer, with no voice code or backup.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* sql`SELECT name FROM sqlite_schema WHERE name LIKE 'voice_goal_%'`).toEqual(
          [],
        );
        const projections = yield* Projections.ProjectionStoreV2;
        expect((yield* projections.getThread(later)).title).toBe(`Thread ${later}`);
        expect((yield* projections.getThread(ThreadId.make(delivery))).createdBy).toBe("agent");
      }).pipe(Effect.provide(openCore(dbPath)));

      yield* Effect.gen(function* () {
        const api = yield* open();
        expect((yield* api.read(request))?.deliveryId).toBe(delivery);
        const otherCall = { ...request, origin: { ...request.origin, callId: "other-call" } };
        expect(yield* api.read(otherCall)).toBeNull();
        expect(yield* api.pending(otherCall)).toEqual([]);
        expect(yield* api.acknowledge({ ...otherCall, deliveryId: delivery })).toBe(false);
        expect(yield* api.launch(otherCall)).toBeNull();
        expect(yield* api.acknowledge({ ...request, deliveryId: "wrong" })).toBe(false);
        expect(yield* api.acknowledge({ ...request, deliveryId: delivery })).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(openCore(dbPath)));
      yield* Effect.gen(function* () {
        const api = yield* open();
        expect(yield* api.pending(request)).toEqual([]);
        expect((yield* api.launch(request))?.deliveryId).toBeNull();
        expect(launches).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(openCore(dbPath)));
    }).pipe(Effect.provide(node)),
);

it.effect("never creates a goal from a resume or an unsupported provider", () =>
  Effect.gen(function* () {
    const dbPath = yield* freshPath;
    const { state, open, launches } = fixture(dbPath);
    state.enabled = false;
    yield* Effect.gen(function* () {
      yield* createThread(anchor.id);
      const api = yield* open();
      expect(yield* api.launch({ ...request, objective: null })).toBeNull();
      expect((yield* api.launch(request))?.state).toBe("failed");
      expect(launches).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(openCore(dbPath)));
  }).pipe(Effect.provide(node)),
);
