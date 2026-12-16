import {
  CommandId,
  MessageId,
  ModelSelection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  type RunId,
  ThreadId,
  type VoiceGoalAck,
  VoiceGoalLaunch,
  VoiceGoalOwner,
  type VoiceGoalRead,
  type VoiceGoalReceipt,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { makeScopedRead } from "./CallThreadStatus.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import { ThreadLaunchService } from "./ThreadLaunchService.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { goalMessage, verifiedGoalStatus } from "./VoiceGoal.ts";
import * as VoiceGoalJournal from "./VoiceGoalJournal.ts";

const Intent = Schema.Struct({
  request: VoiceGoalLaunch,
  subject: Schema.String,
  projectId: ProjectId,
  modelSelection: ModelSelection,
});
const stored = Schema.fromJsonString(Intent);
const encode = Schema.encodeEffect(stored);
const decode = Schema.decodeUnknownEffect(stored);
const sameOrigin = Schema.toEquivalence(VoiceGoalOwner.fields.origin);
const sameModel = Schema.toEquivalence(ModelSelection);
const driver = ProviderDriverKind.make("codex");
type State = VoiceGoalReceipt["state"];

interface Row {
  readonly intent_json: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly state: State;
  readonly acknowledged: number | bigint;
}

const terminal = (state: State) =>
  state === "complete" || state === "failed" || state === "cancelled";

// The socket layer owns these locks. Separate requests never wait for another worker.
export const makeState = Effect.fn("VoiceGoalReceipts.makeState")(function* (dbPath: string) {
  const locks = yield* KeyedLock.make<string>();
  const journal = yield* VoiceGoalJournal.make(dbPath);
  return { locks, journal };
});
export type StateStore = Effect.Success<ReturnType<typeof makeState>>;

interface NativeActions {
  readonly scope: Effect.Success<ReturnType<typeof makeScopedRead>>;
  readonly getThreadRecords: ThreadManagementService["Service"]["getThreadRecords"];
  readonly enabled: ThreadManagementService["Service"]["isProviderInstanceEnabledForProject"];
  readonly launch: ThreadLaunchService["Service"]["launch"];
  readonly providers: ProviderRegistry["Service"]["getProviders"];
  readonly ready: ServerRuntimeStartup["Service"]["awaitCommandReady"];
}

export const make = Effect.fn("VoiceGoalReceipts.make")(function* (
  session: AuthenticatedSession,
  store: StateStore,
) {
  const threads = yield* ThreadManagementService;
  return yield* bind(session, store, {
    scope: yield* makeScopedRead(session),
    getThreadRecords: threads.getThreadRecords,
    enabled: threads.isProviderInstanceEnabledForProject,
    launch: (yield* ThreadLaunchService).launch,
    providers: (yield* ProviderRegistry).getProviders,
    ready: (yield* ServerRuntimeStartup).awaitCommandReady,
  });
});

export const bind = Effect.fn("VoiceGoalReceipts.bind")(function* (
  session: AuthenticatedSession,
  { locks, journal }: StateStore,
  actions: NativeActions,
) {
  // Desktop bootstrap rotates sessions. Only a proven same-device binding survives rotation.
  const ownerId =
    session.subject === "desktop-bootstrap" &&
    session.method === "dpop-access-token" &&
    session.proofKeyThumbprint
      ? `desktop:${session.proofKeyThumbprint}`
      : `session:${session.sessionId}`;
  const random = yield* SecureRandom.SecureRandom;
  const { scope } = actions;
  const receipts = yield* CommandReceiptStoreV2;

  const anchorFor = Effect.fn("VoiceGoalReceipts.anchorFor")(function* (
    input: VoiceGoalRead,
    operate: boolean,
  ) {
    return yield* scope(
      { ...input, action: { kind: "status", threadId: input.origin.anchorThreadId } },
      { operate },
    );
  });

  const load = Effect.fn("VoiceGoalReceipts.load")(function* (input: VoiceGoalRead) {
    const sql = yield* journal;
    const [row] = yield* sql<Row>`
      SELECT intent_json, thread_id, run_id, state, acknowledged FROM voice_goal_receipts
      WHERE request_id = ${input.requestId} AND owner_id = ${ownerId}
        AND call_id = ${input.origin.callId}
    `;
    if (!row) return null;
    const intent = yield* decode(row.intent_json);
    if (
      intent.request.objective === null ||
      intent.subject !== session.subject ||
      intent.request.requestId !== input.requestId ||
      input.expectedSessionId !== session.sessionId ||
      !sameOrigin(intent.request.origin, input.origin)
    )
      return null;
    const threadId = ThreadId.make(row.thread_id);
    return {
      ...intent,
      request: { ...intent.request, expectedSessionId: session.sessionId },
      ...row,
      threadId,
      commandId: CommandId.make(threadId),
      messageId: MessageId.make(threadId),
      senderThreadId: input.origin.anchorThreadId,
      objective: intent.request.objective,
      providerInstanceId: intent.modelSelection.instanceId,
      driver,
    };
  });

  type Job = NonNullable<Effect.Success<ReturnType<typeof load>>>;

  const save = Effect.fn("VoiceGoalReceipts.save")(function* (
    job: Job,
    state: State,
    runId: RunId | null,
    nativeStatus: VoiceGoalReceipt["nativeStatus"] = null,
  ) {
    const { requestId, origin } = job.request;
    if (terminal(job.state) && job.state !== state) return null;
    if (job.run_id !== null && job.run_id !== runId) return null;
    if (job.state !== state || job.run_id !== runId) {
      const sql = yield* journal;
      yield* sql`
        UPDATE voice_goal_receipts SET state = ${state}, run_id = ${runId}
        WHERE request_id = ${requestId} AND thread_id = ${job.threadId} AND acknowledged = 0
      `;
    }
    const { threadId } = job;
    return {
      requestId,
      origin,
      state,
      threadId,
      runId,
      nativeStatus,
      link:
        runId === null ? null : formatThreadLink({ environmentId: origin.environmentId, threadId }),
      deliveryId: terminal(state) && Number(job.acknowledged) === 0 ? threadId : null,
    };
  });

  const refresh = Effect.fn("VoiceGoalReceipts.refresh")(function* (job: Job, operate: boolean) {
    const anchor = yield* anchorFor(job.request, operate);
    if (!anchor || anchor.projectId !== job.projectId) return null;
    const native = yield* receipts.getByCommandId(job.commandId);
    if (Option.isNone(native)) {
      if (job.run_id !== null) return null;
      return yield* save(job, job.state, null);
    }
    const receipt = native.value;
    if (receipt.threadId !== job.threadId || receipt.commandType !== "thread.create") return null;
    if (receipt.status !== "accepted") return yield* save(job, "failed", null);

    const worker = scope(
      { ...job.request, action: { kind: "status", threadId: job.threadId } },
      { operate, ownedGoalProject: job.projectId },
    );
    const first = yield* worker;
    if (!first) return null;
    const records = yield* actions.getThreadRecords(
      job.threadId,
      ["runs", "messages", "providerThreads"],
      {
        runForMessageId: job.messageId,
        messageIds: [job.messageId],
        providerThreadIds: first.activeProviderThreadId ? [first.activeProviderThreadId] : [],
      },
    );
    const shell = yield* worker;
    if (
      !shell ||
      first.activeProviderThreadId !== shell.activeProviderThreadId ||
      first.goal?.status !== shell.goal?.status ||
      first.goal?.objective !== shell.goal?.objective
    )
      return null;
    const run = records.runs.find((r) => r.userMessageId === job.messageId && r.ordinal === 1);
    if (!run || run.threadId !== job.threadId) return yield* save(job, "failed", null);
    if (run.status === "failed") return yield* save(job, "failed", run.id);
    if (["cancelled", "interrupted", "rolled_back"].includes(run.status)) {
      return yield* save(job, "cancelled", run.id);
    }
    const verified = verifiedGoalStatus({ ...job, runId: run.id }, receipt, shell, records);
    if (verified === "complete") return yield* save(job, "complete", run.id, verified);
    if (verified === "active") {
      return yield* save(job, run.status === "waiting" ? "waiting" : "running", run.id, verified);
    }
    if (
      run.status === "completed" ||
      (shell.goal && shell.goal.objective !== job.objective) ||
      (["running", "waiting"].includes(run.status) &&
        (shell.goal?.status === "active" || shell.goal?.status === "complete"))
    ) {
      return yield* save(job, "failed", run.id);
    }
    if (terminal(job.state)) return null;
    return yield* save(
      job,
      run.status === "waiting" || shell.goal ? "waiting" : "accepted",
      run.id,
    );
  });

  const supported = Effect.fn("VoiceGoalReceipts.supported")(function* (
    anchor: OrchestrationV2ThreadShell,
  ) {
    if (
      anchor.worktreePath !== null ||
      anchor.linkOrigin ||
      anchor.lineage.relationshipToParent === "subagent" ||
      anchor.interactionMode !== "default" ||
      anchor.providerInstanceId !== anchor.modelSelection.instanceId
    )
      return false;
    const provider = (yield* actions.providers).find(
      (p) => p.instanceId === anchor.providerInstanceId,
    );
    return (
      provider?.driver === driver &&
      provider.enabled &&
      provider.installed &&
      provider.status === "ready" &&
      provider.availability !== "unavailable" &&
      provider.auth.status === "authenticated" &&
      provider.supportedRuntimeModes?.includes("approval-required") !== false &&
      provider.models.some((m) => m.slug === anchor.modelSelection.model) &&
      (yield* actions.enabled({
        projectId: anchor.projectId,
        instanceId: anchor.providerInstanceId,
      }))
    );
  });

  const launch = Effect.fn("VoiceGoalReceipts.launch")(function* (input: VoiceGoalLaunch) {
    yield* actions.ready;
    const anchor = yield* anchorFor(input, true);
    if (!anchor) return null;
    let job = yield* load(input);
    if (!job) {
      if (input.objective === null) return null;
      const id = ThreadId.make(`voice:${yield* random.uuidV4()}`);
      const intent = yield* encode({
        request: input,
        subject: session.subject,
        projectId: anchor.projectId,
        modelSelection: anchor.modelSelection,
      });
      const sql = yield* journal;
      yield* sql`
        INSERT INTO voice_goal_receipts (request_id, owner_id, call_id, intent_json, thread_id)
        VALUES (${input.requestId}, ${ownerId}, ${input.origin.callId}, ${intent}, ${id})
        ON CONFLICT (request_id) DO NOTHING
      `;
      job = yield* load(input);
    }
    if (
      !job ||
      (input.objective !== null && job.objective !== input.objective) ||
      job.projectId !== anchor.projectId
    )
      return null;
    const existing = yield* receipts.getByCommandId(job.commandId);
    if (Option.isSome(existing) || job.run_id !== null || job.state !== "accepted") {
      return yield* refresh(job, true);
    }

    const initialMessage = goalMessage(job);
    if (!initialMessage) return yield* save(job, "failed", null);
    if (!sameModel(anchor.modelSelection, job.modelSelection)) return null;
    if (!(yield* supported(anchor))) return yield* save(job, "failed", null);
    const destination = yield* anchorFor(input, true);
    if (
      !destination ||
      destination.projectId !== job.projectId ||
      destination.providerInstanceId !== anchor.providerInstanceId ||
      !sameModel(destination.modelSelection, job.modelSelection) ||
      destination.worktreePath !== null ||
      destination.linkOrigin ||
      destination.interactionMode !== "default" ||
      destination.lineage.relationshipToParent === "subagent"
    )
      return null;

    // Launch commits its first run before returning. A lost reply must rejoin that very run.
    const result = yield* Effect.result(
      actions.launch({
        commandId: job.commandId,
        threadId: job.threadId,
        projectId: job.projectId,
        title: Array.from(job.objective.split("\n")[0] ?? "")
          .slice(0, 100)
          .join(""),
        modelSelection: job.modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        ...(destination.group && input.origin.groupId ? { group: destination.group } : {}),
        ...(destination.toolOverrides ? { toolOverrides: destination.toolOverrides } : {}),
        initialMessage,
        createdBy: "agent",
        creationSource: "server",
      }),
    );
    if (result._tag === "Failure" && Option.isNone(yield* receipts.getByCommandId(job.commandId))) {
      return yield* save(job, "failed", null);
    }
    return yield* refresh(job, true);
  });

  const locked = locks.withLock;

  const read = Effect.fn("VoiceGoalReceipts.read")(function* (input: VoiceGoalRead) {
    const job = yield* load(input);
    return job ? yield* refresh(job, false) : null;
  });

  const acknowledge = Effect.fn("VoiceGoalReceipts.acknowledge")(function* (input: VoiceGoalAck) {
    const job = yield* load(input);
    if (!job || job.threadId !== input.deliveryId || !terminal(job.state)) return false;
    const current = yield* refresh(job, true);
    if (!current || current.state !== job.state) return false;
    const sql = yield* journal;
    yield* sql`
      UPDATE voice_goal_receipts SET acknowledged = 1
      WHERE request_id = ${input.requestId} AND thread_id = ${job.threadId}
    `;
    return true;
  });

  const pending = Effect.fn("VoiceGoalReceipts.pending")(function* (owner: VoiceGoalOwner) {
    if (session.sessionId !== owner.expectedSessionId) return [];
    const sql = yield* journal;
    const rows = yield* sql<{ readonly request_id: string }>`
      SELECT request_id FROM voice_goal_receipts
      WHERE owner_id = ${ownerId} AND call_id = ${owner.origin.callId}
        AND acknowledged = 0 ORDER BY request_id
    `;
    const ids: string[] = [];
    for (const row of rows) {
      const input = { ...owner, requestId: row.request_id };
      if (yield* locked(input.requestId, read(input))) ids.push(input.requestId);
    }
    return ids;
  });

  return {
    launch: Effect.fn("VoiceGoalReceipts.submit")((input: VoiceGoalLaunch) =>
      locked(input.requestId, launch(input)).pipe(Effect.orElseSucceed(() => null)),
    ),
    read: Effect.fn("VoiceGoalReceipts.lookup")((input: VoiceGoalRead) =>
      locked(input.requestId, read(input)).pipe(Effect.orElseSucceed(() => null)),
    ),
    acknowledge: Effect.fn("VoiceGoalReceipts.confirm")((input: VoiceGoalAck) =>
      locked(input.requestId, acknowledge(input)).pipe(Effect.orElseSucceed(() => false)),
    ),
    pending: Effect.fn("VoiceGoalReceipts.list")((input: VoiceGoalOwner) =>
      pending(input).pipe(Effect.orElseSucceed(() => [])),
    ),
  };
});
