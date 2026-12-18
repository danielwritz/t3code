import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CircleCheckIcon } from "lucide-react";
import { useMarkThreadVisited } from "~/hooks/useThreadActions";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadDetails } from "~/state/threads";
import {
  EverythingNeeds,
  EverythingSnoozed,
  useEverythingNeeds,
} from "../everything-requests/EverythingRequests";
import { Button } from "../ui/button";
import { DuetRowActions } from "./DuetRowActions";
import { DuetTaskRow } from "./DuetTaskList";
import { DuetWorkMap, useMapFilter } from "./DuetWorkMap";
import { OtherMailRow, useEverythingMail } from "./EverythingMail";
import { placeMail } from "./everythingMail.logic";
import {
  userSentence,
  worthKnowingLine,
  type deriveEverythingTasks,
  type DuetTask,
} from "./duetTasksPanel.logic";
import { groupWorkMap } from "./duetWorkMap.logic";

const heading = "flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";

/**
 * A job's sentence from the final reply of the run that ended. Reading it subscribes to the job's
 * thread, over this window's own connection to the job's environment.
 */
const reportAtom = Atom.family((key: string) => {
  const [thread = "", runId] = key.split("\u0000");
  const ref = parseScopedThreadKey(thread);
  return Atom.make((get) => {
    if (!ref) return { sentence: null, unreachable: false };
    const reply = get(environmentThreadDetails.quietVisibleTurnItemsAtom(ref)).findLast(
      ({ item }) =>
        item.type === "assistant_message" && item.runId === runId && item.delivery !== "async",
    );
    const text =
      reply && get(environmentThreadDetails.assistantMessageTextAtom(ref, reply.item.id));
    // While the window first connects, or once the reply is here, the machine is not out of reach.
    const phase = get(environmentPresentations.connectionPhaseAtom(ref.environmentId));
    const unreachable = !reply && phase !== "connected" && phase !== "connecting";
    return { sentence: userSentence(text), unreachable };
  });
});
const reportsAtom = Atom.family((keys: string) =>
  Atom.make((get) => (keys ? keys.split("\n").map((key) => get(reportAtom(key))) : [])),
);

function useWorthKnowing(updates: readonly DuetTask[]) {
  const reports = useAtomValue(
    reportsAtom(updates.map((task) => `${task.key}\u0000${task.runId ?? ""}`).join("\n")),
  );
  return updates.flatMap((task, index) => {
    const report = reports[index];
    const line = worthKnowingLine(task, report?.sentence ?? null, report?.unreachable ?? false);
    return line ? [{ task, line }] : [];
  });
}
type Known = ReturnType<typeof useWorthKnowing>[number];

/**
 * What the Everything thread's tasks ask of the user: what waits for them, what is worth knowing,
 * and the work map of every open thread.
 */
export function DuetInbox({
  tasks,
  ...props
}: Omit<Parameters<typeof InboxView>[0], "known" | "tasks"> & {
  tasks: Pick<ReturnType<typeof deriveEverythingTasks>, "updates" | "tiles" | "jobs">;
}) {
  return <InboxView {...props} tasks={tasks} known={useWorthKnowing(tasks.updates)} />;
}

function InboxView({
  everything,
  tasks,
  known,
  open,
  selected,
}: {
  everything: ScopedThreadRef | null;
  tasks: Pick<ReturnType<typeof deriveEverythingTasks>, "tiles" | "jobs">;
  known: Known[];
  open: (task: DuetTask) => void;
  selected?: string | undefined;
}) {
  const gt = useGT();
  const needs = useEverythingNeeds(everything);
  const [hidden, toggle] = useMapFilter("map");
  const home = useQuietThreadShell(everything);
  const sections = groupWorkMap(tasks.tiles, hidden, home?.group?.id ?? null);
  // Other threads' messages to Everything, each in its thread's tile or under From other threads.
  const mail = placeMail(
    useEverythingMail(everything),
    tasks.jobs,
    new Set(sections.flatMap((section) => section.tiles.map((tile) => tile.task.key))),
  );

  if (
    needs.count === 0 &&
    needs.snoozed.length === 0 &&
    needs.workflowDecisions.batched.length === 0 &&
    known.length === 0 &&
    tasks.tiles.length === 0 &&
    mail.others.length === 0
  ) {
    return (
      <div className="flex flex-col items-center px-6 py-12 text-center">
        <CircleCheckIcon aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="mt-2 text-sm font-medium text-foreground">
          <T>All quiet</T>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          <T>Nothing needs you right now.</T>
        </p>
      </div>
    );
  }
  return (
    <>
      <DuetWorkMap
        tiles={tasks.tiles}
        sections={sections}
        hidden={hidden}
        toggle={toggle}
        open={open}
        selected={selected}
        mail={mail.byJob}
        needs={needs.threads}
        chips={
          mail.toRead > 0 && (
            <span className="ms-auto flex items-center gap-1.5 text-xs text-info-foreground">
              <span aria-hidden className="size-1.5 rounded-full bg-info" />
              {gt`Everything has ${{ count: mail.toRead }} to read`}
            </span>
          )
        }
      >
        <h2 className={cn(heading, "mt-4")}>
          <T>Needs you</T>
          {needs.threads > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="text-warning-foreground tabular-nums">{needs.threads}</span>
            </>
          )}
        </h2>
        {needs.count > 0 ? (
          <div className="px-2">
            <EverythingNeeds needs={needs} />
          </div>
        ) : (
          <p className="flex items-center gap-2.5 px-2 py-2 text-sm text-muted-foreground">
            <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
            <T>Nothing needs you right now.</T>
          </p>
        )}
        <EverythingSnoozed needs={needs} />
        {known.length > 0 && (
          <>
            <h2 className={cn(heading, "mt-4")}>
              <T>Worth knowing</T>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{known.length}</span>
            </h2>
            <ul className="flex flex-col gap-1">
              {known.map((row) => (
                <KnownRow
                  key={row.task.key}
                  {...row}
                  open={() => open(row.task)}
                  selected={selected === row.task.key}
                />
              ))}
            </ul>
          </>
        )}
      </DuetWorkMap>
      {mail.others.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1">
          <OtherMailRow mail={mail.others} />
        </ul>
      )}
    </>
  );
}

/** One sentence worth knowing, the job's name under it. */
function KnownRow({
  task,
  line,
  open,
  selected,
}: Known & {
  open: () => void;
  selected: boolean;
}) {
  const gt = useGT();
  const markVisited = useMarkThreadVisited();
  const ref = task.context!.ref;
  const read = () => markVisited(ref, new Date().toISOString());
  return (
    <DuetTaskRow
      task={task}
      actionRef={ref}
      selected={selected}
      label={task.title}
      heading={
        line.kind === "sentence"
          ? line.text
          : line.kind === "failed"
            ? gt`Stopped with an error`
            : gt`Finished`
      }
      open={() => {
        if (task.clearsOnRead) read();
        open();
      }}
      action={
        task.clearsOnRead ? (
          <DuetRowActions>
            <Button variant="ghost" size="xs" onClick={read}>
              <T>Got it</T>
            </Button>
          </DuetRowActions>
        ) : undefined
      }
    />
  );
}
