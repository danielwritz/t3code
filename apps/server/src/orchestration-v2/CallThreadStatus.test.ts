import { expect, it } from "@effect/vitest";
import {
  type AuthClientSession,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type OrchestrationV2GetVoiceThreadStatusInput,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as CallThreadStatus from "./CallThreadStatus.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const environmentId = EnvironmentId.make("here");
const group = { id: "group-a", name: "Shared name" };
const anchor: OrchestrationV2ThreadShell = {
  ...makeThread(ThreadId.make("anchor"), now, { group }),
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
};
const target: OrchestrationV2ThreadShell = {
  ...anchor,
  id: ThreadId.make("target"),
  projectId: ProjectId.make("target-project"),
  status: "failed",
  lastError: "private error",
};
const origin: OrchestrationV2GetVoiceThreadStatusInput["origin"] = {
  callId: "call",
  environmentId,
  anchorThreadId: anchor.id,
  groupId: group.id,
  scope: "local",
};
const session: AuthenticatedSession = {
  sessionId: AuthSessionId.make("session"),
  subject: "user",
  method: "browser-session-cookie",
  scopes: [AuthOrchestrationReadScope],
};

const input: OrchestrationV2GetVoiceThreadStatusInput = {
  requestId: "read",
  expectedSessionId: session.sessionId,
  origin,
  action: { kind: "status", threadId: target.id },
};

const live: AuthClientSession = {
  ...session,
  client: { deviceType: "desktop" },
  current: false,
  issuedAt: now,
  expiresAt: DateTime.makeUnsafe("2100-01-01T00:00:00Z"),
  lastConnectedAt: null,
  connected: true,
};

function fixture() {
  const state = {
    rows: [anchor, target],
    session: Option.some(live),
    groups: true,
    projects: [anchor.projectId, target.projectId],
  };
  const make = (caller = session) =>
    CallThreadStatus.statusReader(
      CallThreadStatus.resolveScope(caller, {
        getEnvironmentId: Effect.succeed(environmentId),
        getSettings: Effect.sync(() => ({
          ...DEFAULT_SERVER_SETTINGS,
          threadGroupsEnabled: state.groups,
        })),
        getActive: (id) => Effect.succeed(id === session.sessionId ? state.session : Option.none()),
        getShellSnapshot: (options) =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: 1,
            threads: state.rows.filter((row) => options?.threadIds?.includes(row.id)),
            archivedThreads: [],
          }),
        listShells: (options) =>
          Effect.succeed(
            state.projects
              .filter((id) => options?.projectIds?.includes(id))
              .map((id) => ({
                id,
                title: "Test",
                workspaceRoot: "/project",
                defaultModelSelection: null,
                scripts: [],
                createdAt: DateTime.formatIso(now),
                updatedAt: DateTime.formatIso(now),
              })),
          ),
      }),
    );
  return { state, make };
}

it.effect("rechecks both group ids, projects and current status on replay", () =>
  Effect.gen(function* () {
    const { state, make } = fixture();
    const read = make();
    expect(yield* read(input)).toEqual({
      requestId: input.requestId,
      origin,
      threadId: target.id,
      status: "failed",
    });
    state.rows = [anchor, { ...target, status: "running" }];
    expect((yield* read(input))?.status).toBe("running");
    state.groups = false;
    expect(yield* read(input)).toBeNull();
    const self = {
      ...input,
      origin: { ...origin, groupId: null },
      action: { ...input.action, threadId: anchor.id },
    };
    expect((yield* read(self))?.status).toBe("idle");
    state.groups = true;
    const otherGroup = { ...group, id: "group-b" };
    state.rows = [anchor, { ...target, group: otherGroup }];
    expect(yield* read(input)).toBeNull();
    expect(yield* read({ ...input, origin: { ...origin, scope: "everything" } })).toBeNull();
    state.rows = [{ ...anchor, group: otherGroup }, target];
    expect(yield* read(input)).toBeNull();
    state.rows = [anchor, target];
    for (const remaining of [anchor.projectId, target.projectId]) {
      state.projects = [remaining];
      expect(yield* read(input)).toBeNull();
    }
  }),
);

it.effect("limits ungrouped calls to their anchor and hides deleted or moved targets", () =>
  Effect.gen(function* () {
    const { state, make } = fixture();
    const read = make();
    const solo = { ...input, origin: { ...origin, groupId: null } };
    state.rows = [
      { ...anchor, group: null },
      { ...target, group: null },
    ];
    expect(yield* read(solo)).toBeNull();
    const self = { ...solo, action: { ...input.action, threadId: anchor.id } };
    expect((yield* read(self))?.status).toBe("idle");
    const departed = {
      state: "departed",
      environmentId: EnvironmentId.make("there"),
      threadId: ThreadId.make("moved"),
      label: "Other",
      handoffId: "move",
    } as const;
    for (const rows of [
      [target],
      [anchor],
      [{ ...anchor, deletedAt: now }, target],
      [anchor, { ...target, archivedAt: now }],
      [anchor, { ...target, handoff: departed }],
    ]) {
      state.rows = rows;
      expect(yield* read(input)).toBeNull();
    }
  }),
);

it.effect("rejects foreign environments, revoked grants and changed owners on reconnect", () =>
  Effect.gen(function* () {
    const { state, make } = fixture();
    const read = make();
    const rebound = { ...input, expectedSessionId: AuthSessionId.make("other-session") };
    expect(yield* read(rebound)).toBeNull();
    const foreign = { ...origin, environmentId: EnvironmentId.make("elsewhere") };
    expect(yield* read({ ...input, origin: foreign })).toBeNull();
    const denied = make({ ...session, scopes: [AuthOrchestrationOperateScope] });
    expect(yield* denied(input)).toBeNull();
    state.session = Option.some({ ...live, scopes: [] });
    expect(yield* read(input)).toBeNull();
    state.session = Option.some({
      ...live,
      expiresAt: DateTime.makeUnsafe("1969-01-01T00:00:00Z"),
    });
    expect(yield* read(input)).toBeNull();
    state.session = Option.some({ ...live, subject: "another" });
    expect(yield* read(input)).toBeNull();
    state.session = Option.none();
    const reconnected = make();
    expect(yield* reconnected(input)).toBeNull();
  }),
);
