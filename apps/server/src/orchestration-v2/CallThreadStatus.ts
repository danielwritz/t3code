import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type OrchestrationV2GetVoiceThreadStatusInput,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const makeScopedRead = Effect.fn("CallThreadStatus.makeScopedRead")(function* (
  session: AuthenticatedSession,
) {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const sessions = yield* SessionStore.SessionStore;

  return resolveScope(session, {
    getEnvironmentId: environment.getEnvironmentId,
    getSettings: settings.getSettings,
    getShellSnapshot: threads.getShellSnapshot,
    listShells: projects.listShells,
    getActive: sessions.getActive,
  });
});

interface ScopeReads {
  readonly getEnvironmentId: ServerEnvironment.ServerEnvironment["Service"]["getEnvironmentId"];
  readonly getSettings: ServerSettings.ServerSettingsService["Service"]["getSettings"];
  readonly getShellSnapshot: ThreadManagement.ThreadManagementService["Service"]["getShellSnapshot"];
  readonly listShells: ProjectStore.ProjectStoreV2["Service"]["listShells"];
  readonly getActive: SessionStore.SessionStore["Service"]["getActive"];
}

export function resolveScope(session: AuthenticatedSession, reads: ScopeReads) {
  return Effect.fn("CallThreadStatus.resolve")(
    function* (
      input: OrchestrationV2GetVoiceThreadStatusInput,
      options?: { readonly operate?: boolean; readonly ownedGoalProject?: ProjectId },
    ) {
      const { origin, action, expectedSessionId } = input;
      const { environmentId, anchorThreadId, groupId } = origin;
      const { threadId } = action;
      // Only a server-owned receipt can name a new, ungrouped worker.
      const projectId = options?.ownedGoalProject;
      const unrelated = threadId !== anchorThreadId && projectId === undefined;
      // Everything is a browser preference on this server. It cannot grant wider access.
      if (
        expectedSessionId !== session.sessionId ||
        !session.scopes.includes(AuthOrchestrationReadScope) ||
        environmentId !== (yield* reads.getEnvironmentId) ||
        (options?.operate && !session.scopes.includes(AuthOrchestrationOperateScope)) ||
        (unrelated && groupId === null)
      ) {
        return null;
      }

      const { threadGroupsEnabled } = yield* reads.getSettings;
      if (!threadGroupsEnabled && (unrelated || groupId !== null)) return null;
      const snapshot = yield* reads.getShellSnapshot({
        location: "active",
        threadIds: threadId === anchorThreadId ? [anchorThreadId] : [anchorThreadId, threadId],
      });
      const current = (id: ThreadId) =>
        snapshot.threads.find(
          (shell) =>
            shell.id === id &&
            (projectId === undefined || shell.projectId === projectId) &&
            shell.deletedAt === null &&
            shell.archivedAt === null &&
            shell.handoff?.state !== "departing" &&
            shell.handoff?.state !== "departed" &&
            ((!threadGroupsEnabled && !projectId) || (shell.group?.id ?? null) === groupId),
        );
      const anchor = current(anchorThreadId);
      const target = current(threadId);
      if (!anchor || !target) return null;
      const projectIds = [...new Set([anchor.projectId, target.projectId])];
      const active = yield* reads.listShells({ projectIds });
      if (!projectIds.every((id) => active.some((p) => p.id === id && p.archivedAt == null))) {
        return null;
      }

      const live = yield* reads.getActive(session.sessionId);
      const now = (yield* DateTime.now).epochMilliseconds;
      if (
        Option.isNone(live) ||
        live.value.sessionId !== expectedSessionId ||
        live.value.subject !== session.subject ||
        live.value.method !== session.method ||
        (session.proofKeyThumbprint === undefined &&
          session.expiresAt !== undefined &&
          session.expiresAt.epochMilliseconds <= now) ||
        !live.value.scopes.includes(AuthOrchestrationReadScope) ||
        (options?.operate && !live.value.scopes.includes(AuthOrchestrationOperateScope)) ||
        live.value.expiresAt.epochMilliseconds <= now
      ) {
        return null;
      }
      return target;
    },
    Effect.orElseSucceed(() => null),
  );
}

export function statusReader(read: ReturnType<typeof resolveScope>) {
  return Effect.fn("CallThreadStatus.read")(function* (
    input: OrchestrationV2GetVoiceThreadStatusInput,
  ) {
    const target = yield* read(input);
    if (!target) return null;
    return {
      requestId: input.requestId,
      origin: input.origin,
      threadId: target.id,
      status: target.status,
    };
  });
}

export const make = Effect.fn("CallThreadStatus.make")(function* (session: AuthenticatedSession) {
  return statusReader(yield* makeScopedRead(session));
});
